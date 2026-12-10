/**
 * Unified Transform Kernel — Core Types.
 *
 * Strictly separates four coordinate & transform layers across all of FOLIO:
 *   1. LayoutGeometry   — base x, y, width, height from Freeform / Stack / Grid
 *   2. LocalTransform   — translate, rotate, scale, and 9-point ReferenceOrigin
 *   3. WorldTransform   — deterministic 2D affine matrix composed parent -> child
 *   4. ViewportTransform — zoom & pan display mapping
 *
 * Strictly framework-independent (zero React/Preact/DOM imports).
 */

/**
 * 2D affine transformation matrix in standard SVG / Canvas / CSS column-vector form:
 *
 *   | a  c  tx |   | x |   | a*x + c*y + tx |
 *   | b  d  ty | * | y | = | b*x + d*y + ty |
 *   | 0  0   1 |   | 1 |   |       1        |
 */
export type Matrix2D = readonly [
  a: number,
  b: number,
  c: number,
  d: number,
  tx: number,
  ty: number,
];

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface Bounds2D {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Layer 1: Base layout geometry computed by Freeform, Stack (Flex), or Grid. */
export interface LayoutGeometry {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Canonical 9-point Reference Origin names persisted on nodes and transforms. */
export type ReferenceOrigin =
  | 'top-left'
  | 'top-center'
  | 'top-right'
  | 'center-left'
  | 'center'
  | 'center-right'
  | 'bottom-left'
  | 'bottom-center'
  | 'bottom-right';

/** Compact 9-point anchor codes used by the Inspector matrix UI. */
export type ReferenceOriginCode = 'tl' | 'tc' | 'tr' | 'ml' | 'c' | 'mr' | 'bl' | 'bc' | 'br';

export type ReferenceOriginInput = ReferenceOrigin | ReferenceOriginCode;

export interface OriginFactors {
  readonly fx: number;
  readonly fy: number;
}

/** Layer 2: Local visual transform applied relative to a node's Reference Origin. */
export interface LocalTransform {
  readonly translateX: number;
  readonly translateY: number;
  readonly rotationDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly origin: ReferenceOrigin;
}

/** Decomposed TRS parameters extracted from an affine 2D matrix. */
export interface DecomposedMatrix2D {
  readonly translateX: number;
  readonly translateY: number;
  readonly rotationDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly skewXDeg: number;
}

/** Layer 4: Viewport camera transform (zoom + pan) used for display only. */
export interface ViewportTransform {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
  /** Document width in canvas units (used by stage width = zoom * availW scaling). */
  readonly docWidth: number;
  /** Available viewport content width in CSS pixels. */
  readonly viewportContentWidth: number;
}
