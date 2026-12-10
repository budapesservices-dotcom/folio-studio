import { getSelectedLayerRootIds } from '../../../core/document/layers';
import { resolveNodeWithTokens } from '../../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  LayoutAlignItems,
  NodeLayoutChildConfig,
  NodeLayoutConfig,
  NodePadding,
} from '../../../core/document/types';
import { applyAutoLayoutToNodes, computeAutoLayoutNodes } from '../autoLayout';
import {
  applySolvedGeometryToNode,
  normalizeChildForFlex,
  normalizeChildForGrid,
} from '../childNormalization';
import {
  computeSelectionSourceSignature,
  isValidSelectionSourceSignature,
} from './canonicalSignature';
import {
  computeBoundsUnion,
  inferSpatialLayoutTree,
} from './structureInference';
import {
  attachExistingDescendants,
  createTransparentWrapperFrame,
  createTransparentWrapperGroup,
  materializeInferredChildren,
} from './treeMaterializer';
import {
  DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
  type AutoLayoutBounds,
  type AutoLayoutConstructedGroup,
  type AutoLayoutConstructionCommitValidationResult,
  type InferredLayoutNode,
  type InferredStructureKind,
  type StructuredSelectionOptions,
  type StructuredSelectionPlan,
  type SynthesizedLayoutContainer,
} from './types';
import { inspectAutoLayoutConstruction } from './visualInspector';

export { computeSelectionSourceSignature };

function getValidParentId(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): string | undefined {
  const pid = node.parentId;
  return pid && pid !== node.id && nodeById.has(pid) ? pid : undefined;
}

function findNearestCommonAncestor(
  rootIds: readonly string[],
  nodeById: ReadonlyMap<string, DesignNode>,
): string | undefined {
  const chains = rootIds.map((id) => {
    const chain: string[] = [];
    let cursor = nodeById.get(id);
    let pid = cursor ? getValidParentId(cursor, nodeById) : undefined;
    const visited = new Set<string>([id]);
    while (pid && !visited.has(pid)) {
      chain.push(pid);
      visited.add(pid);
      cursor = nodeById.get(pid);
      pid = cursor ? getValidParentId(cursor, nodeById) : undefined;
    }
    return chain;
  });

  const firstChain = chains[0] ?? [];
  return firstChain.find((candidate) => chains.every((chain) => chain.includes(candidate)));
}

