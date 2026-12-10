import type { DesignNode } from '../../../core/document/types';
import type { EffectiveLayerState } from '../../../core/document/layers';
import { getNodeWorldGeometry } from './snappingGeometry';
import {
  FRACTION_SPECS,
  PRIORITY_FRACTIONAL,
  PRIORITY_SPACING,
  roundSnapValue,
  type ConsiderAxisFn,
} from './snappingTypes';

interface SnapAnchor {
  readonly value: number;
  readonly name: string;
}

interface FractionalSnapRegion {
  readonly axis: 'x' | 'y';
  readonly start: number;
  readonly end: number;
  readonly crossStart: number;
  readonly crossEnd: number;
  readonly id: string;
  readonly label: string;
  readonly isGap: boolean;
}

interface GridPlacement {
  readonly child: DesignNode;
  readonly rowStart: number;
  readonly colStart: number;
  readonly rowSpan: number;
}

export interface LayoutFractionalSnapParams {
  readonly nodes: readonly DesignNode[];
  readonly nodeById?: ReadonlyMap<string, DesignNode>;
  readonly scopeContainerId: string | null;
  readonly excludedIds: ReadonlySet<string>;
  readonly layerStates?: ReadonlyMap<string, EffectiveLayerState> | null;
  readonly rawBounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly rawDx: number;
  readonly rawDy: number;
  readonly releaseTol: number;
  readonly allowX: boolean;
  readonly allowY: boolean;
  readonly subjectXAnchors: readonly SnapAnchor[];
  readonly subjectYAnchors: readonly SnapAnchor[];
  readonly considerAxis: ConsiderAxisFn;
}

function isOutOfFlow(node: DesignNode): boolean {
  const position = node.layoutChild?.position;
  return position === 'absolute' || position === 'fixed' || position === 'sticky';
}

function resolveCssLengthToPx(
  value: { value: number; unit: string } | undefined,
  referencePx: number,
  fallbackPx: number,
): number {
  if (!value || !Number.isFinite(value.value)) return fallbackPx;
  switch (value.unit) {
    case 'px': return value.value;
    case '%': return (value.value / 100) * referencePx;
    case 'rem':
    case 'em': return value.value * 16;
    case 'vw': return (value.value / 100) * 1440;
    case 'vh':
    case 'dvh': return (value.value / 100) * 900;
    default: return value.value;
  }
}

function expandTrackTokens(template: string | undefined): string[] | null {
  const trimmed = template?.trim();
  if (!trimmed) return null;
  const repeatMatch = /^repeat\(\s*(\d+)\s*,\s*([^)]+)\)$/.exec(trimmed);
  const tokens = repeatMatch
    ? Array.from({ length: Math.max(1, Math.min(24, Number(repeatMatch[1]))) }, () => repeatMatch[2].trim())
    : trimmed.split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.length <= 24 ? tokens : null;
}

/** Mirrors the track sizing rules used by the native Grid layout solver. */
function resolveGridColumnWidths(container: DesignNode, innerWidth: number, colGap: number): number[] {
  const layout = container.layout!;
  const columnsMode = layout.gridColumnsMode ?? 'fixed';
  if (columnsMode === 'auto-fit') {
    const minCardPx = Math.max(40, resolveCssLengthToPx(layout.gridMinColumnWidth, innerWidth, 220));
    const cols = Math.max(1, Math.min(24, Math.floor((innerWidth + colGap) / (minCardPx + colGap))));
    const width = Math.max(1, (innerWidth - colGap * (cols - 1)) / cols);
    return Array.from({ length: cols }, () => width);
  }

  if (columnsMode === 'custom') {
    const tokens = expandTrackTokens(layout.gridTemplateColumns);
    if (tokens) {
      const available = Math.max(1, innerWidth - Math.max(0, tokens.length - 1) * colGap);
      const fixed: Array<number | null> = [];
      const weights: number[] = [];
      let usedFixed = 0;
      let totalWeight = 0;
      for (const token of tokens) {
        if (token.endsWith('fr')) {
          const raw = Number(token.slice(0, -2));
          const weight = Number.isFinite(raw) && raw > 0 ? raw : 1;
          fixed.push(null);
          weights.push(weight);
          totalWeight += weight;
        } else if (token.endsWith('px')) {
          const width = Math.max(1, Number(token.slice(0, -2)) || 100);
          fixed.push(width);
          weights.push(0);
          usedFixed += width;
        } else if (token.endsWith('%')) {
          const width = Math.max(1, (Math.max(1, Number(token.slice(0, -1)) || 50) / 100) * available);
          fixed.push(width);
          weights.push(0);
          usedFixed += width;
        } else if (token.endsWith('rem') || token.endsWith('em')) {
          const width = Math.max(0.5, Number(token.replace(/r?em$/, '')) || 10) * 16;
          fixed.push(width);
          weights.push(0);
          usedFixed += width;
        } else {
          fixed.push(null);
          weights.push(1);
          totalWeight += 1;
        }
      }
      const remaining = Math.max(1, available - usedFixed);
      return tokens.map((_, index) => {
        const width = fixed[index];
        return width !== null ? width : Math.max(1, (remaining * weights[index]) / Math.max(1, totalWeight));
      });
    }
  }

  const cols = Math.max(1, Math.min(24, Math.round(layout.gridColumns ?? 2)));
  const width = Math.max(1, (innerWidth - colGap * (cols - 1)) / cols);
  return Array.from({ length: cols }, () => width);
}

