import { resolveNodeWithTokens } from '../../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  FrameNode,
  LayoutAlignItems,
  LayoutMode,
  NodeLayoutChildConfig,
  NodeLayoutConfig,
  NodePadding,
} from '../../../core/document/types';
import { applyAutoLayoutToNodes } from '../autoLayout';
import {
  applySolvedGeometryToNode,
  isOutOfFlowPosition,
  normalizeChildForFlex,
  normalizeChildForGrid,
} from '../childNormalization';
import { computeBoundsUnion, inferSpatialLayoutTree } from './structureInference';
import {
  attachExistingDescendants,
  materializeInferredChildren,
} from './treeMaterializer';
import type { AutoLayoutBounds, InferredLayoutNode } from './types';
import { inspectAutoLayoutConstruction } from './visualInspector';

export interface FlexDropStructuringInput {
  /** Post-`moveLayers` document array where moved roots are already placed in target slot. */
  readonly nodesAfterMove: readonly DesignNode[];
  /** Original pre-move document map by ID. */
  readonly beforeById: ReadonlyMap<string, DesignNode>;
  /** Pre-move solved visual geometry map by ID (source of truth for spatial analysis). */
  readonly solvedBeforeById: ReadonlyMap<string, DesignNode>;
  /** Distinct root IDs moved in this drop transaction. */
  readonly rootIds: readonly string[];
  /** Resolved target Flex container receiving the dropped layers. */
  readonly targetContainer: DesignNode;
  /** Target Flex inner content width (after target padding). */
  readonly targetInnerWidth: number;
  /** Target Flex inner content height (after target padding). */
  readonly targetInnerHeight: number;
  /** Optional Design Tokens for token-bound text measurement & solving. */
  readonly tokens?: DesignTokenCollection;
  /** Visual preservation tolerance in pixels for inferred structures (default: 4). */
  readonly tolerancePx?: number;
}

export interface FlexDropStructuringResult {
  readonly nodes: DesignNode[];
  readonly synthesizedFrames: FrameNode[];
  readonly topLevelIds: string[];
  readonly convertedSubtreeIds: string[];
  readonly requiresAtomicReplace: boolean;
}

function getValidParentId(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): string | undefined {
  const pid = node.parentId;
  return pid && pid !== node.id && nodeById.has(pid) ? pid : undefined;
}

function toActualVisualNode(
  node: DesignNode,
  solvedBeforeById: ReadonlyMap<string, DesignNode>,
): DesignNode {
  const solved = solvedBeforeById.get(node.id);
  if (!solved) return node;
  return applySolvedGeometryToNode(node, solved.x, solved.y, solved.width, solved.height);
}

/**
 * Normalizes a leaf node entering a Flex container without ever shrinking
 * manual text dimensions or mutating typography/visual styles beyond tolerance.
 */
function safelyNormalizeLeafForFlex(
  node: DesignNode,
  maxMeasureWidth: number,
  tolerancePx: number,
  tokens?: DesignTokenCollection,
): DesignNode {
  if (node.type !== 'text') {
    return normalizeChildForFlex(node, {
      fromDifferentParent: true,
      previousParentMode: 'none',
      maxMeasureWidth,
    });
  }
  const resolved = tokens && node.tokenBindings ? resolveNodeWithTokens(node, tokens) : node;
  const normalized = normalizeChildForFlex(node, {
    fromDifferentParent: true,
    previousParentMode: 'none',
    maxMeasureWidth,
    measureStyleOverride: resolved.type === 'text' ? resolved.style : undefined,
  });
  const sizeDelta = Math.max(
    Math.abs(normalized.width - node.width),
    Math.abs(normalized.height - node.height),
  );
  if (sizeDelta > tolerancePx) {
    return {
      ...node,
      layoutChild: {
        ...(normalized.layoutChild ?? {}),
        widthMode: 'fixed',
        heightMode: 'fixed',
      },
    };
  }
  return normalized;
}

function restoreLeafLayoutChild(
  leaf: Extract<InferredLayoutNode, { kind: 'leaf' }>,
  beforeById: ReadonlyMap<string, DesignNode>,
): Extract<InferredLayoutNode, { kind: 'leaf' }> {
  const before = beforeById.get(leaf.nodeId);
  if (!before) return leaf;
  const restored: DesignNode = { ...leaf.node };
  if (before.layoutChild !== undefined) {
    restored.layoutChild = before.layoutChild;
  } else {
    delete restored.layoutChild;
  }
  return { ...leaf, node: restored };
}

