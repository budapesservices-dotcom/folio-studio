import {
  FLAG_CR,
  FLAG_HI,
  FLAG_HO,
  MAX_MORPH_POINTS,
  STRIDE,
  round2,
  type PathMorphPoint,
} from './types';

/**
 * Computes signed area of a closed contour by sampling its cubic Bezier curves
 * (6 samples per segment). In screen coordinates (Y down):
 *   > 0 => clockwise (CW)
 *   < 0 => counter-clockwise (CCW)
 */
export function computeContourSignedArea(points: readonly PathMorphPoint[]): number {
  const n = points.length;
  if (n < 3) return 0;
  const samplesPerSeg = 6;
  const polyX: number[] = [];
  const polyY: number[] = [];

  for (let i = 0; i < n; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % n];
    const hasCurve = Boolean(a.ho || b.hi);
    if (!hasCurve) {
      polyX.push(a.x);
      polyY.push(a.y);
      continue;
    }
    const p1x = a.ho ? a.ho[0] : a.x + (b.x - a.x) / 3;
    const p1y = a.ho ? a.ho[1] : a.y + (b.y - a.y) / 3;
    const p2x = b.hi ? b.hi[0] : a.x + ((b.x - a.x) * 2) / 3;
    const p2y = b.hi ? b.hi[1] : a.y + ((b.y - a.y) * 2) / 3;
    for (let s = 0; s < samplesPerSeg; s += 1) {
      const t = s / samplesPerSeg;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const t2 = t * t;
      const x = mt2 * mt * a.x + 3 * mt2 * t * p1x + 3 * mt * t2 * p2x + t2 * t * b.x;
      const y = mt2 * mt * a.y + 3 * mt2 * t * p1y + 3 * mt * t2 * p2y + t2 * t * b.y;
      polyX.push(x);
      polyY.push(y);
    }
  }

  let area2 = 0;
  const total = polyX.length;
  for (let i = 0; i < total; i += 1) {
    const j = (i + 1) % total;
    area2 += polyX[i] * polyY[j] - polyX[j] * polyY[i];
  }
  return area2 * 0.5;
}

/**
 * Approximates cubic Bezier segment arc length via 8-step polyline quadrature.
 */
export function cubicSegmentArcLength(a: PathMorphPoint, b: PathMorphPoint): number {
  const hasCurve = Boolean(a.ho || b.hi);
  if (!hasCurve) {
    return Math.hypot(b.x - a.x, b.y - a.y);
  }
  const p1x = a.ho ? a.ho[0] : a.x + (b.x - a.x) / 3;
  const p1y = a.ho ? a.ho[1] : a.y + (b.y - a.y) / 3;
  const p2x = b.hi ? b.hi[0] : a.x + ((b.x - a.x) * 2) / 3;
  const p2y = b.hi ? b.hi[1] : a.y + ((b.y - a.y) * 2) / 3;

  let len = 0;
  let prevX = a.x;
  let prevY = a.y;
  const steps = 8;
  for (let s = 1; s <= steps; s += 1) {
    const t = s / steps;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    const x = mt2 * mt * a.x + 3 * mt2 * t * p1x + 3 * mt * t2 * p2x + t2 * t * b.x;
    const y = mt2 * mt * a.y + 3 * mt2 * t * p1y + 3 * mt * t2 * p2y + t2 * t * b.y;
    len += Math.hypot(x - prevX, y - prevY);
    prevX = x;
    prevY = y;
  }
  return len;
}

export function computeContourPerimeter(points: readonly PathMorphPoint[], closed: boolean): number {
  const n = points.length;
  if (n < 2) return 0;
  const segs = closed ? n : n - 1;
  let total = 0;
  for (let i = 0; i < segs; i += 1) {
    total += cubicSegmentArcLength(points[i], points[(i + 1) % n]);
  }
  return total;
}

/**
 * Reverses a closed contour while swapping `handleIn` and `handleOut` on every anchor
 * so the geometric curve remains identical with opposite traversal direction.
 */
export function reverseMorphContour(points: readonly PathMorphPoint[]): PathMorphPoint[] {
  const n = points.length;
  const out: PathMorphPoint[] = new Array(n);
  for (let i = 0; i < n; i += 1) {
    const src = points[n - 1 - i];
    const next: PathMorphPoint = {
      x: src.x,
      y: src.y,
      pt: src.pt,
    };
    if (src.ho) next.hi = [src.ho[0], src.ho[1]];
    if (src.hi) next.ho = [src.hi[0], src.hi[1]];
    if (src.cr !== undefined) next.cr = src.cr;
    out[i] = next;
  }
  return out;
}

/**
 * Cyclically rotates a contour array by `shift` indices (positive shifts index `shift` to index `0`).
 */
