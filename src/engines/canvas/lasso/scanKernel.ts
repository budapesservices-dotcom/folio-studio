import type { DesignNode } from '../../../core/document/types';
import { computeNodeWorldMatrix } from '../../../core/transform';
import {
  bboxesOverlap,
  computeBBoxSpan,
  computePointsBBox,
  createLassoClipCache,
  invertMatrixConditionAware,
  resolveNodeClipChain,
  type CompiledEllipseRegion,
  type CompiledPolygonRegion,
  type CompiledRegion,
  type FillRule,
  type LassoClipCache,
  type Point2D,
} from './clipChain';
import { compileNodeInkAtoms, type InkAtom } from './inkGeometry';
import { compileLassoRegion, type CompiledLassoRegion, type Interval1D } from './lassoRegion';

export type LassoSelectionMode = 'crossing' | 'enclosed' | 'coverage';

export interface LassoIntersectOptions {
  /** Lasso polygon fill rule (default `'evenodd'`). */
  readonly fillRule?: FillRule;
  /** Selection mode (default `'crossing'`). */
  readonly mode?: LassoSelectionMode;
  /** Coverage threshold in `(0, 1]` for `mode === 'coverage'` (default `0.95`). */
  readonly coverageThreshold?: number;
}

export interface LassoCoverageResult {
  readonly intersectionArea: number;
  readonly visibleArea: number;
  readonly coverage: number;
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

function scanlinePolygonIntervalsWindowed(
  region: CompiledPolygonRegion,
  y: number,
  xLo: number,
  xHi: number,
): Interval1D[] {
  if (y <= region.bbox.minY || y >= region.bbox.maxY || xHi <= xLo) return [];

  if (region.fillRule === 'evenodd') {
    let baseParity = 0;
    const xs: number[] = [];
    for (let c = 0; c < region.contours.length; c += 1) {
      const poly = region.contours[c];
      const n = poly.length;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = poly[j];
        const b = poly[i];
        if (!((a.y <= y && b.y > y) || (b.y <= y && a.y > y))) continue;
        const eMinX = a.x < b.x ? a.x : b.x;
        const eMaxX = a.x > b.x ? a.x : b.x;
        if (eMinX > xHi) continue;
        if (eMaxX < xLo) {
          baseParity ^= 1;
          continue;
        }
        const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
        if (x < xLo) {
          baseParity ^= 1;
        } else if (x <= xHi) {
          xs.push(x);
        }
      }
    }
    if (xs.length === 0) {
      return baseParity === 1 ? [{ start: xLo, end: xHi }] : [];
    }
    xs.sort((u, v) => u - v);
    const out: Interval1D[] = [];
    let parity = baseParity;
    let openStart = parity === 1 ? xLo : NaN;
    for (let i = 0; i < xs.length; i += 1) {
      const x = xs[i];
      if (parity === 0) {
        openStart = x;
        parity = 1;
      } else {
        if (x > openStart) out.push({ start: openStart, end: x });
        parity = 0;
      }
    }
    if (parity === 1 && xHi > openStart) {
      out.push({ start: openStart, end: xHi });
    }
    return out;
  }

