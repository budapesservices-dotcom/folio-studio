/**
 * Pure Modern Styling Engine shared by Canvas SVG, Visual Export (SVG/PNG),
 * HTML/CSS Compiler, and React Compiler.
 *
 * Handles:
 * - Multi-fill stacks (Solid, Linear Gradient, Radial Gradient)
 * - Drop Shadow, Inner Shadow, Layer Blur, Backdrop Blur (Glassmorphism)
 * - Blend Modes (CSS mix-blend-mode)
 * - Strict sanitization against CSS/XML injection
 */

import type {
  BlendMode,
  DesignNode,
  FillPaint,
  GradientStop,
  NodeCssFilters,
  NodeTransitionConfig,
  VisualEffect,
} from './types';
import { isImageFillPaint, isVideoFillPaint } from './mediaFill';

export const BLEND_MODES: readonly BlendMode[] = Object.freeze([
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
]);

const BLEND_MODE_SET = new Set<string>(BLEND_MODES);

export function isBlendMode(value: unknown): value is BlendMode {
  return typeof value === 'string' && BLEND_MODE_SET.has(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const SAFE_COLOR_CHARS = /^[#a-zA-Z0-9(),.%\s/+_-]+$/;

export function sanitizeStyleColor(raw: string, fallback = 'transparent'): string {
  const cleaned = raw.replace(/[\r\n;{}<>\\]/g, '').trim();
  if (!cleaned || cleaned.length > 128) return fallback;
  if (/\/\*|\*\/|@import|\b(?:expression|url|javascript|vbscript|data|behavior)\s*[:(]/i.test(cleaned)) {
    return fallback;
  }
  if (!SAFE_COLOR_CHARS.test(cleaned)) return fallback;
  return cleaned;
}

export function isGradientStop(value: unknown): value is GradientStop {
  return (
    isRecord(value) &&
    isFiniteNumber(value.offset) &&
    value.offset >= 0 &&
    value.offset <= 1 &&
    typeof value.color === 'string' &&
    value.color.trim().length > 0 &&
    (value.opacity === undefined || (isFiniteNumber(value.opacity) && value.opacity >= 0 && value.opacity <= 1))
  );
}

export function isFillPaint(value: unknown): value is FillPaint {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) return false;
  if (value.opacity !== undefined && (!isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1)) {
    return false;
  }
  if (value.visible !== undefined && typeof value.visible !== 'boolean') return false;

  if (value.type === 'solid') {
    return typeof value.color === 'string' && value.color.trim().length > 0;
  }
  if (value.type === 'linear-gradient') {
    return (
      isFiniteNumber(value.angle) &&
      Array.isArray(value.stops) &&
      value.stops.length >= 2 &&
      value.stops.length <= 16 &&
      value.stops.every(isGradientStop)
    );
  }
  if (value.type === 'radial-gradient') {
    return (
      (value.cx === undefined || (isFiniteNumber(value.cx) && value.cx >= -2 && value.cx <= 3)) &&
      (value.cy === undefined || (isFiniteNumber(value.cy) && value.cy >= -2 && value.cy <= 3)) &&
      (value.r === undefined || (isFiniteNumber(value.r) && value.r > 0 && value.r <= 4)) &&
      Array.isArray(value.stops) &&
      value.stops.length >= 2 &&
      value.stops.length <= 16 &&
      value.stops.every(isGradientStop)
    );
  }
  if (value.type === 'image') {
    return isImageFillPaint(value);
  }
  if (value.type === 'video') {
    return isVideoFillPaint(value);
  }
  return false;
}

export function isVisualEffect(value: unknown): value is VisualEffect {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id.trim()) return false;
  if (value.visible !== undefined && typeof value.visible !== 'boolean') return false;

  if (value.type === 'drop-shadow' || value.type === 'inner-shadow') {
    return (
      isFiniteNumber(value.x) &&
      isFiniteNumber(value.y) &&
      isFiniteNumber(value.blur) && value.blur >= 0 && value.blur <= 200 &&
      (value.spread === undefined || (isFiniteNumber(value.spread) && value.spread >= -100 && value.spread <= 100)) &&
      typeof value.color === 'string' &&
      value.color.trim().length > 0
    );
  }
  if (value.type === 'layer-blur' || value.type === 'backdrop-blur') {
    return isFiniteNumber(value.radius) && value.radius >= 0 && value.radius <= 200;
  }
  return false;
}

export function roundStyleNum(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeSvgIdPart(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * Returns the active (visible) paint layers in bottom-to-top paint order for any
 * shape/path node, falling back to legacy `style.fill` if `fills` is omitted.
 */
export function getVisibleFillPaints(
  node: Extract<DesignNode, { type: 'frame' | 'rect' | 'ellipse' | 'path' }>,
): FillPaint[] {
  const custom = node.style.fills;
  if (Array.isArray(custom) && custom.length > 0) {
    return custom.filter((paint) => paint.visible !== false);
  }
  if (node.style.fill && node.style.fill !== 'none' && node.style.fill !== 'transparent') {
    return [{ id: 'legacy-fill', type: 'solid', color: node.style.fill, opacity: 1, visible: true }];
  }
  return [];
}

export function getVisibleEffects(node: DesignNode): VisualEffect[] {
  if (!Array.isArray(node.effects) || node.effects.length === 0) return [];
  return node.effects.filter((effect) => effect.visible !== false);
}

export function getBackdropBlurRadius(node: DesignNode): number {
  let maxRadius = 0;
  for (const effect of getVisibleEffects(node)) {
    if (effect.type === 'backdrop-blur' && effect.radius > maxRadius) {
      maxRadius = effect.radius;
    }
  }
  return maxRadius;
}

/**
 * Converts a CSS linear-gradient angle (0deg = bottom-to-top, 90deg = left-to-right,
 * 135deg = top-left to bottom-right) into exact SVG objectBoundingBox x1,y1,x2,y2 coords.
 */
export function computeSvgLinearGradientCoords(angleDeg: number): {
  x1: string;
  y1: string;
  x2: string;
  y2: string;
} {
  const normalized = ((angleDeg % 360) + 360) % 360;
  const rad = (normalized * Math.PI) / 180;
  // CSS angle 0deg points UP (0, -1); 90deg points RIGHT (1, 0)
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const scale = Math.max(Math.abs(dx), Math.abs(dy), 1e-6);
  const nx = dx / scale;
  const ny = dy / scale;
  const x1 = roundStyleNum((0.5 - nx * 0.5) * 100);
  const y1 = roundStyleNum((0.5 - ny * 0.5) * 100);
  const x2 = roundStyleNum((0.5 + nx * 0.5) * 100);
  const y2 = roundStyleNum((0.5 + ny * 0.5) * 100);
  return { x1: `${x1}%`, y1: `${y1}%`, x2: `${x2}%`, y2: `${y2}%` };
}

function applyStopOpacityToCssColor(color: string, opacity: number | undefined): string {
  const safe = sanitizeStyleColor(color, 'transparent');
  if (opacity === undefined || opacity >= 0.999) return safe;
  const clamped = clamp01(opacity);
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(safe);
  if (hexMatch) {
    let hex = hexMatch[1];
    if (hex.length === 3) {
      hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${roundStyleNum(clamped)})`;
  }
  return `color-mix(in srgb, ${safe} ${roundStyleNum(clamped * 100)}%, transparent)`;
}

/**
 * Formats a single FillPaint into a valid CSS background image or color expression.
 */
export function fillPaintToCssLayer(paint: FillPaint, isBottomLayer: boolean): string {
  if (paint.type === 'image' || paint.type === 'video') {
    return '';
  }
  const layerOpacity = paint.opacity ?? 1;
  if (paint.type === 'solid') {
    const color = applyStopOpacityToCssColor(paint.color, layerOpacity);
    return isBottomLayer ? color : `linear-gradient(${color}, ${color})`;
  }
  const stops = paint.stops
    .slice()
    .sort((a, b) => a.offset - b.offset)
    .map((stop) => {
      const effectiveOpacity = clamp01((stop.opacity ?? 1) * layerOpacity);
      const cssColor = applyStopOpacityToCssColor(stop.color, effectiveOpacity);
      return `${cssColor} ${roundStyleNum(stop.offset * 100)}%`;
    })
    .join(', ');

  if (paint.type === 'linear-gradient') {
    return `linear-gradient(${roundStyleNum(paint.angle)}deg, ${stops})`;
  }
  const cx = roundStyleNum((paint.cx ?? 0.5) * 100);
  const cy = roundStyleNum((paint.cy ?? 0.5) * 100);
  return `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`;
}

/**
 * Composes an ordered bottom-to-top FillPaint[] array into a CSS `background` value.
 * In CSS, earlier comma-separated layers paint ON TOP of later layers, so we reverse order.
 */
export function buildCssBackgroundFromFills(
  fills: readonly FillPaint[] | undefined,
  fallbackFill: string,
): string | null {
  if (!fills || fills.length === 0) {
    const safe = sanitizeStyleColor(fallbackFill, 'transparent');
    return safe && safe !== 'none' ? safe : null;
  }
  const visible = fills.filter(
    (paint) => paint.visible !== false && paint.type !== 'image' && paint.type !== 'video',
  );
  if (visible.length === 0) return null;
  if (visible.length === 1 && visible[0].type === 'solid') {
    return fillPaintToCssLayer(visible[0], true);
  }
  // CSS background stacks top-most first -> reverse bottom-to-top paint order
  const reversed = [...visible].reverse();
  const layers = reversed
    .map((paint, index) => fillPaintToCssLayer(paint, index === reversed.length - 1))
    .filter((layer) => layer.length > 0);
  return layers.length > 0 ? layers.join(', ') : null;
}

/**
 * Generates CSS declarations for VisualEffect[] (Drop Shadow, Inner Shadow,
 * Layer Blur, Backdrop Blur) and BlendMode.
 */
export function buildCssEffectsAndBlendDeclarations(
  node: DesignNode,
  options?: { forceVectorShadow?: boolean },
): string[] {
  const declarations: string[] = [];
  const effects = getVisibleEffects(node);
  const isBoxNode =
    !options?.forceVectorShadow &&
    (node.type === 'frame' ||
      node.type === 'rect' ||
      node.type === 'ellipse' ||
      node.type === 'image');

  const boxShadows: string[] = [];
  const filters: string[] = [];
  const backdropFilters: string[] = [];

  for (const effect of effects) {
    if (effect.type === 'drop-shadow') {
      const color = sanitizeStyleColor(effect.color, 'rgba(0, 0, 0, 0.25)');
      if (isBoxNode) {
        const spread = effect.spread ? ` ${roundStyleNum(effect.spread)}px` : '';
        boxShadows.push(
          `${roundStyleNum(effect.x)}px ${roundStyleNum(effect.y)}px ${roundStyleNum(effect.blur)}px${spread} ${color}`,
        );
      } else {
        filters.push(
          `drop-shadow(${roundStyleNum(effect.x)}px ${roundStyleNum(effect.y)}px ${roundStyleNum(effect.blur)}px ${color})`,
        );
      }
    } else if (effect.type === 'inner-shadow') {
      const color = sanitizeStyleColor(effect.color, 'rgba(0, 0, 0, 0.25)');
      const spread = effect.spread ? ` ${roundStyleNum(effect.spread)}px` : '';
      if (isBoxNode) {
        boxShadows.push(
          `inset ${roundStyleNum(effect.x)}px ${roundStyleNum(effect.y)}px ${roundStyleNum(effect.blur)}px${spread} ${color}`,
        );
      }
    } else if (effect.type === 'layer-blur' && effect.radius > 0) {
      filters.push(`blur(${roundStyleNum(effect.radius)}px)`);
    } else if (effect.type === 'backdrop-blur' && effect.radius > 0) {
      backdropFilters.push(`blur(${roundStyleNum(effect.radius)}px)`);
    }
  }

  const extraFilter = buildCssFilterString(node.cssFilters);
  if (extraFilter) {
    filters.push(extraFilter);
  }

  if (boxShadows.length > 0) {
    declarations.push(`box-shadow: ${boxShadows.join(', ')};`);
  }
  if (filters.length > 0) {
    declarations.push(`filter: ${filters.join(' ')};`);
  }
  if (backdropFilters.length > 0) {
    const val = backdropFilters.join(' ');
    declarations.push(`backdrop-filter: ${val};`);
    declarations.push(`-webkit-backdrop-filter: ${val};`);
  }
  if (node.blendMode && node.blendMode !== 'normal' && isBlendMode(node.blendMode)) {
    declarations.push(`mix-blend-mode: ${node.blendMode};`);
  }

  return declarations;
}

export function buildCssFilterString(cssFilters: NodeCssFilters | undefined): string {
  if (!cssFilters) return '';
  const parts: string[] = [];
  if (cssFilters.brightness !== undefined && cssFilters.brightness !== 100) {
    parts.push(`brightness(${roundStyleNum(cssFilters.brightness)}%)`);
  }
  if (cssFilters.contrast !== undefined && cssFilters.contrast !== 100) {
    parts.push(`contrast(${roundStyleNum(cssFilters.contrast)}%)`);
  }
  if (cssFilters.saturate !== undefined && cssFilters.saturate !== 100) {
    parts.push(`saturate(${roundStyleNum(cssFilters.saturate)}%)`);
  }
  if (cssFilters.grayscale !== undefined && cssFilters.grayscale > 0) {
    parts.push(`grayscale(${roundStyleNum(cssFilters.grayscale)}%)`);
  }
  return parts.join(' ');
}

export function buildNodeTransitionCss(transition: NodeTransitionConfig | undefined): string | null {
  if (!transition || transition.preset === 'none') return null;
  const defaultMs =
    transition.preset === 'fast'
      ? 150
      : transition.preset === 'bouncy'
        ? 360
        : 240;
  const durationMs = transition.durationMs ?? defaultMs;
  const timing =
    transition.preset === 'fast'
      ? 'ease-out'
      : transition.preset === 'bouncy'
        ? 'cubic-bezier(0.34, 1.56, 0.64, 1)'
        : 'cubic-bezier(0.22, 1, 0.36, 1)';
  const durationStr =
    transition.durationUnit === 's'
      ? `${roundStyleNum(durationMs / 1000)}s`
      : `${Math.round(durationMs)}ms`;
  return `all ${durationStr} ${timing}`;
}

export function resolveShadowPresetCss(
  preset: 'none' | 'soft' | 'medium' | 'hard' | 'neon-glow',
): string | null {
  if (preset === 'none') return 'none';
  if (preset === 'soft') return '0px 4px 12px 0px rgba(15, 23, 42, 0.18)';
  if (preset === 'medium') return '0px 12px 28px -2px rgba(15, 23, 42, 0.32)';
  if (preset === 'hard') return '0px 24px 48px -4px rgba(0, 0, 0, 0.52)';
  return '0px 0px 22px 2px rgba(0, 229, 255, 0.55)';
}

export function buildSvgPaintId(prefix: string, nodeId: string, paintIndex: number): string {
  return `${prefix}--paint--${sanitizeSvgIdPart(nodeId)}--${paintIndex}`;
}

export function buildSvgFilterId(prefix: string, nodeId: string): string {
  return `${prefix}--fx--${sanitizeSvgIdPart(nodeId)}`;
}

export function hasSvgFilterEffects(node: DesignNode): boolean {
  return getVisibleEffects(node).some(
    (fx) => fx.type === 'drop-shadow' || fx.type === 'inner-shadow' || (fx.type === 'layer-blur' && fx.radius > 0),
  );
}

export interface NodeFilterBleedMargins {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly maxBlurRadius: number;
  readonly maxBleed: number;
}

export interface SvgFilterRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Computes conservative outward bleed margins (in canvas px) required so
 * Gaussian blurs, drop shadows, and thick strokes never clip against an
 * element's bounding box or GPU tile border. Guarantees at least `3 * blurRadius`
 * on all 4 sides.
 */
export function computeNodeFilterBleedMargins(node: DesignNode): NodeFilterBleedMargins {
  const effects = getVisibleEffects(node);
  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;
  let maxBlurRadius = 0;

  // Account for stroke overhang on shapes/paths/frames.
  if ('style' in node && node.style && typeof node.style === 'object' && 'strokeWidth' in node.style) {
    const sw = typeof node.style.strokeWidth === 'number' && Number.isFinite(node.style.strokeWidth)
      ? Math.max(0, node.style.strokeWidth)
      : 0;
    if (sw > 0) {
      const strokeBleed = Math.ceil(sw * 1.5);
      top = Math.max(top, strokeBleed);
      right = Math.max(right, strokeBleed);
      bottom = Math.max(bottom, strokeBleed);
      left = Math.max(left, strokeBleed);
    }
  }

  for (const fx of effects) {
    if (fx.type === 'layer-blur' && fx.radius > 0) {
      maxBlurRadius = Math.max(maxBlurRadius, fx.radius);
      const pad = Math.ceil(fx.radius * 3);
      top += pad;
      right += pad;
      bottom += pad;
      left += pad;
    } else if (fx.type === 'drop-shadow') {
      const blur = Math.max(0, fx.blur);
      maxBlurRadius = Math.max(maxBlurRadius, blur);
      const spread = Math.max(0, fx.spread ?? 0);
      const blurPad = Math.ceil(blur * 3) + Math.ceil(spread);
      left = Math.max(left, Math.ceil(Math.max(0, -fx.x)) + blurPad);
      right = Math.max(right, Math.ceil(Math.max(0, fx.x)) + blurPad);
      top = Math.max(top, Math.ceil(Math.max(0, -fx.y)) + blurPad);
      bottom = Math.max(bottom, Math.ceil(Math.max(0, fx.y)) + blurPad);
    }
  }

  const maxBleed = Math.max(top, right, bottom, left);
  return { top, right, bottom, left, maxBlurRadius, maxBleed };
}

/**
 * Computes an explicit `filterUnits="userSpaceOnUse"` region around a node's
 * local geometry padded by `>= 3 * blurRadius` (minimum 24px safety margin)
 * so SVG Gaussian blurs & drop shadows spread smoothly without ever clipping.
 */
export function computeSvgFilterRegion(node: DesignNode): SvgFilterRegion {
  const bleed = computeNodeFilterBleedMargins(node);
  const minSafety = 24;
  const padLeft = Math.max(minSafety, bleed.left);
  const padRight = Math.max(minSafety, bleed.right);
  const padTop = Math.max(minSafety, bleed.top);
  const padBottom = Math.max(minSafety, bleed.bottom);
  const baseW = Math.max(1, node.width);
  const baseH = Math.max(1, node.height);
  return {
    x: roundStyleNum(node.x - padLeft),
    y: roundStyleNum(node.y - padTop),
    width: roundStyleNum(baseW + padLeft + padRight),
    height: roundStyleNum(baseH + padTop + padBottom),
  };
}

/**
 * Serializes SVG `<linearGradient>`, `<radialGradient>`, and `<filter>` `<defs>`
 * XML strings for a single node — used by standalone SVG/PNG visual export.
 */
export function serializeNodeSvgPaintDefs(node: DesignNode, prefix: string): string {
  const parts: string[] = [];

  if (node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse' || node.type === 'path') {
    const paints = getVisibleFillPaints(node);
    paints.forEach((paint, idx) => {
      if (paint.type === 'solid' || paint.type === 'image' || paint.type === 'video') return;
      const id = buildSvgPaintId(prefix, node.id, idx);
      const layerOpacity = clamp01(paint.opacity ?? 1);
      const stopsXml = paint.stops
        .slice()
        .sort((a, b) => a.offset - b.offset)
        .map((stop) => {
          const op = roundStyleNum(clamp01((stop.opacity ?? 1) * layerOpacity));
          const color = sanitizeStyleColor(stop.color, '#000000');
          return `<stop offset="${roundStyleNum(stop.offset * 100)}%" stop-color="${escapeXmlAttr(color)}" stop-opacity="${op}" />`;
        })
        .join('');
      if (paint.type === 'linear-gradient') {
        const coords = computeSvgLinearGradientCoords(paint.angle);
        parts.push(
          `<linearGradient id="${escapeXmlAttr(id)}" x1="${coords.x1}" y1="${coords.y1}" x2="${coords.x2}" y2="${coords.y2}">${stopsXml}</linearGradient>`,
        );
      } else {
        const cx = `${roundStyleNum((paint.cx ?? 0.5) * 100)}%`;
        const cy = `${roundStyleNum((paint.cy ?? 0.5) * 100)}%`;
        const r = `${roundStyleNum((paint.r ?? 0.5) * 100)}%`;
        parts.push(
          `<radialGradient id="${escapeXmlAttr(id)}" cx="${cx}" cy="${cy}" r="${r}">${stopsXml}</radialGradient>`,
        );
      }
    });
  }

  return parts.join('');
}

export function serializeNodeSvgStyleDefs(node: DesignNode, prefix: string): string {
  const parts: string[] = [];
  const paintDefs = serializeNodeSvgPaintDefs(node, prefix);
  if (paintDefs) {
    parts.push(paintDefs);
  }

  const effects = getVisibleEffects(node).filter(
    (fx) => fx.type === 'drop-shadow' || fx.type === 'inner-shadow' || (fx.type === 'layer-blur' && fx.radius > 0),
  );
  if (effects.length > 0) {
    const filterId = buildSvgFilterId(prefix, node.id);
    const region = computeSvgFilterRegion(node);
    const primitives: string[] = [];
    let currentResult = 'SourceGraphic';
    let step = 0;

    for (const fx of effects) {
      step += 1;
      if (fx.type === 'drop-shadow') {
        const color = sanitizeStyleColor(fx.color, 'rgba(0,0,0,0.25)');
        const stdDev = roundStyleNum(Math.max(0, fx.blur) / 2);
        const spread = roundStyleNum(fx.spread ?? 0);
        const out = `fx_ds_${step}`;
        if (Math.abs(spread) > 0.01) {
          const morphOut = `fx_ds_morph_${step}`;
          const blurOut = `fx_ds_blur_${step}`;
          const offOut = `fx_ds_off_${step}`;
          const floodOut = `fx_ds_flood_${step}`;
          const compOut = `fx_ds_comp_${step}`;
          const op = spread > 0 ? 'dilate' : 'erode';
          primitives.push(
            `<feMorphology in="SourceAlpha" operator="${op}" radius="${roundStyleNum(Math.abs(spread))}" result="${morphOut}" />`,
            `<feGaussianBlur in="${morphOut}" stdDeviation="${stdDev}" result="${blurOut}" />`,
            `<feOffset in="${blurOut}" dx="${roundStyleNum(fx.x)}" dy="${roundStyleNum(fx.y)}" result="${offOut}" />`,
            `<feFlood flood-color="${escapeXmlAttr(color)}" result="${floodOut}" />`,
            `<feComposite in="${floodOut}" in2="${offOut}" operator="in" result="${compOut}" />`,
            `<feMerge result="${out}"><feMergeNode in="${compOut}" /><feMergeNode in="${currentResult}" /></feMerge>`,
          );
        } else {
          primitives.push(
            `<feDropShadow in="${currentResult}" dx="${roundStyleNum(fx.x)}" dy="${roundStyleNum(fx.y)}" stdDeviation="${stdDev}" flood-color="${escapeXmlAttr(color)}" result="${out}" />`,
          );
        }
        currentResult = out;
      } else if (fx.type === 'inner-shadow') {
        const color = sanitizeStyleColor(fx.color, 'rgba(0,0,0,0.25)');
        const stdDev = roundStyleNum(Math.max(0, fx.blur) / 2);
        const offsetOut = `fx_is_off_${step}`;
        const blurOut = `fx_is_blur_${step}`;
        const compOut = `fx_is_comp_${step}`;
        const floodOut = `fx_is_flood_${step}`;
        const colorOut = `fx_is_color_${step}`;
        const mergeOut = `fx_is_merge_${step}`;
        primitives.push(
          `<feOffset in="SourceAlpha" dx="${roundStyleNum(fx.x)}" dy="${roundStyleNum(fx.y)}" result="${offsetOut}" />`,
          `<feGaussianBlur in="${offsetOut}" stdDeviation="${stdDev}" result="${blurOut}" />`,
          `<feComposite in="SourceAlpha" in2="${blurOut}" operator="out" result="${compOut}" />`,
          `<feFlood flood-color="${escapeXmlAttr(color)}" result="${floodOut}" />`,
          `<feComposite in="${floodOut}" in2="${compOut}" operator="in" result="${colorOut}" />`,
          `<feMerge result="${mergeOut}"><feMergeNode in="${currentResult}" /><feMergeNode in="${colorOut}" /></feMerge>`,
        );
        currentResult = mergeOut;
      } else if (fx.type === 'layer-blur' && fx.radius > 0) {
        const out = `fx_blur_${step}`;
        primitives.push(
          `<feGaussianBlur in="${currentResult}" stdDeviation="${roundStyleNum(fx.radius / 2)}" result="${out}" />`,
        );
        currentResult = out;
      }
    }

    parts.push(
      `<filter id="${escapeXmlAttr(filterId)}" filterUnits="userSpaceOnUse" x="${region.x}" y="${region.y}" width="${region.width}" height="${region.height}" color-interpolation-filters="sRGB">${primitives.join('')}</filter>`,
    );
  }

  return parts.join('');
}

/** Creates a default linear gradient fill paint. */
export function createDefaultLinearGradientFill(id?: string): Extract<FillPaint, { type: 'linear-gradient' }> {
  return {
    id: id ?? `fill-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`,
    type: 'linear-gradient',
    angle: 135,
    stops: [
      { offset: 0, color: '#6366F1', opacity: 1 },
      { offset: 1, color: '#EC4899', opacity: 1 },
    ],
    opacity: 1,
    visible: true,
  };
}

/** Creates a default radial gradient fill paint. */
export function createDefaultRadialGradientFill(id?: string): Extract<FillPaint, { type: 'radial-gradient' }> {
  return {
    id: id ?? `fill-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`,
    type: 'radial-gradient',
    cx: 0.5,
    cy: 0.5,
    r: 0.65,
    stops: [
      { offset: 0, color: '#38BDF8', opacity: 1 },
      { offset: 1, color: '#312E81', opacity: 1 },
    ],
    opacity: 1,
    visible: true,
  };
}

/** Creates a default visual effect entry. */
export function createDefaultVisualEffect(
  type: VisualEffect['type'],
  id?: string,
): VisualEffect {
  const effectId = id ?? `fx-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
  switch (type) {
    case 'drop-shadow':
      return { id: effectId, type: 'drop-shadow', x: 0, y: 12, blur: 28, spread: 0, color: 'rgba(15, 23, 42, 0.24)', visible: true };
    case 'inner-shadow':
      return { id: effectId, type: 'inner-shadow', x: 0, y: 2, blur: 8, spread: 0, color: 'rgba(15, 23, 42, 0.22)', visible: true };
    case 'layer-blur':
      return { id: effectId, type: 'layer-blur', radius: 8, visible: true };
    case 'backdrop-blur':
      return { id: effectId, type: 'backdrop-blur', radius: 16, visible: true };
  }
}

export interface ParsedColorWithAlpha {
  readonly hex: string;
  readonly alpha: number;
  readonly isTransparent: boolean;
}

function channelToHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, '0').toUpperCase();
}

export function isTransparentColor(raw: string | undefined): boolean {
  if (!raw) return true;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'none' || trimmed === 'transparent' || trimmed === '#00000000' || trimmed === '#0000') {
    return true;
  }
  const rgbaMatch = /^rgba\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(trimmed);
  if (rgbaMatch && Number(rgbaMatch[4]) <= 0) return true;
  const hex8Match = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(trimmed);
  if (hex8Match && parseInt(hex8Match[2], 16) === 0) return true;
  return false;
}

export function parseColorWithAlpha(raw: string | undefined, fallbackHex = '#8B7CF6'): ParsedColorWithAlpha {
  const safeFallback = /^#[0-9a-f]{6}$/i.test(fallbackHex) ? fallbackHex.toUpperCase() : '#8B7CF6';
  if (!raw) return { hex: safeFallback, alpha: 0, isTransparent: true };
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'none' || lower === 'transparent') {
    return { hex: safeFallback, alpha: 0, isTransparent: true };
  }

  const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (hex3) {
    const [r, g, b] = hex3[1];
    return { hex: `#${r}${r}${g}${g}${b}${b}`.toUpperCase(), alpha: 1, isTransparent: false };
  }

  const hex4 = /^#([0-9a-f]{4})$/i.exec(trimmed);
  if (hex4) {
    const [r, g, b, a] = hex4[1];
    const alpha = roundStyleNum(parseInt(a + a, 16) / 255);
    return {
      hex: `#${r}${r}${g}${g}${b}${b}`.toUpperCase(),
      alpha,
      isTransparent: alpha <= 0,
    };
  }

  const hex6 = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (hex6) {
    return { hex: `#${hex6[1]}`.toUpperCase(), alpha: 1, isTransparent: false };
  }

  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(trimmed);
  if (hex8) {
    const alpha = roundStyleNum(parseInt(hex8[2], 16) / 255);
    return {
      hex: `#${hex8[1]}`.toUpperCase(),
      alpha,
      isTransparent: alpha <= 0,
    };
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(trimmed);
  if (rgbMatch) {
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    let alpha = 1;
    if (rgbMatch[4] !== undefined) {
      alpha = rgbMatch[4].endsWith('%')
        ? clamp01(parseFloat(rgbMatch[4]) / 100)
        : clamp01(Number(rgbMatch[4]));
    }
    const roundedAlpha = roundStyleNum(alpha);
    return {
      hex: `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`,
      alpha: roundedAlpha,
      isTransparent: roundedAlpha <= 0,
    };
  }

  return { hex: safeFallback, alpha: 1, isTransparent: false };
}

export interface RgbaColorChannels {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/**
 * Parses CSS color strings (#RGB, #RGBA, #RRGGBB, #RRGGBBAA, rgb(), rgba())
 * into numeric RGBA channels. Returns `null` for keywords like `'transparent'`
 * or `'none'` so callers (such as the Motion interpolator) can adopt the
 * paired keyframe's RGB channels with alpha 0.
 */
export function parseCssColorRgba(raw: string | undefined): RgbaColorChannels | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (!trimmed || lower === 'none' || lower === 'transparent') return null;

  const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed);
  if (hex3) {
    const [r, g, b] = hex3[1];
    return {
      r: parseInt(r + r, 16),
      g: parseInt(g + g, 16),
      b: parseInt(b + b, 16),
      a: 1,
    };
  }

  const hex4 = /^#([0-9a-f]{4})$/i.exec(trimmed);
  if (hex4) {
    const [r, g, b, a] = hex4[1];
    return {
      r: parseInt(r + r, 16),
      g: parseInt(g + g, 16),
      b: parseInt(b + b, 16),
      a: clamp01(parseInt(a + a, 16) / 255),
    };
  }

  const hex6 = /^#([0-9a-f]{6})$/i.exec(trimmed);
  if (hex6) {
    return {
      r: parseInt(hex6[1].slice(0, 2), 16),
      g: parseInt(hex6[1].slice(2, 4), 16),
      b: parseInt(hex6[1].slice(4, 6), 16),
      a: 1,
    };
  }

  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(trimmed);
  if (hex8) {
    return {
      r: parseInt(hex8[1].slice(0, 2), 16),
      g: parseInt(hex8[1].slice(2, 4), 16),
      b: parseInt(hex8[1].slice(4, 6), 16),
      a: clamp01(parseInt(hex8[2], 16) / 255),
    };
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(trimmed);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))));
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      a = rgbMatch[4].endsWith('%')
        ? clamp01(parseFloat(rgbMatch[4]) / 100)
        : clamp01(Number(rgbMatch[4]));
    }
    return { r, g, b, a };
  }

  return null;
}

