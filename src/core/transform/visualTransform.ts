/**
 * Unified Transform Kernel — Non-Destructive Transient Visual Affine Registry.
 *
 * Allows Animation / Rig playback to attach an exact 2D affine matrix (including
 * shear from parent non-uniform scale × rotated child) onto evaluated playback
 * `DesignNode` clones without mutating canonical `.flop` AST properties or
 * leaking transient playback state into serialization.
 *
 * Backed by a WeakMap so transient visual transforms are automatically reclaimed
 * when playback stops or advances to the next frame.
 */

import type { DesignNode } from '../document/types';
import type { Bounds2D, DecomposedMatrix2D, Matrix2D } from './types';

export interface VisualAffineTransform {
  /** Exact 2D affine matrix mapping the node's own base box `[x..x+w, y..y+h]` into world space. */
  readonly worldMatrix: Matrix2D;
  /** True when the composed affine transform contains non-negligible shear (`|skewXDeg| > 0.05`). */
  readonly hasShear: boolean;
  /** Decomposed translation, rotation, scale, and skew components of `worldMatrix`. */
  readonly decomposed: DecomposedMatrix2D;
  /** Un-transformed local base bounds that `worldMatrix` operates on. */
  readonly sourceBounds: Bounds2D;
}

const nodeVisualTransforms = new WeakMap<DesignNode, VisualAffineTransform>();

/** Attaches a non-destructive transient visual affine transform to a playback-evaluated node clone. */
export function setNodeVisualTransform(
  node: DesignNode,
  transform: VisualAffineTransform,
): void {
  nodeVisualTransforms.set(node, transform);
}

/** Reads the transient visual affine transform for a node if one was attached during playback evaluation. */
export function getNodeVisualTransform(
  node: DesignNode | null | undefined,
): VisualAffineTransform | undefined {
  if (!node) return undefined;
  return nodeVisualTransforms.get(node);
}

/** Returns true when `node` carries a transient visual affine transform. */
export function hasNodeVisualTransform(
  node: DesignNode | null | undefined,
): boolean {
  if (!node) return false;
  return nodeVisualTransforms.has(node);
}
