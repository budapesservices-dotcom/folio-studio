/**
 * Unified Transform Kernel — Deterministic 2D Affine Matrix Algebra.
 *
 * Pure, framework-independent matrix math used across Main Canvas, Component Canvas,
 * Selection/Scale/Rotate tools, Animation Pose Application, Node Logic Preview,
 * Fit Content bounds computation, and HTML/CSS/React Export.
 */

import type { DecomposedMatrix2D, Matrix2D, Point2D } from './types';

export const IDENTITY_MATRIX: Matrix2D = Object.freeze([1, 0, 0, 1, 0, 0] as const);

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

export function roundTransformNum(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function createTranslationMatrix(tx: number, ty: number): Matrix2D {
  return [1, 0, 0, 1, tx, ty];
}

export function createRotationMatrix(angleDeg: number): Matrix2D {
  if (Math.abs(angleDeg) < 1e-9) return IDENTITY_MATRIX;
  const rad = angleDeg * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return [cos, sin, -sin, cos, 0, 0];
}

export function createScaleMatrix(scaleX: number, scaleY = scaleX): Matrix2D {
  if (Math.abs(scaleX - 1) < 1e-9 && Math.abs(scaleY - 1) < 1e-9) return IDENTITY_MATRIX;
  return [scaleX, 0, 0, scaleY, 0, 0];
}

export function createSkewMatrix(skewXDeg: number, skewYDeg = 0): Matrix2D {
  const tanX = Math.abs(skewXDeg) < 1e-9 ? 0 : Math.tan(skewXDeg * DEG_TO_RAD);
  const tanY = Math.abs(skewYDeg) < 1e-9 ? 0 : Math.tan(skewYDeg * DEG_TO_RAD);
  return [1, tanY, tanX, 1, 0, 0];
}

/**
 * Multiplies two 2D affine matrices: `result = m1 * m2`
 * (applying `m2` first, then `m1` to column vectors).
 */
export function multiplyMatrices(m1: Matrix2D, m2: Matrix2D): Matrix2D {
  const [a1, b1, c1, d1, tx1, ty1] = m1;
  const [a2, b2, c2, d2, tx2, ty2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * tx2 + c1 * ty2 + tx1,
    b1 * tx2 + d1 * ty2 + ty1,
  ];
}

/** Chains an arbitrary list of matrices left-to-right: `m[0] * m[1] * ... * m[n-1]`. */
export function multiplyMatrixChain(matrices: readonly Matrix2D[]): Matrix2D {
  let acc: Matrix2D = IDENTITY_MATRIX;
  for (let i = 0; i < matrices.length; i += 1) {
    acc = multiplyMatrices(acc, matrices[i]);
  }
  return acc;
}

/** Returns the inverse of an invertible 2D affine matrix, or `null` if singular. */
export function invertMatrix(m: Matrix2D): Matrix2D | null {
  const [a, b, c, d, tx, ty] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
    return null;
  }
  const invDet = 1 / det;
  return [
    d * invDet,
    -b * invDet,
    -c * invDet,
    a * invDet,
    (c * ty - d * tx) * invDet,
    (b * tx - a * ty) * invDet,
  ];
}

/**
 * Condition-aware 2x2 SVD matrix inversion guard for 2D affine transforms.
 * - Normalizes linear part by `s = max(|a|, |b|, |c|, |d|)` (`s >= 1e-12`) so small
 *   uniform scales (e.g. `1e-6`, `|det| = 1e-12`) pass without determinant underflow.
 * - Rejects singular, near-collinear (`sigmaMin / sigmaMax < 1e-8`), or extreme
 *   anisotropic matrices without throwing or producing `NaN`/`Infinity`.
 */
export function invertMatrixConditionAware(m: Matrix2D): Matrix2D | null {
  const [a, b, c, d, tx, ty] = m;
  if (
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    !Number.isFinite(c) ||
    !Number.isFinite(d) ||
    !Number.isFinite(tx) ||
    !Number.isFinite(ty)
  ) {
    return null;
  }

  const s = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (!Number.isFinite(s) || s < 1e-12) {
    return null;
  }

  const na = a / s;
  const nb = b / s;
  const nc = c / s;
  const nd = d / s;
  const F = na * na + nb * nb + nc * nc + nd * nd;
  const D = na * nd - nb * nc;
  const disc = Math.max(0, F * F - 4 * D * D);
  const sigmaMax = Math.sqrt((F + Math.sqrt(disc)) / 2);
  if (!Number.isFinite(sigmaMax) || sigmaMax === 0) {
    return null;
  }
  const sigmaMin = Math.abs(D) / sigmaMax;
  if (!Number.isFinite(sigmaMin) || sigmaMin / sigmaMax < 1e-8) {
    return null;
  }

  const scaledDet = s * D;
  if (!Number.isFinite(scaledDet) || scaledDet === 0) {
    return null;
  }
  const invScaledDet = 1 / scaledDet;
  const ia = nd * invScaledDet;
  const ib = -nb * invScaledDet;
  const ic = -nc * invScaledDet;
  const id = na * invScaledDet;
  const itx = -(ia * tx + ic * ty);
  const ity = -(ib * tx + id * ty);

  if (
    !Number.isFinite(ia) ||
    !Number.isFinite(ib) ||
    !Number.isFinite(ic) ||
    !Number.isFinite(id) ||
    !Number.isFinite(itx) ||
    !Number.isFinite(ity)
  ) {
    return null;
  }

  return [ia, ib, ic, id, itx, ity];
}

