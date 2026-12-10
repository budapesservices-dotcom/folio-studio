/**
 * Unified Transform Kernel — Single Authoritative 9-Point Reference Origin Resolver.
 *
 * Drives all 9 anchor points consistently across:
 *   - Inspector X/Y coordinate display & editing
 *   - Inspector W/H resizing & aspect-ratio lock
 *   - Inspector & Canvas Rotation
 *   - Canvas Drag Resize & Scale Tool (K)
 *   - Animation Engine transform-origin & parent-child inheritance
 *   - Node Logic Transform & Set in Canvas
 *   - HTML/CSS & React Export (`transform-origin`)
 *
 * Guarantees zero visual jump when switching Reference Origin (even on rotated nodes!).
 */

import { applyMatrixToPoint, composeTransformAroundPivot, roundTransformNum } from './matrix2d';
import type {
  Bounds2D,
  OriginFactors,
  Point2D,
  ReferenceOrigin,
  ReferenceOriginCode,
  ReferenceOriginInput,
} from './types';

export const REFERENCE_ORIGIN_LIST: readonly ReferenceOrigin[] = Object.freeze([
  'top-left',
  'top-center',
  'top-right',
  'center-left',
  'center',
  'center-right',
  'bottom-left',
  'bottom-center',
  'bottom-right',
]);

export const DEFAULT_TRANSFORM_ORIGIN: ReferenceOrigin = 'center';
export const DEFAULT_INSPECTOR_ORIGIN: ReferenceOrigin = 'top-left';

const ORIGIN_TO_FACTORS: Readonly<Record<ReferenceOrigin, OriginFactors>> = Object.freeze({
  'top-left': { fx: 0, fy: 0 },
  'top-center': { fx: 0.5, fy: 0 },
  'top-right': { fx: 1, fy: 0 },
  'center-left': { fx: 0, fy: 0.5 },
  center: { fx: 0.5, fy: 0.5 },
  'center-right': { fx: 1, fy: 0.5 },
  'bottom-left': { fx: 0, fy: 1 },
  'bottom-center': { fx: 0.5, fy: 1 },
  'bottom-right': { fx: 1, fy: 1 },
});

const CODE_TO_ORIGIN: Readonly<Record<ReferenceOriginCode, ReferenceOrigin>> = Object.freeze({
  tl: 'top-left',
  tc: 'top-center',
  tr: 'top-right',
  ml: 'center-left',
  c: 'center',
  mr: 'center-right',
  bl: 'bottom-left',
  bc: 'bottom-center',
  br: 'bottom-right',
});

const ORIGIN_TO_CODE: Readonly<Record<ReferenceOrigin, ReferenceOriginCode>> = Object.freeze({
  'top-left': 'tl',
  'top-center': 'tc',
  'top-right': 'tr',
  'center-left': 'ml',
  center: 'c',
  'center-right': 'mr',
  'bottom-left': 'bl',
  'bottom-center': 'bc',
  'bottom-right': 'br',
});

const ORIGIN_TO_CSS: Readonly<Record<ReferenceOrigin, string>> = Object.freeze({
  'top-left': '0% 0%',
  'top-center': '50% 0%',
  'top-right': '100% 0%',
  'center-left': '0% 50%',
  center: '50% 50%',
  'center-right': '100% 50%',
  'bottom-left': '0% 100%',
  'bottom-center': '50% 100%',
  'bottom-right': '100% 100%',
});

const ORIGIN_LABELS: Readonly<Record<ReferenceOrigin, string>> = Object.freeze({
  'top-left': 'Top Left',
  'top-center': 'Top Center',
  'top-right': 'Top Right',
  'center-left': 'Center Left',
  center: 'Center',
  'center-right': 'Center Right',
  'bottom-left': 'Bottom Left',
  'bottom-center': 'Bottom Center',
  'bottom-right': 'Bottom Right',
});

export function isReferenceOrigin(value: unknown): value is ReferenceOrigin {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ORIGIN_TO_FACTORS, value);
}

/**
 * Normalizes any Reference Origin representation (canonical name, compact code `tl..br`,
 * or CSS percentage/keyword pair like `"0% 0%"`, `"left top"`, `"50% 50%"`) into a
 * canonical `ReferenceOrigin`.
 */
