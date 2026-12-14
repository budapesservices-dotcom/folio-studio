import {
  buildCollapsedPartnerContour,
  computeContourCentroid,
  computeContourSignedArea,
  computeOpenPathDirectionCost,
  findBestCyclicShift,
  packMatchedContours,
  resampleMorphPoints,
  reverseMorphContour,
  rotateMorphContour,
} from './contourMath';
import {
  MAX_MORPH_POINTS,
  MAX_PREPARED_MORPH_CACHE,
  type MorphCacheStats,
  type MorphMatchMode,
  type MorphTopologyTransition,
  type PathMorphPoint,
  type PathMorphSubpath,
  type PreparedMorphContourPair,
  type PreparedMorphPair,
} from './types';
import { checkMorphPairCompatibility, parsePathMorphSnapshot } from './validation';

// ---------------------------------------------------------------------------
// Bounded LRU Cache for PreparedMorphPair (avoids per-frame JSON/subdivision)
// ---------------------------------------------------------------------------

const preparedPairCache = new Map<string, PreparedMorphPair>();
let cacheHits = 0;
let cacheMisses = 0;
let morphCacheEpoch = 0;

export function getMorphCacheStats(): MorphCacheStats {
  return {
    size: preparedPairCache.size,
    maxSize: MAX_PREPARED_MORPH_CACHE,
    hits: cacheHits,
    misses: cacheMisses,
  };
}

export function getMorphCacheEpoch(): number {
  return morphCacheEpoch;
}

export function recordMorphPreparedHit(): void {
  cacheHits += 1;
}

export function clearMorphPairCache(): void {
  preparedPairCache.clear();
  cacheHits = 0;
  cacheMisses = 0;
  morphCacheEpoch += 1;
}

function storePreparedPair(key: string, value: PreparedMorphPair): void {
  if (preparedPairCache.size >= MAX_PREPARED_MORPH_CACHE) {
    const oldestKey = preparedPairCache.keys().next().value;
    if (oldestKey !== undefined) {
      preparedPairCache.delete(oldestKey);
    }
  }
  preparedPairCache.set(key, value);
}

function prepareSingleContourPair(
  rawFromPts: readonly PathMorphPoint[],
  rawToPts: readonly PathMorphPoint[],
  matchMode: MorphMatchMode,
  manualReverse: boolean,
  manualOffset: number,
  skipWindingAlign = false,
  fromClosed = true,
  toClosed = true,
): PreparedMorphContourPair {
  const effectiveClosed = fromClosed || toClosed;
  let fromPts = rawFromPts.slice();
  let toPts = rawToPts.slice();
  let reversed = false;

  if (!effectiveClosed) {
    // Open <-> Open morphing:
    // Resample open curves across (n - 1) segments and pick forward vs reversed
    // endpoint alignment without cyclic wrapping across the open gap.
    const nA = fromPts.length;
    const nB = toPts.length;
    let targetCount = Math.max(nA, nB);
    if (matchMode === 'auto' && nA !== nB) {
      targetCount = Math.min(MAX_MORPH_POINTS, Math.max(targetCount, 8));
    }
    if (fromPts.length < targetCount) {
      fromPts = resampleMorphPoints(fromPts, false, targetCount);
    }
    if (toPts.length < targetCount) {
      toPts = resampleMorphPoints(toPts, false, targetCount);
    }
    if (matchMode === 'auto' && !skipWindingAlign) {
      const forwardCost = computeOpenPathDirectionCost(fromPts, toPts);
      const revCandidate = reverseMorphContour(toPts);
      const reverseCost = computeOpenPathDirectionCost(fromPts, revCandidate);
      if (reverseCost + 1e-3 < forwardCost) {
        toPts = revCandidate;
        reversed = !reversed;
      }
    }
    if (manualReverse) {
      toPts = reverseMorphContour(toPts);
      reversed = !reversed;
    }
    const packed = packMatchedContours(fromPts, toPts, false);
    return {
      pointCount: packed.flags.length,
      closed: false,
      cyclicShift: 0,
      reversed,
      flags: packed.flags,
      fromTypes: packed.fromTypes,
      toTypes: packed.toTypes,
      fromBuf: packed.fromBuf,
      toBuf: packed.toBuf,
      fromPoints: rawFromPts,
      toPoints: rawToPts,
    };
  }

  // Closed <-> Closed OR Open <-> Closed (open contour promoted via deterministic closing bridge)
  // Step 1: Winding normalization (ensure both contours traverse in the same direction)
  if (matchMode === 'auto' && !skipWindingAlign) {
    const areaA = computeContourSignedArea(fromPts);
    const areaB = computeContourSignedArea(toPts);
    if ((areaA > 1e-4 && areaB < -1e-4) || (areaA < -1e-4 && areaB > 1e-4)) {
      toPts = reverseMorphContour(toPts);
      reversed = !reversed;
    }
  }
  if (manualReverse) {
    toPts = reverseMorphContour(toPts);
    reversed = !reversed;
  }

  // Step 2: Determine target point count with symmetry-preserving subdivision
  const nA = fromPts.length;
  const nB = toPts.length;
  const hasCornerRadiusEdit =
    nA === nB &&
    (fromPts.some((p) => (p.cr ?? 0) > 0) || toPts.some((p) => (p.cr ?? 0) > 0));

  let targetCount = Math.max(nA, nB);
  if (matchMode === 'auto' && !hasCornerRadiusEdit && !skipWindingAlign) {
    if (nA === nB && nA <= 6 && nA >= 3) {
      const rawAlign = findBestCyclicShift(fromPts, toPts);
      if (rawAlign.meanSqError > 0.16) {
        const doubledA = resampleMorphPoints(fromPts, true, nA * 2);
        const doubledB = resampleMorphPoints(toPts, true, nB * 2);
        const doubledAlign = findBestCyclicShift(doubledA, doubledB);
        if (doubledAlign.meanSqError < rawAlign.meanSqError * 0.72) {
          targetCount = nA * 2;
        }
      }
    } else if (nA !== nB || nA < 3 || nB < 3) {
      const minSmooth = Math.max(nA, nB) < 8 ? 12 : Math.max(nA, nB);
      targetCount = Math.min(MAX_MORPH_POINTS, minSmooth);
    }
  }

  if (fromPts.length < targetCount) {
    fromPts = resampleMorphPoints(fromPts, true, targetCount);
  }
  if (toPts.length < targetCount) {
    toPts = resampleMorphPoints(toPts, true, targetCount);
  }

  // Step 3: Optimal cyclic start-anchor alignment (or manual offset / index mode)
  let cyclicShift = 0;
  if (matchMode === 'auto' && !skipWindingAlign) {
    const autoAlign = findBestCyclicShift(fromPts, toPts);
    cyclicShift = autoAlign.shift;
  }
  if (manualOffset !== 0) {
    cyclicShift = ((cyclicShift + manualOffset) % toPts.length + toPts.length) % toPts.length;
  }
  if (cyclicShift !== 0) {
    toPts = rotateMorphContour(toPts, cyclicShift);
  }

  const packed = packMatchedContours(fromPts, toPts, true);
  return {
    pointCount: packed.flags.length,
    closed: true,
    cyclicShift,
    reversed,
    flags: packed.flags,
    fromTypes: packed.fromTypes,
    toTypes: packed.toTypes,
    fromBuf: packed.fromBuf,
    toBuf: packed.toBuf,
    fromPoints: rawFromPts,
    toPoints: rawToPts,
  };
}

