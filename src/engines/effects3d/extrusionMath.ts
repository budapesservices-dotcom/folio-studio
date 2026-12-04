import type { DesignNode } from '../../core/document/types';
import { computeLightingVector, parseColorRgb, toAlphaRgba, type RgbChannels } from './lightingMath';
import {
  DEFAULT_SURFACE_3D_EXTRUSION,
  SURFACE_3D_LIMITS,
  clampNumber,
  clampSurface3D,
  isSurface3DActive,
  round3d,
  sanitizeSurface3DColor,
  type ExtrusionGeometry,
  type ExtrusionStep,
  type NodeSurface3D,
  type Surface3DLighting,
} from './types';

const NEUTRAL_SLATE_RGB: RgbChannels = Object.freeze({ r: 51, g: 65, b: 85, a: 1 });
const DEFAULT_SLATE_HEX = '#334155';

const EMPTY_EXTRUSION_GEOMETRY: ExtrusionGeometry = Object.freeze({
  active: false,
  ex: 0,
  ey: 0,
  depth: 0,
  baseSideColor: DEFAULT_SLATE_HEX,
  steps: Object.freeze([]),
  castShadow: null,
});

function toHexByte(n: number): string {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

function mixRgb(a: RgbChannels, b: RgbChannels, t: number): RgbChannels {
  const k = clampNumber(t, 0, 1, 0);
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
    a: clampNumber(a.a + (b.a - a.a) * k, 0, 1, 1),
  };
}

/**
 * Extracts a usable solid fill color from a node for auto-shaded 3D extrusion.
 * Returns `undefined` for gradients, images, transparent/none fills, or groups so
 * `extrusionMath` falls back cleanly to custom `extrusion.color` or neutral slate.
 */
export function resolveNodeSolidFillColor(node: DesignNode | undefined): string | undefined {
  if (!node) return undefined;
  if (
    node.type === 'rect' ||
    node.type === 'frame' ||
    node.type === 'ellipse' ||
    node.type === 'path'
  ) {
    const fills = node.style.fills;
    if (Array.isArray(fills) && fills.length > 0) {
      for (const paint of fills) {
        if (paint.visible === false) continue;
        if (paint.type === 'solid') {
          const safe = sanitizeSurface3DColor(paint.color, '');
          if (safe) return safe;
        }
        // Top-most visible paint is a gradient -> fall back cleanly
        return undefined;
      }
    }
    const rawFill = node.style.fill;
    if (rawFill && rawFill !== 'none' && rawFill !== 'transparent' && rawFill !== '#00000000') {
      const safe = sanitizeSurface3DColor(rawFill, '');
      if (safe) return safe;
    }
    return undefined;
  }
  if (node.type === 'text') {
    const safe = sanitizeSurface3DColor(node.style.fill, '');
    return safe || undefined;
  }
  return undefined;
}

/**
 * Returns true when 3D extrusion is enabled and has non-zero depth.
 */
export function isSurface3DExtrusionActive(surface3d: NodeSurface3D | undefined): boolean {
  if (!isSurface3DActive(surface3d)) return false;
  const ext = surface3d?.extrusion;
  if (!ext || !ext.enabled) return false;
  return typeof ext.depth === 'number' && Number.isFinite(ext.depth) && ext.depth > 0.01;
}

/**
 * Derives an auto-shaded physical side wall color from the node's base fill
 * and the 3D light vector (or falls back cleanly to `customColor` / neutral slate).
 */
export function computeAutoShadedExtrusionColor(
  baseFillColor: string | undefined,
  lighting: Surface3DLighting,
  shadeStrength: number,
  autoShade: boolean,
  customColor?: string,
): { readonly nearHex: string; readonly farHex: string } {
  const safeCustom = sanitizeSurface3DColor(
    customColor,
    DEFAULT_SURFACE_3D_EXTRUSION.color ?? DEFAULT_SLATE_HEX,
  );
  const strengthNorm = clampNumber(shadeStrength, 0, 100, 58) / 100;
  const vec = computeLightingVector(lighting.azimuth, lighting.elevation);
  const shadowRgb = parseColorRgb(lighting.shadowColor, NEUTRAL_SLATE_RGB);
  const lightRgb = parseColorRgb(lighting.lightColor, { r: 255, g: 255, b: 255, a: 1 });

  if (!autoShade) {
    const baseRgb = parseColorRgb(safeCustom, NEUTRAL_SLATE_RGB);
    const farRgb = mixRgb(baseRgb, shadowRgb, Math.min(0.45, strengthNorm * 0.35));
    return {
      nearHex: rgbToHex(baseRgb.r, baseRgb.g, baseRgb.b),
      farHex: rgbToHex(farRgb.r, farRgb.g, farRgb.b),
    };
  }

  const safeBaseFill = baseFillColor ? sanitizeSurface3DColor(baseFillColor, '') : '';
  const sourceRgb = safeBaseFill
    ? parseColorRgb(safeBaseFill, NEUTRAL_SLATE_RGB)
    : parseColorRgb(safeCustom, NEUTRAL_SLATE_RGB);

  // Perceived luminance determines whether to shade darker (light/mid fills) or lift subtly (very dark fills)
  const luminance = (0.2126 * sourceRgb.r + 0.7152 * sourceRgb.g + 0.0722 * sourceRgb.b) / 255;
  const lightElevationMod = 0.85 + (1 - vec.lz) * 0.3;
  const intensityMod = 0.65 + (clampNumber(lighting.intensity, 0, 100, 62) / 100) * 0.45;
  const ambientLift = (clampNumber(lighting.ambient, 0, 100, 38) / 100) * 0.16;

  if (luminance < 0.14) {
    // Very dark surface: subtly lift near wall with light tint so extrusion stays legible, darken toward back
    const nearLift = Math.min(0.32, (0.1 + strengthNorm * 0.2) * intensityMod);
    const nearRgb = mixRgb(sourceRgb, lightRgb, nearLift);
    const farRgb = mixRgb(sourceRgb, shadowRgb, Math.min(0.5, 0.2 + strengthNorm * 0.25));
    return {
      nearHex: rgbToHex(nearRgb.r, nearRgb.g, nearRgb.b),
      farHex: rgbToHex(farRgb.r, farRgb.g, farRgb.b),
    };
  }

  const nearShade = clampNumber(
    (0.14 + strengthNorm * 0.28) * lightElevationMod * intensityMod - ambientLift * 0.5,
    0.08,
    0.58,
    0.24,
  );
  const farShade = clampNumber(
    (0.28 + strengthNorm * 0.44) * lightElevationMod * intensityMod - ambientLift * 0.35,
    0.16,
    0.78,
    0.44,
  );

  const nearRgb = mixRgb(sourceRgb, shadowRgb, nearShade);
  const farRgb = mixRgb(sourceRgb, shadowRgb, farShade);
  return {
    nearHex: rgbToHex(nearRgb.r, nearRgb.g, nearRgb.b),
    farHex: rgbToHex(farRgb.r, farRgb.g, farRgb.b),
  };
}

