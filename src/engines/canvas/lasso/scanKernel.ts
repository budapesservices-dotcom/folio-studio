import type { DesignNode, PathNode } from '../../../core/document/types';
import { computeNodeWorldMatrix, type Matrix2D } from '../../../core/transform';
import {
  bboxesOverlap,
  compileEllipseRegion,
  computeBBoxSpan,
  computeContoursBBox,
  computePointsBBox,
  flattenPathContoursWorld,
  flattenRoundedRectWorld,
  invertMatrixConditionAware,
  resolveNodeClipChain,
  type CompiledEllipseRegion,
  type CompiledPolygonRegion,
  type CompiledRegion,
  type FillRule,
  type LassoClipCache,
  type Point2D,
} from './clipChain';

export interface LassoIntersectOptions {
  /** Lasso polygon fill rule (default `'evenodd'` in Branch 1). */
  readonly fillRule?: FillRule;
}

interface Interval1D {
  readonly start: number;
  readonly end: number;
}

const BOUNDARY_EPS = 1e-9;

/** Twice the signed area of a simple polygon. */
export function computePolygonArea2(points: readonly Point2D[]): number {
  let area2 = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2;
}

/**
 * Returns `true` when `points` has fewer than 3 vertices or all vertices lie
 * on a single line within floating-point tolerance. Unlike total signed area,
 * symmetric figure-8 self-intersecting loops return `false` (valid).
 */
export function isCollinearPolygon(points: readonly Point2D[]): boolean {
  if (points.length < 3) return true;
  const p0 = points[0];
  let p1: Point2D | null = null;
  let baseLen = 0;
  for (let i = 1; i < points.length; i += 1) {
    const d = Math.hypot(points[i].x - p0.x, points[i].y - p0.y);
    if (d > baseLen) {
      baseLen = d;
      p1 = points[i];
    }
  }
  if (!p1 || baseLen <= 1e-12) return true;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const tol = Math.max(1e-12, baseLen * 1e-10);
  for (let i = 1; i < points.length; i += 1) {
    const pi = points[i];
    const dist = Math.abs(dx * (pi.y - p0.y) - dy * (pi.x - p0.x)) / baseLen;
    if (dist > tol) return false;
  }
  return true;
}

function pointOnSegment(p: Point2D, a: Point2D, b: Point2D, eps: number): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= eps * eps) {
    return Math.hypot(p.x - a.x, p.y - a.y) <= eps;
  }
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  if (t < -eps || t > 1 + eps) return false;
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  return Math.hypot(p.x - px, p.y - py) <= eps;
}

function pointInPolygonContours(
  p: Point2D,
  contours: readonly (readonly Point2D[])[],
  fillRule: FillRule,
): boolean {
  let winding = 0;
  let insideEvenOdd = false;

  for (let c = 0; c < contours.length; c += 1) {
    const poly = contours[c];
    const n = poly.length;
    if (n < 2) continue;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = poly[j];
      const b = poly[i];
      if (pointOnSegment(p, a, b, BOUNDARY_EPS)) {
        return true;
      }
      if (fillRule === 'evenodd') {
        if ((a.y > p.y) !== (b.y > p.y)) {
          const xInt = a.x + ((p.y - a.y) * (b.x - a.x)) / (b.y - a.y);
          if (p.x < xInt) insideEvenOdd = !insideEvenOdd;
        }
      } else {
        if (a.y <= p.y) {
          if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) {
            winding += 1;
          }
        } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) {
          winding -= 1;
        }
      }
    }
  }

  return fillRule === 'evenodd' ? insideEvenOdd : winding !== 0;
}

function pointInEllipse(p: Point2D, region: CompiledEllipseRegion): boolean {
  const [a, b, c, d, tx, ty] = region.unitInv;
  const u = a * p.x + c * p.y + tx;
  const v = b * p.x + d * p.y + ty;
  return u * u + v * v <= 1 + 1e-10;
}

