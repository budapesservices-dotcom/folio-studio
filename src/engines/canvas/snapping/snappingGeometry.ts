import type { DesignNode, VectorAnchorPoint } from '../../../core/document/types';
import type { Point2D } from '../../../core/document/vector';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../../../core/transform';
import { getNodeVisualTransform } from '../../../core/transform/visualTransform';
import type { Bounds } from '../geometry';
import {
  AXIS_EPS,
  MAX_PATH_VERTICES,
  MAX_SUBJECT_EDGES,
  MAX_SUBJECT_VERTICES,
  type NodeWorldGeometry,
  type SubjectGeometry,
  type WorldSegment,
} from './snappingTypes';

const worldGeometryCache = new WeakMap<DesignNode, NodeWorldGeometry>();
const contextualWorldGeometryCache = new WeakMap<
  ReadonlyMap<string, DesignNode>,
  WeakMap<DesignNode, NodeWorldGeometry>
>();

function makeSegment(a: Point2D, b: Point2D): WorldSegment | null {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (!Number.isFinite(length) || length < 0.05) return null;
  const dirX = dx / length;
  const dirY = dy / length;
  const normalX = -dirY;
  const normalY = dirX;
  const isHorizontal = Math.abs(dirY) <= AXIS_EPS;
  const isVertical = Math.abs(dirX) <= AXIS_EPS;
  const isSlanted = !isHorizontal && !isVertical;
  return {
    a,
    b,
    dx,
    dy,
    length,
    dirX,
    dirY,
    normalX,
    normalY,
    isHorizontal,
    isVertical,
    isSlanted,
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
  };
}

function evalCubicBezierPoint(p0: Point2D, c1: Point2D, c2: Point2D, p1: Point2D, t: number): Point2D {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return {
    x: uuu * p0.x + 3 * uu * t * c1.x + 3 * u * tt * c2.x + ttt * p1.x,
    y: uuu * p0.y + 3 * uu * t * c1.y + 3 * u * tt * c2.y + ttt * p1.y,
  };
}

function extractPathSubpathGeometry(
  points: readonly VectorAnchorPoint[],
  closed: boolean,
  outVertices: Point2D[],
  outEdges: WorldSegment[],
  toWorld: (point: Point2D) => Point2D,
): void {
  const count = points.length;
  if (count === 0) return;

  const worldAnchors: Point2D[] = new Array(count);
  for (let i = 0; i < count; i += 1) {
    const pt = points[i];
    const world = toWorld({ x: pt.x, y: pt.y });
    worldAnchors[i] = world;
    if (outVertices.length < MAX_PATH_VERTICES) {
      outVertices.push(world);
    }
  }

  const segCount = closed ? count : count - 1;
  for (let i = 0; i < segCount; i += 1) {
    if (outEdges.length >= MAX_PATH_VERTICES) break;
    const p0 = points[i];
    const p1 = points[(i + 1) % count];
    const w0 = worldAnchors[i];
    const w1 = worldAnchors[(i + 1) % count];
    const hasCurve = Boolean(p0.handleOut || p1.handleIn);
    if (!hasCurve) {
      const seg = makeSegment(w0, w1);
      if (seg) outEdges.push(seg);
      continue;
    }

    const c1 = p0.handleOut ? toWorld(p0.handleOut) : w0;
    const c2 = p1.handleIn ? toWorld(p1.handleIn) : w1;
    // Sample 4 chords per cubic curve so curved paths snap accurately without heavy tessellation.
    let prev = w0;
    const steps = 4;
    for (let s = 1; s <= steps; s += 1) {
      if (outEdges.length >= MAX_PATH_VERTICES) break;
      const curr = s === steps ? w1 : evalCubicBezierPoint(w0, c1, c2, w1, s / steps);
      const seg = makeSegment(prev, curr);
      if (seg) outEdges.push(seg);
      prev = curr;
    }
  }
}

/**
 * Computes and caches exact world-space geometry (OBB corners, rotated AABB,
 * path anchor vertices, and world-space segments) keyed weakly by node reference.
 */
