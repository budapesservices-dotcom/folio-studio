import type { VectorAnchorPoint, VectorSubpath } from '../types';
import {
  decodeAnchors,
  type EvaluatedMorphGeometry,
  type PathMorphPoint,
  type PathMorphSnapshot,
  type PreparedMorphPair,
} from './types';
import { lerpContourBuffersToAnchors } from './bufferEvaluation';

export function decodeSubpathsFromSnapshot(
  snapshot: PathMorphSnapshot,
  idPrefix: string,
): VectorSubpath[] | undefined {
  if (!snapshot.subpaths || snapshot.subpaths.length === 0) return undefined;
  return snapshot.subpaths.map((sp, spIdx) => ({
    closed: sp.closed,
    points: decodeAnchors(sp.points, undefined, `${idPrefix}-sp${spIdx}`),
  }));
}

/**
 * Evaluates a cached `PreparedMorphPair` directly into primary `VectorAnchorPoint[]`
 * with zero JSON serialization or parsing on playback frames.
 */
export function evaluatePreparedMorphPairToAnchors(
  pair: PreparedMorphPair,
  t: number,
  templateAnchors?: readonly VectorAnchorPoint[],
  idPrefix = 'morph',
): VectorAnchorPoint[] {
  if (!pair.compatible || pair.pointCount === 0) {
    const fallback = t < 0.5 ? pair.fromSnapshot : pair.toSnapshot;
    return decodeAnchors(fallback.points, templateAnchors, idPrefix);
  }
  if (t <= 0) {
    return decodeAnchors(pair.fromSnapshot.points, templateAnchors, idPrefix);
  }
  if (t >= 1) {
    return decodeAnchors(pair.toSnapshot.points, templateAnchors, idPrefix);
  }
  return lerpContourBuffersToAnchors(
    pair.fromBuf,
    pair.toBuf,
    pair.flags,
    pair.fromTypes,
    pair.toTypes,
    pair.pointCount,
    t,
    templateAnchors,
    idPrefix,
  );
}

/**
 * Evaluates a cached `PreparedMorphPair` into full geometry including any
 * multi-contour `subpaths` (holes/compound contours).
 */
function getTargetPointSourceIndices(pair: {
  readonly fromPoints: readonly PathMorphPoint[];
  readonly toPoints: readonly PathMorphPoint[];
  readonly pointCount: number;
  readonly cyclicShift: number;
  readonly reversed: boolean;
}): readonly number[] | undefined {
  const count = pair.toPoints.length;
  if (count === 0 || pair.fromPoints.length !== count || pair.pointCount !== count) {
    return undefined;
  }

  const shift = ((pair.cyclicShift % count) + count) % count;
  const sourceIndices = new Array<number>(count);
  for (let sourceIndex = 0; sourceIndex < count; sourceIndex += 1) {
    const alignedTargetIndex = (sourceIndex + shift) % count;
    const targetIndex = pair.reversed ? count - 1 - alignedTargetIndex : alignedTargetIndex;
    sourceIndices[targetIndex] = sourceIndex;
  }
  return sourceIndices;
}

function evaluatePreparedSubpaths(
  pair: PreparedMorphPair,
  t: number,
  idPrefix: string,
): Pick<EvaluatedMorphGeometry, 'subpaths' | 'subpathSourceIndices'> {
  const pairs = pair.subpathPairs;
  if (!pairs || pairs.length === 0) return {};

  return {
    subpaths: pairs.map((spPair, spIdx) => ({
      closed: spPair.closed,
      points: lerpContourBuffersToAnchors(
        spPair.fromBuf,
        spPair.toBuf,
        spPair.flags,
        spPair.fromTypes,
        spPair.toTypes,
        spPair.pointCount,
        t,
        undefined,
        `${idPrefix}-sp${spIdx}`,
      ),
    })),
    subpathSourceIndices: pairs.map((spPair) => spPair.sourceSubpathIndex ?? null),
  };
}

function getTargetSubpathCorrespondence(
  pair: PreparedMorphPair,
): Pick<EvaluatedMorphGeometry, 'subpathSourceIndices' | 'subpathPointSourceIndices'> {
  const targetCount = pair.toSnapshot.subpaths?.length ?? 0;
  if (targetCount === 0) return {};

  const sourceIndices: Array<number | null> = new Array(targetCount).fill(null);
  const pointSourceIndices: Array<readonly number[] | null> = new Array(targetCount).fill(null);
  for (const spPair of pair.subpathPairs ?? []) {
    const targetIndex = spPair.targetSubpathIndex;
    const sourceIndex = spPair.sourceSubpathIndex;
    if (targetIndex === null || targetIndex === undefined) continue;
    sourceIndices[targetIndex] = sourceIndex ?? null;
    if (sourceIndex !== null && sourceIndex !== undefined) {
      pointSourceIndices[targetIndex] = getTargetPointSourceIndices(spPair) ?? null;
    }
  }

  return {
    subpathSourceIndices: sourceIndices,
    subpathPointSourceIndices: pointSourceIndices,
  };
}

/**
 * Evaluates a cached `PreparedMorphPair` into full geometry including any
 * multi-contour `subpaths` (holes/compound contours).
 */
export function evaluatePreparedMorphPairToGeometry(
  pair: PreparedMorphPair,
  t: number,
  templateAnchors?: readonly VectorAnchorPoint[],
  idPrefix = 'morph',
): EvaluatedMorphGeometry {
  if (!pair.compatible || pair.pointCount === 0) {
    const fallback = t < 0.5 ? pair.fromSnapshot : pair.toSnapshot;
    const subpaths = decodeSubpathsFromSnapshot(fallback, idPrefix);
    return {
      points: decodeAnchors(fallback.points, templateAnchors, idPrefix),
      closed: fallback.closed,
      ...(subpaths ? { subpaths } : {}),
    };
  }

  if (t <= 0) {
    const snapshot = pair.fromSnapshot;
    const subpaths = decodeSubpathsFromSnapshot(snapshot, idPrefix);
    return {
      points: decodeAnchors(snapshot.points, templateAnchors, idPrefix),
      closed: snapshot.closed,
      preservePointIds: true,
      ...(subpaths ? {
        subpaths,
        subpathSourceIndices: snapshot.subpaths?.map((_subpath, index) => index),
      } : {}),
    };
  }

  if (t >= 1) {
    const snapshot = pair.toSnapshot;
    const subpaths = decodeSubpathsFromSnapshot(snapshot, idPrefix);
    const pointSourceIndices = getTargetPointSourceIndices({
      fromPoints: pair.fromSnapshot.points,
      toPoints: pair.toSnapshot.points,
      pointCount: pair.pointCount,
      cyclicShift: pair.cyclicShift,
      reversed: pair.reversed,
    });
    return {
      points: decodeAnchors(snapshot.points, templateAnchors, idPrefix),
      closed: snapshot.closed,
      ...(pointSourceIndices ? { preservePointIds: true, pointSourceIndices } : {}),
      ...(subpaths ? { subpaths, ...getTargetSubpathCorrespondence(pair) } : {}),
    };
  }

  const points = lerpContourBuffersToAnchors(
    pair.fromBuf,
    pair.toBuf,
    pair.flags,
    pair.fromTypes,
    pair.toTypes,
    pair.pointCount,
    t,
    templateAnchors,
    idPrefix,
  );
  const subpaths = evaluatePreparedSubpaths(pair, t, idPrefix);

  return {
    points,
    closed: pair.closed,
    preservePointIds: pair.pointCount === pair.fromSnapshot.points.length,
    ...subpaths,
  };
}
