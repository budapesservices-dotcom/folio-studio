import type { LayerDropPosition } from '../../../core/document/layers';
import { resolveNodeWithTokens } from '../../../core/document/tokens';
import { computeTextVisualBounds } from '../../../core/document/typography';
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
  classifyChildrenFlowRoles,
  isOutOfFlowPosition,
  isUnconfiguredDefaultTextNode,
  normalizeChildForFlex,
  normalizeChildForGrid,
} from '../childNormalization';
import {
  evaluateIncrementalFreeformPlacement,
  tryUpgradeAutoInferredFlexToGrid,
} from './incrementalPlacement';
import { computeBoundsUnion, inferSpatialLayoutTree } from './structureInference';
import {
  attachExistingDescendants,
  materializeInferredChildren,
} from './treeMaterializer';
import {
  DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
  type AutoLayoutBounds,
  type InferredGridGroup,
  type InferredLayoutNode,
} from './types';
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

function getLayoutVisualBounds(node: DesignNode): AutoLayoutBounds {
  if (node.type === 'text') {
    const bounds = computeTextVisualBounds(node);
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  }
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

function isBoundsInsideContainer(
  bounds: AutoLayoutBounds,
  container: AutoLayoutBounds,
  tolerancePx: number,
): boolean {
  return (
    bounds.x >= container.x - tolerancePx &&
    bounds.y >= container.y - tolerancePx &&
    bounds.x + bounds.width <= container.x + container.width + tolerancePx &&
    bounds.y + bounds.height <= container.y + container.height + tolerancePx
  );
}

function getBoundsGapDistance(a: AutoLayoutBounds, b: AutoLayoutBounds): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(dx, dy);
}

/** Keeps floating accents attached to their nearest flow item when Stack alignment
 * moves that item, e.g. an underline following a centered label. */