/**
 * Computes deterministic extrusion direction vector `(ex, ey)`, stepped layer
 * coordinates + colors, and grounded base cast shadow from lighting + optional tilt.
 */
export function computeExtrusionGeometry(
  surface3d: NodeSurface3D | undefined,
  baseFillColor?: string,
  maxStepsOverride?: number,
): ExtrusionGeometry {
  if (!isSurface3DExtrusionActive(surface3d)) {
    return EMPTY_EXTRUSION_GEOMETRY;
  }

  const cfg = clampSurface3D(surface3d);
  const ext = cfg.extrusion!;
  const depth = round3d(
    clampNumber(ext.depth, SURFACE_3D_LIMITS.extrusionDepthMin, SURFACE_3D_LIMITS.extrusionDepthMax, 0),
  );
  if (depth <= 0.01) {
    return EMPTY_EXTRUSION_GEOMETRY;
  }

  const vec = computeLightingVector(cfg.lighting.azimuth, cfg.lighting.elevation);

  // Project extrusion away from light azimuth (`-cosAz, -sinAz`).
  let dirX = -Math.cos(vec.azimuthRad);
  let dirY = -Math.sin(vec.azimuthRad);

  // When 3D tilt is active, blend in physical back-face perspective offset so
  // rotating the card shifts which edge exposes its physical thickness.
  if (cfg.tilt?.enabled) {
    const rxRad = (cfg.tilt.rotateX * Math.PI) / 180;
    const ryRad = (cfg.tilt.rotateY * Math.PI) / 180;
    const tiltMag = Math.hypot(cfg.tilt.rotateX, cfg.tilt.rotateY);
    if (tiltMag > 1) {
      const tiltBlend = Math.min(0.68, tiltMag / 42);
      const tx = -Math.sin(ryRad);
      const ty = Math.sin(rxRad);
      const tLen = Math.hypot(tx, ty);
      if (tLen > 0.001) {
        dirX = dirX * (1 - tiltBlend) + (tx / tLen) * tiltBlend;
        dirY = dirY * (1 - tiltBlend) + (ty / tLen) * tiltBlend;
      }
    }
  }

  const normLen = Math.hypot(dirX, dirY);
  const ex = normLen > 0.001 ? round3d(dirX / normLen) : 0.71;
  const ey = normLen > 0.001 ? round3d(dirY / normLen) : 0.71;

  const { nearHex, farHex } = computeAutoShadedExtrusionColor(
    baseFillColor,
    cfg.lighting,
    ext.shadeStrength,
    ext.autoShade,
    ext.color,
  );
  const nearRgb = parseColorRgb(nearHex, NEUTRAL_SLATE_RGB);
  const farRgb = parseColorRgb(farHex, NEUTRAL_SLATE_RGB);

  const rawSteps = Math.max(1, Math.round(depth));
  const stepCap = maxStepsOverride !== undefined ? Math.max(1, Math.round(maxStepsOverride)) : 48;
  const stepCount = Math.min(stepCap, rawSteps);
  const steps: ExtrusionStep[] = [];

  for (let i = 1; i <= stepCount; i += 1) {
    const progress = i / stepCount;
    const dist = depth * progress;
    const stepRgb = mixRgb(nearRgb, farRgb, progress);
    steps.push({
      dx: round3d(ex * dist),
      dy: round3d(ey * dist),
      color: rgbToHex(stepRgb.r, stepRgb.g, stepRgb.b),
    });
  }

  const shadowIntensity = clampNumber(cfg.lighting.intensity, 0, 100, 62) / 100;
  const ambientNorm = clampNumber(cfg.lighting.ambient, 0, 100, 38) / 100;
  const castAlpha = Math.min(0.48, (0.16 + (ext.shadeStrength / 100) * 0.26) * shadowIntensity * (1.1 - ambientNorm * 0.4));
  const castShadow =
    castAlpha > 0.015
      ? {
          dx: round3d(ex * (depth + Math.max(2, depth * 0.25))),
          dy: round3d(ey * (depth + Math.max(2, depth * 0.25))),
          blurStdDev: round3d(Math.max(2, depth * 0.45)),
          colorRgba: toAlphaRgba(cfg.lighting.shadowColor, castAlpha, 'shadow'),
        }
      : null;

  return {
    active: true,
    ex,
    ey,
    depth,
    baseSideColor: nearHex,
    steps,
    castShadow,
  };
}
