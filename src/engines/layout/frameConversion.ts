import type {
  DesignNode,
  DesignTokenCollection,
  LayoutAlignItems,
  LayoutDirection,
  LayoutMode,
  NodeLayoutConfig,
  NodePadding,
} from '../../core/document/types';
import {
  isOutOfFlowPosition,
  normalizeChildForFlex,
  normalizeChildForFreeform,
  normalizeChildForGrid,
} from './childNormalization';

export const DEFAULT_CONVERSION_PADDING: NodePadding = {
  top: 16,
  right: 16,
  bottom: 16,
  left: 16,
};

export interface FrameModeConversionResult {
  readonly nextNodes: DesignNode[];
  readonly detectedDirection: LayoutDirection;
  readonly estimatedGap: number;
  readonly childOrderIds: string[];
}

export type AutoLayoutNodesSolver = (
  nodes: readonly DesignNode[],
  containerId?: string,
  tokens?: DesignTokenCollection,
) => DesignNode[];

function hasCustomPadding(padding: NodePadding | undefined): boolean {
  if (!padding) return false;
  return (
    padding.top !== DEFAULT_CONVERSION_PADDING.top ||
    padding.right !== DEFAULT_CONVERSION_PADDING.right ||
    padding.bottom !== DEFAULT_CONVERSION_PADDING.bottom ||
    padding.left !== DEFAULT_CONVERSION_PADDING.left
  );
}

/**
 * Estimates the main-axis gap between sorted visual children without rounding
 * to even numbers or clamping at 96px, and returns 0 when consecutive children
 * touch or overlap so conversion does not force overlapping items to jump apart.
 */
export function estimateFlowGap(
  orderedChildren: readonly DesignNode[],
  direction: LayoutDirection,
  fallbackGap = 12,
): number {
  if (orderedChildren.length < 2) return fallbackGap;
  const isRow = direction === 'row' || direction === 'row-reverse';
  const nonNegativeGaps: number[] = [];

  for (let i = 1; i < orderedChildren.length; i += 1) {
    const prev = orderedChildren[i - 1];
    const curr = orderedChildren[i];
    const delta = isRow
      ? curr.x - (prev.x + prev.width)
      : curr.y - (prev.y + prev.height);
    if (delta >= 0) {
      nonNegativeGaps.push(delta);
    }
  }

  if (nonNegativeGaps.length === 0) {
    return 0;
  }

  const avg = nonNegativeGaps.reduce((sum, g) => sum + g, 0) / nonNegativeGaps.length;
  return Math.max(0, Math.round(avg));
}

export interface InferredPaddingAndAlignment {
  readonly padding: NodePadding;
  readonly alignItems: LayoutAlignItems;
}

/**
 * Infers non-jumping container `padding` and cross-axis `alignItems` from the
 * actual visual placement of in-flow children inside a Freeform frame.
 * When any child lies outside the container's bounds, falls back to standard
 * 16px padding and `'start'` alignment so out-of-bounds layers are pulled cleanly
 * into the container's top-left content box.
 */
