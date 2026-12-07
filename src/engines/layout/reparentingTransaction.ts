import {
  getEffectiveLayerStates,
  getLayerDescendantIds,
  moveLayers,
  type LayerDropPosition,
} from '../../core/document/layers';
import { classifyNodeChange } from '../../core/document/nodeChanges';
import type {
  DesignNode,
  DesignTokenCollection,
  LayoutMode,
} from '../../core/document/types';
import { applyAutoLayoutToNodes } from './autoLayout';
import {
  applySolvedGeometryToNode,
  normalizeChildForFlex,
  normalizeChildForFreeform,
  normalizeChildForGrid,
} from './childNormalization';

export interface LayerMoveTransactionPlan {
  readonly moved: boolean;
  readonly rootIds: readonly string[];
  readonly sourceContainerIds: readonly string[];
  readonly targetContainerId: string | undefined;
  readonly nextNodes: DesignNode[];
  readonly updatedNodes: DesignNode[];
}

function getValidParentId(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): string | undefined {
  const pid = node.parentId;
  return pid && pid !== node.id && nodeById.has(pid) ? pid : undefined;
}

function hasAutoLayoutInAncestry(
  startId: string | undefined,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  let cursorId = startId;
  const visited = new Set<string>();
  while (cursorId && !visited.has(cursorId)) {
    visited.add(cursorId);
    const node = nodeById.get(cursorId);
    if (!node) break;
    if (node.layout && node.layout.mode !== 'none') {
      return true;
    }
    cursorId = getValidParentId(node, nodeById);
  }
  return false;
}

/**
 * Pure deterministic planner for layer reorder and reparenting operations.
 * Computes the reordered layer hierarchy, normalizes children entering Flex/Grid/Freeform
 * containers, preserves visual coordinates for layers leaving Auto-Layout containers,
 * and solves Auto-Layout across both source and target containers so callers can commit
 * `[layer.move / layer.move-many, node.update-many]` in ONE atomic Native Command transaction.
 */
