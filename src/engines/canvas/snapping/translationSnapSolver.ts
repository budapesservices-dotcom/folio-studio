import type { Point2D } from '../../../core/document/vector';
import type { DesignNode } from '../../../core/document/types';
import type { Bounds } from '../geometry';
import { buildSubjectGeometry, getNodeWorldGeometry } from './snappingGeometry';
import {
  collectExcludedIds,
  queryCandidates,
  resolveContainerContext,
} from './snappingCandidates';
import {
  evaluateDiagonalLockContinuation,
  evaluateGeometryAndDiagonalSnap,
} from './snappingLayerGeometry';
import {
  evaluateAxialAlignmentSnap,
  evaluateFractionalGuidesSnap,
} from './snappingLayerAlignment';
import { evaluateMirrorPaddingAndSpacingSnap } from './snappingLayerSpacing';
import { evaluateLayoutFractionalGuidesSnap } from './snappingLayoutGuides';
import { evaluateFrameLocalGuidesSnap } from './snappingFrameLocalGuides';
import {
  DIST_TIE_EPS,
  GUIDE_OVERHANG_PX,
  MAX_ACTIVE_GUIDES,
  effectiveLockDistance,
  isBetterAxisCandidate,
  isBetterCoupledCandidate,
  nowMs,
  resolveThresholds,
  roundSnapValue,
  type AxisCandidate,
  type ConsiderAxisFn,
  type ConsiderCoupledFn,
  type CoupledCandidate,
  type NodeWorldGeometry,
  type SnapAxisLock,
  type SnapGuide,
  type SnapLockState,
  type SnapProfile,
  type TranslationSnapInput,
  type TranslationSnapOutput,
} from './snappingTypes';

/**
 * Unified translation snapping solver used by both Main Canvas and Component Canvas.
 */
