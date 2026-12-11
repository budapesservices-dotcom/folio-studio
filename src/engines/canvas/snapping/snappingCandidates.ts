import type { DesignNode } from '../../../core/document/types';
import type { EffectiveLayerState } from '../../../core/document/layers';
import type { SpatialIndexHandle, SpatialQueryRect } from '../../../core/kernels/types';
import type { Bounds } from '../geometry';
import { getNodeWorldGeometry } from './snappingGeometry';
import {
  MAX_CORRIDOR_CANDIDATES,
  MAX_LOCAL_CANDIDATES,
  nowMs,
  type CandidateQueryResult,
  type ContainerContext,
} from './snappingTypes';

export function collectExcludedIds(
  movingNodes: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode> | null | undefined,
  otherNodes: readonly DesignNode[] | undefined,
  allNodes: readonly DesignNode[] | undefined,
  explicitExclude: ReadonlySet<string> | readonly string[] | undefined,
  includeSelfAsTargets: boolean,
  childrenByParent?: ReadonlyMap<string, readonly string[]> | null,
): Set<string> {
  const excluded = new Set<string>();
  if (explicitExclude) {
    for (const id of explicitExclude) excluded.add(id);
  }
  if (includeSelfAsTargets) return excluded;

  for (let i = 0; i < movingNodes.length; i += 1) {
    excluded.add(movingNodes[i].id);
  }
  if (excluded.size === 0) return excluded;

  // The scene builds this adjacency index once per committed hierarchy revision.
  // Expanding from the exclusion roots visits only their descendants (O(subtree)),
  // rather than scanning every document node and walking its ancestor chain on
  // every pointer-move event. Use the exclusion set itself as the visited set so
  // overlapping roots and malformed hierarchy cycles cannot enqueue IDs twice.
  if (childrenByParent) {
    const pendingIds = Array.from(excluded);
    while (pendingIds.length > 0) {
      const parentId = pendingIds.pop()!;
      const childIds = childrenByParent.get(parentId);
      if (!childIds) continue;
      for (let i = 0; i < childIds.length; i += 1) {
        const childId = childIds[i];
        if (excluded.has(childId)) continue;
        excluded.add(childId);
        pendingIds.push(childId);
      }
    }
    return excluded;
  }

  // Compatibility fallback for callers without the scene hierarchy index.
  const sourcePool: Iterable<DesignNode> | null = allNodes
    ? allNodes
    : nodeById
      ? nodeById.values()
      : otherNodes ?? null;
  if (!sourcePool) return excluded;

  if (nodeById) {
    const checkList = allNodes ?? otherNodes;
    if (checkList) {
      for (let i = 0; i < checkList.length; i += 1) {
        const node = checkList[i];
        if (excluded.has(node.id)) continue;
        let parentId = node.parentId;
        let guard = 0;
        while (parentId && guard < 32) {
          if (excluded.has(parentId)) {
            excluded.add(node.id);
            break;
          }
          parentId = nodeById.get(parentId)?.parentId;
          guard += 1;
        }
      }
    } else {
      // Only check nodes if a moved container can own descendants.
      const hasContainer = movingNodes.some((n) => n.type === 'group' || n.type === 'frame');
      if (hasContainer) {
        for (const node of nodeById.values()) {
          if (excluded.has(node.id)) continue;
          let parentId = node.parentId;
          let guard = 0;
          while (parentId && guard < 32) {
            if (excluded.has(parentId)) {
              excluded.add(node.id);
              break;
            }
            parentId = nodeById.get(parentId)?.parentId;
            guard += 1;
          }
        }
      }
    }
    return excluded;
  }

  // Fallback without nodeById map: build quick parent lookup from sourcePool.
  const lookup = new Map<string, DesignNode>();
  for (const node of sourcePool) lookup.set(node.id, node);
  for (const node of lookup.values()) {
    if (excluded.has(node.id)) continue;
    let parentId = node.parentId;
    let guard = 0;
    while (parentId && guard < 32) {
      if (excluded.has(parentId)) {
        excluded.add(node.id);
        break;
      }
      parentId = lookup.get(parentId)?.parentId;
      guard += 1;
    }
  }
  return excluded;
}