/** Mirrors Grid auto-placement and row sizing so guides follow real cells, including spans. */
function resolveGridRows(
  container: DesignNode,
  children: readonly DesignNode[],
  cols: number,
  innerHeight: number,
  rowGap: number,
): { heights: number[]; placements: GridPlacement[] } {
  const layout = container.layout!;
  const occupied: boolean[][] = [];
  const placements: GridPlacement[] = [];
  const ensureRow = (row: number) => {
    while (occupied.length <= row) occupied.push(Array.from({ length: cols }, () => false));
  };
  const canPlace = (row: number, col: number, colSpan: number, rowSpan: number) => {
    if (col + colSpan > cols) return false;
    for (let dr = 0; dr < rowSpan; dr += 1) {
      ensureRow(row + dr);
      for (let dc = 0; dc < colSpan; dc += 1) if (occupied[row + dr][col + dc]) return false;
    }
    return true;
  };
  const markOccupied = (row: number, col: number, colSpan: number, rowSpan: number) => {
    for (let dr = 0; dr < rowSpan; dr += 1) {
      ensureRow(row + dr);
      for (let dc = 0; dc < colSpan; dc += 1) occupied[row + dr][col + dc] = true;
    }
  };

  let scanRow = 0;
  let scanCol = 0;
  const maxRows = Math.max(256, children.length * 6 + 16);
  for (const child of children) {
    const colSpan = child.layoutChild?.gridColumnSpanFull
      ? cols
      : Math.max(1, Math.min(cols, Math.round(child.layoutChild?.gridColumnSpan ?? 1)));
    const rowSpan = Math.max(1, Math.min(6, Math.round(child.layoutChild?.gridRowSpan ?? 1)));
    let placed = false;
    let row = scanRow;
    let col = scanCol;
    while (!placed && row < maxRows) {
      if (canPlace(row, col, colSpan, rowSpan)) {
        markOccupied(row, col, colSpan, rowSpan);
        placements.push({ child, rowStart: row, colStart: col, rowSpan });
        scanRow = row;
        scanCol = col + colSpan;
        if (scanCol >= cols) { scanRow += 1; scanCol = 0; }
        placed = true;
      } else {
        col += 1;
        if (col >= cols) { row += 1; col = 0; }
      }
    }
  }

  const customTokens = layout.gridRowsMode === 'custom'
    ? expandTrackTokens(layout.gridTemplateRows)
    : null;
  const totalRows = Math.max(
    occupied.length,
    layout.gridRowsMode === 'fixed' && layout.gridRows ? Math.round(layout.gridRows) : 0,
    customTokens?.length ?? 0,
    children.length === 0 ? 1 : 0,
  );
  const heights = Array.from({ length: totalRows }, () => 1);
  // An empty Grid still has a usable visual canvas: expose one implicit row for snapping.
  if (children.length === 0 && layout.gridRowsMode !== 'fixed' && layout.gridRowsMode !== 'custom' && heights.length === 1) {
    heights[0] = innerHeight;
  }

  for (const placement of placements) {
    if (placement.rowSpan !== 1) continue;
    heights[placement.rowStart] = Math.max(heights[placement.rowStart] ?? 1, placement.child.height);
  }
  for (const placement of placements) {
    if (placement.rowSpan <= 1) continue;
    let spanHeight = 0;
    for (let offset = 0; offset < placement.rowSpan; offset += 1) {
      spanHeight += heights[placement.rowStart + offset] ?? 1;
    }
    spanHeight += Math.max(0, placement.rowSpan - 1) * rowGap;
    if (placement.child.height > spanHeight) {
      const deficit = (placement.child.height - spanHeight) / placement.rowSpan;
      for (let offset = 0; offset < placement.rowSpan; offset += 1) {
        heights[placement.rowStart + offset] = (heights[placement.rowStart + offset] ?? 1) + deficit;
      }
    }
  }

  if (container.layoutChild?.heightMode !== 'hug' && totalRows > 0) {
    if (layout.gridRowsMode === 'custom' && layout.gridTemplateRows) {
      const tokens = customTokens ?? [];
      const rowCount = Math.max(tokens.length, heights.length);
      const available = Math.max(1, innerHeight - Math.max(0, rowCount - 1) * rowGap);
      const fixed: Array<number | null> = [];
      const weights: number[] = [];
      let usedFixed = 0;
      let totalWeight = 0;
      for (let row = 0; row < rowCount; row += 1) {
        const token = tokens[row] ?? 'auto';
        const natural = Math.max(1, heights[row] ?? 1);
        if (token.endsWith('fr')) {
          const raw = Number(token.slice(0, -2));
          const weight = Number.isFinite(raw) && raw > 0 ? raw : 1;
          fixed.push(null); weights.push(weight); totalWeight += weight;
        } else if (token.endsWith('px')) {
          const px = Math.max(1, Number(token.slice(0, -2)) || natural);
          fixed.push(px); weights.push(0); usedFixed += px;
        } else if (token.endsWith('%')) {
          const px = Math.max(1, (Math.max(1, Number(token.slice(0, -1)) || 50) / 100) * available);
          fixed.push(px); weights.push(0); usedFixed += px;
        } else if (token.endsWith('rem') || token.endsWith('em')) {
          const px = Math.max(0.5, Number(token.replace(/r?em$/, '')) || 2) * 16;
          fixed.push(px); weights.push(0); usedFixed += px;
        } else if (token === 'auto' || token.startsWith('minmax(')) {
          fixed.push(natural); weights.push(0); usedFixed += natural;
        } else {
          fixed.push(null); weights.push(1); totalWeight += 1;
        }
      }
      const remaining = Math.max(0, available - usedFixed);
      return {
        heights: Array.from({ length: rowCount }, (_, row) => {
          const fixedHeight = fixed[row];
          return fixedHeight !== null
            ? fixedHeight
            : Math.max(heights[row] ?? 1, (remaining * weights[row]) / Math.max(1, totalWeight), 1);
        }),
        placements,
      };
    }
    if (layout.gridRowsMode === 'fixed' && (layout.gridRows ?? 0) >= 1) {
      const available = Math.max(1, innerHeight - Math.max(0, totalRows - 1) * rowGap);
      const equalHeight = Math.max(1, available / totalRows);
      const naturalSum = heights.reduce((sum, value) => sum + value, 0);
      if (naturalSum < available) {
        for (let row = 0; row < heights.length; row += 1) heights[row] = Math.max(heights[row], equalHeight);
      }
    }
  }
  return { heights, placements };
}

