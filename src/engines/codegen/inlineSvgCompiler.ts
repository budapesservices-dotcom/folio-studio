import {
  buildSvgPaintId,
  getVisibleFillPaints,
  serializeNodeSvgPaintDefs,
} from '../../core/document/styling';
import type {
  AssetReference,
  DesignNode,
  DesignTokenCollection,
  PathNode,
} from '../../core/document/types';
import { resolveArrowPathGeometry, serializePathPointsToSvgD } from '../../core/document/vector';
import {
  computeContourTrimIntervals,
  getNodeContourLengths,
  getPathNodeContours,
  hasActiveTrimPath,
  intervalsToSvgStrokeDash,
} from '../../core/document/pathStudio';
import {
  buildPathSvgMediaFillMarkup,
  type CodegenMediaAssetMode,
} from './mediaFillCompiler';
import { escapeAttr, sanitizeCssValue } from './sanitize';
import { resolveTokenCssVar, roundCss } from './compilerSharedUtils';

export function buildArrowheadPoints(
  tip: { x: number; y: number },
  from: { x: number; y: number },
  size: number,
): string | null {
  const dx = tip.x - from.x;
  const dy = tip.y - from.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) return null;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const backX = tip.x - ux * size;
  const backY = tip.y - uy * size;
  const wing = size * 0.48;
  return `${roundCss(tip.x)},${roundCss(tip.y)} ${roundCss(backX + px * wing)},${roundCss(backY + py * wing)} ${roundCss(backX - px * wing)},${roundCss(backY - py * wing)}`;
}

export function buildShapeContainerClipId(maskPrefix: string, nodeId: string): string {
  const safePrefix = maskPrefix.replace(/[^a-zA-Z0-9_-]/g, '-');
  const safeId = nodeId.replace(/[^a-zA-Z0-9_-]/g, '-');
  return `${safePrefix}--shapeclip--${safeId}`;
}

