/**
 * Unified Transform Kernel — Persistent Node Visual Transform (V2.3 Phase 1).
 *
 * Optional `.flop` fields on a node (all neutral when absent, so legacy files are identical):
 *   - `scaleX` / `scaleY`  (default 1,1)   persistent hierarchical scale
 *   - `visualOffset`       (default 0,0)   freeform offset, separate from layout slot (`x`,`y`)
 *   - `customPivot`        (default none)  fractional box pivot; overrides 9-point `transformOrigin`
 *   - `rotation`, `transformOrigin`        (pre-existing, reused)
 *
 *   M_local = T(x+ox, y+oy)-slot-baked * T(p) * R * S * T(-p)
 *   M_world = M_parentWorld * M_local         (never persisted)
 *
 * Framework-independent (no React / DOM).
 */

import {
  applyMatrixToPoint,
  composeTransformAroundPivot,
  invertMatrix,
  roundTransformNum,
} from './matrix2d';
import {
  DEFAULT_TRANSFORM_ORIGIN,
  compensateStaticNodeForOriginSwitch,
  normalizeReferenceOrigin,
  resolveOriginPointInBox,
} from './referenceOrigin';
import type { Bounds2D, Matrix2D, Point2D, ReferenceOrigin, ReferenceOriginInput } from './types';

export interface NodeVisualTransformFields {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  transformOrigin?: ReferenceOrigin;
  scaleX?: number;
  scaleY?: number;
  visualOffset?: Point2D;
  customPivot?: Point2D;
}

const EPS = 1e-9;

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function isPoint(v: unknown): v is Point2D {
  if (typeof v !== 'object' || v === null) return false;
  const p = v as Record<string, unknown>;
  return isFiniteNum(p.x) && isFiniteNum(p.y);
}

/** Shared structural validation of the optional Phase 1 `.flop` fields (used by all schema validators). */
export function isNodeVisualTransformFieldsValid(value: Record<string, unknown>): boolean {
  return (
    (value.scaleX === undefined || (isFiniteNum(value.scaleX) && value.scaleX !== 0)) &&
    (value.scaleY === undefined || (isFiniteNum(value.scaleY) && value.scaleY !== 0)) &&
    (value.visualOffset === undefined || isPoint(value.visualOffset)) &&
    (value.customPivot === undefined || isPoint(value.customPivot))
  );
}

/** True when the node carries any non-neutral Phase 1 visual transform (scale / offset / custom pivot). */
export function hasPersistentVisualTransform(node: NodeVisualTransformFields): boolean {
  return (
    Math.abs((node.scaleX ?? 1) - 1) > EPS ||
    Math.abs((node.scaleY ?? 1) - 1) > EPS ||
    Math.abs(node.visualOffset?.x ?? 0) > EPS ||
    Math.abs(node.visualOffset?.y ?? 0) > EPS
  );
}

/** True when `node` or any ancestor carries a persistent scale / visual offset (cycle-safe). */
export function hasPersistentTransformInChain(
  node: NodeVisualTransformFields & { id?: string; parentId?: string | null },
  nodeById: ReadonlyMap<string, NodeVisualTransformFields & { id?: string; parentId?: string | null }>,
): boolean {
  const seen = new Set<string>();
  let cur: (NodeVisualTransformFields & { id?: string; parentId?: string | null }) | undefined = node;
  while (cur) {
    if (hasPersistentVisualTransform(cur)) return true;
    if (cur.id) {
      if (seen.has(cur.id)) return false;
      seen.add(cur.id);
    }
    cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
  }
  return false;
}

/** Deterministic pivot priority: `customPivot` (fractions of box) > `transformOrigin` > 'center'. */
export function resolveNodePivot(node: NodeVisualTransformFields): Point2D {
  if (node.customPivot) {
    return {
      x: node.x + node.width * node.customPivot.x,
      y: node.y + node.height * node.customPivot.y,
    };
  }
  return resolveOriginPointInBox(node, node.transformOrigin ?? DEFAULT_TRANSFORM_ORIGIN);
}

/** Node-own local visual affine in document space (full a,b,c,d,tx,ty; shear-capable under parents). */
export function computeNodeLocalVisualMatrix(node: NodeVisualTransformFields): Matrix2D {
  const pivot = resolveNodePivot(node);
  return composeTransformAroundPivot({
    pivotX: pivot.x,
    pivotY: pivot.y,
    translateX: node.visualOffset?.x ?? 0,
    translateY: node.visualOffset?.y ?? 0,
    rotationDeg: node.rotation ?? 0,
    scaleX: node.scaleX ?? 1,
    scaleY: node.scaleY ?? 1,
  });
}

