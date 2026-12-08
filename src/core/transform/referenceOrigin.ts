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

  // When rotated around center (canonical SVG/CSS rotation), pin the world position
  // of the selected 9-point anchor point so resizing never drifts the pinned anchor!
  const oldCenterX = bounds.x + bounds.width / 2;
  const oldCenterY = bounds.y + bounds.height / 2;
  const oldLocalAnchor: Point2D = {
    x: bounds.x + bounds.width * fx,
    y: bounds.y + bounds.height * fy,
  };
  const oldRotMatrix = composeTransformAroundPivot({
    pivotX: oldCenterX,
    pivotY: oldCenterY,
    rotationDeg,
  });
  const pinnedWorldAnchor = applyMatrixToPoint(oldRotMatrix, oldLocalAnchor);

  // For the new box centered at (newCx, newCy), the anchor offset from center is:
  const newOffsetFromCenterX = (fx - 0.5) * safeW;
  const newOffsetFromCenterY = (fy - 0.5) * safeH;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rotatedOffsetX = newOffsetFromCenterX * cos - newOffsetFromCenterY * sin;
  const rotatedOffsetY = newOffsetFromCenterX * sin + newOffsetFromCenterY * cos;

  const newCenterX = pinnedWorldAnchor.x - rotatedOffsetX;
  const newCenterY = pinnedWorldAnchor.y - rotatedOffsetY;

  return {
    x: roundTransformNum(newCenterX - safeW / 2, 2),
    y: roundTransformNum(newCenterY - safeH / 2, 2),
    width: roundTransformNum(safeW, 2),
    height: roundTransformNum(safeH, 2),
  };
}

/**
 * Computes `{ x, y, rotation }` when rotating a node from `currentRotationDeg` to
 * `nextRotationDeg` around the active 9-point Reference Origin, preserving the world
 * position of that Reference Origin point with zero drift.
 */
export function computeRotationPatchForReferenceOrigin(
  bounds: Bounds2D,
  currentRotationDeg: number,
  nextRotationDeg: number,
  origin: ReferenceOriginInput,
): { readonly x: number; readonly y: number; readonly rotation: number } {
  const { fx, fy } = getReferenceOriginFactors(origin, DEFAULT_TRANSFORM_ORIGIN);
  const deltaDeg = nextRotationDeg - currentRotationDeg;
  if (Math.abs(deltaDeg) < 1e-6 || (Math.abs(fx - 0.5) < 1e-6 && Math.abs(fy - 0.5) < 1e-6)) {
    return {
      x: roundTransformNum(bounds.x, 2),
      y: roundTransformNum(bounds.y, 2),
      rotation: roundTransformNum(nextRotationDeg, 2),
    };
  }

  // Compute current world position of the selected 9-point Reference Origin
  const oldCenterX = bounds.x + bounds.width / 2;
  const oldCenterY = bounds.y + bounds.height / 2;
  const curMatrix = composeTransformAroundPivot({
    pivotX: oldCenterX,
    pivotY: oldCenterY,
    rotationDeg: currentRotationDeg,
  });
  const worldPivot = applyMatrixToPoint(curMatrix, {
    x: bounds.x + bounds.width * fx,
    y: bounds.y + bounds.height * fy,
  });

  // Orbit center around worldPivot by deltaDeg
  const orbitMatrix = composeTransformAroundPivot({
    pivotX: worldPivot.x,
    pivotY: worldPivot.y,
    rotationDeg: deltaDeg,
  });
  const nextCenter = applyMatrixToPoint(orbitMatrix, { x: oldCenterX, y: oldCenterY });

  return {
    x: roundTransformNum(nextCenter.x - bounds.width / 2, 2),
    y: roundTransformNum(nextCenter.y - bounds.height / 2, 2),
    rotation: roundTransformNum(nextRotationDeg, 2),
  };
}

/**
 * Computes the exact `(x, y)` compensation when switching a node's CSS/SVG
 * `transform-origin` from `fromOrigin` to `toOrigin` while keeping all four
 * visual corners at identical world coordinates (zero visual jump!).
 *
 * Note: Because FOLIO stores canonical AST geometry with center-based rotation
 * and applies `transformOrigin` as the pivot for edits/animations/Node Logic,
 * switching `transformOrigin` on a static node produces 0px visual jump.
 * When an explicit local transform (rotation + scale) is evaluated around
 * `fromOrigin`, this helper computes the exact compensating `(translateX, translateY)`
 * so the visual shape stays 100% stationary after switching to `toOrigin`.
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
