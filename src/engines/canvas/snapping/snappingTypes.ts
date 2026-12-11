import type { DesignNode } from '../../../core/document/types';
import type { Point2D } from '../../../core/document/vector';
import type { EffectiveLayerState } from '../../../core/document/layers';
import type { SpatialIndexHandle } from '../../../core/kernels/types';
import type { Bounds, ResizeHandle } from '../geometry';

export type SnapProfile = 'main' | 'component';

export type SnapLayerKind =
  | 'geometry'
  | 'alignment'
  | 'spacing'
  | 'mirror-padding'
  | 'fractional'
  | 'diagonal';

export interface SnapSpacingSegment {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
  readonly value: number;
  readonly orientation: 'horizontal' | 'vertical';
}

export interface SnapPointMarker {
  readonly x: number;
  readonly y: number;
  readonly kind: 'vertex' | 'edge-point' | 'center';
}

export interface SnapGuide {
  axis: 'x' | 'y' | 'diagonal';
  position: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  kind?: SnapLayerKind;
  label?: string;
  spacingSegments?: readonly SnapSpacingSegment[];
  marker?: SnapPointMarker;
}

export interface SnapAxisLock {
  readonly id: string;
  readonly kind: SnapLayerKind;
  readonly priority: number;
  readonly snappedDelta: number;
  readonly targetPosition: number;
}

export interface SnapCoupledLock {
  readonly id: string;
  readonly kind: SnapLayerKind;
  readonly priority: number;
  readonly mode: 'point' | 'line';
  readonly snappedDx: number;
  readonly snappedDy: number;
  /** For diagonal line slide lock: line reference point, unit direction, unit normal, and subject reference point at start. */
  readonly linePoint?: Point2D;
  readonly dir?: Point2D;
  readonly normal?: Point2D;
  readonly subjectStartPoint?: Point2D;
  readonly segmentA?: Point2D;
  readonly segmentB?: Point2D;
}

export interface SnapLockState {
  readonly x?: SnapAxisLock | null;
  readonly y?: SnapAxisLock | null;
  readonly coupled?: SnapCoupledLock | null;
}

export interface SnapTelemetry {
  readonly candidatesInspected: number;
  readonly spatialQueryMs: number;
  readonly snapCalcMs: number;
  readonly usedSpatialIndex: boolean;
  readonly guideCount: number;
}

export interface TranslationSnapInput {
  readonly movingNodes: readonly DesignNode[];
  readonly dx: number;
  readonly dy: number;
  readonly artboard: Bounds;
  readonly profile?: SnapProfile;
  /** Canvas units per screen pixel (e.g. `1 / zoom` or `effectiveDocWidth / renderedSvgWidth`). */
  readonly canvasUnitsPerPixel?: number;
  /** Optional explicit entry tolerance override in canvas units (legacy callers). */
  readonly toleranceOverride?: number;
  /** Set true when Ctrl/Meta bypass is held. */
  readonly bypass?: boolean;
  /** Optional Shift axis-lock so snapping never moves the locked orthogonal axis. */
  readonly lockAxis?: 'x' | 'y' | null;
  /** Active FlatGridSpatialIndex from static scene (never rebuilt during drag). */
  readonly spatialIndex?: SpatialIndexHandle | null;
  /** Map of all static canvas nodes by ID for O(1) spatial-index hydration and parent lookup. */
  readonly nodeById?: ReadonlyMap<string, DesignNode> | null;
  /** Effective visibility/lock states from static scene. */
  readonly layerStates?: ReadonlyMap<string, EffectiveLayerState> | null;
  /** Fallback node list when spatialIndex is not provided (e.g. standalone unit calls). */
  readonly otherNodes?: readonly DesignNode[];
  /** Optional full document node list used to expand moving group descendants when nodeById is partial. */
  readonly allNodes?: readonly DesignNode[];
  /** Prebuilt parent-to-child ID index for descendant exclusion and Frame-local guides; built per scene revision. */
  readonly childrenByParent?: ReadonlyMap<string, readonly string[]> | null;
  /** Explicit IDs to exclude in addition to movingNodes + descendants. */
  readonly excludeIds?: ReadonlySet<string> | readonly string[];
  /** Allow snapping to movingNodes themselves (used for Alt+Drag clone preview). */
  readonly includeSelfAsTargets?: boolean;
  /** Transient lock state from previous drag frame for anti-jitter hysteresis. */
  readonly previousLock?: SnapLockState | null;
  /** Collect lightweight metrics for diagnostics/benchmarks. */
  readonly collectMetrics?: boolean;
}