/**
 * Matches subpath/hole contours across two snapshots by spatial proximity
 * (centroid distance + area similarity). Any unmatched extra contour on either
 * side is paired with a collapsed zero-radius contour at its centroid so holes
 * emerge or vanish smoothly without popping.
 */
function prepareSubpathPairs(
  fromSubpaths: readonly PathMorphSubpath[],
  toSubpaths: readonly PathMorphSubpath[],
  matchMode: MorphMatchMode,
): PreparedMorphContourPair[] {
  if (fromSubpaths.length === 0 && toSubpaths.length === 0) return [];

  const fromMeta = fromSubpaths.map((sp, idx) => ({
    idx,
    points: sp.points,
    closed: sp.closed,
    centroid: computeContourCentroid(sp.points),
    area: Math.abs(computeContourSignedArea(sp.points)),
  }));
  const toMeta = toSubpaths.map((sp, idx) => ({
    idx,
    points: sp.points,
    closed: sp.closed,
    centroid: computeContourCentroid(sp.points),
    area: Math.abs(computeContourSignedArea(sp.points)),
  }));

  const usedFrom = new Set<number>();
  const usedTo = new Set<number>();
  const matchedPairs: Array<{
    fromPts: readonly PathMorphPoint[];
    toPts: readonly PathMorphPoint[];
    fromClosed: boolean;
    toClosed: boolean;
    collapsed: boolean;
    sourceSubpathIndex: number | null;
    targetSubpathIndex: number | null;
  }> = [];

  // Greedy nearest-centroid assignment for shared contour count
  const pairCount = Math.min(fromMeta.length, toMeta.length);
  for (let p = 0; p < pairCount; p += 1) {
    let bestFrom = -1;
    let bestTo = -1;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const fm of fromMeta) {
      if (usedFrom.has(fm.idx)) continue;
      for (const tm of toMeta) {
        if (usedTo.has(tm.idx)) continue;
        const dx = fm.centroid.x - tm.centroid.x;
        const dy = fm.centroid.y - tm.centroid.y;
        const dist = dx * dx + dy * dy;
        if (dist < bestDist) {
          bestDist = dist;
          bestFrom = fm.idx;
          bestTo = tm.idx;
        }
      }
    }
    if (bestFrom >= 0 && bestTo >= 0) {
      usedFrom.add(bestFrom);
      usedTo.add(bestTo);
      matchedPairs.push({
        fromPts: fromMeta[bestFrom].points,
        toPts: toMeta[bestTo].points,
        fromClosed: fromMeta[bestFrom].closed,
        toClosed: toMeta[bestTo].closed,
        collapsed: false,
        sourceSubpathIndex: bestFrom,
        targetSubpathIndex: bestTo,
      });
    }
  }

  for (const fm of fromMeta) {
    if (!usedFrom.has(fm.idx)) {
      matchedPairs.push({
        fromPts: fm.points,
        toPts: buildCollapsedPartnerContour(fm.points),
        fromClosed: fm.closed,
        toClosed: fm.closed,
        collapsed: true,
        sourceSubpathIndex: fm.idx,
        targetSubpathIndex: null,
      });
    }
  }
  for (const tm of toMeta) {
    if (!usedTo.has(tm.idx)) {
      matchedPairs.push({
        fromPts: buildCollapsedPartnerContour(tm.points),
        toPts: tm.points,
        fromClosed: tm.closed,
        toClosed: tm.closed,
        collapsed: true,
        sourceSubpathIndex: null,
        targetSubpathIndex: tm.idx,
      });
    }
  }

  return matchedPairs.map((item) => ({
    ...prepareSingleContourPair(
      item.fromPts,
      item.toPts,
      item.collapsed ? 'index' : matchMode,
      false,
      0,
      item.collapsed,
      item.fromClosed,
      item.toClosed,
    ),
    sourceSubpathIndex: item.sourceSubpathIndex,
    targetSubpathIndex: item.targetSubpathIndex,
  }));
}

