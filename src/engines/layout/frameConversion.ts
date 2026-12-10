import { canNodeOwnAutoLayout } from '../../core/document/layers';
import { DEFAULT_AUTO_LAYOUT_TOLERANCE_PX } from './autoConstruct/types';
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
  classifyChildrenFlowRoles,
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
  readonly pinnedOutOfFlowIds?: readonly string[];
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
 * When all in-flow children lie inside the container's bounds:
 * - For >= 2 children, all 4 visual insets (`top`, `right`, `bottom`, `left`)
 *   match the children's bounding box so `start`, `center`, and `end` cross-axis
 *   alignments and `hug` container sizing produce a 0px positional jump.
 * - For a single child inside bounds, `left` and `top` match the child's exact
 *   inset (0px jump at `start` alignment) while keeping symmetric `right`/`bottom`
 *   headroom so 9-box alignment remains interactive.
 * - When any child lies outside the container's bounds, falls back to standard
 *   16px padding and `'start'` alignment so out-of-bounds layers are pulled cleanly
 *   into the container's top-left content box.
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

  if (orderedChildren.length === 1) {
    return {
      padding: {
        top: Math.max(0, topInset),
        right: Math.max(0, Math.min(leftInset, rightInset)),
        bottom: Math.max(0, Math.min(topInset, bottomInset)),
        left: Math.max(0, leftInset),
      },
      alignItems: 'start',
    };
  }

  return {
    padding: {
      top: Math.max(0, topInset),
      right: Math.max(0, rightInset),
      bottom: Math.max(0, bottomInset),
      left: Math.max(0, leftInset),
    },
    alignItems: inferredAlign,
  };
}

interface InferredFreeformGridMetrics {
  readonly columns: number;
  readonly columnGap: number;
  readonly rowGap: number;
  readonly orderedChildren: readonly DesignNode[];
}