export function planLayerMoveTransaction(
  nodes: readonly DesignNode[],
  nodeIds: readonly string[],
  targetId: string,
  position: LayerDropPosition,
  tokens?: DesignTokenCollection,
): LayerMoveTransactionPlan {
  const beforeById = new Map(nodes.map((node) => [node.id, node]));
  const selected = new Set(nodeIds.filter((id) => beforeById.has(id)));
  const target = beforeById.get(targetId);

  if (selected.size === 0 || !target) {
    return {
      moved: false,
      rootIds: [],
      sourceContainerIds: [],
      targetContainerId: undefined,
      nextNodes: [...nodes],
      updatedNodes: [],
    };
  }

  const rootIds: string[] = [];
  for (const id of selected) {
    const node = beforeById.get(id)!;
    let parentId = getValidParentId(node, beforeById);
    const visited = new Set<string>();
    let hasSelectedAncestor = false;
    while (parentId && !visited.has(parentId)) {
      if (selected.has(parentId)) {
        hasSelectedAncestor = true;
        break;
      }
      visited.add(parentId);
      const parent = beforeById.get(parentId);
      parentId = parent ? getValidParentId(parent, beforeById) : undefined;
    }
    if (!hasSelectedAncestor) {
      rootIds.push(id);
    }
  }

  const reordered = moveLayers([...nodes], nodeIds, targetId, position);
  const didOrderOrParentChange =
    reordered !== nodes &&
    reordered.some(
      (node, idx) =>
        node.id !== nodes[idx]?.id || node.parentId !== nodes[idx]?.parentId,
    );

  if (!didOrderOrParentChange) {
    return {
      moved: false,
      rootIds,
      sourceContainerIds: [],
      targetContainerId: undefined,
      nextNodes: [...nodes],
      updatedNodes: [],
    };
  }

  const targetContainerId =
    position === 'inside' ? targetId : getValidParentId(target, beforeById);

  const sourceContainerIdSet = new Set<string>();
  for (const rootId of rootIds) {
    const beforeNode = beforeById.get(rootId);
    const oldParentId = beforeNode ? getValidParentId(beforeNode, beforeById) : undefined;
    if (oldParentId) {
      sourceContainerIdSet.add(oldParentId);
    }
  }
  const sourceContainerIds = [...sourceContainerIdSet];

  const sourceHasAutoLayout = sourceContainerIds.some((id) =>
    hasAutoLayoutInAncestry(id, beforeById),
  );
  const targetHasAutoLayout = hasAutoLayoutInAncestry(targetContainerId, beforeById);
  const movedRootHasAutoLayout = rootIds.some((id) => {
    const node = beforeById.get(id);
    return Boolean(node?.layout && node.layout.mode !== 'none');
  });

  if (!sourceHasAutoLayout && !targetHasAutoLayout && !movedRootHasAutoLayout) {
    return {
      moved: true,
      rootIds,
      sourceContainerIds,
      targetContainerId,
      nextNodes: reordered,
      updatedNodes: [],
    };
  }

  // Solve pre-move Auto-Layout so any layer reparented out of a Flex/Grid container
  // retains its exact pre-move visual coordinates and dimensions.
  const solvedBefore = sourceHasAutoLayout
    ? applyAutoLayoutToNodes(nodes, undefined, tokens)
    : [...nodes];
  const solvedBeforeById = new Map(solvedBefore.map((node) => [node.id, node]));

  const rootIdSet = new Set(rootIds);
  const movedSubtreeIds = new Set<string>(rootIds);
  const rootsLeavingAutoLayout = new Set<string>();

  for (const rootId of rootIds) {
    const descendants = getLayerDescendantIds(nodes, rootId);
    descendants.forEach((descId) => movedSubtreeIds.add(descId));
    const beforeNode = beforeById.get(rootId);
    const oldParentId = beforeNode ? getValidParentId(beforeNode, beforeById) : undefined;
    if (oldParentId && hasAutoLayoutInAncestry(oldParentId, beforeById)) {
      rootsLeavingAutoLayout.add(rootId);
      descendants.forEach((descId) => rootsLeavingAutoLayout.add(descId));
    }
  }

  const targetParent = targetContainerId ? beforeById.get(targetContainerId) : undefined;
  const targetMode: LayoutMode = targetParent?.layout?.mode ?? 'none';
  const targetInnerWidth = targetParent
    ? Math.max(
        1,
        targetParent.width -
          (targetParent.layout?.padding.left ?? 0) -
          (targetParent.layout?.padding.right ?? 0),
      )
    : undefined;

  const normalizedNodes: DesignNode[] = reordered.map((node) => {
    if (rootIdSet.has(node.id)) {
      const beforeNode = beforeById.get(node.id)!;
      const oldParentId = getValidParentId(beforeNode, beforeById);
      const oldParent = oldParentId ? beforeById.get(oldParentId) : undefined;
      const oldMode: LayoutMode = oldParent?.layout?.mode ?? 'none';
      const fromDifferentParent = oldParentId !== targetContainerId;
      const solvedVisual = solvedBeforeById.get(node.id) ?? beforeNode;

      const baseCandidate = applySolvedGeometryToNode(
        node,
        solvedVisual.x,
        solvedVisual.y,
        solvedVisual.width,
        solvedVisual.height,
      );

      if (targetMode === 'flex') {
        return normalizeChildForFlex(baseCandidate, {
          fromDifferentParent,
          previousParentMode: oldMode,
          maxMeasureWidth: targetInnerWidth,
        });
      }
      if (targetMode === 'grid') {
        return normalizeChildForGrid(baseCandidate, {
          fromDifferentParent,
          previousParentMode: oldMode,
        });
      }
      if (fromDifferentParent && oldMode !== 'none') {
        return normalizeChildForFreeform(baseCandidate, solvedVisual);
      }
      return baseCandidate;
    }

    if (rootsLeavingAutoLayout.has(node.id)) {
      const solvedVisual = solvedBeforeById.get(node.id);
      if (solvedVisual) {
        return applySolvedGeometryToNode(
          node,
          solvedVisual.x,
          solvedVisual.y,
          solvedVisual.width,
          solvedVisual.height,
        );
      }
    }

    return node;
  });

  // Solve Auto-Layout across all containers (both source containers that lost children
  // and target containers that gained or reordered children).
  const solvedAfter = applyAutoLayoutToNodes(normalizedNodes, undefined, tokens);
  const normalizedById = new Map(normalizedNodes.map((n) => [n.id, n]));
  const finalNodes = solvedAfter.map((node) => {
    const norm = normalizedById.get(node.id);
    if (norm && norm.layoutChild !== node.layoutChild) {
      return {
        ...node,
        layoutChild: norm.layoutChild,
      };
    }
    return node;
  });

  const reorderedById = new Map(reordered.map((n) => [n.id, n]));
  const effectiveStates = getEffectiveLayerStates(reordered);

  const updatedNodes = finalNodes.filter((node) => {
    const afterMoveOnly = reorderedById.get(node.id);
    if (!afterMoveOnly) return false;
    // Never include an unrelated locked layer in `node.update-many` so a locked
    // sibling cannot cause the Native Command Engine to reject the move transaction.
    if (effectiveStates.get(node.id)?.locked && !movedSubtreeIds.has(node.id)) {
      return false;
    }
    return classifyNodeChange(afterMoveOnly, node).hasAnyChange;
  });

  return {
    moved: true,
    rootIds,
    sourceContainerIds,
    targetContainerId,
    nextNodes: finalNodes,
    updatedNodes,
  };
}
