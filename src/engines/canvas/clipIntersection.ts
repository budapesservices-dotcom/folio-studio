import { doesNodeClipChildren } from '../../core/document/layers';
import type { DesignNode, PathNode } from '../../core/document/types';
import { getPathContours, isPointInCompoundPathFill, sampleSubpathToPolygon } from '../../core/document/vector';
import {
  applyMatrixToPoint,
  computeNodeWorldMatrix,
  invertMatrix,
  transformBoxToWorldCorners,
  type Matrix2D,
} from '../../core/transform';
import { isClippedOutByAncestor, type CanvasPoint2D } from './hitTest';

export interface WorldRect2D {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const MIN_DET = 1e-10;

function safeInvertMatrix(m: Matrix2D): Matrix2D | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < MIN_DET) return null;
  const inv = invertMatrix(m);
  if (!inv || inv.some((v) => !Number.isFinite(v))) return null;
  return inv;
}

/**
 * Reuses the exact same ancestor-clipping predicate as `hitTestStack`.
 */
export function isPointClippedOutByAncestors(
  worldPoint: CanvasPoint2D,
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  if (!node.parentId) return false;
  return isClippedOutByAncestor(node, worldPoint, nodeById);
}

/** Sutherland-Hodgman clip of a polygon against a single half-plane `inside(p)`. */
function clipPolygonHalfPlane(
  poly: readonly CanvasPoint2D[],
  inside: (p: CanvasPoint2D) => boolean,
  intersect: (a: CanvasPoint2D, b: CanvasPoint2D) => CanvasPoint2D,
): CanvasPoint2D[] {
  if (poly.length === 0) return [];
  const out: CanvasPoint2D[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const cur = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const curIn = inside(cur);
    const prevIn = inside(prev);
    if (curIn) {
      if (!prevIn) out.push(intersect(prev, cur));
      out.push(cur);
    } else if (prevIn) {
      out.push(intersect(prev, cur));
    }
  }
  return out;
}

/** Sutherland-Hodgman polygon clipping against axis-aligned local rect [0, w] x [0, h]. */
function clipPolygonToLocalRect(
  poly: readonly CanvasPoint2D[],
  width: number,
  height: number,
): CanvasPoint2D[] {
  let res: CanvasPoint2D[] = [...poly];
  const lerpX = (a: CanvasPoint2D, b: CanvasPoint2D, x: number): CanvasPoint2D => {
    const dx = b.x - a.x;
    const t = Math.abs(dx) < 1e-12 ? 0 : (x - a.x) / dx;
    return { x, y: a.y + t * (b.y - a.y) };
  };
  const lerpY = (a: CanvasPoint2D, b: CanvasPoint2D, y: number): CanvasPoint2D => {
    const dy = b.y - a.y;
    const t = Math.abs(dy) < 1e-12 ? 0 : (y - a.y) / dy;
    return { x: a.x + t * (b.x - a.x), y };
  };
  res = clipPolygonHalfPlane(res, (p) => p.x >= 0, (a, b) => lerpX(a, b, 0));
  res = clipPolygonHalfPlane(res, (p) => p.x <= width, (a, b) => lerpX(a, b, width));
  res = clipPolygonHalfPlane(res, (p) => p.y >= 0, (a, b) => lerpY(a, b, 0));
  res = clipPolygonHalfPlane(res, (p) => p.y <= height, (a, b) => lerpY(a, b, height));
  return res;
}

function pointInPolygonRay(pt: CanvasPoint2D, poly: readonly CanvasPoint2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersects = yi > pt.y !== yj > pt.y && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi + 1e-15) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function isPointInConvexPolygon(point: CanvasPoint2D, polygon: readonly CanvasPoint2D[]): boolean {
  if (polygon.length < 3) return false;
  let orientation = 0;
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x);
    if (Math.abs(cross) <= 1e-8) continue;
    const sign = Math.sign(cross);
    if (orientation !== 0 && sign !== orientation) return false;
    orientation = sign;
  }
  return true;
}

/** Exact convex-polygon vs unit-disk intersection in normalized ellipse space. */
function doesPolygonIntersectEllipse(
  localPoly: readonly CanvasPoint2D[],
  width: number,
  height: number,
): boolean {
  const rx = width * 0.5;
  const ry = height * 0.5;
  if (rx <= 0 || ry <= 0 || localPoly.length === 0) return false;
  const norm = localPoly.map((p) => ({ x: (p.x - rx) / rx, y: (p.y - ry) / ry }));
  if (pointInPolygonRay({ x: 0, y: 0 }, norm)) return true;
  for (let i = 0; i < norm.length; i += 1) {
    const a = norm[i];
    const b = norm[(i + 1) % norm.length];
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const lenSq = vx * vx + vy * vy;
    const t = lenSq <= 1e-12 ? 0 : Math.max(0, Math.min(1, -(a.x * vx + a.y * vy) / lenSq));
    const cx = a.x + t * vx;
    const cy = a.y + t * vy;
    if (cx * cx + cy * cy <= 1 + 1e-9) return true;
  }
  return false;
}

