import { getSelectedLayerRootIds } from '../../../core/document/layers';
import { resolveNodeWithTokens } from '../../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  FrameNode,
  LayoutDirection,
  NodeLayoutChildConfig,
  NodeLayoutConfig,
  NodePadding,
} from '../../../core/document/types';
import { applyAutoLayoutToNodes } from '../autoLayout';
import {
  normalizeChildForFlex,
  normalizeChildForGrid,
} from '../childNormalization';
import {
  computeBoundsUnion,
  inferSpatialLayoutTree,
} from './structureInference';
import {
  attachExistingDescendants,
  createTransparentWrapperFrame,
  materializeInferredChildren,
} from './treeMaterializer';
import type {
  AutoLayoutConstructedGroup,
  AutoLayoutConstructionCommitValidationResult,
  StructuredSelectionOptions,
  StructuredSelectionPlan,
} from './types';
import { inspectAutoLayoutConstruction } from './visualInspector';

const SELECTION_SIGNATURE_PREFIX = 'sl-sig-v1:';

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

function computeSelectionSourceSignature(
  nodes: readonly DesignNode[],
  rootIds: readonly string[],
  tokens?: DesignTokenCollection,
): string {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const selectedRoots = rootIds
    .map((id) => byId.get(id))
    .filter((n): n is DesignNode => n !== undefined);
  const { expanded } = attachExistingDescendants(selectedRoots, nodes);
  const activeTheme = tokens?.activeThemeId ?? null;
  const payload = JSON.stringify({
    rootIds,
    activeTheme,
    nodes: expanded.map((n) => ({
      id: n.id,
      type: n.type,
      parentId: n.parentId ?? null,
      x: n.x,
      y: n.y,
      width: n.width,
      height: n.height,
      rotation: n.rotation,
      visible: n.visible,
      locked: n.locked,
      layout: n.layout ?? null,
      layoutChild: n.layoutChild ?? null,
      tokenBindings: n.tokenBindings ?? null,
    })),
  });
  return `${SELECTION_SIGNATURE_PREFIX}${payload}`;
}

function allocateRootContainerId(
  rootIds: readonly string[],
  existingIds: ReadonlySet<string>,
  preferredId?: string,
): string {
  const baseId = preferredId ?? `structured-layout-${rootIds[0] ?? 'group'}`;
  if (!existingIds.has(baseId)) return baseId;
  let suffix = 2;
  while (existingIds.has(`${baseId}-${suffix}`)) {
    suffix += 1;
  }
  return `${baseId}-${suffix}`;
}

/**
 * Pure, deterministic planner for converting a freeform selection of 2+ canvas layers
 * into a structured root Frame (Horizontal Flex, Vertical Flex, recursive Nested Flex,
 * strict 2D Grid, local Overlay Frame, or Ambiguous Freeform Frame) while preserving
 * exact global visual geometry, Z-order, rotation, styling, and descendants.
 *
 * Idempotent: repeating on an already-structured container returns a safe no-op plan
 * instead of creating duplicate wrappers.
 */