export interface TranslationSnapOutput {
  readonly dx: number;
  readonly dy: number;
  readonly guides: SnapGuide[];
  readonly nextLock: SnapLockState | null;
  readonly metrics?: SnapTelemetry;
}

export interface ResizeSnapInput {
  readonly bounds: Bounds;
  readonly handle: ResizeHandle;
  readonly dx: number;
  readonly dy: number;
  readonly artboard: Bounds;
  readonly movingNodes?: readonly DesignNode[];
  readonly profile?: SnapProfile;
  readonly canvasUnitsPerPixel?: number;
  readonly toleranceOverride?: number;
  readonly bypass?: boolean;
  readonly lockAspect?: boolean;
  readonly fromCenter?: boolean;
  readonly spatialIndex?: SpatialIndexHandle | null;
  readonly nodeById?: ReadonlyMap<string, DesignNode> | null;
  readonly layerStates?: ReadonlyMap<string, EffectiveLayerState> | null;
  readonly otherNodes?: readonly DesignNode[];
  readonly allNodes?: readonly DesignNode[];
  /** Prebuilt parent-to-child index shared by the active Canvas scene. */
  readonly childrenByParent?: ReadonlyMap<string, readonly string[]> | null;
  readonly excludeIds?: ReadonlySet<string> | readonly string[];
  readonly previousLock?: SnapLockState | null;
  readonly collectMetrics?: boolean;
}

export interface ResizeSnapOutput {
  readonly dx: number;
  readonly dy: number;
  readonly guides: SnapGuide[];
  readonly nextLock: SnapLockState | null;
  readonly metrics?: SnapTelemetry;
}