function allocateRootContainerId(
  rootIds: readonly string[],
  existingIds: ReadonlySet<string>,
  preferredId?: string,
  containerType: 'frame' | 'group' = 'frame',
): string {
  const prefix = containerType === 'group' ? 'group-structured' : 'structured-layout';
  const baseId = preferredId ?? `${prefix}-${rootIds[0] ?? 'group'}`;
  if (!existingIds.has(baseId)) return baseId;
  let suffix = 2;
  while (existingIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-${suffix}`;
}

/**
 * Resolves actual desktop visual geometry from FOLIO's canonical Auto-Layout solver
 * while keeping every original non-geometry property (tokenBindings, literal styles,
 * effects, typography, rotation, etc.) completely intact.
 */
function resolveBaselineVisualNodes(
  nodes: readonly DesignNode[],
  tokens?: DesignTokenCollection,
): DesignNode[] {
  const solved = computeAutoLayoutNodes(nodes, {
    breakpoint: 'desktop',
    tokens,
  });
  if (solved === nodes) {
    return nodes as DesignNode[];
  }
  return nodes.map((original, index) => {
    const computed = solved[index];
    return applySolvedGeometryToNode(
      original,
      computed.x,
      computed.y,
      computed.width,
      computed.height,
    );
  });
}

/**
 * Deterministically checks whether `container` is ALREADY a structured container
 * produced by Flex, Grid, Overlay, or Ambiguous Freeform inference — never relying on
 * node names alone and never misclassifying arbitrary hand-drawn `mode: 'none'` frames.
 */
export function resolveAlreadyStructuredKind(
  container: DesignNode,
  directVisibleChildren: readonly DesignNode[],
  tolerancePx: number,
): InferredStructureKind | null {
  const layout = container.layout;
  if (!layout) return null;

  if (layout.mode === 'flex') return 'flex';
  if (layout.mode === 'grid') return 'grid';

  if (
    layout.mode === 'none' &&
    (layout.structuredOrigin === 'overlay' || layout.structuredOrigin === 'freeform')
  ) {
    // Structural verification: confirm the container still holds an Overlay or Freeform
    // composition (or < 2 visible children, e.g. hidden/off-canvas members) rather than
    // having been manually rearranged into a clean Flex/Grid.
    if (directVisibleChildren.length < 2) {
      return layout.structuredOrigin;
    }
    const reInferred = inferSpatialLayoutTree(directVisibleChildren, {
      allowNestedConstruction: true,
      tolerancePx,
    });
    if (reInferred.kind === 'overlay' || reInferred.kind === 'freeform') {
      return reInferred.kind;
    }
  }

  return null;
}

/**
 * Splices `insertNodes` in place of `removeIdSet` using the exact same last-removed
 * slot semantics as `editorReducer.ts`'s `case 'replace-nodes'`, guaranteeing 100%
 * preview-to-commit paint-order parity.
 */
function spliceNodesAtLastRemovedSlot(
  sourceNodes: readonly DesignNode[],
  removeIdSet: ReadonlySet<string>,
  insertNodes: readonly DesignNode[],
): DesignNode[] {
  let lastRemovedIdx = -1;
  for (let i = 0; i < sourceNodes.length; i += 1) {
    if (removeIdSet.has(sourceNodes[i].id)) {
      lastRemovedIdx = i;
    }
  }
  const beforeSlot: DesignNode[] = [];
  const afterSlot: DesignNode[] = [];
  for (let i = 0; i < sourceNodes.length; i += 1) {
    const node = sourceNodes[i];
    if (removeIdSet.has(node.id)) continue;
    if (lastRemovedIdx === -1 || i <= lastRemovedIdx) {
      beforeSlot.push(node);
    } else {
      afterSlot.push(node);
    }
  }
  return [...beforeSlot, ...insertNodes, ...afterSlot];
}

/**
 * Replaces leaf nodes inside an inferred tree with normalized candidates (only where
 * safe) while preserving the inferred tree topology and exact bounds.
 */
function mapInferredTreeLeaves(
  node: InferredLayoutNode,
  leafReplacementById: ReadonlyMap<string, DesignNode>,
): InferredLayoutNode {
  if (node.kind === 'leaf') {
    const next = leafReplacementById.get(node.nodeId) ?? node.node;
    return {
      kind: 'leaf',
      nodeId: node.nodeId,
      node: next,
      bounds: { x: next.x, y: next.y, width: next.width, height: next.height },
    };
  }
  if (node.kind === 'overlay') {
    const mappedChildren = node.children.map((leaf) => {
      const next = leafReplacementById.get(leaf.nodeId) ?? leaf.node;
      return {
        kind: 'leaf' as const,
        nodeId: leaf.nodeId,
        node: next,
        bounds: { x: next.x, y: next.y, width: next.width, height: next.height },
      };
    });
    return {
      ...node,
      bounds: computeBoundsUnion(mappedChildren.map((c) => c.bounds)),
      children: mappedChildren,
    };
  }
  const mappedChildren = node.children.map((c) =>
    mapInferredTreeLeaves(c, leafReplacementById),
  );
  return {
    ...node,
    bounds: computeBoundsUnion(mappedChildren.map((c) => c.bounds)),
    children: mappedChildren,
  };
}

/**
 * Computes `layoutChild` for the newly synthesized root container when it is being
 * placed inside an active Auto-Layout parent (Flex or Grid) so the parent preserves
 * exact wrapper position/size and never shifts unselected siblings.
 */
function resolveRootLayoutChildInParent(
  commonParent: DesignNode | undefined,
  rootBounds: AutoLayoutBounds,
  baseRootLayoutChild: NodeLayoutChildConfig | undefined,
  tolerancePx: number,
): NodeLayoutChildConfig | undefined {
  const parentLayout = commonParent?.layout;
  if (!commonParent || !parentLayout || parentLayout.mode === 'none') {
    return baseRootLayoutChild;
  }

  const pad = parentLayout.padding ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const innerX = commonParent.x + pad.left;
  const innerY = commonParent.y + pad.top;
  const innerW = Math.max(1, commonParent.width - pad.left - pad.right);
  const innerH = Math.max(1, commonParent.height - pad.top - pad.bottom);

  if (parentLayout.mode === 'flex') {
    const isParentRow =
      parentLayout.direction === 'row' || parentLayout.direction === 'row-reverse';
    const parentAlign = parentLayout.alignItems ?? 'start';
    const crossOrigin = isParentRow ? innerY : innerX;
    const crossSpan = isParentRow ? innerH : innerW;
    const itemCrossStart = isParentRow ? rootBounds.y : rootBounds.x;
    const itemCrossSize = isParentRow ? rootBounds.height : rootBounds.width;

    const expectedCross = (align: LayoutAlignItems): number => {
      if (align === 'center') return crossOrigin + Math.max(0, (crossSpan - itemCrossSize) / 2);
      if (align === 'end') return crossOrigin + Math.max(0, crossSpan - itemCrossSize);
      return crossOrigin;
    };

    let alignSelf: NodeLayoutChildConfig['alignSelf'] = baseRootLayoutChild?.alignSelf;
    const parentAlignErr = Math.abs(expectedCross(parentAlign) - itemCrossStart);
    if (parentAlignErr > 1) {
      const candidates: readonly LayoutAlignItems[] = ['start', 'center', 'end'];
      let bestCandidate: LayoutAlignItems | undefined;
      let bestErr = Infinity;
      for (const candidate of candidates) {
        const err = Math.abs(expectedCross(candidate) - itemCrossStart);
        if (err <= tolerancePx && err < bestErr) {
          bestErr = err;
          bestCandidate = candidate;
        }
      }
      if (bestCandidate) {
        alignSelf = bestCandidate;
      }
    }

    return {
      ...(baseRootLayoutChild ?? {}),
      widthMode: 'fixed',
      heightMode: 'fixed',
      ...(alignSelf !== undefined ? { alignSelf } : {}),
    };
  }

  if (parentLayout.mode === 'grid') {
    const cols = Math.max(1, Math.round(parentLayout.gridColumns ?? 2));
    const colGap = Math.max(0, parentLayout.columnGap ?? parentLayout.gap ?? 0);
    const cellW = Math.max(1, (innerW - colGap * (cols - 1)) / cols);
    const estColSpan = Math.max(
      1,
      Math.min(cols, Math.round((rootBounds.width + colGap) / (cellW + colGap))),
    );
    const expectedSpanW = estColSpan * cellW + (estColSpan - 1) * colGap;
    const useColSpan =
      estColSpan > 1 && Math.abs(expectedSpanW - rootBounds.width) <= tolerancePx + 2;

    return {
      ...(baseRootLayoutChild ?? {}),
      widthMode: useColSpan ? 'fill' : 'fixed',
      heightMode: 'fixed',
      ...(useColSpan ? { gridColumnSpan: estColSpan } : {}),
    };
  }

  return baseRootLayoutChild;
}

function collectAffectedAncestorContext(
  rootIds: readonly string[],
  commonParentId: string | undefined,
  baselineNodes: readonly DesignNode[],
  baselineById: ReadonlyMap<string, DesignNode>,
  selectedSubtreeIdSet: ReadonlySet<string>,
): {
  readonly affectedAncestorIds: string[];
  readonly affectedAutoLayoutRoots: string[];
  readonly affectedBaselineNodes: DesignNode[];
} {
  const affectedAncestorSet = new Set<string>();
  const autoLayoutRootSet = new Set<string>();

  const seedParentIds: string[] = [];
  for (const rootId of rootIds) {
    const node = baselineById.get(rootId);
    const pid = node ? getValidParentId(node, baselineById) : undefined;
    if (pid) seedParentIds.push(pid);
  }
  if (commonParentId) seedParentIds.push(commonParentId);

  for (const startPid of seedParentIds) {
    let cursor: string | undefined = startPid;
    let highestAutoLayoutId: string | undefined;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      affectedAncestorSet.add(cursor);
      const anc = baselineById.get(cursor);
      if (anc?.layout && anc.layout.mode !== 'none') {
        highestAutoLayoutId = cursor;
      }
      cursor = anc ? getValidParentId(anc, baselineById) : undefined;
    }
    if (highestAutoLayoutId) {
      autoLayoutRootSet.add(highestAutoLayoutId);
    }
  }

  const affectedAncestorIds = [...affectedAncestorSet];
  const affectedAutoLayoutRoots = [...autoLayoutRootSet];

  // Collect every ancestor + all of its descendants (excluding selected roots & their descendants)
  const childrenByParent = new Map<string, DesignNode[]>();
  for (const node of baselineNodes) {
    const pid = getValidParentId(node, baselineById);
    if (!pid) continue;
    const list = childrenByParent.get(pid) ?? [];
    list.push(node);
    childrenByParent.set(pid, list);
  }

  const collectedMap = new Map<string, DesignNode>();
  const walkDesc = (id: string) => {
    const node = baselineById.get(id);
    if (!node || collectedMap.has(id)) return;
    if (!selectedSubtreeIdSet.has(id)) {
      collectedMap.set(id, node);
    }
    const kids = childrenByParent.get(id);
    if (!kids) return;
    for (const kid of kids) {
      if (!selectedSubtreeIdSet.has(kid.id)) {
        walkDesc(kid.id);
      }
    }
  };

  for (const ancId of affectedAncestorIds) {
    walkDesc(ancId);
  }

  const affectedBaselineNodes = baselineNodes.filter((n) => collectedMap.has(n.id));
  return { affectedAncestorIds, affectedAutoLayoutRoots, affectedBaselineNodes };
}

function createRootContainerNode(
  containerType: 'frame' | 'group',
  id: string,
  parentId: string | undefined,
  name: string,
  bounds: AutoLayoutBounds,
  layout: NodeLayoutConfig,
  layoutChild: NodeLayoutChildConfig | undefined,
  onCanvas: boolean,
): SynthesizedLayoutContainer {
  if (containerType === 'group') {
    return createTransparentWrapperGroup(id, parentId, name, bounds, layout, layoutChild, onCanvas);
  }
  const frame = createTransparentWrapperFrame(id, parentId, name, bounds, layout, layoutChild);
  return onCanvas ? frame : { ...frame, onCanvas: false };
}

/**
 * Pure, deterministic planner for converting a selection of 2+ canvas layers into a
 * structured container (Horizontal Flex, Vertical Flex, recursive Nested Flex, strict
 * 2D Grid, local Overlay composition, or Ambiguous Freeform container) while preserving
 * exact solved global visual geometry, Z-order, rotation, styling, assets, components,
 * clipping masks, hidden/off-canvas siblings, and descendants.
 *
 * Idempotent across Flex, Grid, Overlay, and Freeform: repeating on an already-structured
 * container or its complete child set returns a safe no-op plan with zero duplicate wrappers.
 */
export function planStructuredLayoutFromSelection(
  nodes: readonly DesignNode[],
  selectedIds: readonly string[],
  options: StructuredSelectionOptions = {},
): StructuredSelectionPlan | null {
  const rawById = new Map(nodes.map((n) => [n.id, n]));
  const paintOrderIndex = new Map(nodes.map((n, idx) => [n.id, idx]));
  const rootIds = getSelectedLayerRootIds(nodes, selectedIds).sort(
    (a, b) => (paintOrderIndex.get(a) ?? 0) - (paintOrderIndex.get(b) ?? 0),
  );

  if (rootIds.length === 0) return null;

  const tolerancePx = options.maxDisplacementTolerancePx ?? DEFAULT_AUTO_LAYOUT_TOLERANCE_PX;
  const allowNested = options.allowNestedConstruction !== false;
  const containerType = options.rootContainerType ?? 'frame';

  // Resolve exact pre-conversion desktop visual geometry via FOLIO's canonical solver
  const baselineNodes = resolveBaselineVisualNodes(nodes, options.tokens);
  const baselineById = new Map(baselineNodes.map((n) => [n.id, n]));

  const allRootNodes = rootIds
    .map((id) => baselineById.get(id))
    .filter((n): n is DesignNode => n !== undefined);
  if (allRootNodes.length === 0) return null;

  const visibleRoots = allRootNodes.filter((n) => n.visible && n.onCanvas !== false);
  const hiddenOrOffCanvasRoots = allRootNodes.filter((n) => !n.visible || n.onCanvas === false);

  // Idempotency guard 1: single already-structured container (Flex, Grid, Overlay, or Freeform)
  if (allRootNodes.length === 1) {
    const single = allRootNodes[0];
    const directVisibleChildren = baselineNodes.filter(
      (n) => n.parentId === single.id && n.visible && n.onCanvas !== false,
    );
    const structuredKind = resolveAlreadyStructuredKind(
      single,
      directVisibleChildren,
      tolerancePx,
    );
    if (structuredKind) {
      const inspection = inspectAutoLayoutConstruction(
        single,
        directVisibleChildren,
        baselineNodes,
        tolerancePx,
        { enforceFullZOrder: single.layout?.mode === 'none' },
      );
      return {
        rootContainerId: single.id,
        rootMode: single.layout?.mode ?? 'none',
        inferredKind: structuredKind,
        confidence: 1,
        isMultiLevel: false,
        isNoOpAlreadyStructured: true,
        ...(getValidParentId(single, rawById) ? { parentId: getValidParentId(single, rawById) } : {}),
        selectedRootIds: [single.id],
        synthesizedFrames: [],
        groups: [],
        previewNodes: [...nodes],
        visualInspection: inspection,
        sourceSignature: computeSelectionSourceSignature(nodes, [single.id], options.tokens),
      };
    }
    return null;
  }

  // Idempotency guard 2: all selected roots are already the complete child set of one structured container
  const firstParentId = getValidParentId(allRootNodes[0], baselineById);
  if (
    firstParentId &&
    allRootNodes.every((n) => getValidParentId(n, baselineById) === firstParentId)
  ) {
    const sharedParent = baselineById.get(firstParentId);
    if (sharedParent) {
      const directAllChildren = baselineNodes.filter((n) => n.parentId === firstParentId);
      const directVisibleChildren = directAllChildren.filter(
        (n) => n.visible && n.onCanvas !== false,
      );
      const coversParentChildren =
        directAllChildren.length === allRootNodes.length ||
        (hiddenOrOffCanvasRoots.length === 0 &&
          directVisibleChildren.length === visibleRoots.length);
      if (coversParentChildren) {
        const structuredKind = resolveAlreadyStructuredKind(
          sharedParent,
          directVisibleChildren,
          tolerancePx,
        );
        if (structuredKind) {
          const inspection = inspectAutoLayoutConstruction(
            sharedParent,
            directVisibleChildren,
            baselineNodes,
            tolerancePx,
            { enforceFullZOrder: sharedParent.layout?.mode === 'none' },
          );
          return {
            rootContainerId: sharedParent.id,
            rootMode: sharedParent.layout?.mode ?? 'none',
            inferredKind: structuredKind,
            confidence: 1,
            isMultiLevel: false,
            isNoOpAlreadyStructured: true,
            ...(getValidParentId(sharedParent, rawById)
              ? { parentId: getValidParentId(sharedParent, rawById) }
              : {}),
            selectedRootIds: rootIds,
            synthesizedFrames: [],
            groups: [],
            previewNodes: [...nodes],
            visualInspection: inspection,
            sourceSignature: computeSelectionSourceSignature(nodes, rootIds, options.tokens),
          };
        }
      }
    }
  }

  const commonParentId = findNearestCommonAncestor(rootIds, baselineById);
  const commonParent = commonParentId ? baselineById.get(commonParentId) : undefined;
  const previousParentMode = commonParent?.layout?.mode ?? 'none';

  const pad: NodePadding = options.padding
    ? { ...options.padding }
    : { top: 0, right: 0, bottom: 0, left: 0 };

  const existingIds = new Set<string>(nodes.map((n) => n.id));
  const rootContainerId = allocateRootContainerId(
    rootIds,
    existingIds,
    options.rootFrameId,
    containerType,
  );
  existingIds.add(rootContainerId);

  const rootIdSet = new Set(rootIds);
  const { expanded: baselineSelectedSubtree } = attachExistingDescendants(
    allRootNodes,
    baselineNodes,
  );
  const selectedSubtreeIdSet = new Set(baselineSelectedSubtree.map((n) => n.id));

  // External siblings at commonParentId that clip-mask to one of the grouped roots get rebound
  const reboundClipNodes = baselineNodes.filter(
    (n) =>
      !selectedSubtreeIdSet.has(n.id) &&
      n.clipMaskBaseId !== undefined &&
      rootIdSet.has(n.clipMaskBaseId) &&
      getValidParentId(n, baselineById) === commonParentId,
  );
  const reboundClipNodeIds = reboundClipNodes.map((n) => n.id);
  const allowedReboundClipMaskBaseIds = new Map<string, string>(
    reboundClipNodeIds.map((id) => [id, rootContainerId]),
  );

  // Collect all affected ancestors & unselected siblings for full post-solve inspection
  const { affectedAncestorIds, affectedAutoLayoutRoots, affectedBaselineNodes } =
    collectAffectedAncestorContext(
      rootIds,
      commonParentId,
      baselineNodes,
      baselineById,
      selectedSubtreeIdSet,
    );

  const onCanvasFlag = allRootNodes.some((n) => n.onCanvas !== false);

  // Helper that builds a complete candidate plan for a given mode & node list, solves
  // affected ancestors + root, and runs full visual inspection against `baselineNodes`.
  const buildCandidatePlan = (params: {
    readonly rootMode: 'flex' | 'grid' | 'none';
    readonly inferredKind: InferredStructureKind;
    readonly confidence: number;
    readonly fallbackReason?: string;
    readonly rootName: string;
    readonly rootLayout: NodeLayoutConfig;
    readonly baseRootLayoutChild?: NodeLayoutChildConfig;
    readonly contentBounds: AutoLayoutBounds;
    readonly orderedVisibleNodes: readonly DesignNode[];
    readonly nestedContainers: readonly SynthesizedLayoutContainer[];
    readonly nestedGroups: readonly AutoLayoutConstructedGroup[];
  }): StructuredSelectionPlan => {
    const rootBounds: AutoLayoutBounds = {
      x: params.contentBounds.x - pad.left,
      y: params.contentBounds.y - pad.top,
      width: Math.max(1, params.contentBounds.width + pad.left + pad.right),
      height: Math.max(1, params.contentBounds.height + pad.top + pad.bottom),
    };

    const resolvedRootLayoutChild = resolveRootLayoutChildInParent(
      commonParent,
      rootBounds,
      params.baseRootLayoutChild,
      tolerancePx,
    );

    const rootNode = createRootContainerNode(
      containerType,
      rootContainerId,
      commonParentId,
      params.rootName,
      rootBounds,
      params.rootLayout,
      resolvedRootLayoutChild,
      onCanvasFlag,
    );

    // Reparent hidden/off-canvas selected roots directly under rootContainerId so ZERO layers are lost
    const reparentedHiddenRoots: DesignNode[] = hiddenOrOffCanvasRoots.map((h) => ({
      ...h,
      parentId: rootContainerId,
    }));

    const combinedOrderedChildren: DesignNode[] = [
      ...params.orderedVisibleNodes,
      ...reparentedHiddenRoots,
    ];

    const { expanded: expandedTree, descendantIds } = attachExistingDescendants(
      [rootNode, ...combinedOrderedChildren],
      baselineNodes,
    );

    const removeIdSet = new Set<string>([
      ...selectedSubtreeIdSet,
      ...descendantIds,
      ...reboundClipNodeIds,
    ]);

    const reboundInserts: DesignNode[] = reboundClipNodes.map((n) => ({
      ...n,
      clipMaskBaseId: rootContainerId,
    }));

    // Build candidate document using exact editorReducer replace-nodes insertion semantics
    const candidateNodes = spliceNodesAtLastRemovedSlot(
      baselineNodes,
      removeIdSet,
      [...expandedTree, ...reboundInserts],
    );

    // Solve from outermost affected Auto-Layout ancestors (plus rootContainerId when needed)
    const solveRootIds: string[] = [...affectedAutoLayoutRoots];
    if (params.rootMode !== 'none' && affectedAutoLayoutRoots.length === 0) {
      solveRootIds.push(rootContainerId);
    }

    let solvedNodes = candidateNodes;
    for (const solveId of solveRootIds) {
      solvedNodes = applyAutoLayoutToNodes(solvedNodes, solveId, options.tokens);
    }

    const candidateById = new Map(candidateNodes.map((n) => [n.id, n]));
    const finalPreviewNodes = solvedNodes.map((node) => {
      const candidate = candidateById.get(node.id);
      if (candidate && candidate.layoutChild !== node.layoutChild) {
        return { ...node, layoutChild: candidate.layoutChild };
      }
      return node;
    });

    const allSynthesizedContainers: SynthesizedLayoutContainer[] = [
      rootNode,
      ...params.nestedContainers,
    ];
    const rootGroup: AutoLayoutConstructedGroup = {
      id: rootContainerId,
      name: params.rootName,
      mode: params.rootMode,
      structureKind: params.inferredKind,
      direction: params.rootLayout.direction,
      gap: params.rootLayout.gap,
      padding: pad,
      alignItems: params.rootLayout.alignItems ?? 'start',
      justifyContent: params.rootLayout.justifyContent ?? 'start',
      bounds: rootBounds,
      childIds: combinedOrderedChildren
        .filter((n) => n.parentId === rootContainerId)
        .map((n) => n.id),
      isSynthesizedWrapper: true,
    };

    const verifyHierarchyIds = [
      rootContainerId,
      ...allSynthesizedContainers.map((c) => c.id),
      ...allRootNodes.map((r) => r.id),
      ...descendantIds,
      ...reboundClipNodeIds,
    ];

    const visualInspection = inspectAutoLayoutConstruction(
      rootNode,
      visibleRoots,
      finalPreviewNodes,
      tolerancePx,
      {
        additionalBaselineNodes: [
          ...affectedBaselineNodes,
          ...reboundClipNodes,
        ],
        affectedAncestorIds,
        allowedReboundClipMaskBaseIds,
        enforceFullZOrder: params.rootMode === 'none',
        verifyHierarchyIds,
      },
    );

    return {
      rootContainerId,
      rootMode: params.rootMode,
      inferredKind: params.inferredKind,
      confidence: params.confidence,
      isMultiLevel: params.nestedContainers.length > 0,
      isNoOpAlreadyStructured: false,
      ...(params.fallbackReason ? { fallbackReason: params.fallbackReason } : {}),
      ...(commonParentId ? { parentId: commonParentId } : {}),
      selectedRootIds: rootIds,
      synthesizedFrames: allSynthesizedContainers,
      groups: [rootGroup, ...params.nestedGroups],
      previewNodes: finalPreviewNodes,
      visualInspection,
      sourceSignature: computeSelectionSourceSignature(nodes, rootIds, options.tokens),
      ...(reboundClipNodeIds.length > 0 ? { reboundClipNodeIds } : {}),
    };
  };

  // Helper for Freeform/Overlay plan using strictly actual visual bounds & untouched child geometry
  const buildFreeformOrOverlayPlan = (
    kind: 'overlay' | 'freeform',
    confidence: number,
    fallbackReason?: string,
  ): StructuredSelectionPlan => {
    const geometrySource = visibleRoots.length > 0 ? visibleRoots : allRootNodes;
    const actualBounds = computeBoundsUnion(
      geometrySource.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
    );
    const rootName =
      options.rootName ??
      (kind === 'overlay' ? 'Overlay Composition' : 'Freeform Group');
    const rootLayout: NodeLayoutConfig = {
      mode: 'none',
      direction: 'column',
      gap: 0,
      padding: pad,
      structuredOrigin: kind,
    };
    const reparentedVisible = visibleRoots.map((n) => ({
      ...n,
      parentId: rootContainerId,
    }));
    return buildCandidatePlan({
      rootMode: 'none',
      inferredKind: kind,
      confidence,
      fallbackReason,
      rootName,
      rootLayout,
      contentBounds: actualBounds,
      orderedVisibleNodes: reparentedVisible,
      nestedContainers: [],
      nestedGroups: [],
    });
  };

  // If fewer than 2 visible on-canvas roots were selected (e.g. hidden/off-canvas layers included),
  // wrap all selected roots safely in a Freeform container without discarding any layer.
  if (visibleRoots.length < 2) {
    return buildFreeformOrOverlayPlan(
      'freeform',
      1,
      'Fewer than 2 visible on-canvas layers selected; preserved safely as Freeform.',
    );
  }

  // Run Structure Inference directly on actual pre-conversion solved visual geometry
  const actualVisualBounds = computeBoundsUnion(
    visibleRoots.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );
  const inferred = inferSpatialLayoutTree(visibleRoots, {
    allowNestedConstruction: allowNested,
    tolerancePx,
    parentContentBounds: actualVisualBounds,
  });

  // Overlay or Ambiguous Freeform: ZERO normalization, exact actual geometry for both wrapper and children!
  if (inferred.kind === 'overlay' || inferred.kind === 'freeform' || inferred.kind === 'leaf') {
    const kind = inferred.kind === 'overlay' ? 'overlay' : 'freeform';
    const confidence = inferred.kind === 'leaf' ? 1 : inferred.confidence;
    const reason = inferred.kind === 'leaf' ? undefined : inferred.reason;
    return buildFreeformOrOverlayPlan(kind, confidence, reason);
  }

  // Flex or Grid candidate: normalize children safely without hiding destructive dimension jumps
  const safeNormalizedById = new Map<string, DesignNode>();
  for (const child of visibleRoots) {
    const resolvedForMeasure =
      child.type === 'text' && options.tokens && child.tokenBindings
        ? resolveNodeWithTokens(child, options.tokens)
        : child;
    const normalized = normalizeChildForFlex(child, {
      fromDifferentParent: true,
      previousParentMode,
      maxMeasureWidth: actualVisualBounds.width,
      measureStyleOverride:
        resolvedForMeasure.type === 'text' ? resolvedForMeasure.style : undefined,
    });
    const sizeDelta = Math.max(
      Math.abs(normalized.width - child.width),
      Math.abs(normalized.height - child.height),
    );
    if (sizeDelta > tolerancePx) {
      // Preserve actual visual dimensions instead of silently shrinking/expanding text boxes
      const preserved: DesignNode = {
        ...child,
        layoutChild: {
          ...(normalized.layoutChild ?? {}),
          widthMode: 'fixed',
          heightMode: 'fixed',
        },
      };
      safeNormalizedById.set(child.id, preserved);
    } else {
      safeNormalizedById.set(child.id, normalized);
    }
  }

  const normalizedTree = mapInferredTreeLeaves(inferred, safeNormalizedById);
  const normalizedContentBounds = computeBoundsUnion(
    visibleRoots.map((r) => {
      const n = safeNormalizedById.get(r.id) ?? r;
      return { x: n.x, y: n.y, width: n.width, height: n.height };
    }),
  );

  let structuredPlan: StructuredSelectionPlan;

  if (normalizedTree.kind === 'grid') {
    const rootLayout: NodeLayoutConfig = {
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
    const mat = materializeInferredChildren(normalizedTree.children, {
      idPrefix: rootContainerId,
      parentId: rootContainerId,
      parentDirection: 'row',
      parentContentBounds: normalizedContentBounds,
      previousParentMode,
      existingIds,
      createFrameId: options.createFrameId,
      wrapperContainerType: containerType,
    });
    const orderedGridNodes = mat.orderedTreeNodes.map((n) =>
      n.parentId === rootContainerId
        ? normalizeChildForGrid(n, { fromDifferentParent: true, previousParentMode })
        : n,
    );
    structuredPlan = buildCandidatePlan({
      rootMode: 'grid',
      inferredKind: 'grid',
      confidence: normalizedTree.confidence,
      rootName: options.rootName ?? 'Grid Section',
      rootLayout,
      contentBounds: normalizedContentBounds,
      orderedVisibleNodes: orderedGridNodes,
      nestedContainers: mat.synthesizedContainers,
      nestedGroups: mat.groups,
    });
  } else if (normalizedTree.kind === 'flex') {
    const isRow =
      normalizedTree.direction === 'row' || normalizedTree.direction === 'row-reverse';
    const rootLayout: NodeLayoutConfig = {
      mode: 'flex',
      direction: normalizedTree.direction,
      wrap: 'nowrap',
      justifyContent: normalizedTree.justifyContent,
      alignItems: normalizedTree.alignItems,
      gap: normalizedTree.gap,
      padding: pad,
      structuredOrigin: 'flex',
    };
    const baseRootLayoutChild: NodeLayoutChildConfig | undefined =
      normalizedTree.justifyContent === 'space-between'
        ? {
            widthMode: isRow ? 'fixed' : 'hug',
            heightMode: isRow ? 'hug' : 'fixed',
          }
        : undefined;
    const mat = materializeInferredChildren(
      normalizedTree.children,
      {
        idPrefix: rootContainerId,
        parentId: rootContainerId,
        parentDirection: normalizedTree.direction,
        parentContentBounds: normalizedContentBounds,
        previousParentMode,
        existingIds,
        createFrameId: options.createFrameId,
        wrapperContainerType: containerType,
      },
      normalizedTree.childAlignSelf,
    );
    structuredPlan = buildCandidatePlan({
      rootMode: 'flex',
      inferredKind: 'flex',
      confidence: normalizedTree.confidence,
      rootName: options.rootName ?? (isRow ? 'Row Stack' : 'Column Stack'),
      rootLayout,
      baseRootLayoutChild,
      contentBounds: normalizedContentBounds,
      orderedVisibleNodes: mat.orderedTreeNodes,
      nestedContainers: mat.synthesizedContainers,
      nestedGroups: mat.groups,
    });
  } else {
    return buildFreeformOrOverlayPlan('freeform', 0.25);
  }

  // If Flex/Grid candidate exceeds visual tolerance in a Freeform context (no active Auto-Layout
  // ancestor was disrupted), fall back cleanly to Freeform using exact visual geometry instead of
  // forcing a broken Flex/Grid layout. When inside an Auto-Layout ancestor that cannot preserve
  // parent/sibling geometry, keep the BLOCKED plan so commit rejects atomically!
  if (!structuredPlan.visualInspection.passed && affectedAutoLayoutRoots.length === 0) {
    const reason =
      structuredPlan.visualInspection.blockingReasons[0] ??
      'Inferred Flex/Grid exceeded visual preservation tolerance; fell back safely to Freeform.';
    return buildFreeformOrOverlayPlan('freeform', 0.25, reason);
  }

  return structuredPlan;
}

/**
 * Validates a `StructuredSelectionPlan` against live document nodes before atomic commit.
 * Fail-closed on invalid plans, stale source signatures, locked targets, tampered visual
 * inspection, missing descendants, duplicate/colliding IDs, out-of-scope mutations, or
 * invalid parent-child hierarchy/paint order.
 */
export function validateStructuredSelectionCommit(
  beforeNodes: readonly DesignNode[],
  plan: StructuredSelectionPlan | null | undefined,
  options: StructuredSelectionOptions = {},
): AutoLayoutConstructionCommitValidationResult {
  if (
    !plan ||
    typeof plan.rootContainerId !== 'string' ||
    !plan.rootContainerId ||
    !Array.isArray(plan.selectedRootIds) ||
    plan.selectedRootIds.length === 0 ||
    !Array.isArray(plan.previewNodes) ||
    !Array.isArray(plan.synthesizedFrames) ||
    !plan.visualInspection
  ) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason: 'Cannot commit structured layout: selection plan is missing or invalid.',
    };
  }

  if (!isValidSelectionSourceSignature(plan.sourceSignature)) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason: 'Cannot commit structured layout: missing or invalid source signature.',
    };
  }

  const liveSignature = computeSelectionSourceSignature(
    beforeNodes,
    plan.selectedRootIds,
    options.tokens,
  );
  if (liveSignature !== plan.sourceSignature) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason:
        'Cannot commit structured layout: selected layers, context, or design tokens changed since preview.',
    };
  }

  if (plan.isNoOpAlreadyStructured) {
    return {
      ok: true,
      payload: {
        removeIds: [],
        insertNodes: [],
        selectIds: [plan.rootContainerId],
      },
      visualInspection: plan.visualInspection,
    };
  }

  const beforeById = new Map(beforeNodes.map((n) => [n.id, n]));
  const selectedRoots = plan.selectedRootIds
    .map((id) => beforeById.get(id))
    .filter((n): n is DesignNode => n !== undefined);

  if (selectedRoots.length !== plan.selectedRootIds.length) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason: 'Cannot commit structured layout: one or more selected layers no longer exist.',
    };
  }

  const { expanded: beforeSubtree } = attachExistingDescendants(selectedRoots, beforeNodes);
  const reboundClipIds = plan.reboundClipNodeIds ?? [];
  const reboundClipNodes = reboundClipIds
    .map((id) => beforeById.get(id))
    .filter((n): n is DesignNode => n !== undefined);
  if (reboundClipNodes.length !== reboundClipIds.length) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason: 'Cannot commit structured layout: rebound clipping layer no longer exists.',
    };
  }

  // Locked target guard: reject explicitly if any selected root, descendant, or rebound node is locked
  const lockedNode = [...beforeSubtree, ...reboundClipNodes].find((n) => n.locked);
  if (lockedNode) {
    return {
      ok: false,
      code: 'LOCKED_TARGET',
      reason: `Cannot group or restructure locked layer "${lockedNode.name}". Unlock it first.`,
    };
  }

  const removeIdSet = new Set<string>([
    ...beforeSubtree.map((n) => n.id),
    ...reboundClipIds,
  ]);
  const survivingIdSet = new Set<string>(
    beforeNodes.filter((n) => !removeIdSet.has(n.id)).map((n) => n.id),
  );

  // Verify synthesized containers have unique IDs and zero collisions with retained nodes
  const synthesizedIdSet = new Set<string>();
  for (const synth of plan.synthesizedFrames) {
    if (!synth.id || synthesizedIdSet.has(synth.id)) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: duplicate synthesized container ID "${synth.id}".`,
      };
    }
    if (survivingIdSet.has(synth.id) || removeIdSet.has(synth.id)) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: synthesized container ID "${synth.id}" collides with an existing layer.`,
      };
    }
    synthesizedIdSet.add(synth.id);
  }
  if (!synthesizedIdSet.has(plan.rootContainerId)) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason: 'Cannot commit structured layout: root container is missing from synthesizedFrames.',
    };
  }

  // Extract transaction insertNodes and verify exact scope, completeness, and zero duplicates
  const insertNodes: DesignNode[] = [];
  const insertIdCounts = new Map<string, number>();
  for (const node of plan.previewNodes) {
    if (removeIdSet.has(node.id) || synthesizedIdSet.has(node.id)) {
      insertNodes.push(node);
      insertIdCounts.set(node.id, (insertIdCounts.get(node.id) ?? 0) + 1);
    }
  }

  for (const [id, count] of insertIdCounts.entries()) {
    if (count !== 1) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: node "${id}" appeared ${count} times in commit payload.`,
      };
    }
  }

  for (const synthId of synthesizedIdSet) {
    if (insertIdCounts.get(synthId) !== 1) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: synthesized container "${synthId}" must appear exactly once.`,
      };
    }
  }

  for (const node of beforeSubtree) {
    if (insertIdCounts.get(node.id) !== 1) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: layer "${node.name}" or its descendant is missing from commit payload.`,
      };
    }
  }

  for (const reboundId of reboundClipIds) {
    if (insertIdCounts.get(reboundId) !== 1) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: rebound clipping layer "${reboundId}" is missing from commit payload.`,
      };
    }
  }

  // Verify no out-of-scope untouched node was deleted or altered by the commit payload
  const expectedInsertCount = removeIdSet.size + synthesizedIdSet.size;
  if (insertNodes.length !== expectedInsertCount) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason: 'Cannot commit structured layout: payload node count does not match transaction scope.',
    };
  }

  // Simulate exact post-commit document array and validate parent references, cycles, and paint order
  const simulatedAfterNodes = spliceNodesAtLastRemovedSlot(beforeNodes, removeIdSet, insertNodes);
  const simulatedById = new Map<string, DesignNode>();
  const simulatedIndexById = new Map<string, number>();
  for (let i = 0; i < simulatedAfterNodes.length; i += 1) {
    const n = simulatedAfterNodes[i];
    if (simulatedById.has(n.id)) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: duplicate ID "${n.id}" in post-commit document.`,
      };
    }
    simulatedById.set(n.id, n);
    simulatedIndexById.set(n.id, i);
  }

  for (const inserted of insertNodes) {
    if (!inserted.parentId) continue;
    if (inserted.parentId === inserted.id) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: layer "${inserted.id}" cannot parent itself.`,
      };
    }
    if (!simulatedById.has(inserted.parentId)) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: layer "${inserted.id}" references missing parent "${inserted.parentId}".`,
      };
    }
    if ((simulatedIndexById.get(inserted.parentId) ?? 0) > (simulatedIndexById.get(inserted.id) ?? 0)) {
      return {
        ok: false,
        code: 'INVALID_PLAN',
        reason: `Cannot commit structured layout: layer "${inserted.id}" precedes its parent "${inserted.parentId}" in paint order.`,
      };
    }
    const visited = new Set<string>([inserted.id]);
    let cursor: string | null | undefined = inserted.parentId;
    while (cursor) {
      if (visited.has(cursor)) {
        return {
          ok: false,
          code: 'INVALID_PLAN',
          reason: `Cannot commit structured layout: parent-child cycle detected at "${inserted.id}".`,
        };
      }
      visited.add(cursor);
      cursor = simulatedById.get(cursor)?.parentId;
    }
  }

  // Live visual inspection re-verification (prevents tampered or bypassed visual checks)
  const baselineNodes = resolveBaselineVisualNodes(beforeNodes, options.tokens);
  const baselineById = new Map(baselineNodes.map((n) => [n.id, n]));
  const baselineVisibleRoots = plan.selectedRootIds
    .map((id) => baselineById.get(id))
    .filter((n): n is DesignNode => n !== undefined && n.visible && n.onCanvas !== false);
  const rootInInsert = simulatedById.get(plan.rootContainerId);
  const selectedSubtreeIdSet = new Set(beforeSubtree.map((n) => n.id));
  const commonParentId = findNearestCommonAncestor(plan.selectedRootIds, baselineById);
  const { affectedAncestorIds, affectedBaselineNodes } = collectAffectedAncestorContext(
    plan.selectedRootIds,
    commonParentId,
    baselineNodes,
    baselineById,
    selectedSubtreeIdSet,
  );
  const allowedReboundMap = new Map<string, string>(
    reboundClipIds.map((id) => [id, plan.rootContainerId]),
  );

  const tolerancePx =
    options.maxDisplacementTolerancePx ?? plan.visualInspection.tolerancePx ?? DEFAULT_AUTO_LAYOUT_TOLERANCE_PX;
  const solvedSimulatedAfterNodes = resolveBaselineVisualNodes(
    simulatedAfterNodes,
    options.tokens,
  );
  const solvedRootInAfter =
    solvedSimulatedAfterNodes.find((n) => n.id === plan.rootContainerId) ?? rootInInsert;

  const liveInspection = solvedRootInAfter
    ? inspectAutoLayoutConstruction(
        rootInInsert ?? solvedRootInAfter,
        baselineVisibleRoots,
        solvedSimulatedAfterNodes,
        tolerancePx,
        {
          additionalBaselineNodes: [
            ...affectedBaselineNodes,
            ...reboundClipIds
              .map((id) => baselineById.get(id))
              .filter((n): n is DesignNode => n !== undefined),
          ],
          affectedAncestorIds,
          allowedReboundClipMaskBaseIds: allowedReboundMap,
          enforceFullZOrder: plan.rootMode === 'none',
          verifyHierarchyIds: insertNodes.map((n) => n.id),
        },
      )
    : plan.visualInspection;

  const planBlocked =
    !plan.visualInspection.passed || plan.visualInspection.status === 'BLOCKED';
  const liveBlocked = !liveInspection.passed || liveInspection.status === 'BLOCKED';

  if (planBlocked || liveBlocked) {
    const blockingReport = planBlocked ? plan.visualInspection : liveInspection;
    const primaryReason =
      blockingReport.blockingReasons[0] ??
      blockingReport.summaryText ??
      'Visual preservation inspection blocked commit.';
    return {
      ok: false,
      code: 'VISUAL_INSPECTION_BLOCKED',
      reason: `Structured layout blocked: ${primaryReason}`,
      visualInspection: blockingReport,
    };
  }

  return {
    ok: true,
    payload: {
      removeIds: [...removeIdSet],
      insertNodes,
      selectIds: [plan.rootContainerId],
    },
    visualInspection: liveInspection,
  };
}
