import { createFrameNode } from '../../../core/document/factory';
import type {
  DesignNode,
  FrameNode,
  LayoutDirection,
  NodeLayoutConfig,
} from '../../../core/document/types';
import { applyAutoLayoutToNodes } from '../autoLayout';
import {
  isOutOfFlowPosition,
  normalizeChildForFlex,
  normalizeChildForGrid,
} from '../childNormalization';
import {
  DEFAULT_CONVERSION_PADDING,
  estimateFlowGap,
  inferFreeformFlexPaddingAndAlignment,
} from '../frameConversion';
import { analyzeContainerSpatialStructure } from './spatialAnalyzer';
import type {
  AutoLayoutConstructedGroup,
  AutoLayoutConstructionCommitValidationResult,
  AutoLayoutConstructionOptions,
  AutoLayoutConstructionPlan,
  AutoLayoutConstructionReplacementPayload,
} from './types';
import { inspectAutoLayoutConstruction } from './visualInspector';

function roundSig(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Computes a deterministic structural & geometric fingerprint of the source container
 * and its visible direct children so commit-time validation can detect stale plans.
 */
export function computeAutoLayoutSourceSignature(
  nodes: readonly DesignNode[],
  containerId: string,
): string | null {
  const container = nodes.find((n) => n.id === containerId);
  if (!container) return null;
  const pad = container.layout?.padding;
  const containerPart = [
    container.id,
    roundSig(container.x),
    roundSig(container.y),
    roundSig(container.width),
    roundSig(container.height),
    container.layout?.mode ?? 'none',
    container.layout?.direction ?? 'row',
    container.layout?.gap ?? 0,
    pad ? `${pad.top},${pad.right},${pad.bottom},${pad.left}` : '0,0,0,0',
  ].join('|');

  const visibleDirectChildren = nodes.filter(
    (n) => n.parentId === containerId && n.visible && n.onCanvas !== false,
  );
  const childrenPart = visibleDirectChildren
    .map((child) =>
      [
        child.id,
        child.type,
        roundSig(child.x),
        roundSig(child.y),
        roundSig(child.width),
        roundSig(child.height),
        child.layoutChild?.position ?? 'flow',
        child.layoutChild?.widthMode ?? '',
        child.layoutChild?.heightMode ?? '',
        child.type === 'text' ? child.text : '',
      ].join('|'),
    )
    .join(';');

  return `${containerPart}::${childrenPart}`;
}

function defaultCreateSynthesizedFrameId(
  containerId: string,
  index: number,
  direction: LayoutDirection,
): string {
  const dirTag = direction === 'row' || direction === 'row-reverse' ? 'row' : 'col';
  return `${containerId}-autolayout-${dirTag}-${index + 1}`;
}

function createSynthesizedGroupFrame(
  id: string,
  parentId: string,
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  layout: NodeLayoutConfig,
): FrameNode {
  const base = createFrameNode(x, y, width, height, { name });
  return {
    ...base,
    id,
    name,
    parentId,
    x,
    y,
    width: Math.max(1, width),
    height: Math.max(1, height),
    clipContent: false,
    style: {
      fill: 'transparent',
      stroke: '#00000000',
      strokeWidth: 0,
      radius: 0,
    },
    layout,
    layoutChild: {
      widthMode: 'hug',
      heightMode: 'hug',
    },
  };
}

/**
 * Plans and previews an Automatic Layout Construction on a container Frame:
 * 1. Pre-normalizes direct children safely (preserving manually resized text, wrapping
 *    long paragraphs, and keeping explicit absolute items intact).
 * 2. Classifies out-of-flow badges and background/floating decorations as `position: 'absolute'`
 *    at their exact visual coordinates.
 * 3. Analyzes spatial hierarchy (flat 1D Flex, 2D Grid, or multi-level nested Flex Stacks
 *    `konstruksi bertingkat`).
 * 4. Synthesizes transparent nested `hug` Frame wrappers when multi-level construction is active.
 * 5. Solves the constructed layout via `applyAutoLayoutToNodes` and runs `inspectAutoLayoutConstruction`
 *    to produce a complete pre-commit visual inspection report (`visualInspection`).
 */
export function planAutoLayoutConstruction(
  nodes: readonly DesignNode[],
  containerId: string,
  options: AutoLayoutConstructionOptions = {},
): AutoLayoutConstructionPlan | null {
  const container = nodes.find((n) => n.id === containerId);
  if (!container) return null;

  const sourceSignature = computeAutoLayoutSourceSignature(nodes, containerId) ?? undefined;
  const allowNested = options.allowNestedConstruction !== false;
  const tolerancePx = options.maxDisplacementTolerancePx ?? 4;
  const existingLayout = container.layout;
  const previousMode = existingLayout?.mode ?? 'none';
  const basePadding = existingLayout?.padding
    ? { ...existingLayout.padding }
    : { ...DEFAULT_CONVERSION_PADDING };

  const visibleDirectChildren = nodes.filter(
    (n) => n.parentId === containerId && n.visible && n.onCanvas !== false,
  );

  const preliminaryInnerWidth = Math.max(
    1,
    container.width - basePadding.left - basePadding.right,
  );

  // Pre-normalize direct children so factory 560x100 text boxes use intrinsic bounds,
  // manually resized text keeps its manual dimensions, and long paragraphs wrap cleanly.
  const preNormalizedChildren = visibleDirectChildren.map((child) =>
    normalizeChildForFlex(child, {
      fromDifferentParent: false,
      previousParentMode: previousMode,
      maxMeasureWidth: preliminaryInnerWidth,
    }),
  );

  const analysis = analyzeContainerSpatialStructure(
    container,
    preNormalizedChildren,
    allowNested,
  );

  const pinnedOutOfFlowMap = new Map<string, DesignNode>();
  for (const outNode of analysis.outOfFlowNodes) {
    const pinned: DesignNode = isOutOfFlowPosition(outNode.layoutChild?.position)
      ? outNode
      : {
          ...outNode,
          layoutChild: {
            ...(outNode.layoutChild ?? {}),
            position: 'absolute',
          },
        };
    pinnedOutOfFlowMap.set(outNode.id, pinned);
  }

  const synthesizedFrames: FrameNode[] = [];
  const groups: AutoLayoutConstructedGroup[] = [];
  const topLevelFlowItems: DesignNode[] = [];
  const reparentedChildMap = new Map<string, DesignNode>();

  if (analysis.rootMode === 'grid') {
    const orderedGridChildren = analysis.slices.flatMap((s) =>
      s.items.map((item) =>
        normalizeChildForGrid(item, {
          fromDifferentParent: false,
          previousParentMode: previousMode,
        }),
      ),
    );
    for (const item of orderedGridChildren) {
      topLevelFlowItems.push(item);
      reparentedChildMap.set(item.id, item);
    }

    const minX = Math.min(...orderedGridChildren.map((c) => c.x));
    const minY = Math.min(...orderedGridChildren.map((c) => c.y));
    const maxRight = Math.max(...orderedGridChildren.map((c) => c.x + c.width));
    const maxBottom = Math.max(...orderedGridChildren.map((c) => c.y + c.height));
    const leftInset = Math.max(0, Math.round(minX - container.x));
    const topInset = Math.max(0, Math.round(minY - container.y));
    const rightInset = Math.max(0, Math.round(container.x + container.width - maxRight));
    const bottomInset = Math.max(0, Math.round(container.y + container.height - maxBottom));

    const gridPadding = {
      top: topInset,
      right: rightInset,
      bottom: bottomInset,
      left: leftInset,
    };

    const gridColumns = analysis.gridColumns ?? 2;
    const columnGap = analysis.columnGap ?? 16;
    const rowGap = analysis.rowGap ?? 16;

    const rootGridLayout: NodeLayoutConfig = {
      ...(existingLayout ?? {
        direction: 'row',
        gap: columnGap,
        padding: gridPadding,
      }),
      mode: 'grid',
      direction: 'row',
      gridColumnsMode: 'fixed',
      gridColumns,
      gridRowsMode: 'auto',
      gap: columnGap,
      columnGap,
      rowGap,
      alignItems: 'stretch',
      padding: gridPadding,
    };

    groups.push({
      id: container.id,
      name: container.name,
      mode: 'grid',
      direction: 'row',
      gap: columnGap,
      padding: gridPadding,
      alignItems: 'stretch',
      justifyContent: 'start',
      bounds: {
        x: container.x,
        y: container.y,
        width: container.width,
        height: container.height,
      },
      childIds: orderedGridChildren.map((c) => c.id),
      isSynthesizedWrapper: false,
    });

    const directChildIdSet = new Set(visibleDirectChildren.map((c) => c.id));
    let insertedFlow = false;
    const candidateNodes: DesignNode[] = [];

    for (const node of nodes) {
      if (node.id === containerId) {
        candidateNodes.push({ ...node, layout: rootGridLayout });
        continue;
      }
      const pinned = pinnedOutOfFlowMap.get(node.id);
      if (pinned) {
        candidateNodes.push(pinned);
        continue;
      }
      if (directChildIdSet.has(node.id)) {
        if (!insertedFlow) {
          candidateNodes.push(...orderedGridChildren);
          insertedFlow = true;
        }
        continue;
      }
      candidateNodes.push(node);
    }

    const solvedNodes = applyAutoLayoutToNodes(
      candidateNodes,
      containerId,
      options.tokens,
    );
    const visualInspection = inspectAutoLayoutConstruction(
      container,
      preNormalizedChildren,
      solvedNodes,
      tolerancePx,
    );

    return {
      containerId,
      rootMode: 'grid',
      rootDirection: 'row',
      rootGap: columnGap,
      rootPadding: gridPadding,
      rootAlignItems: 'stretch',
      gridColumns,
      columnGap,
      rowGap,
      isMultiLevel: false,
      synthesizedFrames: [],
      groups,
      pinnedOutOfFlow: analysis.pinnedOutOfFlow,
      previewNodes: solvedNodes,
      visualInspection,
      sourceSignature,
    };
  }

  // Flex construction (1-level or 2-level nested `konstruksi bertingkat`)
  let synthesizedCount = 0;
  for (const slice of analysis.slices) {
    if (analysis.isMultiLevel && slice.items.length >= 2) {
      const frameId = options.createFrameId
        ? options.createFrameId(synthesizedCount, slice.direction)
        : defaultCreateSynthesizedFrameId(containerId, synthesizedCount, slice.direction);
      const isRowSlice = slice.direction === 'row' || slice.direction === 'row-reverse';
      const wrapperName = isRowSlice
        ? `Row ${synthesizedCount + 1}`
        : `Column ${synthesizedCount + 1}`;
      synthesizedCount += 1;

      const wrapperLayout: NodeLayoutConfig = {
        mode: 'flex',
        direction: slice.direction,
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: slice.alignItems,
        gap: slice.gap,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      };

      const wrapperFrame = createSynthesizedGroupFrame(
        frameId,
        containerId,
        wrapperName,
        slice.bounds.x,
        slice.bounds.y,
        slice.bounds.width,
        slice.bounds.height,
        wrapperLayout,
      );

      synthesizedFrames.push(wrapperFrame);
      topLevelFlowItems.push(wrapperFrame);

      for (const item of slice.items) {
        const reparented: DesignNode = {
          ...item,
          parentId: frameId,
        };
        reparentedChildMap.set(item.id, reparented);
      }

      groups.push({
        id: frameId,
        name: wrapperName,
        mode: 'flex',
        direction: slice.direction,
        gap: slice.gap,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        alignItems: slice.alignItems,
        justifyContent: 'start',
        bounds: slice.bounds,
        childIds: slice.items.map((i) => i.id),
        isSynthesizedWrapper: true,
      });
    } else {
      for (const item of slice.items) {
        topLevelFlowItems.push(item);
        reparentedChildMap.set(item.id, item);
      }
    }
  }

  const rootGap = estimateFlowGap(
    topLevelFlowItems,
    analysis.rootDirection,
    existingLayout?.gap ?? 12,
  );
  const inferredRoot = inferFreeformFlexPaddingAndAlignment(
    container,
    topLevelFlowItems,
    analysis.rootDirection,
    existingLayout,
  );

  const rootFlexLayout: NodeLayoutConfig = {
    ...(existingLayout ?? {
      direction: analysis.rootDirection,
      gap: rootGap,
      padding: inferredRoot.padding,
    }),
    mode: 'flex',
    direction: analysis.rootDirection,
    wrap: 'nowrap',
    justifyContent: existingLayout?.justifyContent ?? 'start',
    alignItems: inferredRoot.alignItems,
    gap: rootGap,
    padding: inferredRoot.padding,
  };
  delete rootFlexLayout.columnGap;
  delete rootFlexLayout.rowGap;

  groups.unshift({
    id: container.id,
    name: container.name,
    mode: 'flex',
    direction: analysis.rootDirection,
    gap: rootGap,
    padding: inferredRoot.padding,
    alignItems: inferredRoot.alignItems,
    justifyContent: rootFlexLayout.justifyContent ?? 'start',
    bounds: {
      x: container.x,
      y: container.y,
      width: container.width,
      height: container.height,
    },
    childIds: topLevelFlowItems.map((i) => i.id),
    isSynthesizedWrapper: false,
  });

  // Assemble candidate node list in canonical paint order:
  // Container -> in-flow top-level items (with each synthesized wrapper followed immediately by its children) -> out-of-flow pinned children
  const orderedFlowTreeNodes: DesignNode[] = [];
  for (const topItem of topLevelFlowItems) {
    orderedFlowTreeNodes.push(topItem);
    if (synthesizedFrames.some((sf) => sf.id === topItem.id)) {
      const group = groups.find((g) => g.id === topItem.id);
      if (group) {
        for (const childId of group.childIds) {
          const reparented = reparentedChildMap.get(childId);
          if (reparented) {
            orderedFlowTreeNodes.push(reparented);
          }
        }
      }
    }
  }

  const directFlowIdSet = new Set(analysis.inFlowNodes.map((c) => c.id));
  let insertedFlowTree = false;
  const candidateNodes: DesignNode[] = [];

  for (const node of nodes) {
    if (node.id === containerId) {
      candidateNodes.push({ ...node, layout: rootFlexLayout });
      continue;
    }
    const pinned = pinnedOutOfFlowMap.get(node.id);
    if (pinned) {
      candidateNodes.push(pinned);
      continue;
    }
    if (directFlowIdSet.has(node.id)) {
      if (!insertedFlowTree) {
        candidateNodes.push(...orderedFlowTreeNodes);
        insertedFlowTree = true;
      }
      continue;
    }
    candidateNodes.push(node);
  }

  if (!insertedFlowTree && orderedFlowTreeNodes.length > 0) {
    candidateNodes.push(...orderedFlowTreeNodes);
  }

  const solvedNodes = applyAutoLayoutToNodes(
    candidateNodes,
    containerId,
    options.tokens,
  );

  // Ensure layoutChild metadata on normalized/pinned children and synthesized frames is preserved after solving
  const candidateById = new Map(candidateNodes.map((n) => [n.id, n]));
  const finalPreviewNodes = solvedNodes.map((node) => {
    const candidate = candidateById.get(node.id);
    if (candidate && candidate.layoutChild !== node.layoutChild) {
      return {
        ...node,
        layoutChild: candidate.layoutChild,
      };
    }
    return node;
  });

  const visualInspection = inspectAutoLayoutConstruction(
    container,
    preNormalizedChildren,
    finalPreviewNodes,
    tolerancePx,
  );

  return {
    containerId,
    rootMode: 'flex',
    rootDirection: analysis.rootDirection,
    rootGap,
    rootPadding: inferredRoot.padding,
    rootAlignItems: inferredRoot.alignItems,
    isMultiLevel: analysis.isMultiLevel && synthesizedFrames.length > 0,
    synthesizedFrames,
    groups,
    pinnedOutOfFlow: analysis.pinnedOutOfFlow,
    previewNodes: finalPreviewNodes,
    visualInspection,
    sourceSignature,
  };
}

/**
 * Alias for `planAutoLayoutConstruction` emphasizing non-destructive preview
 * generation with pre-commit visual inspection.
 */
export const previewAutoLayoutConstruction = planAutoLayoutConstruction;

/**
 * Validates an `AutoLayoutConstructionPlan` against the live document nodes right before
 * committing via Native Commands. Rejects null/malformed plans, stale plans where the
 * container or direct children changed since preview, and plans whose visual inspection
 * status is `BLOCKED` (re-verifying `inspectAutoLayoutConstruction` against `plan.previewNodes`
 * so tampered plans cannot bypass the guard).
 */
export function validateAutoLayoutConstructionCommit(
  beforeNodes: readonly DesignNode[],
  plan: AutoLayoutConstructionPlan | null | undefined,
  options: AutoLayoutConstructionOptions = {},
): AutoLayoutConstructionCommitValidationResult {
  if (
    !plan ||
    typeof plan.containerId !== 'string' ||
    !plan.containerId ||
    !Array.isArray(plan.previewNodes) ||
    plan.previewNodes.length === 0 ||
    !plan.visualInspection
  ) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason: 'Cannot commit Auto-Layout construction: plan is missing or invalid.',
    };
  }

  const currentContainer = beforeNodes.find((n) => n.id === plan.containerId);
  if (!currentContainer) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason: `Cannot commit Auto-Layout construction: container "${plan.containerId}" no longer exists in the document.`,
    };
  }

  const currentSignature = computeAutoLayoutSourceSignature(beforeNodes, plan.containerId);
  if (plan.sourceSignature !== undefined && currentSignature !== plan.sourceSignature) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason:
        'Cannot commit Auto-Layout construction: container or child layers changed since the preview was generated. Please run Preview Auto-Layout again.',
    };
  }

  const visibleDirectChildren = beforeNodes.filter(
    (n) => n.parentId === plan.containerId && n.visible && n.onCanvas !== false,
  );

  // Even if sourceSignature was omitted on a synthetic plan, verify child membership & pre-normalized bounds match
  if (plan.sourceSignature === undefined && plan.visualInspection.displacements.length > 0) {
    const inspectedIds = new Set(plan.visualInspection.displacements.map((d) => d.nodeId));
    if (
      visibleDirectChildren.length !== inspectedIds.size ||
      visibleDirectChildren.some((c) => !inspectedIds.has(c.id))
    ) {
      return {
        ok: false,
        code: 'STALE_PLAN',
        reason:
          'Cannot commit Auto-Layout construction: child layers changed since the preview was generated.',
      };
    }
  }

  const existingLayout = currentContainer.layout;
  const previousMode = existingLayout?.mode ?? 'none';
  const basePadding = existingLayout?.padding
    ? { ...existingLayout.padding }
    : { ...DEFAULT_CONVERSION_PADDING };
  const preliminaryInnerWidth = Math.max(
    1,
    currentContainer.width - basePadding.left - basePadding.right,
  );
  const preNormalizedChildren = visibleDirectChildren.map((child) =>
    normalizeChildForFlex(child, {
      fromDifferentParent: false,
      previousParentMode: previousMode,
      maxMeasureWidth: preliminaryInnerWidth,
    }),
  );

  const tolerancePx =
    options.maxDisplacementTolerancePx ?? plan.visualInspection.tolerancePx ?? 4;
  const liveInspection = inspectAutoLayoutConstruction(
    currentContainer,
    preNormalizedChildren,
    plan.previewNodes,
    tolerancePx,
  );

  const planBlocked =
    !plan.visualInspection.passed || plan.visualInspection.status === 'BLOCKED';
  const liveBlocked = !liveInspection.passed || liveInspection.status === 'BLOCKED';

  if (planBlocked || liveBlocked) {
    const blockingReport = planBlocked ? plan.visualInspection : liveInspection;
    const primaryReason =
      blockingReport.blockingReasons?.[0] ??
      blockingReport.warnings?.[0] ??
      blockingReport.summaryText ??
      'Visual preservation inspection failed.';
    return {
      ok: false,
      code: 'VISUAL_INSPECTION_BLOCKED',
      reason: `Auto-Layout construction blocked: ${primaryReason}`,
      visualInspection: blockingReport,
    };
  }

  const directChildIds = visibleDirectChildren.map((n) => n.id);
  const removeIdSet = new Set<string>([plan.containerId, ...directChildIds]);
  const synthesizedIdSet = new Set<string>(plan.synthesizedFrames.map((f) => f.id));

  const insertNodes = plan.previewNodes.filter(
    (n) => removeIdSet.has(n.id) || synthesizedIdSet.has(n.id),
  );

  const insertedIdSet = new Set(insertNodes.map((n) => n.id));
  if (
    !insertedIdSet.has(plan.containerId) ||
    directChildIds.some((id) => !insertedIdSet.has(id))
  ) {
    return {
      ok: false,
      code: 'INVALID_PLAN',
      reason:
        'Cannot commit Auto-Layout construction: preview payload is missing the container or one or more child layers.',
    };
  }

  return {
    ok: true,
    payload: {
      removeIds: [...removeIdSet],
      insertNodes,
      selectIds: [plan.containerId],
    },
    visualInspection: liveInspection,
  };
}

/**
 * Builds an atomic `node.replace-many` payload (`removeIds`, `insertNodes`, `selectIds`)
 * from an `AutoLayoutConstructionPlan` so committing a single-level or multi-level
 * Automatic Layout Construction executes in 1 atomic Undo/Redo step without
 * orphan references. Fail-closed: returns an empty no-op payload if the plan is
 * invalid, stale, or blocked by visual inspection.
 */
export function buildAutoLayoutConstructionReplacementPayload(
  beforeNodes: readonly DesignNode[],
  plan: AutoLayoutConstructionPlan,
): AutoLayoutConstructionReplacementPayload {
  const validation = validateAutoLayoutConstructionCommit(beforeNodes, plan);
  if (!validation.ok) {
    return {
      removeIds: [],
      insertNodes: [],
      selectIds: [],
    };
  }
  return validation.payload;
}