function restorePreMoveLayoutChild(
  tree: InferredLayoutNode,
  beforeById: ReadonlyMap<string, DesignNode>,
): InferredLayoutNode {
  if (tree.kind === 'leaf') {
    return restoreLeafLayoutChild(tree, beforeById);
  }
  if (tree.kind === 'overlay') {
    return {
      ...tree,
      children: tree.children.map((c) => restoreLeafLayoutChild(c, beforeById)),
    };
  }
  return {
    ...tree,
    children: tree.children.map((c) => restorePreMoveLayoutChild(c, beforeById)),
  };
}

/**
 * Applies safe Flex leaf normalization ONLY to leaves that will participate in Flex/Grid
 * flow, leaving leaves inside local Overlay or Freeform wrappers with their original pre-move
 * `layoutChild` configuration intact.
 */
function normalizeInferredTreeForFlex(
  tree: InferredLayoutNode,
  maxMeasureWidth: number,
  tolerancePx: number,
  beforeById: ReadonlyMap<string, DesignNode>,
  tokens?: DesignTokenCollection,
): InferredLayoutNode {
  if (tree.kind === 'leaf') {
    const norm = safelyNormalizeLeafForFlex(tree.node, maxMeasureWidth, tolerancePx, tokens);
    return {
      kind: 'leaf',
      nodeId: tree.nodeId,
      node: norm,
      bounds: { x: norm.x, y: norm.y, width: norm.width, height: norm.height },
    };
  }
  if (tree.kind === 'overlay' || tree.kind === 'freeform') {
    return restorePreMoveLayoutChild(tree, beforeById);
  }
  const nextChildren = tree.children.map((c) =>
    normalizeInferredTreeForFlex(c, maxMeasureWidth, tolerancePx, beforeById, tokens),
  );
  return {
    ...tree,
    bounds: computeBoundsUnion(nextChildren.map((c) => c.bounds)),
    children: nextChildren,
  };
}

function replaceBlockInNodeList(
  nodes: readonly DesignNode[],
  replacedIdSet: ReadonlySet<string>,
  descendantIdsToSkip: ReadonlySet<string>,
  replacement: readonly DesignNode[],
): DesignNode[] {
  let inserted = false;
  const next: DesignNode[] = [];
  for (const node of nodes) {
    if (descendantIdsToSkip.has(node.id)) continue;
    if (replacedIdSet.has(node.id)) {
      if (!inserted) {
        next.push(...replacement);
        inserted = true;
      }
      continue;
    }
    next.push(node);
  }
  if (!inserted) {
    next.push(...replacement);
  }
  return next;
}

function resolveSafeWrapperSizingModes(
  containerBefore: DesignNode,
  localSubtree: readonly DesignNode[],
  candidateWidthMode: 'hug' | 'fixed',
  candidateHeightMode: 'hug' | 'fixed',
  tokens?: DesignTokenCollection,
): { widthMode: 'hug' | 'fixed'; heightMode: 'hug' | 'fixed' } {
  const testNodes = localSubtree.map((n) =>
    n.id === containerBefore.id
      ? {
          ...n,
          layoutChild: {
            ...(n.layoutChild ?? {}),
            widthMode: candidateWidthMode,
            heightMode: candidateHeightMode,
          },
        }
      : n,
  );
  const solved = applyAutoLayoutToNodes(testNodes, containerBefore.id, tokens);
  const solvedContainer = solved.find((n) => n.id === containerBefore.id);
  if (!solvedContainer) {
    return { widthMode: 'fixed', heightMode: 'fixed' };
  }
  const widthStable = Math.abs(solvedContainer.width - containerBefore.width) <= 1;
  const heightStable = Math.abs(solvedContainer.height - containerBefore.height) <= 1;
  return {
    widthMode: candidateWidthMode === 'hug' && widthStable ? 'hug' : 'fixed',
    heightMode: candidateHeightMode === 'hug' && heightStable ? 'hug' : 'fixed',
  };
}