export function solveTranslationSnap(input: TranslationSnapInput): TranslationSnapOutput {
  const tStart = input.collectMetrics ? nowMs() : 0;
  if (input.bypass || input.movingNodes.length === 0) {
    return {
      dx: input.dx,
      dy: input.dy,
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

  const { entryTol, releaseTol, centerEntryTol, centerReleaseTol, unitsPerPx } = resolveThresholds(
    input.canvasUnitsPerPixel,
    input.toleranceOverride,
  );
  const queryTol = Math.max(releaseTol, centerReleaseTol);
  if (entryTol <= 0) {
    return {
      dx: input.dx,
      dy: input.dy,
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

  const geometryNodes = input.allNodes ?? input.otherNodes ?? [];
  const geometryNodeById: ReadonlyMap<string, DesignNode> = input.nodeById ??
    new Map(geometryNodes.map((node) => [node.id, node]));

  const subject = buildSubjectGeometry(input.movingNodes, geometryNodeById);
  if (!subject) {
    return { dx: input.dx, dy: input.dy, guides: [], nextLock: null };
  }

  const profile: SnapProfile = input.profile ?? 'main';
  const rawDx = input.dx;
  const rawDy = input.dy;
  const lockAxis = input.lockAxis ?? null;
  const allowX = lockAxis !== 'y';
  const allowY = lockAxis !== 'x';
  const allowCoupled = lockAxis === null;

  const startBounds = subject.worldBounds;
  const rawBounds: Bounds = {
    x: startBounds.x + rawDx,
    y: startBounds.y + rawDy,
    width: startBounds.width,
    height: startBounds.height,
  };
  const rawRight = rawBounds.x + rawBounds.width;
  const rawBottom = rawBounds.y + rawBounds.height;
  const rawCenterX = rawBounds.x + rawBounds.width * 0.5;
  const rawCenterY = rawBounds.y + rawBounds.height * 0.5;

  const excludedIds = collectExcludedIds(
    input.movingNodes,
    geometryNodeById,
    input.otherNodes,
    input.allNodes,
    input.excludeIds,
    Boolean(input.includeSelfAsTargets),
    input.childrenByParent,
  );

  const containerCtx = resolveContainerContext(
    input.movingNodes,
    input.artboard,
    geometryNodeById,
    input.otherNodes,
    excludedIds,
    true,
  );

  const queried = queryCandidates(
    {
      minX: rawBounds.x,
      minY: rawBounds.y,
      maxX: rawRight,
      maxY: rawBottom,
    },
    input.artboard,
    queryTol,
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
  const prevCoupledLock = prevLock?.coupled ?? null;

  let bestX: AxisCandidate | null = null;
  let bestY: AxisCandidate | null = null;
  let bestCoupled: CoupledCandidate | null = null;

  const considerAxis: ConsiderAxisFn = (
    id,
    axis,
    kind,
    basePriority,
    snappedDelta,
    targetPosition,
    guide,
    options,
  ) => {
    if (axis === 'x' && !allowX) return;
    if (axis === 'y' && !allowY) return;
    const rawDelta = axis === 'x' ? rawDx : rawDy;
    const distance = Math.abs(snappedDelta - rawDelta);
    const isLockedMatch = axis === 'x' ? id === prevXLockId : id === prevYLockId;
    const activeEntryTol = options?.useCenterTolerance ? centerEntryTol : entryTol;
    const activeReleaseTol = options?.useCenterTolerance ? centerReleaseTol : releaseTol;
    const maxTol = isLockedMatch ? activeReleaseTol : activeEntryTol;
    if (distance > maxTol + 1e-6) return;

    const candidate: AxisCandidate = {
      id,
      axis,
      kind,
      priority: basePriority,
      isLocked: isLockedMatch,
      isCenter: Boolean(options?.isCenter),
      snappedDelta: roundSnapValue(snappedDelta),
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

  const considerCoupled: ConsiderCoupledFn = (
    id,
    kind,
    basePriority,
    mode,
    snappedDx,
    snappedDy,
    guides,
    lockData,
  ) => {
    if (!allowCoupled) return;
    const distance = Math.hypot(snappedDx - rawDx, snappedDy - rawDy);
    const isLockedMatch = prevCoupledLock?.id === id;
    const maxTol = isLockedMatch ? releaseTol : entryTol;
    if (distance > maxTol + 1e-6) return;

    const roundedDx = roundSnapValue(snappedDx);
    const roundedDy = roundSnapValue(snappedDy);
    const candidate: CoupledCandidate = {
      id,
      kind,
      priority: basePriority,
      isLocked: isLockedMatch,
      mode,
      snappedDx: roundedDx,
      snappedDy: roundedDy,
      distance,
      screenDistance: distance / unitsPerPx,
      guides,
      lockData: {
        id,
        kind,
        priority: basePriority,
        mode,
        snappedDx: roundedDx,
        snappedDy: roundedDy,
        ...lockData,
      },
    };
    if (isBetterCoupledCandidate(candidate, bestCoupled)) {
      bestCoupled = candidate;
    }
  };

  evaluateDiagonalLockContinuation({
    allowCoupled,
    prevCoupledLock,
    rawDx,
    rawDy,
    releaseTol,
    unitsPerPx,
    considerCoupled,
  });

  // Precompute translated subject vertices and edges once for Layer 2 & Layer 4.
  const movedVertices: Point2D[] = new Array(subject.vertices.length);
  for (let i = 0; i < subject.vertices.length; i += 1) {
    movedVertices[i] = {
      x: subject.vertices[i].x + rawDx,
      y: subject.vertices[i].y + rawDy,
    };
  }

  const localGeoms: NodeWorldGeometry[] = new Array(queried.localNodes.length);
  for (let i = 0; i < queried.localNodes.length; i += 1) {
    localGeoms[i] = getNodeWorldGeometry(queried.localNodes[i], geometryNodeById);
  }

  const overhang = GUIDE_OVERHANG_PX * unitsPerPx;

  evaluateGeometryAndDiagonalSnap({
    subject,
    movedVertices,
    localGeoms,
    startBounds,
    rawBounds,
    rawRight,
    rawBottom,
    rawCenterX,
    rawCenterY,
    rawDx,
    rawDy,
    releaseTol,
    overhang,
    allowCoupled,
    considerAxis,
    considerCoupled,
  });

  const subjectXAnchors: readonly { readonly value: number; readonly name: string }[] = [
    { value: rawBounds.x, name: 'l' },
    { value: rawCenterX, name: 'c' },
    { value: rawRight, name: 'r' },
  ];
  const subjectYAnchors: readonly { readonly value: number; readonly name: string }[] = [
    { value: rawBounds.y, name: 't' },
    { value: rawCenterY, name: 'm' },
    { value: rawBottom, name: 'b' },
  ];

  // Precompute mirror-padding eligibility so Component Canvas & parent container
  // centering keep their rich equal-gap mirror-padding guides without duplicating
  // plain center alignment lines at the same coordinate.
  const content = containerCtx.contentBounds;
  const subjectFitsHoriz =
    rawBounds.width <= content.width + 0.5 &&
    rawBounds.y >= content.y - centerReleaseTol &&
    rawBottom <= content.y + content.height + centerReleaseTol;
  const subjectFitsVert =
    rawBounds.height <= content.height + 0.5 &&
    rawBounds.x >= content.x - centerReleaseTol &&
    rawRight <= content.x + content.width + centerReleaseTol;
  const enableMirrorOnRoot = !containerCtx.isArtboard || profile === 'component';
  const mirrorHandlesArtboardX =
    enableMirrorOnRoot &&
    containerCtx.isArtboard &&
    subjectFitsHoriz &&
    (content.width - rawBounds.width) * 0.5 >= 0.5;
  const mirrorHandlesArtboardY =
    enableMirrorOnRoot &&
    containerCtx.isArtboard &&
    subjectFitsVert &&
    (content.height - rawBounds.height) * 0.5 >= 0.5;

  evaluateAxialAlignmentSnap({
    artboard: input.artboard,
    containerCtx,
    axialNodes: queried.axialNodes,
    nodeById: geometryNodeById,
    rawBounds,
    rawRight,
    rawBottom,
    rawCenterX,
    rawCenterY,
    rawDx,
    rawDy,
    releaseTol,
    centerReleaseTol,
    overhang,
    allowX,
    allowY,
    subjectFitsHoriz,
    subjectFitsVert,
    mirrorHandlesArtboardX,
    mirrorHandlesArtboardY,
    subjectXAnchors,
    subjectYAnchors,
    considerAxis,
  });

  evaluateMirrorPaddingAndSpacingSnap({
    containerCtx,
    localGeoms,
    rawBounds,
    rawRight,
    rawBottom,
    rawCenterX,
    rawCenterY,
    rawDx,
    rawDy,
    releaseTol,
    centerReleaseTol,
    overhang,
    allowX,
    allowY,
    subjectFitsHoriz,
    subjectFitsVert,
    enableMirrorOnRoot,
    considerAxis,
  });

  evaluateFractionalGuidesSnap({
    artboard: input.artboard,
    containerCtx,
    rawDx,
    rawDy,
    releaseTol,
    allowX,
    allowY,
    subjectXAnchors,
    subjectYAnchors,
    considerAxis,
  });

  // Rotated/sheared Frames need local-axis fractional and padding snaps. The
  // correction is mapped through the complete Frame matrix instead of world X/Y.
  if (containerCtx.isFrameScope && !containerCtx.axisAligned) {
    const scopeFrame = geometryNodeById.get(containerCtx.id);
    if (scopeFrame) {
      evaluateFrameLocalGuidesSnap({
        frame: scopeFrame,
        nodeById: geometryNodeById,
        subjectVertices: subject.vertices,
        rawDx,
        rawDy,
        releaseTol,
        allowCoupled,
        considerCoupled,
      });
    }
  }

  // Frame-local guides traverse a cached child index. A full node list is kept only
  // as a compatibility fallback for standalone solver callers without scene indices.
  if (containerCtx.isFrameScope) {
    evaluateLayoutFractionalGuidesSnap({
    nodes: input.childrenByParent ? [] : geometryNodes.length > 0 ? geometryNodes : Array.from(geometryNodeById.values()),
    nodeById: geometryNodeById,
    childrenByParent: input.childrenByParent,
    spatialIndex: input.spatialIndex,
    scopeContainerId: containerCtx.id,
    excludedIds,
    layerStates: input.layerStates,
    rawBounds,
    rawDx,
    rawDy,
    releaseTol,
    allowX,
    allowY,
    subjectXAnchors,
    subjectYAnchors,
    subjectVertices: subject.vertices,
    considerAxis,
    considerCoupled,
    });
  }

  // =========================================================================
  // ARBITRATION: Coupled 2D/Diagonal vs Independent Axial X & Y
  // =========================================================================
  let finalDx = rawDx;
  let finalDy = rawDy;
  const guides: SnapGuide[] = [];
  let nextLock: SnapLockState | null = null;

  const chosenCoupled = bestCoupled as CoupledCandidate | null;
  const chosenX = bestX as AxisCandidate | null;
  const chosenY = bestY as AxisCandidate | null;

  const minAxialPriority = Math.min(
    chosenX ? chosenX.priority : 99,
    chosenY ? chosenY.priority : 99,
  );
  const xAtMinPriority = chosenX && chosenX.priority === minAxialPriority ? chosenX : null;
  const yAtMinPriority = chosenY && chosenY.priority === minAxialPriority ? chosenY : null;
  const xEffDist = xAtMinPriority
    ? effectiveLockDistance(xAtMinPriority.screenDistance, xAtMinPriority.isLocked)
    : Infinity;
  const yEffDist = yAtMinPriority
    ? effectiveLockDistance(yAtMinPriority.screenDistance, yAtMinPriority.isLocked)
    : Infinity;
  const minAxialScreenDist = Math.min(xEffDist, yEffDist);
  const combinedAxialScreenDist =
    xAtMinPriority && yAtMinPriority
      ? Math.hypot(xEffDist, yEffDist)
      : minAxialScreenDist;
  const coupledEffDist = chosenCoupled
    ? effectiveLockDistance(chosenCoupled.screenDistance, chosenCoupled.isLocked)
    : Infinity;

  const useCoupled =
    chosenCoupled !== null &&
    (chosenCoupled.priority < minAxialPriority ||
      (chosenCoupled.priority === minAxialPriority &&
        (chosenCoupled.mode === 'point'
          ? coupledEffDist <= combinedAxialScreenDist + DIST_TIE_EPS
          : coupledEffDist <= minAxialScreenDist + DIST_TIE_EPS)));

  if (useCoupled && chosenCoupled) {
    finalDx = chosenCoupled.snappedDx;
    finalDy = chosenCoupled.snappedDy;
    for (let i = 0; i < chosenCoupled.guides.length && guides.length < MAX_ACTIVE_GUIDES; i += 1) {
      guides.push(chosenCoupled.guides[i]);
    }
    nextLock = { coupled: chosenCoupled.lockData };
  } else {
    let lockX: SnapAxisLock | null = null;
    let lockY: SnapAxisLock | null = null;
    const bothCenterLocked = Boolean(chosenX?.isCenter && chosenY?.isCenter);

    if (chosenX) {
      finalDx = chosenX.snappedDelta;
      const xGuide: SnapGuide = bothCenterLocked && chosenY && !chosenX.guide.marker
        ? {
            ...chosenX.guide,
            marker: {
              x: chosenX.targetPosition,
              y: chosenY.targetPosition,
              kind: 'center',
            },
          }
        : chosenX.guide;
      guides.push(xGuide);
      lockX = {
        id: chosenX.id,
        kind: chosenX.kind,
        priority: chosenX.priority,
        snappedDelta: chosenX.snappedDelta,
        targetPosition: chosenX.targetPosition,
      };
    }

    if (chosenY && guides.length < MAX_ACTIVE_GUIDES) {
      finalDy = chosenY.snappedDelta;
      guides.push(chosenY.guide);
      lockY = {
        id: chosenY.id,
        kind: chosenY.kind,
        priority: chosenY.priority,
        snappedDelta: chosenY.snappedDelta,
        targetPosition: chosenY.targetPosition,
      };
    }

    if (lockX || lockY) {
      nextLock = { x: lockX, y: lockY };
    }
  }

  return {
    dx: finalDx,
    dy: finalDy,
    guides,
    nextLock,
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
