import { createFrameNode } from '../../../core/document/factory';
import { resolveDesignTokenValue } from '../../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  DesignTokenDefinition,
  DesignTokenValue,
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

const AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX = 'al-sig-v2:';

/**
 * Deterministic canonical serializer for persistent node & token snapshots.
 * Produces identical output regardless of object key insertion order and
 * treats omitted keys identically to keys explicitly assigned `undefined`.
 */
function serializeCanonicalValue(value: unknown, seen: WeakSet<object> = new WeakSet()): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';

  const kind = typeof value;
  if (kind === 'boolean') return value ? 'true' : 'false';
  if (kind === 'string') return JSON.stringify(value);
  if (kind === 'number') {
    if (Object.is(value, -0)) return '0';
    if (Number.isNaN(value)) return '"[NaN]"';
    if (!Number.isFinite(value)) return (value as number) > 0 ? '"[Infinity]"' : '"[-Infinity]"';
    return String(value);
  }
  if (kind === 'bigint') return JSON.stringify(`${value}n`);
  if (kind !== 'object') return 'null';

  const obj = value as object;
  if (seen.has(obj)) return '"[Circular]"';
  seen.add(obj);

  try {
    if (Array.isArray(obj)) {
      return `[${obj.map((item) => serializeCanonicalValue(item, seen)).join(',')}]`;
    }
    if (obj instanceof Date) {
      return JSON.stringify(obj.toISOString());
    }
    if (obj instanceof Set) {
      const items = [...obj].map((item) => serializeCanonicalValue(item, seen)).sort();
      return `Set[${items.join(',')}]`;
    }
    if (obj instanceof Map) {
      const entries = [...obj.entries()]
        .map(([k, v]) => `${serializeCanonicalValue(k, seen)}:${serializeCanonicalValue(v, seen)}`)
        .sort();
      return `Map{${entries.join(',')}}`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const parts: string[] = [];
    for (const key of keys) {
      const propValue = record[key];
      if (propValue === undefined) continue;
      parts.push(`${JSON.stringify(key)}:${serializeCanonicalValue(propValue, seen)}`);
    }
    return `{${parts.join(',')}}`;
  } finally {
    seen.delete(obj);
  }
}

function collectVisibleSubtreeNodes(
  nodes: readonly DesignNode[],
  container: DesignNode,
  visibleDirectChildren: readonly DesignNode[],
): DesignNode[] {
  const result: DesignNode[] = [container, ...visibleDirectChildren];
  if (visibleDirectChildren.length === 0) return result;

  const visitedIds = new Set<string>(result.map((n) => n.id));
  const queue: string[] = visibleDirectChildren.map((n) => n.id);

  while (queue.length > 0) {
    const parentId = queue.shift()!;
    for (const node of nodes) {
      if (
        node.parentId === parentId &&
        node.visible &&
        node.onCanvas !== false &&
        !visitedIds.has(node.id)
      ) {
        visitedIds.add(node.id);
        result.push(node);
        queue.push(node.id);
      }
    }
  }

  return result;
}

function buildRelevantTokenSnapshot(
  scopedNodes: readonly DesignNode[],
  tokens?: DesignTokenCollection,
): unknown {
  const boundTokenIdSet = new Set<string>();
  for (const node of scopedNodes) {
    if (!node.tokenBindings) continue;
    for (const tokenId of Object.values(node.tokenBindings)) {
      if (typeof tokenId === 'string' && tokenId.length > 0) {
        boundTokenIdSet.add(tokenId);
      }
    }
  }

  const boundTokenIds = [...boundTokenIdSet].sort();
  if (boundTokenIds.length === 0) {
    return null;
  }

  if (!tokens) {
    return {
      hasCollection: false,
      boundTokenIds,
    };
  }

  const byId = new Map<string, DesignTokenDefinition>(tokens.tokens.map((t) => [t.id, t]));
  const activeThemeId = tokens.activeThemeId;

  const entries = boundTokenIds.map((tokenId) => {
    const resolution = resolveDesignTokenValue(tokens, tokenId, activeThemeId);
    const chainDefinitions: Array<DesignTokenDefinition | null> = [];
    const visited = new Set<string>();
    let cursorId: string | null = tokenId;

    while (cursorId && !visited.has(cursorId)) {
      visited.add(cursorId);
      const def: DesignTokenDefinition | null = byId.get(cursorId) ?? null;
      chainDefinitions.push(def);
      if (!def) break;
      const activeVal: DesignTokenValue = def.themeValues?.[activeThemeId] ?? def.value;
      cursorId = activeVal.kind === 'alias' ? activeVal.tokenId : null;
    }

    return {
      tokenId,
      resolution: resolution.ok
        ? {
            ok: true,
            category: resolution.category,
            rawValue: resolution.rawValue,
            numericValue: resolution.numericValue,
            cssValue: resolution.cssValue,
            chain: resolution.chain,
          }
        : {
            ok: false,
            code: resolution.code,
          },
      chainDefinitions,
    };
  });

  return {
    hasCollection: true,
    activeThemeId,
    entries,
  };
}

function isValidAutoLayoutSourceSignature(signature: unknown): signature is string {
  return (
    typeof signature === 'string' &&
    signature.startsWith(AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX) &&
    signature.length > AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX.length
  );
}

/**
 * Computes a deterministic canonical fingerprint of the source container,
 * all visible direct children that would be replaced on commit (every persistent
 * property: geometry, style, typography, rotation, metadata, token bindings, and
 * full layout configuration), plus the resolved Design Tokens affecting them.
 */
export function computeAutoLayoutSourceSignature(
  nodes: readonly DesignNode[],
  containerId: string,
  tokens?: DesignTokenCollection,
): string | null {
  const container = nodes.find((n) => n.id === containerId);
  if (!container) return null;

  const visibleDirectChildren = nodes.filter(
    (n) => n.parentId === containerId && n.visible && n.onCanvas !== false,
  );
  const scopedNodes = collectVisibleSubtreeNodes(nodes, container, visibleDirectChildren);
  const tokenSnapshot = buildRelevantTokenSnapshot(scopedNodes, tokens);

  return `${AUTO_LAYOUT_SOURCE_SIGNATURE_PREFIX}${serializeCanonicalValue({
    container,
    visibleDirectChildren,
    tokens: tokenSnapshot,
  })}`;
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

  const sourceSignature =
    computeAutoLayoutSourceSignature(nodes, containerId, options.tokens) ?? undefined;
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

  if (!isValidAutoLayoutSourceSignature(plan.sourceSignature)) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason:
        'Cannot commit Auto-Layout construction: preview plan is missing a valid source signature. Please run Preview Auto-Layout again.',
    };
  }

  const currentSignature = computeAutoLayoutSourceSignature(
    beforeNodes,
    plan.containerId,
    options.tokens,
  );
  if (currentSignature === null || currentSignature !== plan.sourceSignature) {
    return {
      ok: false,
      code: 'STALE_PLAN',
      reason:
        'Cannot commit Auto-Layout construction: container, child layers, or design tokens changed since the preview was generated. Please run Preview Auto-Layout again.',
    };
  }

  const visibleDirectChildren = beforeNodes.filter(
    (n) => n.parentId === plan.containerId && n.visible && n.onCanvas !== false,
  );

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
  options?: AutoLayoutConstructionOptions,
): AutoLayoutConstructionReplacementPayload {
  const validation = validateAutoLayoutConstructionCommit(beforeNodes, plan, options);
  if (!validation.ok) {
    return {
      removeIds: [],
      insertNodes: [],
      selectIds: [],
    };
  }
  return validation.payload;
}
