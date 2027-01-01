import { doesNodeClipChildren } from '../../../core/document/layers';
import type { DesignNode, PathNode } from '../../../core/document/types';
import { getPathContours } from '../../../core/document/vector';
import {
  applyMatrixToPoint,
  computeNodeWorldMatrix,
  getMatrixMaxScale,
  invertMatrixConditionAware,
  type Matrix2D,
} from '../../../core/transform';

export { invertMatrixConditionAware };

export interface Point2D {
  readonly x: number;
  readonly y: number;
}

export interface BBox2D {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export type FillRule = 'evenodd' | 'nonzero';

export interface CompiledPolygonRegion {
  readonly kind: 'polygon';
  readonly contours: readonly (readonly Point2D[])[];
  readonly fillRule: FillRule;
  readonly bbox: BBox2D;
}

export interface CompiledEllipseRegion {
  readonly kind: 'ellipse';
  /** Maps world (x, y) -> unit circle local (u, v) where u^2 + v^2 <= 1. */
  readonly unitInv: Matrix2D;
  /** World center of the ellipse (for witness points & flattening). */
  readonly center: Point2D;
  /** World matrix mapping unit circle (cos t, sin t) -> world (x, y). */
  readonly unitToWorld: Matrix2D;
  readonly bbox: BBox2D;
}

export type CompiledRegion = CompiledPolygonRegion | CompiledEllipseRegion;

export interface CompiledAncestorClip {
  readonly nodeId: string;
  readonly region: CompiledRegion;
}

export type LassoClipCache = Map<string, CompiledAncestorClip | 'OUTSIDE'>;

export function createLassoClipCache(): LassoClipCache {
  return new Map();
}

export function computePointsBBox(points: readonly Point2D[]): BBox2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i += 1) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

