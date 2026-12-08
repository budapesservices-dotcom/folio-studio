import type { LayerDropPosition } from '../../../core/document/layers';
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
import type { AutoLayoutBounds, InferredGridGroup, InferredLayoutNode } from './types';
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
  /** Resolved target container receiving the dropped layers. */
  readonly targetContainer: DesignNode;
  /** Target container inner content width (after target padding). */
  readonly targetInnerWidth: number;
  /** Target container inner content height (after target padding). */
  readonly targetInnerHeight: number;
  /** Layer Panel drop position ('inside' | 'before' | 'after'). Defaults to 'inside'. */
  readonly dropPosition?: LayerDropPosition;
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

function translateSubtreeByOffset(
  nodes: readonly DesignNode[],
  rootIdSet: ReadonlySet<string>,
  dx: number,
  dy: number,
): DesignNode[] {
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) {
    return [...nodes];
  }
  const affected = new Set<string>(rootIdSet);
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of nodes) {
      if (node.parentId && affected.has(node.parentId) && !affected.has(node.id)) {
        affected.add(node.id);
        grew = true;
      }
    }
  }
  return nodes.map((node) =>
    affected.has(node.id)
      ? applySolvedGeometryToNode(node, node.x + dx, node.y + dy, node.width, node.height)
      : node,
  );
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

function hasAnyNonZeroPadding(padding?: NodePadding): boolean {
  if (!padding) return false;
  return padding.top > 0 || padding.right > 0 || padding.bottom > 0 || padding.left > 0;
}

function computeExactFramePadding(
  containerBounds: AutoLayoutBounds,
  childrenUnion: AutoLayoutBounds,
): NodePadding {
  return {
    top: Math.max(0, Math.round(childrenUnion.y - containerBounds.y)),
    right: Math.max(
      0,
      Math.round(
        containerBounds.x + containerBounds.width - (childrenUnion.x + childrenUnion.width),
      ),
    ),
    bottom: Math.max(
      0,
      Math.round(
        containerBounds.y + containerBounds.height - (childrenUnion.y + childrenUnion.height),
      ),
    ),
    left: Math.max(0, Math.round(childrenUnion.x - containerBounds.x)),
  };
}

/**
 * Builds expected Grid cell reference nodes when a regular 2D Grid is dropped from outside
 * into an empty Freeform Frame whose width differs from the raw Grid union width.
 * Reuses `inspectAutoLayoutConstruction` for 100% consistent visual/content/hierarchy checks.
 */
function buildExpectedOutsideGridReferenceNodes(
  containerBounds: AutoLayoutBounds,
  pad: NodePadding,
  grid: InferredGridGroup,
  orderedDirectGridChildren: readonly DesignNode[],
): { expectedNodes: DesignNode[]; fitsInsideFrame: boolean } {
  const cols = Math.max(1, grid.columns);
  const colGap = Math.max(0, grid.columnGap);
  const rowGap = Math.max(0, grid.rowGap);
  const innerWidth = Math.max(1, containerBounds.width - pad.left - pad.right);
  const innerHeight = Math.max(1, containerBounds.height - pad.top - pad.bottom);
  const cellW = (innerWidth - colGap * (cols - 1)) / cols;
  if (cellW < 24) {
    return { expectedNodes: [], fitsInsideFrame: false };
  }

  const rowHeights: number[] = [];
  for (let i = 0; i < orderedDirectGridChildren.length; i += 1) {
    const r = Math.floor(i / cols);
    rowHeights[r] = Math.max(rowHeights[r] ?? 0, orderedDirectGridChildren[i].height);
  }
  const totalGridHeight =
    rowHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, rowHeights.length - 1) * rowGap;
  if (totalGridHeight > innerHeight + 1) {
    return { expectedNodes: [], fitsInsideFrame: false };
  }

  const rowOffsets: number[] = [];
  let yAcc = 0;
  for (let r = 0; r < rowHeights.length; r += 1) {
    rowOffsets.push(yAcc);
    yAcc += rowHeights[r] + rowGap;
  }

  const expectedNodes = orderedDirectGridChildren.map((child, idx) => {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    const x = containerBounds.x + pad.left + c * (cellW + colGap);
    const y = containerBounds.y + pad.top + rowOffsets[r];
    const h = rowHeights[r];
    return applySolvedGeometryToNode(child, x, y, cellW, h);
  });

  return { expectedNodes, fitsInsideFrame: true };
}

