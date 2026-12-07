import {
  getEffectiveLayerStates,
  getLayerDescendantIds,
  moveLayers,
  type LayerDropPosition,
} from '../../core/document/layers';
import { classifyNodeChange } from '../../core/document/nodeChanges';
import { resolveNodeWithTokens } from '../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  LayoutMode,
} from '../../core/document/types';
import { applyAutoLayoutToNodes } from './autoLayout';
import {
  applySolvedGeometryToNode,
  detectManualTextContentOverflow,
  normalizeChildForFlex,
  normalizeChildForFreeform,
  normalizeChildForGrid,
  type ManualTextContentOverflow,
} from './childNormalization';

export interface LayerMoveTransactionPlan {
  readonly moved: boolean;
  readonly blocked?: boolean;
  readonly blockReason?: string | null;
  readonly rootIds: readonly string[];
  readonly sourceContainerIds: readonly string[];
  readonly targetContainerId: string | undefined;
  readonly nextNodes: DesignNode[];
  readonly updatedNodes: DesignNode[];
  readonly overflowIssues: readonly ManualTextContentOverflow[];
}

export function formatManualTextOverflowNotice(
  issues: readonly ManualTextContentOverflow[],
): string | null {
  if (issues.length === 0) return null;
  const first = issues[0];
  const label =
    issues.length === 1
      ? `"${first.nodeName}" (${Math.round(first.manualWidth)}×${Math.round(first.manualHeight)}px)`
      : `${issues.length} text layers`;
  const contentLabel = `${Math.round(first.contentWidth)}×${Math.round(first.contentHeight)}px`;
  return `Cannot move ${label} into "${first.containerName}": manual fixed size exceeds available content area (${contentLabel}). Operation blocked to preserve manual size and container clipping.`;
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
 * detects manual text overflow against Flex content areas without mutating container clipping,
 * blocks unsafe manual fixed-size reparenting, and solves Auto-Layout across both source and
 * target containers so callers can commit `[layer.move / layer.move-many, node.update-many]`
 * in ONE atomic Native Command transaction.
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
      blocked: false,
      blockReason: null,
      rootIds: [],
      sourceContainerIds: [],
      targetContainerId: undefined,
      nextNodes: [...nodes],
      updatedNodes: [],
      overflowIssues: [],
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
      blocked: false,
      blockReason: null,
      rootIds,
      sourceContainerIds: [],
      targetContainerId: undefined,
      nextNodes: [...nodes],
      updatedNodes: [],
      overflowIssues: [],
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
      blocked: false,
      blockReason: null,
      rootIds,
      sourceContainerIds,
      targetContainerId,
      nextNodes: reordered,
      updatedNodes: [],
      overflowIssues: [],
    };
  }

  // Solve pre-move Auto-Layout so any layer reparented out of a Flex/Grid container
  // retains its exact pre-move visual coordinates and dimensions, and nested target
  // Flex containers have accurate pre-move solved dimensions.
  const solvedBefore =
    sourceHasAutoLayout || targetHasAutoLayout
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

  const targetParentRaw = targetContainerId
    ? solvedBeforeById.get(targetContainerId) ?? beforeById.get(targetContainerId)
    : undefined;
  const resolvedTargetParent =
    targetParentRaw && tokens && targetParentRaw.tokenBindings
      ? resolveNodeWithTokens(targetParentRaw, tokens)
      : targetParentRaw;
  const targetMode: LayoutMode = resolvedTargetParent?.layout?.mode ?? 'none';
  const targetInnerWidth = resolvedTargetParent
    ? Math.max(
        1,
        resolvedTargetParent.width -
          (resolvedTargetParent.layout?.padding.left ?? 0) -
          (resolvedTargetParent.layout?.padding.right ?? 0),
      )
    : undefined;
  const targetInnerHeight = resolvedTargetParent
    ? Math.max(
        1,
        resolvedTargetParent.height -
          (resolvedTargetParent.layout?.padding.top ?? 0) -
          (resolvedTargetParent.layout?.padding.bottom ?? 0),
      )
    : undefined;

  // Compute remaining main-axis content width in a horizontal nowrap Flex container
  // after accounting for existing in-flow siblings and main-axis gaps.
  let targetAvailableRowWidth = targetInnerWidth;
  if (
    resolvedTargetParent &&
    targetMode === 'flex' &&
    targetInnerWidth !== undefined &&
    resolvedTargetParent.layout &&
    (resolvedTargetParent.layout.direction === 'row' ||
      resolvedTargetParent.layout.direction === 'row-reverse') &&
    resolvedTargetParent.layout.wrap !== 'wrap' &&
    (resolvedTargetParent.layoutChild?.widthMode ?? 'fixed') !== 'hug'
  ) {
    const existingInFlow = solvedBefore.filter(
      (child) =>
        child.parentId === targetContainerId &&
        !rootIdSet.has(child.id) &&
        child.visible &&
        child.onCanvas !== false &&
        child.layoutChild?.position !== 'absolute' &&
        child.layoutChild?.position !== 'fixed',
    );
    if (existingInFlow.length > 0) {
      const mainGap = Math.max(
        0,
        resolvedTargetParent.layout.columnGap ?? resolvedTargetParent.layout.gap,
      );
      const committedSiblingsW = existingInFlow.reduce((sum, child) => {
        const wMode = child.layoutChild?.widthMode ?? 'fixed';
        if (wMode === 'fill' || (child.type === 'text' && wMode === 'hug')) {
          return sum + Math.max(1, child.layoutChild?.minWidth ?? 1);
        }
        return sum + child.width;
      }, 0);
      const committedGapsW = existingInFlow.length * mainGap;
      targetAvailableRowWidth = Math.max(
        0,
        targetInnerWidth - committedSiblingsW - committedGapsW,
      );
    }
  }

  const overflowIssues: ManualTextContentOverflow[] = [];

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
        const resolvedCandidate =
          baseCandidate.type === 'text' && tokens && baseCandidate.tokenBindings
            ? resolveNodeWithTokens(baseCandidate, tokens)
            : baseCandidate;
        const measureStyleOverride =
          resolvedCandidate.type === 'text' ? resolvedCandidate.style : undefined;
        const isTargetWidthHug = resolvedTargetParent?.layoutChild?.widthMode === 'hug';
        const hugMaxInnerWidth =
          isTargetWidthHug && resolvedTargetParent?.layoutChild?.maxWidth !== undefined
            ? Math.max(
                1,
                resolvedTargetParent.layoutChild.maxWidth -
                  (resolvedTargetParent.layout?.padding.left ?? 0) -
                  (resolvedTargetParent.layout?.padding.right ?? 0),
              )
            : undefined;
        const effectiveMeasureWidth = isTargetWidthHug
          ? hugMaxInnerWidth
          : targetAvailableRowWidth !== undefined && targetAvailableRowWidth > 0
            ? targetAvailableRowWidth
            : targetInnerWidth;
        const normalized = normalizeChildForFlex(baseCandidate, {
          fromDifferentParent,
          previousParentMode: oldMode,
          maxMeasureWidth: effectiveMeasureWidth,
          measureStyleOverride,
        });
        if (
          fromDifferentParent &&
          resolvedTargetParent &&
          targetInnerWidth !== undefined &&
          targetInnerHeight !== undefined
        ) {
          const checkWidth =
            targetAvailableRowWidth !== undefined ? targetAvailableRowWidth : targetInnerWidth;
          const overflow = detectManualTextContentOverflow(
            normalized,
            resolvedTargetParent,
            checkWidth,
            targetInnerHeight,
          );
          if (overflow) {
            overflowIssues.push(overflow);
          }
        }
        return normalized;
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

  // If any manually-sized text child cannot fit inside the target Flex container's available
  // content area, block the unsafe reparenting transaction cleanly instead of silently shrinking
  // the text, forcing it to Hug, clipping it, or disabling container clipping.
  if (overflowIssues.length > 0) {
    const blockReason = formatManualTextOverflowNotice(overflowIssues);
    return {
      moved: false,
      blocked: true,
      blockReason,
      rootIds,
      sourceContainerIds,
      targetContainerId,
      nextNodes: [...nodes],
      updatedNodes: [],
      overflowIssues,
    };
  }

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
    blocked: false,
    blockReason: null,
    rootIds,
    sourceContainerIds,
    targetContainerId,
    nextNodes: finalNodes,
    updatedNodes,
    overflowIssues,
  };
}
