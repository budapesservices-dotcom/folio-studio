import { parseCssColorRgba } from '../../core/document/styling';
import { channelToHex, clamp, roundTo3 } from './evaluator/math';

function isKeywordTransparent(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return !lower || lower === 'transparent' || lower === 'none';
}

/**
 * Interpolates CSS colors for both keyframe sampling and composable motion layers.
 * Transparent endpoints borrow the paired color's RGB channels to avoid dark flashes.
 */
export function interpolateColor(from: string, to: string, t: number): string {
  let a = parseCssColorRgba(from);
  let b = parseCssColorRgba(to);

  if (!a && !b) {
    if (isKeywordTransparent(from) && isKeywordTransparent(to)) {
      return 'rgba(0, 0, 0, 0)';
    }
    return t < 0.5 ? from : to;
  }

  if (!a && b && isKeywordTransparent(from)) {
    a = { r: b.r, g: b.g, b: b.b, a: 0 };
  } else if (!b && a && isKeywordTransparent(to)) {
    b = { r: a.r, g: a.g, b: a.b, a: 0 };
  }

  if (!a || !b) return t < 0.5 ? from : to;

  const clampedT = clamp(t, 0, 1);
  const r = clamp(Math.round(a.r + (b.r - a.r) * clampedT), 0, 255);
  const g = clamp(Math.round(a.g + (b.g - a.g) * clampedT), 0, 255);
  const bl = clamp(Math.round(a.b + (b.b - a.b) * clampedT), 0, 255);
  const alpha = roundTo3(clamp(a.a + (b.a - a.a) * clampedT, 0, 1));
  if (alpha < 0.999) {
    return `rgba(${r}, ${g}, ${bl}, ${alpha <= 0 ? 0 : alpha})`;
  }
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(bl)}`;
}