export function computeContoursBBox(contours: readonly (readonly Point2D[])[]): BBox2D {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let c = 0; c < contours.length; c += 1) {
    const pts = contours[c];
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

export function bboxesOverlap(a: BBox2D, b: BBox2D): boolean {
  return a.maxX >= b.minX && a.minX <= b.maxX && a.maxY >= b.minY && a.minY <= b.maxY;
}

export function computeBBoxSpan(bbox: BBox2D): number {
  if (!Number.isFinite(bbox.minX) || !Number.isFinite(bbox.maxX)) return 0;
  return Math.max(bbox.maxX - bbox.minX, bbox.maxY - bbox.minY);
}

/**
 * Evaluates a cubic Bézier segment in world space using Wang's formula
 * so subdivision count is invariant to zoom and uniform scaling.
 */
function appendWangCubicWorld(
  out: Point2D[],
  p0: Point2D,
  p1: Point2D,
  p2: Point2D,
  p3: Point2D,
  flatTol: number,
): void {
  const d1x = p2.x - 2 * p1.x + p0.x;
  const d1y = p2.y - 2 * p1.y + p0.y;
  const d2x = p3.x - 2 * p2.x + p1.x;
  const d2y = p3.y - 2 * p2.y + p1.y;
  const M = Math.max(Math.hypot(d1x, d1y), Math.hypot(d2x, d2y));
  const rawSteps = Math.ceil(Math.sqrt((3 * M) / (4 * flatTol)));
  const steps = Math.max(1, Math.min(64, Number.isFinite(rawSteps) ? rawSteps : 1));
  for (let s = 1; s <= steps; s += 1) {
    const t = s / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    out.push({
      x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
      y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y,
    });
  }
}

export interface CornerRadiiLike {
  readonly topLeft: number;
  readonly topRight: number;
  readonly bottomRight: number;
  readonly bottomLeft: number;
}

function resolveCornerRadii(
  width: number,
  height: number,
  borderRadius: number | undefined,
  cornerRadii: CornerRadiiLike | undefined,
): [number, number, number, number] {
  const base = Math.max(0, borderRadius ?? 0);
  let tl = cornerRadii ? Math.max(0, cornerRadii.topLeft) : base;
  let tr = cornerRadii ? Math.max(0, cornerRadii.topRight) : base;
  let br = cornerRadii ? Math.max(0, cornerRadii.bottomRight) : base;
  let bl = cornerRadii ? Math.max(0, cornerRadii.bottomLeft) : base;
  const fTop = tl + tr > 0 ? width / (tl + tr) : 1;
  const fBottom = bl + br > 0 ? width / (bl + br) : 1;
  const fLeft = tl + bl > 0 ? height / (tl + bl) : 1;
  const fRight = tr + br > 0 ? height / (tr + br) : 1;
  const scale = Math.min(1, fTop, fBottom, fLeft, fRight);
  if (scale < 1) {
    tl *= scale;
    tr *= scale;
    br *= scale;
    bl *= scale;
  }
  return [tl, tr, br, bl];
}

/**
 * Flattens a rectangle or rounded-rectangle `[x0, x0+w] x [y0, y0+h]` into a world-space
 * polygon using Wang's formula on each rounded corner (`[tl, tr, br, bl]`).
 */
export function flattenRoundedRectWorld(
  x0: number,
  y0: number,
  width: number,
  height: number,
  borderRadius: number | undefined,
  worldMatrix: Matrix2D,
  cornerRadii?: CornerRadiiLike,
): Point2D[] {
  const [tl, tr, br, bl] = resolveCornerRadii(width, height, borderRadius, cornerRadii);
  const pt = (lx: number, ly: number): Point2D =>
    applyMatrixToPoint(worldMatrix, { x: x0 + lx, y: y0 + ly });
  const c0 = pt(0, 0);
  const c1 = pt(width, 0);
  const c2 = pt(width, height);
  const c3 = pt(0, height);
  if (tl <= 1e-9 && tr <= 1e-9 && br <= 1e-9 && bl <= 1e-9) {
    return [c0, c1, c2, c3];
  }

  const cornersBBox = computePointsBBox([c0, c1, c2, c3]);
  const flatTol = Math.max(1e-9, computeBBoxSpan(cornersBBox) * 1e-3);
  const K = 0.5522847498307936;

  const out: Point2D[] = [pt(tl, 0)];
  // Top edge -> Top-right corner
  out.push(pt(width - tr, 0));
  if (tr > 1e-9) {
    const k = K * tr;
    appendWangCubicWorld(out, pt(width - tr, 0), pt(width - tr + k, 0), pt(width, tr - k), pt(width, tr), flatTol);
  }
  // Right edge -> Bottom-right corner
  out.push(pt(width, height - br));
  if (br > 1e-9) {
    const k = K * br;
    appendWangCubicWorld(out, pt(width, height - br), pt(width, height - br + k), pt(width - br + k, height), pt(width - br, height), flatTol);
  }
  // Bottom edge -> Bottom-left corner
  out.push(pt(bl, height));
  if (bl > 1e-9) {
    const k = K * bl;
    appendWangCubicWorld(out, pt(bl, height), pt(bl - k, height), pt(0, height - bl + k), pt(0, height - bl), flatTol);
  }
  // Left edge -> Top-left corner
  out.push(pt(0, tl));
  if (tl > 1e-9) {
    const k = K * tl;
    appendWangCubicWorld(out, pt(0, tl), pt(0, tl - k), pt(tl - k, 0), pt(tl, 0), flatTol);
  }

  // Remove duplicate closing point if identical to start
  if (out.length > 1) {
    const first = out[0];
    const last = out[out.length - 1];
    if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-12) {
      out.pop();
    }
  }
  return out;
}

/**
 * Flattens all contours of a `PathNode` in world space via Wang's formula.
 * Returns world-space polylines (one per contour).
 */
