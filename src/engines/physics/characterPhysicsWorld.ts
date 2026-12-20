import type { DesignNode, FolioDocument } from '../../core/document/types';
import { doesNodeClipChildren, getEffectiveLayerStates } from '../../core/document/layers';
import {
  computeNodeWorldMatrix,
  transformBoxToWorldAABB,
  type Bounds2D,
} from '../../core/transform';
import type { CharacterPhysicsCollider } from './characterPhysics';

export interface CharacterPhysicsWorldPosition {
  readonly x: number;
  readonly y: number;
}

export interface CharacterPhysicsWorldSampleOptions {
  /** Previous world-space AABB positions, keyed by collider node ID. */
  readonly previousPositionsById?: Readonly<Record<string, CharacterPhysicsWorldPosition>>;
  /** Elapsed time since the previous moving-collider sample. */
  readonly deltaMs?: number;
  /** Include the page's left/right/floor safety boundaries. Defaults to true. */
  readonly includeBoundaries?: boolean;
}

export interface CharacterPhysicsWorldResult {
  readonly colliders: readonly CharacterPhysicsCollider[];
  /** The caller stores this snapshot and passes it into the next sample. */
  readonly nextPositionsById: Readonly<Record<string, CharacterPhysicsWorldPosition>>;
}

const EPSILON = 1e-6;
const MAX_PLATFORM_SPEED = 5000;

function intersectBounds(a: Bounds2D, b: Bounds2D): Bounds2D | null {
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right - left <= EPSILON || bottom - top <= EPSILON) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function isOnCanvas(node: DesignNode, nodeById: ReadonlyMap<string, DesignNode>): boolean {
  const visited = new Set<string>([node.id]);
  let current: DesignNode | undefined = node;
  while (current) {
    if (current.onCanvas === false) return false;
    const parentId = current.parentId;
    if (!parentId || visited.has(parentId)) break;
    visited.add(parentId);
    current = nodeById.get(parentId);
  }
  return true;
}

function computeNodeWorldBounds(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): Bounds2D | null {
  if (
    !Number.isFinite(node.x) ||
    !Number.isFinite(node.y) ||
    !Number.isFinite(node.width) ||
    !Number.isFinite(node.height) ||
    node.width <= 0 ||
    node.height <= 0
  ) return null;

  const matrix = computeNodeWorldMatrix(node, nodeById);
  const bounds = transformBoxToWorldAABB(
    { x: node.x, y: node.y, width: node.width, height: node.height },
    matrix,
  );
  return bounds.width > EPSILON && bounds.height > EPSILON ? bounds : null;
}

function clipToVisibleAncestors(
  node: DesignNode,
  bounds: Bounds2D,
  nodeById: ReadonlyMap<string, DesignNode>,
): Bounds2D | null {
  let current = node.parentId ? nodeById.get(node.parentId) : undefined;
  const visited = new Set<string>([node.id]);
  let result: Bounds2D | null = bounds;

  while (current && result && !visited.has(current.id)) {
    visited.add(current.id);
    if (doesNodeClipChildren(current)) {
      const clipBounds = computeNodeWorldBounds(current, nodeById);
      if (!clipBounds) return null;
      result = intersectBounds(result, clipBounds);
    }
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  return result;
}

function sampleTerrainY(
  points: readonly { readonly x: number; readonly y: number }[],
  x: number,
): number {
  if (x <= points[0].x) return points[0].y;
  const last = points[points.length - 1];
  if (x >= last.x) return last.y;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (x < a.x || x > b.x) continue;
    const span = b.x - a.x;
    const alpha = span > EPSILON ? (x - a.x) / span : 0;
    return a.y + (b.y - a.y) * alpha;
  }
  return last.y;
}

function resolveClippedTerrain(
  node: DesignNode,
  original: Bounds2D,
  clipped: Bounds2D,
): readonly { readonly x: number; readonly y: number }[] | undefined {
  const points = node.physicsColliderTerrain;
  if (!points || points.length < 2) return undefined;

  const left = Math.max(0, Math.min(1, (clipped.x - original.x) / original.width));
  const right = Math.max(0, Math.min(1, (clipped.x + clipped.width - original.x) / original.width));
  const top = (clipped.y - original.y) / original.height;
  const verticalScale = original.height / clipped.height;
  if (right - left <= EPSILON) return undefined;

  const source = points
    .filter((point) =>
      Number.isFinite(point.x) &&
      Number.isFinite(point.y) &&
      point.x >= 0 &&
      point.x <= 1 &&
      point.y >= 0 &&
      point.y <= 1,
    )
    .slice()
    .sort((a, b) => a.x - b.x);
  if (source.length < 2) return undefined;

  const clippedPoints = [
    { x: 0, y: Math.max(0, Math.min(1, (sampleTerrainY(source, left) - top) * verticalScale)) },
    ...source
      .filter((point) => point.x > left + EPSILON && point.x < right - EPSILON)
      .map((point) => ({
        x: (point.x - left) / (right - left),
        y: Math.max(0, Math.min(1, (point.y - top) * verticalScale)),
      })),
    { x: 1, y: Math.max(0, Math.min(1, (sampleTerrainY(source, right) - top) * verticalScale)) },
  ];

  return clippedPoints.length >= 2 ? clippedPoints : undefined;
}