  let baseWinding = 0;
  const crossings: Array<{ x: number; dir: number }> = [];
  for (let c = 0; c < region.contours.length; c += 1) {
    const poly = region.contours[c];
    const n = poly.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const a = poly[j];
      const b = poly[i];
      let dir = 0;
      if (a.y <= y && b.y > y) dir = 1;
      else if (b.y <= y && a.y > y) dir = -1;
      else continue;
      const eMinX = a.x < b.x ? a.x : b.x;
      const eMaxX = a.x > b.x ? a.x : b.x;
      if (eMinX > xHi) continue;
      if (eMaxX < xLo) {
        baseWinding += dir;
        continue;
      }
      const x = a.x + ((y - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (x < xLo) {
        baseWinding += dir;
      } else if (x <= xHi) {
        crossings.push({ x, dir });
      }
    }
  }
  if (crossings.length === 0) {
    return baseWinding !== 0 ? [{ start: xLo, end: xHi }] : [];
  }
  crossings.sort((u, v) => u.x - v.x);
  const out: Interval1D[] = [];
  let winding = baseWinding;
  let openStart = winding !== 0 ? xLo : NaN;
  for (let i = 0; i < crossings.length; i += 1) {
    const prev = winding;
    winding += crossings[i].dir;
    if (prev === 0 && winding !== 0) {
      openStart = crossings[i].x;
    } else if (prev !== 0 && winding === 0) {
      if (crossings[i].x > openStart) {
        out.push({ start: openStart, end: crossings[i].x });
      }
    }
  }
  if (winding !== 0 && xHi > openStart) {
    out.push({ start: openStart, end: xHi });
  }
  return out;
}

function scanlineRegionIntervalsWindowed(
  region: CompiledRegion,
  y: number,
  xLo: number,
  xHi: number,
): Interval1D[] {
  if (region.kind === 'ellipse') {
    const raw = scanlineEllipseIntervals(region, y);
    if (raw.length === 0) return [];
    return intersectTwoIntervalLists(raw, [{ start: xLo, end: xHi }]);
  }
  return scanlinePolygonIntervalsWindowed(region, y, xLo, xHi);
}

function unionIntervalLists(lists: readonly (readonly Interval1D[])[]): Interval1D[] {
  const flat: Interval1D[] = [];
  for (let i = 0; i < lists.length; i += 1) {
    const list = lists[i];
    for (let j = 0; j < list.length; j += 1) {
      flat.push(list[j]);
    }
  }
  if (flat.length <= 1) return flat;
  flat.sort((a, b) => a.start - b.start);
  const out: Interval1D[] = [flat[0]];
  for (let i = 1; i < flat.length; i += 1) {
    const cur = flat[i];
    const prev = out[out.length - 1];
    if (cur.start <= prev.end) {
      if (cur.end > prev.end) {
        out[out.length - 1] = { start: prev.start, end: cur.end };
      }
    } else {
      out.push(cur);
    }
  }
  return out;
}

function intervalsLength(intervals: readonly Interval1D[]): number {
  let total = 0;
  for (let i = 0; i < intervals.length; i += 1) {
    total += intervals[i].end - intervals[i].start;
  }
  return total;
}

function isCompiledLassoRegion(
  input: CompiledLassoRegion | readonly Point2D[],
): input is CompiledLassoRegion {
  return !Array.isArray(input) && 'kind' in input && input.kind === 'compiled-lasso';
}

function resolveCompiledLasso(
  input: CompiledLassoRegion | readonly Point2D[],
  fillRule: FillRule,
): CompiledLassoRegion | null {
  if (isCompiledLassoRegion(input)) {
    return input.fillRule === fillRule ? input : compileLassoRegion(input.toPoints(), fillRule);
  }
  return compileLassoRegion(input, fillRule);
}

interface SweepEdge {
  readonly a: Point2D;
  readonly b: Point2D;
  readonly minY: number;
  readonly maxY: number;
  readonly minX: number;
  readonly maxX: number;
}

/**
 * Sub-quadratic Y-event collector shared by both the intersection kernel and the
 * coverage kernel:
 * 1. Appends Lasso vertex Ys + lazy-cached Lasso self-intersections (compiled at most 1x per gesture).
 * 2. Collects non-Lasso vertices & edges overlapping `[lo, hi]`.
 * 3. Intersects each non-Lasso edge against Lasso via Y-bucket `collectSegmentIntersectionYs`.
 * 4. Runs a `minY`-sorted sweep across non-Lasso edges (`break` when `e2.minY > e1.maxY` + X-AABB skip).
 * 5. Intersects `analyticEllipse` (if any) only against overlapping non-Lasso edges and Lasso edges in the ellipse's Y-buckets & X-span.
 *
 * Returns `true` immediately if `onHitPoint` witnesses a valid intersection point.
 */
function collectSubQuadraticEventYs(
  compiledLasso: CompiledLassoRegion,
  nonLassoPolys: readonly CompiledPolygonRegion[],
  analyticEllipse: CompiledEllipseRegion | null,
  lo: number,
  hi: number,
  rawEvents: number[],
  onHitPoint?: (pt: Point2D) => boolean,
): boolean {
  compiledLasso.collectVertexAndSelfEventYs(lo, hi, rawEvents);

  const nonLassoEdges: SweepEdge[] = [];
  for (let pIdx = 0; pIdx < nonLassoPolys.length; pIdx += 1) {
    const pr = nonLassoPolys[pIdx];
    for (let cIdx = 0; cIdx < pr.contours.length; cIdx += 1) {
      const contour = pr.contours[cIdx];
      const n = contour.length;
      for (let i = 0; i < n; i += 1) {
        const pt = contour[i];
        if (pt.y >= lo && pt.y <= hi) rawEvents.push(pt.y);
      }
      if (n < 2) continue;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const a = contour[j];
        const b = contour[i];
        const eMinY = a.y < b.y ? a.y : b.y;
        const eMaxY = a.y > b.y ? a.y : b.y;
        if (eMaxY < lo || eMinY > hi) continue;
        const eMinX = a.x < b.x ? a.x : b.x;
        const eMaxX = a.x > b.x ? a.x : b.x;
        nonLassoEdges.push({ a, b, minY: eMinY, maxY: eMaxY, minX: eMinX, maxX: eMaxX });
      }
    }
  }