/**
 * Recursively analyzes a Freeform container (`GroupNode` or `FrameNode` without active
 * Flex/Grid layout) entering a Flex container. Converts clear Flex / Nested Flex / Grid
 * child arrangements into active Flex/Grid layouts with real Gap & Padding while preserving
 * visual geometry and keeping ambiguous/overlay containers safely as Freeform.
 */
function convertFreeformContainerSubtree(
  containerId: string,
  workingNodes: DesignNode[],
  beforeById: ReadonlyMap<string, DesignNode>,
  solvedBeforeById: ReadonlyMap<string, DesignNode>,
  existingIds: Set<string>,
  tokens: DesignTokenCollection | undefined,
  tolerancePx: number,
  outSynthesized: FrameNode[],
  outConvertedIds: string[],
): DesignNode[] {
  const containerRaw = workingNodes.find((n) => n.id === containerId);
  if (!containerRaw) return workingNodes;
  if (containerRaw.type !== 'group' && containerRaw.type !== 'frame') {
    return workingNodes;
  }
  // Never overwrite an already-active Flex/Grid container or explicitly finalized local Overlay/Freeform
  if (containerRaw.layout && containerRaw.layout.mode !== 'none') {
    return workingNodes;
  }
  if (
    containerRaw.layout?.structuredOrigin === 'overlay' ||
    containerRaw.layout?.structuredOrigin === 'freeform'
  ) {
    return workingNodes;
  }

  let currentNodes = workingNodes;
  const directChildren = currentNodes.filter((n) => n.parentId === containerId);
  const visibleFlowChildren = directChildren.filter(
    (n) => n.visible && n.onCanvas !== false && !isOutOfFlowPosition(n.layoutChild?.position),
  );
  if (visibleFlowChildren.length < 2) {
    return currentNodes;
  }

  // Bottom-up recursion: convert nested Freeform container children first
  for (const child of visibleFlowChildren) {
    if (child.type === 'group' || child.type === 'frame') {
      currentNodes = convertFreeformContainerSubtree(
        child.id,
        currentNodes,
        beforeById,
        solvedBeforeById,
        existingIds,
        tokens,
        tolerancePx,
        outSynthesized,
        outConvertedIds,
      );
    }
  }

  const latestContainer = currentNodes.find((n) => n.id === containerId);
  if (!latestContainer) return currentNodes;
  const containerVisual = toActualVisualNode(latestContainer, solvedBeforeById);
  const latestDirectChildren = currentNodes.filter((n) => n.parentId === containerId);
  const latestVisibleFlow = latestDirectChildren
    .filter(
      (n) => n.visible && n.onCanvas !== false && !isOutOfFlowPosition(n.layoutChild?.position),
    )
    .map((n) => toActualVisualNode(n, solvedBeforeById));
  if (latestVisibleFlow.length < 2) {
    return currentNodes;
  }

  const containerBounds: AutoLayoutBounds = {
    x: containerVisual.x,
    y: containerVisual.y,
    width: containerVisual.width,
    height: containerVisual.height,
  };
  const childrenUnion = computeBoundsUnion(
    latestVisibleFlow.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );

  const inferred = inferSpatialLayoutTree(latestVisibleFlow, {
    allowNestedConstruction: true,
    tolerancePx,
    parentContentBounds: childrenUnion,
  });

  // Ambiguous Freeform or single all-overlapping Overlay: keep container safely as Freeform
  if (inferred.kind !== 'flex' && inferred.kind !== 'grid') {
    return currentNodes;
  }

  const pad: NodePadding = {
    top: Math.max(0, Math.round(childrenUnion.y - containerBounds.y)),
    right: Math.max(
      0,
      Math.round(containerBounds.x + containerBounds.width - (childrenUnion.x + childrenUnion.width)),
    ),
    bottom: Math.max(
      0,
      Math.round(containerBounds.y + containerBounds.height - (childrenUnion.y + childrenUnion.height)),
    ),
    left: Math.max(0, Math.round(childrenUnion.x - containerBounds.x)),
  };

  const normalizedTree = normalizeInferredTreeForFlex(
    inferred,
    childrenUnion.width,
    tolerancePx,
    beforeById,
    tokens,
  );
  if (normalizedTree.kind !== 'flex' && normalizedTree.kind !== 'grid') {
    return currentNodes;
  }

  const localExistingIds = new Set<string>(existingIds);
  let nextLayout: NodeLayoutConfig;
  let candidateWidthMode: 'hug' | 'fixed';
  let candidateHeightMode: 'hug' | 'fixed';
  let orderedChildren: DesignNode[];
  let newFrames: FrameNode[];

  if (normalizedTree.kind === 'grid') {
    nextLayout = {
      mode: 'grid',
      direction: 'row',
      gridColumnsMode: 'fixed',
      gridColumns: normalizedTree.columns,
      gridRowsMode: 'auto',
      gap: normalizedTree.columnGap,
      columnGap: normalizedTree.columnGap,
      rowGap: normalizedTree.rowGap,
      alignItems: 'stretch',
      padding: pad,
      structuredOrigin: 'grid',
    };
    candidateWidthMode = 'fixed';
    candidateHeightMode = 'hug';
    const mat = materializeInferredChildren(normalizedTree.children, {
      idPrefix: containerId,
      parentId: containerId,
      parentDirection: 'row',
      parentContentBounds: childrenUnion,
      previousParentMode: 'none',
      existingIds: localExistingIds,
      wrapperContainerType: 'frame',
    });
    orderedChildren = mat.orderedTreeNodes.map((n) =>
      n.parentId === containerId
        ? normalizeChildForGrid(n, { fromDifferentParent: false, previousParentMode: 'none' })
        : n,
    );
    newFrames = mat.synthesizedFrames;
  } else {
    const isRow =
      normalizedTree.direction === 'row' || normalizedTree.direction === 'row-reverse';
    const isSpaceBetween = normalizedTree.justifyContent === 'space-between';
    nextLayout = {
      mode: 'flex',
      direction: normalizedTree.direction,
      wrap: 'nowrap',
      justifyContent: normalizedTree.justifyContent,
      alignItems: normalizedTree.alignItems,
      gap: normalizedTree.gap,
      padding: pad,
      structuredOrigin: 'flex',
    };
    candidateWidthMode = isRow && isSpaceBetween ? 'fixed' : 'hug';
    candidateHeightMode = !isRow && isSpaceBetween ? 'fixed' : 'hug';
    const mat = materializeInferredChildren(
      normalizedTree.children,
      {
        idPrefix: containerId,
        parentId: containerId,
        parentDirection: normalizedTree.direction,
        parentContentBounds: childrenUnion,
        previousParentMode: 'none',
        existingIds: localExistingIds,
        wrapperContainerType: 'frame',
      },
      normalizedTree.childAlignSelf,
    );
    orderedChildren = mat.orderedTreeNodes;
    newFrames = mat.synthesizedFrames;
  }

  // Re-attach any non-flow / hidden direct children so zero layers are lost
  const flowChildIds = new Set(latestVisibleFlow.map((n) => n.id));
  const preservedNonFlowDirect = latestDirectChildren.filter((n) => !flowChildIds.has(n.id));

  const provisionalContainer: DesignNode = {
    ...containerVisual,
    layout: nextLayout,
  };
  const { expanded: localSubtreeRaw, descendantIds: attachedDescIds } = attachExistingDescendants(
    [provisionalContainer, ...orderedChildren, ...preservedNonFlowDirect],
    currentNodes,
  );

  const detachRootParent = (nodes: readonly DesignNode[]): DesignNode[] =>
    nodes.map((n) => {
      if (n.id !== containerId) return n;
      const copy = { ...n };
      delete copy.parentId;
      return copy;
    });

  // Choose hug vs fixed per axis only when hug preserves exact visual bounds
  const { widthMode, heightMode } = resolveSafeWrapperSizingModes(
    containerVisual,
    detachRootParent(localSubtreeRaw),
    candidateWidthMode,
    candidateHeightMode,
    tokens,
  );
  const finalLayoutChild: NodeLayoutChildConfig = {
    ...(containerVisual.layoutChild ?? {}),
    widthMode,
    heightMode,
  };
  const updatedContainer: DesignNode = {
    ...provisionalContainer,
    layoutChild: finalLayoutChild,
  };
  const localSubtreeWithSizing = localSubtreeRaw.map((n) =>
    n.id === containerId ? updatedContainer : n,
  );

  // Fail-closed local visual preservation check BEFORE accepting subtree conversion
  const detachedForCheck = detachRootParent(localSubtreeWithSizing);
  const solvedLocal = applyAutoLayoutToNodes(detachedForCheck, containerId, tokens);
  const localInspection = inspectAutoLayoutConstruction(
    containerVisual,
    latestVisibleFlow,
    solvedLocal,
    tolerancePx,
    {
      verifyHierarchyIds: detachedForCheck.map((n) => n.id),
    },
  );
  if (!localInspection.passed) {
    return currentNodes;
  }

  // Commit converted subtree into workingNodes
  newFrames.forEach((f) => {
    existingIds.add(f.id);
    outSynthesized.push(f);
  });
  outConvertedIds.push(containerId);

  const replacedIds = new Set<string>([
    containerId,
    ...latestDirectChildren.map((c) => c.id),
  ]);
  return replaceBlockInNodeList(
    currentNodes,
    replacedIds,
    attachedDescIds,
    localSubtreeWithSizing,
  );
}

