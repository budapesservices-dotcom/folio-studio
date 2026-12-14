import type {
  DesignNode,
  EllipseNode,
  FrameNode,
  PathNode,
  RectNode,
  VectorAnchorPoint,
  VectorSubpath,
} from '../types';
import { prepareMorphPair } from './prepareAndCache';
import {
  FLAG_CR,
  FLAG_HI,
  FLAG_HO,
  STRIDE,
  decodeAnchors,
  decodePointType,
  round2,
  type EvaluatedMorphGeometry,
  type PathMorphPoint,
  type PathMorphSnapshot,
  type PathMorphSubpath,
  type PreparedMorphPair,
} from './types';
import { parsePathMorphSnapshot } from './validation';

function lerpContourBuffersToAnchors(
  fromBuf: Float64Array,
  toBuf: Float64Array,
  flags: Uint8Array,
  fromTypes: ReadonlyArray<'c' | 's' | 'y'>,
  toTypes: ReadonlyArray<'c' | 's' | 'y'>,
  pointCount: number,
  t: number,
  templateAnchors?: readonly VectorAnchorPoint[],
  idPrefix = 'morph',
): VectorAnchorPoint[] {
  const useToType = t >= 0.5;
  const out: VectorAnchorPoint[] = new Array(pointCount);
  for (let i = 0; i < pointCount; i += 1) {
    const base = i * STRIDE;
    const f = flags[i];
    const template = templateAnchors?.[i];
    const pt: VectorAnchorPoint = {
      id: template?.id ?? `${idPrefix}-${i}`,
      x: round2(fromBuf[base] + (toBuf[base] - fromBuf[base]) * t),
      y: round2(fromBuf[base + 1] + (toBuf[base + 1] - fromBuf[base + 1]) * t),
      pointType: decodePointType(useToType ? toTypes[i] : fromTypes[i]),
    };
    if (f & FLAG_HI) {
      pt.handleIn = {
        x: round2(fromBuf[base + 2] + (toBuf[base + 2] - fromBuf[base + 2]) * t),
        y: round2(fromBuf[base + 3] + (toBuf[base + 3] - fromBuf[base + 3]) * t),
      };
    }
    if (f & FLAG_HO) {
      pt.handleOut = {
        x: round2(fromBuf[base + 4] + (toBuf[base + 4] - fromBuf[base + 4]) * t),
        y: round2(fromBuf[base + 5] + (toBuf[base + 5] - fromBuf[base + 5]) * t),
      };
    }
    if (f & FLAG_CR) {
      const cr = Math.max(0, round2(fromBuf[base + 6] + (toBuf[base + 6] - fromBuf[base + 6]) * t));
      if (cr > 0.01) pt.cornerRadius = cr;
    }
    out[i] = pt;
  }
  return out;
}

function lerpContourBuffersToMorphPoints(
  fromBuf: Float64Array,
  toBuf: Float64Array,
  flags: Uint8Array,
  fromTypes: ReadonlyArray<'c' | 's' | 'y'>,
  toTypes: ReadonlyArray<'c' | 's' | 'y'>,
  pointCount: number,
  t: number,
): PathMorphPoint[] {
  const useToType = t >= 0.5;
  const points: PathMorphPoint[] = new Array(pointCount);
  for (let i = 0; i < pointCount; i += 1) {
    const base = i * STRIDE;
    const f = flags[i];
    const point: PathMorphPoint = {
      x: round2(fromBuf[base] + (toBuf[base] - fromBuf[base]) * t),
      y: round2(fromBuf[base + 1] + (toBuf[base + 1] - fromBuf[base + 1]) * t),
      pt: useToType ? toTypes[i] : fromTypes[i],
    };
    if (f & FLAG_HI) {
      point.hi = [
        round2(fromBuf[base + 2] + (toBuf[base + 2] - fromBuf[base + 2]) * t),
        round2(fromBuf[base + 3] + (toBuf[base + 3] - fromBuf[base + 3]) * t),
      ];
    }
    if (f & FLAG_HO) {
      point.ho = [
        round2(fromBuf[base + 4] + (toBuf[base + 4] - fromBuf[base + 4]) * t),
        round2(fromBuf[base + 5] + (toBuf[base + 5] - fromBuf[base + 5]) * t),
      ];
    }
    if (f & FLAG_CR) {
      const cr = Math.max(0, round2(fromBuf[base + 6] + (toBuf[base + 6] - fromBuf[base + 6]) * t));
      if (cr > 0.01) point.cr = cr;
    }
    points[i] = point;
  }
  return points;
}