interface ConvertFreeformFrameOptions {
  /** Whether the frame is the drop target itself (keep its outer dimensions/layoutChild fixed). */
  readonly isDropTarget: boolean;
  /** When true, allows translating an outside-dropped composition into an empty target Frame. */
  readonly allowOutsideTranslation: boolean;
  /** IDs of children that were already inside this frame before the drop. */
  readonly preExistingChildIds?: ReadonlySet<string>;
}

/**
 * Recursively analyzes a Freeform `FrameNode` (without active Flex/Grid layout).
 * - NEVER converts `GroupNode` or `ComponentInstanceNode` into Flex/Grid.
 * - Converts clear Row, Column, Nested Flex (with real child `FrameNode`s), or 2D Grid
 *   arrangements into active layouts with real Gap & Padding while preserving visual
 *   geometry and keeping ambiguous/overlay frames safely as Freeform.
 */
function convertFreeformFrameSubtree(
  containerId: string,
  workingNodes: DesignNode[],
  beforeById: ReadonlyMap<string, DesignNode>,
  solvedBeforeById: ReadonlyMap<string, DesignNode>,
  existingIds: Set<string>,
  tokens: DesignTokenCollection | undefined,
  tolerancePx: number,
  outSynthesized: FrameNode[],
  outConvertedIds: string[],
  options: ConvertFreeformFrameOptions,
): DesignNode[] {
  const containerRaw = workingNodes.find((n) => n.id === containerId);
  if (!containerRaw || containerRaw.type !== 'frame') {
    return workingNodes;
  }
  // Never overwrite an already-active Flex/Grid Frame or explicitly finalized local Overlay/Freeform
  if (containerRaw.layout && containerRaw.layout.mode !== 'none') {
    return workingNodes;
  }
  if (
    !options.isDropTarget &&
    (containerRaw.layout?.structuredOrigin === 'overlay' ||
      containerRaw.layout?.structuredOrigin === 'freeform')
  ) {
    return workingNodes;
  }

  let currentNodes = workingNodes;
  const directChildren = currentNodes.filter((n) => n.parentId === containerId);
  const visibleFlowChildren = directChildren.filter(
    (n) => n.visible && n.onCanvas !== false && !isOutOfFlowPosition(n.layoutChild?.position),
  );

  // Bottom-up recursion: ONLY convert nested Freeform FrameNode children (never GroupNode!)
  for (const child of visibleFlowChildren) {
    if (child.type === 'frame') {
      currentNodes = convertFreeformFrameSubtree(
        child.id,
        currentNodes,
        beforeById,
        solvedBeforeById,
        existingIds,
        tokens,
        tolerancePx,
        outSynthesized,
        outConvertedIds,
        {
          isDropTarget: false,
          allowOutsideTranslation: false,
        },
      );
    }
  }

  const latestContainer = currentNodes.find((n) => n.id === containerId);
  if (!latestContainer || latestContainer.type !== 'frame') return currentNodes;
  const containerVisual = toActualVisualNode(latestContainer, solvedBeforeById);
  const latestDirectChildren = currentNodes.filter((n) => n.parentId === containerId);
  const latestVisibleFlowRaw = latestDirectChildren
    .filter(
      (n) => n.visible && n.onCanvas !== false && !isOutOfFlowPosition(n.layoutChild?.position),
    )
    .map((n) => toActualVisualNode(n, solvedBeforeById));
  if (latestVisibleFlowRaw.length < 2) {
    return currentNodes;
  }

  const containerBounds: AutoLayoutBounds = {
    x: containerVisual.x,
    y: containerVisual.y,
    width: containerVisual.width,
    height: containerVisual.height,
  };
  const rawChildrenUnion = computeBoundsUnion(
    latestVisibleFlowRaw.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );

  const isVisuallyInsideFrame =
    rawChildrenUnion.x >= containerBounds.x - tolerancePx &&
    rawChildrenUnion.y >= containerBounds.y - tolerancePx &&
    rawChildrenUnion.x + rawChildrenUnion.width <=
      containerBounds.x + containerBounds.width + tolerancePx &&
    rawChildrenUnion.y + rawChildrenUnion.height <=
      containerBounds.y + containerBounds.height + tolerancePx;

  const hadExistingChildren =
    options.preExistingChildIds !== undefined && options.preExistingChildIds.size > 0;
  const shouldTranslateOutside =
    options.allowOutsideTranslation && !isVisuallyInsideFrame && !hadExistingChildren;

  // If items came from far outside and cannot be safely translated (e.g. mixed with existing children
  // inside the frame in an unrelated region), still check if they fit inside frame bounds; otherwise stay Freeform.
  if (!isVisuallyInsideFrame && !shouldTranslateOutside) {
    return currentNodes;
  }

  // Run spatial classifier on actual relative geometry
  const rawInferred = inferSpatialLayoutTree(latestVisibleFlowRaw, {
    allowNestedConstruction: true,
    maxDepth: 4,
    tolerancePx,
    parentContentBounds: rawChildrenUnion,
  });

  // Ambiguous Freeform or single all-overlapping Overlay: keep Frame safely as Freeform
  if (rawInferred.kind !== 'flex' && rawInferred.kind !== 'grid') {
    return currentNodes;
  }

  // Compute padding and (when dropped from outside into an empty Frame) candidate translation offset
  let pad: NodePadding;
  let translateDx = 0;
  let translateDy = 0;
  let usedOutsideGridScaling = false;

  if (shouldTranslateOutside) {
    if (hasAnyNonZeroPadding(containerVisual.layout?.padding)) {
      pad = { ...containerVisual.layout!.padding };
    } else {
      const slackX = Math.max(0, Math.floor((containerBounds.width - rawChildrenUnion.width) / 2));
      const slackY = Math.max(0, Math.floor((containerBounds.height - rawChildrenUnion.height) / 2));
      const uniformPad = Math.min(20, slackX, slackY);
      pad = { top: uniformPad, right: uniformPad, bottom: uniformPad, left: uniformPad };
    }

    const availW = Math.max(1, containerBounds.width - pad.left - pad.right);
    const availH = Math.max(1, containerBounds.height - pad.top - pad.bottom);

    if (rawInferred.kind === 'flex') {
      // Fail-closed if entering Flex composition exceeds empty target Frame bounds
      if (rawChildrenUnion.width > availW + tolerancePx || rawChildrenUnion.height > availH + tolerancePx) {
        return currentNodes;
      }
    } else {
      // Grid entering an empty target Frame from outside:
      // If Frame inner width matches raw union width closely, zero scaling occurs;
      // otherwise tracks cleanly scale to fill innerWidth (validated below!).
      if (rawChildrenUnion.height > availH + tolerancePx) {
        return currentNodes;
      }
      if (Math.abs(availW - rawChildrenUnion.width) > tolerancePx) {
        usedOutsideGridScaling = true;
      }
    }

    translateDx = containerBounds.x + pad.left - rawChildrenUnion.x;
    translateDy = containerBounds.y + pad.top - rawChildrenUnion.y;
  } else {
    const exactPad = computeExactFramePadding(containerBounds, rawChildrenUnion);
    if (
      rawInferred.kind === 'flex' &&
      rawInferred.justifyContent === 'start' &&
      rawInferred.alignItems === 'start' &&
      exactPad.right >= exactPad.left &&
      exactPad.bottom >= exactPad.top
    ) {
      // Prefer clean symmetric padding when right/bottom slack doesn't affect start/start placement
      pad = {
        top: exactPad.top,
        right: exactPad.left,
        bottom: exactPad.top,
        left: exactPad.left,
      };
    } else {
      pad = exactPad;
    }
  }

  // Translate candidate working nodes & flow children if dropped from outside into an empty Frame
  const flowIdSet = new Set(latestVisibleFlowRaw.map((n) => n.id));
  const candidateBaseNodes =
    translateDx !== 0 || translateDy !== 0
      ? translateSubtreeByOffset(currentNodes, flowIdSet, translateDx, translateDy)
      : currentNodes;
  const candidateFlowChildren =
    translateDx !== 0 || translateDy !== 0
      ? latestVisibleFlowRaw.map((n) =>
          applySolvedGeometryToNode(n, n.x + translateDx, n.y + translateDy, n.width, n.height),
        )
      : latestVisibleFlowRaw;
  const candidateChildrenUnion: AutoLayoutBounds = {
    x: rawChildrenUnion.x + translateDx,
    y: rawChildrenUnion.y + translateDy,
    width: rawChildrenUnion.width,
    height: rawChildrenUnion.height,
  };

  // Re-run inference on translated geometry (guaranteed identical topology with exact Frame coordinates)
  const inferred =
    translateDx !== 0 || translateDy !== 0
      ? inferSpatialLayoutTree(candidateFlowChildren, {
          allowNestedConstruction: true,
          maxDepth: 4,
          tolerancePx,
          parentContentBounds: candidateChildrenUnion,
        })
      : rawInferred;
  if (inferred.kind !== 'flex' && inferred.kind !== 'grid') {
    return currentNodes;
  }

  const normalizedTree = normalizeInferredTreeForFlex(
    inferred,
    candidateChildrenUnion.width,
    tolerancePx,
    beforeById,
    tokens,
  );
  if (normalizedTree.kind !== 'flex' && normalizedTree.kind !== 'grid') {
    return currentNodes;
  }

  const attemptBuildAndValidate = (
    activePad: NodePadding,
  ): {
    passed: boolean;
    localSubtreeWithSizing: DesignNode[];
    newFrames: FrameNode[];
    attachedDescIds: Set<string>;
  } => {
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
        ...(normalizedTree.rows !== undefined ? { gridRows: normalizedTree.rows } : {}),
        gap: normalizedTree.columnGap,
        columnGap: normalizedTree.columnGap,
        rowGap: normalizedTree.rowGap,
        alignItems: 'stretch',
        padding: activePad,
        structuredOrigin: 'grid',
      };
      candidateWidthMode = 'fixed';
      candidateHeightMode = 'hug';
      const mat = materializeInferredChildren(normalizedTree.children, {
        idPrefix: containerId,
        parentId: containerId,
        parentDirection: 'row',
        parentContentBounds: candidateChildrenUnion,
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
        padding: activePad,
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
          parentContentBounds: candidateChildrenUnion,
          previousParentMode: 'none',
          existingIds: localExistingIds,
          wrapperContainerType: 'frame',
        },
        normalizedTree.childAlignSelf,
      );
      orderedChildren = mat.orderedTreeNodes;
      newFrames = mat.synthesizedFrames;
    }

    // Never allow position:'absolute' shortcuts on synthesized/inferred flow nodes
    if (orderedChildren.some((n) => isOutOfFlowPosition(n.layoutChild?.position))) {
      return {
        passed: false,
        localSubtreeWithSizing: [],
        newFrames: [],
        attachedDescIds: new Set<string>(),
      };
    }

    const preservedNonFlowDirect = latestDirectChildren.filter((n) => !flowIdSet.has(n.id));
    const provisionalContainer: DesignNode = {
      ...containerVisual,
      layout: nextLayout,
    };
    const { expanded: localSubtreeRaw, descendantIds: attachedDescIds } = attachExistingDescendants(
      [provisionalContainer, ...orderedChildren, ...preservedNonFlowDirect],
      candidateBaseNodes,
    );

    const detachRootParent = (nodes: readonly DesignNode[]): DesignNode[] =>
      nodes.map((n) => {
        if (n.id !== containerId) return n;
        const copy = { ...n };
        delete copy.parentId;
        return copy;
      });

    let updatedContainer: DesignNode = provisionalContainer;
    if (!options.isDropTarget) {
      // Child Frame entering an outer Flex: choose hug vs fixed per axis only when exact visual bounds hold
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
      updatedContainer = {
        ...provisionalContainer,
        layoutChild: finalLayoutChild,
      };
    }

    const localSubtreeWithSizing = localSubtreeRaw.map((n) =>
      n.id === containerId ? updatedContainer : n,
    );

    const detachedForCheck = detachRootParent(localSubtreeWithSizing);
    const solvedLocal = applyAutoLayoutToNodes(detachedForCheck, containerId, tokens);

    let referenceChildren = candidateFlowChildren;
    if (usedOutsideGridScaling && normalizedTree.kind === 'grid') {
      const directOrdered = orderedChildren.filter((n) => n.parentId === containerId);
      const refById = new Map(candidateFlowChildren.map((n) => [n.id, n]));
      const orderedOrigRefs = directOrdered
        .map((n) => refById.get(n.id))
        .filter((n): n is DesignNode => n !== undefined);
      const { expectedNodes, fitsInsideFrame } = buildExpectedOutsideGridReferenceNodes(
        containerBounds,
        activePad,
        normalizedTree,
        orderedOrigRefs,
      );
      if (!fitsInsideFrame) {
        return {
          passed: false,
          localSubtreeWithSizing: [],
          newFrames: [],
          attachedDescIds: new Set<string>(),
        };
      }
      referenceChildren = expectedNodes;
    }

    const localInspection = inspectAutoLayoutConstruction(
      containerVisual,
      referenceChildren,
      solvedLocal,
      tolerancePx,
      {
        verifyHierarchyIds: detachedForCheck.map((n) => n.id),
      },
    );

    return {
      passed: localInspection.passed,
      localSubtreeWithSizing,
      newFrames,
      attachedDescIds,
    };
  };

  let attempt = attemptBuildAndValidate(pad);
  if (!attempt.passed && !shouldTranslateOutside) {
    // Retry with exact asymmetric padding if symmetric simplification caused fill/alignment delta
    const exactPad = computeExactFramePadding(containerBounds, rawChildrenUnion);
    if (
      exactPad.top !== pad.top ||
      exactPad.right !== pad.right ||
      exactPad.bottom !== pad.bottom ||
      exactPad.left !== pad.left
    ) {
      attempt = attemptBuildAndValidate(exactPad);
    }
  }

  if (!attempt.passed) {
    return currentNodes;
  }

  // Commit converted Frame subtree into workingNodes
  attempt.newFrames.forEach((f) => {
    existingIds.add(f.id);
    outSynthesized.push(f);
  });
  outConvertedIds.push(containerId);

  const replacedIds = new Set<string>([
    containerId,
    ...latestDirectChildren.map((c) => c.id),
  ]);
  return replaceBlockInNodeList(
    candidateBaseNodes,
    replacedIds,
    attempt.attachedDescIds,
    attempt.localSubtreeWithSizing,
  );
}

