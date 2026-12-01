import type {
  AnimationClip,
  AnimationEasing,
  BoneAnimationKeyframe,
  BoneAnimationTrack,
  BonePose,
  DocumentRigPoseInput,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import { resolveClipSampleTimeMs } from './clipResolver';
import { evaluateEasing } from './easing';

const DEFAULT_BONE_EASING: AnimationEasing = 'ease-in-out';

function clampNum(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundPoseNum(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function createBoneAnimId(prefix: string): string {
  const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8)
    ?? Math.random().toString(36).slice(2, 10);
  return `${prefix}-${rand}`;
}

/**
 * Normalizes a `BonePose` delta to finite, clean numeric values without mutating input.
 * Omits undefined channels so recorded keyframes remain minimal and deterministic.
 */
export function sanitizeBonePose(pose: Readonly<BonePose> | null | undefined): BonePose {
  if (!pose) return { rotationDeg: 0 };
  const clean: BonePose = {};
  if (typeof pose.rotationDeg === 'number' && Number.isFinite(pose.rotationDeg)) {
    clean.rotationDeg = roundPoseNum(clampNum(pose.rotationDeg, -36000, 36000));
  }
  if (typeof pose.translateX === 'number' && Number.isFinite(pose.translateX)) {
    clean.translateX = roundPoseNum(clampNum(pose.translateX, -20000, 20000));
  }
  if (typeof pose.translateY === 'number' && Number.isFinite(pose.translateY)) {
    clean.translateY = roundPoseNum(clampNum(pose.translateY, -20000, 20000));
  }
  if (typeof pose.slide === 'number' && Number.isFinite(pose.slide)) {
    clean.slide = roundPoseNum(clampNum(pose.slide, -20000, 20000));
  }
  if (typeof pose.stretch === 'number' && Number.isFinite(pose.stretch)) {
    clean.stretch = roundPoseNum(clampNum(pose.stretch, 0.05, 20));
  }
  if (typeof pose.squashStrength === 'number' && Number.isFinite(pose.squashStrength)) {
    clean.squashStrength = roundPoseNum(clampNum(pose.squashStrength, 0, 2));
  }
  // Always keep at least an explicit zero rotation so rest-pose keyframes are valid & visible.
  if (Object.keys(clean).length === 0) {
    clean.rotationDeg = 0;
  }
  return clean;
}

export function sortBoneKeyframes(
  keyframes: readonly BoneAnimationKeyframe[],
): BoneAnimationKeyframe[] {
  return [...keyframes].sort((a, b) => a.timeMs - b.timeMs);
}

/**
 * Interpolates every defined channel between two `BonePose` deltas using eased progress `t`.
 * Channels present on only one endpoint smoothly interpolate from/to their neutral identity
 * (`0` for rotation/translation/slide, `1` for stretch/squashStrength).
 */
export function interpolateBonePose(
  from: Readonly<BonePose>,
  to: Readonly<BonePose>,
  t: number,
): BonePose {
  const result: BonePose = {};
  const lerp = (a: number, b: number) => roundPoseNum(a + (b - a) * t);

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
    result.stretch = clampNum(lerp(from.stretch ?? 1, to.stretch ?? 1), 0.05, 20);
  }
  if (from.squashStrength !== undefined || to.squashStrength !== undefined) {
    result.squashStrength = clampNum(lerp(from.squashStrength ?? 1, to.squashStrength ?? 1), 0, 2);
  }
  return result;
}

/**
 * Evaluates a single `BoneAnimationTrack` at `timeMs`, returning an interpolated `BonePose`
 * or `null` if the track has no keyframes.
 */
export function evaluateBoneTrackAtTime(
  track: BoneAnimationTrack,
  timeMs: number,
): BonePose | null {
  if (!track.keyframes || track.keyframes.length === 0) return null;
  const sorted = sortBoneKeyframes(track.keyframes);
  if (sorted.length === 1 || timeMs <= sorted[0].timeMs) {
    return { ...sorted[0].pose };
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    return { ...last.pose };
  }

  for (let i = 0; i < sorted.length - 1; i += 1) {
    const prev = sorted[i];
    const next = sorted[i + 1];
    if (timeMs >= prev.timeMs && timeMs <= next.timeMs) {
      const span = next.timeMs - prev.timeMs;
      if (span <= 0) return { ...next.pose };
      const rawT = clampNum((timeMs - prev.timeMs) / span, 0, 1);
      const easedT = evaluateEasing(next.easing, rawT);
      return interpolateBonePose(prev.pose, next.pose, easedT);
    }
  }
  return { ...last.pose };
}

export interface EvaluateBoneClipsOptions {
  readonly exactTime?: boolean;
}

/**
 * Evaluates all `boneTracks` in a single `AnimationClip` at `timeMs` into a
 * `DocumentRigPoseInput` map (`rigId -> boneId -> BonePose`).
 */
export function evaluateClipBonePosesAtTime(
  clip: AnimationClip,
  timeMs: number,
  options: EvaluateBoneClipsOptions = {},
): DocumentRigPoseInput {
  if (!clip.boneTracks || clip.boneTracks.length === 0) return {};
  const sampleTimeMs = options.exactTime
    ? clampNum(timeMs, 0, Math.max(1, clip.durationMs))
    : resolveClipSampleTimeMs(clip.durationMs, timeMs, clip.loop);
  const result: DocumentRigPoseInput = {};
  for (let i = 0; i < clip.boneTracks.length; i += 1) {
    const track = clip.boneTracks[i];
    const pose = evaluateBoneTrackAtTime(track, sampleTimeMs);
    if (!pose) continue;
    if (!result[track.rigId]) {
      result[track.rigId] = {};
    }
    result[track.rigId][track.boneId] = pose;
  }
  return result;
}

/**
 * Evaluates all `boneTracks` across one or more `AnimationClip`s at `timeMs`
 * (later clips override earlier clips per `(rigId, boneId)` pair).
 */
export function evaluateClipsBonePosesAtTime(
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  options: EvaluateBoneClipsOptions = {},
): DocumentRigPoseInput {
  if (!clips || clips.length === 0) return {};
  const merged: DocumentRigPoseInput = {};
  for (let i = 0; i < clips.length; i += 1) {
    const clipPoses = evaluateClipBonePosesAtTime(clips[i], timeMs, options);
    for (const rigId in clipPoses) {
      const rigMap = clipPoses[rigId];
      if (!merged[rigId]) {
        merged[rigId] = {};
      }
      for (const boneId in rigMap) {
        merged[rigId][boneId] = {
          ...(merged[rigId][boneId] ?? {}),
          ...rigMap[boneId],
        };
      }
    }
  }
  return merged;
}

/**
 * Merges base animated bone poses (from clip keyframes) with interactive transient
 * overrides (e.g. Pose Tool live drags). Interactive overrides take precedence per bone
 * while preserving animated poses on all other bones.
 */
export function mergeDocumentRigPoses(
  base: Readonly<DocumentRigPoseInput> | undefined,
  override: Readonly<DocumentRigPoseInput> | undefined,
): DocumentRigPoseInput {
  const hasBase = Boolean(base && Object.keys(base).length > 0);
  const hasOverride = Boolean(override && Object.keys(override).length > 0);
  if (!hasBase && !hasOverride) return {};
  if (!hasOverride) return { ...(base as DocumentRigPoseInput) };
  if (!hasBase) return { ...(override as DocumentRigPoseInput) };

  const merged: DocumentRigPoseInput = {};
  for (const rigId in base) {
    const rigMap = base[rigId];
    const copy: RigPoseMap = {};
    for (const boneId in rigMap) {
      copy[boneId] = { ...rigMap[boneId] };
    }
    merged[rigId] = copy;
  }
  for (const rigId in override) {
    const rigMap = override[rigId];
    if (!merged[rigId]) {
      merged[rigId] = {};
    }
    for (const boneId in rigMap) {
      merged[rigId][boneId] = {
        ...(merged[rigId][boneId] ?? {}),
        ...rigMap[boneId],
      };
    }
  }
  return merged;
}

/**
 * Returns whether an `AnimationClip` has at least one bone track with keyframes.
 */
export function clipHasBoneKeyframes(clip: AnimationClip | null | undefined): boolean {
  return Boolean(clip?.boneTracks?.some((track) => track.keyframes.length > 0));
}

/**
 * Inserts or updates a bone pose keyframe at `timeMs` inside `clip.boneTracks`.
 * Creates the `BoneAnimationTrack` for `(rigId, boneId)` if it does not yet exist.
 * Pure & immutable — intended to be committed via Native Command Engine (`animation.update-clip`).
 */
export function upsertBoneKeyframeInClip(
  clip: AnimationClip,
  rigId: string,
  boneId: string,
  timeMs: number,
  pose: Readonly<BonePose>,
  easing: AnimationEasing = DEFAULT_BONE_EASING,
  options?: { keyframeId?: string; trackId?: string },
): { clip: AnimationClip; trackId: string; keyframeId: string } {
  const clampedTime = clampNum(Math.round(timeMs), 0, clip.durationMs);
  const cleanPose = sanitizeBonePose(pose);
  const existingTracks = clip.boneTracks ?? [];
  const trackIndex = existingTracks.findIndex(
    (track) => track.rigId === rigId && track.boneId === boneId,
  );

  let resolvedTrackId: string;
  let resolvedKeyframeId: string;
  let nextBoneTracks: BoneAnimationTrack[];

  if (trackIndex >= 0) {
    const track = existingTracks[trackIndex];
    resolvedTrackId = track.id;
    const existingKfIndex = track.keyframes.findIndex(
      (kf) => Math.abs(kf.timeMs - clampedTime) <= 1,
    );
    let nextKeyframes: BoneAnimationKeyframe[];
    if (existingKfIndex >= 0) {
      const existingKf = track.keyframes[existingKfIndex];
      resolvedKeyframeId = existingKf.id;
      nextKeyframes = track.keyframes.map((kf, idx) =>
        idx === existingKfIndex
          ? { ...kf, timeMs: clampedTime, pose: cleanPose, easing }
          : kf,
      );
    } else {
      resolvedKeyframeId = options?.keyframeId ?? createBoneAnimId('bkf');
      nextKeyframes = sortBoneKeyframes([
        ...track.keyframes,
        { id: resolvedKeyframeId, timeMs: clampedTime, pose: cleanPose, easing },
      ]);
    }
    nextBoneTracks = existingTracks.map((item, idx) =>
      idx === trackIndex ? { ...item, keyframes: nextKeyframes } : item,
    );
  } else {
    resolvedTrackId = options?.trackId ?? createBoneAnimId('btrk');
    resolvedKeyframeId = options?.keyframeId ?? createBoneAnimId('bkf');
    const newTrack: BoneAnimationTrack = {
      id: resolvedTrackId,
      rigId,
      boneId,
      keyframes: [{ id: resolvedKeyframeId, timeMs: clampedTime, pose: cleanPose, easing }],
    };
    nextBoneTracks = [...existingTracks, newTrack];
  }

  return {
    clip: {
      ...clip,
      boneTracks: nextBoneTracks,
      updatedAt: new Date().toISOString(),
    },
    trackId: resolvedTrackId,
    keyframeId: resolvedKeyframeId,
  };
}

/**
 * Records keyframes for multiple bones in `rig` at `timeMs` in a single immutable clip update
 * so Undo/Redo reverts the entire rig pose snapshot atomically.
 */
export function recordRigPoseSnapshotInClip(
  clip: AnimationClip,
  rig: RigDefinition,
  timeMs: number,
  effectiveRigPoses: Readonly<DocumentRigPoseInput>,
  options?: {
    boneIds?: readonly string[];
    easing?: AnimationEasing;
  },
): AnimationClip {
  const rigPoseMap = effectiveRigPoses[rig.id] ?? {};
  const targetBoneIds =
    options?.boneIds && options.boneIds.length > 0
      ? options.boneIds.filter((id) => rig.bones.some((b) => b.id === id))
      : rig.bones.map((b) => b.id);

  let nextClip = clip;
  for (let i = 0; i < targetBoneIds.length; i += 1) {
    const boneId = targetBoneIds[i];
    const pose = rigPoseMap[boneId] ?? { rotationDeg: 0 };
    nextClip = upsertBoneKeyframeInClip(
      nextClip,
      rig.id,
      boneId,
      timeMs,
      pose,
      options?.easing ?? DEFAULT_BONE_EASING,
    ).clip;
  }
  return nextClip;
}

/**
 * Moves an existing bone keyframe to `nextTimeMs` (clamped to `[0, clip.durationMs]`)
 * and re-sorts the track's keyframes deterministically.
 */
export function moveBoneKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  nextTimeMs: number,
): AnimationClip {
  if (!clip.boneTracks) return clip;
  const clampedTime = clampNum(Math.round(nextTimeMs), 0, clip.durationMs);
  let changed = false;

  const nextBoneTracks = clip.boneTracks.map((track) => {
    if (track.id !== trackId) return track;
    const kfIndex = track.keyframes.findIndex((kf) => kf.id === keyframeId);
    if (kfIndex < 0) return track;
    if (track.keyframes[kfIndex].timeMs === clampedTime) return track;
    changed = true;
    const updatedKeyframes = sortBoneKeyframes(
      track.keyframes.map((kf) =>
        kf.id === keyframeId ? { ...kf, timeMs: clampedTime } : kf,
      ),
    );
    return { ...track, keyframes: updatedKeyframes };
  });

  if (!changed) return clip;
  return {
    ...clip,
    boneTracks: nextBoneTracks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Updates a bone keyframe's pose and/or easing curve without touching `RigBone.restPose`.
 */
export function updateBoneKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  patch: { timeMs?: number; pose?: Readonly<BonePose>; easing?: AnimationEasing },
): AnimationClip {
  if (!clip.boneTracks) return clip;
  let changed = false;

  const nextBoneTracks = clip.boneTracks.map((track) => {
    if (track.id !== trackId) return track;
    const kfIndex = track.keyframes.findIndex((kf) => kf.id === keyframeId);
    if (kfIndex < 0) return track;
    changed = true;
    const nextKeyframes = sortBoneKeyframes(
      track.keyframes.map((kf) => {
        if (kf.id !== keyframeId) return kf;
        return {
          ...kf,
          timeMs:
            patch.timeMs !== undefined
              ? clampNum(Math.round(patch.timeMs), 0, clip.durationMs)
              : kf.timeMs,
          pose: patch.pose !== undefined ? sanitizeBonePose(patch.pose) : kf.pose,
          easing: patch.easing !== undefined ? patch.easing : kf.easing,
        };
      }),
    );
    return { ...track, keyframes: nextKeyframes };
  });

  if (!changed) return clip;
  return {
    ...clip,
    boneTracks: nextBoneTracks,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Deletes a bone keyframe from a `BoneAnimationTrack`. If the track becomes empty,
 * removes the empty track cleanly (and removes `boneTracks` array if none remain).
 */
export function deleteBoneKeyframeFromClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
): AnimationClip {
  if (!clip.boneTracks) return clip;
  let changed = false;

  const nextBoneTracks: BoneAnimationTrack[] = [];
  for (let i = 0; i < clip.boneTracks.length; i += 1) {
    const track = clip.boneTracks[i];
    if (track.id !== trackId) {
      nextBoneTracks.push(track);
      continue;
    }
    const filtered = track.keyframes.filter((kf) => kf.id !== keyframeId);
    if (filtered.length !== track.keyframes.length) {
      changed = true;
    }
    if (filtered.length > 0) {
      nextBoneTracks.push({ ...track, keyframes: filtered });
    }
  }

  if (!changed) return clip;
  const nextClip: AnimationClip = {
    ...clip,
    updatedAt: new Date().toISOString(),
  };
  if (nextBoneTracks.length > 0) {
    nextClip.boneTracks = nextBoneTracks;
  } else {
    delete nextClip.boneTracks;
  }
  return nextClip;
}

/**
 * Removes an entire `BoneAnimationTrack` by ID.
 */
export function removeBoneTrackFromClip(
  clip: AnimationClip,
  trackId: string,
): AnimationClip {
  if (!clip.boneTracks) return clip;
  const remaining = clip.boneTracks.filter((track) => track.id !== trackId);
  if (remaining.length === clip.boneTracks.length) return clip;
  const nextClip: AnimationClip = {
    ...clip,
    updatedAt: new Date().toISOString(),
  };
  if (remaining.length > 0) {
    nextClip.boneTracks = remaining;
  } else {
    delete nextClip.boneTracks;
  }
  return nextClip;
}

/**
 * Clamps all bone keyframe timestamps to `[0, nextDurationMs]` when clip duration shrinks.
 */
export function clampBoneTracksToDuration(
  boneTracks: readonly BoneAnimationTrack[] | undefined,
  nextDurationMs: number,
): BoneAnimationTrack[] | undefined {
  if (!boneTracks || boneTracks.length === 0) return undefined;
  return boneTracks.map((track) => ({
    ...track,
    keyframes: sortBoneKeyframes(
      track.keyframes.map((kf) => ({
        ...kf,
        timeMs: clampNum(kf.timeMs, 0, nextDurationMs),
      })),
    ),
  }));
}