export function inferFreeformFlexPaddingAndAlignment(
  container: DesignNode,
  orderedChildren: readonly DesignNode[],
  direction: LayoutDirection,
  existingLayout: NodeLayoutConfig | undefined,
): InferredPaddingAndAlignment {
  const fallbackPadding: NodePadding = existingLayout?.padding
    ? { ...existingLayout.padding }
    : { ...DEFAULT_CONVERSION_PADDING };

  if (orderedChildren.length === 0) {
    return {
      padding: fallbackPadding,
      alignItems: 'start',
    };
  }

  const minX = Math.min(...orderedChildren.map((c) => c.x));
  const minY = Math.min(...orderedChildren.map((c) => c.y));
  const maxRight = Math.max(...orderedChildren.map((c) => c.x + c.width));
  const maxBottom = Math.max(...orderedChildren.map((c) => c.y + c.height));

  const leftInset = Math.round(minX - container.x);
  const topInset = Math.round(minY - container.y);
  const rightInset = Math.round(container.x + container.width - maxRight);
  const bottomInset = Math.round(container.y + container.height - maxBottom);

  const allInsideBounds =
    leftInset >= 0 &&
    topInset >= 0 &&
    rightInset >= 0 &&
    bottomInset >= 0;

  if (!allInsideBounds) {
    return {
      padding: fallbackPadding,
      alignItems: 'start',
    };
  }

  const isRow = direction === 'row' || direction === 'row-reverse';
  let inferredAlign: LayoutAlignItems = 'start';

  if (orderedChildren.length >= 2) {
    const crossStarts = orderedChildren.map((c) =>
      isRow ? c.y - container.y : c.x - container.x,
    );
    const crossCenters = orderedChildren.map((c) =>
      isRow
        ? c.y + c.height / 2 - container.y
        : c.x + c.width / 2 - container.x,
    );
    const crossEnds = orderedChildren.map((c) =>
      isRow
        ? container.y + container.height - (c.y + c.height)
        : container.x + container.width - (c.x + c.width),
    );
    const crossSizes = orderedChildren.map((c) => (isRow ? c.height : c.width));
    const sizeRange = Math.max(...crossSizes) - Math.min(...crossSizes);

    if (sizeRange > 2) {
      const startSpread = Math.max(...crossStarts) - Math.min(...crossStarts);
      const centerSpread = Math.max(...crossCenters) - Math.min(...crossCenters);
      const endSpread = Math.max(...crossEnds) - Math.min(...crossEnds);

      if (centerSpread < startSpread - 2 && centerSpread <= endSpread) {
        inferredAlign = 'center';
      } else if (endSpread < startSpread - 2 && endSpread < centerSpread) {
        inferredAlign = 'end';
      }
    }
  }

  if (hasCustomPadding(existingLayout?.padding)) {
    return {
      padding: fallbackPadding,
      alignItems: inferredAlign,
    };
  }

  let padLeft: number;
  let padRight: number;
  let padTop: number;
  let padBottom: number;

  if (isRow) {
    padLeft = leftInset;
    padRight = Math.min(leftInset, rightInset);
    if (inferredAlign === 'center') {
      if (Math.abs(topInset - bottomInset) <= 4) {
        const sym = Math.min(topInset, bottomInset);
        padTop = sym;
        padBottom = sym;
      } else {
        padTop = topInset;
        padBottom = bottomInset;
      }
    } else if (inferredAlign === 'end') {
      padBottom = bottomInset;
      padTop = Math.min(topInset, bottomInset);
    } else {
      padTop = topInset;
      padBottom = Math.min(topInset, bottomInset);
    }
  } else {
    padTop = topInset;
    padBottom = Math.min(topInset, bottomInset);
    if (inferredAlign === 'center') {
      if (Math.abs(leftInset - rightInset) <= 4) {
        const sym = Math.min(leftInset, rightInset);
        padLeft = sym;
        padRight = sym;
      } else {
        padLeft = leftInset;
        padRight = rightInset;
      }
    } else if (inferredAlign === 'end') {
      padRight = rightInset;
      padLeft = Math.min(leftInset, rightInset);
    } else {
      padLeft = leftInset;
      padRight = Math.min(leftInset, rightInset);
    }
  }

  return {
    padding: {
      top: Math.max(0, padTop),
      right: Math.max(0, padRight),
      bottom: Math.max(0, padBottom),
      left: Math.max(0, padLeft),
    },
    alignItems: inferredAlign,
  };
}

/**
 * Pure deterministic converter for switching a Frame between Freeform (`'none'`),
 * Stack (`'flex'`), and Grid (`'grid'`), parameterized by the layout solver function
 * to maintain a strict zero-cycle dependency graph.
 */