export interface WorldSegment {
  readonly a: Point2D;
  readonly b: Point2D;
  readonly dx: number;
  readonly dy: number;
  readonly length: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly normalX: number;
  readonly normalY: number;
  readonly isHorizontal: boolean;
  readonly isVertical: boolean;
  readonly isSlanted: boolean;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface NodeWorldGeometry {
  readonly id: string;
  readonly type: DesignNode['type'];
  readonly worldBounds: Bounds;
  readonly center: Point2D;
  readonly corners: readonly Point2D[];
  readonly vertices: readonly Point2D[];
  readonly edges: readonly WorldSegment[];
  readonly hasSlantedEdges: boolean;
  readonly rotationDeg: number;
}

export interface SubjectGeometry {
  readonly worldBounds: Bounds;
  readonly vertices: readonly Point2D[];
  readonly edges: readonly WorldSegment[];
}

export interface ContainerContext {
  readonly id: string;
  readonly outerBounds: Bounds;
  readonly contentBounds: Bounds;
  readonly hasExplicitPadding: boolean;
  /** True when the container's visual edges remain parallel to the canvas axes. */
  readonly axisAligned: boolean;
  readonly isArtboard: boolean;
  /** True when translation snapping is scoped to the nearest enclosing Frame. */
  readonly isFrameScope: boolean;
}

export interface CandidateQueryResult {
  readonly localNodes: DesignNode[];
  readonly axialNodes: DesignNode[];
  readonly totalInspected: number;
  readonly spatialQueryMs: number;
  readonly usedSpatialIndex: boolean;
}

export interface AxisCandidate {
  readonly id: string;
  readonly axis: 'x' | 'y';
  readonly kind: SnapLayerKind;
  readonly priority: number;
  readonly isLocked: boolean;
  readonly isCenter: boolean;
  readonly snappedDelta: number;
  readonly targetPosition: number;
  readonly distance: number;
  readonly screenDistance: number;
  readonly guide: SnapGuide;
}

export interface CoupledCandidate {
  readonly id: string;
  readonly kind: SnapLayerKind;
  readonly priority: number;
  readonly isLocked: boolean;
  readonly mode: 'point' | 'line';
  readonly snappedDx: number;
  readonly snappedDy: number;
  readonly distance: number;
  readonly screenDistance: number;
  readonly guides: readonly SnapGuide[];
  readonly lockData: SnapCoupledLock;
}

export type ConsiderAxisFn = (
  id: string,
  axis: 'x' | 'y',
  kind: SnapLayerKind,
  basePriority: number,
  snappedDelta: number,
  targetPosition: number,
  guide: SnapGuide,
  options?: { readonly isCenter?: boolean; readonly useCenterTolerance?: boolean },
) => void;

export type ConsiderCoupledFn = (
  id: string,
  kind: SnapLayerKind,
  basePriority: number,
  mode: 'point' | 'line',
  snappedDx: number,
  snappedDy: number,
  guides: readonly SnapGuide[],
  lockData: Omit<SnapCoupledLock, 'id' | 'kind' | 'priority' | 'mode' | 'snappedDx' | 'snappedDy'>,
) => void;

export const SNAP_ENTRY_SCREEN_PX = 8;
export const SNAP_RELEASE_SCREEN_PX = 12;
export const SNAP_CENTER_ENTRY_SCREEN_PX = 10;
export const SNAP_CENTER_RELEASE_SCREEN_PX = 14;

export const LOCK_HYSTERESIS_BONUS_PX = 3.5;
export const MAX_ACTIVE_GUIDES = 6;
export const MAX_LOCAL_CANDIDATES = 96;
export const MAX_CORRIDOR_CANDIDATES = 64;
export const MAX_PATH_VERTICES = 64;
export const MAX_SUBJECT_VERTICES = 28;
export const MAX_SUBJECT_EDGES = 28;
export const AXIS_EPS = 1e-3;
export const DIST_TIE_EPS = 1e-4;
export const PARALLEL_CROSS_EPS = 0.016; // ~0.9 degrees
export const GUIDE_OVERHANG_PX = 14;
export const DIAGONAL_EXTENSION_LIMIT = 640;

export const FRACTION_SPECS: readonly { readonly ratio: number; readonly label: string }[] = [
  { ratio: 1 / 4, label: '1/4' },
  { ratio: 1 / 3, label: '1/3' },
  { ratio: 1 / 2, label: '1/2' },
  { ratio: 2 / 3, label: '2/3' },
  { ratio: 3 / 4, label: '3/4' },
];

export const PRIORITY_CENTER = 0.5;
export const PRIORITY_GEOMETRY = 1;
export const PRIORITY_ALIGNMENT = 2;
export const PRIORITY_CROSS_ALIGNMENT = 2.5;
export const PRIORITY_SPACING = 3;
export const PRIORITY_FRACTIONAL = 4;

export function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

export function roundSnapValue(value: number): number {
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function effectiveLockDistance(screenDistance: number, isLocked: boolean): number {
  return isLocked ? Math.max(0, screenDistance - LOCK_HYSTERESIS_BONUS_PX) : screenDistance;
}

export function isBetterAxisCandidate(next: AxisCandidate, current: AxisCandidate | null): boolean {
  if (!current) return true;
  if (next.priority !== current.priority) return next.priority < current.priority;
  const nextEffDist = effectiveLockDistance(next.screenDistance, next.isLocked);
  const currEffDist = effectiveLockDistance(current.screenDistance, current.isLocked);
  const distDiff = nextEffDist - currEffDist;
  if (Math.abs(distDiff) > DIST_TIE_EPS) return distDiff < 0;
  if (next.isLocked !== current.isLocked) return next.isLocked;
  if (next.isCenter !== current.isCenter) return next.isCenter;
  return next.id.localeCompare(current.id) < 0;
}

export function isBetterCoupledCandidate(next: CoupledCandidate, current: CoupledCandidate | null): boolean {
  if (!current) return true;
  if (next.priority !== current.priority) return next.priority < current.priority;
  const nextEffDist = effectiveLockDistance(next.screenDistance, next.isLocked);
  const currEffDist = effectiveLockDistance(current.screenDistance, current.isLocked);
  const distDiff = nextEffDist - currEffDist;
  if (Math.abs(distDiff) > DIST_TIE_EPS) return distDiff < 0;
  if (next.isLocked !== current.isLocked) return next.isLocked;
  return next.id.localeCompare(current.id) < 0;
}

export function resolveThresholds(
  canvasUnitsPerPixel: number | undefined,
  toleranceOverride: number | undefined,
): {
  entryTol: number;
  releaseTol: number;
  centerEntryTol: number;
  centerReleaseTol: number;
  unitsPerPx: number;
} {
  const unitsPerPx =
    typeof canvasUnitsPerPixel === 'number' && Number.isFinite(canvasUnitsPerPixel) && canvasUnitsPerPixel > 0
      ? canvasUnitsPerPixel
      : 1;

  if (typeof toleranceOverride === 'number' && Number.isFinite(toleranceOverride)) {
    const entryTol = Math.max(0, toleranceOverride);
    const releaseTol = entryTol * (SNAP_RELEASE_SCREEN_PX / SNAP_ENTRY_SCREEN_PX);
    return {
      entryTol,
      releaseTol,
      centerEntryTol: entryTol,
      centerReleaseTol: releaseTol,
      unitsPerPx,
    };
  }

  return {
    entryTol: SNAP_ENTRY_SCREEN_PX * unitsPerPx,
    releaseTol: SNAP_RELEASE_SCREEN_PX * unitsPerPx,
    centerEntryTol: SNAP_CENTER_ENTRY_SCREEN_PX * unitsPerPx,
    centerReleaseTol: SNAP_CENTER_RELEASE_SCREEN_PX * unitsPerPx,
    unitsPerPx,
  };
}

export function isBoundsEnclosing(outer: Bounds, inner: Bounds): boolean {
  return (
    outer.x <= inner.x + 0.5 &&
    outer.x + outer.width >= inner.x + inner.width - 0.5 &&
    outer.y <= inner.y + 0.5 &&
    outer.y + outer.height >= inner.y + inner.height - 0.5
  );
}

/**
 * Fast deep equality check for SnapGuide arrays so Canvas skips redundant
 * overlay re-renders when guide lines are unchanged across drag frames.
 */
export function areSnapGuidesEqual(
  prev: readonly SnapGuide[],
  next: readonly SnapGuide[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (
      a.axis !== b.axis ||
      a.position !== b.position ||
      a.x1 !== b.x1 ||
      a.y1 !== b.y1 ||
      a.x2 !== b.x2 ||
      a.y2 !== b.y2 ||
      a.kind !== b.kind ||
      a.label !== b.label
    ) {
      return false;
    }
    if (Boolean(a.marker) !== Boolean(b.marker)) return false;
    if (a.marker && b.marker && (a.marker.x !== b.marker.x || a.marker.y !== b.marker.y || a.marker.kind !== b.marker.kind)) {
      return false;
    }
    const segA = a.spacingSegments;
    const segB = b.spacingSegments;
    if ((segA?.length ?? 0) !== (segB?.length ?? 0)) return false;
    if (segA && segB) {
      for (let j = 0; j < segA.length; j += 1) {
        const sa = segA[j];
        const sb = segB[j];
        if (
          sa.x1 !== sb.x1 ||
          sa.y1 !== sb.y1 ||
          sa.x2 !== sb.x2 ||
          sa.y2 !== sb.y2 ||
          sa.value !== sb.value ||
          sa.orientation !== sb.orientation
        ) {
          return false;
        }
      }
    }
  }
  return true;
}
