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
): Set<string> {
  const excluded = new Set<string>();
  if (explicitExclude) {
    for (const id of explicitExclude) excluded.add(id);
  }
  if (includeSelfAsTargets) return excluded;

  for (let i = 0; i < movingNodes.length; i += 1) {
    excluded.add(movingNodes[i].id);
  }

  // Expand all descendants of moving nodes so dragging a group/frame never self-snaps to its children.
  const sourcePool: Iterable<DesignNode> | null = allNodes
    ? allNodes
    : nodeById
      ? nodeById.values()
      : otherNodes ?? null;

  if (!sourcePool || excluded.size === 0) return excluded;

  // Build parent -> children adjacency only for nodes whose parentId might be relevant.
  // Single pass using ancestor chain walk when nodeById is available (O(N * depth), zero extra arrays).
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
      // Only check moving nodes' direct children via nodeById if we didn't get a list,
      // and for safety iterate nodeById only if small or if any moving node is a container/group.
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
): ContainerContext {
  const movingSet = new Set(movingNodes.map((n) => n.id));
  const roots = movingNodes.filter((n) => !n.parentId || !movingSet.has(n.parentId));
  const sharedParentId = roots.length > 0 && roots[0].parentId
    ? (roots.every((r) => r.parentId === roots[0].parentId) ? roots[0].parentId : null)
    : null;

  if (sharedParentId && !excludedIds.has(sharedParentId)) {
    const parent = nodeById?.get(sharedParentId) ?? otherNodes?.find((n) => n.id === sharedParentId);
    if (parent && parent.onCanvas !== false) {
      const outerBounds = getNodeWorldGeometry(parent).worldBounds;
      const pad = parent.layout?.padding;
      const padLeft = Math.max(0, pad?.left ?? 0);
      const padRight = Math.max(0, pad?.right ?? 0);
      const padTop = Math.max(0, pad?.top ?? 0);
      const padBottom = Math.max(0, pad?.bottom ?? 0);
      const hasExplicitPadding = padLeft > 0 || padRight > 0 || padTop > 0 || padBottom > 0;
      const contentWidth = Math.max(0, outerBounds.width - padLeft - padRight);
      const contentHeight = Math.max(0, outerBounds.height - padTop - padBottom);
      return {
        id: parent.id,
        outerBounds,
        contentBounds: {
          x: outerBounds.x + padLeft,
          y: outerBounds.y + padTop,
          width: contentWidth,
          height: contentHeight,
        },
        hasExplicitPadding,
        isArtboard: false,
      };
    }
  }

  return {
    id: '__artboard__',
    outerBounds: artboard,
    contentBounds: artboard,
    hasExplicitPadding: false,
    isArtboard: true,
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

function distSqToRectCenter(node: DesignNode, cx: number, cy: number): number {
  const ncx = node.x + node.width * 0.5;
  const ncy = node.y + node.height * 0.5;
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
): CandidateQueryResult {
  const t0 = collectMetrics ? nowMs() : 0;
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
      if (!node || !isNodeVisibleForSnap(node, layerStates)) continue;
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
          const da = distSqToRectCenter(a, subjectCx, subjectCy);
          const db = distSqToRectCenter(b, subjectCx, subjectCy);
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
        if (!node || !isNodeVisibleForSnap(node, layerStates)) continue;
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
          const da = distSqToRectCenter(a, subjectCx, subjectCy);
          const db = distSqToRectCenter(b, subjectCx, subjectCy);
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
    if (!isNodeVisibleForSnap(node, layerStates)) continue;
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