export function rotateMorphContour(points: readonly PathMorphPoint[], shift: number): PathMorphPoint[] {
  const n = points.length;
  if (n === 0) return [];
  const k = ((shift % n) + n) % n;
  if (k === 0) return points.slice();
  return [...points.slice(k), ...points.slice(0, k)];
}

/**
 * Splits a cubic Bezier segment `(p0, c1, c2, p3)` at arbitrary parameter `t in (0, 1)`
 * using exact de Casteljau subdivision so resampling preserves curve geometry faithfully.
 */
function splitCubicAtT(
  p0x: number,
  p0y: number,
  p1x: number,
  p1y: number,
  p2x: number,
  p2y: number,
  p3x: number,
  p3y: number,
  t: number,
): {
  leftC1: [number, number];
  leftC2: [number, number];
  splitX: number;
  splitY: number;
  rightC1: [number, number];
  rightC2: [number, number];
} {
  const mt = 1 - t;
  const q0x = mt * p0x + t * p1x;
  const q0y = mt * p0y + t * p1y;
  const q1x = mt * p1x + t * p2x;
  const q1y = mt * p1y + t * p2y;
  const q2x = mt * p2x + t * p3x;
  const q2y = mt * p2y + t * p3y;

  const r0x = mt * q0x + t * q1x;
  const r0y = mt * q0y + t * q1y;
  const r1x = mt * q1x + t * q2x;
  const r1y = mt * q1y + t * q2y;

  const sx = mt * r0x + t * r1x;
  const sy = mt * r0y + t * r1y;

  return {
    leftC1: [q0x, q0y],
    leftC2: [r0x, r0y],
    splitX: sx,
    splitY: sy,
    rightC1: [r1x, r1y],
    rightC2: [q2x, q2y],
  };
}

/**
 * Splits a segment `a -> b` into `parts` equal-parameter sub-segments (inserting `parts - 1`
 * interior anchors) via exact recursive de Casteljau subdivision.
 */
function subdivideMorphSegmentEvenly(
  a: PathMorphPoint,
  b: PathMorphPoint,
  parts: number,
): {
  aOut: [number, number] | undefined;
  mids: PathMorphPoint[];
  bIn: [number, number] | undefined;
} {
  if (parts <= 1) {
    return { aOut: a.ho, mids: [], bIn: b.hi };
  }
  const hasCurve = Boolean(a.ho || b.hi);
  if (!hasCurve) {
    const mids: PathMorphPoint[] = [];
    for (let i = 1; i < parts; i += 1) {
      const t = i / parts;
      mids.push({
        x: round2(a.x + (b.x - a.x) * t),
        y: round2(a.y + (b.y - a.y) * t),
        pt: 'c',
      });
    }
    return { aOut: undefined, mids, bIn: undefined };
  }

  let cur0x = a.x;
  let cur0y = a.y;
  let cur1x = a.ho ? a.ho[0] : a.x + (b.x - a.x) / 3;
  let cur1y = a.ho ? a.ho[1] : a.y + (b.y - a.y) / 3;
  let cur2x = b.hi ? b.hi[0] : a.x + ((b.x - a.x) * 2) / 3;
  let cur2y = b.hi ? b.hi[1] : a.y + ((b.y - a.y) * 2) / 3;
  const endX = b.x;
  const endY = b.y;

  let firstOut: [number, number] | undefined;
  const mids: PathMorphPoint[] = [];

  for (let remaining = parts; remaining > 1; remaining -= 1) {
    const t = 1 / remaining;
    const split = splitCubicAtT(cur0x, cur0y, cur1x, cur1y, cur2x, cur2y, endX, endY, t);
    if (!firstOut) {
      firstOut = [round2(split.leftC1[0]), round2(split.leftC1[1])];
    } else if (mids.length > 0) {
      mids[mids.length - 1].ho = [round2(split.leftC1[0]), round2(split.leftC1[1])];
    }
    mids.push({
      x: round2(split.splitX),
      y: round2(split.splitY),
      hi: [round2(split.leftC2[0]), round2(split.leftC2[1])],
      pt: 's',
    });
    cur0x = split.splitX;
    cur0y = split.splitY;
    cur1x = split.rightC1[0];
    cur1y = split.rightC1[1];
    cur2x = split.rightC2[0];
    cur2y = split.rightC2[1];
  }

  if (mids.length > 0) {
    mids[mids.length - 1].ho = [round2(cur1x), round2(cur1y)];
  }
  const lastIn: [number, number] = [round2(cur2x), round2(cur2y)];
  return { aOut: firstOut, mids, bIn: lastIn };
}