/**
 * Pure Freeform-to-Structured engine entry point for Layer Panel Drag-and-Drop
 * into any `FrameNode` (whether initially Freeform `mode: 'none'` or already active Flex).
 *
 * Product rules enforced:
 * 1. Dropping `inside` a Freeform `FrameNode` analyzes ALL visible children of the Frame
 *    (existing + newly dropped) and automatically classifies Stack Row, Stack Column,
 *    2D Grid (2×2, 3×2, 4×4, 4×3, ...), Recursive Nested Frames (Hero, Frame-in-Frame),
 *    or preserves Freeform when geometry is irregular/ambiguous.
 * 2. Dropping into an already-active Flex `FrameNode` recursively converts entering
 *    Freeform `FrameNode` subtrees and structures multi-root Freeform/Component drops.
 * 3. `GroupNode` is NEVER converted to Flex or Grid (always preserved as plain Group).
 * 4. `ComponentInstanceNode` is NEVER unpacked into master layers (preserved intact).
 * 5. Never runs on `GroupNode` targets or `before`/`after` Freeform drops.
 */
export function structureFrameDrop(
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
    dropPosition = 'inside',
    tokens,
    tolerancePx = 4,
  } = input;

  // Rule 4: ONLY FrameNode owns Stack/Grid layout (never GroupNode or non-Frame targets)
  if (targetContainer.type !== 'frame') {
    return {
      nodes: [...nodesAfterMove],
      synthesizedFrames: [],
      topLevelIds: [...rootIds],
      convertedSubtreeIds: [],
      requiresAtomicReplace: false,
    };
  }

  const targetMode: LayoutMode = targetContainer.layout?.mode ?? 'none';

  // --- PATH A: Drop `inside` a Freeform Frame (`mode: 'none'` / `layout === undefined`) ---
  if (targetMode === 'none') {
    if (dropPosition !== 'inside') {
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

    const preExistingChildIds = new Set<string>();
    for (const node of beforeById.values()) {
      if (
        node.parentId === targetContainer.id &&
        node.visible &&
        node.onCanvas !== false &&
        !isOutOfFlowPosition(node.layoutChild?.position)
      ) {
        preExistingChildIds.add(node.id);
      }
    }

    workingNodes = convertFreeformFrameSubtree(
      targetContainer.id,
      workingNodes,
      beforeById,
      solvedBeforeById,
      existingIds,
      tokens,
      tolerancePx,
      synthesizedFrames,
      convertedSubtreeIds,
      {
        isDropTarget: true,
        allowOutsideTranslation: true,
        preExistingChildIds,
      },
    );

    const requiresAtomicReplace =
      convertedSubtreeIds.length > 0 || synthesizedFrames.length > 0;
    return {
      nodes: workingNodes,
      synthesizedFrames,
      topLevelIds: convertedSubtreeIds.includes(targetContainer.id)
        ? [targetContainer.id]
        : [...rootIds],
      convertedSubtreeIds,
      requiresAtomicReplace,
    };
  }

  // --- PATH B: Target Frame already has `layout.mode === 'flex'` ---
  if (targetMode !== 'flex' || !targetContainer.layout) {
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

  // Stage 1: Recursively convert entering Freeform FrameNode subtrees ONLY (NEVER GroupNode!)
  for (const rootId of enteringRootIds) {
    const beforeNode = beforeById.get(rootId);
    if (!beforeNode) continue;
    if (beforeNode.type === 'frame') {
      const beforeCount = convertedSubtreeIds.length;
      workingNodes = convertFreeformFrameSubtree(
        rootId,
        workingNodes,
        beforeById,
        solvedBeforeById,
        existingIds,
        tokens,
        tolerancePx,
        synthesizedFrames,
        convertedSubtreeIds,
        {
          isDropTarget: false,
          allowOutsideTranslation: false,
        },
      );
      if (convertedSubtreeIds.length > beforeCount) {
        requiresAtomicReplace = true;
      }
    }
  }

  // Stage 2: Multi-root Freeform collection analysis when 2+ Freeform roots enter Flex together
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
      maxDepth: 4,
      tolerancePx,
      parentContentBounds: groupBounds,
    });

    const isFlatSameDirection =
      inferred.kind === 'flex' &&
      inferred.direction === targetDirection &&
      inferred.children.every((child) => child.kind === 'leaf');

    if (isFlatSameDirection) {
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

/**
 * Backward-compatible alias preserved for callers importing `structureFreeformDropIntoFlex`.
 */
export const structureFreeformDropIntoFlex = structureFrameDrop;