export function resolveContainerContext(
  movingNodes: readonly DesignNode[],
  artboard: Bounds,
  nodeById: ReadonlyMap<string, DesignNode> | null | undefined,
  otherNodes: readonly DesignNode[] | undefined,
  excludedIds: ReadonlySet<string>,
  scopeToFrame = false,
): ContainerContext {
  const movingSet = new Set(movingNodes.map((n) => n.id));
  const roots = movingNodes.filter((n) => !n.parentId || !movingSet.has(n.parentId));
  const fallbackById = nodeById ? null : new Map((otherNodes ?? []).map((node) => [node.id, node]));
  const getNode = (id: string): DesignNode | undefined =>
    nodeById?.get(id) ?? fallbackById?.get(id) ?? otherNodes?.find((node) => node.id === id);

  const buildContainerContext = (parent: DesignNode, isFrameScope: boolean): ContainerContext => {
    const geometryLookup = nodeById ?? fallbackById ?? new Map<string, DesignNode>([[parent.id, parent]]);
    const geometry = getNodeWorldGeometry(parent, geometryLookup);
    const outerBounds = geometry.worldBounds;
    const [topLeft, topRight, , bottomLeft] = geometry.corners;
    const axisAligned =
      Math.abs(topRight.y - topLeft.y) <= 1e-3 &&
      Math.abs(bottomLeft.x - topLeft.x) <= 1e-3;
    const pad = parent.layout?.padding;
    const padLeft = Math.max(0, pad?.left ?? 0);
    const padRight = Math.max(0, pad?.right ?? 0);
    const padTop = Math.max(0, pad?.top ?? 0);
    const padBottom = Math.max(0, pad?.bottom ?? 0);

    // Convert layout-space padding into world units, including mirrored sides
    // when the hierarchy has an axis-preserving negative scale.
    const scaleX = Math.abs(topRight.x - topLeft.x) / Math.max(1, parent.width);
    const scaleY = Math.abs(bottomLeft.y - topLeft.y) / Math.max(1, parent.height);
    const flipX = topRight.x < topLeft.x;
    const flipY = bottomLeft.y < topLeft.y;
    const worldPadLeft = (flipX ? padRight : padLeft) * scaleX;
    const worldPadRight = (flipX ? padLeft : padRight) * scaleX;
    const worldPadTop = (flipY ? padBottom : padTop) * scaleY;
    const worldPadBottom = (flipY ? padTop : padBottom) * scaleY;
    const contentBounds = axisAligned
      ? {
          x: outerBounds.x + worldPadLeft,
          y: outerBounds.y + worldPadTop,
          width: Math.max(0, outerBounds.width - worldPadLeft - worldPadRight),
          height: Math.max(0, outerBounds.height - worldPadTop - worldPadBottom),
        }
      : outerBounds;

    return {
      id: parent.id,
      outerBounds,
      contentBounds,
      hasExplicitPadding: axisAligned && (padLeft > 0 || padRight > 0 || padTop > 0 || padBottom > 0),
      axisAligned,
      isArtboard: false,
      isFrameScope,
    };
  };
  // Translation drags inside a Frame should behave like a local canvas: use the nearest
  // common Frame as the boundary and exclude objects that live outside that Frame.
  if (scopeToFrame && roots.length > 0) {
    const frameAncestorChains = roots.map((root) => {
      const frameIds: string[] = [];
      const visited = new Set<string>([root.id]);
      let parentId = root.parentId ?? null;
      while (parentId && !visited.has(parentId) && visited.size < 32) {
        visited.add(parentId);
        const parent = getNode(parentId);
        if (!parent) break;
        if (parent.type === 'frame' && !excludedIds.has(parent.id)) frameIds.push(parent.id);
        parentId = parent.parentId ?? null;
      }
      return frameIds;
    });
    const sharedFrameId = frameAncestorChains[0]?.find((id) =>
      frameAncestorChains.every((chain) => chain.includes(id)),
    );
    const frame = sharedFrameId ? getNode(sharedFrameId) : undefined;
    if (frame && frame.onCanvas !== false) {
      return buildContainerContext(frame, true);
    }
  }

  // Preserve legacy immediate-parent behavior outside Frame-scoped translation drags.
  const sharedParentId = roots.length > 0 && roots[0].parentId
    ? (roots.every((root) => root.parentId === roots[0].parentId) ? roots[0].parentId : null)
    : null;
  if (sharedParentId && !excludedIds.has(sharedParentId)) {
    const parent = getNode(sharedParentId);
    if (parent && parent.onCanvas !== false) {
      return buildContainerContext(parent, false);
    }
  }

  return {
    id: '__artboard__',
    outerBounds: artboard,
    contentBounds: artboard,
    hasExplicitPadding: false,
    axisAligned: true,
    isArtboard: true,
    isFrameScope: false,
  };
}