/**
 * Proportional arc-length-aware cubic Bezier subdivision up to `targetCount`
 * (capped at `MAX_MORPH_POINTS`). Allocates extra anchors proportionally across
 * segments by `arcLength / parts` and splits each segment into equal-parameter
 * cubic sub-curves via exact de Casteljau subdivision (preserving exact symmetry,
 * e.g. 4-point Circle -> 12-point contour with exact 30-degree arc spacing).
 */
export function resampleMorphPoints(
  points: readonly PathMorphPoint[],
  closed: boolean,
  targetCount: number,
): PathMorphPoint[] {
  const cappedTarget = Math.min(MAX_MORPH_POINTS, Math.max(points.length, targetCount));
  const base = points.map((p) => ({
    ...p,
    ...(p.hi ? { hi: [p.hi[0], p.hi[1]] as [number, number] } : {}),
    ...(p.ho ? { ho: [p.ho[0], p.ho[1]] as [number, number] } : {}),
  }));
  if (base.length === 0 || base.length >= cappedTarget) return base;
  if (base.length === 1) {
    while (base.length < cappedTarget) base.push({ ...base[0] });
    return base;
  }

  const segCount = closed ? base.length : base.length - 1;
  const lengths = new Float64Array(segCount);
  const parts = new Uint16Array(segCount);
  for (let i = 0; i < segCount; i += 1) {
    lengths[i] = cubicSegmentArcLength(base[i], base[(i + 1) % base.length]);
    parts[i] = 1;
  }

  let needed = cappedTarget - base.length;
  while (needed > 0) {
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < segCount; i += 1) {
      const score = lengths[i] / parts[i];
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    parts[bestIdx] += 1;
    needed -= 1;
  }

  // Clone anchors so handle updates never alias
  const anchors = base.map((p) => ({
    ...p,
    ...(p.hi ? { hi: [p.hi[0], p.hi[1]] as [number, number] } : {}),
    ...(p.ho ? { ho: [p.ho[0], p.ho[1]] as [number, number] } : {}),
  }));
  const segmentMids: PathMorphPoint[][] = new Array(segCount);

  for (let i = 0; i < segCount; i += 1) {
    if (parts[i] <= 1) {
      segmentMids[i] = [];
      continue;
    }
    const nextIdx = (i + 1) % anchors.length;
    const sub = subdivideMorphSegmentEvenly(anchors[i], anchors[nextIdx], parts[i]);
    if (sub.aOut) anchors[i].ho = sub.aOut;
    if (sub.bIn) anchors[nextIdx].hi = sub.bIn;
    segmentMids[i] = sub.mids;
  }

  const out: PathMorphPoint[] = [];
  for (let i = 0; i < anchors.length; i += 1) {
    out.push(anchors[i]);
    if (i < segCount && segmentMids[i].length > 0) {
      for (const m of segmentMids[i]) out.push(m);
    }
  }
  return out;
}

/**
 * Normalizes a contour to unit scale around its centroid for scale-invariant
 * cyclic correspondence cost evaluation.
 */
function computeNormalizedCoords(points: readonly PathMorphPoint[]): Float64Array {
  const n = points.length;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i += 1) {
    cx += points[i].x;
    cy += points[i].y;
  }
  cx /= n;
  cy /= n;

  let rms = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = points[i].x - cx;
    const dy = points[i].y - cy;
    rms += dx * dx + dy * dy;
  }
  const scale = Math.sqrt(rms / n) || 1;
  const out = new Float64Array(n * 2);
  for (let i = 0; i < n; i += 1) {
    out[i * 2] = (points[i].x - cx) / scale;
    out[i * 2 + 1] = (points[i].y - cy) / scale;
  }
  return out;
}

/**
 * Finds the cyclic shift `k` of `toPts` that minimizes mean squared normalized
 * vertex distance against `fromPts` (eliminates unintended rotational twist).
 */
export function findBestCyclicShift(
  fromPts: readonly PathMorphPoint[],
  toPts: readonly PathMorphPoint[],
): { shift: number; meanSqError: number } {
  const n = fromPts.length;
  if (n === 0 || toPts.length !== n) {
    return { shift: 0, meanSqError: 0 };
  }
  const normA = computeNormalizedCoords(fromPts);
  const normB = computeNormalizedCoords(toPts);

  let bestShift = 0;
  let bestCost = Number.POSITIVE_INFINITY;

  for (let k = 0; k < n; k += 1) {
    let cost = 0;
    for (let i = 0; i < n; i += 1) {
      const j = (i + k) % n;
      const dx = normA[i * 2] - normB[j * 2];
      const dy = normA[i * 2 + 1] - normB[j * 2 + 1];
      cost += dx * dx + dy * dy;
    }
    // Slight deterministic tie-breaker favoring shift 0 when geometrically symmetric
    const tieBias = k === 0 ? -1e-6 : 0;
    if (cost + tieBias < bestCost) {
      bestCost = cost;
      bestShift = k;
    }
  }
  return { shift: bestShift, meanSqError: bestCost / n };
}

