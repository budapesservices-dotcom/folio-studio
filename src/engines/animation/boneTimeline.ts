import type {
  AnimationClip,
  AnimationEasing,
  BoneAnimationTrack,
  BonePose,
  BonePoseKeyframe,
  DocumentRigPoseInput,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import { resolveClipSampleTimeMs } from './clipResolver';
import { evaluateEasing } from './easing';

const KEYFRAME_MATCH_TOLERANCE_MS = 16;

let boneAnimSeq = 1;

function createBoneAnimId(prefix: 'btrk' | 'bkf'): string {
  const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8);
  return `${prefix}-${rand ?? `${Date.now().toString(36)}-${boneAnimSeq++}`}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function roundTo3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Sanitizes a `BonePose` snapshot so only finite, valid pose deltas are stored
 * in keyframes. Never mutates the input object or any `RigBone.restPose`.
 */
export function sanitizeBonePoseSnapshot(pose: BonePose | undefined): BonePose {
  if (!pose) return {};
  const clean: BonePose = {};
  if (typeof pose.rotationDeg === 'number' && Number.isFinite(pose.rotationDeg)) {
    clean.rotationDeg = roundTo3(clamp(pose.rotationDeg, -36000, 36000));
  }
  if (typeof pose.translateX === 'number' && Number.isFinite(pose.translateX)) {
    clean.translateX = roundTo3(clamp(pose.translateX, -100000, 100000));
  }
  if (typeof pose.translateY === 'number' && Number.isFinite(pose.translateY)) {
    clean.translateY = roundTo3(clamp(pose.translateY, -100000, 100000));
  }
  if (typeof pose.slide === 'number' && Number.isFinite(pose.slide)) {
    clean.slide = roundTo3(clamp(pose.slide, -100000, 100000));
  }
  if (typeof pose.stretch === 'number' && Number.isFinite(pose.stretch) && pose.stretch > 0) {
    clean.stretch = roundTo3(clamp(pose.stretch, 0.05, 20));
  }
  if (typeof pose.squashStrength === 'number' && Number.isFinite(pose.squashStrength)) {
    clean.squashStrength = roundTo3(clamp(pose.squashStrength, 0, 2));
  }
  return clean;
}

export function sortBoneKeyframes(keyframes: readonly BonePoseKeyframe[]): BonePoseKeyframe[] {
  return [...keyframes].sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Interpolates two `BonePose` snapshots with eased progress `easedT`.
 * Channels absent on one side default cleanly to their rest neutral value
 * (`0` for rotation/translate/slide, `1` for stretch/squashStrength).
 */
export function interpolateBonePoses(
  from: BonePose,
  to: BonePose,
  easedT: number,
): BonePose {
  const result: BonePose = {};
  const lerp = (a: number, b: number) => roundTo3(a + (b - a) * easedT);

  if (from.rotationDeg !== undefined || to.rotationDeg !== undefined) {
    result.rotationDeg = lerp(from.rotationDeg ?? 0, to.rotationDeg ?? 0);
  }
  if (from.translateX !== undefined || to.translateX !== undefined) {
    result.translateX = lerp(from.translateX ?? 0, to.translateX ?? 0);
  }
  if (from.translateY !== undefined || to.translateY !== undefined) {
    result.translateY = lerp(from.translateY ?? 0, to.translateY ?? 0);
  }
  if (from.slide !== undefined || to.slide !== undefined) {
    result.slide = lerp(from.slide ?? 0, to.slide ?? 0);
  }
  if (from.stretch !== undefined || to.stretch !== undefined) {
    const interpolated = lerp(from.stretch ?? 1, to.stretch ?? 1);
    result.stretch = Math.max(0.05, interpolated);
  }
  if (from.squashStrength !== undefined || to.squashStrength !== undefined) {
    result.squashStrength = clamp(lerp(from.squashStrength ?? 1, to.squashStrength ?? 1), 0, 2);
  }

  return result;
}

/**
 * Evaluates a single `BoneAnimationTrack` at `timeMs` (local clip time).
 * Returns `null` when the track has no keyframes.
 */
export function evaluateBoneTrackAtTime(
  track: BoneAnimationTrack,
  timeMs: number,
): BonePose | null {
  const keyframes = track.keyframes;
  if (!keyframes || keyframes.length === 0) return null;
  if (keyframes.length === 1) {
    return { ...keyframes[0].pose };
  }

  // Ensure monotonic order even if caller passed unsorted keyframes
  let ordered = keyframes;
  for (let i = 1; i < keyframes.length; i += 1) {
    if (keyframes[i].timeMs < keyframes[i - 1].timeMs) {
      ordered = sortBoneKeyframes(keyframes);
      break;
    }
  }

  if (timeMs <= ordered[0].timeMs) {
    return { ...ordered[0].pose };
  }
  const last = ordered[ordered.length - 1];
  if (timeMs >= last.timeMs) {
    return { ...last.pose };
  }

  for (let i = 0; i < ordered.length - 1; i += 1) {
    const prev = ordered[i];
    const next = ordered[i + 1];
    if (timeMs >= prev.timeMs && timeMs <= next.timeMs) {
      const span = next.timeMs - prev.timeMs;
      if (span <= 0) {
        return { ...next.pose };
      }
      const rawT = clamp((timeMs - prev.timeMs) / span, 0, 1);
      const easedT = evaluateEasing(next.easing, rawT);
      return interpolateBonePoses(prev.pose, next.pose, easedT);
    }
  }

  return { ...last.pose };
}

export interface EvaluateRigPosesOptions {
  /** When true, clamps `timeMs` into `[0, durationMs]` without modulo wrapping even if `clip.loop` is true. */
  readonly exactTime?: boolean;
}

/**
 * Evaluates all `rigTracks` inside a single `AnimationClip` at `timeMs`.
 * Returns a `DocumentRigPoseInput` map (`rigId -> boneId -> BonePose`).
 */
export function evaluateClipRigPosesAtTime(
  clip: AnimationClip,
  timeMs: number,
  options: EvaluateRigPosesOptions = {},
): DocumentRigPoseInput {
  const rigTracks = clip.rigTracks;
  if (!rigTracks || rigTracks.length === 0) return {};

  const sampleTimeMs = options.exactTime
    ? clamp(timeMs, 0, Math.max(1, clip.durationMs))
    : resolveClipSampleTimeMs(clip.durationMs, timeMs, clip.loop);

  const output: DocumentRigPoseInput = {};
  for (let i = 0; i < rigTracks.length; i += 1) {
    const track = rigTracks[i];
    const pose = evaluateBoneTrackAtTime(track, sampleTimeMs);
    if (!pose) continue;
    if (!output[track.rigId]) {
      output[track.rigId] = {};
    }
    output[track.rigId][track.boneId] = pose;
  }
  return output;
}

/**
 * Evaluates `rigTracks` across an ordered array of `AnimationClip`s at `timeMs`.
 * Later clips override earlier clips per `(rigId, boneId)`.
 */
export function evaluateClipsRigPosesAtTime(
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  options: EvaluateRigPosesOptions = {},
): DocumentRigPoseInput {
  if (!clips || clips.length === 0) return {};
  let merged: DocumentRigPoseInput = {};
  let hasAny = false;
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    if (!clip.rigTracks || clip.rigTracks.length === 0) continue;
    const clipPoses = evaluateClipRigPosesAtTime(clip, timeMs, options);
    const rigIds = Object.keys(clipPoses);
    if (rigIds.length === 0) continue;
    if (!hasAny) {
      merged = clipPoses;
      hasAny = true;
    } else {
      merged = mergeRigPoseInputs(merged, clipPoses);
    }
  }
  return merged;
}

/**
 * Merges two `DocumentRigPoseInput` maps cleanly without mutating either input.
 * Channels present in `overridePoses` take precedence over `basePoses` per bone.
 */
export function mergeRigPoseInputs(
  basePoses: Readonly<DocumentRigPoseInput> | undefined,
  overridePoses: Readonly<DocumentRigPoseInput> | undefined,
): DocumentRigPoseInput {
  const hasBase = Boolean(basePoses && Object.keys(basePoses).length > 0);
  const hasOverride = Boolean(overridePoses && Object.keys(overridePoses).length > 0);
  if (!hasBase && !hasOverride) return {};
  if (!hasBase) {
    const copy: DocumentRigPoseInput = {};
    for (const [rigId, rigMap] of Object.entries(overridePoses!)) {
      const nextRigMap: RigPoseMap = {};
      for (const [boneId, pose] of Object.entries(rigMap)) {
        nextRigMap[boneId] = { ...pose };
      }
      copy[rigId] = nextRigMap;
    }
    return copy;
  }
  if (!hasOverride) {
    const copy: DocumentRigPoseInput = {};
    for (const [rigId, rigMap] of Object.entries(basePoses!)) {
      const nextRigMap: RigPoseMap = {};
      for (const [boneId, pose] of Object.entries(rigMap)) {
        nextRigMap[boneId] = { ...pose };
      }
      copy[rigId] = nextRigMap;
    }
    return copy;
  }

  const result: DocumentRigPoseInput = {};
  for (const [rigId, rigMap] of Object.entries(basePoses!)) {
    const nextRigMap: RigPoseMap = {};
    for (const [boneId, pose] of Object.entries(rigMap)) {
      nextRigMap[boneId] = { ...pose };
    }
    result[rigId] = nextRigMap;
  }
  for (const [rigId, rigMap] of Object.entries(overridePoses!)) {
    const targetRigMap = result[rigId] ?? (result[rigId] = {});
    for (const [boneId, pose] of Object.entries(rigMap)) {
      targetRigMap[boneId] = {
        ...(targetRigMap[boneId] ?? {}),
        ...pose,
      };
    }
  }
  return result;
}

/**
 * Ensures a `BoneAnimationTrack` exists for `(rigId, boneId)` inside `clip`.
 */
export function addBoneTrackToClip(
  clip: AnimationClip,
  rigId: string,
  boneId: string,
): { clip: AnimationClip; trackId: string } {
  const currentTracks = clip.rigTracks ?? [];
  const existing = currentTracks.find((t) => t.rigId === rigId && t.boneId === boneId);
  if (existing) {
    return { clip, trackId: existing.id };
  }
  const newTrack: BoneAnimationTrack = {
    id: createBoneAnimId('btrk'),
    rigId,
    boneId,
    keyframes: [],
  };
  return {
    clip: {
      ...clip,
      rigTracks: [...currentTracks, newTrack],
      updatedAt: new Date().toISOString(),
    },
    trackId: newTrack.id,
  };
}

/**
 * Records or updates a `BonePoseKeyframe` for `(rigId, boneId)` at `timeMs`.
 * Matches an existing keyframe within `KEYFRAME_MATCH_TOLERANCE_MS` (16ms) to prevent duplicates.
 * Never alters `RigBone.restPose`.
 */
export function upsertBoneKeyframeInClip(
  clip: AnimationClip,
  rigId: string,
  boneId: string,
  timeMs: number,
  pose: BonePose,
  options: { easing?: AnimationEasing; keyframeId?: string } = {},
): { clip: AnimationClip; trackId: string; keyframeId: string } {
  const clampedTime = Math.round(clamp(timeMs, 0, clip.durationMs));
  const sanitizedPose = sanitizeBonePoseSnapshot(pose);
  const easing: AnimationEasing = options.easing ?? 'ease-in-out';

  const currentTracks = clip.rigTracks ?? [];
  const existingTrack = currentTracks.find((t) => t.rigId === rigId && t.boneId === boneId);

  if (!existingTrack) {
    const keyframeId = options.keyframeId ?? createBoneAnimId('bkf');
    const newTrack: BoneAnimationTrack = {
      id: createBoneAnimId('btrk'),
      rigId,
      boneId,
      keyframes: [
        {
          id: keyframeId,
          timeMs: clampedTime,
          pose: sanitizedPose,
          easing,
        },
      ],
    };
    return {
      clip: {
        ...clip,
        rigTracks: [...currentTracks, newTrack],
        updatedAt: new Date().toISOString(),
      },
      trackId: newTrack.id,
      keyframeId,
    };
  }

  const matchedIndex = existingTrack.keyframes.findIndex(
    (kf) => Math.abs(kf.timeMs - clampedTime) <= KEYFRAME_MATCH_TOLERANCE_MS,
  );
  let keyframeId: string;
  let nextKeyframes: BonePoseKeyframe[];

  if (matchedIndex >= 0) {
    const existingKf = existingTrack.keyframes[matchedIndex];
    keyframeId = existingKf.id;
    nextKeyframes = existingTrack.keyframes.map((kf, idx) =>
      idx === matchedIndex
        ? {
            ...kf,
            timeMs: clampedTime,
            pose: sanitizedPose,
            easing: options.easing ?? kf.easing,
          }
        : kf,
    );
  } else {
    keyframeId = options.keyframeId ?? createBoneAnimId('bkf');
    nextKeyframes = sortBoneKeyframes([
      ...existingTrack.keyframes,
      {
        id: keyframeId,
        timeMs: clampedTime,
        pose: sanitizedPose,
        easing,
      },
    ]);
  }

  const nextTracks = currentTracks.map((t) =>
    t.id === existingTrack.id ? { ...t, keyframes: sortBoneKeyframes(nextKeyframes) } : t,
  );

  return {
    clip: {
      ...clip,
      rigTracks: nextTracks,
      updatedAt: new Date().toISOString(),
    },
    trackId: existingTrack.id,
    keyframeId,
  };
}

/**
 * Records keyframes at `timeMs` for every bone in `rig` that has a pose in `poseMap`
 * (or every bone in `boneIds` when explicitly provided).
 */
export function recordRigPoseSnapshotInClip(
  clip: AnimationClip,
  rig: RigDefinition,
  poseMap: Readonly<RigPoseMap> | undefined,
  timeMs: number,
  options: { boneIds?: readonly string[]; easing?: AnimationEasing } = {},
): { clip: AnimationClip; recordedCount: number } {
  const validBoneIds = new Set(rig.bones.map((b) => b.id));
  const targetBoneIds =
    options.boneIds && options.boneIds.length > 0
      ? options.boneIds.filter((id) => validBoneIds.has(id))
      : rig.bones.map((b) => b.id);

  let workingClip = clip;
  let recordedCount = 0;

  for (const boneId of targetBoneIds) {
    const pose = poseMap?.[boneId] ?? {};
    const res = upsertBoneKeyframeInClip(workingClip, rig.id, boneId, timeMs, pose, {
      easing: options.easing,
    });
    workingClip = res.clip;
    recordedCount += 1;
  }

  return { clip: workingClip, recordedCount };
}

/**
 * Updates a `BonePoseKeyframe`'s `timeMs`, `pose`, or `easing`.
 */
export function updateBoneKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  patch: Partial<Pick<BonePoseKeyframe, 'timeMs' | 'pose' | 'easing'>>,
): AnimationClip {
  const currentTracks = clip.rigTracks ?? [];
  let changed = false;

  const nextTracks = currentTracks.map((track) => {
    if (track.id !== trackId) return track;
    const nextKeyframes = sortBoneKeyframes(
      track.keyframes.map((kf) => {
        if (kf.id !== keyframeId) return kf;
        changed = true;
        return {
          ...kf,
          timeMs:
            patch.timeMs !== undefined
              ? Math.round(clamp(patch.timeMs, 0, clip.durationMs))
              : kf.timeMs,
          pose:
            patch.pose !== undefined
              ? sanitizeBonePoseSnapshot(patch.pose)
              : kf.pose,
          easing: patch.easing ?? kf.easing,
        };
      }),
    );
    return { ...track, keyframes: nextKeyframes };
  });

  if (!changed) return clip;
  return {
    ...clip,
    rigTracks: nextTracks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Convenience helper for dragging/moving a bone keyframe to `nextTimeMs`.
 */
export function moveBoneKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  nextTimeMs: number,
): AnimationClip {
  return updateBoneKeyframeInClip(clip, trackId, keyframeId, {
    timeMs: Math.round(clamp(nextTimeMs, 0, clip.durationMs)),
  });
}

/**
 * Deletes a single `BonePoseKeyframe` from a bone track.
 * Optionally prunes the track if it becomes empty (default `false` so explicit tracks remain visible).
 */
export function deleteBoneKeyframeFromClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  options: { pruneEmptyTrack?: boolean } = {},
): AnimationClip {
  const currentTracks = clip.rigTracks ?? [];
  let changed = false;

  const nextTracks: BoneAnimationTrack[] = [];
  for (const track of currentTracks) {
    if (track.id !== trackId) {
      nextTracks.push(track);
      continue;
    }
    const filtered = track.keyframes.filter((kf) => kf.id !== keyframeId);
    if (filtered.length !== track.keyframes.length) {
      changed = true;
    }
    if (filtered.length > 0 || !options.pruneEmptyTrack) {
      nextTracks.push({ ...track, keyframes: filtered });
    }
  }

  if (!changed) return clip;
  const nextClip: AnimationClip = {
    ...clip,
    updatedAt: new Date().toISOString(),
  };
  if (nextTracks.length > 0) {
    nextClip.rigTracks = nextTracks;
  } else {
    delete nextClip.rigTracks;
  }
  return nextClip;
}

/**
 * Removes an entire `BoneAnimationTrack` from `clip`.
 */
export function removeBoneTrackFromClip(clip: AnimationClip, trackId: string): AnimationClip {
  const currentTracks = clip.rigTracks ?? [];
  const nextTracks = currentTracks.filter((t) => t.id !== trackId);
  if (nextTracks.length === currentTracks.length) return clip;
  const nextClip: AnimationClip = {
    ...clip,
    updatedAt: new Date().toISOString(),
  };
  if (nextTracks.length > 0) {
    nextClip.rigTracks = nextTracks;
  } else {
    delete nextClip.rigTracks;
  }
  return nextClip;
}

/**
 * Clamps all bone keyframes inside `rigTracks` into `[0, nextDurationMs]`
 * when clip duration shrinks.
 */
export function clampRigTracksToDuration(
  rigTracks: readonly BoneAnimationTrack[] | undefined,
  nextDurationMs: number,
): BoneAnimationTrack[] | undefined {
  if (!rigTracks || rigTracks.length === 0) return undefined;
  return rigTracks.map((track) => ({
    ...track,
    keyframes: sortBoneKeyframes(
      track.keyframes.map((kf) => ({
        ...kf,
        timeMs: Math.round(clamp(kf.timeMs, 0, nextDurationMs)),
      })),
    ),
  }));
}

/**
 * Removes all bone animation tracks targeting a deleted `rigId` from a list of clips.
 */
export function cleanupRigTracksForDeletedRig(
  clips: readonly AnimationClip[] | undefined,
  rigId: string,
): AnimationClip[] | undefined {
  if (!clips || clips.length === 0) return undefined;
  let anyChanged = false;
  const nextClips = clips.map((clip) => {
    if (!clip.rigTracks || clip.rigTracks.length === 0) return clip;
    const filtered = clip.rigTracks.filter((track) => track.rigId !== rigId);
    if (filtered.length === clip.rigTracks.length) return clip;
    anyChanged = true;
    const nextClip: AnimationClip = { ...clip, updatedAt: new Date().toISOString() };
    if (filtered.length > 0) {
      nextClip.rigTracks = filtered;
    } else {
      delete nextClip.rigTracks;
    }
    return nextClip;
  });
  return anyChanged ? nextClips : undefined;
}

/**
 * Removes bone animation tracks referencing bones that no longer exist in `rig`.
 */
export function cleanupRigTracksForDeletedBones(
  clips: readonly AnimationClip[] | undefined,
  rig: RigDefinition,
): AnimationClip[] | undefined {
  if (!clips || clips.length === 0) return undefined;
  const validBoneIds = new Set(rig.bones.map((b) => b.id));
  let anyChanged = false;
  const nextClips = clips.map((clip) => {
    if (!clip.rigTracks || clip.rigTracks.length === 0) return clip;
    const filtered = clip.rigTracks.filter(
      (track) => track.rigId !== rig.id || validBoneIds.has(track.boneId),
    );
    if (filtered.length === clip.rigTracks.length) return clip;
    anyChanged = true;
    const nextClip: AnimationClip = { ...clip, updatedAt: new Date().toISOString() };
    if (filtered.length > 0) {
      nextClip.rigTracks = filtered;
    } else {
      delete nextClip.rigTracks;
    }
    return nextClip;
  });
  return anyChanged ? nextClips : undefined;
}

/**
 * Counts total bone tracks and keyframes across a clip (optionally filtered to a `rigId`).
 */
export function countClipBoneKeyframes(
  clip: AnimationClip | null | undefined,
  rigId?: string,
): { trackCount: number; keyframeCount: number } {
  if (!clip?.rigTracks || clip.rigTracks.length === 0) {
    return { trackCount: 0, keyframeCount: 0 };
  }
  let trackCount = 0;
  let keyframeCount = 0;
  for (const track of clip.rigTracks) {
    if (rigId && track.rigId !== rigId) continue;
    trackCount += 1;
    keyframeCount += track.keyframes.length;
  }
  return { trackCount, keyframeCount };
}