export function normalizeReferenceOrigin(
  input: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): ReferenceOrigin {
  if (!input || typeof input !== 'string') return fallback;
  const trimmed = input.trim().toLowerCase();
  if (isReferenceOrigin(trimmed)) return trimmed;
  if (trimmed in CODE_TO_ORIGIN) {
    return CODE_TO_ORIGIN[trimmed as ReferenceOriginCode];
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1 && parts[0] === 'center') return 'center';
  if (parts.length >= 2) {
    const [rawX, rawY] = parts;
    const h =
      rawX === 'left' || rawX === '0' || rawX === '0%' || rawX === '0px'
        ? 'left'
        : rawX === 'right' || rawX === '100%'
          ? 'right'
          : rawX === 'center' || rawX === '50%'
            ? 'center'
            : null;
    const v =
      rawY === 'top' || rawY === '0' || rawY === '0%' || rawY === '0px'
        ? 'top'
        : rawY === 'bottom' || rawY === '100%'
          ? 'bottom'
          : rawY === 'center' || rawY === '50%'
            ? 'center'
            : null;
    if (h && v) {
      if (v === 'center' && h === 'center') return 'center';
      return `${v}-${h}` as ReferenceOrigin;
    }
  }
  return fallback;
}

export function toReferenceOriginCode(
  origin: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): ReferenceOriginCode {
  return ORIGIN_TO_CODE[normalizeReferenceOrigin(origin, fallback)];
}

export function toCssTransformOrigin(
  origin: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): string {
  return ORIGIN_TO_CSS[normalizeReferenceOrigin(origin, fallback)];
}

export function getReferenceOriginLabel(
  origin: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): string {
  return ORIGIN_LABELS[normalizeReferenceOrigin(origin, fallback)];
}

export function getReferenceOriginFactors(
  origin: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): OriginFactors {
  return ORIGIN_TO_FACTORS[normalizeReferenceOrigin(origin, fallback)];
}

/** Local origin offset `(ox, oy)` relative to box top-left `(0, 0)`. */
export function resolveOriginPointLocal(
  width: number,
  height: number,
  origin: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): Point2D {
  const { fx, fy } = getReferenceOriginFactors(origin, fallback);
  return {
    x: width * fx,
    y: height * fy,
  };
}

/** World/document-space coordinates of the Reference Origin point inside an unrotated box. */
export function resolveOriginPointInBox(
  bounds: Bounds2D,
  origin: ReferenceOriginInput | string | null | undefined,
  fallback: ReferenceOrigin = DEFAULT_TRANSFORM_ORIGIN,
): Point2D {
  const { fx, fy } = getReferenceOriginFactors(origin, fallback);
  return {
    x: bounds.x + bounds.width * fx,
    y: bounds.y + bounds.height * fy,
  };
}

/**
 * Returns the displayed X/Y coordinates of a box relative to the chosen 9-point Reference Origin.
 */
export function getAnchorCoordinatesForOrigin(
  bounds: Bounds2D,
  origin: ReferenceOriginInput,
): Point2D {
  const pt = resolveOriginPointInBox(bounds, origin, DEFAULT_INSPECTOR_ORIGIN);
  return {
    x: roundTransformNum(pt.x, 2),
    y: roundTransformNum(pt.y, 2),
  };
}

/**
 * Converts an edited Reference-Origin X or Y value back into canonical top-left `x` or `y`.
 */
export function computePositionPatchForReferenceOrigin(
  bounds: Bounds2D,
  origin: ReferenceOriginInput,
  axis: 'x' | 'y',
  referenceValue: number,
): Partial<Pick<Bounds2D, 'x' | 'y'>> {
  const { fx, fy } = getReferenceOriginFactors(origin, DEFAULT_INSPECTOR_ORIGIN);
  if (axis === 'x') {
    return { x: roundTransformNum(referenceValue - bounds.width * fx, 2) };
  }
  return { y: roundTransformNum(referenceValue - bounds.height * fy, 2) };
}

/**
 * Computes `{ x, y, width, height }` when resizing a box so the selected 9-point
 * Reference Origin remains pinned in world space (even when rotated!).
 */