/** Exact inverse of a world matrix; `null` if singular. */
export function invertWorldMatrix(world: Matrix2D): Matrix2D | null {
  return invertMatrix(world);
}

/** Maps a world-space point into the local space of `world` (hit-testing). */
export function worldPointToLocal(world: Matrix2D, point: Point2D): Point2D | null {
  const inv = invertMatrix(world);
  return inv ? applyMatrixToPoint(inv, point) : null;
}

/**
 * Converts a world-space pointer delta into a delta in the space governed by `parentWorld`
 * (parent-local space), exact under non-uniform scale/rotation/shear.
 */
export function worldDeltaToParentLocal(parentWorld: Matrix2D, delta: Point2D): Point2D | null {
  const inv = invertMatrix(parentWorld);
  if (!inv) return null;
  return {
    x: inv[0] * delta.x + inv[2] * delta.y,
    y: inv[1] * delta.x + inv[3] * delta.y,
  };
}

export interface PivotSwitchTarget {
  /** Next 9-point origin (ignored when `customPivot` is given). */
  readonly origin?: ReferenceOriginInput;
  /** Next custom pivot as box fractions; `null` clears it (falls back to `origin`/current origin). */
  readonly customPivot?: Point2D | null;
}

export interface PivotSwitchPatch {
  x?: number;
  y?: number;
  transformOrigin?: ReferenceOrigin;
  customPivot?: Point2D | undefined;
  visualOffset?: Point2D | undefined;
}

/**
 * Zero-jump pivot switch (9-point origin or custom pivot). Visual world matrix is identical before/after.
 * Plain nodes (no scale/offset/custom pivot) keep the legacy `{x,y,transformOrigin}` patch.
 */
export function computePivotSwitchPatch(
  node: NodeVisualTransformFields,
  target: PivotSwitchTarget,
): PivotSwitchPatch {
  const nextCustom = target.customPivot === undefined ? node.customPivot : target.customPivot ?? undefined;
  const nextOrigin = target.origin
    ? normalizeReferenceOrigin(target.origin, DEFAULT_TRANSFORM_ORIGIN)
    : node.transformOrigin ?? DEFAULT_TRANSFORM_ORIGIN;
  // Choosing a 9-point origin explicitly clears the custom pivot unless one is supplied.
  const customAfter = target.origin && target.customPivot === undefined ? undefined : nextCustom;

  const plain = !hasPersistentVisualTransform(node) && !node.customPivot && !customAfter;
  if (plain) {
    const c = compensateStaticNodeForOriginSwitch(
      node,
      node.rotation || 0,
      node.transformOrigin ?? DEFAULT_TRANSFORM_ORIGIN,
      nextOrigin,
    );
    return Math.abs(c.x - node.x) < 1e-4 && Math.abs(c.y - node.y) < 1e-4
      ? { transformOrigin: c.transformOrigin }
      : { x: c.x, y: c.y, transformOrigin: c.transformOrigin };
  }

  const oldM = computeNodeLocalVisualMatrix(node);
  const next: NodeVisualTransformFields = { ...node, transformOrigin: nextOrigin, customPivot: customAfter };
  const newPivot = resolveNodePivot(next);
  const landed = applyMatrixToPoint(oldM, newPivot);
  const offset = {
    x: roundTransformNum(landed.x - newPivot.x, 4),
    y: roundTransformNum(landed.y - newPivot.y, 4),
  };
  return {
    transformOrigin: nextOrigin,
    customPivot: customAfter,
    visualOffset: Math.abs(offset.x) < EPS && Math.abs(offset.y) < EPS ? undefined : offset,
  };
}

/** Shared pivot for multi-selection: union box of nodes resolved with `origin` (custom pivot if single node). */
export function resolveSelectionPivot(
  nodes: readonly NodeVisualTransformFields[],
  origin: ReferenceOriginInput = DEFAULT_TRANSFORM_ORIGIN,
): Point2D | null {
  if (nodes.length === 0) return null;
  if (nodes.length === 1) {
    const n = nodes[0];
    return n.customPivot ? resolveNodePivot(n) : resolveOriginPointInBox(n, origin);
  }
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const n of nodes) {
    x0 = Math.min(x0, n.x);
    y0 = Math.min(y0, n.y);
    x1 = Math.max(x1, n.x + n.width);
    y1 = Math.max(y1, n.y + n.height);
  }
  const union: Bounds2D = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  return resolveOriginPointInBox(union, origin);
}
