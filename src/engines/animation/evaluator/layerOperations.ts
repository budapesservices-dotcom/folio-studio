import type {
  AnimationClip,
  AnimationEasing,
  AnimationKeyframe,
  AnimationTrack,
  MotionPathBinding,
} from '../../../core/document/types';
import { cloneVectorAnchorPoints } from '../../../core/document/pathStudio';
import { clamp } from './math';
import { sortKeyframes } from './interpolation';

export interface GroupedAnimationLayer {
  readonly targetNodeId: string;
  readonly tracks: readonly AnimationTrack[];
  readonly keyframeTimes: readonly number[];
  readonly motionPath?: MotionPathBinding;
}

/**
 * Groups flat AnimationTracks by `targetNodeId` in stable order so the Motion
 * Timeline can render one clean master row per animated object with expandable
 * per-property sub-tracks and Motion Path shape keyframes.
 */
export function groupClipTracksByNode(clip: AnimationClip): GroupedAnimationLayer[] {
  const map = new Map<string, AnimationTrack[]>();
  const motionPathByNodeId = new Map<string, MotionPathBinding>();
  for (const track of clip.tracks) {
    const existing = map.get(track.targetNodeId);
    if (existing) {
      existing.push(track);
    } else {
      map.set(track.targetNodeId, [track]);
    }
  }
  for (const mp of clip.motionPaths ?? []) {
    motionPathByNodeId.set(mp.targetNodeId, mp);
    if (!map.has(mp.targetNodeId)) {
      map.set(mp.targetNodeId, []);
    }
  }

  const groups: GroupedAnimationLayer[] = [];
  for (const [targetNodeId, tracks] of map.entries()) {
    const motionPath = motionPathByNodeId.get(targetNodeId);
    const timeSet = new Set<number>();
    for (const track of tracks) {
      for (const kf of track.keyframes) {
        timeSet.add(Math.round(kf.timeMs));
      }
    }
    if (motionPath?.pathKeyframes) {
      for (const pkf of motionPath.pathKeyframes) {
        timeSet.add(Math.round(pkf.timeMs));
      }
    }
    groups.push({
      targetNodeId,
      tracks,
      keyframeTimes: [...timeSet].sort((a, b) => a - b),
      ...(motionPath ? { motionPath } : {}),
    });
  }
  return groups;
}

/**
 * Moves all keyframes belonging to `targetNodeId` at `fromTimeMs` together to `toTimeMs`
 * (including any Motion Path shape keyframes at that timestamp).
 */
export function moveLayerKeyframesInClip(
  clip: AnimationClip,
  targetNodeId: string,
  fromTimeMs: number,
  toTimeMs: number,
): AnimationClip {
  const clampedTo = clamp(Math.round(toTimeMs), 0, clip.durationMs);
  const roundedFrom = Math.round(fromTimeMs);
  if (clampedTo === roundedFrom) return clip;

  const nextMotionPaths = clip.motionPaths?.map((mp) => {
    if (mp.targetNodeId !== targetNodeId || !mp.pathKeyframes || mp.pathKeyframes.length === 0) {
      return mp;
    }
    const moved = mp.pathKeyframes.map((pkf) =>
      Math.abs(pkf.timeMs - roundedFrom) <= 1 ? { ...pkf, timeMs: clampedTo } : pkf,
    );
    const sorted = [...moved].sort((a, b) => a.timeMs - b.timeMs);
    const deduped: typeof sorted = [];
    for (const pkf of sorted) {
      const last = deduped[deduped.length - 1];
      if (last && Math.abs(last.timeMs - pkf.timeMs) <= 1) {
        deduped[deduped.length - 1] = pkf;
      } else {
        deduped.push(pkf);
      }
    }
    return {
      ...mp,
      points: deduped[0] ? cloneVectorAnchorPoints(deduped[0].points) : mp.points,
      pathKeyframes: deduped,
    };
  });

  return {
    ...clip,
    tracks: clip.tracks.map((track) => {
      if (track.targetNodeId !== targetNodeId) return track;
      const moved = track.keyframes.map((kf) =>
        Math.abs(kf.timeMs - roundedFrom) <= 1 ? { ...kf, timeMs: clampedTo } : kf,
      );
      // Deduplicate if dragged directly onto an existing keyframe timestamp
      const deduped: AnimationKeyframe[] = [];
      for (const kf of sortKeyframes(moved)) {
        const last = deduped[deduped.length - 1];
        if (last && Math.abs(last.timeMs - kf.timeMs) <= 1) {
          deduped[deduped.length - 1] = kf;
        } else {
          deduped.push(kf);
        }
      }
      return { ...track, keyframes: deduped };
    }),
    ...(nextMotionPaths ? { motionPaths: nextMotionPaths } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Deletes every keyframe at `timeMs` across all tracks (and Motion Path shape keyframes)
 * for `targetNodeId`.
 */
export function deleteLayerKeyframesAtTimeInClip(
  clip: AnimationClip,
  targetNodeId: string,
  timeMs: number,
): AnimationClip {
  const roundedTime = Math.round(timeMs);
  const nextMotionPaths = clip.motionPaths?.map((mp) => {
    if (mp.targetNodeId !== targetNodeId || !mp.pathKeyframes || mp.pathKeyframes.length === 0) {
      return mp;
    }
    const remaining = mp.pathKeyframes.filter((pkf) => Math.abs(pkf.timeMs - roundedTime) > 1);
    if (remaining.length === 0) {
      const next = { ...mp };
      delete next.pathKeyframes;
      return next;
    }
    return {
      ...mp,
      points: cloneVectorAnchorPoints(remaining[0].points),
      pathKeyframes: remaining,
    };
  });

  return {
    ...clip,
    tracks: clip.tracks.map((track) => {
      if (track.targetNodeId !== targetNodeId) return track;
      return {
        ...track,
        keyframes: track.keyframes.filter((kf) => Math.abs(kf.timeMs - roundedTime) > 1),
      };
    }),
    ...(nextMotionPaths ? { motionPaths: nextMotionPaths } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Removes all animation tracks belonging to `targetNodeId` from the clip.
 */
export function removeLayerTracksFromClip(clip: AnimationClip, targetNodeId: string): AnimationClip {
  const nextMotionPaths = clip.motionPaths
    ? clip.motionPaths.filter((mp) => mp.targetNodeId !== targetNodeId)
    : undefined;
  return {
    ...clip,
    tracks: clip.tracks.filter((track) => track.targetNodeId !== targetNodeId),
    ...(nextMotionPaths && nextMotionPaths.length > 0 ? { motionPaths: nextMotionPaths } : { motionPaths: undefined }),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Updates the easing curve of all keyframes at `timeMs` across all tracks for `targetNodeId`.
 */
export function updateLayerKeyframesEasingInClip(
  clip: AnimationClip,
  targetNodeId: string,
  timeMs: number,
  easing: AnimationEasing,
): AnimationClip {
  const roundedTime = Math.round(timeMs);
  return {
    ...clip,
    tracks: clip.tracks.map((track) => {
      if (track.targetNodeId !== targetNodeId) return track;
      return {
        ...track,
        keyframes: track.keyframes.map((kf) =>
          Math.abs(kf.timeMs - roundedTime) <= 1 ? { ...kf, easing } : kf,
        ),
      };
    }),
    updatedAt: new Date().toISOString(),
  };
}
