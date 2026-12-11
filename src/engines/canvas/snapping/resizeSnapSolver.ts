import type { DesignNode } from '../../../core/document/types';
import { getNodeWorldGeometry } from './snappingGeometry';
import { evaluateLayoutFractionalGuidesSnap } from './snappingLayoutGuides';
import {
  collectExcludedIds,
  queryCandidates,
  resolveContainerContext,
} from './snappingCandidates';
import {
  FRACTION_SPECS,
  GUIDE_OVERHANG_PX,
  PRIORITY_ALIGNMENT,
  PRIORITY_FRACTIONAL,
  PRIORITY_SPACING,
  isBetterAxisCandidate,
  nowMs,
  resolveThresholds,
  roundSnapValue,
  type AxisCandidate,
  type ResizeSnapInput,
  type ResizeSnapOutput,
  type SnapAxisLock,
  type SnapGuide,
  type SnapLayerKind,
} from './snappingTypes';

/**
 * Unified resize snapping solver using FlatGridSpatialIndex, zoom-adaptive
 * thresholds, anti-jitter hysteresis, and active artboard bounds.
 */
export function solveResizeSnap(input: ResizeSnapInput): ResizeSnapOutput {
  const tStart = input.collectMetrics ? nowMs() : 0;
  if (input.bypass || input.fromCenter) {
    return { dx: input.dx, dy: input.dy, guides: [], nextLock: null };
  }

  const { entryTol, releaseTol, unitsPerPx } = resolveThresholds(
    input.canvasUnitsPerPixel,
    input.toleranceOverride,
  );
  if (entryTol <= 0) {
    return { dx: input.dx, dy: input.dy, guides: [], nextLock: null };
  }

  const geometryNodes =
    input.allNodes ??
    input.otherNodes ??
    (input.nodeById ? Array.from(input.nodeById.values()) : []);
  const geometryNodeById: ReadonlyMap<string, DesignNode> = input.nodeById ??
    new Map(geometryNodes.map((node) => [node.id, node]));

  const { bounds, handle, dx: rawDx, dy: rawDy } = input;
  const affectsX = handle.includes('e') || handle.includes('w');
  const affectsY = handle.includes('n') || handle.includes('s');

  const activeEdgeX = handle.includes('e')
    ? bounds.x + bounds.width + rawDx
    : handle.includes('w')
      ? bounds.x + rawDx
      : bounds.x;
  const activeEdgeY = handle.includes('s')
    ? bounds.y + bounds.height + rawDy
    : handle.includes('n')
      ? bounds.y + rawDy
      : bounds.y;

  const nextMinX = handle.includes('w') ? Math.min(bounds.x + bounds.width, bounds.x + rawDx) : bounds.x;
  const nextMaxX = handle.includes('e') ? Math.max(bounds.x, bounds.x + bounds.width + rawDx) : bounds.x + bounds.width;
  const nextMinY = handle.includes('n') ? Math.min(bounds.y + bounds.height, bounds.y + rawDy) : bounds.y;
  const nextMaxY = handle.includes('s') ? Math.max(bounds.y, bounds.y + bounds.height + rawDy) : bounds.y + bounds.height;

  const excludedIds = collectExcludedIds(
    input.movingNodes ?? [],
    geometryNodeById,
    input.otherNodes,
    input.allNodes,
    input.excludeIds,
    false,
    input.childrenByParent,
  );

  const containerCtx = resolveContainerContext(
    input.movingNodes ?? [],
    input.artboard,
    geometryNodeById,
    input.otherNodes,
    excludedIds,
    true,
  );

  const queried = queryCandidates(
    { minX: nextMinX, minY: nextMinY, maxX: nextMaxX, maxY: nextMaxY },
    input.artboard,
    releaseTol,
    input.spatialIndex,
    geometryNodeById,
    input.layerStates,
    input.otherNodes,
    excludedIds,
    containerCtx.isArtboard ? null : containerCtx.id,
    Boolean(input.collectMetrics),
    containerCtx.isFrameScope ? containerCtx.id : null,
  );

  const prevLock = input.previousLock ?? null;
  const prevXLockId = prevLock?.x?.id ?? null;
  const prevYLockId = prevLock?.y?.id ?? null;

  let bestX: AxisCandidate | null = null;
  let bestY: AxisCandidate | null = null;
  const overhang = GUIDE_OVERHANG_PX * unitsPerPx;

  const considerResizeAxis = (
    id: string,
    axis: 'x' | 'y',
    kind: SnapLayerKind,
    basePriority: number,
    targetPosition: number,
    guide: SnapGuide,
    isCenter = false,
  ) => {
    const activeVal = axis === 'x' ? activeEdgeX : activeEdgeY;
    const rawDelta = axis === 'x' ? rawDx : rawDy;
    const adj = targetPosition - activeVal;
    const distance = Math.abs(adj);
    const isLocked = axis === 'x' ? id === prevXLockId : id === prevYLockId;
    const maxTol = isLocked ? releaseTol : entryTol;
    if (distance > maxTol + 1e-6) return;

    const candidate: AxisCandidate = {
      id,
      axis,
      kind,
      priority: basePriority,
      isLocked,
      isCenter,
      snappedDelta: roundSnapValue(rawDelta + adj),
      targetPosition: roundSnapValue(targetPosition),
      distance,
      screenDistance: distance / unitsPerPx,
      guide,
    };
    if (axis === 'x') {
      if (isBetterAxisCandidate(candidate, bestX)) bestX = candidate;
    } else {
      if (isBetterAxisCandidate(candidate, bestY)) bestY = candidate;
    }
  };

  // Artboard outer edges & center lines
  if (affectsX) {
    for (const [name, pos] of [
      ['left', input.artboard.x],
      ['center', input.artboard.x + input.artboard.width * 0.5],
      ['right', input.artboard.x + input.artboard.width],
    ] as const) {
      const isCenter = name === 'center';
      considerResizeAxis(
        `resize:artboard:x:${name}`,
        'x',
        'alignment',
        PRIORITY_ALIGNMENT,
        pos,
        {
          axis: 'x',
          position: roundSnapValue(pos),
          x1: roundSnapValue(pos),
          y1: roundSnapValue(input.artboard.y),
          x2: roundSnapValue(pos),
          y2: roundSnapValue(input.artboard.y + input.artboard.height),
          kind: 'alignment',
          ...(isCenter ? { label: 'Center' } : {}),
        },
        isCenter,
      );
    }
  }
  if (affectsY) {
    for (const [name, pos] of [
      ['top', input.artboard.y],
      ['center', input.artboard.y + input.artboard.height * 0.5],
      ['bottom', input.artboard.y + input.artboard.height],
    ] as const) {
      const isCenter = name === 'center';
      considerResizeAxis(
        `resize:artboard:y:${name}`,
        'y',
        'alignment',
        PRIORITY_ALIGNMENT,
        pos,
        {
          axis: 'y',
          position: roundSnapValue(pos),
          x1: roundSnapValue(input.artboard.x),
          y1: roundSnapValue(pos),
          x2: roundSnapValue(input.artboard.x + input.artboard.width),
          y2: roundSnapValue(pos),
          kind: 'alignment',
          ...(isCenter ? { label: 'Center' } : {}),
        },
        isCenter,
      );
    }
  }

  // Container content padding edges
  if (!containerCtx.isArtboard && containerCtx.axisAligned && containerCtx.hasExplicitPadding) {
    const c = containerCtx.contentBounds;
    if (affectsX) {
      considerResizeAxis(`resize:pad:x:left:${containerCtx.id}`, 'x', 'mirror-padding', PRIORITY_SPACING, c.x, {
        axis: 'x',
        position: roundSnapValue(c.x),
        x1: roundSnapValue(c.x),
        y1: roundSnapValue(c.y),
        x2: roundSnapValue(c.x),
        y2: roundSnapValue(c.y + c.height),
        kind: 'mirror-padding',
      });
      considerResizeAxis(`resize:pad:x:right:${containerCtx.id}`, 'x', 'mirror-padding', PRIORITY_SPACING, c.x + c.width, {
        axis: 'x',
        position: roundSnapValue(c.x + c.width),
        x1: roundSnapValue(c.x + c.width),
        y1: roundSnapValue(c.y),
        x2: roundSnapValue(c.x + c.width),
        y2: roundSnapValue(c.y + c.height),
        kind: 'mirror-padding',
      });
    }
    if (affectsY) {
      considerResizeAxis(`resize:pad:y:top:${containerCtx.id}`, 'y', 'mirror-padding', PRIORITY_SPACING, c.y, {
        axis: 'y',
        position: roundSnapValue(c.y),
        x1: roundSnapValue(c.x),
        y1: roundSnapValue(c.y),
        x2: roundSnapValue(c.x + c.width),
        y2: roundSnapValue(c.y),
        kind: 'mirror-padding',
      });
      considerResizeAxis(`resize:pad:y:bottom:${containerCtx.id}`, 'y', 'mirror-padding', PRIORITY_SPACING, c.y + c.height, {
        axis: 'y',
        position: roundSnapValue(c.y + c.height),
        x1: roundSnapValue(c.x),
        y1: roundSnapValue(c.y + c.height),
        x2: roundSnapValue(c.x + c.width),
        y2: roundSnapValue(c.y + c.height),
        kind: 'mirror-padding',
      });
    }
  }

  // Object world bounds & vertices
  for (let i = 0; i < queried.axialNodes.length; i += 1) {
    const geom = getNodeWorldGeometry(queried.axialNodes[i], geometryNodeById);
    const tb = geom.worldBounds;
    if (affectsX) {
      const y1 = Math.min(nextMinY, tb.y) - overhang;
      const y2 = Math.max(nextMaxY, tb.y + tb.height) + overhang;
      for (const [name, pos] of [
        ['l', tb.x],
        ['c', tb.x + tb.width * 0.5],
        ['r', tb.x + tb.width],
      ] as const) {
        considerResizeAxis(`resize:obj:x:${geom.id}:${name}`, 'x', 'alignment', PRIORITY_ALIGNMENT, pos, {
          axis: 'x',
          position: roundSnapValue(pos),
          x1: roundSnapValue(pos),
          y1: roundSnapValue(y1),
          x2: roundSnapValue(pos),
          y2: roundSnapValue(y2),
          kind: 'alignment',
        });
      }
    }
    if (affectsY) {
      const x1 = Math.min(nextMinX, tb.x) - overhang;
      const x2 = Math.max(nextMaxX, tb.x + tb.width) + overhang;
      for (const [name, pos] of [
        ['t', tb.y],
        ['m', tb.y + tb.height * 0.5],
        ['b', tb.y + tb.height],
      ] as const) {
        considerResizeAxis(`resize:obj:y:${geom.id}:${name}`, 'y', 'alignment', PRIORITY_ALIGNMENT, pos, {
          axis: 'y',
          position: roundSnapValue(pos),
          x1: roundSnapValue(x1),
          y1: roundSnapValue(pos),
          x2: roundSnapValue(x2),
          y2: roundSnapValue(pos),
          kind: 'alignment',
        });
      }
    }
  }

  // Frame-local Grid/Flex track and gap fractions use the exact same geometry as translation snapping.
  // During resize only the actively dragged edge is a snap anchor; the opposite edge remains fixed.
  // The interactive Canvas path already owns both indexes. Do not materialize
  // the complete scene Map on every resize pointer event; standalone callers
  // without indexes retain the full-list compatibility path.
  const layoutSnapNodes = input.spatialIndex && input.childrenByParent
    ? []
    : Array.from(geometryNodeById.values());
  const layoutScopeContainerId =
    containerCtx.isFrameScope || geometryNodeById.get(containerCtx.id)?.type === 'frame'
      ? containerCtx.id
      : null;
  if (layoutScopeContainerId && (layoutSnapNodes.length > 0 || input.childrenByParent)) {
    evaluateLayoutFractionalGuidesSnap({
      nodes: layoutSnapNodes,
      nodeById: geometryNodeById,
      childrenByParent: input.childrenByParent,
      spatialIndex: input.spatialIndex,
      scopeContainerId: layoutScopeContainerId,
      excludedIds,
      layerStates: input.layerStates,
      rawBounds: {
        x: nextMinX,
        y: nextMinY,
        width: Math.max(0, nextMaxX - nextMinX),
        height: Math.max(0, nextMaxY - nextMinY),
      },
      rawDx,
      rawDy,
      releaseTol,
      allowX: affectsX,
      allowY: affectsY,
      subjectXAnchors: affectsX
        ? [{ value: activeEdgeX, name: handle.includes('e') ? 'resize-right' : 'resize-left' }]
        : [],
      subjectYAnchors: affectsY
        ? [{ value: activeEdgeY, name: handle.includes('s') ? 'resize-bottom' : 'resize-top' }]
        : [],
      considerAxis: (id, axis, kind, priority, _snappedDelta, targetPosition, guide, options) => {
        // Explicit Frame layout fractions should beat generic center/edge alignment (e.g. the
        // Grid container's midpoint), while true object geometry keeps the higher priority.
        const layoutPriority = Math.min(priority, PRIORITY_ALIGNMENT - 0.25);
        considerResizeAxis(id, axis, kind, layoutPriority, targetPosition, guide, Boolean(options?.isCenter));
      },
    });
  }

  // Fractional guides (deduplicated)
  for (let fIdx = 0; fIdx < FRACTION_SPECS.length; fIdx += 1) {
    const spec = FRACTION_SPECS[fIdx];
    if (affectsX && input.artboard.width > 0) {
      const posX = roundSnapValue(input.artboard.x + input.artboard.width * spec.ratio);
      considerResizeAxis(`resize:frac:x:${spec.label}`, 'x', 'fractional', PRIORITY_FRACTIONAL, posX, {
        axis: 'x',
        position: posX,
        x1: posX,
        y1: roundSnapValue(input.artboard.y),
        x2: posX,
        y2: roundSnapValue(input.artboard.y + input.artboard.height),
        kind: 'fractional',
        label: spec.label,
      });
    }
    if (affectsY && input.artboard.height > 0) {
      const posY = roundSnapValue(input.artboard.y + input.artboard.height * spec.ratio);
      considerResizeAxis(`resize:frac:y:${spec.label}`, 'y', 'fractional', PRIORITY_FRACTIONAL, posY, {
        axis: 'y',
        position: posY,
        x1: roundSnapValue(input.artboard.x),
        y1: posY,
        x2: roundSnapValue(input.artboard.x + input.artboard.width),
        y2: posY,
        kind: 'fractional',
        label: spec.label,
      });
    }
  }

  const chosenX = bestX as AxisCandidate | null;
  const chosenY = bestY as AxisCandidate | null;

  let snappedDx = rawDx;
  let snappedDy = rawDy;
  const guides: SnapGuide[] = [];
  let lockX: SnapAxisLock | null = null;
  let lockY: SnapAxisLock | null = null;

  if (input.lockAspect && affectsX && affectsY) {
    // For aspect-locked corners, snap only the dominant drag axis so proportions stay exact.
    const widthRatio = Math.abs(rawDx) / Math.max(1, bounds.width);
    const heightRatio = Math.abs(rawDy) / Math.max(1, bounds.height);
    if (widthRatio >= heightRatio) {
      if (chosenX) {
        snappedDx = chosenX.snappedDelta;
        guides.push(chosenX.guide);
        lockX = {
          id: chosenX.id,
          kind: chosenX.kind,
          priority: chosenX.priority,
          snappedDelta: chosenX.snappedDelta,
          targetPosition: chosenX.targetPosition,
        };
      }
    } else if (chosenY) {
      snappedDy = chosenY.snappedDelta;
      guides.push(chosenY.guide);
      lockY = {
        id: chosenY.id,
        kind: chosenY.kind,
        priority: chosenY.priority,
        snappedDelta: chosenY.snappedDelta,
        targetPosition: chosenY.targetPosition,
      };
    }
  } else {
    if (chosenX) {
      snappedDx = chosenX.snappedDelta;
      guides.push(chosenX.guide);
      lockX = {
        id: chosenX.id,
        kind: chosenX.kind,
        priority: chosenX.priority,
        snappedDelta: chosenX.snappedDelta,
        targetPosition: chosenX.targetPosition,
      };
    }
    if (chosenY) {
      snappedDy = chosenY.snappedDelta;
      guides.push(chosenY.guide);
      lockY = {
        id: chosenY.id,
        kind: chosenY.kind,
        priority: chosenY.priority,
        snappedDelta: chosenY.snappedDelta,
        targetPosition: chosenY.targetPosition,
      };
    }
  }

  return {
    dx: snappedDx,
    dy: snappedDy,
    guides,
    nextLock: lockX || lockY ? { x: lockX, y: lockY } : null,
    ...(input.collectMetrics
      ? {
          metrics: {
            candidatesInspected: queried.totalInspected,
            spatialQueryMs: queried.spatialQueryMs,
            snapCalcMs: nowMs() - tStart,
            usedSpatialIndex: queried.usedSpatialIndex,
            guideCount: guides.length,
          },
        }
      : {}),
  };
}