function emitFractionalRegion(
  region: FractionalSnapRegion,
  rawBounds: LayoutFractionalSnapParams['rawBounds'],
  rawDx: number,
  rawDy: number,
  releaseTol: number,
  allowX: boolean,
  allowY: boolean,
  subjectXAnchors: readonly SnapAnchor[],
  subjectYAnchors: readonly SnapAnchor[],
  considerAxis: ConsiderAxisFn,
): void {
  const span = region.end - region.start;
  if (span < 1) return;
  if (region.axis === 'x') {
    if (!allowX || rawBounds.y + rawBounds.height < region.crossStart - releaseTol || rawBounds.y > region.crossEnd + releaseTol) return;
  } else if (!allowY || rawBounds.x + rawBounds.width < region.crossStart - releaseTol || rawBounds.x > region.crossEnd + releaseTol) {
    return;
  }

  const anchors = region.axis === 'x' ? subjectXAnchors : subjectYAnchors;
  const rawDelta = region.axis === 'x' ? rawDx : rawDy;
  const priority = region.isGap ? PRIORITY_SPACING - 0.25 : PRIORITY_FRACTIONAL - 0.5;

  for (const spec of FRACTION_SPECS) {
    const position = roundSnapValue(region.start + span * spec.ratio);
    for (const anchor of anchors) {
      const adjustment = position - anchor.value;
      if (Math.abs(adjustment) > releaseTol + 1e-6) continue;
      const guide = region.axis === 'x'
        ? {
            axis: 'x' as const,
            position,
            x1: position,
            y1: roundSnapValue(region.crossStart),
            x2: position,
            y2: roundSnapValue(region.crossEnd),
            kind: 'fractional' as const,
            label: `${region.label} · ${spec.label}`,
          }
        : {
            axis: 'y' as const,
            position,
            x1: roundSnapValue(region.crossStart),
            y1: position,
            x2: roundSnapValue(region.crossEnd),
            y2: position,
            kind: 'fractional' as const,
            label: `${region.label} · ${spec.label}`,
          };
      considerAxis(
        `layout-frac:${region.id}:${spec.label}:${anchor.name}`,
        region.axis,
        'fractional',
        priority,
        rawDelta + adjustment,
        position,
        guide,
      );
    }
  }
}