/** Conservatively recognizes regular 2D grids from actual Freeform child placement. */
function inferFreeformGridMetrics(children: readonly DesignNode[], tolerancePx = DEFAULT_AUTO_LAYOUT_TOLERANCE_PX): InferredFreeformGridMetrics | null {
  if (children.length < 4) return null;
  const sorted = [...children].sort((a,b)=>a.y-b.y || a.x-b.x);
  const bands: Array<{minY:number;maxY:number;nodes:DesignNode[]}> = [];
  for (const node of sorted) {
    const top=node.y, bottom=node.y+node.height;
    let bestBand:(typeof bands)[number]|null=null, bestOverlap=0;
    for(const band of bands){
      const overlap=Math.min(band.maxY,bottom)-Math.max(band.minY,top);
      const minHeight=Math.max(1,Math.min(band.maxY-band.minY,node.height));
      if(overlap>=Math.min(6,minHeight*0.35) && overlap>bestOverlap){bestBand=band;bestOverlap=overlap;}
    }
    if(bestBand){bestBand.nodes.push(node);bestBand.minY=Math.min(bestBand.minY,top);bestBand.maxY=Math.max(bestBand.maxY,bottom);}
    else bands.push({minY:top,maxY:bottom,nodes:[node]});
  }
  const rows=bands.sort((a,b)=>a.minY-b.minY).map(b=>[...b.nodes].sort((a,c)=>a.x-c.x || a.y-c.y));
  if(rows.length<2)return null;
  const columns=Math.max(...rows.map(row=>row.length));
  if(columns<2 || rows.some((row,i)=>row.length<1 || row.length>columns || (i<rows.length-1 && row.length!==columns)))return null;
  for(let column=0;column<columns;column+=1){
    const track=rows.map(row=>row[column]).filter((n):n is DesignNode=>Boolean(n));
    if(track.length<2)continue;
    const xs=track.map(n=>n.x),ws=track.map(n=>n.width);
    if(Math.max(...xs)-Math.min(...xs)>Math.max(4,tolerancePx) ||
       Math.max(...ws)-Math.min(...ws)>Math.max(4,tolerancePx))return null;
  }
  const columnGaps=rows.flatMap(row=>row.slice(1).map((n,i)=>n.x-(row[i].x+row[i].width)));
  if(columnGaps.some(g=>g < -1) || (columnGaps.length>1 && Math.max(...columnGaps)-Math.min(...columnGaps)>Math.max(6,tolerancePx*1.5)))return null;
  const rowGaps=rows.slice(1).map((row,i)=>Math.min(...row.map(n=>n.y))-Math.max(...rows[i].map(n=>n.y+n.height)));
  if(rowGaps.some(g=>g < -1) || (rowGaps.length>1 && Math.max(...rowGaps)-Math.min(...rowGaps)>Math.max(6,tolerancePx*1.5)))return null;
  const avg=(values:readonly number[])=>values.length?Math.max(0,Math.round(values.reduce((s,v)=>s+v,0)/values.length)):16;
  return {columns,columnGap:avg(columnGaps),rowGap:avg(rowGaps),orderedChildren:rows.flat()};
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
  if (!container || !canNodeOwnAutoLayout(container)) return null;

  const existingLayout = container.layout;
  const previousMode: LayoutMode = existingLayout?.mode ?? 'none';
  const basePadding: NodePadding = existingLayout?.padding
    ? { ...existingLayout.padding }
    : { ...DEFAULT_CONVERSION_PADDING };

  const allVisibleDirectChildren = nodes.filter(
    (n) => n.parentId === containerId && n.visible && n.onCanvas !== false,
  );

  if (targetMode === 'none') {
    const solvedBefore =
      previousMode !== 'none' ? solveNodes(nodes, containerId, tokens) : nodes;
    const solvedById = new Map(solvedBefore.map((n) => [n.id, n]));
    const flowChildIds = new Set(
      allVisibleDirectChildren
        .filter((c) => !isOutOfFlowPosition(c.layoutChild?.position))
        .map((c) => c.id),
    );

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
      if (flowChildIds.has(node.id) && previousMode !== 'none') {
        return normalizeChildForFreeform(node, solvedById.get(node.id));
      }
      return solvedById.get(node.id) ?? node;
    });

    return {
      nextNodes,
      detectedDirection: existingLayout?.direction ?? 'column',
      estimatedGap: existingLayout?.gap ?? 12,
      childOrderIds: [...flowChildIds],
      pinnedOutOfFlowIds: [],
    };
  }

  const isConvertingFromFreeform = !existingLayout || existingLayout.mode === 'none';

  // Classify background decorations, floating decorations, and corner/overlay badges
  // when converting from Freeform so they are pinned as position:'absolute' at their
  // exact visual coordinates instead of jumping into the 1D Flex/Grid flow.
  const flowRoleByChildId = isConvertingFromFreeform
    ? classifyChildrenFlowRoles(container, allVisibleDirectChildren)
    : new Map<string, { isOutOfFlow: boolean }>(
        allVisibleDirectChildren.map((c) => [
          c.id,
          { isOutOfFlow: isOutOfFlowPosition(c.layoutChild?.position) },
        ]),
      );

  const pinnedOutOfFlowById = new Map<string, DesignNode>();
  const rawDirectChildren: DesignNode[] = [];

  for (const child of allVisibleDirectChildren) {
    const roleInfo = flowRoleByChildId.get(child.id);
    if (roleInfo?.isOutOfFlow) {
      const pinnedChild: DesignNode = isOutOfFlowPosition(child.layoutChild?.position)
        ? child
        : {
            ...child,
            layoutChild: {
              ...(child.layoutChild ?? {}),
              position: 'absolute',
            },
          };
      pinnedOutOfFlowById.set(child.id, pinnedChild);
    } else {
      rawDirectChildren.push(child);
    }
  }

  const preliminaryInnerWidth = Math.max(
    1,
    container.width - basePadding.left - basePadding.right,
  );

  // Normalize direct in-flow children BEFORE detecting axis, sorting visual order, and estimating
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
  let orderedChildren = [...normalizedDirectChildren];
  const inferredGrid = targetMode === 'grid' && isConvertingFromFreeform
    ? inferFreeformGridMetrics(orderedChildren)
    : null;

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
    orderedChildren = inferredGrid
      ? [...inferredGrid.orderedChildren]
      : orderedChildren.sort((a,b)=>Math.round(a.y/16)-Math.round(b.y/16) || a.x-b.x);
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
  if (
    targetMode === 'grid' &&
    isConvertingFromFreeform &&
    !hasCustomPadding(existingLayout?.padding) &&
    orderedChildren.length > 0
  ) {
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
          gridColumns: existingLayout?.gridColumns ?? inferredGrid?.columns ?? 2,
          gridRowsMode: existingLayout?.gridRowsMode ?? 'auto',
          gap: existingLayout?.gap ?? inferredGrid?.columnGap ?? 16,
          columnGap: existingLayout?.columnGap ?? (
            isConvertingFromFreeform && inferredGrid ? inferredGrid.columnGap : existingLayout?.gap ?? 16
          ),
          rowGap: existingLayout?.rowGap ?? (
            isConvertingFromFreeform && inferredGrid ? inferredGrid.rowGap : existingLayout?.gap ?? 16
          ),
          alignItems: existingLayout?.alignItems ?? 'stretch',
          padding: resolvedGridPadding,
        };

  // Reorder direct in-flow children slots in-place so visual order becomes DOM/AST order,
  // while preserving out-of-flow pinned children at their exact Z-order slots.
  const orderedIds = orderedChildren.map((c) => c.id);
  const orderedSet = new Set(orderedIds);
  let childInsertCursor = 0;
  const reorderedWithLayout: DesignNode[] = nodes.map((node) => {
    if (node.id === containerId) {
      return { ...node, layout: nextLayout };
    }
    const pinnedOutOfFlow = pinnedOutOfFlowById.get(node.id);
    if (pinnedOutOfFlow) {
      return pinnedOutOfFlow;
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
    const pinnedOutOfFlow = pinnedOutOfFlowById.get(node.id);
    if (pinnedOutOfFlow && pinnedOutOfFlow.layoutChild !== node.layoutChild) {
      return {
        ...node,
        layoutChild: pinnedOutOfFlow.layoutChild,
      };
    }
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
    pinnedOutOfFlowIds: [...pinnedOutOfFlowById.keys()],
  };
}