export function computeResizePatchForReferenceOrigin(
  bounds: Bounds2D,
  origin: ReferenceOriginInput,
  nextWidth: number,
  nextHeight: number,
  rotationDeg = 0,
  rotationOrigin?: ReferenceOriginInput | null,
): Bounds2D {
  const { fx, fy } = getReferenceOriginFactors(origin, DEFAULT_INSPECTOR_ORIGIN);
  const safeW = Math.max(1, nextWidth);
  const safeH = Math.max(1, nextHeight);

  if (Math.abs(rotationDeg) < 1e-6) {
    const anchorX = bounds.x + bounds.width * fx;
    const anchorY = bounds.y + bounds.height * fy;
    return {
      x: roundTransformNum(anchorX - safeW * fx, 2),
      y: roundTransformNum(anchorY - safeH * fy, 2),
      width: roundTransformNum(safeW, 2),
      height: roundTransformNum(safeH, 2),
    };
  }

  // Canonical static rotation pivots around `rotationOrigin` (callers pass `node.transformOrigin ?? 'center'`;
  // defaults to `'center'` when omitted for backward compatibility with center-rotated boxes).
  // Pin the world position of `origin` so resizing never drifts the pinned anchor!
  const rotFactors = getReferenceOriginFactors(rotationOrigin ?? DEFAULT_TRANSFORM_ORIGIN, DEFAULT_TRANSFORM_ORIGIN);
  const rfx = rotFactors.fx;
  const rfy = rotFactors.fy;

  const oldRotPivotX = bounds.x + bounds.width * rfx;
  const oldRotPivotY = bounds.y + bounds.height * rfy;
  const oldLocalAnchor: Point2D = {
    x: bounds.x + bounds.width * fx,
    y: bounds.y + bounds.height * fy,
  };
  const oldRotMatrix = composeTransformAroundPivot({
    pivotX: oldRotPivotX,
    pivotY: oldRotPivotY,
    rotationDeg,
  });
  const pinnedWorldAnchor = applyMatrixToPoint(oldRotMatrix, oldLocalAnchor);

  // In the resized box `[newX..newX+safeW, newY..newY+safeH]` rotated around `(rfx, rfy)`,
  // the vector from the rotation pivot `(rfx, rfy)` to the pinned anchor `(fx, fy)` is:
  const newOffsetFromPivotX = (fx - rfx) * safeW;
  const newOffsetFromPivotY = (fy - rfy) * safeH;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedOffsetX = newOffsetFromPivotX * cos - newOffsetFromPivotY * sin;
  const rotatedOffsetY = newOffsetFromPivotX * sin + newOffsetFromPivotY * cos;

  const newRotPivotX = pinnedWorldAnchor.x - rotatedOffsetX;
  const newRotPivotY = pinnedWorldAnchor.y - rotatedOffsetY;

  return {
    x: roundTransformNum(newRotPivotX - safeW * rfx, 2),
    y: roundTransformNum(newRotPivotY - safeH * rfy, 2),
    width: roundTransformNum(safeW, 2),
    height: roundTransformNum(safeH, 2),
  };
}

/**
 * Computes `{ x, y, rotation }` when rotating a node from `currentRotationDeg` to
 * `nextRotationDeg` around `origin`, preserving the world position of `origin`
 * with zero drift.
 *
 * When `nodeRotationOrigin` matches `origin` (canonical static rotation around the
 * node's own Reference Origin), `origin` is already the static rotation pivot so
 * `(x, y)` remains exact with zero drift. When rotating around a different pivot
 * (e.g. a legacy center-rotated node rotated around a corner), orbits the static
 * rotation pivot around `origin` cleanly.
 */
