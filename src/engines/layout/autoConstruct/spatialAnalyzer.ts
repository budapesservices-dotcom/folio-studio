import type {
  DesignNode,
  LayoutAlignItems,
  LayoutDirection,
} from '../../../core/document/types';
import {
  classifyChildrenFlowRoles,
  type OutOfFlowClassificationRole,
} from '../childNormalization';
import { estimateFlowGap } from '../frameConversion';
import type { AutoLayoutBounds, AutoLayoutOutOfFlowPin } from './types';

export interface SpatialSliceCluster {
  readonly direction: LayoutDirection;
  readonly items: readonly DesignNode[];
  readonly bounds: AutoLayoutBounds;
  readonly gap: number;
  readonly alignItems: LayoutAlignItems;
  readonly crossAlignmentSpreadPx: number;
}

export interface SpatialStructureAnalysis {
  readonly rootMode: 'flex' | 'grid';
  readonly rootDirection: LayoutDirection;
  readonly isMultiLevel: boolean;
  readonly gridColumns?: number;
  readonly columnGap?: number;
  readonly rowGap?: number;
  readonly slices: readonly SpatialSliceCluster[];
  readonly inFlowNodes: readonly DesignNode[];
  readonly outOfFlowNodes: readonly DesignNode[];
  readonly pinnedOutOfFlow: readonly AutoLayoutOutOfFlowPin[];
}

export function computeNodeListBounds(items: readonly DesignNode[]): AutoLayoutBounds {
  if (items.length === 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const minX = Math.min(...items.map((n) => n.x));
  const minY = Math.min(...items.map((n) => n.y));
  const maxRight = Math.max(...items.map((n) => n.x + n.width));
  const maxBottom = Math.max(...items.map((n) => n.y + n.height));
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxRight - minX),
    height: Math.max(1, maxBottom - minY),
  };
}

export function inferClusterCrossAlign(
  items: readonly DesignNode[],
  direction: LayoutDirection,
): { alignItems: LayoutAlignItems; spreadPx: number } {
  if (items.length < 2) {
    return { alignItems: 'start', spreadPx: 0 };
  }
  const isRow = direction === 'row' || direction === 'row-reverse';
  const starts = items.map((c) => (isRow ? c.y : c.x));
  const centers = items.map((c) => (isRow ? c.y + c.height / 2 : c.x + c.width / 2));
  const ends = items.map((c) => (isRow ? c.y + c.height : c.x + c.width));
  const sizes = items.map((c) => (isRow ? c.height : c.width));
  const sizeRange = Math.max(...sizes) - Math.min(...sizes);

  const startSpread = Math.max(...starts) - Math.min(...starts);
  const centerSpread = Math.max(...centers) - Math.min(...centers);
  const endSpread = Math.max(...ends) - Math.min(...ends);

  if (sizeRange <= 2) {
    return { alignItems: 'start', spreadPx: startSpread };
  }

  if (centerSpread < startSpread - 1.5 && centerSpread <= endSpread) {
    return { alignItems: 'center', spreadPx: centerSpread };
  }
  if (endSpread < startSpread - 1.5 && endSpread < centerSpread) {
    return { alignItems: 'end', spreadPx: endSpread };
  }
  return { alignItems: 'start', spreadPx: startSpread };
}

/**
 * Partitions nodes into horizontal row bands where nodes whose Y-intervals
 * overlap significantly belong to the same row slice.
 */
function partitionIntoRowBands(items: readonly DesignNode[]): DesignNode[][] {
  if (items.length === 0) return [];
  const sortedByY = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const bands: Array<{ minY: number; maxY: number; nodes: DesignNode[] }> = [];

  for (const node of sortedByY) {
    const nodeTop = node.y;
    const nodeBottom = node.y + node.height;
    const lastBand = bands[bands.length - 1];

    if (!lastBand) {
      bands.push({ minY: nodeTop, maxY: nodeBottom, nodes: [node] });
      continue;
    }

    const overlapY = Math.min(lastBand.maxY, nodeBottom) - Math.max(lastBand.minY, nodeTop);
    const minHeight = Math.max(1, Math.min(lastBand.maxY - lastBand.minY, node.height));
    const sharesRowBand = overlapY >= Math.min(6, minHeight * 0.35);

    if (sharesRowBand) {
      lastBand.nodes.push(node);
      lastBand.minY = Math.min(lastBand.minY, nodeTop);
      lastBand.maxY = Math.max(lastBand.maxY, nodeBottom);
    } else {
      bands.push({ minY: nodeTop, maxY: nodeBottom, nodes: [node] });
    }
  }

  return bands.map((band) => [...band.nodes].sort((a, b) => a.x - b.x || a.y - b.y));
}