/**
 * Computes the exact 2x2 operator norm (maximum singular value `sigma_max`) of
 * the linear part of affine matrix `m`, normalized by `max(|a|, |b|, |c|, |d|)`
 * to avoid overflow/underflow. Returns `0` for zero or non-finite linear parts.
 */
export function getMatrixMaxScale(m: Matrix2D): number {
  const [a, b, c, d] = m;
  const s = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (!Number.isFinite(s) || s === 0) return 0;
  const na = a / s;
  const nb = b / s;
  const nc = c / s;
  const nd = d / s;
  const F = na * na + nb * nb + nc * nc + nd * nd;
  const D = na * nd - nb * nc;
  const disc = Math.max(0, F * F - 4 * D * D);
  return s * Math.sqrt((F + Math.sqrt(disc)) / 2);
}

/** Transforms a 2D point `(x, y)` by affine matrix `m`. */
export function applyMatrixToPoint(m: Matrix2D, point: Point2D): Point2D {
  return {
    x: m[0] * point.x + m[2] * point.y + m[4],
    y: m[1] * point.x + m[3] * point.y + m[5],
  };
}

/** Transforms a 2D direction/delta vector `(dx, dy)` by the linear part of `m` (ignoring translation). */
export function applyMatrixToVector(m: Matrix2D, vector: Point2D): Point2D {
  return {
    x: m[0] * vector.x + m[2] * vector.y,
    y: m[1] * vector.x + m[3] * vector.y,
  };
}

/**
 * Builds a 2D affine matrix for a local transform `translate(tx, ty) rotate(rot) scale(sx, sy)`
 * evaluated around `pivot = (pivotX, pivotY)` in the same coordinate space:
 *
 *   M = T(pivotX + tx, pivotY + ty) * R(rot) * S(sx, sy) * T(-pivotX, -pivotY)
 *
 * Matches CSS `transform: translate(tx, ty) rotate(rot) scale(sx, sy)` with
 * `transform-origin` at `(pivotX, pivotY)` identically!
 */
export function composeTransformAroundPivot(params: {
  readonly pivotX: number;
  readonly pivotY: number;
  readonly translateX?: number;
  readonly translateY?: number;
  readonly rotationDeg?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
}): Matrix2D {
  const tx = params.translateX ?? 0;
  const ty = params.translateY ?? 0;
  const rot = params.rotationDeg ?? 0;
  const sx = params.scaleX ?? 1;
  const sy = params.scaleY ?? sx;
  const px = params.pivotX;
  const py = params.pivotY;

  if (Math.abs(rot) < 1e-9 && Math.abs(sx - 1) < 1e-9 && Math.abs(sy - 1) < 1e-9) {
    return Math.abs(tx) < 1e-9 && Math.abs(ty) < 1e-9
      ? IDENTITY_MATRIX
      : createTranslationMatrix(tx, ty);
  }

  const rad = rot * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const outTx = px + tx - (a * px + c * py);
  const outTy = py + ty - (b * px + d * py);
  return [a, b, c, d, outTx, outTy];
}

/**
 * QR-style decomposition of a 2D affine matrix into translate, rotation, scaleX, scaleY, and skewX.
 */
export function decomposeMatrix2D(m: Matrix2D): DecomposedMatrix2D {
  const [a, b, c, d, tx, ty] = m;
  const det = a * d - b * c;
  const scaleX = Math.hypot(a, b);
  let scaleY = scaleX > 1e-9 ? Math.abs(det) / scaleX : Math.hypot(c, d);
  if (det < 0) {
    scaleY = -scaleY;
  }
  const rotationRad = scaleX > 1e-9 ? Math.atan2(b, a) : Math.atan2(-c, d);
  const dot = a * c + b * d;
  const skewXRad = scaleX > 1e-9 && Math.abs(scaleY) > 1e-9
    ? Math.atan2(dot, scaleX * scaleX)
    : 0;

  return {
    translateX: roundTransformNum(tx, 4),
    translateY: roundTransformNum(ty, 4),
    rotationDeg: roundTransformNum(rotationRad * RAD_TO_DEG, 4),
    scaleX: roundTransformNum(scaleX, 4),
    scaleY: roundTransformNum(scaleY, 4),
    skewXDeg: roundTransformNum(skewXRad * RAD_TO_DEG, 4),
  };
}

export function isIdentityMatrix(m: Matrix2D, epsilon = 1e-6): boolean {
  return (
    Math.abs(m[0] - 1) <= epsilon &&
    Math.abs(m[1]) <= epsilon &&
    Math.abs(m[2]) <= epsilon &&
    Math.abs(m[3] - 1) <= epsilon &&
    Math.abs(m[4]) <= epsilon &&
    Math.abs(m[5]) <= epsilon
  );
}

export function matrixToSvgAttribute(m: Matrix2D): string | undefined {
  if (isIdentityMatrix(m)) return undefined;
  return `matrix(${m.map((n) => roundTransformNum(n, 4)).join(' ')})`;
}

export function matrixToCssValue(m: Matrix2D): string {
  if (isIdentityMatrix(m)) return 'none';
  return `matrix(${m.map((n) => roundTransformNum(n, 4)).join(', ')})`;
}
