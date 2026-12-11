import type { DesignNode } from '../../../core/document/types';
import type { EffectiveLayerState } from '../../../core/document/layers';
import type { SpatialIndexHandle } from '../../../core/kernels/types';
import type { Point2D } from '../../../core/document/vector';
import {
  applyMatrixToPoint,
  computeNodeWorldMatrix,
  invertMatrix,
  type Matrix2D,
} from '../../../core/transform';
import { getNodeWorldGeometry } from './snappingGeometry';
import {
  resolveGridCellPlacements,
  resolveGridColumnWidths,
  resolveGridRowHeights,
} from '../../layout/gridGeometry';
import { partitionFlexLines } from '../../layout/flexGeometry';
import {
  FRACTION_SPECS,
  PRIORITY_FRACTIONAL,
  PRIORITY_SPACING,
  roundSnapValue,
  type ConsiderAxisFn,
  type ConsiderCoupledFn,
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
  /** Prebuilt parent-to-child index. When supplied, only the scoped subtree is visited. */
  readonly childrenByParent?: ReadonlyMap<string, readonly string[]> | null;
  /** Static world-bounds index used to select only layout containers near the moving subject. */
  readonly spatialIndex?: SpatialIndexHandle | null;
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
  readonly subjectVertices?: readonly Point2D[];
  readonly considerAxis: ConsiderAxisFn;
  readonly considerCoupled?: ConsiderCoupledFn;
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
  const localCoordinates =
    Math.abs(topRight.y - topLeft.y) > 1e-3 ||
    Math.abs(bottomLeft.x - topLeft.x) > 1e-3;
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

  const contentX = localCoordinates
    ? container.x + pad.left
    : outer.x + (flipX ? pad.right : pad.left) * scaleX;
  const contentY = localCoordinates
    ? container.y + pad.top
    : outer.y + (flipY ? pad.bottom : pad.top) * scaleY;
  const contentRight = localCoordinates
    ? container.x + container.width - pad.right
    : outer.x + outer.width - (flipX ? pad.left : pad.right) * scaleX;
  const contentBottom = localCoordinates
    ? container.y + container.height - pad.bottom
    : outer.y + outer.height - (flipY ? pad.top : pad.bottom) * scaleY;
  const regions: FractionalSnapRegion[] = [];

  const orderedWidths = widths.map((width, index) => ({ width, index }));
  const orderedHeights = heights.map((height, index) => ({ height, index }));
  if (!localCoordinates && flipX) orderedWidths.reverse();
  if (!localCoordinates && flipY) orderedHeights.reverse();

  let x = contentX;
  for (let visualCol = 0; visualCol < orderedWidths.length; visualCol += 1) {
    const { width: localWidth, index: logicalCol } = orderedWidths[visualCol];
    const width = localWidth * (localCoordinates ? 1 : scaleX);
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
      const gapEnd = x + colGap * (localCoordinates ? 1 : scaleX);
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
    const height = localHeight * (localCoordinates ? 1 : scaleY);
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
      const gapEnd = y + rowGap * (localCoordinates ? 1 : scaleY);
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

function mapAxisAlignedRegionToWorld(
  region: FractionalSnapRegion,
  worldMatrix: Matrix2D,
): FractionalSnapRegion {
  const corners = [
    applyMatrixToPoint(worldMatrix, { x: region.start, y: region.crossStart }),
    applyMatrixToPoint(worldMatrix, { x: region.start, y: region.crossEnd }),
    applyMatrixToPoint(worldMatrix, { x: region.end, y: region.crossStart }),
    applyMatrixToPoint(worldMatrix, { x: region.end, y: region.crossEnd }),
  ];
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  return {
    ...region,
    start: region.axis === 'x' ? Math.min(...xs) : Math.min(...ys),
    end: region.axis === 'x' ? Math.max(...xs) : Math.max(...ys),
    crossStart: region.axis === 'x' ? Math.min(...ys) : Math.min(...xs),
    crossEnd: region.axis === 'x' ? Math.max(...ys) : Math.max(...xs),
  };
}

function resolveFlexGapRegions(
  container: DesignNode,
  children: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): FractionalSnapRegion[] {
  const layout = container.layout;
  if (!layout || layout.mode !== 'flex') return [];

  const isRow = layout.direction === 'row' || layout.direction === 'row-reverse';
  const isReverse = layout.direction === 'row-reverse' || layout.direction === 'column-reverse';
  const mainAxis: 'x' | 'y' = isRow ? 'x' : 'y';
  const crossAxis: 'x' | 'y' = isRow ? 'y' : 'x';
  const mainGap = Math.max(0, isRow ? (layout.columnGap ?? layout.gap) : (layout.rowGap ?? layout.gap));
  const pad = layout.padding;
  const contentX = container.x + pad.left;
  const contentY = container.y + pad.top;
  const contentRight = container.x + container.width - pad.right;
  const contentBottom = container.y + container.height - pad.bottom;
  const mainAvailable = Math.max(
    1,
    isRow
      ? container.width - pad.left - pad.right
      : container.height - pad.top - pad.bottom,
  );
  const flowChildren = children.filter((child) => !isOutOfFlow(child));
  if (flowChildren.length < 2) return [];

  // Use the parent-local coordinate space for all children. This preserves true
  // Flex line membership under inherited scale/rotation while measuring the visible
  // inter-item gaps from each child's transformed geometry.
  const worldMatrix = computeNodeWorldMatrix(container, nodeById);
  const inverseSpaceMatrix = invertMatrix(worldMatrix);
  if (!inverseSpaceMatrix) return [];

  const items = flowChildren.map((child) => {
    const geometry = getNodeWorldGeometry(child, nodeById);
    const localCorners = geometry.corners.map((point) => applyMatrixToPoint(inverseSpaceMatrix, point));
    const xs = localCorners.map((point) => point.x);
    const ys = localCorners.map((point) => point.y);
    const rect = {
      x: Math.min(...xs),
      y: Math.min(...ys),
      width: Math.max(...xs) - Math.min(...xs),
      height: Math.max(...ys) - Math.min(...ys),
    };
    return {
      child,
      rect,
      // The Flex solver partitions lines using layout slot dimensions, before
      // alignSelf offsets and item transforms are applied.
      mainSize: isRow ? child.width : child.height,
    };
  });
  const orderedItems = isReverse ? [...items].reverse() : items;
  const lines = partitionFlexLines(
    orderedItems,
    mainAvailable,
    mainGap,
    layout.wrap === 'wrap',
  );
  const regions: FractionalSnapRegion[] = [];
  let gapIndex = 0;

  // Main-axis gaps are only considered between neighbors on the same resolved
  // Flex line. Cross-axis offsets (including alignSelf) cannot split one line.
  for (const line of lines) {
    const primaryStart = (item: typeof items[number]) => mainAxis === 'x' ? item.rect.x : item.rect.y;
    const primaryEnd = (item: typeof items[number]) =>
      mainAxis === 'x' ? item.rect.x + item.rect.width : item.rect.y + item.rect.height;
    const orderedLine = [...line].sort((a, b) =>
      primaryStart(a) - primaryStart(b) || a.child.id.localeCompare(b.child.id),
    );
    for (let index = 0; index < orderedLine.length - 1; index += 1) {
      const source = orderedLine[index];
      const target = orderedLine[index + 1];
      const start = primaryEnd(source);
      const end = primaryStart(target);
      if (end - start < 1) continue;
      gapIndex += 1;
      regions.push({
        axis: mainAxis,
        start,
        end,
        crossStart: isRow ? contentY : contentX,
        crossEnd: isRow ? contentBottom : contentRight,
        id: `${container.id}:stack-gap:${source.child.id}:${target.child.id}`,
        label: `Stack gap ${gapIndex}`,
        isGap: true,
      });
    }
  }

  // Wrapped Flex lines have their own real cross-axis gap. Build one region
  // between each pair of resolved lines instead of inventing a gap per column.
  if (lines.length > 1) {
    const crossStart = (item: typeof items[number]) =>
      crossAxis === 'x' ? item.rect.x : item.rect.y;
    const crossEnd = (item: typeof items[number]) =>
      crossAxis === 'x' ? item.rect.x + item.rect.width : item.rect.y + item.rect.height;
    const lineBounds = lines.map((line, index) => ({
      index,
      start: Math.min(...line.map(crossStart)),
      end: Math.max(...line.map(crossEnd)),
      firstId: line[0]?.child.id ?? `line-${index + 1}`,
      lastId: line[line.length - 1]?.child.id ?? `line-${index + 1}`,
    })).sort((a, b) => a.start - b.start || a.index - b.index);

    let lineGapIndex = 0;
    for (let index = 0; index < lineBounds.length - 1; index += 1) {
      const source = lineBounds[index];
      const target = lineBounds[index + 1];
      if (target.start - source.end < 1) continue;
      lineGapIndex += 1;
      regions.push({
        axis: crossAxis,
        start: source.end,
        end: target.start,
        crossStart: isRow ? contentX : contentY,
        crossEnd: isRow ? contentRight : contentBottom,
        id: `${container.id}:stack-line-gap:${source.firstId}:${target.lastId}`,
        label: `Stack line gap ${lineGapIndex}`,
        isGap: true,
      });
    }
  }

  // Rotated containers keep parent-local guide coordinates for the coupled
  // transform-aware emitter. Axis-aligned containers convert back to world space
  // so the ordinary horizontal/vertical snap solver can consume them.
  const geometry = getNodeWorldGeometry(container, nodeById);
  const [topLeft, topRight, , bottomLeft] = geometry.corners;
  const localCoordinates =
    Math.abs(topRight.y - topLeft.y) > 1e-3 ||
    Math.abs(bottomLeft.x - topLeft.x) > 1e-3;
  return localCoordinates
    ? regions
    : regions.map((region) => mapAxisAlignedRegionToWorld(region, worldMatrix));
}

function emitTransformedFractionalRegion(
  region: FractionalSnapRegion,
  worldMatrix: Matrix2D,
  params: LayoutFractionalSnapParams,
): void {
  const {
    rawDx,
    rawDy,
    releaseTol,
    subjectVertices = [],
    considerCoupled,
  } = params;
  if (!considerCoupled || region.end - region.start < 1 || subjectVertices.length === 0) return;

  const span = region.end - region.start;
  const priority = region.isGap ? PRIORITY_SPACING - 0.25 : PRIORITY_FRACTIONAL - 0.5;
  for (const spec of FRACTION_SPECS) {
    const value = region.start + span * spec.ratio;
    const localA = region.axis === 'x'
      ? { x: value, y: region.crossStart }
      : { x: region.crossStart, y: value };
    const localB = region.axis === 'x'
      ? { x: value, y: region.crossEnd }
      : { x: region.crossEnd, y: value };
    const a = applyMatrixToPoint(worldMatrix, localA);
    const b = applyMatrixToPoint(worldMatrix, localB);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) continue;

    const dir = { x: dx / length, y: dy / length };
    const normal = { x: -dir.y, y: dir.x };
    const linePosition = a.x * normal.x + a.y * normal.y;
    for (let vertexIndex = 0; vertexIndex < subjectVertices.length; vertexIndex += 1) {
      const subjectStartPoint = subjectVertices[vertexIndex];
      const movedPoint = { x: subjectStartPoint.x + rawDx, y: subjectStartPoint.y + rawDy };
      const relative = { x: movedPoint.x - a.x, y: movedPoint.y - a.y };
      const along = relative.x * dir.x + relative.y * dir.y;
      if (along < -releaseTol || along > length + releaseTol) continue;
      const clampedAlong = Math.max(0, Math.min(length, along));
      const projection = {
        x: a.x + dir.x * clampedAlong,
        y: a.y + dir.y * clampedAlong,
      };
      const adjustment = {
        x: projection.x - movedPoint.x,
        y: projection.y - movedPoint.y,
      };
      if (Math.hypot(adjustment.x, adjustment.y) > releaseTol + 1e-6) continue;

      const guide = {
        axis: 'diagonal' as const,
        position: roundSnapValue(linePosition),
        x1: roundSnapValue(a.x),
        y1: roundSnapValue(a.y),
        x2: roundSnapValue(b.x),
        y2: roundSnapValue(b.y),
        kind: 'fractional' as const,
        label: `${region.label} · ${spec.label}`,
        marker: {
          x: roundSnapValue(projection.x),
          y: roundSnapValue(projection.y),
          kind: 'edge-point' as const,
        },
      };
      considerCoupled(
        `layout-frac:${region.id}:${spec.label}:vertex-${vertexIndex}`,
        'fractional',
        priority,
        'line',
        rawDx + adjustment.x,
        rawDy + adjustment.y,
        [guide],
        {
          linePoint: a,
          dir,
          normal,
          subjectStartPoint,
          segmentA: a,
          segmentB: b,
        },
      );
    }
  }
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
    childrenByParent: providedChildrenByParent,
    spatialIndex: providedSpatialIndex,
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
  if (!scopeContainerId || (nodes.length === 0 && !providedChildrenByParent)) return;

  const nodeById = providedNodeById ?? new Map(nodes.map((node) => [node.id, node]));
  const isVisible = (node: DesignNode): boolean => {
    if (node.onCanvas === false || node.visible === false) return false;
    const effectiveState = layerStates?.get(node.id);
    return !effectiveState || effectiveState.visible;
  };
  const isWithinScope = (node: DesignNode): boolean => {
    if (node.id === scopeContainerId) return true;
    let parentId = node.parentId ?? null;
    let guard = 0;
    while (parentId && guard < 32) {
      if (parentId === scopeContainerId) return true;
      parentId = nodeById.get(parentId)?.parentId ?? null;
      guard += 1;
    }
    return false;
  };

  const expandedSubject = {
    x: rawBounds.x - releaseTol,
    y: rawBounds.y - releaseTol,
    right: rawBounds.x + rawBounds.width + releaseTol,
    bottom: rawBounds.y + rawBounds.height + releaseTol,
  };

  const evaluateContainer = (container: DesignNode, children: readonly DesignNode[]): void => {
    if (
      excludedIds.has(container.id) ||
      !container.layout ||
      container.layout.mode === 'none' ||
      (children.length === 0 && container.layout.mode !== 'grid')
    ) return;

    const containerGeometry = getNodeWorldGeometry(container, nodeById);
    const bounds = containerGeometry.worldBounds;
    // Recheck exact transformed bounds after the broad-phase spatial query. This
    // keeps the same edge/tolerance semantics if a backend returns padded bounds.
    if (
      bounds.x > expandedSubject.right ||
      bounds.x + bounds.width < expandedSubject.x ||
      bounds.y > expandedSubject.bottom ||
      bounds.y + bounds.height < expandedSubject.y
    ) return;

    const [topLeft, topRight, , bottomLeft] = containerGeometry.corners;
    const isAxisAligned =
      Math.abs(topRight.y - topLeft.y) <= 1e-3 &&
      Math.abs(bottomLeft.x - topLeft.x) <= 1e-3;
    const regions = container.layout.mode === 'grid'
      ? resolveGridRegions(container, children, nodeById)
      : resolveFlexGapRegions(container, children, nodeById);
    if (isAxisAligned) {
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
    } else {
      const worldMatrix = computeNodeWorldMatrix(container, nodeById);
      for (const region of regions) emitTransformedFractionalRegion(region, worldMatrix, params);
    }
  };

  // Production drag path: spatially select only containers whose transformed
  // world bounds can contain a relevant fractional guide. Then hydrate just
  // their direct children from the prebuilt parent index. This avoids walking
  // every descendant in the active Frame and rebuilding a subtree-wide Map
  // on every pointer-move frame.
  if (providedSpatialIndex && providedChildrenByParent) {
    const candidateIds = providedSpatialIndex.queryRect({
      minX: expandedSubject.x,
      minY: expandedSubject.y,
      maxX: expandedSubject.right,
      maxY: expandedSubject.bottom,
    });
    for (let i = 0; i < candidateIds.length; i += 1) {
      const container = nodeById.get(candidateIds[i]);
      if (
        !container ||
        !isVisible(container) ||
        !isWithinScope(container) ||
        !container.layout ||
        container.layout.mode === 'none' ||
        excludedIds.has(container.id)
      ) continue;

      const childIds = providedChildrenByParent.get(container.id) ?? [];
      const children: DesignNode[] = [];
      for (let childIndex = 0; childIndex < childIds.length; childIndex += 1) {
        const child = nodeById.get(childIds[childIndex]);
        if (child && isVisible(child)) children.push(child);
      }
      evaluateContainer(container, children);
    }
    return;
  }

  // Compatibility path for standalone solver callers without both scene indexes.
  // Keep the prior scope traversal semantics; the interactive Canvas path above
  // does not allocate these subtree-wide structures.
  const scopedNodes: DesignNode[] = [];
  const includeScopedNode = (node: DesignNode | undefined): void => {
    if (node && isVisible(node)) scopedNodes.push(node);
  };

  if (providedChildrenByParent) {
    const pendingIds = [scopeContainerId];
    const visitedIds = new Set<string>();
    while (pendingIds.length > 0) {
      const id = pendingIds.pop()!;
      if (visitedIds.has(id)) continue;
      visitedIds.add(id);
      includeScopedNode(nodeById.get(id));
      const childIds = providedChildrenByParent.get(id);
      if (!childIds) continue;
      for (let i = childIds.length - 1; i >= 0; i -= 1) pendingIds.push(childIds[i]);
    }
  } else {
    for (const node of nodes) {
      if (!isVisible(node)) continue;
      if (isWithinScope(node)) scopedNodes.push(node);
    }
  }
  if (scopedNodes.length === 0) return;

  const legacyChildrenByParent = new Map<string, DesignNode[]>();
  for (const node of scopedNodes) {
    if (!node.parentId) continue;
    const children = legacyChildrenByParent.get(node.parentId) ?? [];
    children.push(node);
    legacyChildrenByParent.set(node.parentId, children);
  }

  for (const container of scopedNodes) {
    evaluateContainer(container, legacyChildrenByParent.get(container.id) ?? []);
  }
}
