import type { DesignNode } from '../../../core/document/types';
import type { EffectiveLayerState } from '../../../core/document/layers';
import { getNodeWorldGeometry } from './snappingGeometry';
import {
  resolveGridCellPlacements,
  resolveGridColumnWidths,
  resolveGridRowHeights,
} from '../../layout/gridGeometry';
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
  const widths = resolveGridColumnWidths(layout, innerWidth, colGap);
  const flowChildren = children.filter((child) => !isOutOfFlow(child));
  const resolvedPlacements = resolveGridCellPlacements(flowChildren, widths.length);
  const { heights } = resolveGridRowHeights(layout, {
    placements: resolvedPlacements.placements.map(({ child, rowStart, rowSpan }) => ({
      rowStart,
      rowSpan,
      // Layout nodes are already solved; their committed height is the stable natural
      // geometry used by the guide pass, including spans and aspect-ratio results.
      naturalHeight: child.height,
    })),
    occupiedRowCount: resolvedPlacements.occupiedRowCount,
    innerHeight,
    rowGap,
    isHugHeight: container.layoutChild?.heightMode === 'hug',
    ...(flowChildren.length === 0 && layout.gridRowsMode !== 'fixed' && layout.gridRowsMode !== 'custom'
      ? { emptyImplicitRowHeight: innerHeight }
      : {}),
  });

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