function followNearestFlowMovement(
  solvedNodes: readonly DesignNode[],
  baselineNodes: readonly DesignNode[],
  baselineFlowChildren: readonly DesignNode[],
  decorationIds: ReadonlySet<string>,
): DesignNode[] {
  let nextNodes = [...solvedNodes];
  for (const decorationId of decorationIds) {
    const decorationBefore = baselineNodes.find((node) => node.id === decorationId);
    if (!decorationBefore) continue;
    const decorationBounds = {
      x: decorationBefore.x,
      y: decorationBefore.y,
      width: decorationBefore.width,
      height: decorationBefore.height,
    };
    const anchorBefore = [...baselineFlowChildren].sort(
      (a, b) =>
        getBoundsGapDistance(decorationBounds, {
          x: a.x, y: a.y, width: a.width, height: a.height,
        }) -
        getBoundsGapDistance(decorationBounds, {
          x: b.x, y: b.y, width: b.width, height: b.height,
        }),
    )[0];
    if (!anchorBefore) continue;
    const anchorAfter = nextNodes.find((node) => node.id === anchorBefore.id);
    if (!anchorAfter) continue;
    // Decorations follow the visible glyph origin for Text anchors, not the tall
    // editing/layout box. This keeps an underline attached after a default text box
    // becomes height-hugging during Stack construction.
    const beforeVisual = getLayoutVisualBounds(anchorBefore);
    const afterVisual = getLayoutVisualBounds(anchorAfter);
    const dx = afterVisual.x - beforeVisual.x;
    const dy = afterVisual.y - beforeVisual.y;
    if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) continue;
    nextNodes = translateSubtreeByOffset(nextNodes, new Set([decorationId]), dx, dy);
  }
  return nextNodes;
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
  preserveRowTextWidth = false,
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
  // A compact horizontal control can use a default text node as a deliberate
  // width slot (for example, a centered label before an arrow). Preserve that
  // slot so the following Stack item does not jump, while letting the oversized
  // editing height hug the actual text content.
  if (
    preserveRowTextWidth &&
    isUnconfiguredDefaultTextNode(node) &&
    normalized.type === 'text' &&
    node.width <= maxMeasureWidth + tolerancePx &&
    normalized.height < node.height - tolerancePx
  ) {
    return {
      ...normalized,
      width: node.width,
      layoutChild: {
        ...(normalized.layoutChild ?? {}),
        widthMode: 'fixed',
        heightMode: 'hug',
      },
    };
  }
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
  parentDirection?: 'row' | 'row-reverse',
): InferredLayoutNode {
  if (tree.kind === 'leaf') {
    const norm = safelyNormalizeLeafForFlex(
      tree.node,
      maxMeasureWidth,
      tolerancePx,
      tokens,
      parentDirection === 'row' || parentDirection === 'row-reverse',
    );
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
  const childDirection =
    tree.kind === 'flex' &&
    (tree.direction === 'row' || tree.direction === 'row-reverse')
      ? tree.direction
      : undefined;
  const nextChildren = tree.children.map((c) =>
    normalizeInferredTreeForFlex(c, maxMeasureWidth, tolerancePx, beforeById, tokens, childDirection),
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

function hasCustomFramePadding(padding?: NodePadding): boolean {
  if (!padding) return false;
  // The default 16px values remain serialized while a Frame is Freeform;
  // they are not active padding until a structured layout is committed.
  return (
    padding.top !== 16 ||
    padding.right !== 16 ||
    padding.bottom !== 16 ||
    padding.left !== 16
  );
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

  // Decorative overlaps (underlines, accents, badges) stay in the Frame but do not
  // consume Stack/Grid slots. Pinning happens only in the candidate conversion, so a
  // rejected inference leaves the original Freeform document untouched.
  const flowRoles = classifyChildrenFlowRoles(containerVisual, latestDirectChildren);
  const autoPinnedDecorationIds = new Set(
    latestDirectChildren
      .filter((node) => {
        const role = flowRoles.get(node.id);
        return Boolean(role?.isOutOfFlow) && !isOutOfFlowPosition(node.layoutChild?.position);
      })
      .map((node) => node.id),
  );
  const anchorFollowingDecorationIds = new Set(
    [...autoPinnedDecorationIds].filter(
      (id) => flowRoles.get(id)?.role !== 'background-decoration',
    ),
  );
  const latestVisibleFlowRaw = latestDirectChildren
    .filter((node) =>
      node.visible &&
      node.onCanvas !== false &&
      !isOutOfFlowPosition(node.layoutChild?.position) &&
      !flowRoles.get(node.id)?.isOutOfFlow
    )
    .map((node) => toActualVisualNode(node, solvedBeforeById));
  if (latestVisibleFlowRaw.length < 2) {
    return currentNodes;
  }

  const containerBounds: AutoLayoutBounds = {
    x: containerVisual.x,
    y: containerVisual.y,
    width: containerVisual.width,
    height: containerVisual.height,
  };
  // Keep layout boxes for inference/gap measurement; use actual text glyph bounds
  // only to decide whether the visible composition fits inside the clipped Frame.
  const rawChildrenUnion = computeBoundsUnion(
    latestVisibleFlowRaw.map((node) => ({
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    })),
  );
  const visualChildrenUnion = computeBoundsUnion(
    latestVisibleFlowRaw.map(getLayoutVisualBounds),
  );
  const isVisuallyInsideFrame = isBoundsInsideContainer(
    visualChildrenUnion,
    containerBounds,
    tolerancePx,
  );

  // Explicitly separate pre-existing children from newly entering objects
  const existingFlowChildren = options.preExistingChildIds
    ? latestVisibleFlowRaw.filter((n) => options.preExistingChildIds!.has(n.id))
    : [];
  const enteringFlowChildren = options.preExistingChildIds
    ? latestVisibleFlowRaw.filter((n) => !options.preExistingChildIds!.has(n.id))
    : latestVisibleFlowRaw;

  const existingUnion =
    existingFlowChildren.length > 0
      ? computeBoundsUnion(
          existingFlowChildren.map(getLayoutVisualBounds),
        )
      : null;
  const existingInsideFrame =
    existingUnion !== null &&
    isBoundsInsideContainer(existingUnion, containerBounds, tolerancePx);

  // Regime 1: All items already inside Frame bounds (do not shift anything)
  // Regime 2: Strictly EMPTY Frame (`existingFlowChildren.length === 0`) receiving cohesive external composition
  // Regime 3: Frame already has existing child(ren) + new object(s) arriving from outside
  //           Existing children are NEVER shifted — even if an existing child sits partially or fully outside Frame bounds.
  const isWholeCompositionFromOutside =
    options.allowOutsideTranslation &&
    !isVisuallyInsideFrame &&
    existingFlowChildren.length === 0;
  const isIncrementalOutsideDrop =
    options.allowOutsideTranslation &&
    !isVisuallyInsideFrame &&
    existingFlowChildren.length > 0 &&
    existingInsideFrame &&
    enteringFlowChildren.length > 0;

  if (!isVisuallyInsideFrame && !isWholeCompositionFromOutside && !isIncrementalOutsideDrop) {
    return currentNodes;
  }

  const flowIdSet = new Set(latestVisibleFlowRaw.map((n) => n.id));
  let pad: NodePadding;
  let candidateBaseNodes: DesignNode[] = currentNodes;
  let candidateFlowChildren: DesignNode[] = latestVisibleFlowRaw;
  let candidateChildrenUnion: AutoLayoutBounds = rawChildrenUnion;
  let inferred: InferredLayoutNode;
  let usedOutsideGridScaling = false;

  if (isIncrementalOutsideDrop) {
    // Regime 3: Anchor existing children at 0px shift; rigidly place entering group relative to them
    const placement = evaluateIncrementalFreeformPlacement({
      frameBounds: containerBounds,
      existingChildren: existingFlowChildren,
      enteringChildren: enteringFlowChildren,
      tolerancePx,
    });
    if (!placement) {
      return currentNodes;
    }

    const enteringIdSet = new Set(enteringFlowChildren.map((n) => n.id));
    const preExistingIds = options.preExistingChildIds ?? new Set<string>();
    for (const decorationId of autoPinnedDecorationIds) {
      if (!preExistingIds.has(decorationId)) enteringIdSet.add(decorationId);
    }
    candidateBaseNodes = translateSubtreeByOffset(
      currentNodes,
      enteringIdSet,
      placement.dx,
      placement.dy,
    );
    candidateFlowChildren = [...existingFlowChildren, ...placement.shiftedEntering];
    candidateChildrenUnion = computeBoundsUnion(
      candidateFlowChildren.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
    );
    inferred = placement.inferred;

    const exactPad = computeExactFramePadding(containerBounds, candidateChildrenUnion);
    if (
      inferred.kind === 'flex' &&
      inferred.justifyContent === 'start' &&
      inferred.alignItems === 'start' &&
      exactPad.right >= exactPad.left &&
      exactPad.bottom >= exactPad.top
    ) {
      pad = {
        top: exactPad.top,
        right: exactPad.left,
        bottom: exactPad.top,
        left: exactPad.left,
      };
    } else {
      pad = exactPad;
    }
  } else {
    // Regime 1 (all inside) or Regime 2 (cohesive external composition into empty Frame)
    const rawInferred = inferSpatialLayoutTree(latestVisibleFlowRaw, {
      allowNestedConstruction: true,
      maxDepth: 4,
      tolerancePx,
      parentContentBounds: rawChildrenUnion,
    });
    const hasCoherentLocalClusters =
      rawInferred.kind === 'freeform' &&
      rawInferred.children.some((child) => child.kind !== 'leaf');

    if (hasCoherentLocalClusters && !isWholeCompositionFromOutside) {
      // The outer Frame remains Freeform, but coherent local groups become real
      // nested Frames. Do not force the scattered remainder into one Stack/Grid.
      const localMaterialized = materializeInferredChildren(rawInferred.children, {
        idPrefix: containerId,
        parentId: containerId,
        parentContentBounds: rawInferred.bounds,
        previousParentMode: 'none',
        existingIds,
        wrapperContainerType: 'frame',
      });
      if (localMaterialized.synthesizedFrames.length === 0) {
        return currentNodes;
      }

      const preservedNonFlowDirect = latestDirectChildren.filter(
        (node) => !flowIdSet.has(node.id),
      );
      const localRoot = currentNodes.find((node) => node.id === containerId);
      if (!localRoot) return currentNodes;
      const { expanded: localSubtreeRaw, descendantIds: attachedDescIds } =
        attachExistingDescendants(
          [localRoot, ...localMaterialized.orderedTreeNodes, ...preservedNonFlowDirect],
          currentNodes,
        );
      const solvedLocal = applyAutoLayoutToNodes(localSubtreeRaw, containerId, tokens);
      const localReferenceChildren = latestDirectChildren.map((node) =>
        toActualVisualNode(node, solvedBeforeById),
      );
      const localInspection = inspectAutoLayoutConstruction(
        containerVisual,
        localReferenceChildren,
        solvedLocal,
        tolerancePx,
        {
          verifyHierarchyIds: localSubtreeRaw.map((node) => node.id),
          enforceFullZOrder: true,
        },
      );

      if (!localInspection.passed) {
        return currentNodes;
      }

      localMaterialized.synthesizedFrames.forEach((frame) => {
        existingIds.add(frame.id);
        outSynthesized.push(frame);
      });
      outConvertedIds.push(containerId);

      const replacedIds = new Set<string>([
        containerId,
        ...latestDirectChildren.map((child) => child.id),
      ]);
      return replaceBlockInNodeList(
        currentNodes,
        replacedIds,
        attachedDescIds,
        localSubtreeRaw,
      );
    }

    if (rawInferred.kind !== 'flex' && rawInferred.kind !== 'grid') {
      return currentNodes;
    }

    let translateDx = 0;
    let translateDy = 0;

    if (isWholeCompositionFromOutside) {
      if (hasCustomFramePadding(containerVisual.layout?.padding)) {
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
        if (
          rawChildrenUnion.width > availW + tolerancePx ||
          rawChildrenUnion.height > availH + tolerancePx
        ) {
          return currentNodes;
        }
      } else {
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

    if (translateDx !== 0 || translateDy !== 0) {
      const compositionIdSet = new Set([...flowIdSet, ...autoPinnedDecorationIds]);
      candidateBaseNodes = translateSubtreeByOffset(currentNodes, compositionIdSet, translateDx, translateDy);
      candidateFlowChildren = latestVisibleFlowRaw.map((n) =>
        applySolvedGeometryToNode(n, n.x + translateDx, n.y + translateDy, n.width, n.height),
      );
      candidateChildrenUnion = {
        x: rawChildrenUnion.x + translateDx,
        y: rawChildrenUnion.y + translateDy,
        width: rawChildrenUnion.width,
        height: rawChildrenUnion.height,
      };
      inferred = inferSpatialLayoutTree(candidateFlowChildren, {
        allowNestedConstruction: true,
        maxDepth: 4,
        tolerancePx,
        parentContentBounds: candidateChildrenUnion,
      });
    } else {
      inferred = rawInferred;
    }
  }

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

    const preservedNonFlowDirect = latestDirectChildren
      .filter((n) => !flowIdSet.has(n.id))
      .map((node) =>
        autoPinnedDecorationIds.has(node.id)
          ? {
              ...node,
              layoutChild: {
                ...(node.layoutChild ?? {}),
                position: 'absolute' as const,
              },
            }
          : node,
      );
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
    const solvedLocalRaw = applyAutoLayoutToNodes(detachedForCheck, containerId, tokens);
    const solvedLocal = followNearestFlowMovement(
      solvedLocalRaw,
      candidateBaseNodes,
      candidateFlowChildren,
      anchorFollowingDecorationIds,
    );

    const candidateReferenceById = new Map<string, DesignNode>();
    for (const node of candidateBaseNodes) candidateReferenceById.set(node.id, node);
    for (const node of candidateFlowChildren) candidateReferenceById.set(node.id, node);
    let referenceChildren = latestDirectChildren
      .filter((node) => flowIdSet.has(node.id) || autoPinnedDecorationIds.has(node.id))
      .map((node) => {
        const reference = candidateReferenceById.get(node.id) ?? node;
        return autoPinnedDecorationIds.has(node.id)
          ? {
              ...reference,
              layoutChild: {
                ...(reference.layoutChild ?? {}),
                position: 'absolute' as const,
              },
            }
          : reference;
      });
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
        allowTextGlyphBoundsForClippedContainer:
          containerVisual.type === 'frame' && containerVisual.clipContent === true,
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
  if (!attempt.passed && !isWholeCompositionFromOutside) {
    // Retry with exact asymmetric padding if symmetric simplification caused fill/alignment delta
    const exactPad = computeExactFramePadding(containerBounds, candidateChildrenUnion);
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
 * into any `FrameNode` (whether initially Freeform `mode: 'none'`, active Flex, or Grid).
 *
 * Product rules enforced:
 * 1. Dropping `inside` a Freeform `FrameNode` analyzes ALL visible children of the Frame
 *    (existing + newly dropped, including incremental drops from outside the Frame) and
 *    automatically classifies Stack Row, Stack Column, 2D Grid (2×2, 3×2, 4×4, 4×3, ...),
 *    Recursive Nested Frames (Hero, Frame-in-Frame), or preserves Freeform when ambiguous.
 * 2. Dropping `inside` an auto-inferred Flex `FrameNode` upgrades cleanly to 2D Grid when
 *    uniform cards form a consistent 2D Grid without moving existing Row 0 cards, or follows
 *    standard Auto-Layout structuring otherwise.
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
    tolerancePx = DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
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

  // --- PATH B0: Incremental drop `inside` an auto-inferred Grid Frame -> keep `gridRows` accurate ---
  if (targetMode === 'grid' && targetContainer.layout) {
    if (
      dropPosition === 'inside' &&
      targetContainer.layout.structuredOrigin === 'grid' &&
      (targetContainer.layout.gridRowsMode ?? 'auto') === 'auto'
    ) {
      const cols = Math.max(1, Math.round(targetContainer.layout.gridColumns ?? 2));
      const directFlowCount = nodesAfterMove.filter(
        (n) =>
          n.parentId === targetContainer.id &&
          n.visible &&
          n.onCanvas !== false &&
          !isOutOfFlowPosition(n.layoutChild?.position),
      ).length;
      const nextRows = Math.max(1, Math.ceil(directFlowCount / cols));
      if (nextRows !== targetContainer.layout.gridRows) {
        const updatedNodes = nodesAfterMove.map((n) =>
          n.id === targetContainer.id && n.layout
            ? { ...n, layout: { ...n.layout, gridRows: nextRows } }
            : n,
        );
        return {
          nodes: updatedNodes,
          synthesizedFrames: [],
          topLevelIds: [...rootIds],
          convertedSubtreeIds: [],
          requiresAtomicReplace: true,
        };
      }
    }
    return {
      nodes: [...nodesAfterMove],
      synthesizedFrames: [],
      topLevelIds: [...rootIds],
      convertedSubtreeIds: [],
      requiresAtomicReplace: false,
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

  // --- PATH B1: Auto-inferred Flex Frame incremental upgrade to 2D Grid ---
  if (dropPosition === 'inside' && targetContainer.layout.structuredOrigin === 'flex') {
    const enteringIdSetForGrid = new Set(
      rootIds.filter((id) => {
        const beforeNode = beforeById.get(id);
        if (!beforeNode) return false;
        const oldParentId = getValidParentId(beforeNode, beforeById);
        return (
          oldParentId !== targetContainer.id &&
          beforeNode.visible &&
          beforeNode.onCanvas !== false &&
          !isOutOfFlowPosition(beforeNode.layoutChild?.position)
        );
      }),
    );
    if (enteringIdSetForGrid.size > 0) {
      const existingGridCandidates = nodesAfterMove
        .filter(
          (n) =>
            n.parentId === targetContainer.id &&
            !enteringIdSetForGrid.has(n.id) &&
            n.visible &&
            n.onCanvas !== false &&
            !isOutOfFlowPosition(n.layoutChild?.position),
        )
        .map((n) => toActualVisualNode(n, solvedBeforeById));
      const enteringGridCandidates = nodesAfterMove
        .filter((n) => n.parentId === targetContainer.id && enteringIdSetForGrid.has(n.id))
        .map((n) => toActualVisualNode(n, solvedBeforeById));

      const upgrade = tryUpgradeAutoInferredFlexToGrid({
        targetFrame: targetContainer,
        existingChildren: existingGridCandidates,
        enteringChildren: enteringGridCandidates,
        tolerancePx,
      });

      if (upgrade) {
        const baseTranslated =
          upgrade.dx !== 0 || upgrade.dy !== 0
            ? translateSubtreeByOffset(
                nodesAfterMove,
                enteringIdSetForGrid,
                upgrade.dx,
                upgrade.dy,
              )
            : [...nodesAfterMove];
        const allGridRefs = [...existingGridCandidates, ...upgrade.shiftedEntering];
        const allGridUnion = computeBoundsUnion(
          allGridRefs.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
        );
        const targetBounds: AutoLayoutBounds = {
          x: targetContainer.x,
          y: targetContainer.y,
          width: targetContainer.width,
          height: targetContainer.height,
        };
        const exactPad = computeExactFramePadding(targetBounds, allGridUnion);
        const gridLayout: NodeLayoutConfig = {
          mode: 'grid',
          direction: 'row',
          gridColumnsMode: 'fixed',
          gridColumns: upgrade.grid.columns,
          gridRowsMode: 'auto',
          gridRows: upgrade.grid.rows ?? Math.ceil(allGridRefs.length / upgrade.grid.columns),
          gap: upgrade.grid.columnGap,
          columnGap: upgrade.grid.columnGap,
          rowGap: upgrade.grid.rowGap,
          alignItems: 'stretch',
          padding: exactPad,
          structuredOrigin: 'grid',
        };

        const orderedGridIds = upgrade.grid.children
          .map((c) => (c.kind === 'leaf' ? c.nodeId : null))
          .filter((id): id is string => id !== null);
        const translatedById = new Map(baseTranslated.map((n) => [n.id, n]));
        const orderedDirectChildren = orderedGridIds
          .map((id) => translatedById.get(id))
          .filter((n): n is DesignNode => n !== undefined)
          .map((n) =>
            normalizeChildForGrid(
              { ...n, parentId: targetContainer.id },
              { fromDifferentParent: false, previousParentMode: 'flex' },
            ),
          );
        const orderedGridIdSet = new Set(orderedDirectChildren.map((n) => n.id));
        const preservedDirect = baseTranslated.filter(
          (n) => n.parentId === targetContainer.id && !orderedGridIdSet.has(n.id),
        );
        const upgradedTarget: DesignNode = {
          ...targetContainer,
          layout: gridLayout,
        };
        const { expanded: localSubtree, descendantIds: attachedDescIds } =
          attachExistingDescendants(
            [upgradedTarget, ...orderedDirectChildren, ...preservedDirect],
            baseTranslated,
          );
        const detachedLocal = localSubtree.map((n) => {
          if (n.id !== targetContainer.id) return n;
          const copy = { ...n };
          delete copy.parentId;
          return copy;
        });
        const solvedLocal = applyAutoLayoutToNodes(detachedLocal, targetContainer.id, tokens);
        const inspection = inspectAutoLayoutConstruction(
          targetContainer,
          allGridRefs,
          solvedLocal,
          tolerancePx,
          { verifyHierarchyIds: detachedLocal.map((n) => n.id) },
        );

        if (inspection.passed) {
          const directIds = new Set<string>([
            targetContainer.id,
            ...baseTranslated
              .filter((n) => n.parentId === targetContainer.id)
              .map((n) => n.id),
          ]);
          const nextNodes = replaceBlockInNodeList(
            baseTranslated,
            directIds,
            attachedDescIds,
            localSubtree,
          );
          return {
            nodes: nextNodes,
            synthesizedFrames: [],
            topLevelIds: [targetContainer.id],
            convertedSubtreeIds: [targetContainer.id],
            requiresAtomicReplace: true,
          };
        }
      }
    }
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