export function planStructuredLayoutFromSelection(
  nodes: readonly DesignNode[],
  selectedIds: readonly string[],
  options: StructuredSelectionOptions = {},
): StructuredSelectionPlan | null {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const paintOrderIndex = new Map(nodes.map((n, idx) => [n.id, idx]));
  const rootIds = getSelectedLayerRootIds(nodes, selectedIds).sort(
    (a, b) => (paintOrderIndex.get(a) ?? 0) - (paintOrderIndex.get(b) ?? 0),
  );

  if (rootIds.length === 0) return null;

  const rootNodes = rootIds
    .map((id) => nodeById.get(id))
    .filter((n): n is DesignNode => n !== undefined && n.visible && n.onCanvas !== false);

  if (rootNodes.length === 0) return null;

  const tolerancePx = options.maxDisplacementTolerancePx ?? 4;
  const allowNested = options.allowNestedConstruction !== false;

  // Idempotency guard 1: single already-structured Auto-Layout container -> no duplicate wrapper
  if (rootNodes.length === 1) {
    const single = rootNodes[0];
    if (single.layout && (single.layout.mode === 'flex' || single.layout.mode === 'grid')) {
      const directChildren = nodes.filter(
        (n) => n.parentId === single.id && n.visible && n.onCanvas !== false,
      );
      const inspection = inspectAutoLayoutConstruction(single, directChildren, nodes, tolerancePx);
      return {
        rootContainerId: single.id,
        rootMode: single.layout.mode,
        inferredKind: single.layout.mode,
        confidence: 1,
        isMultiLevel: false,
        isNoOpAlreadyStructured: true,
        parentId: getValidParentId(single, nodeById),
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

  // Idempotency guard 2: all selected roots are already the full child set of one structured container
  const firstParentId = getValidParentId(rootNodes[0], nodeById);
  if (
    firstParentId &&
    rootNodes.every((n) => getValidParentId(n, nodeById) === firstParentId)
  ) {
    const sharedParent = nodeById.get(firstParentId);
    if (
      sharedParent?.layout &&
      (sharedParent.layout.mode === 'flex' || sharedParent.layout.mode === 'grid')
    ) {
      const siblingCount = nodes.filter(
        (n) => n.parentId === firstParentId && n.visible && n.onCanvas !== false,
      ).length;
      if (siblingCount === rootNodes.length) {
        const inspection = inspectAutoLayoutConstruction(
          sharedParent,
          rootNodes,
          nodes,
          tolerancePx,
        );
        return {
          rootContainerId: sharedParent.id,
          rootMode: sharedParent.layout.mode,
          inferredKind: sharedParent.layout.mode,
          confidence: 1,
          isMultiLevel: false,
          isNoOpAlreadyStructured: true,
          parentId: getValidParentId(sharedParent, nodeById),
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

  const commonParentId = findNearestCommonAncestor(rootIds, nodeById);
  const commonParent = commonParentId ? nodeById.get(commonParentId) : undefined;
  const previousParentMode = commonParent?.layout?.mode ?? 'none';

  const rawUnionBounds = computeBoundsUnion(
    rootNodes.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );

  // Pre-normalize selected roots cleanly (factory 560x100 text boxes hug tightly, manual text preserved)
  const normalizedRoots = rootNodes.map((child) => {
    const resolvedForMeasure =
      child.type === 'text' && options.tokens && child.tokenBindings
        ? resolveNodeWithTokens(child, options.tokens)
        : child;
    return normalizeChildForFlex(child, {
      fromDifferentParent: true,
      previousParentMode,
      maxMeasureWidth: rawUnionBounds.width,
      measureStyleOverride:
        resolvedForMeasure.type === 'text' ? resolvedForMeasure.style : undefined,
    });
  });

  const contentBounds = computeBoundsUnion(
    normalizedRoots.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );
  const pad: NodePadding = options.padding
    ? { ...options.padding }
    : { top: 0, right: 0, bottom: 0, left: 0 };

  const rootBounds = {
    x: contentBounds.x - pad.left,
    y: contentBounds.y - pad.top,
    width: Math.max(1, contentBounds.width + pad.left + pad.right),
    height: Math.max(1, contentBounds.height + pad.top + pad.bottom),
  };

  const existingIds = new Set<string>(nodes.map((n) => n.id));
  const rootContainerId = allocateRootContainerId(rootIds, existingIds, options.rootFrameId);
  existingIds.add(rootContainerId);

  const inferred = inferSpatialLayoutTree(normalizedRoots, {
    allowNestedConstruction: allowNested,
    tolerancePx,
    parentContentBounds: contentBounds,
  });

  let rootMode: 'flex' | 'grid' | 'none' = 'none';
  let rootLayout: NodeLayoutConfig;
  let rootLayoutChild: NodeLayoutChildConfig | undefined;
  let rootName = options.rootName ?? 'Auto Layout';
  let orderedTreeNodes: DesignNode[] = [];
  let synthesizedFrames: FrameNode[] = [];
  let groups: AutoLayoutConstructedGroup[] = [];
  let fallbackReason: string | undefined;

  if (inferred.kind === 'grid') {
    rootMode = 'grid';
    rootName = options.rootName ?? 'Grid Section';
    rootLayout = {
      mode: 'grid',
      direction: 'row',
      gridColumnsMode: 'fixed',
      gridColumns: inferred.columns,
      gridRowsMode: 'auto',
      gap: inferred.columnGap,
      columnGap: inferred.columnGap,
      rowGap: inferred.rowGap,
      alignItems: 'stretch',
      padding: pad,
    };
    const mat = materializeInferredChildren(inferred.children, {
      idPrefix: rootContainerId,
      parentId: rootContainerId,
      parentDirection: 'row',
      parentContentBounds: contentBounds,
      previousParentMode,
      existingIds,
      createFrameId: options.createFrameId,
    });
    orderedTreeNodes = mat.orderedTreeNodes.map((n) =>
      n.parentId === rootContainerId
        ? normalizeChildForGrid(n, { fromDifferentParent: true, previousParentMode })
        : n,
    );
    synthesizedFrames = mat.synthesizedFrames;
    groups = mat.groups;
  } else if (inferred.kind === 'flex') {
    rootMode = 'flex';
    const isRow = inferred.direction === 'row' || inferred.direction === 'row-reverse';
    rootName = options.rootName ?? (isRow ? 'Row Stack' : 'Column Stack');
    rootLayout = {
      mode: 'flex',
      direction: inferred.direction,
      wrap: 'nowrap',
      justifyContent: inferred.justifyContent,
      alignItems: inferred.alignItems,
      gap: inferred.gap,
      padding: pad,
    };
    if (inferred.justifyContent === 'space-between') {
      rootLayoutChild = {
        widthMode: isRow ? 'fixed' : 'hug',
        heightMode: isRow ? 'hug' : 'fixed',
      };
    }
    const mat = materializeInferredChildren(
      inferred.children,
      {
        idPrefix: rootContainerId,
        parentId: rootContainerId,
        parentDirection: inferred.direction,
        parentContentBounds: contentBounds,
        previousParentMode,
        existingIds,
        createFrameId: options.createFrameId,
      },
      inferred.childAlignSelf,
    );
    orderedTreeNodes = mat.orderedTreeNodes;
    synthesizedFrames = mat.synthesizedFrames;
    groups = mat.groups;
  } else {
    // Overlay or Ambiguous Freeform: preserve exact local composition in a non-destructive Freeform Frame
    rootMode = 'none';
    fallbackReason = inferred.kind === 'leaf' ? undefined : inferred.reason;
    rootName =
      options.rootName ??
      (inferred.kind === 'overlay' ? 'Overlay Composition' : 'Freeform Group');
    rootLayout = {
      mode: 'none',
      direction: 'column',
      gap: 0,
      padding: pad,
    };
    orderedTreeNodes = rootNodes.map((n) => ({
      ...n,
      parentId: rootContainerId,
    }));
  }

  const rootFrame = createTransparentWrapperFrame(
    rootContainerId,
    commonParentId,
    rootName,
    rootBounds,
    rootLayout,
    rootLayoutChild,
  );

  const allSynthesizedFrames: FrameNode[] = [rootFrame, ...synthesizedFrames];
  const rootDirection: LayoutDirection = rootLayout.direction;
  const rootGroup: AutoLayoutConstructedGroup = {
    id: rootContainerId,
    name: rootName,
    mode: rootMode,
    structureKind: inferred.kind === 'leaf' ? 'freeform' : inferred.kind,
    direction: rootDirection,
    gap: rootLayout.gap,
    padding: pad,
    alignItems: rootLayout.alignItems ?? 'start',
    justifyContent: rootLayout.justifyContent ?? 'start',
    bounds: rootBounds,
    childIds: orderedTreeNodes
      .filter((n) => n.parentId === rootContainerId)
      .map((n) => n.id),
    isSynthesizedWrapper: true,
  };

  const { expanded: expandedTree, descendantIds } = attachExistingDescendants(
    [rootFrame, ...orderedTreeNodes],
    nodes,
  );
  const rootIdSet = new Set(rootIds);
  let inserted = false;
  const candidateNodes: DesignNode[] = [];

  for (const node of nodes) {
    if (descendantIds.has(node.id)) continue;
    if (rootIdSet.has(node.id)) {
      if (!inserted) {
        candidateNodes.push(...expandedTree);
        inserted = true;
      }
      continue;
    }
    candidateNodes.push(node);
  }
  if (!inserted) {
    candidateNodes.push(...expandedTree);
  }

  const solvedNodes =
    rootMode === 'none'
      ? candidateNodes
      : applyAutoLayoutToNodes(candidateNodes, rootContainerId, options.tokens);

  const candidateById = new Map(candidateNodes.map((n) => [n.id, n]));
  const finalPreviewNodes = solvedNodes.map((node) => {
    const candidate = candidateById.get(node.id);
    if (candidate && candidate.layoutChild !== node.layoutChild) {
      return { ...node, layoutChild: candidate.layoutChild };
    }
    return node;
  });

  const inspectionChildren = rootMode === 'none' ? rootNodes : normalizedRoots;
  const visualInspection = inspectAutoLayoutConstruction(
    rootFrame,
    inspectionChildren,
    finalPreviewNodes,
    tolerancePx,
  );

  return {
    rootContainerId,
    rootMode,
    inferredKind: inferred.kind === 'leaf' ? 'freeform' : inferred.kind,
    confidence: inferred.kind === 'leaf' ? 1 : inferred.confidence,
    isMultiLevel: synthesizedFrames.length > 0,
    isNoOpAlreadyStructured: false,
    ...(fallbackReason ? { fallbackReason } : {}),
    ...(commonParentId ? { parentId: commonParentId } : {}),
    selectedRootIds: rootIds,
    synthesizedFrames: allSynthesizedFrames,
    groups: [rootGroup, ...groups],
    previewNodes: finalPreviewNodes,
    visualInspection,
    sourceSignature: computeSelectionSourceSignature(nodes, rootIds, options.tokens),
  };
}

/**
 * Validates a `StructuredSelectionPlan` against live document nodes before atomic commit.
 * Fail-closed on invalid plans, stale source signatures, or visual inspection failures.
 */
export function validateStructuredSelectionCommit(
  beforeNodes: readonly DesignNode[],
  plan: StructuredSelectionPlan | null | undefined,
  options: StructuredSelectionOptions = {},
): AutoLayoutConstructionCommitValidationResult {
  if (
    !plan ||
    !plan.rootContainerId ||
    !Array.isArray(plan.selectedRootIds) ||
    plan.selectedRootIds.length === 0 ||
    !Array.isArray(plan.previewNodes) ||
    !plan.visualInspection
  ) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason: 'Cannot commit structured layout: selection plan is missing or invalid.',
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

  if (
    !plan.sourceSignature ||
    !plan.sourceSignature.startsWith(SELECTION_SIGNATURE_PREFIX)
  ) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason: 'Cannot commit structured layout: missing source signature.',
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
        'Cannot commit structured layout: selected layers or design tokens changed since preview.',
    };
  }

  if (!plan.visualInspection.passed || plan.visualInspection.status === 'BLOCKED') {
    const primaryReason =
      plan.visualInspection.blockingReasons[0] ??
      plan.visualInspection.summaryText ??
      'Visual preservation inspection blocked commit.';
    return {
      ok: false,
      code: 'VISUAL_INSPECTION_BLOCKED',
      reason: `Structured layout blocked: ${primaryReason}`,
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
  const removeIdSet = new Set(beforeSubtree.map((n) => n.id));
  const synthesizedIdSet = new Set(plan.synthesizedFrames.map((f) => f.id));

  const insertNodes = plan.previewNodes.filter(
    (n) => removeIdSet.has(n.id) || synthesizedIdSet.has(n.id),
  );
  const insertedIdSet = new Set(insertNodes.map((n) => n.id));
  if (
    !insertedIdSet.has(plan.rootContainerId) ||
    beforeSubtree.some((n) => !insertedIdSet.has(n.id))
  ) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason: 'Cannot commit structured layout: preview payload is missing required nodes.',
    };
  }

  return {
    ok: true,
    payload: {
      removeIds: [...removeIdSet],
      insertNodes,
      selectIds: [plan.rootContainerId],
    },
    visualInspection: plan.visualInspection,
  };
}
