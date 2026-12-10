import {
  buildImageFillCssBackgroundLayer,
  computeMediaFillImageRect,
  mediaFillToSvgPreserveAspectRatio,
  resolveMediaFillSourceUrl,
} from '../../core/document/mediaFill';
import {
  fillPaintToCssLayer,
  getVisibleFillPaints,
  sanitizeStyleColor,
} from '../../core/document/styling';
import type {
  AssetReference,
  DesignNode,
  FillPaint,
  MediaFillPaint,
  PathNode,
} from '../../core/document/types';
import {
  getAssetBundlePath,
  resolveAssetDisplayUrl,
  resolvePortableAssetUrl,
} from '../../core/persistence/assetStore';
import { escapeAttr } from './sanitize';
import { roundCss } from './compilerSharedUtils';

export type CodegenMediaAssetMode = 'inline' | 'portable' | 'bundle' | 'react-bundle';

export function resolveCodegenAssetUrl(
  asset: AssetReference,
  assetMode: CodegenMediaAssetMode,
): string {
  if (assetMode === 'portable') {
    return resolvePortableAssetUrl(asset) ?? '';
  }
  if (assetMode === 'inline') {
    if (asset.mimeType === 'image/svg+xml') {
      return resolvePortableAssetUrl(asset) ?? resolveAssetDisplayUrl(asset) ?? '';
    }
    return resolveAssetDisplayUrl(asset) ?? resolvePortableAssetUrl(asset) ?? '';
  }
  if (assetMode === 'react-bundle') {
    return `/${getAssetBundlePath(asset)}`;
  }
  return `../${getAssetBundlePath(asset)}`;
}

export function resolveCodegenMediaFillUrl(
  paint: MediaFillPaint,
  assetsById: ReadonlyMap<string, AssetReference> | undefined,
  assetMode: CodegenMediaAssetMode,
): string {
  return resolveMediaFillSourceUrl(paint, {
    assetById: assetsById,
    resolveAssetUrl: (asset) => resolveCodegenAssetUrl(asset, assetMode),
  });
}

function isBoxMediaFillableNode(
  node: DesignNode,
): node is Extract<DesignNode, { type: 'frame' | 'rect' | 'ellipse' }> {
  return node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse';
}

/**
 * Returns true when a box node (`frame` | `rect` | `ellipse`) requires dedicated DOM
 * media backdrop layers (`<video>` / `<img>` + overlay paint divs) instead of pure CSS
 * `background:` shorthand — namely when any visible fill is a `video`, or an `image`
 * fill uses partial opacity (`< 1`).
 */
export function nodeRequiresDomMediaLayers(node: DesignNode): boolean {
  if (!isBoxMediaFillableNode(node)) return false;
  const visible = getVisibleFillPaints(node);
  return visible.some(
    (paint) =>
      paint.type === 'video' ||
      (paint.type === 'image' && (paint.opacity ?? 1) < 0.999),
  );
}

/**
 * Composes solid, gradient, and full-opacity image fills into a native CSS `background:`
 * value in top-most-first CSS paint order. Returns `null` when no CSS background layers apply.
 */
export function buildCssBackgroundWithMediaFills(
  fills: readonly FillPaint[] | undefined,
  fallbackFill: string,
  assetsById?: ReadonlyMap<string, AssetReference>,
  assetMode: CodegenMediaAssetMode = 'bundle',
): string | null {
  if (!fills || fills.length === 0) {
    const safe = sanitizeStyleColor(fallbackFill, 'transparent');
    return safe && safe !== 'none' ? safe : null;
  }
  const visible = fills.filter((paint) => paint.visible !== false);
  if (visible.length === 0) return null;

  // CSS background stacks top-most first -> reverse bottom-to-top paint order
  const reversed = [...visible].reverse();
  const layers: string[] = [];
  for (let i = 0; i < reversed.length; i += 1) {
    const paint = reversed[i];
    const isBottom = i === reversed.length - 1;
    if (paint.type === 'image') {
      const url = resolveCodegenMediaFillUrl(paint, assetsById, assetMode);
      const cssLayer = buildImageFillCssBackgroundLayer(paint, url);
      if (cssLayer) layers.push(cssLayer);
      continue;
    }
    if (paint.type === 'video') {
      continue;
    }
    const cssLayer = fillPaintToCssLayer(paint, isBottom);
    if (cssLayer) layers.push(cssLayer);
  }
  return layers.length > 0 ? layers.join(', ') : null;
}

export interface MediaFillCssRule {
  selector: string;
  declarations: string[];
}