export function computeFrameModeConversionWithSolver(
  nodes: readonly DesignNode[],
  containerId: string,
  targetMode: LayoutMode,
  solveNodes: AutoLayoutNodesSolver,
  tokens?: DesignTokenCollection,
): FrameModeConversionResult | null {
  const container = nodes.find((n) => n.id === containerId);
  if (!container) return null;

  const existingLayout = container.layout;
  const previousMode: LayoutMode = existingLayout?.mode ?? 'none';
  const basePadding: NodePadding = existingLayout?.padding
    ? { ...existingLayout.padding }
    : { ...DEFAULT_CONVERSION_PADDING };

  const rawDirectChildren = nodes.filter(
    (n) =>
      n.parentId === containerId &&
      n.visible &&
      n.onCanvas !== false &&
      !isOutOfFlowPosition(n.layoutChild?.position),
  );

  if (targetMode === 'none') {
    const solvedBefore =
      previousMode !== 'none' ? solveNodes(nodes, containerId, tokens) : nodes;
    const solvedById = new Map(solvedBefore.map((n) => [n.id, n]));
    const directChildIds = new Set(rawDirectChildren.map((c) => c.id));

    const nextNodes = nodes.map((node) => {
      if (node.id === containerId) {
        const solvedContainer = solvedById.get(node.id) ?? node;
        return {
          ...solvedContainer,
          layout: {
            ...(existingLayout ?? {
              direction: 'column' as const,
              gap: 12,
              padding: basePadding,
            }),
            mode: 'none' as const,
          },
        };
      }
      if (directChildIds.has(node.id) && previousMode !== 'none') {
        return normalizeChildForFreeform(node, solvedById.get(node.id));
      }
      return solvedById.get(node.id) ?? node;
    });

    return {
      nextNodes,
      detectedDirection: existingLayout?.direction ?? 'column',
      estimatedGap: existingLayout?.gap ?? 12,
      childOrderIds: rawDirectChildren.map((c) => c.id),
    };
  }

  const preliminaryInnerWidth = Math.max(
    1,
    container.width - basePadding.left - basePadding.right,
  );

  // Normalize direct children BEFORE detecting axis, sorting visual order, and estimating
  // gap/padding/alignment so oversized 560x100 default text nodes do not skew conversion.
  const normalizedDirectChildren = rawDirectChildren.map((child) =>
    targetMode === 'flex'
      ? normalizeChildForFlex(child, {
          fromDifferentParent: false,
          previousParentMode: previousMode,
          maxMeasureWidth: preliminaryInnerWidth,
        })
      : normalizeChildForGrid(child, {
          fromDifferentParent: false,
          previousParentMode: previousMode,
        }),
  );

  let detectedDirection: LayoutDirection = existingLayout?.direction ?? 'column';
  let estimatedGap = existingLayout?.gap ?? 12;
  const orderedChildren = [...normalizedDirectChildren];

  const isConvertingFromFreeform = !existingLayout || existingLayout.mode === 'none';

  if (targetMode === 'flex' && isConvertingFromFreeform && orderedChildren.length >= 2) {
    const centersX = orderedChildren.map((c) => c.x + c.width / 2);
    const centersY = orderedChildren.map((c) => c.y + c.height / 2);
    const spreadX = Math.max(...centersX) - Math.min(...centersX);
    const spreadY = Math.max(...centersY) - Math.min(...centersY);
    detectedDirection = spreadX > spreadY ? 'row' : 'column';

    orderedChildren.sort((a, b) =>
      detectedDirection === 'row'
        ? a.x - b.x || a.y - b.y
        : a.y - b.y || a.x - b.x,
    );

    estimatedGap = estimateFlowGap(orderedChildren, detectedDirection, existingLayout?.gap ?? 12);
  } else if (targetMode === 'grid') {
    orderedChildren.sort(
      (a, b) => Math.round(a.y / 16) - Math.round(b.y / 16) || a.x - b.x,
    );
  }

  let resolvedFlexPadding = basePadding;
  let resolvedFlexAlign: LayoutAlignItems =
    existingLayout?.mode === 'flex' &&
    existingLayout.alignItems &&
    existingLayout.alignItems !== 'stretch'
      ? existingLayout.alignItems
      : 'start';

  if (targetMode === 'flex' && isConvertingFromFreeform) {
    const inferred = inferFreeformFlexPaddingAndAlignment(
      container,
      orderedChildren,
      detectedDirection,
      existingLayout,
    );
    resolvedFlexPadding = inferred.padding;
    resolvedFlexAlign = inferred.alignItems;
  }

  let resolvedGridPadding = basePadding;
  if (targetMode === 'grid' && isConvertingFromFreeform && !hasCustomPadding(existingLayout?.padding) && orderedChildren.length > 0) {
    const minX = Math.min(...orderedChildren.map((c) => c.x));
    const minY = Math.min(...orderedChildren.map((c) => c.y));
    const maxRight = Math.max(...orderedChildren.map((c) => c.x + c.width));
    const maxBottom = Math.max(...orderedChildren.map((c) => c.y + c.height));
    const leftInset = Math.round(minX - container.x);
    const topInset = Math.round(minY - container.y);
    const rightInset = Math.round(container.x + container.width - maxRight);
    const bottomInset = Math.round(container.y + container.height - maxBottom);
    if (leftInset >= 0 && topInset >= 0 && rightInset >= 0 && bottomInset >= 0) {
      resolvedGridPadding = {
        top: topInset,
        left: leftInset,
        right: Math.min(leftInset, rightInset),
        bottom: Math.min(topInset, bottomInset),
      };
    }
  }

  const nextLayout: NodeLayoutConfig =
    targetMode === 'flex'
      ? (() => {
          const flexConfig: NodeLayoutConfig = {
            ...(existingLayout ?? {
              direction: detectedDirection,
              gap: estimatedGap,
              padding: resolvedFlexPadding,
            }),
            mode: 'flex',
            direction: isConvertingFromFreeform ? detectedDirection : existingLayout.direction,
            gap: isConvertingFromFreeform ? estimatedGap : existingLayout.gap,
            justifyContent: existingLayout?.justifyContent ?? 'start',
            alignItems: resolvedFlexAlign,
            padding: resolvedFlexPadding,
          };
          // Clear Grid-inherited columnGap/rowGap when switching into unwrapped Stack
          // so `layout.gap` is never shadowed by stale Grid track gaps.
          if (previousMode !== 'flex' || flexConfig.wrap !== 'wrap') {
            delete flexConfig.columnGap;
            delete flexConfig.rowGap;
          }
          return flexConfig;
        })()
      : {
          ...(existingLayout ?? {
            direction: 'row',
            gap: 16,
            padding: resolvedGridPadding,
          }),
          mode: 'grid',
          gridColumnsMode: existingLayout?.gridColumnsMode ?? 'fixed',
          gridColumns: existingLayout?.gridColumns ?? 2,
          gridRowsMode: existingLayout?.gridRowsMode ?? 'auto',
          gap: existingLayout?.gap ?? 16,
          columnGap: existingLayout?.columnGap ?? existingLayout?.gap ?? 16,
          rowGap: existingLayout?.rowGap ?? existingLayout?.gap ?? 16,
          alignItems: existingLayout?.alignItems ?? 'stretch',
          padding: resolvedGridPadding,
        };

  // Reorder direct children slots in-place so visual order becomes DOM/AST order
  const orderedIds = orderedChildren.map((c) => c.id);
  const orderedSet = new Set(orderedIds);
  let childInsertCursor = 0;
  const reorderedWithLayout: DesignNode[] = nodes.map((node) => {
    if (node.id === containerId) {
      return { ...node, layout: nextLayout };
    }
    if (orderedSet.has(node.id)) {
      const replacement = orderedChildren[childInsertCursor] ?? node;
      childInsertCursor += 1;
      return replacement;
    }
    return node;
  });

  const solvedNodes = solveNodes(reorderedWithLayout, containerId, tokens);
  const normalizedById = new Map(orderedChildren.map((c) => [c.id, c]));
  const finalNodes = solvedNodes.map((node) => {
    const normalizedChild = normalizedById.get(node.id);
    if (normalizedChild && normalizedChild.layoutChild !== node.layoutChild) {
      return {
        ...node,
        layoutChild: normalizedChild.layoutChild,
      };
    }
    return node;
  });

  return {
    nextNodes: finalNodes,
    detectedDirection: nextLayout.direction,
    estimatedGap: nextLayout.gap,
    childOrderIds: orderedIds,
  };
}