/**
 * Packs a matched contour into a flat `Float64Array` (7 doubles per anchor)
 * with explicit straight-to-curve third-point handle synthesis whenever the partner
 * contour has a Bezier handle on that slot.
 */
export function packMatchedContours(
  fromPts: readonly PathMorphPoint[],
  toPts: readonly PathMorphPoint[],
  closed = true,
): {
  fromBuf: Float64Array;
  toBuf: Float64Array;
  flags: Uint8Array;
  fromTypes: Array<'c' | 's' | 'y'>;
  toTypes: Array<'c' | 's' | 'y'>;
} {
  const n = Math.min(fromPts.length, toPts.length);
  const fromBuf = new Float64Array(n * STRIDE);
  const toBuf = new Float64Array(n * STRIDE);
  const flags = new Uint8Array(n);
  const fromTypes: Array<'c' | 's' | 'y'> = new Array(n);
  const toTypes: Array<'c' | 's' | 'y'> = new Array(n);

  for (let i = 0; i < n; i += 1) {
    const a = fromPts[i];
    const b = toPts[i];
    const hasPrev = closed || i > 0;
    const hasNext = closed || i < n - 1;
    const prevA = hasPrev ? fromPts[(i - 1 + n) % n] : a;
    const nextA = hasNext ? fromPts[(i + 1) % n] : a;
    const prevB = hasPrev ? toPts[(i - 1 + n) % n] : b;
    const nextB = hasNext ? toPts[(i + 1) % n] : b;

    const base = i * STRIDE;
    fromBuf[base] = a.x;
    fromBuf[base + 1] = a.y;
    toBuf[base] = b.x;
    toBuf[base + 1] = b.y;

    fromTypes[i] = a.pt;
    toTypes[i] = b.pt;

    let f = 0;
    if (hasPrev && (a.hi || b.hi)) {
      f |= FLAG_HI;
      fromBuf[base + 2] = a.hi ? a.hi[0] : a.x + (prevA.x - a.x) / 3;
      fromBuf[base + 3] = a.hi ? a.hi[1] : a.y + (prevA.y - a.y) / 3;
      toBuf[base + 2] = b.hi ? b.hi[0] : b.x + (prevB.x - b.x) / 3;
      toBuf[base + 3] = b.hi ? b.hi[1] : b.y + (prevB.y - b.y) / 3;
    }
    if (hasNext && (a.ho || b.ho)) {
      f |= FLAG_HO;
      fromBuf[base + 4] = a.ho ? a.ho[0] : a.x + (nextA.x - a.x) / 3;
      fromBuf[base + 5] = a.ho ? a.ho[1] : a.y + (nextA.y - a.y) / 3;
      toBuf[base + 4] = b.ho ? b.ho[0] : b.x + (nextB.x - b.x) / 3;
      toBuf[base + 5] = b.ho ? b.ho[1] : b.y + (nextB.y - b.y) / 3;
    }
    const acr = a.cr ?? 0;
    const bcr = b.cr ?? 0;
    if (acr > 0 || bcr > 0) {
      f |= FLAG_CR;
      fromBuf[base + 6] = acr;
      toBuf[base + 6] = bcr;
    }
    flags[i] = f;
  }

  return { fromBuf, toBuf, flags, fromTypes, toTypes };
}

export function computeContourCentroid(points: readonly PathMorphPoint[]): { x: number; y: number } {
  if (points.length === 0) return { x: 0, y: 0 };
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < points.length; i += 1) {
    sx += points[i].x;
    sy += points[i].y;
  }
  return { x: sx / points.length, y: sy / points.length };
}

/**
 * Synthesizes a zero-radius collapsed closed partner contour centered at the
 * partner's centroid so extra contours/holes open out of or shrink into their
 * center cleanly when morphing between shapes with different contour counts.
 */
export function buildCollapsedPartnerContour(contour: readonly PathMorphPoint[]): PathMorphPoint[] {
  const { x, y } = computeContourCentroid(contour);
  const cx = round2(x);
  const cy = round2(y);
  return contour.map((pt) => {
    const out: PathMorphPoint = { x: cx, y: cy, pt: pt.pt };
    if (pt.hi) out.hi = [cx, cy];
    if (pt.ho) out.ho = [cx, cy];
    return out;
  });
}

export function computeOpenPathDirectionCost(
  fromPts: readonly PathMorphPoint[],
  toPts: readonly PathMorphPoint[],
): number {
  const n = Math.min(fromPts.length, toPts.length);
  let cost = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = fromPts[i].x - toPts[i].x;
    const dy = fromPts[i].y - toPts[i].y;
    cost += dx * dx + dy * dy;
  }
  return cost;
}