export function buildInlineSvgMarkup(
  node: PathNode,
  tokens: DesignTokenCollection,
  indent: string,
  isMorphTarget = false,
  paintPrefix = 'folio-svg',
  asBackgroundOverlay = false,
  isTrimTarget = false,
  containerClipId?: string,
  assetsById?: ReadonlyMap<string, AssetReference>,
  assetMode: CodegenMediaAssetMode = 'bundle',
): string[] {
  const arrowGeom =
    !node.closed && (node.style.arrowStart || node.style.arrowEnd)
      ? resolveArrowPathGeometry(node.points, node.closed, {
          arrowStart: node.style.arrowStart,
          arrowEnd: node.style.arrowEnd,
          strokeWidth: node.style.strokeWidth,
          subpaths: node.subpaths,
        })
      : null;
  const d = arrowGeom ? arrowGeom.shaftD : serializePathPointsToSvgD(node.points, node.closed, node.subpaths);
  const w = Math.max(1, roundCss(node.width));
  const h = Math.max(1, roundCss(node.height));
  const fillVar = resolveTokenCssVar(tokens, node.tokenBindings?.fill);
  const strokeVar = resolveTokenCssVar(tokens, node.tokenBindings?.stroke);
  const fill = fillVar ?? sanitizeCssValue(node.style.fill || 'none', 'none');
  const stroke = strokeVar ?? sanitizeCssValue(node.style.stroke || 'none', 'none');
  const strokeWidth = Math.max(0, roundCss(node.style.strokeWidth));
  const fillRule =
    node.style.fillRule === 'evenodd' || (node.subpaths && node.subpaths.length > 0)
      ? ' fill-rule="evenodd"'
      : '';
  const linecap = ` stroke-linecap="${escapeAttr(node.style.strokeLinecap ?? 'round')}"`;
  const linejoin = ` stroke-linejoin="${escapeAttr(node.style.strokeLinejoin ?? 'round')}"`;
  const dash = node.style.strokeDasharray
    ? ` stroke-dasharray="${escapeAttr(node.style.strokeDasharray)}"`
    : '';
  const morphAttr = isMorphTarget ? ' data-folio-morph-path="true"' : '';
  const morphGeometryAttr = isMorphTarget ? ' data-folio-morph-geometry="true"' : '';
  const svgStyle = asBackgroundOverlay
    ? 'position:absolute;inset:0;display:block;width:100%;height:100%;pointer-events:none'
    : 'display:block;width:100%;height:100%';

  const hasStaticTrim = hasActiveTrimPath(node.style);
  const useTrimContours = isTrimTarget || hasStaticTrim;

  const visibleFills = getVisibleFillPaints(node);
  const hasGradientOrMultiFill =
    !fillVar &&
    (visibleFills.length > 1 ||
      visibleFills.some((paint) => paint.type !== 'solid') ||
      (visibleFills.length === 1 &&
        visibleFills[0].type === 'solid' &&
        (visibleFills[0].opacity ?? 1) < 0.999));

  const svgLines: string[] = [
    `${indent}<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" fill="none" overflow="visible" style="${svgStyle}" aria-hidden="true">`,
  ];

  const emitTrimContourStrokes = () => {
    if (!isTrimTarget && (strokeWidth <= 0 || !stroke || stroke === 'none')) return;
    const contours = getPathNodeContours(node);
    const lengths = getNodeContourLengths(node);
    const perContour = hasStaticTrim
      ? computeContourTrimIntervals(
          lengths,
          node.style.trimStart ?? 0,
          node.style.trimEnd ?? 100,
          node.style.trimOffset ?? 0,
          node.style.trimMode ?? 'simultaneous',
        )
      : null;
    contours.forEach((contour, cIdx) => {
      const contourD = serializePathPointsToSvgD(contour.points, contour.closed);
      let trimDashAttr = dash;
      let trimOffsetAttr = '';
      let trimOpacityAttr = '';
      if (perContour) {
        const res = intervalsToSvgStrokeDash(lengths[cIdx] ?? 0, perContour[cIdx] ?? []);
        if (!res.visible) {
          trimOpacityAttr = ' stroke-opacity="0"';
        }
        if (!res.full && res.dasharray) {
          trimDashAttr = ` stroke-dasharray="${escapeAttr(res.dasharray)}"`;
          if (res.dashoffset !== undefined) {
            trimOffsetAttr = ` stroke-dashoffset="${roundCss(res.dashoffset)}"`;
          }
        }
      }
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-contour="${cIdx}" data-folio-trim-contour="${cIdx}" d="${escapeAttr(contourD)}" fill="none" stroke="${escapeAttr(stroke)}" stroke-width="${strokeWidth}"${linecap}${linejoin}${trimDashAttr}${trimOffsetAttr}${trimOpacityAttr} />`,
      );
    });
  };

  const clipRuleAttr =
    node.style.fillRule === 'evenodd' || (node.subpaths && node.subpaths.length > 0)
      ? ' clip-rule="evenodd"'
      : '';
  const morphClipAttr = isMorphTarget ? ' data-folio-morph-clip="true"' : '';
  const containerClipDef = containerClipId
    ? `<clipPath id="${escapeAttr(containerClipId)}"${morphClipAttr} clipPathUnits="userSpaceOnUse"><path data-folio-path-skin-main="true" d="${escapeAttr(d)}"${clipRuleAttr} /></clipPath>`
    : '';

  const hasMediaFill = visibleFills.some((paint) => paint.type === 'image' || paint.type === 'video');
  const mediaClipId = hasMediaFill ? `${paintPrefix}--mediaclip--${node.id.replace(/[^a-zA-Z0-9_-]/g, '-')}` : '';
  const mediaClipDef = hasMediaFill
    ? `<clipPath id="${escapeAttr(mediaClipId)}"${morphClipAttr} clipPathUnits="userSpaceOnUse"><path data-folio-path-skin-main="true" d="${escapeAttr(d)}"${clipRuleAttr} /></clipPath>`
    : '';

  if (hasGradientOrMultiFill) {
    const paintDefs = serializeNodeSvgPaintDefs(node, paintPrefix);
    const combinedDefs = `${paintDefs}${containerClipDef}${mediaClipDef}`;
    if (combinedDefs) {
      svgLines.push(`${indent}  <defs>${combinedDefs}</defs>`);
    }
    visibleFills.forEach((paint, idx) => {
      if (paint.type === 'image' || paint.type === 'video') {
        const mediaMarkup = buildPathSvgMediaFillMarkup(
          node,
          paint,
          mediaClipId,
          assetsById,
          assetMode,
          `${indent}  `,
        );
        if (mediaMarkup) svgLines.push(mediaMarkup);
        return;
      }
      const paintFill =
        paint.type === 'solid'
          ? sanitizeCssValue(paint.color, 'none')
          : `url(#${buildSvgPaintId(paintPrefix, node.id, idx)})`;
      const fillOpacityAttr =
        paint.type === 'solid' && (paint.opacity ?? 1) < 0.999
          ? ` fill-opacity="${roundCss(paint.opacity ?? 1)}"`
          : '';
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-main="true" d="${escapeAttr(d)}" fill="${escapeAttr(paintFill)}"${fillOpacityAttr} stroke="none"${fillRule} />`,
      );
    });
    if (d && !visibleFills.some((paint) => paint.type !== 'image' && paint.type !== 'video')) {
      // Media-only fills live in clipped image/video groups. Keep a separate invisible
      // path as the source geometry for State Machine Morph and its clipPath cross-fades.
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-main="true"${morphGeometryAttr} d="${escapeAttr(d)}" fill="none" stroke="none"${fillRule} />`,
      );
    }
    if (useTrimContours) {
      emitTrimContourStrokes();
    } else if (d && strokeWidth > 0 && stroke && stroke !== 'none') {
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-main="true" d="${escapeAttr(d)}" fill="none" stroke="${escapeAttr(stroke)}" stroke-width="${strokeWidth}"${linecap}${linejoin}${dash} />`,
      );
    }
  } else if (useTrimContours) {
    if (containerClipDef) {
      svgLines.push(`${indent}  <defs>${containerClipDef}</defs>`);
    }
    if (fill && fill !== 'none') {
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-main="true" d="${escapeAttr(d)}" fill="${escapeAttr(fill)}" stroke="none"${fillRule} />`,
      );
    } else if (d) {
      // Keep an invisible geometry carrier for stroke-only Morph targets. Trim strokes
      // are separate contour overlays and are intentionally excluded by the Morph runtime.
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-main="true"${morphGeometryAttr} d="${escapeAttr(d)}" fill="none" stroke="none"${fillRule} />`,
      );
    }
    emitTrimContourStrokes();
  } else {
    if (containerClipDef) {
      svgLines.push(`${indent}  <defs>${containerClipDef}</defs>`);
    }
    if (d) {
      svgLines.push(
        `${indent}  <path${morphAttr} data-folio-path-skin-main="true" d="${escapeAttr(d)}" fill="${escapeAttr(fill)}" stroke="${escapeAttr(stroke)}" stroke-width="${strokeWidth}"${fillRule}${linecap}${linejoin}${dash} />`,
      );
    }
  }

  if (arrowGeom && arrowGeom.heads.length > 0) {
    const arrowColor =
      stroke !== 'none' && stroke !== '#00000000' ? stroke : fill;
    if (arrowColor && arrowColor !== 'none') {
      for (const head of arrowGeom.heads) {
        svgLines.push(`${indent}  <polygon points="${escapeAttr(head.pointsAttr)}" fill="${escapeAttr(arrowColor)}" />`);
      }
    }
  }

  svgLines.push(`${indent}</svg>`);
  return svgLines;
}

export function buildShapeTrimOverlaySvgMarkup(
  node: Extract<DesignNode, { type: 'rect' | 'frame' | 'ellipse' }>,
  tokens: DesignTokenCollection,
  indent: string,
  forceDynamic = false,
): string[] {
  const sw = Math.max(0, roundCss(node.style.strokeWidth));
  const strokeVar = resolveTokenCssVar(tokens, node.tokenBindings?.stroke);
  const stroke = strokeVar ?? sanitizeCssValue(node.style.stroke || 'none', 'none');
  if (!forceDynamic && (sw <= 0 || !stroke || stroke === 'none')) return [];
  const w = Math.max(1, roundCss(node.width));
  const h = Math.max(1, roundCss(node.height));
  let dashAttr = node.style.strokeDasharray
    ? ` stroke-dasharray="${escapeAttr(node.style.strokeDasharray)}"`
    : '';
  let offsetAttr = '';
  let opacityAttr = '';
  if (hasActiveTrimPath(node.style)) {
    const len = getNodeContourLengths(node)[0] ?? 0;
    const intervals = computeContourTrimIntervals(
      [len],
      node.style.trimStart ?? 0,
      node.style.trimEnd ?? 100,
      node.style.trimOffset ?? 0,
      node.style.trimMode ?? 'simultaneous',
    )[0] ?? [];
    const res = intervalsToSvgStrokeDash(len, intervals);
    if (!res.visible) opacityAttr = ' stroke-opacity="0"';
    if (!res.full && res.dasharray) {
      dashAttr = ` stroke-dasharray="${escapeAttr(res.dasharray)}"`;
      if (res.dashoffset !== undefined) offsetAttr = ` stroke-dashoffset="${roundCss(res.dashoffset)}"`;
    }
  }
  const shapeTag =
    node.type === 'ellipse'
      ? `<ellipse data-folio-trim-contour="0" cx="${roundCss(w / 2)}" cy="${roundCss(h / 2)}" rx="${roundCss(w / 2)}" ry="${roundCss(h / 2)}" fill="none" stroke="${escapeAttr(stroke)}" stroke-width="${sw}" stroke-linecap="round"${dashAttr}${offsetAttr}${opacityAttr} />`
      : `<rect data-folio-trim-contour="0" x="0" y="0" width="${w}" height="${h}"${(node.style.radius ?? 0) > 0 ? ` rx="${roundCss(node.style.radius ?? 0)}"` : ''} fill="none" stroke="${escapeAttr(stroke)}" stroke-width="${sw}" stroke-linecap="round"${dashAttr}${offsetAttr}${opacityAttr} />`;
  return [
    `${indent}<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" fill="none" overflow="visible" style="position:absolute;inset:0;display:block;width:100%;height:100%;pointer-events:none" aria-hidden="true">`,
    `${indent}  ${shapeTag}`,
    `${indent}</svg>`,
  ];
}
