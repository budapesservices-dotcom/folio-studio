import type { BBox2D, FillRule, Point2D } from './clipChain';
import type { LassoBuffer } from './lassoBuffer';

export interface Interval1D {
  readonly start: number;
  readonly end: number;
}

const DEFAULT_BUCKET_COUNT = 24;
const BOUNDARY_EPS = 1e-9;

export interface CompiledLassoRegion {
  readonly kind: 'compiled-lasso';
  /** Flat interleaved `[x0, y0, x1, y1, ...]` coordinates (reuses `LassoBuffer.xy` when given). */
  readonly xy: Float64Array;
  readonly count: number;
  readonly fillRule: FillRule;
  readonly bbox: BBox2D;
  readonly bucketCount: number;
  readonly bucketOffsets: Int32Array;
  readonly bucketEdges: Int32Array;
  /** Y-bucket accelerated point-in-lasso test (closed boundary). Ready hook for Anchor Lasso. */
  containsPoint(x: number, y: number): boolean;
  /**
   * Windowed 1D scanline intervals clipped to `[xLo, xHi]` using per-set Left-Edge `baseWinding`:
   * - Edges with `maxX < xLo` accumulate directly into `baseWinding` (never sorted).
   * - Edges with `minX > xHi` are skipped 100%.
   */
  scanlineIntervalsWindowed(y: number, xLo: number, xHi: number): Interval1D[];
  /** Returns vertex array view for event/edge collection. */
  toPoints(): readonly Point2D[];
  /** Number of times lazy self-intersection compilation has run (0 before first call, 1 after). */
  readonly selfIntersectionCompileCount: number;
  /** Lazily computes & caches self-intersection Y coordinates (at most once per gesture). */
  getSelfIntersectionYs(): readonly number[];
  /** Appends Lasso vertex Ys and cached self-intersection Ys within `[yLo, yHi]` into `out`. */
  collectVertexAndSelfEventYs(yLo: number, yHi: number, out: number[]): void;
  /**
   * Intersects segment `a -> b` against Lasso edges in overlapping Y-buckets with X-AABB
   * pruning and zero-alloc `Int32Array` edge stamping. Appends intersection Ys in `[yLo, yHi]`
   * to `out`. If `onHitPoint` is provided and returns `true`, stops immediately and returns `true`.
   */
  collectSegmentIntersectionYs(
    a: Point2D,
    b: Point2D,
    yLo: number,
    yHi: number,
    out: number[],
    onHitPoint?: (pt: Point2D) => boolean,
  ): boolean;
  /**
   * Visits each unique Lasso edge whose AABB overlaps `[qMinX, qMaxX] x [qMinY, qMaxY]`
   * using Y-bucket indexing and zero-alloc `Int32Array` edge stamping. Stops early if
   * `visitor` returns `true`.
   */
  forEachEdgeInBBox(
    qMinX: number,
    qMinY: number,
    qMaxX: number,
    qMaxY: number,
    visitor: (ax: number, ay: number, bx: number, by: number) => boolean | void,
  ): boolean;
}

function isCollinearFlat(xy: Float64Array, count: number): boolean {
  if (count < 3) return true;
  const p0x = xy[0];
  const p0y = xy[1];
  let p1x = p0x;
  let p1y = p0y;
  let baseLen = 0;
  for (let i = 1; i < count; i += 1) {
    const x = xy[i * 2];
    const y = xy[i * 2 + 1];
    const d = Math.hypot(x - p0x, y - p0y);
    if (d > baseLen) {
      baseLen = d;
      p1x = x;
      p1y = y;
    }
  }
  if (baseLen <= 1e-12) return true;
  const dx = p1x - p0x;
  const dy = p1y - p0y;
  const tol = Math.max(1e-12, baseLen * 1e-10);
  for (let i = 1; i < count; i += 1) {
    const x = xy[i * 2];
    const y = xy[i * 2 + 1];
    const dist = Math.abs(dx * (y - p0y) - dy * (x - p0x)) / baseLen;
    if (dist > tol) return false;
  }
  return true;
}

function pointOnSegmentFlat(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  eps: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= eps * eps) {
    return Math.hypot(px - ax, py - ay) <= eps;
  }
  const t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < -eps || t > 1 + eps) return false;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY) <= eps;
}