function resolveGridRegions(
  container: DesignNode,
  children: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): FractionalSnapRegion[] {
  const layout = container.layout;
  if (!layout || layout.mode !== 'grid') return [];
  const geometry = getNodeWorldGeometry(container, nodeById);
  const [topLeft, topRight, , bottomLeft] = geometry.corners;
  // Fractional layout guides are axis-based, so skip a rotated/sheared
  // container rather than projecting its local tracks onto incorrect axes.
  if (
    Math.abs(topRight.y - topLeft.y) > 1e-3 ||
    Math.abs(bottomLeft.x - topLeft.x) > 1e-3
  ) return [];
  const outer = geometry.worldBounds;
  const scaleX = Math.abs(topRight.x - topLeft.x) / Math.max(1, container.width);
  const scaleY = Math.abs(bottomLeft.y - topLeft.y) / Math.max(1, container.height);
  const flipX = topRight.x < topLeft.x;
  const flipY = bottomLeft.y < topLeft.y;
  const pad = layout.padding;
  const colGap = Math.max(0, layout.columnGap ?? layout.gap);
  const rowGap = Math.max(0, layout.rowGap ?? layout.gap);
  const innerWidth = Math.max(1, container.width - pad.left - pad.right);
  const innerHeight = Math.max(1, container.height - pad.top - pad.bottom);
  const widths = resolveGridColumnWidths(container, innerWidth, colGap);
  const { heights } = resolveGridRows(
    container,
    children.filter((child) => !isOutOfFlow(child)),
    widths.length,
    innerHeight,
    rowGap,
  );

  const contentX = outer.x + (flipX ? pad.right : pad.left) * scaleX;
  const contentY = outer.y + (flipY ? pad.bottom : pad.top) * scaleY;
  const contentRight = outer.x + outer.width - (flipX ? pad.left : pad.right) * scaleX;
  const contentBottom = outer.y + outer.height - (flipY ? pad.top : pad.bottom) * scaleY;
  const regions: FractionalSnapRegion[] = [];

  const orderedWidths = widths.map((width, index) => ({ width, index }));
  const orderedHeights = heights.map((height, index) => ({ height, index }));
  if (flipX) orderedWidths.reverse();
  if (flipY) orderedHeights.reverse();

  let x = contentX;
  for (let visualCol = 0; visualCol < orderedWidths.length; visualCol += 1) {
    const { width: localWidth, index: logicalCol } = orderedWidths[visualCol];
    const width = localWidth * scaleX;
    regions.push({
      axis: 'x',
      start: x,
      end: x + width,
      crossStart: contentY,
      crossEnd: contentBottom,
      id: `${container.id}:column:${logicalCol}`,
      label: `Grid C${logicalCol + 1}`,
      isGap: false,
    });
    x += width;
    if (visualCol < orderedWidths.length - 1 && colGap > 0) {
      const gapEnd = x + colGap * scaleX;
      regions.push({
        axis: 'x',
        start: x,
        end: gapEnd,
        crossStart: contentY,
        crossEnd: contentBottom,
        id: `${container.id}:column-gap:${logicalCol}`,
        label: `Grid gap C${logicalCol + 1}`,
        isGap: true,
      });
      x = gapEnd;
    }
  }

  let y = contentY;
  for (let visualRow = 0; visualRow < orderedHeights.length; visualRow += 1) {
    const { height: localHeight, index: logicalRow } = orderedHeights[visualRow];
    const height = localHeight * scaleY;
    regions.push({
      axis: 'y',
      start: y,
      end: y + height,
      crossStart: contentX,
      crossEnd: contentRight,
      id: `${container.id}:row:${logicalRow}`,
      label: `Grid R${logicalRow + 1}`,
      isGap: false,
    });
    y += height;
    if (visualRow < orderedHeights.length - 1 && rowGap > 0) {
      const gapEnd = y + rowGap * scaleY;
      regions.push({
        axis: 'y',
        start: y,
        end: gapEnd,
        crossStart: contentX,
        crossEnd: contentRight,
        id: `${container.id}:row-gap:${logicalRow}`,
        label: `Grid gap R${logicalRow + 1}`,
        isGap: true,
      });
      y = gapEnd;
    }
  }
  return regions;
}

