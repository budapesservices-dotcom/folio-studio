import type {
  AnimationClip,
  AssetReference,
  BreakpointId,
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  DesignTokenCollection,
  FillPaint,
  FolioDocument,
  FrameNode,
  ImageFitMode,
  ImageNode,
  PathNode,
  RigDefinition,
} from '../core/document/types';
import { resolveComponentInstanceNodes } from '../core/document/components';
import {
  buildCssFilterString,
  buildSvgFilterId,
  buildSvgPaintId,
  getBackdropBlurRadius,
  getVisibleFillPaints,
  hasSvgFilterEffects,
  sanitizeStyleColor,
  serializeNodeSvgStyleDefs,
} from '../core/document/styling';
import { getSvgTextAnchorAndX, wrapTextLines } from '../core/document/typography';
import { serializePathPointsToSvgD, resolveArrowPathGeometry } from '../core/document/vector';
import {
  extractAssetBinaryBytesSync,
  resolvePortableAssetUrl,
  sanitizeSvgMarkup,
} from '../core/persistence/assetStore';
import {
  buildFrameClipAncestorMap,
  buildLayerClipMaskMap,
  getEffectiveLayerStates,
  getLayerDescendantIds,
  getLayerRenderOrder,
} from '../core/document/layers';
import { computeAutoLayoutNodes, getBreakpointCanvasWidth } from '../engines/layout/autoLayout';
import {
  evaluateComponentDocumentAtTime,
  evaluateComponentInstanceWithRigsAtTime,
} from '../engines/animation/evaluator';
import { resolveComponentClipsPlaybackPolicy } from '../engines/animation/clipResolver';
import { buildNodeSvgSmilAnimationsForClips, buildSvgBonePathSmilByNode, type SvgBonePathSmilResult } from '../engines/animation/svgExport';
import { bakeSecondaryMotionIntoClip } from '../engines/animation/secondaryMotionBaker';

type PrimitiveNode = Exclude<DesignNode, ComponentInstanceNode>;

const MAX_COMPONENT_RECURSION_DEPTH = 16;

// SVG/video export may serialize many frames from the same immutable clip.
// Bake spring tracks once per clip/rig-array pair and reuse that stable snapshot.
const bakedExportClipCache = new WeakMap<
  AnimationClip,
  WeakMap<readonly RigDefinition[], AnimationClip>
>();

function bakeExportAnimationClips(
  clips: readonly AnimationClip[],
  rigs: readonly RigDefinition[],
): AnimationClip[] {
  if (rigs.length === 0) return [...clips];
  return clips.map((clip) => {
    const containsSpringTrack = (clip.boneTracks ?? []).some((track) => {
      const rig = rigs.find((entry) => entry.id === track.rigId);
      return rig?.bones.some((bone) => bone.id === track.boneId && bone.capabilities?.elasticSpring);
    });
    if (!containsSpringTrack) return clip;

    let byRigArray = bakedExportClipCache.get(clip);
    if (!byRigArray) {
      byRigArray = new WeakMap();
      bakedExportClipCache.set(clip, byRigArray);
    }
    const cached = byRigArray.get(rigs);
    if (cached) return cached;

    const baked = bakeSecondaryMotionIntoClip(clip, rigs).clip;
    byRigArray.set(rigs, baked);
    return baked;
  });
}