export function computeRotationPatchForReferenceOrigin(
  bounds: Bounds2D,
  currentRotationDeg: number,
  nextRotationDeg: number,
  origin: ReferenceOriginInput,
  nodeRotationOrigin?: ReferenceOriginInput | null,
): { readonly x: number; readonly y: number; readonly rotation: number } {
  const targetOrigin = normalizeReferenceOrigin(origin, DEFAULT_TRANSFORM_ORIGIN);
  const staticOrigin = normalizeReferenceOrigin(
    nodeRotationOrigin ?? DEFAULT_TRANSFORM_ORIGIN,
    DEFAULT_TRANSFORM_ORIGIN,
  );
  const deltaDeg = nextRotationDeg - currentRotationDeg;

  if (Math.abs(deltaDeg) < 1e-6 || targetOrigin === staticOrigin) {
    return {
      x: roundTransformNum(bounds.x, 2),
      y: roundTransformNum(bounds.y, 2),
      rotation: roundTransformNum(nextRotationDeg, 2),
    };
  }

  const targetFactors = getReferenceOriginFactors(targetOrigin, DEFAULT_TRANSFORM_ORIGIN);
  const staticFactors = getReferenceOriginFactors(staticOrigin, DEFAULT_TRANSFORM_ORIGIN);

  const oldStaticPivotX = bounds.x + bounds.width * staticFactors.fx;
  const oldStaticPivotY = bounds.y + bounds.height * staticFactors.fy;
  const curMatrix = composeTransformAroundPivot({
    pivotX: oldStaticPivotX,
    pivotY: oldStaticPivotY,
    rotationDeg: currentRotationDeg,
  });
  const worldPivot = applyMatrixToPoint(curMatrix, {
    x: bounds.x + bounds.width * targetFactors.fx,
    y: bounds.y + bounds.height * targetFactors.fy,
  });

  // Orbit the static rotation pivot around `worldPivot` by `deltaDeg`
  const orbitMatrix = composeTransformAroundPivot({
    pivotX: worldPivot.x,
    pivotY: worldPivot.y,
    rotationDeg: deltaDeg,
  });
  const nextStaticPivot = applyMatrixToPoint(orbitMatrix, {
    x: oldStaticPivotX,
    y: oldStaticPivotY,
  });

  return {
    x: roundTransformNum(nextStaticPivot.x - bounds.width * staticFactors.fx, 2),
    y: roundTransformNum(nextStaticPivot.y - bounds.height * staticFactors.fy, 2),
    rotation: roundTransformNum(nextRotationDeg, 2),
  };
}

/**
 * Computes the exact `(translateX, translateY)` compensation when switching a local
 * transform's `transform-origin` from `fromOrigin` to `toOrigin` while keeping all four
 * visual corners at identical world coordinates (zero visual jump!).
 */
export function compensateLocalTransformForOriginSwitch(params: {
  readonly bounds: Bounds2D;
  readonly translateX: number;
  readonly translateY: number;
  readonly rotationDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly fromOrigin: ReferenceOriginInput;
  readonly toOrigin: ReferenceOriginInput;
}): { readonly translateX: number; readonly translateY: number } {
  const fromNorm = normalizeReferenceOrigin(params.fromOrigin);
  const toNorm = normalizeReferenceOrigin(params.toOrigin);
  if (fromNorm === toNorm) {
    return {
      translateX: roundTransformNum(params.translateX, 2),
      translateY: roundTransformNum(params.translateY, 2),
    };
  }

  const fromPivot = resolveOriginPointInBox(params.bounds, fromNorm);
  const toPivot = resolveOriginPointInBox(params.bounds, toNorm);

  const oldMatrix = composeTransformAroundPivot({
    pivotX: fromPivot.x,
    pivotY: fromPivot.y,
    translateX: params.translateX,
    translateY: params.translateY,
    rotationDeg: params.rotationDeg,
    scaleX: params.scaleX,
    scaleY: params.scaleY,
  });

  // Where did `toPivot` land under the old transform?
  const worldToPivot = applyMatrixToPoint(oldMatrix, toPivot);
  // Under the new transform centered at `toPivot`, `toPivot` maps to `toPivot + nextTranslate`.
  return {
    translateX: roundTransformNum(worldToPivot.x - toPivot.x, 2),
    translateY: roundTransformNum(worldToPivot.y - toPivot.y, 2),
  };
}

/**
 * Computes the exact zero-jump `{ x, y, transformOrigin }` AST patch when switching
 * a static node's Reference Origin from `fromOrigin` to `toOrigin`.
 *
 * Guarantees that all 4 world-space visual corners remain identical (< 0.01px) before
 * and after switching origin on both unrotated and rotated nodes across Canvas and Export.
 */