/**
 * Pure Freeform-to-Structured engine entry point for Layer Panel Drag-and-Drop
 * into an existing Flex container.
 *
 * Handles:
 * 1. Recursive Freeform container subtrees (`GroupNode` / `FrameNode`) dropped into Flex:
 *    converts recognizable Flex / Nested Flex / Grid patterns into active layouts with
 *    real Gap & Padding while preserving ambiguous/overlay subtrees safely as Freeform.
 * 2. Multi-root Freeform layer selections (including `ComponentInstanceNode` kept 100% intact)
 *    dropped into Flex: infers Horizontal/Vertical/Nested Flex, Grid, local Overlay, or local
 *    Freeform, avoids redundant same-direction outer wrappers, sorts flat same-direction drops
 *    into visual order, and validates visual preservation before accepting wrappers.
 */
export function structureFreeformDropIntoFlex(
  input: FlexDropStructuringInput,
): FlexDropStructuringResult {
  const {
    nodesAfterMove,
    beforeById,
    solvedBeforeById,
    rootIds,
    targetContainer,
    targetInnerWidth,
    targetInnerHeight,
    tokens,
    tolerancePx = 4,
  } = input;

  if (!targetContainer.layout || targetContainer.layout.mode !== 'flex') {
    return {
      nodes: [...nodesAfterMove],
      synthesizedFrames: [],
      topLevelIds: [...rootIds],
      convertedSubtreeIds: [],
      requiresAtomicReplace: false,
    };
  }

  const paintOrderBefore = new Map<string, number>();
  let orderIdx = 0;
  for (const id of beforeById.keys()) {
    paintOrderBefore.set(id, orderIdx);
    orderIdx += 1;
  }

  const enteringRootIds = rootIds
    .filter((id) => {
      const beforeNode = beforeById.get(id);
      if (!beforeNode) return false;
      const oldParentId = getValidParentId(beforeNode, beforeById);
      if (oldParentId === targetContainer.id) return false;
      if (!beforeNode.visible || beforeNode.onCanvas === false) return false;
      return !isOutOfFlowPosition(beforeNode.layoutChild?.position);
    })
    .sort((a, b) => (paintOrderBefore.get(a) ?? 0) - (paintOrderBefore.get(b) ?? 0));

  if (enteringRootIds.length === 0) {
    return {
      nodes: [...nodesAfterMove],
      synthesizedFrames: [],
      topLevelIds: [...rootIds],
      convertedSubtreeIds: [],
      requiresAtomicReplace: false,
    };
  }

  let workingNodes: DesignNode[] = [...nodesAfterMove];
  const existingIds = new Set<string>(workingNodes.map((n) => n.id));
  const synthesizedFrames: FrameNode[] = [];
  const convertedSubtreeIds: string[] = [];
  let requiresAtomicReplace = false;

  // Stage 1: Convert any entering Freeform container subtrees (Group / Frame with >= 2 visible children)
  for (const rootId of enteringRootIds) {
    const beforeNode = beforeById.get(rootId);
    if (!beforeNode) continue;
    if (beforeNode.type === 'group' || beforeNode.type === 'frame') {
      const beforeCount = convertedSubtreeIds.length;
      workingNodes = convertFreeformContainerSubtree(
        rootId,
        workingNodes,
        beforeById,
        solvedBeforeById,
        existingIds,
        tokens,
        tolerancePx,
        synthesizedFrames,
        convertedSubtreeIds,
      );
      if (convertedSubtreeIds.length > beforeCount) {
        requiresAtomicReplace = true;
      }
    }
  }

  // Stage 2: Multi-root Freeform collection analysis when 2+ Freeform roots enter together
  const workingById = new Map(workingNodes.map((n) => [n.id, n]));
  const enteringFreeformRoots = enteringRootIds
    .filter((id) => {
      const beforeNode = beforeById.get(id);
      if (!beforeNode) return false;
      const oldParentId = getValidParentId(beforeNode, beforeById);
      const oldParent = oldParentId ? beforeById.get(oldParentId) : undefined;
      const oldMode: LayoutMode = oldParent?.layout?.mode ?? 'none';
      return oldMode === 'none';
    })
    .map((id) => {
      const latest = workingById.get(id);
      return latest ? toActualVisualNode(latest, solvedBeforeById) : undefined;
    })
    .filter((n): n is DesignNode => n !== undefined);

  const topLevelIdSet = new Set<string>(enteringRootIds);

  if (enteringFreeformRoots.length >= 2) {
    const targetDirection = targetContainer.layout.direction;
    const targetAlign = targetContainer.layout.alignItems ?? 'start';
    const groupBounds = computeBoundsUnion(
      enteringFreeformRoots.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
    );
    const inferred = inferSpatialLayoutTree(enteringFreeformRoots, {
      allowNestedConstruction: true,
      tolerancePx,
      parentContentBounds: groupBounds,
    });

    const isFlatSameDirection =
      inferred.kind === 'flex' &&
      inferred.direction === targetDirection &&
      inferred.children.every((child) => child.kind === 'leaf');

    if (isFlatSameDirection) {
      // Order flat entering roots into visual sequence & apply meaningful alignSelf overrides
      const visualOrderedLeaves = inferred.children
        .map((c) => (c.kind === 'leaf' ? c.node : null))
        .filter((n): n is DesignNode => n !== null);

      const originalOrderIds = workingNodes
        .filter((n) => enteringFreeformRoots.some((r) => r.id === n.id))
        .map((n) => n.id);
      const visualOrderIds = visualOrderedLeaves.map((n) => n.id);
      const orderDiffers =
        originalOrderIds.length === visualOrderIds.length &&
        originalOrderIds.some((id, i) => id !== visualOrderIds[i]);

      let alignApplied = false;
      const updatedLeaves = visualOrderedLeaves.map((leaf) => {
        const inferredAlign: LayoutAlignItems | undefined = inferred.childAlignSelf?.[leaf.id];
        const shouldSetAlign = inferredAlign !== undefined && inferredAlign !== targetAlign;
        if (shouldSetAlign) alignApplied = true;
        const normalizedLeaf = safelyNormalizeLeafForFlex(
          leaf,
          targetInnerWidth,
          tolerancePx,
          tokens,
        );
        if (!shouldSetAlign) return normalizedLeaf;
        return {
          ...normalizedLeaf,
          layoutChild: {
            ...(normalizedLeaf.layoutChild ?? {}),
            alignSelf: inferredAlign,
          },
        };
      });

      if (orderDiffers || alignApplied) {
        const enteringIdSet = new Set(enteringFreeformRoots.map((n) => n.id));
        const { expanded, descendantIds } = attachExistingDescendants(updatedLeaves, workingNodes);
        workingNodes = replaceBlockInNodeList(workingNodes, enteringIdSet, descendantIds, expanded);
        requiresAtomicReplace = true;
      }
    } else {
      const normalizedTree = normalizeInferredTreeForFlex(
        inferred,
        Math.min(targetInnerWidth, groupBounds.width),
        tolerancePx,
        beforeById,
        tokens,
      );

      const nodesToMaterialize =
        normalizedTree.kind === 'flex' && normalizedTree.direction === targetDirection
          ? normalizedTree.children
          : [normalizedTree];
      const alignSelfMap =
        normalizedTree.kind === 'flex' && normalizedTree.direction === targetDirection
          ? normalizedTree.childAlignSelf
          : undefined;

      const mat = materializeInferredChildren(
        nodesToMaterialize,
        {
          idPrefix: targetContainer.id,
          parentId: targetContainer.id,
          parentDirection: targetDirection,
          parentContentBounds: {
            x: targetContainer.x + (targetContainer.layout.padding.left ?? 0),
            y: targetContainer.y + (targetContainer.layout.padding.top ?? 0),
            width: targetInnerWidth,
            height: targetInnerHeight,
          },
          previousParentMode: 'none',
          existingIds,
          wrapperContainerType: 'frame',
        },
        alignSelfMap,
      );

      if (mat.synthesizedFrames.length > 0) {
        // Validate any newly synthesized top-level Flex/Grid wrappers locally before committing
        const topWrappers = mat.topLevelNodes.filter(
          (n) =>
            mat.synthesizedFrames.some((sf) => sf.id === n.id) &&
            n.layout &&
            n.layout.mode !== 'none',
        );
        let allWrappersValid = true;
        for (const wrapper of topWrappers) {
          const directKidsBefore = enteringFreeformRoots.filter((r) =>
            mat.orderedTreeNodes.some((o) => o.id === r.id && o.parentId === wrapper.id),
          );
          if (directKidsBefore.length === 0) continue;
          const localSlice = mat.orderedTreeNodes
            .filter(
              (n) =>
                n.id === wrapper.id ||
                n.parentId === wrapper.id ||
                mat.synthesizedFrames.some((sf) => sf.id === n.parentId),
            )
            .map((n) => {
              if (n.id !== wrapper.id) return n;
              const copy = { ...n };
              delete copy.parentId;
              return copy;
            });
          const solvedLocal = applyAutoLayoutToNodes(localSlice, wrapper.id, tokens);
          const check = inspectAutoLayoutConstruction(
            wrapper,
            directKidsBefore,
            solvedLocal,
            tolerancePx,
          );
          if (!check.passed) {
            allWrappersValid = false;
            break;
          }
        }

        let chosenOrderedNodes = mat.orderedTreeNodes;
        let chosenTopLevelNodes = mat.topLevelNodes;
        let chosenFrames = mat.synthesizedFrames;

        if (!allWrappersValid) {
          // Safe fallback: wrap entering roots in one local Freeform Frame preserving exact visual geometry
          const fallbackTree = restorePreMoveLayoutChild(
            {
              kind: 'freeform',
              bounds: groupBounds,
              children: enteringFreeformRoots.map((node) => ({
                kind: 'leaf' as const,
                nodeId: node.id,
                node,
                bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
              })),
              confidence: 0.25,
              reason:
                'Preserved entering Freeform composition locally to maintain exact visual geometry.',
            },
            beforeById,
          );
          const fallbackMat = materializeInferredChildren([fallbackTree], {
            idPrefix: targetContainer.id,
            parentId: targetContainer.id,
            parentDirection: targetDirection,
            parentContentBounds: {
              x: targetContainer.x + (targetContainer.layout.padding.left ?? 0),
              y: targetContainer.y + (targetContainer.layout.padding.top ?? 0),
              width: targetInnerWidth,
              height: targetInnerHeight,
            },
            previousParentMode: 'none',
            existingIds,
            wrapperContainerType: 'frame',
          });
          chosenOrderedNodes = fallbackMat.orderedTreeNodes;
          chosenTopLevelNodes = fallbackMat.topLevelNodes;
          chosenFrames = fallbackMat.synthesizedFrames;
        }

        chosenFrames.forEach((f) => {
          existingIds.add(f.id);
          synthesizedFrames.push(f);
        });
        const enteringIdSet = new Set(enteringFreeformRoots.map((n) => n.id));
        enteringIdSet.forEach((id) => topLevelIdSet.delete(id));
        chosenTopLevelNodes.forEach((n) => topLevelIdSet.add(n.id));

        const { expanded: expandedStructured, descendantIds: structuredDescIds } =
          attachExistingDescendants(chosenOrderedNodes, workingNodes);
        workingNodes = replaceBlockInNodeList(
          workingNodes,
          enteringIdSet,
          structuredDescIds,
          expandedStructured,
        );
        requiresAtomicReplace = true;
      }
    }
  }

  return {
    nodes: workingNodes,
    synthesizedFrames,
    topLevelIds: [...topLevelIdSet],
    convertedSubtreeIds,
    requiresAtomicReplace,
  };
}
