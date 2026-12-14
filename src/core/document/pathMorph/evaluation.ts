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
  decodeAnchors,
  type EvaluatedMorphGeometry,
  type PathMorphPoint,
  type PathMorphSnapshot,
  type PathMorphSubpath,
} from './types';
import {
  lerpContourBuffersToAnchors,
  lerpContourBuffersToMorphPoints,
} from './bufferEvaluation';
import {
  decodeSubpathsFromSnapshot,
  evaluatePreparedMorphPairToGeometry,
} from './preparedEvaluation';

export {
  evaluatePreparedMorphPairToAnchors,
  evaluatePreparedMorphPairToGeometry,
} from './preparedEvaluation';
import { parsePathMorphSnapshot } from './validation';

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
