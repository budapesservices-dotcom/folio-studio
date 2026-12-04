import type {
  AnimatableProperty,
  AnimationClip,
  AnimationEasing,
  AnimationKeyframe,
  AnimationTrack,
  DesignNode,
  MotionPathBinding,
} from '../../../core/document/types';
import {
  clampBoneTracksToDuration,
  normalizeClipDurationMs,
} from '../boneAnimation';
import { clamp, createMotionId, roundTo2 } from './math';
import { isPropertyLockedByMotionPath, sortKeyframes } from './interpolation';
import { getDefaultNodePropertyValue } from './properties';

export function createAnimationClip(args: {
  id?: string;
  name: string;
  pageId: string;
  durationMs?: number;
  loop?: boolean;
  autoplay?: boolean;
  tracks?: AnimationTrack[];
  motionPaths?: MotionPathBinding[];
}): AnimationClip {
  const now = new Date().toISOString();
  return {
    id: args.id ?? createMotionId('clip'),
    name: args.name.trim() || 'Untitled Motion',
    pageId: args.pageId,
    durationMs: normalizeClipDurationMs(args.durationMs ?? 1200),
    loop: args.loop ?? false,
    autoplay: args.autoplay ?? false,
    tracks: args.tracks ?? [],
    ...(args.motionPaths && args.motionPaths.length > 0 ? { motionPaths: args.motionPaths } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

export function updateClipSettings(
  clip: AnimationClip,
  patch: Partial<Pick<AnimationClip, 'name' | 'durationMs' | 'loop' | 'autoplay'>>,
): AnimationClip {
  const nextDuration = normalizeClipDurationMs(
    patch.durationMs !== undefined ? patch.durationMs : clip.durationMs,
  );
  const needsClamp = nextDuration < clip.durationMs || nextDuration !== clip.durationMs;

  const clampedTracks = needsClamp
    ? clip.tracks.map((track) => ({
        ...track,
        keyframes: sortKeyframes(
          track.keyframes.map((kf) => ({
            ...kf,
            timeMs: clamp(kf.timeMs, 0, nextDuration),
          })),
        ),
      }))
    : clip.tracks;

  const clampedMotionPaths =
    needsClamp && clip.motionPaths
      ? clip.motionPaths.map((mp) =>
          mp.pathKeyframes && mp.pathKeyframes.length > 0
            ? {
                ...mp,
                pathKeyframes: [...mp.pathKeyframes]
                  .map((pkf) => ({ ...pkf, timeMs: clamp(pkf.timeMs, 0, nextDuration) }))
                  .sort((a, b) => a.timeMs - b.timeMs),
              }
            : mp,
        )
      : clip.motionPaths;

  const clampedBoneTracks =
    needsClamp && clip.boneTracks
      ? clampBoneTracksToDuration(clip.boneTracks, nextDuration)
      : clip.boneTracks;

  return {
    ...clip,
    name: patch.name !== undefined ? (patch.name.trim() || clip.name) : clip.name,
    durationMs: nextDuration,
    loop: patch.loop ?? clip.loop,
    autoplay: patch.autoplay ?? clip.autoplay,
    tracks: clampedTracks,
    ...(clampedMotionPaths ? { motionPaths: clampedMotionPaths } : {}),
    ...(clampedBoneTracks ? { boneTracks: clampedBoneTracks } : {}),
    updatedAt: new Date().toISOString(),
  };
}

export function addTrackToClip(
  clip: AnimationClip,
  node: DesignNode,
  property: AnimatableProperty,
): { clip: AnimationClip; trackId: string } {
  if (isPropertyLockedByMotionPath(clip, node.id, property)) {
    return { clip, trackId: '' };
  }
  const existing = clip.tracks.find((t) => t.targetNodeId === node.id && t.property === property);
  if (existing) return { clip, trackId: existing.id };

  const baseValue = getDefaultNodePropertyValue(node, property);
  const startValue: number | string = property === 'opacity'
    ? 0
    : property === 'y'
      ? roundTo2(Number(baseValue) + 28)
      : property === 'scale'
        ? 0.92
        : property === 'rotation'
          ? roundTo2(Number(baseValue) - 6)
          : property === 'motionPathProgress' || property === 'trimEnd' || property === 'trimStart' || property === 'trimOffset'
            ? 0
            : baseValue;
  const endValue: number | string =
    property === 'motionPathProgress' ||
    property === 'trimEnd' ||
    property === 'trimStart' ||
    property === 'trimOffset'
      ? 100
      : baseValue;

  const trackId = createMotionId('track');
  const endTime =
    property === 'motionPathProgress' || property === 'trimOffset'
      ? clip.durationMs
      : Math.min(clip.durationMs, Math.max(200, Math.round(clip.durationMs * 0.75)));
  const endEasing: AnimationEasing =
    property === 'motionPathProgress' || property === 'trimOffset' ? 'linear' : 'ease-out';
  const newTrack: AnimationTrack = {
    id: trackId,
    targetNodeId: node.id,
    property,
    keyframes: [
      { id: createMotionId('kf'), timeMs: 0, value: startValue, easing: 'linear' },
      { id: createMotionId('kf'), timeMs: endTime, value: endValue, easing: endEasing },
    ],
  };

  return {
    trackId,
    clip: {
      ...clip,
      tracks: [...clip.tracks, newTrack],
      updatedAt: new Date().toISOString(),
    },
  };
}

export function removeTrackFromClip(clip: AnimationClip, trackId: string): AnimationClip {
  return {
    ...clip,
    tracks: clip.tracks.filter((t) => t.id !== trackId),
    updatedAt: new Date().toISOString(),
  };
}

export function upsertKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  timeMs: number,
  value: number | string,
  easing: AnimationEasing = 'ease-out',
): { clip: AnimationClip; keyframeId: string } {
  const clampedTime = clamp(Math.round(timeMs), 0, clip.durationMs);
  let targetKfId = '';
  const nextTracks = clip.tracks.map((track) => {
    if (track.id !== trackId) return track;
    const near = track.keyframes.find((kf) => Math.abs(kf.timeMs - clampedTime) <= 15);
    if (near) {
      targetKfId = near.id;
      return {
        ...track,
        keyframes: sortKeyframes(
          track.keyframes.map((kf) => (kf.id === near.id ? { ...kf, timeMs: clampedTime, value, easing } : kf)),
        ),
      };
    }
    const created: AnimationKeyframe = {
      id: createMotionId('kf'),
      timeMs: clampedTime,
      value,
      easing,
    };
    targetKfId = created.id;
    return {
      ...track,
      keyframes: sortKeyframes([...track.keyframes, created]),
    };
  });

  return {
    keyframeId: targetKfId,
    clip: {
      ...clip,
      tracks: nextTracks,
      updatedAt: new Date().toISOString(),
    },
  };
}

export function updateKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  patch: Partial<Pick<AnimationKeyframe, 'timeMs' | 'value' | 'easing'>>,
): AnimationClip {
  return {
    ...clip,
    tracks: clip.tracks.map((track) => {
      if (track.id !== trackId) return track;
      return {
        ...track,
        keyframes: sortKeyframes(
          track.keyframes.map((kf) => {
            if (kf.id !== keyframeId) return kf;
            return {
              ...kf,
              ...(patch.timeMs !== undefined ? { timeMs: clamp(Math.round(patch.timeMs), 0, clip.durationMs) } : {}),
              ...(patch.value !== undefined ? { value: patch.value } : {}),
              ...(patch.easing !== undefined ? { easing: patch.easing } : {}),
            };
          }),
        ),
      };
    }),
    updatedAt: new Date().toISOString(),
  };
}

export function deleteKeyframeFromClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
): AnimationClip {
  return {
    ...clip,
    tracks: clip.tracks.map((track) => {
      if (track.id !== trackId) return track;
      return {
        ...track,
        keyframes: track.keyframes.filter((kf) => kf.id !== keyframeId),
      };
    }),
    updatedAt: new Date().toISOString(),
  };
}