function segmentIntersectionPoint(
  a: CanvasPoint2D,
  b: CanvasPoint2D,
  c: CanvasPoint2D,
  d: CanvasPoint2D,
): CanvasPoint2D | null {
  const rx = b.x - a.x;
  const ry = b.y - a.y;
  const sx = d.x - c.x;
  const sy = d.y - c.y;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-12) return null;
  const qpx = c.x - a.x;
  const qpy = c.y - a.y;
  const t = (qpx * sy - qpy * sx) / denominator;
  const u = (qpx * ry - qpy * rx) / denominator;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { x: a.x + t * rx, y: a.y + t * ry };
}

function doesPolygonIntersectPathClip(
  localPoly: readonly CanvasPoint2D[],
  clipPath: PathNode,
): boolean {
  if (localPoly.length < 3) return false;

  // Flatten every contour once so holes and nested islands follow the clip's SVG fill rule.
  const contours = getPathContours(clipPath)
    .filter((contour) => contour.points.length >= 3)
    .map((contour) => ({
      // Fill closes open subpaths implicitly, but their authored final segment remains open.
      closed: true,
      points: sampleSubpathToPolygon(contour.points, contour.closed, 16),
    }))
    .filter((contour) => contour.points.length >= 3);
  if (contours.length === 0) return false;

  const fillRule = clipPath.style.fillRule ?? 'nonzero';
  const isFilled = (point: CanvasPoint2D) =>
    isPointInCompoundPathFill(contours, point.x, point.y, fillRule);

  // A marquee wholly contained in a filled region is the common fast path.
  if (localPoly.some(isFilled)) return true;

  // Test small witnesses on both sides of a contour edge. This rejects a marquee inside
  // a hole while still detecting a filled island entirely enclosed by the marquee.
  const probeAcrossBoundary = (
    a: CanvasPoint2D,
    b: CanvasPoint2D,
    point: CanvasPoint2D,
  ): boolean => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-10) return false;
    const epsilon = Math.max(1e-6, Math.min(0.01, length * 1e-4));
    const nx = -dy / length;
    const ny = dx / length;
    for (const direction of [-1, 1]) {
      const sample = {
        x: point.x + nx * epsilon * direction,
        y: point.y + ny * epsilon * direction,
      };
      if (isPointInConvexPolygon(sample, localPoly) && isFilled(sample)) return true;
    }
    return false;
  };

  for (const contour of contours) {
    const points = contour.points;
    for (let i = 0; i < points.length; i += 1) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const midpoint = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (isPointInConvexPolygon(midpoint, localPoly) && probeAcrossBoundary(a, b, midpoint)) return true;

      // Probe exact intersections too, catching narrow overlap near a polygon corner.
      for (let j = 0; j < localPoly.length; j += 1) {
        const intersection = segmentIntersectionPoint(
          a, b, localPoly[j], localPoly[(j + 1) % localPoly.length],
        );
        if (intersection && probeAcrossBoundary(a, b, intersection)) return true;
      }
    }
  }

  return false;
}

/** Separating Axis Theorem (SAT) for two convex polygons in world space. */
function convexPolygonsIntersectSAT(
  polyA: readonly CanvasPoint2D[],
  polyB: readonly CanvasPoint2D[],
): boolean {
  if (polyA.length < 3 || polyB.length < 3) return false;
  const testAxes = (poly: readonly CanvasPoint2D[]): boolean => {
    for (let i = 0; i < poly.length; i += 1) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ax = -(b.y - a.y);
      const ay = b.x - a.x;
      if (Math.abs(ax) + Math.abs(ay) < 1e-12) continue;
      let minA = Infinity;
      let maxA = -Infinity;
      for (const p of polyA) {
        const proj = p.x * ax + p.y * ay;
        if (proj < minA) minA = proj;
        if (proj > maxA) maxA = proj;
      }
      let minB = Infinity;
      let maxB = -Infinity;
      for (const p of polyB) {
        const proj = p.x * ax + p.y * ay;
        if (proj < minB) minB = proj;
        if (proj > maxB) maxB = proj;
      }
      if (maxA < minB - 1e-9 || maxB < minA - 1e-9) {
        return false;
      }
    }
    return true;
  };
  return testAxes(polyA) && testAxes(polyB);
}

function polygonSignedArea(poly: readonly CanvasPoint2D[]): number {
  let area2 = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2 * 0.5;
}