/**
 * Builds child CSS rules for DOM-layered Media Fill elements (video, semi-transparent image,
 * and stacked solid/gradient overlays) plus child z-index elevation on the host box.
 */
export function buildNodeMediaFillCssRules(
  node: DesignNode,
  className: string,
): MediaFillCssRule[] {
  if (!isBoxMediaFillableNode(node) || !nodeRequiresDomMediaLayers(node)) return [];
  const visible = getVisibleFillPaints(node);
  if (visible.length === 0) return [];

  const rules: MediaFillCssRule[] = [
    {
      selector: `.${className} > :not([data-folio-media-fill])`,
      declarations: ['position: relative;', 'z-index: 1;'],
    },
  ];

  visible.forEach((paint, idx) => {
    const layerSelector = `.${className}__media-fill-${idx}`;
    if (paint.type === 'image' || paint.type === 'video') {
      const fit = paint.fit ?? 'cover';
      const posX = roundCss(Math.max(0, Math.min(100, paint.positionX ?? 50)));
      const posY = roundCss(Math.max(0, Math.min(100, paint.positionY ?? 50)));
      const decls = [
        'position: absolute;',
        'inset: 0;',
        'width: 100%;',
        'height: 100%;',
        `object-fit: ${fit};`,
        `object-position: ${posX}% ${posY}%;`,
        'border-radius: inherit;',
        'pointer-events: none;',
        'z-index: 0;',
        'display: block;',
      ];
      if ((paint.opacity ?? 1) < 0.999) {
        decls.push(`opacity: ${roundCss(paint.opacity ?? 1)};`);
      }
      rules.push({ selector: layerSelector, declarations: decls });
      return;
    }

    const bg = fillPaintToCssLayer(paint, true);
    if (bg) {
      rules.push({
        selector: layerSelector,
        declarations: [
          'position: absolute;',
          'inset: 0;',
          'border-radius: inherit;',
          'pointer-events: none;',
          'z-index: 0;',
          `background: ${bg};`,
        ],
      });
    }
  });

  return rules;
}

/**
 * Emits HTML elements for DOM-layered Media Fills (`<video>`, `<img>`, and stacked
 * solid/gradient overlay `<div>`s) inside a box element in exact bottom-to-top paint order.
 */
export function buildNodeMediaFillHtmlLines(
  node: DesignNode,
  className: string,
  assetsById: ReadonlyMap<string, AssetReference> | undefined,
  assetMode: CodegenMediaAssetMode,
  indent: string,
): string[] {
  if (!isBoxMediaFillableNode(node) || !nodeRequiresDomMediaLayers(node)) return [];
  const visible = getVisibleFillPaints(node);
  const lines: string[] = [];

  visible.forEach((paint, idx) => {
    const layerCls = `${className}__media-fill-${idx}`;
    if (paint.type === 'video') {
      const src = resolveCodegenMediaFillUrl(paint, assetsById, assetMode);
      const posterAsset = paint.posterAssetId ? assetsById?.get(paint.posterAssetId) : undefined;
      const posterUrl = posterAsset ? resolveCodegenAssetUrl(posterAsset, assetMode) : '';
      const attrs = [
        `class="${escapeAttr(layerCls)}"`,
        'data-folio-media-fill="video"',
        `src="${escapeAttr(src)}"`,
      ];
      if (posterUrl) attrs.push(`poster="${escapeAttr(posterUrl)}"`);
      if (paint.autoplay !== false) attrs.push('autoplay');
      if (paint.loop !== false) attrs.push('loop');
      if (paint.muted !== false) attrs.push('muted');
      attrs.push('playsinline');
      attrs.push('aria-hidden="true"');
      lines.push(`${indent}<video ${attrs.join(' ')}></video>`);
      return;
    }
    if (paint.type === 'image') {
      const src = resolveCodegenMediaFillUrl(paint, assetsById, assetMode);
      lines.push(
        `${indent}<img class="${escapeAttr(layerCls)}" data-folio-media-fill="image" src="${escapeAttr(src)}" alt="" aria-hidden="true" />`,
      );
      return;
    }
    lines.push(
      `${indent}<div class="${escapeAttr(layerCls)}" data-folio-media-fill="paint" aria-hidden="true"></div>`,
    );
  });

  return lines;
}

function escapeTsStringLiteral(value: string): string {
  return JSON.stringify(value);
}

/**
 * Emits React JSX elements matching `buildNodeMediaFillHtmlLines` so React codegen
 * shares exact CSS classes and playback semantics with HTML/CSS output.
 */
