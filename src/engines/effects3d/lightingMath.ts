import {
  clampElevation,
  clampNumber,
  normalizeAzimuth,
  round3d,
  sanitizeSurface3DColor,
  type LightingVector,
} from './types';

export interface RgbChannels {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/**
 * Converts spherical light coordinates `(azimuth, elevation)` into a normalized
 * 3D unit light vector `(lx, ly, lz)` and aligned screen-space highlight/shadow
 * offsets matching SVG `<feDistantLight>` conventions:
 * - `0°`   = Right (+X)
 * - `90°`  = Bottom (+Y)
 * - `180°` = Left (-X)
 * - `270°` = Top (-Y)
 * - `225°` = Top-Left (classic studio key light)
 */
export function computeLightingVector(azimuthInput: number, elevationInput: number): LightingVector {
  const azimuth = normalizeAzimuth(azimuthInput);
  const elevation = clampElevation(elevationInput);
  const azimuthRad = (azimuth * Math.PI) / 180;
  const elevationRad = (elevation * Math.PI) / 180;

  const cosEl = Math.cos(elevationRad);
  const sinEl = Math.sin(elevationRad);
  const cosAz = Math.cos(azimuthRad);
  const sinAz = Math.sin(azimuthRad);

  const lx = cosAz * cosEl;
  const ly = sinAz * cosEl;
  const lz = sinEl;

  // CSS linear-gradient angle sweeping FROM the light-facing edge TOWARD the shadow side:
  // az=225° (top-left) -> 135deg (top-left to bottom-right)
  // az=270° (top)      -> 180deg (top to bottom)
  // az=0°   (right)    -> 270deg (right to left)
  // az=90°  (bottom)   -> 0deg   (bottom to top)
  // az=180° (left)     -> 90deg  (left to right)
  const specularAngleDeg = normalizeAzimuth(azimuth - 90);

  // CSS `inset +x +y` draws inside from LEFT (+x) and TOP (+y).
  // When light is at Top-Left (lx < 0, ly < 0), highlight sits on Top-Left -> (-lx, -ly) > 0.
  const highlightOffsetX = -lx;
  const highlightOffsetY = -ly;
  const shadowOffsetX = lx;
  const shadowOffsetY = ly;

  // Outer drop shadows project AWAY from the light source: when light is Top-Left, shadow is Bottom-Right (+x, +y).
  const outerShadowOffsetX = -lx;
  const outerShadowOffsetY = -ly;

  return {
    azimuth,
    elevation,
    azimuthRad,
    elevationRad,
    lx,
    ly,
    lz,
    specularAngleDeg,
    highlightOffsetX,
    highlightOffsetY,
    shadowOffsetX,
    shadowOffsetY,
    outerShadowOffsetX,
    outerShadowOffsetY,
    horizonFactor: cosEl,
  };
}

export function parseColorRgb(raw: string, fallback: RgbChannels): RgbChannels {
  const safe = sanitizeSurface3DColor(raw, '');
  if (!safe) return fallback;

  const hex3 = /^#([0-9a-f]{3})$/i.exec(safe);
  if (hex3) {
    const [r, g, b] = hex3[1];
    return {
      r: parseInt(r + r, 16),
      g: parseInt(g + g, 16),
      b: parseInt(b + b, 16),
      a: 1,
    };
  }

  const hex6 = /^#([0-9a-f]{6})$/i.exec(safe);
  if (hex6) {
    return {
      r: parseInt(hex6[1].slice(0, 2), 16),
      g: parseInt(hex6[1].slice(2, 4), 16),
      b: parseInt(hex6[1].slice(4, 6), 16),
      a: 1,
    };
  }

  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(safe);
  if (hex8) {
    return {
      r: parseInt(hex8[1].slice(0, 2), 16),
      g: parseInt(hex8[1].slice(2, 4), 16),
      b: parseInt(hex8[1].slice(4, 6), 16),
      a: clampNumber(parseInt(hex8[2], 16) / 255, 0, 1, 1),
    };
  }

  const rgbMatch =
    /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(
      safe,
    );
  if (rgbMatch) {
    const r = Math.round(clampNumber(Number(rgbMatch[1]), 0, 255, fallback.r));
    const g = Math.round(clampNumber(Number(rgbMatch[2]), 0, 255, fallback.g));
    const b = Math.round(clampNumber(Number(rgbMatch[3]), 0, 255, fallback.b));
    let a = 1;
    if (rgbMatch[4] !== undefined) {
      a = rgbMatch[4].endsWith('%')
        ? clampNumber(parseFloat(rgbMatch[4]) / 100, 0, 1, 1)
        : clampNumber(Number(rgbMatch[4]), 0, 1, 1);
    }
    return { r, g, b, a };
  }

  return fallback;
}

const WHITE_FALLBACK: RgbChannels = Object.freeze({ r: 255, g: 255, b: 255, a: 1 });
const DARK_FALLBACK: RgbChannels = Object.freeze({ r: 15, g: 23, b: 42, a: 1 });

export function toAlphaRgba(
  rawColor: string,
  targetAlpha: number,
  tone: 'light' | 'shadow' = 'light',
): string {
  const fallback = tone === 'light' ? WHITE_FALLBACK : DARK_FALLBACK;
  const rgb = parseColorRgb(rawColor, fallback);
  const alpha = round3d(clampNumber(targetAlpha * rgb.a, 0, 1, 0));
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha})`;
}

export function toSvgLightingHex(rawColor: string, tone: 'light' | 'shadow' = 'light'): string {
  const fallback = tone === 'light' ? WHITE_FALLBACK : DARK_FALLBACK;
  const rgb = parseColorRgb(rawColor, fallback);
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(rgb.r)}${hex(rgb.g)}${hex(rgb.b)}`;
}