function decodeSubpathsFromSnapshot(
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

/**
 * Evaluates a morph pair between two serialized snapshots directly into
 * `EvaluatedMorphGeometry` (`points`, `closed`, optional `subpaths`) using the
 * cached `PreparedMorphPair`.
 */
export function evaluateMorphSnapshotsToAnchors(
  fromStr: string,
  toStr: string,
  t: number,
  templateAnchors?: readonly VectorAnchorPoint[],
  idPrefix = 'morph',
): EvaluatedMorphGeometry | null {
  if (fromStr === toStr || t <= 0) {
    const snap = parsePathMorphSnapshot(fromStr);
    if (!snap) return null;
    const subpaths = decodeSubpathsFromSnapshot(snap, idPrefix);
    return {
      points: decodeAnchors(snap.points, templateAnchors, idPrefix),
      closed: snap.closed,
      preservePointIds: true,
      ...(subpaths ? {
        subpaths,
        subpathSourceIndices: snap.subpaths?.map((_subpath, index) => index),
      } : {}),
    };
  }
  if (t >= 1) {
    const snap = parsePathMorphSnapshot(toStr);
    if (!snap) return null;
    const subpaths = decodeSubpathsFromSnapshot(snap, idPrefix);
    return {
      points: decodeAnchors(snap.points, templateAnchors, idPrefix),
      closed: snap.closed,
      preservePointIds: true,
      ...(subpaths ? {
        subpaths,
        subpathSourceIndices: snap.subpaths?.map((_subpath, index) => index),
      } : {}),
    };
  }
  const pair = prepareMorphPair(fromStr, toStr);
  if (!pair) return null;
  return evaluatePreparedMorphPairToGeometry(pair, t, templateAnchors, idPrefix);
}

/**
 * Smoothly interpolates two serialized `PathMorphSnapshot` JSON strings at eased progress `t`.
 * Supports both single-contour and multi-contour compound shapes & holes.
 */
export function interpolatePathMorph(fromStr: string, toStr: string, t: number): string {
  if (t <= 0 || fromStr === toStr) return fromStr;
  if (t >= 1) return toStr;

  const pair = prepareMorphPair(fromStr, toStr);
  if (!pair || !pair.compatible) {
    // Explicit fail-clean fallback for incompatible topologies (open paths, degenerate)
    return t < 0.5 ? fromStr : toStr;
  }

  const points = lerpContourBuffersToMorphPoints(
    pair.fromBuf,
    pair.toBuf,
    pair.flags,
    pair.fromTypes,
    pair.toTypes,
    pair.pointCount,
    t,
  );

  const subpaths: PathMorphSubpath[] | undefined =
    pair.subpathPairs && pair.subpathPairs.length > 0
      ? pair.subpathPairs.map((spPair) => ({
          closed: spPair.closed,
          points: lerpContourBuffersToMorphPoints(
            spPair.fromBuf,
            spPair.toBuf,
            spPair.flags,
            spPair.fromTypes,
            spPair.toTypes,
            spPair.pointCount,
            t,
          ),
        }))
      : undefined;

  const blended: PathMorphSnapshot = {
    v: 1,
    closed: pair.closed,
    points,
    ...(subpaths ? { subpaths } : {}),
  };
  return JSON.stringify(blended);
}

/**
 * Applies an evaluated `pathMorph` snapshot string onto a `PathNode` cleanly
 * without mutating the canonical node.
 */
export function applyPathMorphSnapshotToNode(node: PathNode, snapshotJson: string): PathNode {
  const snapshot = parsePathMorphSnapshot(snapshotJson);
  if (!snapshot) return node;

  const nextPoints = decodeAnchors(snapshot.points, node.points, `${node.id}-pt`);
  let nextSubpaths: VectorSubpath[] | undefined;
  if (snapshot.subpaths && snapshot.subpaths.length > 0) {
    nextSubpaths = snapshot.subpaths.map((sp, spIdx) => ({
      closed: sp.closed,
      points: decodeAnchors(sp.points, node.subpaths?.[spIdx]?.points, `${node.id}-sp${spIdx}`),
    }));
  }

  return {
    ...node,
    points: nextPoints,
    closed: snapshot.closed,
    ...(nextSubpaths ? { subpaths: nextSubpaths } : {}),
    ...(nextSubpaths && !node.style.fillRule
      ? { style: { ...node.style, fillRule: 'evenodd' } }
      : {}),
  };
}

/**
 * Transiently projects ANY morph-supported `DesignNode` (`EllipseNode`, `RectNode`,
 * `FrameNode`, or `PathNode`) into a rendering `PathNode` using pre-evaluated anchors
 * (including multi-contour `subpaths` / holes) while preserving the EXACT canonical
 * `node.id`, transforms, visual styles, effects, filters, parent links, and clip masks.
 *
 * Canonical base geometry in the project document is NEVER mutated.
 */
function geometryIsMorphResult(
  geometry: EvaluatedMorphGeometry | string,
): geometry is EvaluatedMorphGeometry {
  return typeof geometry !== 'string';
}

export function applyMorphGeometryToDesignNode(
  node: DesignNode,
  geometry: EvaluatedMorphGeometry | string,
): DesignNode {
  if (
    node.type !== 'path' &&
    node.type !== 'ellipse' &&
    node.type !== 'rect' &&
    node.type !== 'frame'
  ) {
    return node;
  }

  let points: VectorAnchorPoint[];
  let closed: boolean;
  let nextSubpaths: VectorSubpath[] | undefined;

  if (typeof geometry === 'string') {
    const snapshot = parsePathMorphSnapshot(geometry);
    if (!snapshot) return node;
    const template = node.type === 'path' ? node.points : undefined;
    points = decodeAnchors(snapshot.points, template, `${node.id}-pt`);
    closed = snapshot.closed;
    if (snapshot.subpaths && snapshot.subpaths.length > 0) {
      nextSubpaths = snapshot.subpaths.map((sp, spIdx) => {
        const template = node.type === 'path' ? node.subpaths?.[spIdx] : undefined;
        const preserveIds = Boolean(
          template &&
          template.closed === sp.closed &&
          template.points.length === sp.points.length
        );
        return {
          closed: sp.closed,
          points: decodeAnchors(
            sp.points,
            preserveIds ? template?.points : undefined,
            `${node.id}-sp${spIdx}`,
          ),
        };
      });
    }
  } else {
    points = geometry.points;
    closed = geometry.closed;
    if (geometry.subpaths && geometry.subpaths.length > 0) {
      nextSubpaths = geometry.subpaths;
      const sourceIndices = geometry.subpathSourceIndices;
      const pointSourceIndices = geometry.subpathPointSourceIndices;
      if (node.type === 'path' && sourceIndices?.length === nextSubpaths.length) {
        nextSubpaths = nextSubpaths.map((subpath, outputIndex) => {
          const sourceIndex = sourceIndices[outputIndex];
          if (sourceIndex === null || sourceIndex === undefined) return subpath;
          const template = node.subpaths?.[sourceIndex];
          if (
            !template ||
            template.closed !== subpath.closed ||
            template.points.length !== subpath.points.length
          ) {
            return subpath;
          }
          const pointMap = pointSourceIndices?.[outputIndex];
          if (pointSourceIndices && !pointMap) return subpath;
          if (pointMap && pointMap.length !== subpath.points.length) return subpath;
          return {
            ...subpath,
            points: subpath.points.map((point, pointIndex) => {
              const sourcePointIndex = pointMap?.[pointIndex] ?? pointIndex;
              const sourcePoint = template.points[sourcePointIndex];
              return sourcePoint ? { ...point, id: sourcePoint.id } : point;
            }),
          };
        });
      }
    }
  }

  if (
    node.type === 'path' &&
    geometryIsMorphResult(geometry) &&
    geometry.preservePointIds === true &&
    closed === node.closed &&
    points.length === node.points.length
  ) {
    const pointMap = geometry.pointSourceIndices;
    if (!pointMap || pointMap.length === points.length) {
      points = points.map((point, index) => {
        const sourcePointIndex = pointMap?.[index] ?? index;
        const sourcePoint = node.points[sourcePointIndex];
        return sourcePoint ? { ...point, id: sourcePoint.id } : point;
      });
    }
  }

  if (node.type === 'path') {
    return {
      ...node,
      points,
      closed,
      ...(nextSubpaths ? { subpaths: nextSubpaths } : { subpaths: undefined }),
      ...(nextSubpaths && !node.style.fillRule
        ? { style: { ...node.style, fillRule: 'evenodd' } }
        : {}),
    };
  }

  // Transiently project EllipseNode / RectNode / FrameNode into a rendering PathNode
  // preserving exact canonical identity (`id`), hierarchy, styles, fills, strokes, and effects.
  const shapeNode = node as EllipseNode | RectNode | FrameNode;
  const projected: PathNode = {
    id: shapeNode.id,
    name: shapeNode.name,
    type: 'path',
    x: shapeNode.x,
    y: shapeNode.y,
    width: shapeNode.width,
    height: shapeNode.height,
    rotation: shapeNode.rotation,
    opacity: shapeNode.opacity,
    visible: shapeNode.visible,
    locked: shapeNode.locked,
    parentId: shapeNode.parentId,
    onCanvas: shapeNode.onCanvas,
    blendMode: shapeNode.blendMode,
    effects: shapeNode.effects,
    cssFilters: shapeNode.cssFilters,
    clipMaskBaseId: shapeNode.clipMaskBaseId,
    clipMaskMode: shapeNode.clipMaskMode,
    semanticTag: shapeNode.semanticTag,
    htmlId: shapeNode.htmlId,
    className: shapeNode.className,
    ariaLabel: shapeNode.ariaLabel,
    href: shapeNode.href,
    linkTarget: shapeNode.linkTarget,
    layout: shapeNode.layout,
    layoutChild: shapeNode.layoutChild,
    responsive: shapeNode.responsive,
    transition: shapeNode.transition,
    tokenBindings: shapeNode.tokenBindings,
    style: {
      fill: shapeNode.style.fill,
      fills: shapeNode.style.fills,
      stroke: shapeNode.style.stroke,
      strokeWidth: shapeNode.style.strokeWidth,
      strokeAlign: shapeNode.style.strokeAlign,
      strokeDasharray: shapeNode.style.strokeDasharray,
      ...(shapeNode.style.trimStart !== undefined ? { trimStart: shapeNode.style.trimStart } : {}),
      ...(shapeNode.style.trimEnd !== undefined ? { trimEnd: shapeNode.style.trimEnd } : {}),
      ...(shapeNode.style.trimOffset !== undefined ? { trimOffset: shapeNode.style.trimOffset } : {}),
      ...(shapeNode.style.trimMode !== undefined ? { trimMode: shapeNode.style.trimMode } : {}),
      ...(nextSubpaths ? { fillRule: 'evenodd' as const } : {}),
    },
    points,
    closed,
    ...(nextSubpaths ? { subpaths: nextSubpaths } : {}),
  };
  return projected;
}