export function buildNodeMediaFillJsxLines(
  node: DesignNode,
  className: string,
  assetsById: ReadonlyMap<string, AssetReference> | undefined,
  indent: string,
): string[] {
  if (!isBoxMediaFillableNode(node) || !nodeRequiresDomMediaLayers(node)) return [];
  const visible = getVisibleFillPaints(node);
  const lines: string[] = [];

  visible.forEach((paint, idx) => {
    const layerCls = `${className}__media-fill-${idx}`;
    if (paint.type === 'video') {
      const src = resolveCodegenMediaFillUrl(paint, assetsById, 'react-bundle');
      const posterAsset = paint.posterAssetId ? assetsById?.get(paint.posterAssetId) : undefined;
      const posterUrl = posterAsset ? resolveCodegenAssetUrl(posterAsset, 'react-bundle') : '';
      const attrs = [
        `className=${escapeTsStringLiteral(layerCls)}`,
        'data-folio-media-fill="video"',
        `src=${escapeTsStringLiteral(src)}`,
      ];
      if (posterUrl) attrs.push(`poster=${escapeTsStringLiteral(posterUrl)}`);
      if (paint.autoplay !== false) attrs.push('autoPlay');
      if (paint.loop !== false) attrs.push('loop');
      if (paint.muted !== false) attrs.push('muted');
      attrs.push('playsInline');
      attrs.push('aria-hidden="true"');
      lines.push(`${indent}<video ${attrs.join(' ')} />`);
      return;
    }
    if (paint.type === 'image') {
      const src = resolveCodegenMediaFillUrl(paint, assetsById, 'react-bundle');
      lines.push(
        `${indent}<img className=${escapeTsStringLiteral(layerCls)} data-folio-media-fill="image" src=${escapeTsStringLiteral(src)} alt="" aria-hidden="true" />`,
      );
      return;
    }
    lines.push(
      `${indent}<div className=${escapeTsStringLiteral(layerCls)} data-folio-media-fill="paint" aria-hidden="true" />`,
    );
  });

  return lines;
}

/**
 * Emits an inline SVG clipped `<image>` or `<foreignObject><video>` element for a `PathNode`
 * carrying an Image or Video fill layer.
 */
export function buildPathSvgMediaFillMarkup(
  node: PathNode,
  paint: MediaFillPaint,
  clipId: string,
  assetsById: ReadonlyMap<string, AssetReference> | undefined,
  assetMode: CodegenMediaAssetMode,
  indent: string,
): string | null {
  const src = resolveCodegenMediaFillUrl(paint, assetsById, assetMode);
  if (!src) return null;
  const w = Math.max(1, roundCss(node.width));
  const h = Math.max(1, roundCss(node.height));
  const fit = paint.fit ?? 'cover';
  const posX = roundCss(Math.max(0, Math.min(100, paint.positionX ?? 50)));
  const posY = roundCss(Math.max(0, Math.min(100, paint.positionY ?? 50)));
  const opacity = roundCss(Math.max(0, Math.min(1, paint.opacity ?? 1)));

  if (paint.type === 'image') {
    const linked = paint.assetId ? assetsById?.get(paint.assetId) : undefined;
    const hasNatural = Boolean(linked?.width && linked?.height);
    const rect = hasNatural
      ? computeMediaFillImageRect(0, 0, w, h, linked?.width, linked?.height, fit, posX, posY)
      : { x: 0, y: 0, width: w, height: h };
    const par = hasNatural ? 'none' : mediaFillToSvgPreserveAspectRatio(fit, posX, posY);
    const opAttr = opacity < 0.999 ? ` opacity="${opacity}"` : '';
    return `${indent}<g clip-path="url(#${escapeAttr(clipId)})"><image href="${escapeAttr(src)}" x="${rect.x}" y="${rect.y}" width="${rect.width}" height="${rect.height}" preserveAspectRatio="${escapeAttr(par)}"${opAttr} /></g>`;
  }

  const videoAttrs = [
    `src="${escapeAttr(src)}"`,
    ...(paint.autoplay !== false ? ['autoplay'] : []),
    ...(paint.loop !== false ? ['loop'] : []),
    ...(paint.muted !== false ? ['muted'] : []),
    'playsinline',
  ].join(' ');
  const style = `width:100%;height:100%;object-fit:${fit};object-position:${posX}% ${posY}%;opacity:${opacity};display:block;pointer-events:none`;
  return `${indent}<g clip-path="url(#${escapeAttr(clipId)})"><foreignObject x="0" y="0" width="${w}" height="${h}"><video xmlns="http://www.w3.org/1999/xhtml" ${videoAttrs} style="${escapeAttr(style)}"></video></foreignObject></g>`;
}
