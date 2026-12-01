/**
 * FOLIO Native Bone & Rig Engine — Canonical 2D Affine Math & Coordinate Convention
 *
 * All FK, IK (future), skinning (future), Canvas, and Export adapters MUST share
 * this single coordinate convention:
 *   - Coordinate axes: Right-handed screen 2D (`+X` right, `+Y` down; origin top-left).
 *   - Angle units: Degrees, clockwise positive (`0°` = `+X`, `90°` = `+Y`).
 *   - Bone pivot: Located at bone head `(0, 0)` in bone-local space.
 *   - Bone length axis: Local `+X` axis (head at `(0, 0)`, tail at `(restLength, 0)` before scale).
 *   - Transform order: `T * R * S` (column-vector convention: Scale -> Rotate -> Translate).
 *   - Matrix storage: Standard 2D homogeneous affine matrix matching SVG/Canvas/DOMMatrix:
 *       | a  c  tx |   | x |   | a*x + c*y + tx |
 *       | b  d  ty | * | y | = | b*x + d*y + ty |
 *       | 0  0   1 |   | 1 |   |       1        |
 */

export const RIG_COORDINATE_CONVENTION = Object.freeze({
  axisX: 'right' as const,
  axisY: 'down' as const,
  angleUnit: 'degrees' as const,
  angleDirection: 'clockwise' as const,
  pivotLocation: 'bone-head' as const,
  boneLengthAxis: '+x' as const,
  trsOrder: 'T*R*S' as const,
});

export interface Affine2DMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export const IDENTITY_AFFINE: Affine2DMatrix = Object.freeze({
  a: 1,
  b: 0,
  c: 0,
  d: 1,
  tx: 0,
  ty: 0,
});

export const DEG_TO_RAD = Math.PI / 180;
export const RAD_TO_DEG = 180 / Math.PI;

export function sanitizeFinite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function cleanZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

export function roundRigNum(value: number, decimals = 6): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Composes a 2D affine matrix in canonical `T * R * S` order:
 *   `Translate(tx, ty) * Rotate(rotationDeg) * Scale(scaleX, scaleY)`.
 */
export function composeTrsAffine(
  tx: number,
  ty: number,
  rotationDeg: number,
  scaleX = 1,
  scaleY = 1,
): Affine2DMatrix {
  const rad = rotationDeg * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    a: cleanZero(cos * scaleX),
    b: cleanZero(sin * scaleX),
    c: cleanZero(-sin * scaleY),
    d: cleanZero(cos * scaleY),
    tx: cleanZero(tx),
    ty: cleanZero(ty),
  };
}

/** Multiplies two 2D affine matrices (`parent * child`). */
export function multiplyAffine(
  parent: Affine2DMatrix,
  child: Affine2DMatrix,
): Affine2DMatrix {
  return {
    a: cleanZero(parent.a * child.a + parent.c * child.b),
    b: cleanZero(parent.b * child.a + parent.d * child.b),
    c: cleanZero(parent.a * child.c + parent.c * child.d),
    d: cleanZero(parent.b * child.c + parent.d * child.d),
    tx: cleanZero(parent.a * child.tx + parent.c * child.ty + parent.tx),
    ty: cleanZero(parent.b * child.tx + parent.d * child.ty + parent.ty),
  };
}

/** Inverts a non-singular 2D affine matrix; returns `null` if determinant is degenerate. */
export function invertAffine(m: Affine2DMatrix): Affine2DMatrix | null {
  const det = m.a * m.d - m.b * m.c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) return null;
  const invDet = 1 / det;
  const a = m.d * invDet;
  const b = -m.b * invDet;
  const c = -m.c * invDet;
  const d = m.a * invDet;
  return {
    a: cleanZero(a),
    b: cleanZero(b),
    c: cleanZero(c),
    d: cleanZero(d),
    tx: cleanZero(-(a * m.tx + c * m.ty)),
    ty: cleanZero(-(b * m.tx + d * m.ty)),
  };
}

/** Applies a 2D affine matrix to point `(x, y)`. */
export function applyAffineToPoint(m: Affine2DMatrix, x: number, y: number): Point2D {
  return {
    x: cleanZero(m.a * x + m.c * y + m.tx),
    y: cleanZero(m.b * x + m.d * y + m.ty),
  };
}

/** Normalizes an angle to `(-180, 180]` degrees. */
export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let normalized = ((deg % 360) + 360) % 360;
  if (normalized > 180) normalized -= 360;
  return cleanZero(normalized);
}