/**
 * Formats a color with explicit alpha. Always preserves original RGB channels
 * as `rgba(r, g, b, 0)` when alpha reaches 0 (never degrades to `'transparent'`)
 * so Alpha keyframe interpolation stays smooth with zero color snapping or darkening.
 */
export function formatColorWithAlpha(hex: string, alpha: number): string {
  const clamped = Math.round(clamp01(alpha) * 1000) / 1000;
  const parsed = parseColorWithAlpha(hex, '#8B7CF6');
  if (clamped >= 0.999) return parsed.hex;
  const r = parseInt(parsed.hex.slice(1, 3), 16);
  const g = parseInt(parsed.hex.slice(3, 5), 16);
  const b = parseInt(parsed.hex.slice(5, 7), 16);
  const safeAlpha = clamped <= 0 ? 0 : clamped;
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
}

export type ShadowPresetId = 'none' | 'soft' | 'medium' | 'deep' | 'neon-glow';

export interface ShadowPresetDefinition {
  readonly id: ShadowPresetId;
  readonly label: string;
  readonly shadow: Omit<Extract<VisualEffect, { type: 'drop-shadow' }>, 'id' | 'type' | 'visible'> | null;
}

export const SHADOW_PRESETS: readonly ShadowPresetDefinition[] = Object.freeze([
  { id: 'none', label: 'None', shadow: null },
  { id: 'soft', label: 'Soft', shadow: { x: 0, y: 4, blur: 12, spread: 0, color: 'rgba(15, 23, 42, 0.18)' } },
  { id: 'medium', label: 'Medium', shadow: { x: 0, y: 12, blur: 28, spread: -2, color: 'rgba(15, 23, 42, 0.32)' } },
  { id: 'deep', label: 'Deep', shadow: { x: 0, y: 24, blur: 48, spread: -4, color: 'rgba(0, 0, 0, 0.52)' } },
  { id: 'neon-glow', label: 'Neon Glow', shadow: { x: 0, y: 0, blur: 22, spread: 2, color: 'rgba(0, 229, 255, 0.55)' } },
]);