export function pointInRegion(p: Point2D, region: CompiledRegion): boolean {
  if (
    p.x < region.bbox.minX - BOUNDARY_EPS ||
    p.x > region.bbox.maxX + BOUNDARY_EPS ||
    p.y < region.bbox.minY - BOUNDARY_EPS ||
    p.y > region.bbox.maxY + BOUNDARY_EPS
  ) {
    return false;
  }
  if (region.kind === 'ellipse') {
    return pointInEllipse(p, region);
  }
  return pointInPolygonContours(p, region.contours, region.fillRule);
}

/**
 * Exact segment-segment intersection returning parameter `t` on segment AB
 * and intersection point, or `null` if parallel / non-intersecting.
 */
function intersectSegments(
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D,
): { readonly t: number; readonly point: Point2D } | null {
  const rX = b.x - a.x;
  const rY = b.y - a.y;
  const sX = d.x - c.x;
  const sY = d.y - c.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) <= 1e-14) return null;
  const qpX = c.x - a.x;
  const qpY = c.y - a.y;
  const t = (qpX * sY - qpY * sX) / denom;
  const u = (qpX * rY - qpY * rX) / denom;
  if (t < -1e-12 || t > 1 + 1e-12 || u < -1e-12 || u > 1 + 1e-12) return null;
  const ct = Math.max(0, Math.min(1, t));
  return { t: ct, point: { x: a.x + ct * rX, y: a.y + ct * rY } };
}

/**
 * Analytic segment-ellipse boundary intersection in unit-circle space.
 * Returns parameters `t in [0, 1]` and world intersection points.
 */
function intersectSegmentEllipse(
  a: Point2D,
  b: Point2D,
  ellipse: CompiledEllipseRegion,
): Array<{ readonly t: number; readonly point: Point2D }> {
  const [m0, m1, m2, m3, tx, ty] = ellipse.unitInv;
  const ua = m0 * a.x + m2 * a.y + tx;
  const va = m1 * a.x + m3 * a.y + ty;
  const ub = m0 * b.x + m2 * b.y + tx;
  const vb = m1 * b.x + m3 * b.y + ty;
  const du = ub - ua;
  const dv = vb - va;

  const qa = du * du + dv * dv;
  if (qa <= 1e-18) return [];
  const qb = 2 * (ua * du + va * dv);
  const qc = ua * ua + va * va - 1;
  const disc = qb * qb - 4 * qa * qc;
  if (disc < -1e-12) return [];

  const sqrtDisc = Math.sqrt(Math.max(0, disc));
  const roots = disc <= 1e-12
    ? [-qb / (2 * qa)]
    : [(-qb - sqrtDisc) / (2 * qa), (-qb + sqrtDisc) / (2 * qa)];

  const out: Array<{ readonly t: number; readonly point: Point2D }> = [];
  for (const r of roots) {
    if (r >= -1e-12 && r <= 1 + 1e-12) {
      const ct = Math.max(0, Math.min(1, r));
      out.push({
        t: ct,
        point: { x: a.x + ct * (b.x - a.x), y: a.y + ct * (b.y - a.y) },
      });
    }
  }
  return out;
}

/**
 * Flattens an analytic ellipse into an error-bounded world-space polygon
 * (used only when 2+ ellipses overlap in the same scanline test so Y-events
 * remain complete without needing a quartic solver).
 */