/**
 * Prepares and caches a normalized, winding-aligned, start-anchor-matched contour
 * pair between two serialized `PathMorphSnapshot` keyframes (single or multi-contour).
 */
export function prepareMorphPair(fromStr: string, toStr: string): PreparedMorphPair | null {
  const cacheKey = `${fromStr}\u0000${toStr}`;
  const cached = preparedPairCache.get(cacheKey);
  if (cached) {
    cacheHits += 1;
    // Refresh LRU order
    preparedPairCache.delete(cacheKey);
    preparedPairCache.set(cacheKey, cached);
    return cached;
  }
  cacheMisses += 1;

  const from = parsePathMorphSnapshot(fromStr);
  const to = parsePathMorphSnapshot(toStr);
  if (!from || !to) return null;

  const compat = checkMorphPairCompatibility(from, to);
  if (!compat.supported) {
    const failed: PreparedMorphPair = {
      compatible: false,
      reason: compat.reason,
      message: compat.message,
      pointCount: 0,
      closed: from.closed,
      cyclicShift: 0,
      reversed: false,
      flags: new Uint8Array(0),
      fromTypes: [],
      toTypes: [],
      fromBuf: new Float64Array(0),
      toBuf: new Float64Array(0),
      fromSnapshot: from,
      toSnapshot: to,
    };
    storePreparedPair(cacheKey, failed);
    return failed;
  }

  const options = to.morph ?? {};
  const matchMode: MorphMatchMode = options.matchMode ?? 'auto';
  const manualReverse = Boolean(options.reverse);
  const manualOffset = options.startOffset ?? 0;

  const primary = prepareSingleContourPair(
    from.points,
    to.points,
    matchMode,
    manualReverse,
    manualOffset,
    false,
    from.closed,
    to.closed,
  );

  const fromSubpaths = from.subpaths ?? [];
  const toSubpaths = to.subpaths ?? [];
  const subpathPairs =
    fromSubpaths.length > 0 || toSubpaths.length > 0
      ? prepareSubpathPairs(fromSubpaths, toSubpaths, matchMode)
      : undefined;

  const topologyTransition: MorphTopologyTransition =
    from.closed && to.closed
      ? 'closed-to-closed'
      : !from.closed && !to.closed
        ? 'open-to-open'
        : !from.closed && to.closed
          ? 'open-to-closed'
          : 'closed-to-open';

  const prepared: PreparedMorphPair = {
    compatible: true,
    reason: 'supported',
    topologyTransition,
    message: subpathPairs && subpathPairs.length > 0
      ? `Prepared multi-contour morph pair (${subpathPairs.length + 1} contours, ${topologyTransition}).`
      : `Prepared single-contour morph pair (${topologyTransition}).`,
    pointCount: primary.pointCount,
    closed: primary.closed,
    cyclicShift: primary.cyclicShift,
    reversed: primary.reversed,
    flags: primary.flags,
    fromTypes: primary.fromTypes,
    toTypes: primary.toTypes,
    fromBuf: primary.fromBuf,
    toBuf: primary.toBuf,
    ...(subpathPairs && subpathPairs.length > 0 ? { subpathPairs } : {}),
    fromSnapshot: from,
    toSnapshot: to,
  };
  storePreparedPair(cacheKey, prepared);
  return prepared;
}