  // Non-Lasso edges vs Lasso (Y-bucket accelerated) + vs analyticEllipse
  for (let i = 0; i < nonLassoEdges.length; i += 1) {
    const e = nonLassoEdges[i];
    if (compiledLasso.collectSegmentIntersectionYs(e.a, e.b, lo, hi, rawEvents, onHitPoint)) {
      return true;
    }
    if (analyticEllipse) {
      const eb = analyticEllipse.bbox;
      if (
        !(
          e.maxX + BOUNDARY_EPS < eb.minX ||
          e.minX - BOUNDARY_EPS > eb.maxX ||
          e.maxY + BOUNDARY_EPS < eb.minY ||
          e.minY - BOUNDARY_EPS > eb.maxY
        )
      ) {
        const hits = intersectSegmentEllipse(e.a, e.b, analyticEllipse);
        for (let h = 0; h < hits.length; h += 1) {
          const hp = hits[h].point;
          if (onHitPoint && onHitPoint(hp)) return true;
          if (hp.y >= lo && hp.y <= hi) rawEvents.push(hp.y);
        }
      }
    }
  }

  // Analytic ellipse vs Lasso edges in the ellipse's Y-buckets & X-span
  if (analyticEllipse) {
    const eb = analyticEllipse.bbox;
    const qMinY = eb.minY > lo ? eb.minY : lo;
    const qMaxY = eb.maxY < hi ? eb.maxY : hi;
    if (qMaxY + BOUNDARY_EPS >= qMinY) {
      const hitEarly = compiledLasso.forEachEdgeInBBox(
        eb.minX,
        qMinY,
        eb.maxX,
        qMaxY,
        (ax, ay, bx, by) => {
          const hits = intersectSegmentEllipse({ x: ax, y: ay }, { x: bx, y: by }, analyticEllipse);
          for (let h = 0; h < hits.length; h += 1) {
            const hp = hits[h].point;
            if (onHitPoint && onHitPoint(hp)) return true;
            if (hp.y >= lo && hp.y <= hi) rawEvents.push(hp.y);
          }
          return false;
        },
      );
      if (hitEarly) return true;
    }
  }

  // Non-Lasso vs Non-Lasso: minY-sorted sweep with early break & X-AABB pruning
  if (nonLassoEdges.length > 1) {
    nonLassoEdges.sort((u, v) => u.minY - v.minY);
    for (let i = 0; i < nonLassoEdges.length; i += 1) {
      const e1 = nonLassoEdges[i];
      for (let j = i + 1; j < nonLassoEdges.length; j += 1) {
        const e2 = nonLassoEdges[j];
        if (e2.minY > e1.maxY + BOUNDARY_EPS) break;
        if (e1.maxX + BOUNDARY_EPS < e2.minX || e2.maxX + BOUNDARY_EPS < e1.minX) continue;
        const hit = intersectSegments(e1.a, e1.b, e2.a, e2.b);
        if (hit) {
          if (onHitPoint && onHitPoint(hit.point)) return true;
          if (hit.point.y >= lo && hit.point.y <= hi) rawEvents.push(hit.point.y);
        }
      }
    }
  }

  return false;
}