/**
 * Builds the deterministic Character Physics world from canonical document nodes.
 * The collector is framework/DOM-independent and uses FOLIO's shared transform and
 * visibility kernels, so editor runtime geometry matches the persisted .flop model.
 */
export function collectCharacterPhysicsWorld(
  document: Pick<FolioDocument, 'nodes' | 'width' | 'height'>,
  options: CharacterPhysicsWorldSampleOptions = {},
): CharacterPhysicsWorldResult {
  const nodes = document.nodes;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const layerStates = getEffectiveLayerStates(nodes);
  const previous = options.previousPositionsById ?? {};
  const deltaMs = Number.isFinite(options.deltaMs) ? Math.max(0, options.deltaMs ?? 0) : 0;
  const colliders: CharacterPhysicsCollider[] = [];
  const nextPositionsById: Record<string, CharacterPhysicsWorldPosition> = {};

  if (options.includeBoundaries !== false &&
      Number.isFinite(document.width) && document.width > 0 &&
      Number.isFinite(document.height) && document.height > 0) {
    const margin = Math.max(10_000, document.width, document.height);
    colliders.push(
      { id: '__folio-world-left', x: -margin, y: -margin, width: margin, height: document.height + margin * 2, enabled: true },
      { id: '__folio-world-right', x: document.width, y: -margin, width: margin, height: document.height + margin * 2, enabled: true },
      { id: '__folio-world-floor', x: -margin, y: document.height, width: document.width + margin * 2, height: margin, enabled: true },
    );
  }

  for (const node of nodes) {
    if (node.physicsCollider !== true) continue;
    if (node.onCanvas === false || layerStates.get(node.id)?.visible === false) continue;
    if (!isOnCanvas(node, nodeById)) continue;

    const originalBounds = computeNodeWorldBounds(node, nodeById);
    if (!originalBounds) continue;
    const clippedBounds = clipToVisibleAncestors(node, originalBounds, nodeById);
    if (!clippedBounds) continue;

    const movingPosition = node.physicsColliderMoving === true
      ? previous[node.id]
      : undefined;
    const motionDeltaX = movingPosition ? clippedBounds.x - movingPosition.x : 0;
    const motionDeltaY = movingPosition ? clippedBounds.y - movingPosition.y : 0;
    const isSensor = node.physicsColliderSensor === true;
    const collider: CharacterPhysicsCollider = {
      id: node.id,
      x: clippedBounds.x,
      y: clippedBounds.y,
      width: clippedBounds.width,
      height: clippedBounds.height,
      enabled: true,
      ...(isSensor ? { sensor: true } : {}),
      ...(!isSensor && node.physicsColliderOneWay === true ? { oneWay: true } : {}),
      ...(!isSensor && node.physicsColliderSlope ? { slopeDirection: node.physicsColliderSlope } : {}),
      ...(!isSensor && node.physicsColliderMaterial ? { surfaceMaterial: node.physicsColliderMaterial } : {}),
      ...(!isSensor && node.physicsColliderTerrainMode ? { terrainMode: node.physicsColliderTerrainMode } : {}),
      ...(!isSensor && node.physicsColliderMoving === true
        ? {
            motionDeltaX,
            motionDeltaY,
            velocityX: deltaMs > 0 ? Math.max(-MAX_PLATFORM_SPEED, Math.min(MAX_PLATFORM_SPEED, motionDeltaX * 1000 / deltaMs)) : 0,
            velocityY: deltaMs > 0 ? Math.max(-MAX_PLATFORM_SPEED, Math.min(MAX_PLATFORM_SPEED, motionDeltaY * 1000 / deltaMs)) : 0,
          }
        : {}),
    };

    const terrainPoints = isSensor ? undefined : resolveClippedTerrain(node, originalBounds, clippedBounds);
    if (terrainPoints) {
      (collider as { terrainPoints?: readonly { readonly x: number; readonly y: number }[] }).terrainPoints = terrainPoints;
    }

    if (!isSensor && node.physicsColliderMoving === true) {
      nextPositionsById[node.id] = { x: clippedBounds.x, y: clippedBounds.y };
    }

    colliders.push(collider);
  }

  return { colliders, nextPositionsById };
}