function collectNearestGaps(
  children: readonly DesignNode[],
  axis: 'x' | 'y',
  crossStart: number,
  crossEnd: number,
  parentId: string,
  nodeById: ReadonlyMap<string, DesignNode>,
): FractionalSnapRegion[] {
  const bounds = children.map((child) => ({
    id: child.id,
    rect: getNodeWorldGeometry(child, nodeById).worldBounds,
  }));
  if (bounds.length < 2) return [];

  // Build overlap lanes on the cross axis in O(n log n), then inspect only
  // adjacent siblings along the primary axis. This replaces the previous
  // all-pairs scan while retaining the same geometric lane-overlap rule.
  const crossStartOf = (item: typeof bounds[number]) =>
    axis === 'x' ? item.rect.y : item.rect.x;
  const crossEndOf = (item: typeof bounds[number]) =>
    axis === 'x' ? item.rect.y + item.rect.height : item.rect.x + item.rect.width;
  const primaryStartOf = (item: typeof bounds[number]) =>
    axis === 'x' ? item.rect.x : item.rect.y;
  const primaryEndOf = (item: typeof bounds[number]) =>
    axis === 'x' ? item.rect.x + item.rect.width : item.rect.y + item.rect.height;

  const crossOrdered = [...bounds].sort((a, b) =>
    crossStartOf(a) - crossStartOf(b) ||
    crossEndOf(a) - crossEndOf(b) ||
    a.id.localeCompare(b.id),
  );
  const lanes: Array<Array<typeof bounds[number]>> = [];
  let activeLane: Array<typeof bounds[number]> | null = null;
  let activeLaneEnd = -Infinity;

  for (const item of crossOrdered) {
    const itemCrossStart = crossStartOf(item);
    const itemCrossEnd = crossEndOf(item);
    if (!activeLane || itemCrossStart >= activeLaneEnd - 1) {
      activeLane = [item];
      lanes.push(activeLane);
      activeLaneEnd = itemCrossEnd;
    } else {
      activeLane.push(item);
      activeLaneEnd = Math.max(activeLaneEnd, itemCrossEnd);
    }
  }

  const regions: FractionalSnapRegion[] = [];
  for (const lane of lanes) {
    lane.sort((a, b) =>
      primaryStartOf(a) - primaryStartOf(b) || a.id.localeCompare(b.id),
    );
    for (let index = 0; index < lane.length - 1; index += 1) {
      const source = lane[index];
      const target = lane[index + 1];
      const gapStart = primaryEndOf(source);
      const gapEnd = primaryStartOf(target);
      if (gapEnd - gapStart < 1) continue;

      const pairKey = axis === 'x'
        ? `${source.id}:${target.id}:x`
        : `${source.id}:${target.id}:y`;
      regions.push({
        axis,
        start: gapStart,
        end: gapEnd,
        crossStart,
        crossEnd,
        id: `${parentId}:stack-gap:${pairKey}`,
        label: `Stack gap ${regions.length + 1}`,
        isGap: true,
      });
    }
  }
  return regions;
}
function resolveFlexGapRegions(
  container: DesignNode,
  children: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): FractionalSnapRegion[] {
  const layout = container.layout;
  if (!layout || layout.mode !== 'flex') return [];
  const geometry = getNodeWorldGeometry(container, nodeById);
  const [topLeft, topRight, , bottomLeft] = geometry.corners;
  if (
    Math.abs(topRight.y - topLeft.y) > 1e-3 ||
    Math.abs(bottomLeft.x - topLeft.x) > 1e-3
  ) return [];
  const outer = geometry.worldBounds;
  const scaleX = Math.abs(topRight.x - topLeft.x) / Math.max(1, container.width);
  const scaleY = Math.abs(bottomLeft.y - topLeft.y) / Math.max(1, container.height);
  const flipX = topRight.x < topLeft.x;
  const flipY = bottomLeft.y < topLeft.y;
  const pad = layout.padding;
  const contentX = outer.x + (flipX ? pad.right : pad.left) * scaleX;
  const contentY = outer.y + (flipY ? pad.bottom : pad.top) * scaleY;
  const contentRight = outer.x + outer.width - (flipX ? pad.left : pad.right) * scaleX;
  const contentBottom = outer.y + outer.height - (flipY ? pad.top : pad.bottom) * scaleY;
  const flowChildren = children.filter((child) => !isOutOfFlow(child));
  if (flowChildren.length < 2) return [];

  const isRow = layout.direction === 'row' || layout.direction === 'row-reverse';
  const wraps = layout.wrap === 'wrap';
  const regions: FractionalSnapRegion[] = [];
  if (isRow || wraps) {
    regions.push(...collectNearestGaps(flowChildren, 'x', contentY, contentBottom, container.id, nodeById));
  }
  if (!isRow || wraps) {
    regions.push(...collectNearestGaps(flowChildren, 'y', contentX, contentRight, container.id, nodeById));
  }
  return regions;
}

