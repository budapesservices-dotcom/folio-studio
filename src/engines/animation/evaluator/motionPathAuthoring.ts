import type {
  AnimationClip,
  AnimationEasing,
  AnimationKeyframe,
  DesignNode,
  MotionPathBinding,
  VectorAnchorPoint,
} from '../../../core/document/types';
import {
  cloneVectorAnchorPoints,
  createDefaultMotionPathForNode,
} from '../../../core/document/pathStudio';
import { clamp, createMotionId, roundTo2 } from './math';
import {
  evaluateTrackAtTime,
  hasActiveMotionPathForNode,
  sortKeyframes,
} from './interpolation';

/**
 * Adds or updates a `MotionPathBinding` for `binding.targetNodeId` in `clip`.
 * Optionally seeds a `motionPathProgress` track (0% -> 100%) so speed/easing
 * can be customized directly in the Motion Timeline and Graph Editor.
 */
export function upsertMotionPathInClip(
  clip: AnimationClip,
  binding: MotionPathBinding,
  options?: {
    ensureProgressTrack?: boolean;
    initialProgressKeyframes?: readonly AnimationKeyframe[];
  },
): AnimationClip {
  const existingPaths = clip.motionPaths ?? [];
  const idx = existingPaths.findIndex((mp) => mp.targetNodeId === binding.targetNodeId);
  const nextMotionPaths = idx >= 0
    ? existingPaths.map((mp, i) => (i === idx ? binding : mp))
    : [...existingPaths, binding];

  // Strip any conflicting X/Y positioning tracks on this node — Motion Path is the sole position driver,
  // while rotation, size, scale, opacity, color, morph, trim, and effects remain freely animatable.
  let nextTracks = binding.points.length >= 2
    ? clip.tracks.filter(
        (t) => !(t.targetNodeId === binding.targetNodeId && (t.property === 'x' || t.property === 'y')),
      )
    : clip.tracks;
  if (options?.ensureProgressTrack) {
    const hasProgress = nextTracks.some(
      (t) => t.targetNodeId === binding.targetNodeId && t.property === 'motionPathProgress',
    );
    if (!hasProgress) {
      const seededKeyframes: AnimationKeyframe[] =
        options.initialProgressKeyframes && options.initialProgressKeyframes.length >= 2
          ? sortKeyframes([...options.initialProgressKeyframes])
          : [
              { id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' },
              { id: createMotionId('kf'), timeMs: clip.durationMs, value: 100, easing: 'linear' },
            ];
      nextTracks = [
        ...nextTracks,
        {
          id: createMotionId('track'),
          targetNodeId: binding.targetNodeId,
          property: 'motionPathProgress',
          keyframes: seededKeyframes,
        },
      ];
    }
  }

  return {
    ...clip,
    tracks: nextTracks,
    motionPaths: nextMotionPaths,
    updatedAt: new Date().toISOString(),
  };
}

function collectDistinctXYWaypoints(
  clip: AnimationClip,
  node: DesignNode,
): Array<{ timeMs: number; cx: number; cy: number; easing: AnimationEasing }> {
  const xTrack = clip.tracks.find((t) => t.targetNodeId === node.id && t.property === 'x');
  const yTrack = clip.tracks.find((t) => t.targetNodeId === node.id && t.property === 'y');
  if (!xTrack && !yTrack) return [];

  const timeSet = new Set<number>();
  for (const kf of xTrack?.keyframes ?? []) timeSet.add(Math.round(kf.timeMs));
  for (const kf of yTrack?.keyframes ?? []) timeSet.add(Math.round(kf.timeMs));
  const sortedTimes = [...timeSet].sort((a, b) => a - b);
  if (sortedTimes.length < 2) return [];

  const halfW = node.width / 2;
  const halfH = node.height / 2;
  const waypoints: Array<{ timeMs: number; cx: number; cy: number; easing: AnimationEasing }> = [];

  for (const timeMs of sortedTimes) {
    const xVal = xTrack ? evaluateTrackAtTime(xTrack, timeMs) : undefined;
    const yVal = yTrack ? evaluateTrackAtTime(yTrack, timeMs) : undefined;
    const wx = typeof xVal === 'number' ? xVal : node.x;
    const wy = typeof yVal === 'number' ? yVal : node.y;
    const cx = roundTo2(wx + halfW);
    const cy = roundTo2(wy + halfH);

    const exactX = xTrack?.keyframes.find((k) => Math.abs(k.timeMs - timeMs) <= 2);
    const exactY = yTrack?.keyframes.find((k) => Math.abs(k.timeMs - timeMs) <= 2);
    const easing: AnimationEasing = exactX?.easing ?? exactY?.easing ?? 'ease-in-out';

    const prev = waypoints[waypoints.length - 1];
    if (!prev || Math.hypot(cx - prev.cx, cy - prev.cy) >= 1) {
      waypoints.push({ timeMs, cx, cy, easing });
    }
  }
  return waypoints;
}

/**
 * Returns true if `nodeId` has existing X/Y position keyframes in `clip`
 * representing at least 2 distinct spatial positions that can be upgraded
 * directly into a Bézier Motion Path in one click.
 */
export function canConvertXYTracksToMotionPath(
  clip: AnimationClip | null | undefined,
  node: DesignNode | null | undefined,
): boolean {
  if (!clip || !node) return false;
  if (hasActiveMotionPathForNode(clip, node.id)) return false;
  return collectDistinctXYWaypoints(clip, node).length >= 2;
}

/**
 * Converts a node's existing X/Y position keyframes into a smooth Bézier
 * `MotionPathBinding` plus matching arc-length-timed `motionPathProgress`
 * keyframes so prior position authoring is upgraded without data loss.
 */
export function createMotionPathFromXYTracks(
  clip: AnimationClip,
  node: DesignNode,
): {
  binding: MotionPathBinding;
  progressKeyframes?: AnimationKeyframe[];
  convertedFromXY: boolean;
} {
  const waypoints = collectDistinctXYWaypoints(clip, node);
  if (waypoints.length < 2) {
    return {
      binding: createDefaultMotionPathForNode(node),
      convertedFromXY: false,
    };
  }

  const n = waypoints.length;
  const points: VectorAnchorPoint[] = waypoints.map((wp, idx) => {
    const prev = waypoints[Math.max(0, idx - 1)];
    const next = waypoints[Math.min(n - 1, idx + 1)];
    if (n === 2) {
      // Gentle smooth handles along the segment for immediate editable Bézier curves
      const dx = next.cx - prev.cx;
      const dy = next.cy - prev.cy;
      return {
        id: createMotionId('mppt'),
        x: wp.cx,
        y: wp.cy,
        pointType: 'smooth',
        ...(idx === 0
          ? { handleOut: { x: roundTo2(wp.cx + dx * 0.33), y: roundTo2(wp.cy + dy * 0.33) } }
          : { handleIn: { x: roundTo2(wp.cx - dx * 0.33), y: roundTo2(wp.cy - dy * 0.33) } }),
      };
    }

    // Catmull-Rom tangents (tension = 0.22) for natural smooth curves across 3+ waypoints
    const tx = (next.cx - prev.cx) * 0.22;
    const ty = (next.cy - prev.cy) * 0.22;
    return {
      id: createMotionId('mppt'),
      x: wp.cx,
      y: wp.cy,
      pointType: idx === 0 || idx === n - 1 ? 'corner' : 'smooth',
      ...(idx > 0
        ? { handleIn: { x: roundTo2(wp.cx - tx), y: roundTo2(wp.cy - ty) } }
        : {}),
      ...(idx < n - 1
        ? { handleOut: { x: roundTo2(wp.cx + tx), y: roundTo2(wp.cy + ty) } }
        : {}),
    };
  });

  // Compute cumulative chord-length progress % for each waypoint timestamp
  const cumDist: number[] = [0];
  let totalDist = 0;
  for (let i = 1; i < n; i += 1) {
    totalDist += Math.hypot(waypoints[i].cx - waypoints[i - 1].cx, waypoints[i].cy - waypoints[i - 1].cy);
    cumDist.push(totalDist);
  }
  const progressKeyframes: AnimationKeyframe[] = waypoints.map((wp, idx) => ({
    id: createMotionId('kf'),
    timeMs: clamp(wp.timeMs, 0, clip.durationMs),
    value: totalDist > 0 ? roundTo2((cumDist[idx] / totalDist) * 100) : roundTo2((idx / (n - 1)) * 100),
    easing: idx === 0 ? 'linear' : wp.easing,
  }));

  const binding: MotionPathBinding = {
    id: createMotionId('mpath'),
    targetNodeId: node.id,
    points,
    closed: false,
    autoOrient: false,
    orientOffsetDeg: 0,
    reverse: false,
    constantSpeed: true,
    startPct: 0,
    endPct: 100,
    offsetPx: 0,
    loopMode: 'none',
    visible: true,
  };

  return {
    binding,
    progressKeyframes,
    convertedFromXY: true,
  };
}

/**
 * Removes a node's `MotionPathBinding` (and optionally its `motionPathProgress` track).
 */
export function removeMotionPathFromClip(
  clip: AnimationClip,
  targetNodeId: string,
  options?: { removeProgressTrack?: boolean },
): AnimationClip {
  const nextMotionPaths = (clip.motionPaths ?? []).filter(
    (mp) => mp.targetNodeId !== targetNodeId,
  );
  const nextTracks = options?.removeProgressTrack !== false
    ? clip.tracks.filter(
        (t) =>
          !(
            t.targetNodeId === targetNodeId &&
            (t.property === 'motionPathProgress' ||
              t.property === 'motionPathStart' ||
              t.property === 'motionPathEnd' ||
              t.property === 'motionPathOffset')
          ),
      )
    : clip.tracks;

  return {
    ...clip,
    tracks: nextTracks,
    motionPaths: nextMotionPaths.length > 0 ? nextMotionPaths : undefined,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Multi-object Motion Path authoring with automatic sequential staggering.
 * Attaches/updates Motion Path bindings for all `nodes` (sharing `sourceBinding`
 * trajectory if supplied, or preserving each node's existing path / creating one)
 * and staggers each node's `motionPathProgress` keyframes by `idx * staggerMs`.
 */
export function applyStaggeredMotionPathInClip(
  clip: AnimationClip,
  nodes: readonly DesignNode[],
  options: {
    sourceBinding?: MotionPathBinding;
    staggerMs: number;
    order?: 'selection' | 'reverse';
    travelDurationMs?: number;
    docWidth?: number;
    docHeight?: number;
    preserveExistingPath?: boolean;
  },
): AnimationClip {
  if (nodes.length === 0) return clip;
  const ordered = options.order === 'reverse' ? [...nodes].reverse() : [...nodes];
  const staggerMs = clamp(Math.round(options.staggerMs), 0, 10_000);
  const totalStagger = Math.max(0, (ordered.length - 1) * staggerMs);
  const travelMs = clamp(
    Math.round(options.travelDurationMs ?? Math.max(400, clip.durationMs - totalStagger)),
    200,
    60_000,
  );
  const requiredDuration = clamp(totalStagger + travelMs, clip.durationMs, 60_000);

  let working: AnimationClip =
    requiredDuration > clip.durationMs
      ? { ...clip, durationMs: requiredDuration }
      : { ...clip };

  const existingByNode = new Map<string, MotionPathBinding>(
    (working.motionPaths ?? []).map((mp) => [mp.targetNodeId, mp]),
  );

  for (let idx = 0; idx < ordered.length; idx += 1) {
    const node = ordered[idx];
    const existing = existingByNode.get(node.id);
    let binding: MotionPathBinding;
    if (options.preserveExistingPath && existing) {
      binding = existing;
    } else if (options.sourceBinding) {
      binding = {
        ...options.sourceBinding,
        id: existing?.id ?? `mpath-${node.id}-${Date.now().toString(36)}-${idx}`,
        targetNodeId: node.id,
        points: cloneVectorAnchorPoints(options.sourceBinding.points),
        ...(options.sourceBinding.pathKeyframes
          ? {
              pathKeyframes: options.sourceBinding.pathKeyframes.map((pkf, kIdx) => ({
                ...pkf,
                id: `mpkf-${node.id}-${kIdx}-${Date.now().toString(36)}`,
                points: cloneVectorAnchorPoints(pkf.points),
              })),
            }
          : {}),
      };
    } else if (existing) {
      binding = existing;
    } else {
      binding = createDefaultMotionPathForNode(
        node,
        options.docWidth ?? 1280,
        options.docHeight ?? 720,
      );
    }

    working = upsertMotionPathInClip(working, binding, { ensureProgressTrack: false });

    const startTime = Math.min(working.durationMs, idx * staggerMs);
    const endTime = Math.min(working.durationMs, startTime + travelMs);
    const progressKfs: AnimationKeyframe[] = [
      ...(startTime > 0
        ? [{ id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' as const }]
        : []),
      { id: createMotionId('kf'), timeMs: startTime, value: 0, easing: 'linear' },
      { id: createMotionId('kf'), timeMs: Math.max(startTime + 50, endTime), value: 100, easing: 'ease-in-out' },
    ];
    const filteredTracks = working.tracks.filter(
      (t) => !(t.targetNodeId === node.id && t.property === 'motionPathProgress'),
    );
    working = {
      ...working,
      tracks: [
        ...filteredTracks,
        {
          id: createMotionId('track'),
          targetNodeId: node.id,
          property: 'motionPathProgress',
          keyframes: sortKeyframes(progressKfs),
        },
      ],
    };
  }

  return {
    ...working,
    updatedAt: new Date().toISOString(),
  };
}