function flattenEllipseToPolygon(ellipse: CompiledEllipseRegion): CompiledPolygonRegion {
  const [u0, u1, u2, u3, cx, cy] = ellipse.unitToWorld;
  const span = Math.max(1e-6, computeBBoxSpan(ellipse.bbox));
  const flatTol = Math.max(1e-9, span * 1e-3);
  const rMax = Math.max(Math.hypot(u0, u1), Math.hypot(u2, u3), 1e-6);
  const cosHalf = Math.max(-1, Math.min(1, 1 - flatTol / rMax));
  const dTheta = Math.acos(cosHalf) * 2;
  const steps = Math.max(16, Math.min(256, Number.isFinite(dTheta) && dTheta > 1e-6 ? Math.ceil((Math.PI * 2) / dTheta) : 64));

  const pts: Point2D[] = [];
  for (let i = 0; i < steps; i += 1) {
    const theta = (i / steps) * Math.PI * 2;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    pts.push({
      x: u0 * ct + u2 * st + cx,
      y: u1 * ct + u3 * st + cy,
    });
  }
  return {
    kind: 'polygon',
    contours: [pts],
    fillRule: 'nonzero',
    bbox: computePointsBBox(pts),
  };
}

function scanlinePolygonIntervals(region: CompiledPolygonRegion, y: number): Interval1D[] {
  if (y <= region.bbox.minY || y >= region.bbox.maxY) return [];

  if (region.fillRule === 'evenodd') {
    const xs: number[] = [];
    for (let c = 0; c < region.contours.length; c += 1) {
      const poly = region.contours[c];
      const n = poly.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = poly[j];
        const b = poly[i];
        if ((a.y <= y && b.y > y) || (b.y <= y && a.y > y)) {
          const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
          xs.push(x);
        }
      }
    }
    xs.sort((u, v) => u - v);
    const out: Interval1D[] = [];
    for (let i = 0; i + 1 < xs.length; i += 2) {
      if (xs[i + 1] > xs[i]) {
        out.push({ start: xs[i], end: xs[i + 1] });
      }
    }
    return out;
  }

  // Nonzero winding rule
  const crossings: Array<{ x: number; dir: number }> = [];
  for (let c = 0; c < region.contours.length; c += 1) {
    const poly = region.contours[c];
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = poly[j];
      const b = poly[i];
      if (a.y <= y && b.y > y) {
        const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
        crossings.push({ x, dir: 1 });
      } else if (b.y <= y && a.y > y) {
        const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
        crossings.push({ x, dir: -1 });
      }
    }
  }
  crossings.sort((u, v) => u.x - v.x);
  const out: Interval1D[] = [];
  let winding = 0;
  let openStart: number | null = null;
  for (let i = 0; i < crossings.length; i += 1) {
    const prevWinding = winding;
    winding += crossings[i].dir;
    if (prevWinding === 0 && winding !== 0) {
      openStart = crossings[i].x;
    } else if (prevWinding !== 0 && winding === 0 && openStart !== null) {
      if (crossings[i].x > openStart) {
        out.push({ start: openStart, end: crossings[i].x });
      }
      openStart = null;
    }
  }
  return out;
}

/**
 * Analytic 1D scanline interval for an ellipse at horizontal line `y`:
 *   u = A*x + B, v = C*x + D
 *   (A^2 + C^2)*x^2 + 2*(A*B + C*D)*x + (B^2 + D^2 - 1) <= 0
 */
function scanlineEllipseIntervals(region: CompiledEllipseRegion, y: number): Interval1D[] {
  if (y <= region.bbox.minY || y >= region.bbox.maxY) return [];
  const [A, C, m2, m3, tx, ty] = region.unitInv;
  const B = m2 * y + tx;
  const D = m3 * y + ty;
  const qa = A * A + C * C;
  if (qa <= 1e-18) return [];
  const qb = 2 * (A * B + C * D);
  const qc = B * B + D * D - 1;
  const disc = qb * qb - 4 * qa * qc;
  if (disc <= 0) return [];
  const sqrtDisc = Math.sqrt(disc);
  const x0 = (-qb - sqrtDisc) / (2 * qa);
  const x1 = (-qb + sqrtDisc) / (2 * qa);
  return x1 > x0 ? [{ start: x0, end: x1 }] : [];
}

function scanlineRegionIntervals(region: CompiledRegion, y: number): Interval1D[] {
  return region.kind === 'ellipse'
    ? scanlineEllipseIntervals(region, y)
    : scanlinePolygonIntervals(region, y);
}