function isNodeVisibleForSnap(
  node: DesignNode,
  layerStates: ReadonlyMap<string, EffectiveLayerState> | null | undefined,
): boolean {
  if (node.onCanvas === false) return false;
  if (node.visible === false) return false;
  if (layerStates) {
    const state = layerStates.get(node.id);
    if (state && !state.visible) return false;
  }
  return true;
}

function distSqToRectCenter(
  node: DesignNode,
  cx: number,
  cy: number,
  nodeById: ReadonlyMap<string, DesignNode> | null | undefined,
): number {
  const bounds = getNodeWorldGeometry(node, nodeById).worldBounds;
  const ncx = bounds.x + bounds.width * 0.5;
  const ncy = bounds.y + bounds.height * 0.5;
  const dx = ncx - cx;
  const dy = ncy - cy;
  return dx * dx + dy * dy;
}

export function queryCandidates(
  subjectRect: SpatialQueryRect,
  artboard: Bounds,
  releaseTol: number,
  spatialIndex: SpatialIndexHandle | null | undefined,
  nodeById: ReadonlyMap<string, DesignNode> | null | undefined,
  layerStates: ReadonlyMap<string, EffectiveLayerState> | null | undefined,
  otherNodes: readonly DesignNode[] | undefined,
  excludedIds: ReadonlySet<string>,
  parentContainerId: string | null,
  collectMetrics: boolean,
  scopeContainerId: string | null = null,
): CandidateQueryResult {
  const t0 = collectMetrics ? nowMs() : 0;
  const scopeLookup = nodeById ?? (otherNodes
    ? new Map(otherNodes.map((node) => [node.id, node]))
    : null);
  const isInScope = (node: DesignNode): boolean => {
    if (!scopeContainerId || node.id === scopeContainerId) return true;
    let parentId = node.parentId ?? null;
    let guard = 0;
    while (parentId && guard < 32) {
      if (parentId === scopeContainerId) return true;
      parentId = scopeLookup?.get(parentId)?.parentId ?? null;
      guard += 1;
    }
    return false;
  };
  const subjectW = Math.max(1, subjectRect.maxX - subjectRect.minX);
  const subjectH = Math.max(1, subjectRect.maxY - subjectRect.minY);
  const subjectCx = (subjectRect.minX + subjectRect.maxX) * 0.5;
  const subjectCy = (subjectRect.minY + subjectRect.maxY) * 0.5;

  // Local neighborhood margin covers nearby geometry, diagonal edges, and equal-spacing neighbors.
  const localMargin = Math.max(releaseTol + 36, Math.min(340, Math.max(subjectW, subjectH) * 2 + 160));
  const corridorSpan = Math.min(1400, Math.max(artboard.width, artboard.height, 800));

  if (spatialIndex && nodeById) {
    const localIds = spatialIndex.querySnapCandidates(subjectRect, localMargin, excludedIds);
    const verticalCorridorIds = spatialIndex.querySnapCandidates(
      {
        minX: subjectRect.minX,
        maxX: subjectRect.maxX,
        minY: subjectRect.minY - corridorSpan,
        maxY: subjectRect.maxY + corridorSpan,
      },
      releaseTol + 4,
      excludedIds,
    );
    const horizontalCorridorIds = spatialIndex.querySnapCandidates(
      {
        minX: subjectRect.minX - corridorSpan,
        maxX: subjectRect.maxX + corridorSpan,
        minY: subjectRect.minY,
        maxY: subjectRect.maxY,
      },
      releaseTol + 4,
      excludedIds,
    );

    const localSeen = new Set<string>();
    const localNodes: DesignNode[] = [];
    for (let i = 0; i < localIds.length; i += 1) {
      const id = localIds[i];
      if (localSeen.has(id) || excludedIds.has(id)) continue;
      const node = nodeById.get(id);
      if (!node || !isNodeVisibleForSnap(node, layerStates) || !isInScope(node)) continue;
      localSeen.add(id);
      localNodes.push(node);
    }

    if (parentContainerId && parentContainerId !== '__artboard__' && !localSeen.has(parentContainerId) && !excludedIds.has(parentContainerId)) {
      const parentNode = nodeById.get(parentContainerId);
      if (parentNode && isNodeVisibleForSnap(parentNode, layerStates)) {
        localSeen.add(parentContainerId);
        localNodes.push(parentNode);
      }
    }

    // Bound local candidates in pathological densely-stacked scenes by keeping nearest nodes deterministically.
    let boundedLocal = localNodes;
    if (localNodes.length > MAX_LOCAL_CANDIDATES) {
      boundedLocal = [...localNodes]
        .sort((a, b) => {
          const da = distSqToRectCenter(a, subjectCx, subjectCy, nodeById);
          const db = distSqToRectCenter(b, subjectCx, subjectCy, nodeById);
          return da - db || a.id.localeCompare(b.id);
        })
        .slice(0, MAX_LOCAL_CANDIDATES);
    }

    const axialSeen = new Set<string>(boundedLocal.map((n) => n.id));
    const axialExtras: DesignNode[] = [];
    const addCorridorIds = (ids: readonly string[]) => {
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i];
        if (axialSeen.has(id) || excludedIds.has(id)) continue;
        const node = nodeById.get(id);
        if (!node || !isNodeVisibleForSnap(node, layerStates) || !isInScope(node)) continue;
        axialSeen.add(id);
        axialExtras.push(node);
      }
    };
    addCorridorIds(verticalCorridorIds);
    addCorridorIds(horizontalCorridorIds);

    let boundedExtras = axialExtras;
    if (axialExtras.length > MAX_CORRIDOR_CANDIDATES) {
      boundedExtras = [...axialExtras]
        .sort((a, b) => {
          const da = distSqToRectCenter(a, subjectCx, subjectCy, nodeById);
          const db = distSqToRectCenter(b, subjectCx, subjectCy, nodeById);
          return da - db || a.id.localeCompare(b.id);
        })
        .slice(0, MAX_CORRIDOR_CANDIDATES);
    }

    const axialNodes = boundedExtras.length > 0 ? [...boundedLocal, ...boundedExtras] : boundedLocal;
    const elapsed = collectMetrics ? nowMs() - t0 : 0;
    return {
      localNodes: boundedLocal,
      axialNodes,
      totalInspected: axialNodes.length,
      spatialQueryMs: elapsed,
      usedSpatialIndex: true,
    };
  }

  // Fallback path when called without a spatial index (e.g. legacy direct calls).
  const pool = otherNodes ?? (nodeById ? Array.from(nodeById.values()) : []);
  const filtered: DesignNode[] = [];
  for (let i = 0; i < pool.length; i += 1) {
    const node = pool[i];
    if (excludedIds.has(node.id)) continue;
    if (!isNodeVisibleForSnap(node, layerStates) || !isInScope(node)) continue;
    filtered.push(node);
  }
  const elapsed = collectMetrics ? nowMs() - t0 : 0;
  return {
    localNodes: filtered,
    axialNodes: filtered,
    totalInspected: filtered.length,
    spatialQueryMs: elapsed,
    usedSpatialIndex: false,
  };
}