/**
 * Partitions nodes into vertical column bands where nodes whose X-intervals
 * overlap significantly belong to the same column slice.
 */
function partitionIntoColumnBands(items: readonly DesignNode[]): DesignNode[][] {
  if (items.length === 0) return [];
  const sortedByX = [...items].sort((a, b) => a.x - b.x || a.y - b.y);
  const bands: Array<{ minX: number; maxX: number; nodes: DesignNode[] }> = [];

  for (const node of sortedByX) {
    const nodeLeft = node.x;
    const nodeRight = node.x + node.width;
    const lastBand = bands[bands.length - 1];

    if (!lastBand) {
      bands.push({ minX: nodeLeft, maxX: nodeRight, nodes: [node] });
      continue;
    }

    const overlapX = Math.min(lastBand.maxX, nodeRight) - Math.max(lastBand.minX, nodeLeft);
    const minWidth = Math.max(1, Math.min(lastBand.maxX - lastBand.minX, node.width));
    const sharesColumnBand = overlapX >= Math.min(6, minWidth * 0.35);

    if (sharesColumnBand) {
      lastBand.nodes.push(node);
      lastBand.minX = Math.min(lastBand.minX, nodeLeft);
      lastBand.maxX = Math.max(lastBand.maxX, nodeRight);
    } else {
      bands.push({ minX: nodeLeft, maxX: nodeRight, nodes: [node] });
    }
  }

  return bands.map((band) => [...band.nodes].sort((a, b) => a.y - b.y || a.x - b.x));
}

function isRegular2DGrid(rowBands: readonly (readonly DesignNode[])[]): {
  isGrid: boolean;
  columns: number;
  columnGap: number;
  rowGap: number;
} {
  if (rowBands.length < 2) {
    return { isGrid: false, columns: 1, columnGap: 16, rowGap: 16 };
  }
  const cols = rowBands[0].length;
  if (cols < 2) {
    return { isGrid: false, columns: 1, columnGap: 16, rowGap: 16 };
  }

  for (let r = 0; r < rowBands.length; r += 1) {
    const row = rowBands[r];
    if (r < rowBands.length - 1 && row.length !== cols) {
      return { isGrid: false, columns: cols, columnGap: 16, rowGap: 16 };
    }
    if (r === rowBands.length - 1 && (row.length < 1 || row.length > cols)) {
      return { isGrid: false, columns: cols, columnGap: 16, rowGap: 16 };
    }
    // Check row height uniformity
    const heights = row.map((item) => item.height);
    if (Math.max(...heights) - Math.min(...heights) > 4) {
      return { isGrid: false, columns: cols, columnGap: 16, rowGap: 16 };
    }
  }

  // Verify column X and width alignment across all rows
  for (let c = 0; c < cols; c += 1) {
    const colItems = rowBands
      .map((row) => row[c])
      .filter((item): item is DesignNode => item !== undefined);
    if (colItems.length < 2) continue;
    const xs = colItems.map((item) => item.x);
    const ws = colItems.map((item) => item.width);
    if (Math.max(...xs) - Math.min(...xs) > 4 || Math.max(...ws) - Math.min(...ws) > 4) {
      return { isGrid: false, columns: cols, columnGap: 16, rowGap: 16 };
    }
  }

  const colGap = estimateFlowGap(rowBands[0], 'row', 16);
  const firstColItems = rowBands.map((row) => row[0]);
  const rowGap = estimateFlowGap(firstColItems, 'column', 16);

  return {
    isGrid: true,
    columns: cols,
    columnGap: colGap,
    rowGap,
  };
}

function buildSliceCluster(
  items: readonly DesignNode[],
  direction: LayoutDirection,
): SpatialSliceCluster {
  const ordered = [...items].sort((a, b) =>
    direction === 'row' ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x,
  );
  const bounds = computeNodeListBounds(ordered);
  const gap = estimateFlowGap(ordered, direction, 12);
  const { alignItems, spreadPx } = inferClusterCrossAlign(ordered, direction);
  return {
    direction,
    items: ordered,
    bounds,
    gap,
    alignItems,
    crossAlignmentSpreadPx: spreadPx,
  };
}

