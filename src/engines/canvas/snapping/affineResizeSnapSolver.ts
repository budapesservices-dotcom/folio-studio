import type { DesignNode } from '../../../core/document/types';
import {
  applyMatrixToPoint,
  applyMatrixToVector,
  transformBoxToWorldCorners,
  type Matrix2D,
} from '../../../core/transform';
import { getNodeWorldGeometry } from './snappingGeometry';
import { evaluateFrameLocalGuidesSnap } from './snappingFrameLocalGuides';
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
  PRIORITY_GEOMETRY,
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

export interface AffineResizeSnapInput extends ResizeSnapInput {
  /** Selected root whose local axes define the active resize handles. */
  readonly resizeRoot: DesignNode;
  /** Complete node-local to world affine matrix for resizeRoot. */
  readonly worldMatrix: Matrix2D;
}

/**
 * Snaps an affine-transformed resize using one-dimensional intersections along
 * the actual local resize axes. A target guide may be horizontal, vertical or
 * diagonal in world space; the returned correction always remains on the
 * active local resize axis, so it cannot accidentally skew the opposite axis.
 */
export function solveAffineResizeSnap(input: AffineResizeSnapInput): ResizeSnapOutput {
  const tStart = input.collectMetrics ? nowMs() : 0;
  const movementX = input.handle.includes('e') || input.handle.includes('w');
  const movementY = input.handle.includes('n') || input.handle.includes('s');
  const localRawX = movementX ? input.dx : 0;
  const localRawY = movementY ? input.dy : 0;
  const rawWorldDelta = applyMatrixToVector(input.worldMatrix, { x: localRawX, y: localRawY });

  if (input.bypass || input.fromCenter || (!movementX && !movementY)) {
    return {
      dx: rawWorldDelta.x,
      dy: rawWorldDelta.y,
      guides: [],
      nextLock: null,
      ...(input.collectMetrics
        ? {
            metrics: {
              candidatesInspected: 0,
              spatialQueryMs: 0,
              snapCalcMs: nowMs() - tStart,
              usedSpatialIndex: Boolean(input.spatialIndex),
              guideCount: 0,
            },
          }
        : {}),
    };
  }

  const { entryTol, releaseTol, unitsPerPx } = resolveThresholds(
    input.canvasUnitsPerPixel,
    input.toleranceOverride,
  );
  if (entryTol <= 0) return { dx: rawWorldDelta.x, dy: rawWorldDelta.y, guides: [], nextLock: null };

  const geometryNodes = input.allNodes ?? input.otherNodes ??
    (input.nodeById ? Array.from(input.nodeById.values()) : []);
  const nodeById: ReadonlyMap<string, DesignNode> = input.nodeById ??
    new Map(geometryNodes.map((node) => [node.id, node]));

  const bounds = input.bounds;
  const movedBounds = {
    x: bounds.x + (input.handle.includes('w') ? localRawX : 0),
    y: bounds.y + (input.handle.includes('n') ? localRawY : 0),
    width: Math.max(0, bounds.width + (movementX ? (input.handle.includes('e') ? localRawX : -localRawX) : 0)),
    height: Math.max(0, bounds.height + (movementY ? (input.handle.includes('s') ? localRawY : -localRawY) : 0)),
  };
  const worldCorners = transformBoxToWorldCorners(movedBounds, input.worldMatrix);
  const worldXs = worldCorners.map((point) => point.x);
  const worldYs = worldCorners.map((point) => point.y);
  const queryBounds = {
    minX: Math.min(...worldXs) - releaseTol,
    minY: Math.min(...worldYs) - releaseTol,
    maxX: Math.max(...worldXs) + releaseTol,
    maxY: Math.max(...worldYs) + releaseTol,
  };

  const excludedIds = collectExcludedIds(
    input.movingNodes ?? [input.resizeRoot],
    nodeById,
    input.otherNodes,
    input.allNodes,
    input.excludeIds,
    false,
    input.childrenByParent,
  );
  const containerCtx = resolveContainerContext(
    input.movingNodes ?? [input.resizeRoot],
    input.artboard,
    nodeById,
    input.otherNodes,
    excludedIds,
    true,
  );
  const queried = queryCandidates(
    queryBounds,
    input.artboard,
    releaseTol,
    input.spatialIndex,
    nodeById,
    input.layerStates,
    input.otherNodes,
    excludedIds,
    containerCtx.isArtboard ? null : containerCtx.id,
    Boolean(input.collectMetrics),
    containerCtx.isFrameScope ? containerCtx.id : null,
  );

  const activeLocalPoint = (() => {
    const right = bounds.x + bounds.width;
    const bottom = bounds.y + bounds.height;
    if (input.handle === 'e') return { x: right, y: bounds.y + bounds.height * 0.5 };
    if (input.handle === 'w') return { x: bounds.x, y: bounds.y + bounds.height * 0.5 };
    if (input.handle === 'n') return { x: bounds.x + bounds.width * 0.5, y: bounds.y };
    if (input.handle === 's') return { x: bounds.x + bounds.width * 0.5, y: bottom };
    return {
      x: input.handle.includes('e') ? right : bounds.x,
      y: input.handle.includes('s') ? bottom : bounds.y,
    };
  })();
  const activeStartWorld = applyMatrixToPoint(input.worldMatrix, activeLocalPoint);
  const activeRawWorld = {
    x: activeStartWorld.x + rawWorldDelta.x,
    y: activeStartWorld.y + rawWorldDelta.y,
  };
  const axisX = { x: input.worldMatrix[0], y: input.worldMatrix[1] };
  const axisY = { x: input.worldMatrix[2], y: input.worldMatrix[3] };

  const prevLock = input.previousLock ?? null;
  let bestX: AxisCandidate | null = null;
  let bestY: AxisCandidate | null = null;
  const guideCandidates: Array<{ id: string; priority: number; guide: SnapGuide }> = [];
  const overhang = GUIDE_OVERHANG_PX * unitsPerPx;

  const addLine = (
    id: string,
    priority: number,
    kind: SnapLayerKind,
    a: { x: number; y: number },
    b: { x: number; y: number },
    label?: string,
    extras: Partial<SnapGuide> = {},
  ) => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-3) return;
    const isVertical = Math.abs(dx) <= 1e-4;
    const isHorizontal = Math.abs(dy) <= 1e-4;
    const axis: SnapGuide['axis'] = isVertical ? 'x' : isHorizontal ? 'y' : 'diagonal';
    const normal = { x: -dy / length, y: dx / length };
    guideCandidates.push({
      id,
      priority,
      guide: {
        axis,
        position: roundSnapValue(isVertical ? a.x : isHorizontal ? a.y : a.x * normal.x + a.y * normal.y),
        x1: roundSnapValue(a.x),
        y1: roundSnapValue(a.y),
        x2: roundSnapValue(b.x),
        y2: roundSnapValue(b.y),
        kind,
        ...(label ? { label } : {}),
        ...extras,
      },
    });
  };

  const artboard = input.artboard;
  for (const [name, x] of [
    ['left', artboard.x],
    ['center', artboard.x + artboard.width * 0.5],
    ['right', artboard.x + artboard.width],
  ] as const) {
    addLine(
      `resize-affine:artboard:x:${name}`,
      PRIORITY_ALIGNMENT,
      'alignment',
      { x, y: artboard.y - overhang },
      { x, y: artboard.y + artboard.height + overhang },
      name === 'center' ? 'Center' : undefined,
    );
  }
  for (const [name, y] of [
    ['top', artboard.y],
    ['center', artboard.y + artboard.height * 0.5],
    ['bottom', artboard.y + artboard.height],
  ] as const) {
    addLine(
      `resize-affine:artboard:y:${name}`,
      PRIORITY_ALIGNMENT,
      'alignment',
      { x: artboard.x - overhang, y },
      { x: artboard.x + artboard.width + overhang, y },
      name === 'center' ? 'Center' : undefined,
    );
  }
  for (const spec of FRACTION_SPECS) {
    const x = artboard.x + artboard.width * spec.ratio;
    const y = artboard.y + artboard.height * spec.ratio;
    addLine(`resize-affine:artboard:frac:x:${spec.label}`, PRIORITY_FRACTIONAL, 'fractional',
      { x, y: artboard.y - overhang }, { x, y: artboard.y + artboard.height + overhang }, spec.label);
    addLine(`resize-affine:artboard:frac:y:${spec.label}`, PRIORITY_FRACTIONAL, 'fractional',
      { x: artboard.x - overhang, y }, { x: artboard.x + artboard.width + overhang, y }, spec.label);
  }

  // World-space object edges and bounding-box thirds/centers. Candidate lookup
  // remains on the existing spatial index; only the narrow-phase is affine.
  const candidates = new Map<string, DesignNode>();
  for (const node of [...queried.localNodes, ...queried.axialNodes]) candidates.set(node.id, node);
  for (const node of candidates.values()) {
    const geometry = getNodeWorldGeometry(node, nodeById);
    const box = geometry.worldBounds;
    for (const [name, x] of [
      ['left', box.x],
      ['center', box.x + box.width * 0.5],
      ['right', box.x + box.width],
    ] as const) {
      addLine(
        `resize-affine:object:x:${node.id}:${name}`,
        // Object-bounds centers are ordinary alignment targets during resize.
        // Keep their Center marker for the UI, but do not let them outrank explicit
        // Frame-local fractional Grid/Flex guides in the active layout scope.
        PRIORITY_ALIGNMENT,
        'alignment',
        { x, y: Math.min(activeRawWorld.y, box.y) - overhang },
        { x, y: Math.max(activeRawWorld.y, box.y + box.height) + overhang },
        name === 'center' ? 'Center' : undefined,
      );
    }
    for (const [name, y] of [
      ['top', box.y],
      ['center', box.y + box.height * 0.5],
      ['bottom', box.y + box.height],
    ] as const) {
      addLine(
        `resize-affine:object:y:${node.id}:${name}`,
        // Object-bounds centers are ordinary alignment targets during resize.
        // Keep their Center marker for the UI, but do not let them outrank explicit
        // Frame-local fractional Grid/Flex guides in the active layout scope.
        PRIORITY_ALIGNMENT,
        'alignment',
        { x: Math.min(activeRawWorld.x, box.x) - overhang, y },
        { x: Math.max(activeRawWorld.x, box.x + box.width) + overhang, y },
        name === 'center' ? 'Center' : undefined,
      );
    }
    for (let edgeIndex = 0; edgeIndex < geometry.edges.length; edgeIndex += 1) {
      const edge = geometry.edges[edgeIndex];
      addLine(
        `resize-affine:object-edge:${node.id}:${edgeIndex}`,
        PRIORITY_GEOMETRY,
        'geometry',
        edge.a,
        edge.b,
      );
    }
  }

  const layoutScopeContainerId =
    containerCtx.isFrameScope || nodeById.get(containerCtx.id)?.type === 'frame'
      ? containerCtx.id
      : null;
  if (layoutScopeContainerId) {
    const worldBounds = {
      x: queryBounds.minX,
      y: queryBounds.minY,
      width: queryBounds.maxX - queryBounds.minX,
      height: queryBounds.maxY - queryBounds.minY,
    };
    const pushGuide = (id: string, priority: number, guide: SnapGuide) => {
      if (guide.x1 !== undefined && guide.y1 !== undefined && guide.x2 !== undefined && guide.y2 !== undefined) {
        guideCandidates.push({ id, priority, guide });
      }
    };
    evaluateLayoutFractionalGuidesSnap({
      // Avoid rebuilding a whole-scene array in the interactive path. Without
      // both indexes, preserve the compatibility traversal for standalone calls.
      nodes: input.spatialIndex && input.childrenByParent ? [] : Array.from(nodeById.values()),
      nodeById,
      childrenByParent: input.childrenByParent,
      spatialIndex: input.spatialIndex,
      scopeContainerId: layoutScopeContainerId,
      excludedIds,
      layerStates: input.layerStates,
      rawBounds: worldBounds,
      rawDx: rawWorldDelta.x,
      rawDy: rawWorldDelta.y,
      releaseTol,
      allowX: true,
      allowY: true,
      subjectXAnchors: [{ value: activeStartWorld.x, name: 'resize-active-point' }],
      subjectYAnchors: [{ value: activeStartWorld.y, name: 'resize-active-point' }],
      subjectVertices: [activeStartWorld],
      // Frame-local Grid/Flex fractions must win over generic alignment
      // edges at the same gap boundary, matching the standard Resize solver.
      considerAxis: (id, _axis, _kind, priority, _delta, _position, guide) =>
        pushGuide(id, Math.min(priority, PRIORITY_ALIGNMENT - 0.25), guide),
      considerCoupled: (id, _kind, priority, _mode, _dx, _dy, guides) => {
        const layoutPriority = Math.min(priority, PRIORITY_ALIGNMENT - 0.25);
        guides.forEach((guide, index) => pushGuide(`${id}:${index}`, layoutPriority, guide));
      },
    });

    const frame = nodeById.get(layoutScopeContainerId);
    if (frame?.type === 'frame') {
      evaluateFrameLocalGuidesSnap({
        frame,
        nodeById,
        subjectVertices: [activeStartWorld],
        rawDx: rawWorldDelta.x,
        rawDy: rawWorldDelta.y,
        releaseTol,
        allowCoupled: true,
        considerCoupled: (id, _kind, priority, _mode, _dx, _dy, guides) => {
          guides.forEach((guide, index) => pushGuide(`${id}:${index}`, priority, guide));
        },
      });
    }
  }

  const considerForAxis = (
    localAxis: 'x' | 'y',
    axisWorld: { x: number; y: number },
  ): AxisCandidate | null => {
    const movementLength = Math.hypot(axisWorld.x, axisWorld.y);
    if (movementLength < 1e-6) return null;
    const point = activeRawWorld;
    let best: AxisCandidate | null = localAxis === 'x' ? bestX : bestY;
    for (const item of guideCandidates) {
      const guide = item.guide;
      const a = { x: guide.x1 ?? 0, y: guide.y1 ?? 0 };
      const b = { x: guide.x2 ?? 0, y: guide.y2 ?? 0 };
      const line = { x: b.x - a.x, y: b.y - a.y };
      const denominator = axisWorld.x * line.y - axisWorld.y * line.x;
      if (Math.abs(denominator) < 1e-7) continue;
      const fromPoint = { x: a.x - point.x, y: a.y - point.y };
      const localCorrection = (fromPoint.x * line.y - fromPoint.y * line.x) / denominator;
      const worldDistance = Math.abs(localCorrection) * movementLength;
      const isLocked = (localAxis === 'x' ? prevLock?.x?.id : prevLock?.y?.id) === item.id;
      const maxDistance = isLocked ? releaseTol : entryTol;
      if (worldDistance > maxDistance + 1e-6) continue;

      const intersection = {
        x: point.x + axisWorld.x * localCorrection,
        y: point.y + axisWorld.y * localCorrection,
      };
      const lineLengthSquared = line.x * line.x + line.y * line.y;
      if (lineLengthSquared < 1e-8) continue;
      const along = ((intersection.x - a.x) * line.x + (intersection.y - a.y) * line.y) / lineLengthSquared;
      if (along < -0.02 || along > 1.02) continue;

      const candidateGuide: SnapGuide = {
        ...guide,
        marker: {
          x: roundSnapValue(intersection.x),
          y: roundSnapValue(intersection.y),
          kind: 'edge-point',
        },
      };
      const kind = candidateGuide.kind ?? 'alignment';
      const candidate: AxisCandidate = {
        id: item.id,
        axis: localAxis,
        kind,
        priority: item.priority,
        isLocked,
        isCenter: candidateGuide.label === 'Center',
        snappedDelta: roundSnapValue((localAxis === 'x' ? localRawX : localRawY) + localCorrection),
        targetPosition: candidateGuide.position,
        distance: worldDistance,
        screenDistance: worldDistance / unitsPerPx,
        guide: candidateGuide,
      };
      if (isBetterAxisCandidate(candidate, best)) best = candidate;
    }
    return best;
  };

  if (movementX) bestX = considerForAxis('x', axisX);
  if (movementY) bestY = considerForAxis('y', axisY);

  let snappedLocalX = localRawX;
  let snappedLocalY = localRawY;
  const guides: SnapGuide[] = [];
  let lockX: SnapAxisLock | null = null;
  let lockY: SnapAxisLock | null = null;
  const choose = (candidate: AxisCandidate, localAxis: 'x' | 'y') => {
    guides.push(candidate.guide);
    const lock: SnapAxisLock = {
      id: candidate.id,
      kind: candidate.kind,
      priority: candidate.priority,
      snappedDelta: candidate.snappedDelta,
      targetPosition: candidate.targetPosition,
    };
    if (localAxis === 'x') {
      snappedLocalX = candidate.snappedDelta;
      lockX = lock;
    } else {
      snappedLocalY = candidate.snappedDelta;
      lockY = lock;
    }
  };

  if (input.lockAspect && movementX && movementY) {
    const widthRatio = Math.abs(localRawX) / Math.max(1, bounds.width);
    const heightRatio = Math.abs(localRawY) / Math.max(1, bounds.height);
    if (widthRatio >= heightRatio) {
      if (bestX) choose(bestX, 'x');
    } else if (bestY) {
      choose(bestY, 'y');
    }
  } else {
    if (bestX) choose(bestX, 'x');
    if (bestY) choose(bestY, 'y');
  }

  const finalWorldDelta = applyMatrixToVector(input.worldMatrix, {
    x: snappedLocalX,
    y: snappedLocalY,
  });
  return {
    dx: finalWorldDelta.x,
    dy: finalWorldDelta.y,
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