export interface VisualExportOptions {
  title?: string;
  designTokens?: DesignTokenCollection;
  breakpoint?: BreakpointId;
  assets?: readonly AssetReference[];
  /** When true (PNG canvas rasterization), skips <foreignObject> backdrop-blur elements that taint <canvas> in WebKit/Safari. */
  rasterizeSafe?: boolean;
  /** When provided (e.g. during video/GIF/PNG-sequence export), evaluates animated component instances at this timestamp (ms). */
  animationTimeMs?: number;
  /** When true (standalone SVG export), embeds native SVG SMIL (<animate> / <animateTransform>) for page clips and animated component instances. */
  embedAnimations?: boolean;
  /** Optional active animation clip for the root document when `embedAnimations` is true. */
  activeClip?: AnimationClip | null;
  /** Optional list of simultaneously active animation clips for the root document when `embedAnimations` is true. */
  activeClips?: readonly AnimationClip[] | null;
  /** Optional custom SVG viewBox (used for cropped selection rendering with exact coordinates). */
  viewBox?: { x: number; y: number; width: number; height: number };
  /**
   * Optional allow-list of node IDs to emit as visible artwork while keeping all other
   * document nodes (e.g. unselected clip mask bases and frame clip ancestors) available for `<defs>`.
   */
  renderOnlyNodeIds?: ReadonlySet<string>;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeIdSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function maskId(prefix: string, baseId: string): string {
  return `${prefix}--mask--${sanitizeIdSegment(baseId)}`;
}

function outsideMaskId(prefix: string, baseId: string): string {
  return `${prefix}--outsidemask--${sanitizeIdSegment(baseId)}`;
}

function frameClipId(prefix: string, frameId: string): string {
  return `${prefix}--clip--${sanitizeIdSegment(frameId)}`;
}

function imageClipId(prefix: string, imageId: string): string {
  return `${prefix}--imgclip--${sanitizeIdSegment(imageId)}`;
}

function hasDistinctCornerRadii(radii?: { topLeft: number; topRight: number; bottomRight: number; bottomLeft: number }): boolean {
  if (!radii) return false;
  return !(
    radii.topLeft === radii.topRight &&
    radii.topRight === radii.bottomRight &&
    radii.bottomRight === radii.bottomLeft
  );
}

function buildRoundedRectPathD(
  x: number,
  y: number,
  w: number,
  h: number,
  tlRaw: number,
  trRaw: number,
  brRaw: number,
  blRaw: number,
): string {
  const maxR = Math.max(0, Math.min(w, h) / 2);
  const tl = Math.max(0, Math.min(maxR, tlRaw));
  const tr = Math.max(0, Math.min(maxR, trRaw));
  const br = Math.max(0, Math.min(maxR, brRaw));
  const bl = Math.max(0, Math.min(maxR, blRaw));
  const x2 = x + w;
  const y2 = y + h;
  return [
    `M ${x + tl} ${y}`,
    `H ${x2 - tr}`,
    tr > 0 ? `A ${tr} ${tr} 0 0 1 ${x2} ${y + tr}` : `L ${x2} ${y}`,
    `V ${y2 - br}`,
    br > 0 ? `A ${br} ${br} 0 0 1 ${x2 - br} ${y2}` : `L ${x2} ${y2}`,
    `H ${x + bl}`,
    bl > 0 ? `A ${bl} ${bl} 0 0 1 ${x} ${y2 - bl}` : `L ${x} ${y2}`,
    `V ${y + tl}`,
    tl > 0 ? `A ${tl} ${tl} 0 0 1 ${x + tl} ${y}` : `L ${x} ${y}`,
    'Z',
  ].join(' ');
}

function buildBlendStyleAttr(node: DesignNode, mask: boolean): string {
  if (mask) return '';
  if (node.blendMode && node.blendMode !== 'normal') {
    return ` style="${escapeXml(`mix-blend-mode:${node.blendMode}`)}"`;
  }
  return '';
}

function buildCssFilterStyleAttr(node: DesignNode, mask: boolean): string {
  if (mask) return '';
  const cssFilterStr = buildCssFilterString(node.cssFilters);
  if (!cssFilterStr) return '';
  return ` style="${escapeXml(`filter:${cssFilterStr}`)}"`;
}

function imageFitToPreserveAspectRatio(
  fit: ImageFitMode,
  posX = 50,
  posY = 50,
): string {
  if (fit === 'fill') return 'none';
  const xAlign = posX < 33 ? 'xMin' : posX > 66 ? 'xMax' : 'xMid';
  const yAlign = posY < 33 ? 'YMin' : posY > 66 ? 'YMax' : 'YMid';
  return `${xAlign}${yAlign} ${fit === 'contain' ? 'meet' : 'slice'}`;
}

function parseInlineSvgImage(
  asset: AssetReference,
  idPrefix: string,
): { viewBox: string; innerMarkup: string } | null {
  const bytes = extractAssetBinaryBytesSync(asset);
  if (!bytes || bytes.byteLength === 0) return null;
  const raw = new TextDecoder().decode(bytes);
  const sanitized = sanitizeSvgMarkup(raw).trim();
  const openTagMatch = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/i.exec(sanitized);
  if (!openTagMatch) return null;
  const attrs = openTagMatch[1] ?? '';
  let inner = (openTagMatch[2] ?? '').trim();

  const vbMatch = /\bviewBox\s*=\s*["']([^"']+)["']/i.exec(attrs);
  const widthMatch = /\bwidth\s*=\s*["']([0-9.]+)(?:px)?["']/i.exec(attrs);
  const heightMatch = /\bheight\s*=\s*["']([0-9.]+)(?:px)?["']/i.exec(attrs);
  const fallbackW = Math.max(1, Number(widthMatch?.[1]) || asset.width || 100);
  const fallbackH = Math.max(1, Number(heightMatch?.[1]) || asset.height || 100);
  const viewBox = vbMatch?.[1]?.trim() || `0 0 ${fallbackW} ${fallbackH}`;

  // Namespace internal IDs to prevent <defs> collisions when nesting SVGs.
  const collectedIds = new Set<string>();
  const idScan = /\bid\s*=\s*["']([^"']+)["']/gi;
  let idMatch: RegExpExecArray | null = null;
  while ((idMatch = idScan.exec(inner)) !== null) {
    if (idMatch[1]) collectedIds.add(idMatch[1]);
  }
  if (collectedIds.size > 0) {
    const remap = (id: string) => (collectedIds.has(id) ? `${idPrefix}${id}` : id);
    inner = inner
      .replace(/\bid\s*=\s*(["'])([^"']+)\1/gi, (_m, q: string, id: string) => `id=${q}${remap(id)}${q}`)
      .replace(/url\(\s*#([^)\s'"]+)\s*\)/gi, (_m, id: string) => `url(#${remap(id)})`)
      .replace(/(\b(?:xlink:)?href\s*=\s*)(["'])#([^"']+)\2/gi, (_m, attr: string, q: string, id: string) => `${attr}${q}#${remap(id)}${q}`);
  }

  return { viewBox, innerMarkup: inner };
}

function formatRotationTransform(node: Pick<DesignNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>): string {
  if (!node.rotation) return '';
  const cx = Math.round((node.x + node.width / 2) * 100) / 100;
  const cy = Math.round((node.y + node.height / 2) * 100) / 100;
  return ` transform="rotate(${node.rotation} ${cx} ${cy})"`;
}

function serializeArrowheads(
  node: PathNode,
  mask: boolean,
  maskFill = '#fff',
  precomputedHeads?: ReturnType<typeof resolveArrowPathGeometry>['heads'],
): string {
  if (node.closed || node.points.length < 2) return '';
  if (!node.style.arrowStart && !node.style.arrowEnd) return '';
  const color = mask
    ? maskFill
    : (node.style.stroke !== 'none' && node.style.stroke !== '#00000000' ? node.style.stroke : node.style.fill);
  if (!color || color === 'none') return '';
  const heads = precomputedHeads ?? resolveArrowPathGeometry(node.points, node.closed, {
    arrowStart: node.style.arrowStart,
    arrowEnd: node.style.arrowEnd,
    strokeWidth: node.style.strokeWidth,
    subpaths: node.subpaths,
  }).heads;
  return heads
    .map((head) => `<polygon points="${escapeXml(head.pointsAttr)}" fill="${escapeXml(color)}" />`)
    .join('');
}

function serializePaintFillAttr(
  paint: FillPaint,
  nodeId: string,
  index: number,
  prefix: string,
): string {
  const opacity = paint.opacity ?? 1;
  const opacityAttr = opacity < 1 ? ` fill-opacity="${opacity}"` : '';
  if (paint.type === 'solid') {
    return ` fill="${escapeXml(sanitizeStyleColor(paint.color))}"${opacityAttr}`;
  }
  if (paint.type === 'image' || paint.type === 'video') {
    return ' fill="none"';
  }
  return ` fill="url(#${buildSvgPaintId(prefix, nodeId, index)})"${opacityAttr}`;
}

function serializeBackdropBlur(
  node: PrimitiveNode,
  mask: boolean,
  radius: number,
  isEllipse = false,
  rasterizeSafe = false,
): string {
  if (mask || rasterizeSafe) return '';
  const blurRadius = getBackdropBlurRadius(node);
  if (blurRadius <= 0 || node.width <= 0 || node.height <= 0) return '';
  const borderRadius = isEllipse ? '50%' : `${radius}px`;
  return `<foreignObject x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}"><div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;border-radius:${borderRadius};backdrop-filter:blur(${blurRadius}px);-webkit-backdrop-filter:blur(${blurRadius}px);background:transparent;"></div></foreignObject>`;
}

function injectSvgSmilInsideElement(markup: string, smilMarkup: string): string {
  if (!smilMarkup) return markup;
  const selfClosingMatch = /<([a-zA-Z][\w:-]*)(\b[^>]*?)\s*\/>/.exec(markup);
  if (selfClosingMatch && selfClosingMatch.index !== undefined) {
    const [full, tag, attrs] = selfClosingMatch;
    const replacement = `<${tag}${attrs}>${smilMarkup}</${tag}>`;
    return `${markup.slice(0, selfClosingMatch.index)}${replacement}${markup.slice(selfClosingMatch.index + full.length)}`;
  }
  const textCloseIdx = markup.lastIndexOf('</text>');
  if (textCloseIdx >= 0) {
    return `${markup.slice(0, textCloseIdx)}${smilMarkup}${markup.slice(textCloseIdx)}`;
  }
  return markup;
}

function getComponentActiveAutoplayClipsForSmil(component: ComponentDefinition): AnimationClip[] {
  if (!component.animations || component.animations.length === 0) return [];
  const resolved = resolveComponentClipsPlaybackPolicy(component.animations, {
    hasLogicControl: Boolean(component.nodeLogicEnabled),
  });
  const autoplayClips = resolved
    .filter((entry) => entry.effectiveAutoplay)
    .map((entry) =>
      entry.clip.loop === entry.effectiveLoop && entry.clip.autoplay === entry.effectiveAutoplay
        ? entry.clip
        : { ...entry.clip, autoplay: entry.effectiveAutoplay, loop: entry.effectiveLoop },
    );
  return bakeExportAnimationClips(autoplayClips, component.document.rigs ?? []);
}

function evaluateComponentNodesAtTime(
  component: ComponentDefinition,
  nodes: readonly DesignNode[],
  timeMs: number,
): DesignNode[] {
  if (!component.animations || component.animations.length === 0) return [...nodes];
  const hasRigs = Boolean(component.document.rigs && component.document.rigs.length > 0);
  const exportAnimations = bakeExportAnimationClips(component.animations, component.document.rigs ?? []);
  const exportComponent = { ...component, animations: exportAnimations };
  if (hasRigs) {
    return evaluateComponentInstanceWithRigsAtTime(
      { ...exportComponent, document: { ...component.document, nodes: [...nodes] } },
      `export:${component.id}`,
      timeMs,
      {},
      { hasLogicControl: Boolean(component.nodeLogicEnabled) },
    ).document.nodes;
  }
  return evaluateComponentDocumentAtTime(
    { ...component.document, nodes: [...nodes] },
    exportAnimations,
    timeMs,
    { hasLogicControl: Boolean(component.nodeLogicEnabled) },
  ).nodes;
}

function serializePrimitiveNode(
  node: PrimitiveNode,
  mask: boolean,
  prefix: string,
  assetById: ReadonlyMap<string, AssetReference>,
  rasterizeSafe = false,
  maskFill = '#fff',
  embedAnimations = false,
  activeClips: readonly AnimationClip[] = [],
  allNodes?: readonly DesignNode[],
  bonePathSmil?: SvgBonePathSmilResult | null,
): string {
  if (node.type === 'group') return '';
  const transformAttr = formatRotationTransform(node);
  const opacityAttr = node.opacity < 1 ? ` opacity="${node.opacity}"` : '';
  const filterAttr = !mask && hasSvgFilterEffects(node)
    ? ` filter="url(#${buildSvgFilterId(prefix, node.id)})"`
    : '';
  const blendStyleAttr = buildBlendStyleAttr(node, mask);
  const cssFilterStyleAttr = buildCssFilterStyleAttr(node, mask);
  const smil = embedAnimations && !mask && !rasterizeSafe && activeClips.length > 0
    ? buildNodeSvgSmilAnimationsForClips(node, activeClips, allNodes)
    : null;

  let inner = '';
  if (smil?.morphSmil && !bonePathSmil && (node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse' || node.type === 'path')) {
    const fills = smil.overridesStaticFill ? [] : getVisibleFillPaints(node);
    const fillRule = node.type === 'path' ? (node.style.fillRule ?? 'nonzero') : 'nonzero';
    const linecap = node.type === 'path' ? (node.style.strokeLinecap ?? 'round') : 'round';
    const linejoin = node.type === 'path' ? (node.style.strokeLinejoin ?? 'round') : 'round';
    const dashAttr = node.type === 'path' && node.style.strokeDasharray
      ? ` stroke-dasharray="${escapeXml(node.style.strokeDasharray)}"`
      : '';
    const sw = node.style.strokeWidth;
    const morphInnerSmil = `${smil.morphSmil.animateMarkup}${smil.shapeSmilMarkup}`;
    if (smil.overridesStaticFill || fills.length <= 1) {
      const fillAttr = smil.overridesStaticFill && smil.initialSolidFill
        ? ` fill="${escapeXml(smil.initialSolidFill)}"`
        : fills.length === 1
          ? serializePaintFillAttr(fills[0], node.id, 0, prefix)
          : ' fill="none"';
      inner = `<path d="${escapeXml(smil.morphSmil.initialD)}"${fillAttr} fill-rule="${fillRule}" stroke="${escapeXml(node.style.stroke)}" stroke-width="${sw}" stroke-linecap="${linecap}" stroke-linejoin="${linejoin}"${dashAttr}>${morphInnerSmil}</path>`;
    } else {
      const fillPaths = fills
        .map((paint, idx) => `<path d="${escapeXml(smil.morphSmil!.initialD)}"${serializePaintFillAttr(paint, node.id, idx, prefix)} fill-rule="${fillRule}" stroke="none">${smil.morphSmil!.animateMarkup}</path>`)
        .join('');
      const strokePath = sw > 0 && node.style.stroke !== 'none'
        ? `<path d="${escapeXml(smil.morphSmil.initialD)}" fill="none" stroke="${escapeXml(node.style.stroke)}" stroke-width="${sw}" stroke-linecap="${linecap}" stroke-linejoin="${linejoin}"${dashAttr}>${morphInnerSmil}</path>`
        : '';
      inner = `${fillPaths}${strokePath}`;
    }
  } else if (node.type === 'frame' || node.type === 'rect') {
    const fills = getVisibleFillPaints(node);
    const radii = node.style.cornerRadii;
    const usePerCornerPath = hasDistinctCornerRadii(radii);
    const rx = radii && !usePerCornerPath ? radii.topLeft : (node.style.radius ?? 0);
    const dashAttr = node.type === 'frame' && node.isSection && !mask ? ' stroke-dasharray="6 4"' : '';
    const sw = node.style.strokeWidth;
    const strokeAlign = node.style.strokeAlign ?? 'center';
    const hasStroke = sw > 0 && node.style.stroke !== 'none' && node.style.stroke !== 'transparent';
    const strokeDelta = strokeAlign === 'inside' ? sw * 0.5 : strokeAlign === 'outside' ? -sw * 0.5 : 0;
    const needsSeparateStroke = !mask && hasStroke && (fills.length > 1 || strokeAlign !== 'center');
    const backdrop = serializeBackdropBlur(node, mask, rx, false, rasterizeSafe);

    const renderBoxShape = (
      x: number,
      y: number,
      w: number,
      h: number,
      delta: number,
      attrs: string,
    ): string => {
      if (usePerCornerPath && radii) {
        const d = buildRoundedRectPathD(
          x,
          y,
          w,
          h,
          radii.topLeft > 0 ? Math.max(0, radii.topLeft - delta) : 0,
          radii.topRight > 0 ? Math.max(0, radii.topRight - delta) : 0,
          radii.bottomRight > 0 ? Math.max(0, radii.bottomRight - delta) : 0,
          radii.bottomLeft > 0 ? Math.max(0, radii.bottomLeft - delta) : 0,
        );
        return `<path d="${escapeXml(d)}"${attrs} />`;
      }
      const adjRx = rx > 0 ? Math.max(0, rx - delta) : 0;
      const adjRxAttr = adjRx > 0 ? ` rx="${adjRx}"` : '';
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}"${adjRxAttr}${attrs} />`;
    };

    const overrideFill = !mask && Boolean(smil?.overridesStaticFill && smil.initialSolidFill);
    if (mask || overrideFill || (fills.length <= 1 && !needsSeparateStroke)) {
      const fillAttr = mask
        ? ` fill="${node.style.fill === 'none' && fills.length === 0 ? 'none' : maskFill}"`
        : overrideFill
          ? ` fill="${escapeXml(smil!.initialSolidFill!)}"`
          : fills.length === 1
            ? serializePaintFillAttr(fills[0], node.id, 0, prefix)
            : ' fill="none"';
      const stroke = mask ? (node.style.stroke === 'none' ? 'none' : maskFill) : node.style.stroke;
      inner = `${backdrop}${renderBoxShape(
        node.x,
        node.y,
        node.width,
        node.height,
        0,
        `${fillAttr} stroke="${escapeXml(stroke)}" stroke-width="${sw}"${dashAttr}`,
      )}`;
    } else {
      const fillShapes = fills
        .map((paint, idx) =>
          renderBoxShape(
            node.x,
            node.y,
            node.width,
            node.height,
            0,
            `${serializePaintFillAttr(paint, node.id, idx, prefix)} stroke="none"`,
          ),
        )
        .join('');
      const strokeShape = hasStroke
        ? renderBoxShape(
            node.x + strokeDelta,
            node.y + strokeDelta,
            Math.max(0, node.width - strokeDelta * 2),
            Math.max(0, node.height - strokeDelta * 2),
            strokeDelta,
            ` fill="none" stroke="${escapeXml(node.style.stroke)}" stroke-width="${sw}"${dashAttr}`,
          )
        : '';
      inner = `${backdrop}${fillShapes}${strokeShape}`;
    }
  } else if (node.type === 'ellipse') {
    const fills = getVisibleFillPaints(node);
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    const sw = node.style.strokeWidth;
    const strokeAlign = node.style.strokeAlign ?? 'center';
    const hasStroke = sw > 0 && node.style.stroke !== 'none' && node.style.stroke !== 'transparent';
    const strokeDelta = strokeAlign === 'inside' ? sw * 0.5 : strokeAlign === 'outside' ? -sw * 0.5 : 0;
    const needsSeparateStroke = !mask && hasStroke && (fills.length > 1 || strokeAlign !== 'center');
    const backdrop = serializeBackdropBlur(node, mask, 0, true, rasterizeSafe);
    const overrideFill = !mask && Boolean(smil?.overridesStaticFill && smil.initialSolidFill);
    if (mask || overrideFill || (fills.length <= 1 && !needsSeparateStroke)) {
      const fillAttr = mask
        ? ` fill="${node.style.fill === 'none' && fills.length === 0 ? 'none' : maskFill}"`
        : overrideFill
          ? ` fill="${escapeXml(smil!.initialSolidFill!)}"`
          : fills.length === 1
            ? serializePaintFillAttr(fills[0], node.id, 0, prefix)
            : ' fill="none"';
      const stroke = mask ? (node.style.stroke === 'none' ? 'none' : maskFill) : node.style.stroke;
      inner = `${backdrop}<ellipse cx="${cx}" cy="${cy}" rx="${node.width / 2}" ry="${node.height / 2}"${fillAttr} stroke="${escapeXml(stroke)}" stroke-width="${sw}" />`;
    } else {
      const fillEllipses = fills
        .map((paint, idx) => `<ellipse cx="${cx}" cy="${cy}" rx="${node.width / 2}" ry="${node.height / 2}"${serializePaintFillAttr(paint, node.id, idx, prefix)} stroke="none" />`)
        .join('');
      const strokeEllipse = hasStroke
        ? `<ellipse cx="${cx}" cy="${cy}" rx="${Math.max(0, node.width / 2 - strokeDelta)}" ry="${Math.max(0, node.height / 2 - strokeDelta)}" fill="none" stroke="${escapeXml(node.style.stroke)}" stroke-width="${sw}" />`
        : '';
      inner = `${backdrop}${fillEllipses}${strokeEllipse}`;
    }
  } else if (node.type === 'path') {
    const pathD = bonePathSmil?.initialD ?? serializePathPointsToSvgD(node.points, node.closed, node.subpaths);
    const bonePathAnimation = bonePathSmil?.animateMarkup ?? '';
    const bonePathChildren = bonePathSmil
      ? `>${bonePathAnimation}${smil?.shapeSmilMarkup ?? ''}</path>`
      : ' />';
    const fills = getVisibleFillPaints(node);
    const fillRule = node.style.fillRule ?? 'nonzero';
    const linecap = node.style.strokeLinecap ?? 'round';
    const linejoin = node.style.strokeLinejoin ?? 'round';
    const dashAttr = node.style.strokeDasharray ? ` stroke-dasharray="${escapeXml(node.style.strokeDasharray)}"` : '';
    const arrows = serializeArrowheads(node, mask, maskFill);
    const overrideFill = !mask && Boolean(smil?.overridesStaticFill && smil.initialSolidFill);
    if (mask || overrideFill || fills.length <= 1) {
      const fillAttr = mask
        ? ` fill="${node.style.fill === 'none' && fills.length === 0 ? 'none' : maskFill}"`
        : overrideFill
          ? ` fill="${escapeXml(smil!.initialSolidFill!)}"`
          : fills.length === 1
            ? serializePaintFillAttr(fills[0], node.id, 0, prefix)
            : ' fill="none"';
      const stroke = mask ? (node.style.stroke === 'none' ? 'none' : maskFill) : node.style.stroke;
      inner = `<g transform="translate(${node.x} ${node.y})"><path d="${escapeXml(pathD)}"${fillAttr} fill-rule="${fillRule}" stroke="${escapeXml(stroke)}" stroke-width="${node.style.strokeWidth}" stroke-linecap="${linecap}" stroke-linejoin="${linejoin}"${dashAttr}${bonePathChildren}${arrows}</g>`;
    } else {
      const fillPaths = fills
        .map((paint, idx) => `<path d="${escapeXml(pathD)}"${serializePaintFillAttr(paint, node.id, idx, prefix)} fill-rule="${fillRule}" stroke="none"${bonePathChildren}`)
        .join('');
      const strokePath = node.style.strokeWidth > 0 && node.style.stroke !== 'none'
        ? `<path d="${escapeXml(pathD)}" fill="none" stroke="${escapeXml(node.style.stroke)}" stroke-width="${node.style.strokeWidth}" stroke-linecap="${linecap}" stroke-linejoin="${linejoin}"${dashAttr}${bonePathChildren}`
        : '';
      inner = `<g transform="translate(${node.x} ${node.y})">${fillPaths}${strokePath}${arrows}</g>`;
    }
  } else if (node.type === 'text') {
    const fill = mask ? maskFill : node.style.fill;
    const lines = wrapTextLines(node.text, {
      maxWidth: node.width,
      fontSize: node.style.fontSize,
      fontFamily: node.style.fontFamily,
      fontWeight: node.style.fontWeight,
      letterSpacing: node.style.letterSpacing,
      textWrap: node.style.textWrap,
      textTransform: node.style.textTransform,
    });
    const { anchor, xPos } = getSvgTextAnchorAndX(node.x, node.width, node.style.textAlign);
    const decorationAttr = node.style.textDecoration && node.style.textDecoration !== 'none'
      ? ` text-decoration="${node.style.textDecoration}"`
      : '';
    const tspans = lines
      .map((line, index) => {
        const dy = index === 0 ? 0 : node.style.fontSize * node.style.lineHeight;
        return `<tspan x="${xPos}" dy="${dy}">${escapeXml(line || ' ')}</tspan>`;
      })
      .join('');
    inner = `<text x="${xPos}" y="${node.y}" fill="${escapeXml(fill)}" font-size="${node.style.fontSize}" font-family="${escapeXml(node.style.fontFamily)}" font-weight="${node.style.fontWeight}" letter-spacing="${node.style.letterSpacing}" text-anchor="${anchor}"${decorationAttr} dominant-baseline="hanging">${tspans}</text>`;
  } else if (node.type === 'image') {
    const imgNode = node as ImageNode;
    const radii = imgNode.style.cornerRadii;
    const usePerCornerPath = hasDistinctCornerRadii(radii);
    const rx = radii && !usePerCornerPath ? radii.topLeft : (imgNode.style.radius ?? 0);
    const rxAttr = rx ? ` rx="${rx}"` : '';
    const hasRadiusClip = usePerCornerPath || rx > 0;
    if (mask) {
      inner = usePerCornerPath && radii
        ? `<path d="${escapeXml(buildRoundedRectPathD(imgNode.x, imgNode.y, imgNode.width, imgNode.height, radii.topLeft, radii.topRight, radii.bottomRight, radii.bottomLeft))}" fill="${maskFill}" />`
        : `<rect x="${imgNode.x}" y="${imgNode.y}" width="${imgNode.width}" height="${imgNode.height}"${rxAttr} fill="${maskFill}" />`;
    } else {
      const asset = assetById.get(imgNode.assetId);
      const isSvgAsset = Boolean(asset && asset.mimeType.trim().toLowerCase() === 'image/svg+xml');
      const inlineSvg = isSvgAsset && asset
        ? parseInlineSvgImage(asset, `${prefix}-svgimg-${sanitizeIdSegment(imgNode.id)}-`)
        : null;
      const href = inlineSvg ? null : resolvePortableAssetUrl(asset);
      const clipAttr = hasRadiusClip ? ` clip-path="url(#${imageClipId(prefix, imgNode.id)})"` : '';
      const preserveRatio = imageFitToPreserveAspectRatio(
        imgNode.style.fit,
        imgNode.style.objectPositionX ?? 50,
        imgNode.style.objectPositionY ?? 50,
      );
      const imgMarkup = inlineSvg
        ? `<svg x="${imgNode.x}" y="${imgNode.y}" width="${imgNode.width}" height="${imgNode.height}" viewBox="${escapeXml(inlineSvg.viewBox)}" preserveAspectRatio="${preserveRatio}"${clipAttr}>${inlineSvg.innerMarkup}</svg>`
        : href
          ? `<image href="${escapeXml(href)}" x="${imgNode.x}" y="${imgNode.y}" width="${imgNode.width}" height="${imgNode.height}" preserveAspectRatio="${preserveRatio}"${clipAttr} />`
          : `<rect x="${imgNode.x}" y="${imgNode.y}" width="${imgNode.width}" height="${imgNode.height}"${rxAttr} fill="#1E2534" stroke="#4B5A78" stroke-width="1.5" stroke-dasharray="6 4" />`;
      const strokeMarkup = imgNode.style.stroke && imgNode.style.stroke !== 'none' && (imgNode.style.strokeWidth ?? 0) > 0
        ? usePerCornerPath && radii
          ? `<path d="${escapeXml(buildRoundedRectPathD(imgNode.x, imgNode.y, imgNode.width, imgNode.height, radii.topLeft, radii.topRight, radii.bottomRight, radii.bottomLeft))}" fill="none" stroke="${escapeXml(imgNode.style.stroke)}" stroke-width="${imgNode.style.strokeWidth}" />`
          : `<rect x="${imgNode.x}" y="${imgNode.y}" width="${imgNode.width}" height="${imgNode.height}"${rxAttr} fill="none" stroke="${escapeXml(imgNode.style.stroke)}" stroke-width="${imgNode.style.strokeWidth}" />`
        : '';
      inner = `${imgMarkup}${strokeMarkup}`;
    }
  }

  if (smil && !bonePathSmil && !smil.morphSmil && smil.shapeSmilMarkup) {
    inner = injectSvgSmilInsideElement(inner, smil.shapeSmilMarkup);
  }
  const wrappedInner = cssFilterStyleAttr ? `<g${cssFilterStyleAttr}>${inner}</g>` : inner;
  const wrapperSmil = smil?.wrapperSmilMarkup ?? '';
  if (wrapperSmil && smil?.replacesStaticTransform) {
    return `<g${opacityAttr}${filterAttr}${blendStyleAttr}>${wrapperSmil}${wrappedInner}</g>`;
  }
  if (wrapperSmil && transformAttr) {
    return `<g${opacityAttr}${filterAttr}${blendStyleAttr}>${wrapperSmil}<g${transformAttr}>${wrappedInner}</g></g>`;
  }
  return `<g${transformAttr}${opacityAttr}${filterAttr}${blendStyleAttr}>${wrapperSmil}${wrappedInner}</g>`;
}

function serializeClipMaskArtwork(
  node: DesignNode,
  nodes: readonly DesignNode[],
  componentById: ReadonlyMap<string, ComponentDefinition>,
  assetById: ReadonlyMap<string, AssetReference>,
  prefix: string,
  nodeById: ReadonlyMap<string, DesignNode>,
  tokens: DesignTokenCollection | undefined,
  visitedComponentIds: ReadonlySet<string>,
  depth: number,
  maskFill = '#fff',
  animationTimeMs?: number,
): string {
  if (node.type === 'group') {
    const states = getEffectiveLayerStates(nodes);
    const descendants = [...getLayerDescendantIds(nodes, node.id)]
      .map((id) => nodeById.get(id))
      .filter((item): item is DesignNode => item !== undefined && item.type !== 'group' && Boolean(states.get(item.id)?.visible));
    if (descendants.length === 0) {
      return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" fill="${maskFill}" opacity="${node.opacity}" />`;
    }
    return `<g>${descendants.map((child) => serializeClipMaskArtwork(child, nodes, componentById, assetById, prefix, nodeById, tokens, visitedComponentIds, depth, maskFill, animationTimeMs)).join('')}</g>`;
  }

  if (node.type === 'component-instance') {
    const component = componentById.get(node.componentId);
    if (!component || visitedComponentIds.has(node.componentId) || depth >= MAX_COMPONENT_RECURSION_DEPTH) {
      return `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" fill="${maskFill}" opacity="${node.opacity}"${formatRotationTransform(node)} />`;
    }
    const scaleX = node.width / Math.max(1, component.document.width);
    const scaleY = node.height / Math.max(1, component.document.height);
    const resolvedRaw = resolveComponentInstanceNodes(node, component, tokens);
    const laidOut = computeAutoLayoutNodes(resolvedRaw, {
      breakpoint: 'desktop',
      tokens,
      canvasWidth: component.document.width,
    });
    const evaluatedNodes = animationTimeMs !== undefined
      ? evaluateComponentNodesAtTime(component, laidOut, animationTimeMs)
      : laidOut;
    const resolved = evaluatedNodes.filter((child) => child.onCanvas !== false);
    const childPrefix = `${prefix}-instmask-${sanitizeIdSegment(node.id)}`;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(node.componentId);
    const content = serializeNodesBlock(
      resolved,
      component.document.width,
      component.document.height,
      componentById,
      assetById,
      childPrefix,
      true,
      tokens,
      nextVisited,
      depth + 1,
      false,
      maskFill,
      animationTimeMs,
      false,
      [],
    );
    return `<g${formatRotationTransform(node)} opacity="${node.opacity}"><g transform="translate(${node.x} ${node.y}) scale(${scaleX} ${scaleY})">${content}</g></g>`;
  }

  return serializePrimitiveNode(node, true, prefix, assetById, false, maskFill);
}

function serializeDefs(
  nodes: readonly DesignNode[],
  maskX: number,
  maskY: number,
  width: number,
  height: number,
  componentById: ReadonlyMap<string, ComponentDefinition>,
  assetById: ReadonlyMap<string, AssetReference>,
  prefix: string,
  nodeById: ReadonlyMap<string, DesignNode>,
  clipMaskMap: ReadonlyMap<string, string[]>,
  frameClipMap: ReadonlyMap<string, string[]>,
  mask: boolean,
  tokens: DesignTokenCollection | undefined,
  visitedComponentIds: ReadonlySet<string>,
  depth: number,
  animationTimeMs?: number,
): string {
  const referencedMasks = new Set<string>();
  const referencedOutsideMasks = new Set<string>();
  const referencedFrames = new Set<string>();
  const defsParts: string[] = [];

  for (const node of nodes) {
    for (const baseId of clipMaskMap.get(node.id) ?? []) referencedMasks.add(baseId);
    if (node.clipMaskBaseId && node.clipMaskMode === 'outside') {
      referencedOutsideMasks.add(node.clipMaskBaseId);
    }
    for (const fId of frameClipMap.get(node.id) ?? []) referencedFrames.add(fId);

    if (!mask) {
      const styleDefs = serializeNodeSvgStyleDefs(node, prefix);
      if (styleDefs) defsParts.push(styleDefs);
      if (node.type === 'image') {
        const radii = node.style.cornerRadii;
        if (hasDistinctCornerRadii(radii) && radii) {
          const d = buildRoundedRectPathD(
            node.x,
            node.y,
            node.width,
            node.height,
            radii.topLeft,
            radii.topRight,
            radii.bottomRight,
            radii.bottomLeft,
          );
          defsParts.push(
            `<clipPath id="${imageClipId(prefix, node.id)}" clipPathUnits="userSpaceOnUse"><path d="${escapeXml(d)}" /></clipPath>`,
          );
        } else if ((node.style.radius ?? 0) > 0) {
          defsParts.push(
            `<clipPath id="${imageClipId(prefix, node.id)}" clipPathUnits="userSpaceOnUse"><rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" rx="${node.style.radius ?? 0}" /></clipPath>`,
          );
        }
      }
    }
  }

  for (const baseId of referencedMasks) {
    const base = nodeById.get(baseId);
    if (!base) continue;
    const artwork = serializeClipMaskArtwork(base, nodes, componentById, assetById, prefix, nodeById, tokens, visitedComponentIds, depth, '#fff', animationTimeMs);
    defsParts.push(
      `<mask id="${maskId(prefix, baseId)}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="${maskX}" y="${maskY}" width="${width}" height="${height}"><rect x="${maskX}" y="${maskY}" width="${width}" height="${height}" fill="#000" />${artwork}</mask>`,
    );
  }

  for (const baseId of referencedOutsideMasks) {
    const base = nodeById.get(baseId);
    if (!base) continue;
    const artwork = serializeClipMaskArtwork(base, nodes, componentById, assetById, prefix, nodeById, tokens, visitedComponentIds, depth, '#000', animationTimeMs);
    defsParts.push(
      `<mask id="${outsideMaskId(prefix, baseId)}" maskUnits="userSpaceOnUse" maskContentUnits="userSpaceOnUse" x="${maskX}" y="${maskY}" width="${width}" height="${height}"><rect x="${maskX}" y="${maskY}" width="${width}" height="${height}" fill="#fff" />${artwork}</mask>`,
    );
  }

  for (const fId of referencedFrames) {
    const frame = nodeById.get(fId);
    if (!frame || frame.type !== 'frame') continue;
    const frameNode = frame as FrameNode;
    const transformAttr = formatRotationTransform(frameNode);
    const radii = frameNode.style.cornerRadii;
    if (hasDistinctCornerRadii(radii) && radii) {
      const d = buildRoundedRectPathD(
        frameNode.x,
        frameNode.y,
        frameNode.width,
        frameNode.height,
        radii.topLeft,
        radii.topRight,
        radii.bottomRight,
        radii.bottomLeft,
      );
      defsParts.push(
        `<clipPath id="${frameClipId(prefix, fId)}" clipPathUnits="userSpaceOnUse"><path d="${escapeXml(d)}"${transformAttr} /></clipPath>`,
      );
    } else {
      const rxAttr = frameNode.style.radius ? ` rx="${frameNode.style.radius}"` : '';
      defsParts.push(
        `<clipPath id="${frameClipId(prefix, fId)}" clipPathUnits="userSpaceOnUse"><rect x="${frameNode.x}" y="${frameNode.y}" width="${frameNode.width}" height="${frameNode.height}"${rxAttr}${transformAttr} /></clipPath>`,
      );
    }
  }

  return defsParts.length > 0 ? `<defs>${defsParts.join('')}</defs>` : '';
}

function serializeNodesBlock(
  canvasNodes: readonly DesignNode[],
  width: number,
  height: number,
  componentById: ReadonlyMap<string, ComponentDefinition>,
  assetById: ReadonlyMap<string, AssetReference>,
  prefix: string,
  mask: boolean,
  tokens: DesignTokenCollection | undefined,
  visitedComponentIds: ReadonlySet<string>,
  depth: number,
  rasterizeSafe = false,
  maskFill = '#fff',
  animationTimeMs?: number,
  embedAnimations = false,
  activeClips: readonly AnimationClip[] = [],
  maskOriginX = 0,
  maskOriginY = 0,
  renderOnlyNodeIds?: ReadonlySet<string>,
  motionDocument?: FolioDocument,
): string {
  const bonePathSmilByNode = embedAnimations && !mask && !rasterizeSafe && motionDocument && activeClips.length > 0
    ? buildSvgBonePathSmilByNode(motionDocument, activeClips)
    : null;
  const nodeById = new Map(canvasNodes.map((node) => [node.id, node]));
  const clipMaskMap = buildLayerClipMaskMap(canvasNodes, nodeById);
  const frameClipMap = buildFrameClipAncestorMap(canvasNodes, nodeById);
  const states = getEffectiveLayerStates(canvasNodes);

  const defs = serializeDefs(
    canvasNodes,
    maskOriginX,
    maskOriginY,
    width,
    height,
    componentById,
    assetById,
    prefix,
    nodeById,
    clipMaskMap,
    frameClipMap,
    mask,
    tokens,
    visitedComponentIds,
    depth,
    animationTimeMs,
  );

  const renderedNodes = getLayerRenderOrder(canvasNodes)
    .filter((node) => {
      if (node.type === 'group') return false;
      if (renderOnlyNodeIds && !renderOnlyNodeIds.has(node.id)) return false;
      const state = states.get(node.id);
      if (!state?.visible) return false;
      const maskIds = clipMaskMap.get(node.id) ?? [];
      return maskIds.every((baseId) => states.get(baseId)?.visible);
    })
    .map((node) => {
      let markup = '';
      if (node.type === 'component-instance') {
        const component = componentById.get(node.componentId);
        const blockedByCycle = visitedComponentIds.has(node.componentId) || depth >= MAX_COMPONENT_RECURSION_DEPTH;
        if (!component || blockedByCycle) {
          markup = mask
            ? `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" fill="${maskFill}" opacity="${node.opacity}"${formatRotationTransform(node)} />`
            : `<rect x="${node.x}" y="${node.y}" width="${node.width}" height="${node.height}" fill="none" stroke="#D45B5B" stroke-dasharray="6 4" stroke-width="2"${formatRotationTransform(node)} />`;
        } else {
          const scaleX = node.width / Math.max(1, component.document.width);
          const scaleY = node.height / Math.max(1, component.document.height);
          const resolvedRaw = resolveComponentInstanceNodes(node, component, tokens);
          const laidOut = computeAutoLayoutNodes(resolvedRaw, {
            breakpoint: 'desktop',
            tokens,
            canvasWidth: component.document.width,
          });
          const compActiveClips = getComponentActiveAutoplayClipsForSmil(component);
          const evaluatedChildren = animationTimeMs !== undefined && !embedAnimations && component.animations && component.animations.length > 0
            ? evaluateComponentNodesAtTime(component, laidOut, animationTimeMs)
            : laidOut;
          const resolvedChildren = evaluatedChildren.filter((child) => child.onCanvas !== false);
          const instPrefix = `${prefix}-inst-${sanitizeIdSegment(node.id)}`;
          const nextVisited = new Set(visitedComponentIds);
          nextVisited.add(node.componentId);
          const inner = serializeNodesBlock(
            resolvedChildren,
            component.document.width,
            component.document.height,
            componentById,
            assetById,
            instPrefix,
            mask,
            tokens,
            nextVisited,
            depth + 1,
            rasterizeSafe,
            maskFill,
            animationTimeMs,
            embedAnimations,
            embedAnimations ? compActiveClips : [],
            0,
            0,
            undefined,
            { ...component.document, nodes: resolvedChildren },
          );
          const opacityAttr = node.opacity < 1 ? ` opacity="${node.opacity}"` : '';
          const filterAttr = !mask && hasSvgFilterEffects(node)
            ? ` filter="url(#${buildSvgFilterId(prefix, node.id)})"`
            : '';
          const blendStyleAttr = buildBlendStyleAttr(node, mask);
          const cssFilterStyleAttr = buildCssFilterStyleAttr(node, mask);
          const innerWithCss = cssFilterStyleAttr ? `<g${cssFilterStyleAttr}>${inner}</g>` : inner;
          const instanceSmilBundle = embedAnimations && !mask && !rasterizeSafe && activeClips.length > 0
            ? buildNodeSvgSmilAnimationsForClips(node, activeClips, canvasNodes)
            : null;
          const instanceSmil = instanceSmilBundle?.wrapperSmilMarkup ?? '';
          const instTransformAttr = formatRotationTransform(node);
          const scaledInner = `<g transform="translate(${node.x} ${node.y}) scale(${scaleX} ${scaleY})">${innerWithCss}</g>`;
          if (instanceSmil && instanceSmilBundle?.replacesStaticTransform) {
            markup = `<g${opacityAttr}${filterAttr}${blendStyleAttr}>${instanceSmil}${scaledInner}</g>`;
          } else if (instanceSmil && instTransformAttr) {
            markup = `<g${opacityAttr}${filterAttr}${blendStyleAttr}>${instanceSmil}<g${instTransformAttr}>${scaledInner}</g></g>`;
          } else {
            markup = `<g${instTransformAttr}${opacityAttr}${filterAttr}${blendStyleAttr}>${instanceSmil}${scaledInner}</g>`;
          }
        }
      } else {
        markup = serializePrimitiveNode(
          node,
          mask,
          prefix,
          assetById,
          rasterizeSafe,
          maskFill,
          embedAnimations,
          activeClips,
          canvasNodes,
          bonePathSmilByNode?.get(node.id),
        );
      }

      if (!markup) return '';

      const frameIds = frameClipMap.get(node.id) ?? [];
      for (let i = frameIds.length - 1; i >= 0; i -= 1) {
        markup = `<g clip-path="url(#${frameClipId(prefix, frameIds[i])})">${markup}</g>`;
      }

      const maskIds = clipMaskMap.get(node.id) ?? [];
      for (let i = maskIds.length - 1; i >= 0; i -= 1) {
        const targetMaskId =
          node.clipMaskMode === 'outside' && maskIds[i] === node.clipMaskBaseId
            ? outsideMaskId(prefix, maskIds[i])
            : maskId(prefix, maskIds[i]);
        markup = `<g mask="url(#${targetMaskId})">${markup}</g>`;
      }

      return markup;
    })
    .join('');

  return `${defs}${renderedNodes}`;
}

/**
 * Serializes a FolioDocument into a clean, self-contained standalone SVG document string.
 * Respects active Design Tokens/Themes, Flex/Grid Auto-Layout, Responsive Breakpoints,
 * Multi-Fills/Gradients, Effects, Blend Modes, ImageNodes, Auto Text-Wrapping,
 * and guards against cyclic or overly deep component recursion.
 */
export function serializeDocumentToSvgString(
  doc: FolioDocument,
  components: readonly ComponentDefinition[] = [],
  options: VisualExportOptions = {},
): string {
  const breakpoint = options.breakpoint ?? 'desktop';
  const effectiveDocWidth = getBreakpointCanvasWidth(doc.width, breakpoint);
  const width = Math.max(1, Math.round(effectiveDocWidth));
  const height = Math.max(1, Math.round(doc.height));
  const vbX = options.viewBox ? options.viewBox.x : 0;
  const vbY = options.viewBox ? options.viewBox.y : 0;
  const vbWidth = options.viewBox ? Math.max(1, options.viewBox.width) : width;
  const vbHeight = options.viewBox ? Math.max(1, options.viewBox.height) : height;
  const resolvedNodes = computeAutoLayoutNodes(doc.nodes, {
    breakpoint,
    tokens: options.designTokens,
    canvasWidth: effectiveDocWidth,
  });
  const canvasNodes = resolvedNodes.filter((node) => node.onCanvas !== false);
  const componentById = new Map(components.map((component) => [component.id, component]));
  const assetById = new Map((options.assets ?? []).map((asset) => [asset.id, asset]));
  const prefix = `folio-export-${sanitizeIdSegment(doc.id)}`;

  const titleMarkup = options.title ? `<title>${escapeXml(options.title)}</title>` : '';
  const hasBackground = Boolean(
    doc.background &&
    doc.background !== 'transparent' &&
    doc.background !== 'none' &&
    doc.background !== '#00000000',
  );
  const bgMarkup = hasBackground
    ? `<rect x="${vbX}" y="${vbY}" width="${vbWidth}" height="${vbHeight}" fill="${escapeXml(doc.background)}" />`
    : '';

  const requestedActiveClips = options.activeClips && options.activeClips.length > 0
    ? options.activeClips
    : options.activeClip
      ? [options.activeClip]
      : [];
  const exportActiveClips = bakeExportAnimationClips(requestedActiveClips, doc.rigs ?? []);

  const content = serializeNodesBlock(
    canvasNodes,
    vbWidth,
    vbHeight,
    componentById,
    assetById,
    prefix,
    false,
    options.designTokens,
    new Set<string>(),
    0,
    Boolean(options.rasterizeSafe),
    '#fff',
    options.animationTimeMs,
    Boolean(options.embedAnimations),
    exportActiveClips,
    vbX,
    vbY,
    options.renderOnlyNodeIds,
    { ...doc, nodes: canvasNodes },
  );

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${vbWidth}" height="${vbHeight}" viewBox="${vbX} ${vbY} ${vbWidth} ${vbHeight}">`,
    titleMarkup,
    bgMarkup,
    content,
    '</svg>',
  ]
    .filter(Boolean)
    .join('\n');
}

export function createVisualExportFilename(name: string, extension: 'svg' | 'png'): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'folio-canvas'}.${extension}`;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Exports the document as a standalone `.svg` file download and returns the serialized SVG string. */
export function downloadSvgDocument(
  doc: FolioDocument,
  components: readonly ComponentDefinition[],
  filenameBase: string,
  options: VisualExportOptions = {},
): string {
  const svg = serializeDocumentToSvgString(doc, components, { ...options, title: options.title ?? filenameBase });
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  triggerBlobDownload(blob, createVisualExportFilename(filenameBase, 'svg'));
  return svg;
}

/** Rasterizes the document SVG onto an offscreen canvas at `scale` (default 2×) and downloads a `.png`. */
export async function downloadPngDocument(
  doc: FolioDocument,
  components: readonly ComponentDefinition[],
  filenameBase: string,
  scale = 2,
  options: VisualExportOptions = {},
): Promise<{ width: number; height: number }> {
  const safeScale = Math.max(1, Math.min(4, scale));
  const effectiveDocWidth = getBreakpointCanvasWidth(doc.width, options.breakpoint ?? 'desktop');
  const width = Math.max(1, Math.round(effectiveDocWidth * safeScale));
  const height = Math.max(1, Math.round(doc.height * safeScale));
  const svg = serializeDocumentToSvgString(doc, components, {
    ...options,
    title: options.title ?? filenameBase,
    rasterizeSafe: true,
  });
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const svgUrl = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Browser failed to rasterize SVG artwork into PNG.'));
      image.src = svgUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context is unavailable for PNG export.');
    }
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode PNG image blob.'));
      }, 'image/png');
    });

    triggerBlobDownload(pngBlob, createVisualExportFilename(filenameBase, 'png'));
    return { width, height };
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}
