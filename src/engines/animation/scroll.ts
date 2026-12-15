import type {
  AnimationClip,
  ScrollTriggerBoundary,
  ScrollTriggerConfig,
} from '../../core/document/types';
import { evaluateClipAtTime } from './evaluator/interpolation';
import type { MotionPoseMap } from './runtimeContracts';

export interface ScrollTriggerBounds {
  /** Trigger top/left in scroll-content coordinates along the configured axis. */
  start: number;
  /** Trigger height/width along the configured axis. */
  size: number;
}

export interface ScrollTriggerGeometry {
  /** Current scrollTop or scrollLeft of the owning scroll container. */
  scrollOffset: number;
  /** clientHeight or clientWidth of the owning scroll container. */
  viewportSize: number;
  /** scrollHeight or scrollWidth of the owning scroll container. */
  contentSize: number;
  /** Required when triggerNodeId is set; measured in content coordinates. */
  triggerBounds?: ScrollTriggerBounds;
  /** Rendered horizontal rail overflow in viewport CSS pixels. */
  sceneTransitionTravelPx?: number;
}

export type ScrollTriggerStatus =
  | 'ready'
  | 'disabled'
  | 'missing-trigger'
  | 'missing-scene-rail'
  | 'invalid-geometry'
  | 'invalid-range';

export interface ScrollProgressSnapshot {
  status: ScrollTriggerStatus;
  ready: boolean;
  rawProgress: number;
  progress: number;
  timeMs: number;
  isActive: boolean;
  isBefore: boolean;
  isAfter: boolean;
  startScroll: number;
  endScroll: number;
}

const EDGE_FACTOR = { start: 0, center: 0.5, end: 1 } as const;

function resolveBoundaryScrollOffset(
  boundary: ScrollTriggerBoundary,
  triggerStart: number,
  triggerSize: number,
  viewportSize: number,
): number {
  const triggerPoint = triggerStart + EDGE_FACTOR[boundary.triggerEdge] * triggerSize;
  const viewportPoint = EDGE_FACTOR[boundary.viewportEdge] * viewportSize;
  return triggerPoint - viewportPoint + (boundary.offsetPx ?? 0);
}

function emptySnapshot(
  status: Exclude<ScrollTriggerStatus, 'ready'>,
  startScroll = 0,
  endScroll = 0,
): ScrollProgressSnapshot {
  return {
    status,
    ready: false,
    rawProgress: 0,
    progress: 0,
    timeMs: 0,
    isActive: false,
    isBefore: true,
    isAfter: false,
    startScroll,
    endScroll,
  };
}

/** Resolves absolute scroll offsets for the configured trigger/viewport alignments. */
export function resolveScrollTriggerRange(
  config: ScrollTriggerConfig,
  geometry: ScrollTriggerGeometry,
): {
  status: ScrollTriggerStatus;
  startScroll: number;
  endScroll: number;
} {
  if (!config.enabled) return { status: 'disabled', startScroll: 0, endScroll: 0 };
  if (
    !Number.isFinite(geometry.scrollOffset) ||
    !Number.isFinite(geometry.viewportSize) ||
    !Number.isFinite(geometry.contentSize) ||
    geometry.viewportSize <= 0 ||
    geometry.contentSize <= 0
  ) {
    return { status: 'invalid-geometry', startScroll: 0, endScroll: 0 };
  }

  let triggerStart = 0;
  let triggerSize = geometry.contentSize;
  if (config.triggerNodeId) {
    if (!geometry.triggerBounds) {
      return { status: 'missing-trigger', startScroll: 0, endScroll: 0 };
    }
    triggerStart = geometry.triggerBounds.start;
    triggerSize = geometry.triggerBounds.size;
  }

  if (
    !Number.isFinite(triggerStart) ||
    !Number.isFinite(triggerSize) ||
    triggerStart < 0 ||
    triggerSize <= 0
  ) {
    return { status: 'invalid-geometry', startScroll: 0, endScroll: 0 };
  }

  const startScroll = resolveBoundaryScrollOffset(
    config.start,
    triggerStart,
    triggerSize,
    geometry.viewportSize,
  );
  let endScroll: number;
  if (config.sceneTransition) {
    const travel = geometry.sceneTransitionTravelPx;
    if (travel === undefined || !Number.isFinite(travel) || travel <= 0) {
      return { status: 'missing-scene-rail', startScroll, endScroll: startScroll };
    }
    endScroll = startScroll + travel;
  } else {
    endScroll = resolveBoundaryScrollOffset(
      config.end,
      triggerStart,
      triggerSize,
      geometry.viewportSize,
    );
  }
  if (!Number.isFinite(startScroll) || !Number.isFinite(endScroll)) {
    return { status: 'invalid-geometry', startScroll: 0, endScroll: 0 };
  }
  if (Math.abs(endScroll - startScroll) < 0.001) {
    return { status: 'invalid-range', startScroll, endScroll };
  }
  return { status: 'ready', startScroll, endScroll };
}