export function compensateStaticNodeForOriginSwitch(
  bounds: Bounds2D,
  rotationDeg: number,
  fromOrigin: ReferenceOriginInput | null | undefined,
  toOrigin: ReferenceOriginInput,
): { readonly x: number; readonly y: number; readonly transformOrigin: ReferenceOrigin } {
  const normalizedFrom = normalizeReferenceOrigin(fromOrigin, DEFAULT_TRANSFORM_ORIGIN);
  const normalizedTo = normalizeReferenceOrigin(toOrigin, DEFAULT_TRANSFORM_ORIGIN);
  if (Math.abs(rotationDeg) < 1e-6 || normalizedFrom === normalizedTo) {
    return {
      x: roundTransformNum(bounds.x, 2),
      y: roundTransformNum(bounds.y, 2),
      transformOrigin: normalizedTo,
    };
  }
  const delta = compensateLocalTransformForOriginSwitch({
    bounds,
    translateX: 0,
    translateY: 0,
    rotationDeg,
    scaleX: 1,
    scaleY: 1,
    fromOrigin: normalizedFrom,
    toOrigin: normalizedTo,
  });
  return {
    x: roundTransformNum(bounds.x + delta.translateX, 2),
    y: roundTransformNum(bounds.y + delta.translateY, 2),
    transformOrigin: normalizedTo,
  };
}

function parseOriginAxisToken(token: string, size: number, axis: 'x' | 'y'): number | null {
  const t = token.trim().toLowerCase();
  if (!t) return null;
  if (t === 'center') return size * 0.5;
  if (axis === 'x' && t === 'left') return 0;
  if (axis === 'x' && t === 'right') return size;
  if (axis === 'y' && t === 'top') return 0;
  if (axis === 'y' && t === 'bottom') return size;
  const pct = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/.exec(t);
  if (pct) {
    const n = Number(pct[1]);
    return Number.isFinite(n) ? (n / 100) * size : null;
  }
  const px = /^([+-]?(?:\d+\.?\d*|\.\d+))(px)?$/.exec(t);
  if (px) {
    const n = Number(px[1]);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Resolves a Reference Origin name/code OR arbitrary CSS `transform-origin` pair
 * (e.g. `"25% 75%"`, `"30px 10px"`) into document coordinates inside `bounds`,
 * falling back to `customPivot` (box fractions) and finally `'center'`.
 */
export function resolveCssOrReferenceOriginPoint(
  bounds: Bounds2D,
  origin: ReferenceOriginInput | string | null | undefined,
  customPivot?: Point2D | null,
): Point2D {
  if (typeof origin === 'string' && origin.trim().length > 0) {
    const trimmed = origin.trim().toLowerCase();
    if (isReferenceOrigin(trimmed) || trimmed in CODE_TO_ORIGIN) {
      return resolveOriginPointInBox(bounds, trimmed);
    }
    const parts = trimmed.split(/\s+/);
    if (parts.length >= 2) {
      const ox = parseOriginAxisToken(parts[0], bounds.width, 'x');
      const oy = parseOriginAxisToken(parts[1], bounds.height, 'y');
      if (ox !== null && oy !== null) {
        return { x: bounds.x + ox, y: bounds.y + oy };
      }
    }
    return resolveOriginPointInBox(bounds, trimmed);
  }
  if (customPivot) {
    return {
      x: bounds.x + bounds.width * customPivot.x,
      y: bounds.y + bounds.height * customPivot.y,
    };
  }
  return resolveOriginPointInBox(bounds, DEFAULT_TRANSFORM_ORIGIN);
}

/**
 * Formats a node's effective CSS `transform-origin` string (`customPivot` > `transformOrigin` > `50% 50%`).
 */
export function formatNodeCssTransformOrigin(node: {
  readonly transformOrigin?: ReferenceOrigin;
  readonly customPivot?: Point2D;
}): string {
  if (node.customPivot) {
    return `${roundTransformNum(node.customPivot.x * 100, 2)}% ${roundTransformNum(node.customPivot.y * 100, 2)}%`;
  }
  return toCssTransformOrigin(node.transformOrigin);
}
