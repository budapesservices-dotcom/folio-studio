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
  FrameNode,
  LayoutMode,
} from '../../core/document/types';
import { applyAutoLayoutToNodes } from './autoLayout';
import { structureFrameDrop } from './autoConstruct/flexDropStructuring';
import {
  DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
  type AutoLayoutConstructionReplacementPayload,
} from './autoConstruct/types';
import {
  applySolvedGeometryToNode,
  detectManualTextContentOverflow,
  doesContainerClipOverflow,
  isOutOfFlowPosition,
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
  readonly synthesizedFrames?: readonly FrameNode[];
  readonly replacementPayload?: AutoLayoutConstructionReplacementPayload;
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

  const isDropInsideFreeformFrame =
    position === 'inside' &&
    target.type === 'frame' &&
    (!target.layout || target.layout.mode === 'none');
  const shouldRebuildAlreadyParentedFreeformFrame =
    !didOrderOrParentChange &&
    isDropInsideFreeformFrame &&
    rootIds.length >= 2 &&
    rootIds.every((id) => beforeById.get(id)?.parentId === target.id) &&
    nodes.filter(
      (node) =>
        node.parentId === target.id &&
        node.visible &&
        node.onCanvas !== false,
    ).length >= 2;

  // Re-dropping a multi-selection that is already inside the same Freeform Frame is
  // an explicit request to re-run structure inference. This also lets older .flop
  // files recover when a previous conversion was blocked by a visual-inspection bug.
  if (!didOrderOrParentChange && !shouldRebuildAlreadyParentedFreeformFrame) {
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
  if (
    !sourceHasAutoLayout &&
    !targetHasAutoLayout &&
    !movedRootHasAutoLayout &&
    !isDropInsideFreeformFrame
  ) {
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
    sourceHasAutoLayout ||
    targetHasAutoLayout ||
    movedRootHasAutoLayout ||
    isDropInsideFreeformFrame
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
  // after accounting for existing in-flow siblings, their minimum widths, and all main-axis gaps.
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
        !isOutOfFlowPosition(child.layoutChild?.position),
    );
    const movingInFlowCount = rootIds.filter((id) => {
      const node = beforeById.get(id);
      return Boolean(
        node &&
          node.visible &&
          node.onCanvas !== false &&
          !isOutOfFlowPosition(node.layoutChild?.position),
      );
    }).length;
    if (existingInFlow.length > 0 || movingInFlowCount > 1) {
      const mainGap = Math.max(
        0,
        resolvedTargetParent.layout.columnGap ?? resolvedTargetParent.layout.gap,
      );
      const committedSiblingsW = existingInFlow.reduce((sum, child) => {
        const cfg = child.layoutChild;
        const wMode = cfg?.widthMode ?? 'fixed';
        if (wMode === 'fill') {
          const minW = Math.max(1, cfg?.minWidth ?? 1);
          const boundedMin =
            cfg?.maxWidth !== undefined && Number.isFinite(cfg.maxWidth)
              ? Math.min(minW, cfg.maxWidth)
              : minW;
          return sum + boundedMin;
        }
        if (child.type === 'text' && wMode === 'hug') {
          const explicitMinW =
            cfg?.minWidth !== undefined && Number.isFinite(cfg.minWidth) && cfg.minWidth > 0
              ? cfg.maxWidth !== undefined && Number.isFinite(cfg.maxWidth)
                ? Math.min(cfg.minWidth, cfg.maxWidth)
                : cfg.minWidth
              : 0;
          const fontSize = child.style.fontSize || 16;
          const floorW =
            child.style.textWrap === 'nowrap'
              ? child.width
              : Math.min(child.width, Math.max(explicitMinW, Math.ceil(fontSize * 1.5)));
          return sum + Math.max(explicitMinW, floorW);
        }
        return sum + child.width;
      }, 0);
      const totalItemsOnLine = existingInFlow.length + movingInFlowCount;
      const committedGapsW = Math.max(0, totalItemsOnLine - 1) * mainGap;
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

  // Freeform-to-Structured Layout Engine Trigger (Layer Panel Drag-and-Drop into Frame):
  // Runs both when dropping `inside` a Freeform Frame (`mode: 'none'`, analyzing ALL visible
  // children to infer Stack Row/Column, Grid, or Recursive Child Frames) AND when dropping into
  // an already-active Flex Frame. Never triggers for GroupNode targets or `before`/`after` Freeform drops.
  let workingNormalizedNodes = normalizedNodes;
  let synthesizedFrames: FrameNode[] = [];
  let requiresAtomicReplace = false;
  let structuredTopLevelIds: string[] = [];
  const synthesizedTopLevelIds = new Set<string>();

  const shouldStructureDrop =
    Boolean(targetContainerId && resolvedTargetParent && targetInnerWidth !== undefined && targetInnerHeight !== undefined) &&
    ((targetMode === 'flex' && Boolean(resolvedTargetParent?.layout)) ||
      (targetMode === 'grid' && position === 'inside' && Boolean(resolvedTargetParent?.layout)) ||
      isDropInsideFreeformFrame);

  if (
    shouldStructureDrop &&
    targetContainerId &&
    resolvedTargetParent &&
    targetInnerWidth !== undefined &&
    targetInnerHeight !== undefined
  ) {
    const dropStructuring = structureFrameDrop({
      nodesAfterMove: normalizedNodes,
      beforeById,
      solvedBeforeById,
      rootIds,
      targetContainer: resolvedTargetParent,
      targetInnerWidth,
      targetInnerHeight,
      dropPosition: position,
      tokens,
      tolerancePx: DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
    });
    workingNormalizedNodes = dropStructuring.nodes;
    synthesizedFrames = dropStructuring.synthesizedFrames;
    requiresAtomicReplace = dropStructuring.requiresAtomicReplace;
    structuredTopLevelIds = dropStructuring.topLevelIds;
    for (const id of dropStructuring.topLevelIds) {
      synthesizedTopLevelIds.add(id);
    }
  }

  // Solve Auto-Layout across all containers (both source containers that lost children
  // and target containers that gained or reordered children).
  const solvedAfter = applyAutoLayoutToNodes(workingNormalizedNodes, undefined, tokens);
  const normalizedById = new Map(workingNormalizedNodes.map((n) => [n.id, n]));
  const finalNodes = solvedAfter.map((node) => {
    const norm = normalizedById.get(node.id);
    if (norm && (norm.layoutChild !== node.layoutChild || norm.layout !== node.layout)) {
      return {
        ...node,
        ...(norm.layout !== undefined ? { layout: norm.layout } : {}),
        ...(norm.layoutChild !== undefined ? { layoutChild: norm.layoutChild } : {}),
      };
    }
    return node;
  });

  // Post-solve Flex content-bounds verification: when one or more in-flow roots enter a
  // Flex container from outside, verify that the solved layout keeps every entering flow
  // child inside padded content bounds and does not push existing flow siblings further
  // past content bounds (unless the axis explicitly opts into scroll overflow).
  if (targetContainerId && targetMode === 'flex') {
    const enteringFlowRootIds = rootIds.filter((id) => {
      const beforeNode = beforeById.get(id);
      const oldParentId = beforeNode ? getValidParentId(beforeNode, beforeById) : undefined;
      if (oldParentId === targetContainerId) return false;
      const norm = normalizedById.get(id);
      if (!norm || !norm.visible || norm.onCanvas === false) return false;
      return !isOutOfFlowPosition(norm.layoutChild?.position);
    });

    if (enteringFlowRootIds.length > 0) {
      const enteringFlowSet = new Set<string>([
        ...enteringFlowRootIds,
        ...synthesizedTopLevelIds,
      ]);
      const finalById = new Map(finalNodes.map((n) => [n.id, n]));
      const solvedTargetRaw = finalById.get(targetContainerId);
      const resolvedSolvedTarget =
        solvedTargetRaw && tokens && solvedTargetRaw.tokenBindings
          ? resolveNodeWithTokens(solvedTargetRaw, tokens)
          : solvedTargetRaw;

      if (resolvedSolvedTarget?.layout?.mode === 'flex') {
        const padAfter = resolvedSolvedTarget.layout.padding;
        const contentLeftAfter = resolvedSolvedTarget.x + padAfter.left;
        const contentRightAfter =
          resolvedSolvedTarget.x + resolvedSolvedTarget.width - padAfter.right;
        const contentTopAfter = resolvedSolvedTarget.y + padAfter.top;
        const contentBottomAfter =
          resolvedSolvedTarget.y + resolvedSolvedTarget.height - padAfter.bottom;
        const contentWidthAfter = Math.max(1, contentRightAfter - contentLeftAfter);
        const contentHeightAfter = Math.max(1, contentBottomAfter - contentTopAfter);

        const overflowMode = resolvedSolvedTarget.layout.overflow;
        const allowsHorizontalScroll =
          overflowMode === 'scroll' || overflowMode === 'scroll-x' || overflowMode === 'auto';
        const allowsVerticalScroll =
          overflowMode === 'scroll' || overflowMode === 'scroll-y' || overflowMode === 'auto';

        const padBefore = resolvedTargetParent?.layout?.padding ?? padAfter;
        const contentLeftBefore = (resolvedTargetParent?.x ?? resolvedSolvedTarget.x) + padBefore.left;
        const contentRightBefore =
          (resolvedTargetParent?.x ?? resolvedSolvedTarget.x) +
          (resolvedTargetParent?.width ?? resolvedSolvedTarget.width) -
          padBefore.right;
        const contentTopBefore = (resolvedTargetParent?.y ?? resolvedSolvedTarget.y) + padBefore.top;
        const contentBottomBefore =
          (resolvedTargetParent?.y ?? resolvedSolvedTarget.y) +
          (resolvedTargetParent?.height ?? resolvedSolvedTarget.height) -
          padBefore.bottom;

        const postSolveOverflowIssues: ManualTextContentOverflow[] = [];
        const reportedIds = new Set<string>();
        const primaryEnteringNode =
          finalById.get(enteringFlowRootIds[0]) ?? beforeById.get(enteringFlowRootIds[0]);

        for (const child of finalNodes) {
          if (
            child.parentId !== targetContainerId ||
            !child.visible ||
            child.onCanvas === false ||
            isOutOfFlowPosition(child.layoutChild?.position)
          ) {
            continue;
          }

          const isEntering = enteringFlowSet.has(child.id);
          const hOverflowAfter = allowsHorizontalScroll
            ? 0
            : Math.max(0, child.x + child.width - contentRightAfter, contentLeftAfter - child.x);
          const vOverflowAfter = allowsVerticalScroll
            ? 0
            : Math.max(0, child.y + child.height - contentBottomAfter, contentTopAfter - child.y);

          let overflowsWidth = false;
          let overflowsHeight = false;

          if (isEntering) {
            overflowsWidth = hOverflowAfter > 0.5;
            overflowsHeight = vOverflowAfter > 0.5;
          } else {
            const prevChild = solvedBeforeById.get(child.id);
            const hOverflowBefore =
              prevChild && !allowsHorizontalScroll
                ? Math.max(
                    0,
                    prevChild.x + prevChild.width - contentRightBefore,
                    contentLeftBefore - prevChild.x,
                  )
                : 0;
            const vOverflowBefore =
              prevChild && !allowsVerticalScroll
                ? Math.max(
                    0,
                    prevChild.y + prevChild.height - contentBottomBefore,
                    contentTopBefore - prevChild.y,
                  )
                : 0;
            overflowsWidth = hOverflowAfter > 0.5 && hOverflowAfter > hOverflowBefore + 0.5;
            overflowsHeight = vOverflowAfter > 0.5 && vOverflowAfter > vOverflowBefore + 0.5;
          }

          if (!overflowsWidth && !overflowsHeight) continue;

          const reportNode = isEntering ? child : (primaryEnteringNode ?? child);
          if (reportedIds.has(reportNode.id)) continue;
          reportedIds.add(reportNode.id);

          postSolveOverflowIssues.push({
            nodeId: reportNode.id,
            nodeName: reportNode.name,
            containerId: resolvedSolvedTarget.id,
            containerName: resolvedSolvedTarget.name,
            manualWidth: Math.round(reportNode.width * 100) / 100,
            manualHeight: Math.round(reportNode.height * 100) / 100,
            contentWidth: Math.round(contentWidthAfter * 100) / 100,
            contentHeight: Math.round(contentHeightAfter * 100) / 100,
            overflowsWidth,
            overflowsHeight,
            containerClipsOverflow: doesContainerClipOverflow(resolvedSolvedTarget),
          });
        }

        if (postSolveOverflowIssues.length > 0) {
          const blockReason = formatManualTextOverflowNotice(postSolveOverflowIssues);
          return {
            moved: false,
            blocked: true,
            blockReason,
            rootIds,
            sourceContainerIds,
            targetContainerId,
            nextNodes: [...nodes],
            updatedNodes: [],
            overflowIssues: postSolveOverflowIssues,
          };
        }
      }
    }
  }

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

  // When structural reparenting synthesized wrapper Frame(s), converted a Freeform subtree
  // container into active Flex/Grid, or reordered entering roots into visual sequence, build
  // ONE atomic `node.replace-many` payload covering the outermost affected target ancestor,
  // moved subtrees, and any changed source container subtrees in canonical paint order.
  let replacementPayload: AutoLayoutConstructionReplacementPayload | undefined;
  let finalSynthesizedFrames: FrameNode[] | undefined;
  if ((synthesizedFrames.length > 0 || requiresAtomicReplace) && targetContainerId) {
    const finalById = new Map(finalNodes.map((n) => [n.id, n]));
    if (synthesizedFrames.length > 0) {
      finalSynthesizedFrames = synthesizedFrames
        .map((sf) => finalById.get(sf.id))
        .filter((n): n is FrameNode => n !== undefined && n.type === 'frame');
    }

    const findOutermostAncestorId = (startId: string): string => {
      let curr = startId;
      const seen = new Set<string>([curr]);
      while (true) {
        const node = beforeById.get(curr);
        const pid = node ? getValidParentId(node, beforeById) : undefined;
        if (!pid || seen.has(pid)) return curr;
        seen.add(pid);
        curr = pid;
      }
    };

    const removeIdSet = new Set<string>([...movedSubtreeIds]);
    const targetTopAncestor = findOutermostAncestorId(targetContainerId);
    removeIdSet.add(targetTopAncestor);
    getLayerDescendantIds(nodes, targetTopAncestor).forEach((descId) => removeIdSet.add(descId));

    for (const srcId of sourceContainerIds) {
      const srcTop = findOutermostAncestorId(srcId);
      if (!removeIdSet.has(srcTop)) {
        const srcSubtree = new Set<string>([srcTop, ...getLayerDescendantIds(nodes, srcTop)]);
        const srcChanged = [...srcSubtree].some((id) => {
          const prev = beforeById.get(id);
          const next = finalById.get(id);
          return prev !== undefined && next !== undefined && classifyNodeChange(prev, next).hasAnyChange;
        });
        if (srcChanged) {
          srcSubtree.forEach((id) => removeIdSet.add(id));
        }
      }
    }

    const synthIdSet = new Set(synthesizedFrames.map((sf) => sf.id));
    const insertNodes = finalNodes.filter(
      (n) => removeIdSet.has(n.id) || synthIdSet.has(n.id),
    );
    const selectIds =
      structuredTopLevelIds.length > 0 ? [...structuredTopLevelIds] : [...rootIds];
    replacementPayload = {
      removeIds: [...removeIdSet],
      insertNodes,
      selectIds,
    };
  }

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
    ...(finalSynthesizedFrames ? { synthesizedFrames: finalSynthesizedFrames } : {}),
    ...(replacementPayload ? { replacementPayload } : {}),
  };
}