/** Deterministically maps scroll geometry to progress and clip-local time. */
export function evaluateScrollTrigger(
  config: ScrollTriggerConfig,
  durationMs: number,
  geometry: ScrollTriggerGeometry,
): ScrollProgressSnapshot {
  const range = resolveScrollTriggerRange(config, geometry);
  if (range.status !== 'ready') {
    return emptySnapshot(range.status, range.startScroll, range.endScroll);
  }
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return emptySnapshot('invalid-geometry', range.startScroll, range.endScroll);
  }

  const delta = range.endScroll - range.startScroll;
  const rawProgress = (geometry.scrollOffset - range.startScroll) / delta;
  if (!Number.isFinite(rawProgress)) {
    return emptySnapshot('invalid-geometry', range.startScroll, range.endScroll);
  }
  const progress = Math.max(0, Math.min(1, rawProgress));
  const isBefore = delta > 0
    ? geometry.scrollOffset < range.startScroll
    : geometry.scrollOffset > range.startScroll;
  const isAfter = delta > 0
    ? geometry.scrollOffset > range.endScroll
    : geometry.scrollOffset < range.endScroll;

  return {
    status: 'ready',
    ready: true,
    rawProgress,
    progress,
    timeMs: progress * durationMs,
    isActive: !isBefore && !isAfter,
    isBefore,
    isAfter,
    startScroll: range.startScroll,
    endScroll: range.endScroll,
  };
}

export interface ScrollDrivenClipSample extends ScrollProgressSnapshot {
  clipId: string;
  poses: MotionPoseMap;
}

/** Samples an existing AnimationClip through the existing keyframe/easing evaluator. */
export function evaluateScrollDrivenClipAtScroll(
  clip: AnimationClip,
  geometry: ScrollTriggerGeometry,
): ScrollDrivenClipSample {
  if (!clip.scrollTrigger) {
    return { ...emptySnapshot('disabled'), clipId: clip.id, poses: {} };
  }
  const snapshot = evaluateScrollTrigger(clip.scrollTrigger, clip.durationMs, geometry);
  return {
    ...snapshot,
    clipId: clip.id,
    poses: snapshot.ready ? evaluateClipAtTime(clip, snapshot.timeMs) : {},
  };
}


export type ScrollPinStatus =
  | 'disabled'
  | 'invalid-axis'
  | 'missing-trigger'
  | 'invalid-geometry'
  | 'invalid-range'
  | 'before'
  | 'pinned'
  | 'after';

export interface ScrollPinSnapshot {
  status: ScrollPinStatus;
  targetNodeId: string | null;
  isPinned: boolean;
  releaseDistancePx: number;
  topPx: number;
  zIndex: number;
  releaseSpacing: boolean;
}

/** Resolve the fixed/released phase for a root Frame/Section from the Motion scroll range. */
export function evaluateScrollPinAtScroll(
  config: ScrollTriggerConfig,
  geometry: ScrollTriggerGeometry,
): ScrollPinSnapshot {
  const pin = config.pin;
  const base = {
    targetNodeId: pin?.targetNodeId ?? null,
    topPx: pin?.topPx ?? 0,
    zIndex: pin?.zIndex ?? 1000,
    releaseSpacing: pin?.releaseSpacing !== false,
  };
  if (!pin?.enabled) return { ...base, status: 'disabled', isPinned: false, releaseDistancePx: 0 };
  if (config.axis !== 'vertical') return { ...base, status: 'invalid-axis', isPinned: false, releaseDistancePx: 0 };
  if (!config.triggerNodeId) return { ...base, status: 'missing-trigger', isPinned: false, releaseDistancePx: 0 };

  const range = resolveScrollTriggerRange(config, geometry);
  if (range.status !== 'ready') {
    return { ...base, status: 'invalid-geometry', isPinned: false, releaseDistancePx: 0 };
  }
  const releaseDistancePx = range.endScroll - range.startScroll;
  if (!Number.isFinite(releaseDistancePx) || releaseDistancePx <= 0) {
    return { ...base, status: 'invalid-range', isPinned: false, releaseDistancePx: 0 };
  }
  if (geometry.scrollOffset < range.startScroll) {
    return { ...base, status: 'before', isPinned: false, releaseDistancePx };
  }
  if (geometry.scrollOffset > range.endScroll) {
    return { ...base, status: 'after', isPinned: false, releaseDistancePx };
  }
  return { ...base, status: 'pinned', isPinned: true, releaseDistancePx };
}