function doesLassoIntersectInkAtom(
  compiledLasso: CompiledLassoRegion,
  atom: InkAtom,
  clipRegions: readonly CompiledRegion[],
): boolean {
  // 1D safe path for zero-area shapes (open unfilled paths with strokeWidth <= 0)
  if (atom.kind === 'polylines') {
    const lassoRegion: CompiledPolygonRegion = {
      kind: 'polygon',
      contours: [compiledLasso.toPoints()],
      fillRule: compiledLasso.fillRule,
      bbox: compiledLasso.bbox,
    };
    return doesPolylinesIntersectLassoAndClips(atom.lines, lassoRegion, clipRegions);
  }

  // Fast AABB rejection against atom & all clip regions
  if (!bboxesOverlap(atom.bbox, compiledLasso.bbox)) return false;
  for (let i = 0; i < clipRegions.length; i += 1) {
    if (!bboxesOverlap(atom.bbox, clipRegions[i].bbox)) return false;
  }

  const allContain = (p: Point2D): boolean => {
    if (!compiledLasso.containsPoint(p.x, p.y)) return false;
    if (!pointInRegion(p, atom)) return false;
    for (let i = 0; i < clipRegions.length; i += 1) {
      if (!pointInRegion(p, clipRegions[i])) return false;
    }
    return true;
  };

  // --- Clip-Safe Fast Witness (handles interior hits & boundary tangency) ---
  if (atom.kind === 'ellipse') {
    if (allContain(atom.center)) return true;
  } else {
    const cx = (atom.bbox.minX + atom.bbox.maxX) * 0.5;
    const cy = (atom.bbox.minY + atom.bbox.maxY) * 0.5;
    if (allContain({ x: cx, y: cy })) return true;
    for (const contour of atom.contours) {
      for (const p of contour) {
        if (allContain(p)) return true;
      }
    }
  }
  const xy = compiledLasso.xy;
  const lassoCount = compiledLasso.count;
  for (let i = 0; i < lassoCount; i += 1) {
    const px = xy[i * 2];
    const py = xy[i * 2 + 1];
    if (
      px >= atom.bbox.minX - BOUNDARY_EPS &&
      px <= atom.bbox.maxX + BOUNDARY_EPS &&
      py >= atom.bbox.minY - BOUNDARY_EPS &&
      py <= atom.bbox.maxY + BOUNDARY_EPS &&
      allContain({ x: px, y: py })
    ) {
      return true;
    }
  }

  // --- Event-Complete Midpoint Scanline with Per-Set Windowed baseWinding ---
  const nonLassoRegions: CompiledRegion[] = [atom, ...clipRegions];
  let lo = compiledLasso.bbox.minY;
  let hi = compiledLasso.bbox.maxY;
  let xLo = compiledLasso.bbox.minX;
  let xHi = compiledLasso.bbox.maxX;
  for (const r of nonLassoRegions) {
    if (r.bbox.minY > lo) lo = r.bbox.minY;
    if (r.bbox.maxY < hi) hi = r.bbox.maxY;
    if (r.bbox.minX > xLo) xLo = r.bbox.minX;
    if (r.bbox.maxX < xHi) xHi = r.bbox.maxX;
  }
  if (hi <= lo || xHi <= xLo) return false;

  // Keep at most 1 analytic ellipse; flatten any additional ellipses so all Y-events
  // are exact without requiring a quartic ellipse-ellipse solver.
  let analyticEllipse: CompiledEllipseRegion | null = null;
  const scanRegions: CompiledRegion[] = [];
  const nonLassoPolys: CompiledPolygonRegion[] = [];

  for (const r of nonLassoRegions) {
    if (r.kind === 'ellipse') {
      if (!analyticEllipse) {
        analyticEllipse = r;
        scanRegions.push(r);
      } else {
        const flattened = flattenEllipseToPolygon(r);
        scanRegions.push(flattened);
        nonLassoPolys.push(flattened);
      }
    } else {
      scanRegions.push(r);
      nonLassoPolys.push(r);
    }
  }

  const rawEvents: number[] = [lo, hi];
  if (
    collectSubQuadraticEventYs(
      compiledLasso,
      nonLassoPolys,
      analyticEllipse,
      lo,
      hi,
      rawEvents,
      allContain,
    )
  ) {
    return true;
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
    let current = compiledLasso.scanlineIntervalsWindowed(ym, xLo, xHi);
    if (current.length === 0) continue;

    for (let r = 0; r < scanRegions.length; r += 1) {
      const next = scanlineRegionIntervalsWindowed(scanRegions[r], ym, xLo, xHi);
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

/**
 * Computes a tolerance-bounded numerical estimate of visible area and
 * Lasso-intersection area for `node` using Event-Complete Scanline with
 * multi-atom 1D union (preventing double-counting), adaptive curve flattening,
 * polygonal stroke capsules, and 3-point Simpson's rule on slabs with an active
 * analytic ellipse (not an exact closed-form analytic integral).
 * Always bypasses Fast Witness early-accept.
 */
export function computeLassoNodeCoverage(
  lassoInput: CompiledLassoRegion | readonly Point2D[],
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  _clipCache: LassoClipCache,
  options: Pick<LassoIntersectOptions, 'fillRule'> = {},
): LassoCoverageResult {
  const zero: LassoCoverageResult = { intersectionArea: 0, visibleArea: 0, coverage: 0 };
  const compiledLasso = resolveCompiledLasso(lassoInput, options.fillRule ?? 'evenodd');
  if (!compiledLasso) return zero;

  const worldMatrix = computeNodeWorldMatrix(node, nodeById);
  if (!invertMatrixConditionAware(worldMatrix)) return zero;

  // For visibleArea we need the full clip chain using an isolated cache so
  // 'OUTSIDE' entries from Lasso-bbox queries never poison visibleArea.
  const fullWorldBBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };
  const clipChain = resolveNodeClipChain(node, nodeById, fullWorldBBox, createLassoClipCache());
  if (clipChain === 'OUTSIDE') return zero;

  const rawAtoms = compileNodeInkAtoms(node, worldMatrix);
  const areaAtoms: CompiledRegion[] = [];
  for (const a of rawAtoms) {
    if (a.kind !== 'polylines') areaAtoms.push(a);
  }
  if (areaAtoms.length === 0) return zero;

  const clipRegions: CompiledRegion[] = clipChain.map((c) => c.region);

  // Union Y/X bounds across all area atoms, then intersect with clip bounds
  let atomMinY = Infinity;
  let atomMaxY = -Infinity;
  let atomMinX = Infinity;
  let atomMaxX = -Infinity;
  for (const a of areaAtoms) {
    if (a.bbox.minY < atomMinY) atomMinY = a.bbox.minY;
    if (a.bbox.maxY > atomMaxY) atomMaxY = a.bbox.maxY;
    if (a.bbox.minX < atomMinX) atomMinX = a.bbox.minX;
    if (a.bbox.maxX > atomMaxX) atomMaxX = a.bbox.maxX;
  }

  let lo = atomMinY;
  let hi = atomMaxY;
  let xLo = atomMinX;
  let xHi = atomMaxX;
  for (const c of clipRegions) {
    if (c.bbox.minY > lo) lo = c.bbox.minY;
    if (c.bbox.maxY < hi) hi = c.bbox.maxY;
    if (c.bbox.minX > xLo) xLo = c.bbox.minX;
    if (c.bbox.maxX < xHi) xHi = c.bbox.maxX;
  }
  if (hi <= lo || xHi <= xLo) return zero;

  // Keep at most 1 analytic ellipse; flatten additional ellipses so Y-events are complete
  let analyticEllipse: CompiledEllipseRegion | null = null;
  const scanAtoms: CompiledRegion[] = [];
  const scanClips: CompiledRegion[] = [];
  const nonLassoPolys: CompiledPolygonRegion[] = [];

  const registerRegion = (r: CompiledRegion, target: CompiledRegion[]) => {
    if (r.kind === 'ellipse') {
      if (!analyticEllipse) {
        analyticEllipse = r;
        target.push(r);
      } else {
        const flattened = flattenEllipseToPolygon(r);
        target.push(flattened);
        nonLassoPolys.push(flattened);
      }
    } else {
      target.push(r);
      nonLassoPolys.push(r);
    }
  };

  for (const a of areaAtoms) registerRegion(a, scanAtoms);
  for (const c of clipRegions) registerRegion(c, scanClips);

  const rawEvents: number[] = [lo, hi];
  const activeEllipse = analyticEllipse as CompiledEllipseRegion | null;
  if (activeEllipse) {
    if (activeEllipse.bbox.minY >= lo && activeEllipse.bbox.minY <= hi) {
      rawEvents.push(activeEllipse.bbox.minY);
    }
    if (activeEllipse.bbox.maxY >= lo && activeEllipse.bbox.maxY <= hi) {
      rawEvents.push(activeEllipse.bbox.maxY);
    }
  }

  collectSubQuadraticEventYs(
    compiledLasso,
    nonLassoPolys,
    activeEllipse,
    lo,
    hi,
    rawEvents,
  );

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

  const evalLine = (y: number): { readonly visLen: number; readonly hitLen: number } => {
    const atomIntervals: Interval1D[][] = [];
    for (let a = 0; a < scanAtoms.length; a += 1) {
      const ivs = scanlineRegionIntervalsWindowed(scanAtoms[a], y, xLo, xHi);
      if (ivs.length > 0) atomIntervals.push(ivs);
    }
    if (atomIntervals.length === 0) return { visLen: 0, hitLen: 0 };

    let visible = atomIntervals.length === 1 ? atomIntervals[0] : unionIntervalLists(atomIntervals);
    for (let c = 0; c < scanClips.length; c += 1) {
      const clipIvs = scanlineRegionIntervalsWindowed(scanClips[c], y, xLo, xHi);
      if (clipIvs.length === 0) return { visLen: 0, hitLen: 0 };
      visible = intersectTwoIntervalLists(visible, clipIvs);
      if (visible.length === 0) return { visLen: 0, hitLen: 0 };
    }

    const visLen = intervalsLength(visible);
    if (visLen <= 0) return { visLen: 0, hitLen: 0 };

    const lassoIvs = compiledLasso.scanlineIntervalsWindowed(y, xLo, xHi);
    if (lassoIvs.length === 0) return { visLen, hitLen: 0 };
    const hit = intersectTwoIntervalLists(visible, lassoIvs);
    return { visLen, hitLen: intervalsLength(hit) };
  };

  let visibleArea = 0;
  let intersectionArea = 0;

  for (let i = 1; i < ys.length; i += 1) {
    const y0 = ys[i - 1];
    const y1 = ys[i];
    const dy = y1 - y0;
    if (dy <= 0) continue;
    const ym = (y0 + y1) * 0.5;

    const ellipseActiveOnSlab =
      activeEllipse !== null &&
      y1 > activeEllipse.bbox.minY &&
      y0 < activeEllipse.bbox.maxY;

    if (ellipseActiveOnSlab) {
      // 3-point Simpson's rule for accurate quadratic arc integration
      const eps = Math.min(1e-9 * dy, dy * 0.25);
      const sA = evalLine(y0 + eps);
      const sM = evalLine(ym);
      const sB = evalLine(y1 - eps);
      visibleArea += ((sA.visLen + 4 * sM.visLen + sB.visLen) * dy) / 6;
      intersectionArea += ((sA.hitLen + 4 * sM.hitLen + sB.hitLen) * dy) / 6;
    } else {
      const sM = evalLine(ym);
      visibleArea += sM.visLen * dy;
      intersectionArea += sM.hitLen * dy;
    }
  }

  const coverage = visibleArea > 0 ? Math.min(1, intersectionArea / visibleArea) : 0;
  return { intersectionArea, visibleArea, coverage };
}

/**
 * Exact, zoom-invariant intersection test between a Lasso polygon (or precompiled
 * `CompiledLassoRegion`) and the visible (clipped) ink atoms of a `DesignNode`:
 * - `'crossing'` (default): `∃ A_i ∈ InkAtoms(N) : L ∩ A_i ∩ C_1 ... ∩ C_k ≠ ∅`
 * - `'enclosed'`: `visibleArea > 0 && intersectionArea >= visibleArea * (1 - 1e-4)`
 * - `'coverage'`: `visibleArea > 0 && (intersectionArea / visibleArea) >= coverageThreshold`
 */
export function doesLassoIntersectVisibleNode(
  lassoInput: CompiledLassoRegion | readonly Point2D[],
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  clipCache: LassoClipCache,
  options: LassoIntersectOptions = {},
): boolean {
  const fillRule = options.fillRule ?? 'evenodd';
  const mode = options.mode ?? 'crossing';
  const compiledLasso = resolveCompiledLasso(lassoInput, fillRule);
  if (!compiledLasso) return false;

  if (mode === 'enclosed' || mode === 'coverage') {
    if (resolveNodeClipChain(node, nodeById, compiledLasso.bbox, clipCache) === 'OUTSIDE') {
      return false;
    }
    const { visibleArea, intersectionArea } = computeLassoNodeCoverage(
      compiledLasso,
      node,
      nodeById,
      clipCache,
      { fillRule },
    );
    if (!(visibleArea > 0)) return false;
    if (mode === 'enclosed') {
      return intersectionArea >= visibleArea * (1 - 1e-4);
    }
    const threshold = options.coverageThreshold ?? 0.95;
    return intersectionArea / visibleArea >= threshold;
  }

  const clipChain = resolveNodeClipChain(node, nodeById, compiledLasso.bbox, clipCache);
  if (clipChain === 'OUTSIDE') return false;

  const worldMatrix = computeNodeWorldMatrix(node, nodeById);
  if (!invertMatrixConditionAware(worldMatrix)) return false;

  const clipRegions: CompiledRegion[] = clipChain.map((c) => c.region);

  const atoms = compileNodeInkAtoms(node, worldMatrix);
  for (let i = 0; i < atoms.length; i += 1) {
    if (doesLassoIntersectInkAtom(compiledLasso, atoms[i], clipRegions)) {
      return true;
    }
  }
  return false;
}