export function flattenPathContoursWorld(
  node: PathNode,
  worldMatrix: Matrix2D,
): Point2D[][] {
  const contours = getPathContours(node);
  const pt = (lx: number, ly: number): Point2D =>
    applyMatrixToPoint(worldMatrix, { x: node.x + lx, y: node.y + ly });

  const controlWorldPts: Point2D[] = [];
  for (const contour of contours) {
    for (const anchor of contour.points) {
      controlWorldPts.push(pt(anchor.x, anchor.y));
      if (anchor.handleIn) controlWorldPts.push(pt(anchor.handleIn.x, anchor.handleIn.y));
      if (anchor.handleOut) controlWorldPts.push(pt(anchor.handleOut.x, anchor.handleOut.y));
    }
  }
  const span =
    controlWorldPts.length > 0
      ? computeBBoxSpan(computePointsBBox(controlWorldPts))
      : computeBBoxSpan(
          computePointsBBox([
            pt(0, 0),
            pt(node.width, 0),
            pt(node.width, node.height),
            pt(0, node.height),
          ]),
        );
  const flatTol = Math.max(1e-9, span * 1e-3);

  const result: Point2D[][] = [];
  for (const contour of contours) {
    const pts = contour.points;
    if (pts.length < 2) continue;
    const out: Point2D[] = [pt(pts[0].x, pts[0].y)];
    const segCount = contour.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const p0 = pt(a.x, a.y);
      const p3 = pt(b.x, b.y);
      if (a.handleOut || b.handleIn) {
        const p1 = a.handleOut ? pt(a.handleOut.x, a.handleOut.y) : p0;
        const p2 = b.handleIn ? pt(b.handleIn.x, b.handleIn.y) : p3;
        appendWangCubicWorld(out, p0, p1, p2, p3, flatTol);
      } else {
        out.push(p3);
      }
    }
    if (contour.closed && out.length > 1) {
      const first = out[0];
      const last = out[out.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-12) {
        out.pop();
      }
    }
    result.push(out);
  }
  return result;
}

/**
 * Flattens all contours of a `PathNode` in node-positioned local space (`node.x + lx, node.y + ly`)
 * using Wang's formula with a tolerance derived from the world-space span divided by
 * `getMatrixMaxScale(worldMatrix)`, so extreme non-uniform scale or shear stays accurate
 * without subdividing unnecessarily.
 */
export function flattenPathContoursLocal(
  node: PathNode,
  worldMatrix: Matrix2D,
): Point2D[][] {
  const contours = getPathContours(node);
  const ptWorld = (lx: number, ly: number): Point2D =>
    applyMatrixToPoint(worldMatrix, { x: node.x + lx, y: node.y + ly });
  const controlWorldPts: Point2D[] = [];
  for (const contour of contours) {
    for (const anchor of contour.points) {
      controlWorldPts.push(ptWorld(anchor.x, anchor.y));
      if (anchor.handleIn) controlWorldPts.push(ptWorld(anchor.handleIn.x, anchor.handleIn.y));
      if (anchor.handleOut) controlWorldPts.push(ptWorld(anchor.handleOut.x, anchor.handleOut.y));
    }
  }
  const span =
    controlWorldPts.length > 0
      ? computeBBoxSpan(computePointsBBox(controlWorldPts))
      : computeBBoxSpan(
          computePointsBBox([
            ptWorld(0, 0),
            ptWorld(node.width, 0),
            ptWorld(node.width, node.height),
            ptWorld(0, node.height),
          ]),
        );
  const maxScale = Math.max(1e-9, getMatrixMaxScale(worldMatrix));
  const localFlatTol = Math.max(1e-9, (span * 1e-3) / maxScale);

  const ptLocal = (lx: number, ly: number): Point2D => ({
    x: node.x + lx,
    y: node.y + ly,
  });

  const result: Point2D[][] = [];
  for (const contour of contours) {
    const pts = contour.points;
    if (pts.length < 2) continue;
    const out: Point2D[] = [ptLocal(pts[0].x, pts[0].y)];
    const segCount = contour.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segCount; i += 1) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const p0 = ptLocal(a.x, a.y);
      const p3 = ptLocal(b.x, b.y);
      if (a.handleOut || b.handleIn) {
        const p1 = a.handleOut ? ptLocal(a.handleOut.x, a.handleOut.y) : p0;
        const p2 = b.handleIn ? ptLocal(b.handleIn.x, b.handleIn.y) : p3;
        appendWangCubicWorld(out, p0, p1, p2, p3, localFlatTol);
      } else {
        out.push(p3);
      }
    }
    if (contour.closed && out.length > 1) {
      const first = out[0];
      const last = out[out.length - 1];
      if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-12) {
        out.pop();
      }
    }
    result.push(out);
  }
  return result;
}

/**
 * Compiles an ellipse node `[x0, x0+w] x [y0, y0+h]` into an analytic world-space
 * `CompiledEllipseRegion` with exact unit-circle inverse and world AABB.
 */