export function detectShadowPreset(effects: readonly VisualEffect[] | undefined): ShadowPresetId {
  const activeDrop = (effects ?? []).find((fx): fx is Extract<VisualEffect, { type: 'drop-shadow' }> =>
    fx.type === 'drop-shadow' && fx.visible !== false,
  );
  if (!activeDrop) return 'none';
  for (const preset of SHADOW_PRESETS) {
    if (!preset.shadow) continue;
    if (
      preset.shadow.x === activeDrop.x &&
      preset.shadow.y === activeDrop.y &&
      preset.shadow.blur === activeDrop.blur &&
      preset.shadow.color.toLowerCase() === activeDrop.color.toLowerCase()
    ) {
      return preset.id;
    }
  }
  return 'medium';
}

export function applyShadowPresetToEffects(
  effects: readonly VisualEffect[] | undefined,
  presetId: ShadowPresetId,
): VisualEffect[] | undefined {
  const retained = (effects ?? []).filter((fx) => fx.type !== 'drop-shadow');
  const preset = SHADOW_PRESETS.find((item) => item.id === presetId);
  if (!preset || !preset.shadow) {
    return retained.length > 0 ? retained : undefined;
  }
  const nextShadow: VisualEffect = {
    id: `fx-shadow-${presetId}`,
    type: 'drop-shadow',
    ...preset.shadow,
    visible: true,
  };
  return [nextShadow, ...retained];
}