/**
 * Adds local 1/4, 1/3, 1/2, 2/3 and 3/4 snap points for every Grid track and gap,
 * plus the actual inter-item gaps inside Stack/Flex containers. Only containers inside
 * the active Frame are considered; the Main Canvas snapping engine remains shared.
 */
export function evaluateLayoutFractionalGuidesSnap(params: LayoutFractionalSnapParams): void {
  const {
    nodes,
    nodeById: providedNodeById,
    scopeContainerId,
    excludedIds,
    layerStates,
    rawBounds,
    rawDx,
    rawDy,
    releaseTol,
    allowX,
    allowY,
    subjectXAnchors,
    subjectYAnchors,
    considerAxis,
  } = params;
  if (!scopeContainerId || nodes.length === 0) return;

  const nodeById = providedNodeById ?? new Map(nodes.map((node) => [node.id, node]));
  const scopedNodes: DesignNode[] = [];
  for (const node of nodes) {
    if (node.onCanvas === false || node.visible === false) continue;
    const effectiveState = layerStates?.get(node.id);
    if (effectiveState && !effectiveState.visible) continue;
    let parentId: string | null = node.id === scopeContainerId ? null : node.parentId ?? null;
    let inScope = node.id === scopeContainerId;
    let guard = 0;
    while (parentId && guard < 32) {
      if (parentId === scopeContainerId) { inScope = true; break; }
      parentId = nodeById.get(parentId)?.parentId ?? null;
      guard += 1;
    }
    if (inScope) scopedNodes.push(node);
  }
  if (scopedNodes.length === 0) return;

  const childrenByParent = new Map<string, DesignNode[]>();
  for (const node of scopedNodes) {
    if (!node.parentId) continue;
    const children = childrenByParent.get(node.parentId) ?? [];
    children.push(node);
    childrenByParent.set(node.parentId, children);
  }

  let inspectedContainers = 0;
  for (const container of scopedNodes) {
    if (excludedIds.has(container.id) || !container.layout || container.layout.mode === 'none') continue;
    if (inspectedContainers >= 128) break;
    inspectedContainers += 1;
    const children = childrenByParent.get(container.id) ?? [];
    if (children.length === 0 && container.layout.mode !== 'grid') continue;
    const regions = container.layout.mode === 'grid'
      ? resolveGridRegions(container, children, nodeById)
      : resolveFlexGapRegions(container, children, nodeById);
    for (const region of regions) {
      emitFractionalRegion(
        region,
        rawBounds,
        rawDx,
        rawDy,
        releaseTol,
        allowX,
        allowY,
        subjectXAnchors,
        subjectYAnchors,
        considerAxis,
      );
    }
  }
}
