import { resolveDesignTokenValue, resolveNodeWithTokens } from '../../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  DesignTokenDefinition,
  DesignTokenValue,
  LayoutDirection,
  NodeLayoutConfig,
} from '../../../core/document/types';
import { applyAutoLayoutToNodes } from '../autoLayout';
import {
  classifyChildrenFlowRoles,
  isOutOfFlowPosition,
  normalizeChildForFlex,
  normalizeChildForGrid,
  type OutOfFlowClassificationRole,
} from '../childNormalization';
import {
  DEFAULT_CONVERSION_PADDING,
  estimateFlowGap,
  inferFreeformFlexPaddingAndAlignment,
} from '../frameConversion';
import { inferSpatialLayoutTree } from './structureInference';
import {
  attachExistingDescendants,
  materializeInferredChildren,
} from './treeMaterializer';
import type {
  AutoLayoutConstructedGroup,
  AutoLayoutConstructionCommitValidationResult,
  AutoLayoutConstructionOptions,
  AutoLayoutConstructionPlan,
  AutoLayoutConstructionReplacementPayload,
  AutoLayoutOutOfFlowPin,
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

/**
 * Plans and previews an Automatic Layout Construction on a container Frame:
 * 1. Guards repeated operations on already-structured Flex/Grid containers so no duplicate wrappers are created.
 * 2. Pre-normalizes direct children safely (preserving manually resized text, wrapping long paragraphs,
 *    and keeping explicit absolute items intact, with token-resolved typography when tokens are provided).
 * 3. Separates container-level out-of-flow badges and background/floating decorations as `position: 'absolute'`.
 * 4. Runs the recursive deterministic Structure Inference Engine (`inferSpatialLayoutTree`) to detect
 *    Horizontal Flex, Vertical Flex, arbitrary-depth Nested Flex, strict 2D Grid, local Overlay compositions,
 *    or Ambiguous Freeform fallback (never guessing a broken structure).
 * 5. Materializes only required wrappers, solves via `applyAutoLayoutToNodes`, and runs pre-commit visual inspection.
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

  // Repeated-operation idempotency guard: if the container is already structured in Flex or Grid,
  // normalize any missing layout defaults without ever wrapping its existing children/wrappers
  // again into duplicate nested frames.
  if (previousMode === 'flex' || previousMode === 'grid') {
    const existingDir: LayoutDirection = existingLayout?.direction ?? 'column';
    const existingGap = existingLayout?.gap ?? 12;
    const existingAlign = existingLayout?.alignItems ?? 'start';
    const existingJustify = existingLayout?.justifyContent ?? 'start';
    const normalizedExistingLayout: NodeLayoutConfig =
      previousMode === 'grid'
        ? {
            ...existingLayout!,
            mode: 'grid',
            direction: 'row',
            gridColumnsMode: existingLayout?.gridColumnsMode ?? 'fixed',
            gridColumns: existingLayout?.gridColumns ?? 2,
            gridRowsMode: existingLayout?.gridRowsMode ?? 'auto',
            gap: existingGap,
            columnGap: existingLayout?.columnGap ?? existingGap,
            rowGap: existingLayout?.rowGap ?? existingGap,
            alignItems: existingAlign,
            padding: basePadding,
          }
        : {
            ...existingLayout!,
            mode: 'flex',
            direction: existingDir,
            wrap: existingLayout?.wrap ?? 'nowrap',
            justifyContent: existingJustify,
            alignItems: existingAlign,
            gap: existingGap,
            padding: basePadding,
          };

    const normalizedNodes = nodes.map((n) =>
      n.id === containerId ? { ...n, layout: normalizedExistingLayout } : n,
    );
    const solvedExisting = applyAutoLayoutToNodes(normalizedNodes, containerId, options.tokens);
    const visualInspection = inspectAutoLayoutConstruction(
      container,
      visibleDirectChildren,
      solvedExisting,
      tolerancePx,
    );
    const directFlowIds = visibleDirectChildren
      .filter((c) => !isOutOfFlowPosition(c.layoutChild?.position))
      .map((c) => c.id);
    const pinnedOutOfFlow: AutoLayoutOutOfFlowPin[] = visibleDirectChildren
      .filter((c) => isOutOfFlowPosition(c.layoutChild?.position))
      .map((c) => ({ nodeId: c.id, nodeName: c.name, role: 'explicit-absolute' }));

    return {
      containerId,
      rootMode: previousMode,
      inferredKind: previousMode,
      confidence: 1,
      isAlreadyStructured: true,
      rootDirection: existingDir,
      rootGap: existingGap,
      rootPadding: basePadding,
      rootAlignItems: existingAlign,
      ...(previousMode === 'grid'
        ? {
            gridColumns: normalizedExistingLayout.gridColumns,
            columnGap: normalizedExistingLayout.columnGap,
            rowGap: normalizedExistingLayout.rowGap,
          }
        : {}),
      isMultiLevel: false,
      synthesizedFrames: [],
      groups: [
        {
          id: container.id,
          name: container.name,
          mode: previousMode,
          structureKind: previousMode,
          direction: existingDir,
          gap: existingGap,
          padding: basePadding,
          alignItems: existingAlign,
          justifyContent: existingJustify,
          bounds: {
            x: container.x,
            y: container.y,
            width: container.width,
            height: container.height,
          },
          childIds: directFlowIds,
          isSynthesizedWrapper: false,
        },
      ],
      pinnedOutOfFlow,
      previewNodes: solvedExisting,
      visualInspection,
      sourceSignature,
    };
  }

  const preliminaryInnerWidth = Math.max(
    1,
    container.width - basePadding.left - basePadding.right,
  );

  // Pre-normalize direct children so factory 560x100 text boxes use intrinsic bounds,
  // manually resized text keeps its manual dimensions, and long paragraphs wrap cleanly.
  const preNormalizedChildren = visibleDirectChildren.map((child) => {
    const resolvedForMeasure =
      child.type === 'text' && options.tokens && child.tokenBindings
        ? resolveNodeWithTokens(child, options.tokens)
        : child;
    return normalizeChildForFlex(child, {
      fromDifferentParent: false,
      previousParentMode: previousMode,
      maxMeasureWidth: preliminaryInnerWidth,
      measureStyleOverride:
        resolvedForMeasure.type === 'text' ? resolvedForMeasure.style : undefined,
    });
  });

  // Classify container-level out-of-flow decorations, badges, and explicit absolute items.
  // Content-sized non-badge text layers overlapping a sibling (e.g. headline overlaid on a card
  // photo inside a multi-column hero) remain in `inFlowNodes` so `inferSpatialLayoutTree` binds
  // them together with their base image inside a cohesive local `Overlay` Frame.
  const BADGE_OR_DECO_NAME = /\b(badge|tag|pill|dot|indicator|status|notification|ribbon|pin|bg|background|backdrop|deco|decoration|ornament|watermark)\b/i;
  const flowClassification = classifyChildrenFlowRoles(container, preNormalizedChildren);
  const inFlowNodes: DesignNode[] = [];
  const outOfFlowNodes: DesignNode[] = [];
  const pinnedOutOfFlow: AutoLayoutOutOfFlowPin[] = [];

  for (const child of preNormalizedChildren) {
    const info = flowClassification.get(child.id);
    const keepForLocalOverlay =
      info?.role === 'corner-badge' &&
      child.type === 'text' &&
      child.width > 110 &&
      !BADGE_OR_DECO_NAME.test(child.name);
    if (info?.isOutOfFlow && !keepForLocalOverlay) {
      outOfFlowNodes.push(child);
      pinnedOutOfFlow.push({
        nodeId: child.id,
        nodeName: child.name,
        role: info.role as OutOfFlowClassificationRole,
      });
    } else {
      inFlowNodes.push(child);
    }
  }

  const pinnedOutOfFlowMap = new Map<string, DesignNode>();
  for (const outNode of outOfFlowNodes) {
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

  const existingIds = new Set<string>(nodes.map((n) => n.id));
  const inferred =
    inFlowNodes.length <= 1
      ? null
      : inferSpatialLayoutTree(inFlowNodes, {
          allowNestedConstruction: allowNested,
          tolerancePx,
          parentContentBounds: {
            x: container.x,
            y: container.y,
            width: container.width,
            height: container.height,
          },
        });

  // Ambiguous Freeform or Root Overlay fallback: do NOT force a broken Flex/Grid structure.
  if (inferred && (inferred.kind === 'freeform' || inferred.kind === 'overlay')) {
    const baseInspection = inspectAutoLayoutConstruction(
      container,
      preNormalizedChildren,
      nodes,
      tolerancePx,
    );
    const fallbackInspection = {
      ...baseInspection,
      status: 'BLOCKED' as const,
      passed: false,
      warnings: [...baseInspection.warnings, inferred.reason],
      blockingReasons: [...baseInspection.blockingReasons, inferred.reason],
      summaryText:
        inferred.kind === 'overlay'
          ? `Overlay composition preserved as Freeform · ${inferred.reason}`
          : `Ambiguous layout kept as Freeform · ${inferred.reason}`,
    };

    return {
      containerId,
      rootMode: 'none',
      inferredKind: inferred.kind,
      confidence: inferred.confidence,
      fallbackReason: inferred.reason,
      rootDirection: existingLayout?.direction ?? 'column',
      rootGap: existingLayout?.gap ?? 0,
      rootPadding: basePadding,
      rootAlignItems: existingLayout?.alignItems ?? 'start',
      isMultiLevel: false,
      synthesizedFrames: [],
      groups: [
        {
          id: container.id,
          name: container.name,
          mode: 'none',
          structureKind: inferred.kind,
          direction: existingLayout?.direction ?? 'column',
          gap: 0,
          padding: basePadding,
          alignItems: 'start',
          justifyContent: 'start',
          bounds: {
            x: container.x,
            y: container.y,
            width: container.width,
            height: container.height,
          },
          childIds: inFlowNodes.map((n) => n.id),
          isSynthesizedWrapper: false,
        },
      ],
      pinnedOutOfFlow,
      previewNodes: [...nodes],
      visualInspection: fallbackInspection,
      sourceSignature,
    };
  }

  // Grid construction
  if (inferred && inferred.kind === 'grid') {
    const materialized = materializeInferredChildren(inferred.children, {
      idPrefix: containerId,
      parentId: containerId,
      parentDirection: 'row',
      parentContentBounds: inferred.bounds,
      previousParentMode: previousMode,
      existingIds,
      createFrameId: options.createFrameId,
    });

    const orderedGridTreeNodes = materialized.orderedTreeNodes.map((n) =>
      n.parentId === containerId
        ? normalizeChildForGrid(n, {
            fromDifferentParent: false,
            previousParentMode: previousMode,
          })
        : n,
    );
    const topGridItems = orderedGridTreeNodes.filter((n) => n.parentId === containerId);

    const minX = Math.min(...topGridItems.map((c) => c.x));
    const minY = Math.min(...topGridItems.map((c) => c.y));
    const maxRight = Math.max(...topGridItems.map((c) => c.x + c.width));
    const maxBottom = Math.max(...topGridItems.map((c) => c.y + c.height));
    const gridPadding = {
      top: Math.max(0, Math.round(minY - container.y)),
      right: Math.max(0, Math.round(container.x + container.width - maxRight)),
      bottom: Math.max(0, Math.round(container.y + container.height - maxBottom)),
      left: Math.max(0, Math.round(minX - container.x)),
    };

    const gridColumns = inferred.columns;
    const columnGap = inferred.columnGap;
    const rowGap = inferred.rowGap;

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

    const groups: AutoLayoutConstructedGroup[] = [
      {
        id: container.id,
        name: container.name,
        mode: 'grid',
        structureKind: 'grid',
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
        childIds: topGridItems.map((c) => c.id),
        isSynthesizedWrapper: false,
      },
      ...materialized.groups,
    ];

    const { expanded: expandedGridNodes, descendantIds: gridDescendantIds } =
      attachExistingDescendants(orderedGridTreeNodes, nodes);
    const directFlowIdSet = new Set(inFlowNodes.map((c) => c.id));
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
      if (gridDescendantIds.has(node.id)) {
        continue;
      }
      if (directFlowIdSet.has(node.id)) {
        if (!insertedFlow) {
          candidateNodes.push(...expandedGridNodes);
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
    const candidateById = new Map(candidateNodes.map((n) => [n.id, n]));
    const finalPreviewNodes = solvedNodes.map((node) => {
      const candidate = candidateById.get(node.id);
      if (candidate && candidate.layoutChild !== node.layoutChild) {
        return { ...node, layoutChild: candidate.layoutChild };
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
      rootMode: 'grid',
      inferredKind: 'grid',
      confidence: inferred.confidence,
      rootDirection: 'row',
      rootGap: columnGap,
      rootPadding: gridPadding,
      rootAlignItems: 'stretch',
      gridColumns,
      columnGap,
      rowGap,
      isMultiLevel: materialized.synthesizedFrames.length > 0,
      synthesizedFrames: materialized.synthesizedFrames,
      groups,
      pinnedOutOfFlow,
      previewNodes: finalPreviewNodes,
      visualInspection,
      sourceSignature,
    };
  }

  // Flex construction (0/1 items, flat 1D Flex, or arbitrary-depth Nested Flex + local Overlay wrappers)
  const rootDirection: LayoutDirection =
    inferred && inferred.kind === 'flex' ? inferred.direction : 'column';
  const rootInferredChildren =
    inferred && inferred.kind === 'flex'
      ? inferred.children
      : inFlowNodes.map((node) => ({
          kind: 'leaf' as const,
          nodeId: node.id,
          node,
          bounds: { x: node.x, y: node.y, width: node.width, height: node.height },
        }));

  const materialized = materializeInferredChildren(
    rootInferredChildren,
    {
      idPrefix: containerId,
      parentId: containerId,
      parentDirection: rootDirection,
      parentContentBounds:
        inferred && inferred.kind === 'flex'
          ? inferred.bounds
          : {
              x: container.x,
              y: container.y,
              width: container.width,
              height: container.height,
            },
      previousParentMode: previousMode,
      existingIds,
      createFrameId: options.createFrameId,
    },
    inferred && inferred.kind === 'flex' ? inferred.childAlignSelf : undefined,
  );

  const topLevelFlowItems = materialized.topLevelNodes;
  const synthesizedFrames = materialized.synthesizedFrames;
  const rootGap =
    inferred && inferred.kind === 'flex'
      ? inferred.gap
      : estimateFlowGap(topLevelFlowItems, rootDirection, existingLayout?.gap ?? 12);
  const inferredRoot = inferFreeformFlexPaddingAndAlignment(
    container,
    topLevelFlowItems,
    rootDirection,
    existingLayout,
  );
  const resolvedAlignItems =
    inferred && inferred.kind === 'flex' ? inferred.alignItems : inferredRoot.alignItems;
  const resolvedJustify =
    inferred && inferred.kind === 'flex'
      ? inferred.justifyContent
      : existingLayout?.justifyContent ?? 'start';

  const rootFlexLayout: NodeLayoutConfig = {
    ...(existingLayout ?? {
      direction: rootDirection,
      gap: rootGap,
      padding: inferredRoot.padding,
    }),
    mode: 'flex',
    direction: rootDirection,
    wrap: 'nowrap',
    justifyContent: resolvedJustify,
    alignItems: resolvedAlignItems,
    gap: rootGap,
    padding: inferredRoot.padding,
  };
  delete rootFlexLayout.columnGap;
  delete rootFlexLayout.rowGap;

  const groups: AutoLayoutConstructedGroup[] = [
    {
      id: container.id,
      name: container.name,
      mode: 'flex',
      structureKind: 'flex',
      direction: rootDirection,
      gap: rootGap,
      padding: inferredRoot.padding,
      alignItems: resolvedAlignItems,
      justifyContent: resolvedJustify,
      bounds: {
        x: container.x,
        y: container.y,
        width: container.width,
        height: container.height,
      },
      childIds: topLevelFlowItems.map((i) => i.id),
      isSynthesizedWrapper: false,
    },
    ...materialized.groups,
  ];

  const { expanded: expandedFlowNodes, descendantIds: flowDescendantIds } =
    attachExistingDescendants(materialized.orderedTreeNodes, nodes);
  const directFlowIdSet = new Set(inFlowNodes.map((c) => c.id));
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
    if (flowDescendantIds.has(node.id)) {
      continue;
    }
    if (directFlowIdSet.has(node.id)) {
      if (!insertedFlowTree) {
        candidateNodes.push(...expandedFlowNodes);
        insertedFlowTree = true;
      }
      continue;
    }
    candidateNodes.push(node);
  }

  if (!insertedFlowTree && expandedFlowNodes.length > 0) {
    candidateNodes.push(...expandedFlowNodes);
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
    inferredKind: 'flex',
    confidence: inferred && inferred.kind === 'flex' ? inferred.confidence : 1,
    rootDirection,
    rootGap,
    rootPadding: inferredRoot.padding,
    rootAlignItems: resolvedAlignItems,
    isMultiLevel: synthesizedFrames.length > 0,
    synthesizedFrames,
    groups,
    pinnedOutOfFlow,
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
  const preNormalizedChildren = visibleDirectChildren.map((child) => {
    const resolvedForMeasure =
      child.type === 'text' && options.tokens && child.tokenBindings
        ? resolveNodeWithTokens(child, options.tokens)
        : child;
    return normalizeChildForFlex(child, {
      fromDifferentParent: false,
      previousParentMode: previousMode,
      maxMeasureWidth: preliminaryInnerWidth,
      measureStyleOverride:
        resolvedForMeasure.type === 'text' ? resolvedForMeasure.style : undefined,
    });
  });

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

  // Include the complete visible subtree under containerId so descendants of nested
  // Groups/Frames stay synchronized in canonical parent-before-child paint order.
  const visibleSubtreeNodes = collectVisibleSubtreeNodes(
    beforeNodes,
    currentContainer,
    visibleDirectChildren,
  );
  const visibleSubtreeIds = visibleSubtreeNodes.map((n) => n.id);
  const removeIdSet = new Set<string>(visibleSubtreeIds);
  const synthesizedIdSet = new Set<string>(plan.synthesizedFrames.map((f) => f.id));

  const insertNodes = plan.previewNodes.filter(
    (n) => removeIdSet.has(n.id) || synthesizedIdSet.has(n.id),
  );

  const insertedIdSet = new Set(insertNodes.map((n) => n.id));
  if (
    !insertedIdSet.has(plan.containerId) ||
    visibleSubtreeIds.some((id) => !insertedIdSet.has(id))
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