export function compileEllipseRegion(
  x0: number,
  y0: number,
  width: number,
  height: number,
  worldMatrix: Matrix2D,
): CompiledEllipseRegion | null {
  const rx = width / 2;
  const ry = height / 2;
  if (!(rx > 0) || !(ry > 0)) return null;

  // unitToWorld maps unit circle (u, v) -> local (x0 + rx + u*rx, y0 + ry + v*ry) -> world
  const [a, b, c, d, tx, ty] = worldMatrix;
  const cxLocal = x0 + rx;
  const cyLocal = y0 + ry;
  const u2w: Matrix2D = [
    a * rx,
    b * rx,
    c * ry,
    d * ry,
    a * cxLocal + c * cyLocal + tx,
    b * cxLocal + d * cyLocal + ty,
  ];

  const unitInv = invertMatrixConditionAware(u2w);
  if (!unitInv) return null;

  const cx = u2w[4];
  const cy = u2w[5];
  const halfX = Math.hypot(u2w[0], u2w[2]);
  const halfY = Math.hypot(u2w[1], u2w[3]);

  return {
    kind: 'ellipse',
    unitInv,
    center: { x: cx, y: cy },
    unitToWorld: u2w,
    bbox: {
      minX: cx - halfX,
      minY: cy - halfY,
      maxX: cx + halfX,
      maxY: cy + halfY,
    },
  };
}

/**
 * Compiles a clipping ancestor node into a `CompiledRegion`, or `null` if its
 * transform is degenerate / singular.
 */
function compileAncestorClipRegion(
  ancestor: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): CompiledRegion | null {
  const worldMatrix = computeNodeWorldMatrix(ancestor, nodeById);
  if (!invertMatrixConditionAware(worldMatrix)) return null;

  if (ancestor.type === 'path') {
    const contours = flattenPathContoursWorld(ancestor, worldMatrix).filter((c) => c.length >= 3);
    if (contours.length === 0) return null;
    return {
      kind: 'polygon',
      contours,
      fillRule: ancestor.style.fillRule ?? 'nonzero',
      bbox: computeContoursBBox(contours),
    };
  }

  if (ancestor.width <= 0 || ancestor.height <= 0) return null;

  if (ancestor.type === 'ellipse') {
    return compileEllipseRegion(ancestor.x, ancestor.y, ancestor.width, ancestor.height, worldMatrix);
  }

  const borderRadius =
    ancestor.type === 'frame' || ancestor.type === 'rect' ? ancestor.style.radius : undefined;
  const cornerRadii =
    ancestor.type === 'frame' || ancestor.type === 'rect' ? ancestor.style.cornerRadii : undefined;
  const poly = flattenRoundedRectWorld(
    ancestor.x,
    ancestor.y,
    ancestor.width,
    ancestor.height,
    borderRadius,
    worldMatrix,
    cornerRadii,
  );
  return {
    kind: 'polygon',
    contours: [poly],
    fillRule: 'nonzero',
    bbox: computePointsBBox(poly),
  };
}

/**
 * Resolves the effective clipping ancestor chain for `node`, using an ephemeral
 * per-gesture `clipCache` to prune entire subtrees in O(1) when an ancestor clip
 * does not overlap `lassoBBox` or has a degenerate transform.
 */
export function resolveNodeClipChain(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  lassoBBox: BBox2D,
  clipCache: LassoClipCache,
): readonly CompiledAncestorClip[] | 'OUTSIDE' {
  const chain: CompiledAncestorClip[] = [];
  let parentId = node.parentId;
  const visited = new Set<string>([node.id]);

  while (parentId) {
    if (visited.has(parentId)) break;
    visited.add(parentId);
    const ancestor = nodeById.get(parentId);
    if (!ancestor) break;

    if (doesNodeClipChildren(ancestor)) {
      const cached = clipCache.get(ancestor.id);
      if (cached === 'OUTSIDE') {
        return 'OUTSIDE';
      }
      if (cached) {
        chain.push(cached);
      } else {
        const region = compileAncestorClipRegion(ancestor, nodeById);
        if (!region || !bboxesOverlap(region.bbox, lassoBBox)) {
          clipCache.set(ancestor.id, 'OUTSIDE');
          return 'OUTSIDE';
        }
        const compiled: CompiledAncestorClip = { nodeId: ancestor.id, region };
        clipCache.set(ancestor.id, compiled);
        chain.push(compiled);
      }
    }

    parentId = ancestor.parentId;
  }

  return chain;
}