/** Clips `poly` against all half-planes of an oriented convex polygon `clipPoly` (positive signed area). */
function clipPolygonByConvexPolygon(
  poly: readonly CanvasPoint2D[],
  clipPoly: readonly CanvasPoint2D[],
): CanvasPoint2D[] {
  let res: CanvasPoint2D[] = [...poly];
  for (let i = 0; i < clipPoly.length && res.length >= 3; i += 1) {
    const a = clipPoly[i];
    const b = clipPoly[(i + 1) % clipPoly.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const inside = (p: CanvasPoint2D) => ex * (p.y - a.y) - ey * (p.x - a.x) >= -1e-9;
    const intersect = (p1: CanvasPoint2D, p2: CanvasPoint2D): CanvasPoint2D => {
      const dx = p2.x - p1.x;
      const dy = p2.y - p1.y;
      const denom = ex * dy - ey * dx;
      if (Math.abs(denom) < 1e-12) return p1;
      const t = (ex * (a.y - p1.y) - ey * (a.x - p1.x)) / denom;
      return { x: p1.x + t * dx, y: p1.y + t * dy };
    };
    res = clipPolygonHalfPlane(res, inside, intersect);
  }
  return res;
}

/**
 * Exact clip-aware marquee intersection test:
 * 1. Clips the marquee polygon through every rect/frame clipping ancestor (and ellipse
 *    bounding rect) using Sutherland-Hodgman, while collecting non-rect (`ellipse`/`path`)
 *    clip ancestors separately.
 * 2. Tests the resulting visible marquee polygon against the candidate node's oriented
 *    world-space quad (via SAT when no non-rect clips, or by forming `vis = M ∩ C_rects ∩ N`
 *    and testing `vis` against each `ellipse`/`path` clip in local space).
 * 3. Safely returns `false` on singular / near-zero determinant matrices (`|det| < 1e-10`).
 */
export function doesMarqueeIntersectClippedNode(
  marqueeWorldRect: WorldRect2D,
  candidateNode: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  let poly: CanvasPoint2D[] = [
    { x: marqueeWorldRect.x, y: marqueeWorldRect.y },
    { x: marqueeWorldRect.x + marqueeWorldRect.width, y: marqueeWorldRect.y },
    { x: marqueeWorldRect.x + marqueeWorldRect.width, y: marqueeWorldRect.y + marqueeWorldRect.height },
    { x: marqueeWorldRect.x, y: marqueeWorldRect.y + marqueeWorldRect.height },
  ];

  // Collect clipping ancestors from immediate parent upward
  const clipAncestors: DesignNode[] = [];
  let parentId = candidateNode.parentId;
  let guard = 0;
  while (parentId && guard < 32) {
    guard += 1;
    const ancestor = nodeById.get(parentId);
    if (!ancestor) break;
    if (doesNodeClipChildren(ancestor)) {
      clipAncestors.push(ancestor);
    }
    parentId = ancestor.parentId;
  }

  const nonRectClipAncestors: DesignNode[] = [];
  for (const ancestor of clipAncestors) {
    if (ancestor.type === 'path') {
      nonRectClipAncestors.push(ancestor);
      continue;
    }
    if (ancestor.type === 'ellipse') {
      nonRectClipAncestors.push(ancestor);
    }
    const worldM = computeNodeWorldMatrix(ancestor, nodeById);
    const invM = safeInvertMatrix(worldM);
    if (!invM) return false;
    const localPoly = poly.map((p) => {
      const docPt = applyMatrixToPoint(invM, p);
      return { x: docPt.x - ancestor.x, y: docPt.y - ancestor.y };
    });
    const clippedLocal = clipPolygonToLocalRect(localPoly, ancestor.width, ancestor.height);
    if (clippedLocal.length < 3) return false;
    poly = clippedLocal.map((p) =>
      applyMatrixToPoint(worldM, { x: p.x + ancestor.x, y: p.y + ancestor.y }),
    );
  }

  if (poly.length < 3) return false;

  const candidateWorldM = computeNodeWorldMatrix(candidateNode, nodeById);
  const det = candidateWorldM[0] * candidateWorldM[3] - candidateWorldM[1] * candidateWorldM[2];
  if (!Number.isFinite(det) || Math.abs(det) < MIN_DET) return false;

  const candidateQuad = [...transformBoxToWorldCorners(
    { x: candidateNode.x, y: candidateNode.y, width: candidateNode.width, height: candidateNode.height },
    candidateWorldM,
  )];
  if (polygonSignedArea(candidateQuad) < 0) {
    candidateQuad.reverse();
  }

  if (nonRectClipAncestors.length === 0) {
    return convexPolygonsIntersectSAT(poly, candidateQuad);
  }

  const vis = clipPolygonByConvexPolygon(poly, candidateQuad);
  if (vis.length < 3) return false;

  for (const ancestor of nonRectClipAncestors) {
    const worldM = computeNodeWorldMatrix(ancestor, nodeById);
    const invM = safeInvertMatrix(worldM);
    if (!invM) return false;
    const localVis = vis.map((p) => {
      const docPt = applyMatrixToPoint(invM, p);
      return { x: docPt.x - ancestor.x, y: docPt.y - ancestor.y };
    });
    if (ancestor.type === 'ellipse') {
      if (!doesPolygonIntersectEllipse(localVis, ancestor.width, ancestor.height)) {
        return false;
      }
    } else if (ancestor.type === 'path') {
      if (!doesPolygonIntersectPathClip(localVis, ancestor)) {
        return false;
      }
    }
  }

  return true;
}