function intersectTwoIntervalLists(a: readonly Interval1D[], b: readonly Interval1D[]): Interval1D[] {
  const out: Interval1D[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start);
    const end = Math.min(a[i].end, b[j].end);
    if (end > start) {
      out.push({ start, end });
    }
    if (a[i].end < b[j].end) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return out;
}

function isOpenUnfilledPath(node: PathNode): boolean {
  const contours = node.subpaths && node.subpaths.length > 0
    ? [{ closed: node.closed }, ...node.subpaths]
    : [{ closed: node.closed }];
  const anyClosed = contours.some((c) => c.closed);
  if (anyClosed) return false;
  const fill = node.style.fill?.trim().toLowerCase();
  return !fill || fill === 'none' || fill === 'transparent';
}

/**
 * 1D parameter-splitting intersection test for zero-area polylines
 * (lines, arrows, open paths without fill) against Lasso + all ancestor clips.
 */
function doesPolylinesIntersectLassoAndClips(
  polylines: readonly (readonly Point2D[])[],
  lassoRegion: CompiledPolygonRegion,
  clipRegions: readonly CompiledRegion[],
): boolean {
  const allContain = (p: Point2D): boolean => {
    if (!pointInRegion(p, lassoRegion)) return false;
    for (let i = 0; i < clipRegions.length; i += 1) {
      if (!pointInRegion(p, clipRegions[i])) return false;
    }
    return true;
  };

  const boundaryPolygons: CompiledPolygonRegion[] = [lassoRegion];
  const boundaryEllipses: CompiledEllipseRegion[] = [];
  for (const clip of clipRegions) {
    if (clip.kind === 'ellipse') boundaryEllipses.push(clip);
    else boundaryPolygons.push(clip);
  }

  for (const line of polylines) {
    for (let i = 0; i + 1 < line.length; i += 1) {
      const a = line[i];
      const b = line[i + 1];
      const ts: number[] = [0, 1];

      for (const polyRegion of boundaryPolygons) {
        for (const contour of polyRegion.contours) {
          const n = contour.length;
          for (let k = 0, j = n - 1; k < n; j = k++) {
            const hit = intersectSegments(a, b, contour[j], contour[k]);
            if (hit) ts.push(hit.t);
          }
        }
      }
      for (const ellipse of boundaryEllipses) {
        const hits = intersectSegmentEllipse(a, b, ellipse);
        for (const hit of hits) ts.push(hit.t);
      }

      ts.sort((u, v) => u - v);
      // Test endpoints and sub-interval midpoints
      for (let k = 0; k < ts.length; k += 1) {
        const t = ts[k];
        if (allContain({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) })) {
          return true;
        }
        if (k + 1 < ts.length && ts[k + 1] - t > 1e-12) {
          const tm = (t + ts[k + 1]) * 0.5;
          if (allContain({ x: a.x + tm * (b.x - a.x), y: a.y + tm * (b.y - a.y) })) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function collectRegionEdges(region: CompiledPolygonRegion): Array<readonly [Point2D, Point2D]> {
  const edges: Array<readonly [Point2D, Point2D]> = [];
  for (const contour of region.contours) {
    const n = contour.length;
    if (n < 2) continue;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      edges.push([contour[j], contour[i]]);
    }
  }
  return edges;
}

function compileNodeRegion(
  node: DesignNode,
  worldMatrix: Matrix2D,
): CompiledRegion | { readonly kind: 'polylines'; readonly lines: readonly (readonly Point2D[])[] } | null {
  if (node.type === 'path') {
    const lines = flattenPathContoursWorld(node, worldMatrix);
    if (lines.length === 0) return null;
    if (isOpenUnfilledPath(node)) {
      return { kind: 'polylines', lines };
    }
    const validContours = lines.filter((c) => c.length >= 3);
    if (validContours.length === 0) {
      return { kind: 'polylines', lines };
    }
    return {
      kind: 'polygon',
      contours: validContours,
      fillRule: node.style.fillRule ?? 'nonzero',
      bbox: computeContoursBBox(validContours),
    };
  }

  if (node.width <= 0 || node.height <= 0) return null;

  if (node.type === 'ellipse') {
    return compileEllipseRegion(node.x, node.y, node.width, node.height, worldMatrix);
  }

  const borderRadius =
    node.type === 'frame' || node.type === 'rect' ? node.style.radius : undefined;
  const cornerRadii =
    node.type === 'frame' || node.type === 'rect' ? node.style.cornerRadii : undefined;
  const poly = flattenRoundedRectWorld(
    node.x,
    node.y,
    node.width,
    node.height,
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
 * Exact, zoom-invariant Crossing intersection test between a Lasso polygon
 * and the visible (clipped) footprint of a `DesignNode`:
 *   L ∩ N ∩ C_1 ∩ ... ∩ C_k ≠ ∅
 */
export function doesLassoIntersectVisibleNode(
  lassoPoints: readonly Point2D[],
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  clipCache: LassoClipCache,
  options: LassoIntersectOptions = {},
): boolean {
  if (isCollinearPolygon(lassoPoints)) return false;

  const lassoBBox = computePointsBBox(lassoPoints);
  const clipChain = resolveNodeClipChain(node, nodeById, lassoBBox, clipCache);
  if (clipChain === 'OUTSIDE') return false;

  const worldMatrix = computeNodeWorldMatrix(node, nodeById);
  if (!invertMatrixConditionAware(worldMatrix)) return false;

  const lassoRegion: CompiledPolygonRegion = {
    kind: 'polygon',
    contours: [lassoPoints],
    fillRule: options.fillRule ?? 'evenodd',
    bbox: lassoBBox,
  };
  const clipRegions: CompiledRegion[] = clipChain.map((c) => c.region);

  const compiledNode = compileNodeRegion(node, worldMatrix);
  if (!compiledNode) return false;

  // 1D safe path for zero-area shapes (lines, arrows, open unfilled paths)
  if (compiledNode.kind === 'polylines') {
    return doesPolylinesIntersectLassoAndClips(compiledNode.lines, lassoRegion, clipRegions);
  }

  // Fast AABB rejection against node & all clip regions
  if (!bboxesOverlap(compiledNode.bbox, lassoBBox)) return false;
  for (let i = 0; i < clipRegions.length; i += 1) {
    if (!bboxesOverlap(compiledNode.bbox, clipRegions[i].bbox)) return false;
  }

  const allRegions: CompiledRegion[] = [lassoRegion, compiledNode, ...clipRegions];
  const allContain = (p: Point2D): boolean => {
    for (let i = 0; i < allRegions.length; i += 1) {
      if (!pointInRegion(p, allRegions[i])) return false;
    }
    return true;
  };

  // --- Clip-Safe Fast Witness (handles interior hits & boundary tangency) ---
  if (compiledNode.kind === 'ellipse') {
    if (allContain(compiledNode.center)) return true;
  } else {
    const cx = (compiledNode.bbox.minX + compiledNode.bbox.maxX) * 0.5;
    const cy = (compiledNode.bbox.minY + compiledNode.bbox.maxY) * 0.5;
    if (allContain({ x: cx, y: cy })) return true;
    for (const contour of compiledNode.contours) {
      for (const p of contour) {
        if (allContain(p)) return true;
      }
    }
  }
  for (const p of lassoPoints) {
    if (
      p.x >= compiledNode.bbox.minX - BOUNDARY_EPS &&
      p.x <= compiledNode.bbox.maxX + BOUNDARY_EPS &&
      p.y >= compiledNode.bbox.minY - BOUNDARY_EPS &&
      p.y <= compiledNode.bbox.maxY + BOUNDARY_EPS &&
      allContain(p)
    ) {
      return true;
    }
  }

  // --- Event-Complete Midpoint Scanline ---
  let lo = -Infinity;
  let hi = Infinity;
  for (const r of allRegions) {
    if (r.bbox.minY > lo) lo = r.bbox.minY;
    if (r.bbox.maxY < hi) hi = r.bbox.maxY;
  }
  if (hi <= lo) return false;

  // Keep at most 1 analytic ellipse; flatten any additional ellipses so all Y-events
  // are exact without requiring a quartic ellipse-ellipse solver.
  let analyticEllipse: CompiledEllipseRegion | null = null;
  const scanRegions: CompiledRegion[] = [];
  const polyRegions: CompiledPolygonRegion[] = [];

  for (const r of allRegions) {
    if (r.kind === 'ellipse') {
      if (!analyticEllipse) {
        analyticEllipse = r;
        scanRegions.push(r);
      } else {
        const flattened = flattenEllipseToPolygon(r);
        scanRegions.push(flattened);
        polyRegions.push(flattened);
      }
    } else {
      scanRegions.push(r);
      polyRegions.push(r);
    }
  }

  const rawEvents: number[] = [lo, hi];
  const allEdges: Array<readonly [Point2D, Point2D]> = [];

  for (const pr of polyRegions) {
    for (const contour of pr.contours) {
      for (const p of contour) {
        if (p.y >= lo && p.y <= hi) rawEvents.push(p.y);
      }
    }
    const edges = collectRegionEdges(pr);
    for (const edge of edges) {
      allEdges.push(edge);
    }
  }

  // All edge-edge intersections (including Lasso self-intersections) in [lo, hi]
  for (let i = 0; i < allEdges.length; i += 1) {
    const [a, b] = allEdges[i];
    const e1MinY = Math.min(a.y, b.y);
    const e1MaxY = Math.max(a.y, b.y);
    if (e1MaxY < lo || e1MinY > hi) continue;

    if (analyticEllipse) {
      const hits = intersectSegmentEllipse(a, b, analyticEllipse);
      for (const h of hits) {
        if (allContain(h.point)) return true;
        if (h.point.y >= lo && h.point.y <= hi) rawEvents.push(h.point.y);
      }
    }

    for (let j = i + 1; j < allEdges.length; j += 1) {
      const [c, d] = allEdges[j];
      const e2MinY = Math.min(c.y, d.y);
      const e2MaxY = Math.max(c.y, d.y);
      if (e2MaxY < lo || e2MinY > hi) continue;
      if (e1MaxY < e2MinY || e2MaxY < e1MinY) continue;
      const hit = intersectSegments(a, b, c, d);
      if (hit) {
        if (allContain(hit.point)) return true;
        if (hit.point.y >= lo && hit.point.y <= hi) rawEvents.push(hit.point.y);
      }
    }
  }

  rawEvents.sort((a, b) => a - b);
  const ys: number[] = [];
  for (let i = 0; i < rawEvents.length; i += 1) {
    const y = rawEvents[i];
    if (ys.length === 0) {
      ys.push(y);
    } else {
      const prev = ys[ys.length - 1];
      const dedupeTol = Math.max(1e-11, Math.abs(y) * 1e-12);
      if (y - prev > dedupeTol) {
        ys.push(y);
      }
    }
  }

  for (let i = 1; i < ys.length; i += 1) {
    const ym = (ys[i - 1] + ys[i]) * 0.5;
    let current = scanlineRegionIntervals(scanRegions[0], ym);
    if (current.length === 0) continue;

    for (let r = 1; r < scanRegions.length; r += 1) {
      const next = scanlineRegionIntervals(scanRegions[r], ym);
      if (next.length === 0) {
        current = [];
        break;
      }
      current = intersectTwoIntervalLists(current, next);
      if (current.length === 0) break;
    }

    if (current.length > 0) {
      return true;
    }
  }

  return false;
}