export function getNodeWorldGeometry(
  node: DesignNode,
  nodeById?: ReadonlyMap<string, DesignNode> | null,
): NodeWorldGeometry {
  const lookup = nodeById ?? new Map<string, DesignNode>([[node.id, node]]);
  const hasTransientVisual = Boolean(getNodeVisualTransform(node));
  let cached: NodeWorldGeometry | undefined;
  let perNodeCache: WeakMap<DesignNode, NodeWorldGeometry> | undefined;

  if (!hasTransientVisual) {
    if (nodeById) {
      perNodeCache = contextualWorldGeometryCache.get(nodeById);
      cached = perNodeCache?.get(node);
    } else {
      cached = worldGeometryCache.get(node);
    }
  }
  if (cached) return cached;

  // The transform kernel is the single source of truth for nested scale,
  // visualOffset, reference origins, rotation and playback affine transforms.
  // The matrix maps the node's document-space box into visual world space.
  const worldMatrix = computeNodeWorldMatrix(node, lookup);
  const toWorld = (localPoint: Point2D): Point2D =>
    applyMatrixToPoint(worldMatrix, {
      x: node.x + localPoint.x,
      y: node.y + localPoint.y,
    });

  const corners: Point2D[] = [
    toWorld({ x: 0, y: 0 }),
    toWorld({ x: node.width, y: 0 }),
    toWorld({ x: node.width, y: node.height }),
    toWorld({ x: 0, y: node.height }),
  ];
  const center = toWorld({ x: node.width * 0.5, y: node.height * 0.5 });

  const vertices: Point2D[] = [];
  const edges: WorldSegment[] = [];

  if (node.type === 'path' && node.points.length > 0) {
    extractPathSubpathGeometry(node.points, node.closed, vertices, edges, toWorld);
    if (node.subpaths) {
      for (const sp of node.subpaths) {
        if (vertices.length >= MAX_PATH_VERTICES && edges.length >= MAX_PATH_VERTICES) break;
        extractPathSubpathGeometry(sp.points, sp.closed, vertices, edges, toWorld);
      }
    }
    if (vertices.length === 0) {
      vertices.push(...corners);
    }
    if (edges.length === 0) {
      for (let i = 0; i < 4; i += 1) {
        const seg = makeSegment(corners[i], corners[(i + 1) % 4]);
        if (seg) edges.push(seg);
      }
    }
  } else {
    vertices.push(...corners);
    for (let i = 0; i < 4; i += 1) {
      const seg = makeSegment(corners[i], corners[(i + 1) % 4]);
      if (seg) edges.push(seg);
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of corners) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (node.type === 'path') {
    for (const point of vertices) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = node.x;
    minY = node.y;
    maxX = node.x + node.width;
    maxY = node.y + node.height;
  }

  const geometry: NodeWorldGeometry = {
    id: node.id,
    type: node.type,
    worldBounds: {
      x: minX,
      y: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
    },
    center,
    corners,
    vertices,
    edges,
    hasSlantedEdges: edges.some((edge) => edge.isSlanted),
    rotationDeg: Math.atan2(corners[1].y - corners[0].y, corners[1].x - corners[0].x) * (180 / Math.PI),
  };

  // Node references and scene maps are immutable scene snapshots. Cache by
  // both identities so transformed parents cannot leak geometry into another scene.
  // Playback nodes with transient affine transforms are intentionally not cached.
  if (!hasTransientVisual) {
    if (nodeById) {
      if (!perNodeCache) {
        perNodeCache = new WeakMap<DesignNode, NodeWorldGeometry>();
        contextualWorldGeometryCache.set(nodeById, perNodeCache);
      }
      perNodeCache.set(node, geometry);
    } else {
      worldGeometryCache.set(node, geometry);
    }
  }
  return geometry;
}

/** Computes the exact world-space AABB for one or more nodes (accounting for rotation and paths). */
export function getWorldBounds(nodes: readonly DesignNode[], nodeById?: ReadonlyMap<string, DesignNode> | null): Bounds | null {
  if (nodes.length === 0) return null;
  const lookup = nodeById ?? new Map(nodes.map((node) => [node.id, node]));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < nodes.length; i += 1) {
    const wb = getNodeWorldGeometry(nodes[i], lookup).worldBounds;
    if (wb.x < minX) minX = wb.x;
    if (wb.y < minY) minY = wb.y;
    if (wb.x + wb.width > maxX) maxX = wb.x + wb.width;
    if (wb.y + wb.height > maxY) maxY = wb.y + wb.height;
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
}

export function buildSubjectGeometry(
  movingNodes: readonly DesignNode[],
  nodeById?: ReadonlyMap<string, DesignNode> | null,
): SubjectGeometry | null {
  if (movingNodes.length === 0) return null;
  const lookup = nodeById ?? new Map(movingNodes.map((node) => [node.id, node]));
  if (movingNodes.length === 1) {
    const geom = getNodeWorldGeometry(movingNodes[0], lookup);
    return {
      worldBounds: geom.worldBounds,
      vertices: geom.vertices.length <= MAX_SUBJECT_VERTICES
        ? geom.vertices
        : geom.vertices.slice(0, MAX_SUBJECT_VERTICES),
      edges: geom.edges.length <= MAX_SUBJECT_EDGES
        ? geom.edges
        : geom.edges.slice(0, MAX_SUBJECT_EDGES),
    };
  }

  // For groups or multi-selections: union world bounds + outer corners/edges, plus
  // individual node vertices/edges when selection size is modest to keep O(1) bounded work.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const vertices: Point2D[] = [];
  const edges: WorldSegment[] = [];
  const includeMemberGeometry = movingNodes.length <= 6;

  for (let i = 0; i < movingNodes.length; i += 1) {
    const geom = getNodeWorldGeometry(movingNodes[i], lookup);
    const wb = geom.worldBounds;
    if (wb.x < minX) minX = wb.x;
    if (wb.y < minY) minY = wb.y;
    if (wb.x + wb.width > maxX) maxX = wb.x + wb.width;
    if (wb.y + wb.height > maxY) maxY = wb.y + wb.height;
    if (includeMemberGeometry) {
      for (let v = 0; v < geom.vertices.length && vertices.length < MAX_SUBJECT_VERTICES - 4; v += 1) {
        vertices.push(geom.vertices[v]);
      }
      for (let e = 0; e < geom.edges.length && edges.length < MAX_SUBJECT_EDGES - 4; e += 1) {
        edges.push(geom.edges[e]);
      }
    }
  }

  const worldBounds: Bounds = {
    x: minX,
    y: minY,
    width: Math.max(0, maxX - minX),
    height: Math.max(0, maxY - minY),
  };

  const outerCorners: Point2D[] = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
  // Outer corners & edges always participate first for clean group snapping.
  const combinedVertices = [...outerCorners, ...vertices].slice(0, MAX_SUBJECT_VERTICES);
  const outerEdges: WorldSegment[] = [];
  for (let i = 0; i < 4; i += 1) {
    const seg = makeSegment(outerCorners[i], outerCorners[(i + 1) % 4]);
    if (seg) outerEdges.push(seg);
  }
  const combinedEdges = [...outerEdges, ...edges].slice(0, MAX_SUBJECT_EDGES);

  return {
    worldBounds,
    vertices: combinedVertices,
    edges: combinedEdges,
  };
}