/**
 * Analyzes the spatial arrangement of pre-normalized children inside a Frame:
 * - Separates out-of-flow layers (`explicit-absolute`, `background-decoration`,
 *   `floating-decoration`, `corner-badge`) from in-flow items.
 * - Detects whether the in-flow items form:
 *   1. A flat 1D row or column (`isMultiLevel: false`)
 *   2. A regular 2D Grid (`rootMode: 'grid'`)
 *   3. A multi-level hierarchy (`isMultiLevel: true`, e.g. a column stack containing
 *      nested horizontal rows, or a row stack containing nested vertical columns).
 */
export function analyzeContainerSpatialStructure(
  container: DesignNode,
  normalizedChildren: readonly DesignNode[],
  allowNestedConstruction = true,
): SpatialStructureAnalysis {
  const flowClassification = classifyChildrenFlowRoles(container, normalizedChildren);

  const inFlowNodes: DesignNode[] = [];
  const outOfFlowNodes: DesignNode[] = [];
  const pinnedOutOfFlow: AutoLayoutOutOfFlowPin[] = [];

  for (const child of normalizedChildren) {
    const info = flowClassification.get(child.id);
    if (info?.isOutOfFlow) {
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

  if (inFlowNodes.length <= 1) {
    const slice = buildSliceCluster(inFlowNodes, 'column');
    return {
      rootMode: 'flex',
      rootDirection: 'column',
      isMultiLevel: false,
      slices: inFlowNodes.length > 0 ? [slice] : [],
      inFlowNodes,
      outOfFlowNodes,
      pinnedOutOfFlow,
    };
  }

  const rowBands = partitionIntoRowBands(inFlowNodes);
  const colBands = partitionIntoColumnBands(inFlowNodes);

  // 1. Check if the items form a uniform 2D Grid (e.g. 2x2 or 3x2 cards of equal column widths)
  const gridCheck = isRegular2DGrid(rowBands);
  if (gridCheck.isGrid) {
    const rowSlices = rowBands.map((band) => buildSliceCluster(band, 'row'));
    return {
      rootMode: 'grid',
      rootDirection: 'row',
      isMultiLevel: false,
      gridColumns: gridCheck.columns,
      columnGap: gridCheck.columnGap,
      rowGap: gridCheck.rowGap,
      slices: rowSlices,
      inFlowNodes,
      outOfFlowNodes,
      pinnedOutOfFlow,
    };
  }

  // 2. Check for Multi-Level Column-of-Rows (e.g. Header Row + Body + Footer Row)
  const hasMultiItemRowBand = rowBands.some((b) => b.length >= 2);
  if (allowNestedConstruction && rowBands.length >= 2 && hasMultiItemRowBand) {
    const rowSlices = rowBands.map((band) => buildSliceCluster(band, 'row'));
    return {
      rootMode: 'flex',
      rootDirection: 'column',
      isMultiLevel: true,
      slices: rowSlices,
      inFlowNodes,
      outOfFlowNodes,
      pinnedOutOfFlow,
    };
  }

  // 3. Check for Multi-Level Row-of-Columns (e.g. Left Media/Sidebar + Right stacked content column)
  const hasMultiItemColBand = colBands.some((b) => b.length >= 2);
  if (allowNestedConstruction && colBands.length >= 2 && hasMultiItemColBand && rowBands.length === 1) {
    const colSlices = colBands.map((band) => buildSliceCluster(band, 'column'));
    return {
      rootMode: 'flex',
      rootDirection: 'row',
      isMultiLevel: true,
      slices: colSlices,
      inFlowNodes,
      outOfFlowNodes,
      pinnedOutOfFlow,
    };
  }

  // 4. Flat 1D Row or Column
  const centersX = inFlowNodes.map((c) => c.x + c.width / 2);
  const centersY = inFlowNodes.map((c) => c.y + c.height / 2);
  const spreadX = Math.max(...centersX) - Math.min(...centersX);
  const spreadY = Math.max(...centersY) - Math.min(...centersY);
  const flatDirection: LayoutDirection = spreadX > spreadY ? 'row' : 'column';
  const flatSlice = buildSliceCluster(inFlowNodes, flatDirection);

  return {
    rootMode: 'flex',
    rootDirection: flatDirection,
    isMultiLevel: false,
    slices: [flatSlice],
    inFlowNodes,
    outOfFlowNodes,
    pinnedOutOfFlow,
  };
}