function isLassoBuffer(input: LassoBuffer | readonly Point2D[]): input is LassoBuffer {
  return !Array.isArray(input) && 'xy' in input && 'count' in input;
}

/**
 * Compiles a Lasso polygon (from a `LassoBuffer` without copying `xy`, or from `Point2D[]`)
 * into a Y-bucket-indexed `CompiledLassoRegion` with O(1) bucket lookup and Left-Edge `baseWinding`.
 */
export function compileLassoRegion(
  pointsOrBuffer: LassoBuffer | readonly Point2D[],
  fillRule: FillRule = 'evenodd',
): CompiledLassoRegion | null {
  let xy: Float64Array;
  let count: number;
  if (isLassoBuffer(pointsOrBuffer)) {
    xy = pointsOrBuffer.xy;
    count = pointsOrBuffer.count;
  } else {
    count = pointsOrBuffer.length;
    xy = new Float64Array(count * 2);
    for (let i = 0; i < count; i += 1) {
      xy[i * 2] = pointsOrBuffer[i].x;
      xy[i * 2 + 1] = pointsOrBuffer[i].y;
    }
  }

  if (isCollinearFlat(xy, count)) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i += 1) {
    const x = xy[i * 2];
    const y = xy[i * 2 + 1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const bbox: BBox2D = { minX, minY, maxX, maxY };
  const spanY = maxY - minY;
  if (!(spanY > 0)) return null;

  // Precompute flat edge tables for all segments (including horizontal for boundary checks)
  const eX0 = new Float64Array(count);
  const eY0 = new Float64Array(count);
  const eX1 = new Float64Array(count);
  const eY1 = new Float64Array(count);
  const eMinX = new Float64Array(count);
  const eMaxX = new Float64Array(count);
  const eMinY = new Float64Array(count);
  const eMaxY = new Float64Array(count);
  const eInvDy = new Float64Array(count);
  const eDir = new Int8Array(count); // +1 upward (y0 < y1), -1 downward (y0 > y1), 0 horizontal

  const bucketCount = DEFAULT_BUCKET_COUNT;
  const invBucketH = bucketCount / spanY;
  const bucketCounts = new Int32Array(bucketCount);

  const clampBucket = (b: number): number => (b < 0 ? 0 : b >= bucketCount ? bucketCount - 1 : b);

  for (let i = 0; i < count; i += 1) {
    const j = (i + 1) % count;
    const x0 = xy[i * 2];
    const y0 = xy[i * 2 + 1];
    const x1 = xy[j * 2];
    const y1 = xy[j * 2 + 1];
    eX0[i] = x0;
    eY0[i] = y0;
    eX1[i] = x1;
    eY1[i] = y1;
    eMinX[i] = x0 < x1 ? x0 : x1;
    eMaxX[i] = x0 > x1 ? x0 : x1;
    const loY = y0 < y1 ? y0 : y1;
    const hiY = y0 > y1 ? y0 : y1;
    eMinY[i] = loY;
    eMaxY[i] = hiY;
    const dy = y1 - y0;
    if (Math.abs(dy) > 1e-14) {
      eInvDy[i] = 1 / dy;
      eDir[i] = dy > 0 ? 1 : -1;
    } else {
      eInvDy[i] = 0;
      eDir[i] = 0;
    }

    const b0 = clampBucket(Math.floor((loY - BOUNDARY_EPS - minY) * invBucketH));
    const b1 = clampBucket(Math.floor((hiY + BOUNDARY_EPS - minY) * invBucketH));
    for (let b = b0; b <= b1; b += 1) {
      bucketCounts[b] += 1;
    }
  }

  const bucketOffsets = new Int32Array(bucketCount + 1);
  for (let b = 0; b < bucketCount; b += 1) {
    bucketOffsets[b + 1] = bucketOffsets[b] + bucketCounts[b];
  }
  const bucketEdges = new Int32Array(bucketOffsets[bucketCount]);
  const writeCursor = new Int32Array(bucketOffsets.subarray(0, bucketCount));

  for (let i = 0; i < count; i += 1) {
    const b0 = clampBucket(Math.floor((eMinY[i] - BOUNDARY_EPS - minY) * invBucketH));
    const b1 = clampBucket(Math.floor((eMaxY[i] + BOUNDARY_EPS - minY) * invBucketH));
    for (let b = b0; b <= b1; b += 1) {
      bucketEdges[writeCursor[b]] = i;
      writeCursor[b] += 1;
    }
  }

  let cachedPoints: Point2D[] | null = null;

  const containsPoint = (px: number, py: number): boolean => {
    if (
      px < minX - BOUNDARY_EPS ||
      px > maxX + BOUNDARY_EPS ||
      py < minY - BOUNDARY_EPS ||
      py > maxY + BOUNDARY_EPS
    ) {
      return false;
    }
    const b = clampBucket(Math.floor((py - minY) * invBucketH));
    const start = bucketOffsets[b];
    const end = bucketOffsets[b + 1];

    let insideEvenOdd = false;
    let winding = 0;

    for (let k = start; k < end; k += 1) {
      const idx = bucketEdges[k];
      const ax = eX0[idx];
      const ay = eY0[idx];
      const bx = eX1[idx];
      const by = eY1[idx];
      if (pointOnSegmentFlat(px, py, ax, ay, bx, by, BOUNDARY_EPS)) {
        return true;
      }
      const dir = eDir[idx];
      if (dir === 0) continue;

      if (fillRule === 'evenodd') {
        if ((ay > py) !== (by > py)) {
          const xInt = ax + (py - ay) * (bx - ax) * eInvDy[idx];
          if (px < xInt) insideEvenOdd = !insideEvenOdd;
        }
      } else {
        if (ay <= py) {
          if (by > py && (bx - ax) * (py - ay) - (px - ax) * (by - ay) > 0) {
            winding += 1;
          }
        } else if (by <= py && (bx - ax) * (py - ay) - (px - ax) * (by - ay) < 0) {
          winding -= 1;
        }
      }
    }

    return fillRule === 'evenodd' ? insideEvenOdd : winding !== 0;
  };

  const scanlineIntervalsWindowed = (y: number, xLo: number, xHi: number): Interval1D[] => {
    if (y <= minY || y >= maxY || xHi <= xLo) return [];
    const b = clampBucket(Math.floor((y - minY) * invBucketH));
    const start = bucketOffsets[b];
    const end = bucketOffsets[b + 1];

    if (fillRule === 'evenodd') {
      let baseParity = 0;
      const xs: number[] = [];
      for (let k = start; k < end; k += 1) {
        const idx = bucketEdges[k];
        if (eDir[idx] === 0) continue;
        const ay = eY0[idx];
        const by = eY1[idx];
        if (!((ay <= y && by > y) || (by <= y && ay > y))) continue;
        // Skip edges strictly right of window
        if (eMinX[idx] > xHi) continue;
        // Accumulate edges strictly left of window directly into baseParity
        if (eMaxX[idx] < xLo) {
          baseParity ^= 1;
          continue;
        }
        const x = eX0[idx] + (y - ay) * (eX1[idx] - eX0[idx]) * eInvDy[idx];
        if (x < xLo) {
          baseParity ^= 1;
        } else if (x <= xHi) {
          xs.push(x);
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
          if (x > openStart) {
            out.push({ start: openStart, end: x });
          }
          parity = 0;
        }
      }
      if (parity === 1 && xHi > openStart) {
        out.push({ start: openStart, end: xHi });
      }
      return out;
    }

    // Nonzero winding rule with per-set Left-Edge baseWinding
    let baseWinding = 0;
    const crossings: Array<{ x: number; dir: number }> = [];
    for (let k = start; k < end; k += 1) {
      const idx = bucketEdges[k];
      const dir = eDir[idx];
      if (dir === 0) continue;
      const ay = eY0[idx];
      const by = eY1[idx];
      if (!((ay <= y && by > y) || (by <= y && ay > y))) continue;
      if (eMinX[idx] > xHi) continue;
      if (eMaxX[idx] < xLo) {
        baseWinding += dir;
        continue;
      }
      const x = eX0[idx] + (y - ay) * (eX1[idx] - eX0[idx]) * eInvDy[idx];
      if (x < xLo) {
        baseWinding += dir;
      } else if (x <= xHi) {
        crossings.push({ x, dir });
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
  };

  // Reusable zero-alloc edge stamp for deduplicating multi-bucket edges across queries
  const edgeStamp = new Int32Array(count);
  let stampCounter = 0;
  const nextStamp = (): number => {
    stampCounter += 1;
    if (stampCounter >= 0x7fffffff) {
      edgeStamp.fill(0);
      stampCounter = 1;
    }
    return stampCounter;
  };

  let cachedSelfYs: number[] | null = null;
  let selfCompileCount = 0;

  const getSelfIntersectionYs = (): readonly number[] => {
    if (cachedSelfYs !== null) return cachedSelfYs;
    selfCompileCount += 1;
    const ys: number[] = [];
    const seenPairs = new Set<number>();

    for (let b = 0; b < bucketCount; b += 1) {
      const start = bucketOffsets[b];
      const end = bucketOffsets[b + 1];
      for (let m = start; m < end; m += 1) {
        const i = bucketEdges[m];
        const ax = eX0[i];
        const ay = eY0[i];
        const bx = eX1[i];
        const by = eY1[i];
        const iMinX = eMinX[i];
        const iMaxX = eMaxX[i];
        const iMinY = eMinY[i];
        const iMaxY = eMaxY[i];
        const rX = bx - ax;
        const rY = by - ay;

        for (let n = m + 1; n < end; n += 1) {
          const j = bucketEdges[n];
          const loIdx = i < j ? i : j;
          const hiIdx = i < j ? j : i;
          // Skip adjacent edges in the closed Lasso loop
          if (hiIdx - loIdx <= 1 || (loIdx === 0 && hiIdx === count - 1)) continue;
          if (iMaxX + BOUNDARY_EPS < eMinX[j] || eMaxX[j] + BOUNDARY_EPS < iMinX) continue;
          if (iMaxY + BOUNDARY_EPS < eMinY[j] || eMaxY[j] + BOUNDARY_EPS < iMinY) continue;
          const pairKey = loIdx * count + hiIdx;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);

          const cx = eX0[j];
          const cy = eY0[j];
          const sX = eX1[j] - cx;
          const sY = eY1[j] - cy;
          const denom = rX * sY - rY * sX;
          if (Math.abs(denom) <= 1e-14) continue;
          const qpx = cx - ax;
          const qpy = cy - ay;
          const t = (qpx * sY - qpy * sX) / denom;
          const u = (qpx * rY - qpy * rX) / denom;
          if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
            const ct = t < 0 ? 0 : t > 1 ? 1 : t;
            ys.push(ay + ct * rY);
          }
        }
      }
    }

    cachedSelfYs = ys;
    return cachedSelfYs;
  };

  const collectVertexAndSelfEventYs = (yLo: number, yHi: number, out: number[]): void => {
    for (let i = 0; i < count; i += 1) {
      const y = xy[i * 2 + 1];
      if (y >= yLo && y <= yHi) out.push(y);
    }
    const selfYs = getSelfIntersectionYs();
    for (let i = 0; i < selfYs.length; i += 1) {
      const y = selfYs[i];
      if (y >= yLo && y <= yHi) out.push(y);
    }
  };

  const collectSegmentIntersectionYs = (
    a: Point2D,
    b: Point2D,
    yLo: number,
    yHi: number,
    out: number[],
    onHitPoint?: (pt: Point2D) => boolean,
  ): boolean => {
    const sMinX = a.x < b.x ? a.x : b.x;
    const sMaxX = a.x > b.x ? a.x : b.x;
    const sMinY = a.y < b.y ? a.y : b.y;
    const sMaxY = a.y > b.y ? a.y : b.y;
    if (
      sMaxX + BOUNDARY_EPS < minX ||
      sMinX - BOUNDARY_EPS > maxX ||
      sMaxY + BOUNDARY_EPS < minY ||
      sMinY - BOUNDARY_EPS > maxY
    ) {
      return false;
    }
    if (sMaxY + BOUNDARY_EPS < yLo || sMinY - BOUNDARY_EPS > yHi) return false;

    const qMinY = sMinY > yLo ? sMinY : yLo;
    const qMaxY = sMaxY < yHi ? sMaxY : yHi;
    const b0 = clampBucket(Math.floor((qMinY - BOUNDARY_EPS - minY) * invBucketH));
    const b1 = clampBucket(Math.floor((qMaxY + BOUNDARY_EPS - minY) * invBucketH));
    const stamp = nextStamp();
    const rX = b.x - a.x;
    const rY = b.y - a.y;

    for (let bk = b0; bk <= b1; bk += 1) {
      const start = bucketOffsets[bk];
      const end = bucketOffsets[bk + 1];
      for (let k = start; k < end; k += 1) {
        const idx = bucketEdges[k];
        if (edgeStamp[idx] === stamp) continue;
        edgeStamp[idx] = stamp;
        if (sMaxX + BOUNDARY_EPS < eMinX[idx] || eMaxX[idx] + BOUNDARY_EPS < sMinX) continue;
        if (sMaxY + BOUNDARY_EPS < eMinY[idx] || eMaxY[idx] + BOUNDARY_EPS < sMinY) continue;

        const cx = eX0[idx];
        const cy = eY0[idx];
        const dX = eX1[idx] - cx;
        const dY = eY1[idx] - cy;
        const denom = rX * dY - rY * dX;
        if (Math.abs(denom) <= 1e-14) continue;
        const qpx = cx - a.x;
        const qpy = cy - a.y;
        const t = (qpx * dY - qpy * dX) / denom;
        const u = (qpx * rY - qpy * rX) / denom;
        if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
          const ct = t < 0 ? 0 : t > 1 ? 1 : t;
          const hx = a.x + ct * rX;
          const hy = a.y + ct * rY;
          if (onHitPoint && onHitPoint({ x: hx, y: hy })) {
            return true;
          }
          if (hy >= yLo && hy <= yHi) {
            out.push(hy);
          }
        }
      }
    }
    return false;
  };

  const forEachEdgeInBBox = (
    qMinX: number,
    qMinY: number,
    qMaxX: number,
    qMaxY: number,
    visitor: (ax: number, ay: number, bx: number, by: number) => boolean | void,
  ): boolean => {
    if (
      qMaxX + BOUNDARY_EPS < minX ||
      qMinX - BOUNDARY_EPS > maxX ||
      qMaxY + BOUNDARY_EPS < minY ||
      qMinY - BOUNDARY_EPS > maxY
    ) {
      return false;
    }
    const b0 = clampBucket(Math.floor((qMinY - BOUNDARY_EPS - minY) * invBucketH));
    const b1 = clampBucket(Math.floor((qMaxY + BOUNDARY_EPS - minY) * invBucketH));
    const stamp = nextStamp();
    for (let bk = b0; bk <= b1; bk += 1) {
      const start = bucketOffsets[bk];
      const end = bucketOffsets[bk + 1];
      for (let k = start; k < end; k += 1) {
        const idx = bucketEdges[k];
        if (edgeStamp[idx] === stamp) continue;
        edgeStamp[idx] = stamp;
        if (qMaxX + BOUNDARY_EPS < eMinX[idx] || eMaxX[idx] + BOUNDARY_EPS < qMinX) continue;
        if (qMaxY + BOUNDARY_EPS < eMinY[idx] || eMaxY[idx] + BOUNDARY_EPS < qMinY) continue;
        if (visitor(eX0[idx], eY0[idx], eX1[idx], eY1[idx]) === true) {
          return true;
        }
      }
    }
    return false;
  };

  return {
    kind: 'compiled-lasso',
    xy,
    count,
    fillRule,
    bbox,
    bucketCount,
    bucketOffsets,
    bucketEdges,
    containsPoint,
    scanlineIntervalsWindowed,
    get selfIntersectionCompileCount() {
      return selfCompileCount;
    },
    getSelfIntersectionYs,
    collectVertexAndSelfEventYs,
    collectSegmentIntersectionYs,
    forEachEdgeInBBox,
    toPoints(): readonly Point2D[] {
      if (!cachedPoints) {
        cachedPoints = new Array<Point2D>(count);
        for (let i = 0; i < count; i += 1) {
          cachedPoints[i] = { x: xy[i * 2], y: xy[i * 2 + 1] };
        }
      }
      return cachedPoints;
    },
  };
}
