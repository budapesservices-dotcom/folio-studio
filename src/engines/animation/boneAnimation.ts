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
import {
  BONE_KEYFRAME_TIME_PRECISION_MS,
  MAX_CLIP_DURATION_MS,
  MIN_CLIP_DURATION_MS,
  clampBoneTracksToDuration,
  cleanupBoneTracksForDeletedRig,
  cleanupBoneTracksForDocumentRigs,
  cleanupBoneTracksForUpdatedRig,
  normalizeBoneKeyframeTimeMs,
  normalizeBoneTrackKeyframes,
  normalizeClipDurationMs,
  sanitizeBonePose,
  sortBoneKeyframes,
  type BoneAnimationRecoveryEntry,
  type BoneAnimationRecoveryReason,
  type BoneAnimationRecoveryReport,
  type BoneKeyframeCollisionPolicy,
  type BoneTrackCleanupOptions,
  type NormalizeBoneKeyframesOptions,
} from '../../core/document/boneAnimationModel';
import { resolveClipSampleTimeMs } from './clipResolver';
import { evaluateEasing } from './easing';

export {
  BONE_KEYFRAME_TIME_PRECISION_MS,
  MAX_CLIP_DURATION_MS,
  MIN_CLIP_DURATION_MS,
  clampBoneTracksToDuration,
  cleanupBoneTracksForDeletedRig,
  cleanupBoneTracksForDocumentRigs,
  cleanupBoneTracksForUpdatedRig,
  normalizeBoneKeyframeTimeMs,
  normalizeBoneTrackKeyframes,
  normalizeClipDurationMs,
  sanitizeBonePose,
  sortBoneKeyframes,
  type BoneAnimationRecoveryEntry,
  type BoneAnimationRecoveryReason,
  type BoneAnimationRecoveryReport,
  type BoneKeyframeCollisionPolicy,
  type BoneTrackCleanupOptions,
  type NormalizeBoneKeyframesOptions,
};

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

interface CachedSortedBoneKeyframes {
  readonly keyframesRef: readonly BoneAnimationKeyframe[];
  readonly length: number;
  readonly sorted: readonly BoneAnimationKeyframe[];
}

const sortedBoneKeyframesCache = new WeakMap<BoneAnimationTrack, CachedSortedBoneKeyframes>();

function getSortedBoneKeyframes(track: BoneAnimationTrack): readonly BoneAnimationKeyframe[] {
  const cached = sortedBoneKeyframesCache.get(track);
  if (cached && cached.keyframesRef === track.keyframes && cached.length === track.keyframes.length) {
    return cached.sorted;
  }
  const sorted = sortBoneKeyframes(track.keyframes);
  sortedBoneKeyframesCache.set(track, {
    keyframesRef: track.keyframes,
    length: track.keyframes.length,
    sorted,
  });
  return sorted;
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
  const sorted = getSortedBoneKeyframes(track);
  if (sorted.length === 1 || timeMs <= sorted[0].timeMs) {
    return { ...sorted[0].pose };
  }
  const last = sorted[sorted.length - 1];
  if (timeMs >= last.timeMs) {
    return { ...last.pose };
  }

  let low = 0;
  let high = sorted.length - 2;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const prev = sorted[mid];
    const next = sorted[mid + 1];
    if (timeMs < prev.timeMs) {
      high = mid - 1;
    } else if (timeMs > next.timeMs) {
      low = mid + 1;
    } else {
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
  /** When true, clamps `timeMs` to `[0, clip.durationMs]` without modulo looping. */
  readonly exactTime?: boolean;
  /** When true, skips clips with `clip.autoplay === false`. */
  readonly autoplayOnly?: boolean;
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
  if (options.autoplayOnly && !clip.autoplay) return {};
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
  if (!hasOverride) {
    const copy: DocumentRigPoseInput = {};
    for (const rigId in base) {
      const rigMap = base[rigId];
      const nextMap: RigPoseMap = {};
      for (const boneId in rigMap) {
        nextMap[boneId] = { ...rigMap[boneId] };
      }
      copy[rigId] = nextMap;
    }
    return copy;
  }
  if (!hasBase) {
    const copy: DocumentRigPoseInput = {};
    for (const rigId in override) {
      const rigMap = override[rigId];
      const nextMap: RigPoseMap = {};
      for (const boneId in rigMap) {
        nextMap[boneId] = { ...rigMap[boneId] };
      }
      copy[rigId] = nextMap;
    }
    return copy;
  }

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
 * Inserts or updates a bone pose keyframe at `timeMs` inside `clip.boneTracks`
 * using the canonical timestamp normalizer (`normalizeBoneTrackKeyframes`).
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
  const normalizedTime = normalizeBoneKeyframeTimeMs(timeMs, clip.durationMs);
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
    const existingKf = track.keyframes.find(
      (kf) => normalizeBoneKeyframeTimeMs(kf.timeMs, clip.durationMs) === normalizedTime,
    );
    resolvedKeyframeId = existingKf?.id ?? options?.keyframeId ?? createBoneAnimId('bkf');
    const candidateKeyframes: BoneAnimationKeyframe[] = existingKf
      ? track.keyframes.map((kf) =>
          kf.id === existingKf.id
            ? { ...kf, timeMs: normalizedTime, pose: cleanPose, easing }
            : kf,
        )
      : [
          ...track.keyframes,
          { id: resolvedKeyframeId, timeMs: normalizedTime, pose: cleanPose, easing },
        ];
    const normalizedKeyframes = normalizeBoneTrackKeyframes(candidateKeyframes, {
      durationMs: clip.durationMs,
      collisionPolicy: 'prefer-id',
      preferredKeyframeId: resolvedKeyframeId,
    });
    nextBoneTracks = existingTracks.map((item, idx) =>
      idx === trackIndex ? { ...item, keyframes: normalizedKeyframes } : item,
    );
  } else {
    resolvedTrackId = options?.trackId ?? createBoneAnimId('btrk');
    resolvedKeyframeId = options?.keyframeId ?? createBoneAnimId('bkf');
    const newTrack: BoneAnimationTrack = {
      id: resolvedTrackId,
      rigId,
      boneId,
      keyframes: normalizeBoneTrackKeyframes(
        [{ id: resolvedKeyframeId, timeMs: normalizedTime, pose: cleanPose, easing }],
        {
          durationMs: clip.durationMs,
          collisionPolicy: 'prefer-id',
          preferredKeyframeId: resolvedKeyframeId,
        },
      ),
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
 * Moves an existing bone keyframe to `nextTimeMs` (normalized to `[0, clip.durationMs]`).
 * If another keyframe already exists at the target timestamp, the moved keyframe wins
 * and retains its `keyframeId` (no duplicate timestamps ever exist on the track).
 */
export function moveBoneKeyframeInClip(
  clip: AnimationClip,
  trackId: string,
  keyframeId: string,
  nextTimeMs: number,
): AnimationClip {
  if (!clip.boneTracks) return clip;
  const targetTime = normalizeBoneKeyframeTimeMs(nextTimeMs, clip.durationMs);
  let changed = false;

  const nextBoneTracks = clip.boneTracks.map((track) => {
    if (track.id !== trackId) return track;
    const kfIndex = track.keyframes.findIndex((kf) => kf.id === keyframeId);
    if (kfIndex < 0) return track;
    const current = track.keyframes[kfIndex];
    const hasCollision = track.keyframes.some(
      (kf) =>
        kf.id !== keyframeId &&
        normalizeBoneKeyframeTimeMs(kf.timeMs, clip.durationMs) === targetTime,
    );
    if (current.timeMs === targetTime && !hasCollision) return track;
    changed = true;
    const updatedKeyframes = normalizeBoneTrackKeyframes(
      track.keyframes.map((kf) =>
        kf.id === keyframeId ? { ...kf, timeMs: targetTime } : kf,
      ),
      {
        durationMs: clip.durationMs,
        collisionPolicy: 'prefer-id',
        preferredKeyframeId: keyframeId,
      },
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
 * Updates a bone keyframe's timestamp, pose, and/or easing curve without touching
 * `RigBone.restPose`. When `patch.timeMs` collides with another keyframe, the updated
 * keyframe deterministically wins and retains its `keyframeId`.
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
    const nextKeyframes = normalizeBoneTrackKeyframes(
      track.keyframes.map((kf) => {
        if (kf.id !== keyframeId) return kf;
        return {
          ...kf,
          timeMs:
            patch.timeMs !== undefined
              ? normalizeBoneKeyframeTimeMs(patch.timeMs, clip.durationMs)
              : kf.timeMs,
          pose: patch.pose !== undefined ? sanitizeBonePose(patch.pose) : kf.pose,
          easing: patch.easing !== undefined ? patch.easing : kf.easing,
        };
      }),
      {
        durationMs: clip.durationMs,
        collisionPolicy: 'prefer-id',
        preferredKeyframeId: keyframeId,
      },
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
 * Pastes one or more bone keyframes onto `(rigId, boneId)` starting at `targetStartTimeMs`,
 * preserving relative timing offsets, clamping to `[0, clip.durationMs]`, and resolving
 * timestamp collisions deterministically (pasted keyframes win, preserving unique IDs).
 */
export function pasteBoneKeyframesInClip(
  clip: AnimationClip,
  rigId: string,
  boneId: string,
  sourceKeyframes: readonly BoneAnimationKeyframe[],
  targetStartTimeMs: number,
  options?: { trackId?: string; idFactory?: (index: number) => string },
): { clip: AnimationClip; trackId: string; pastedKeyframeIds: string[] } {
  if (sourceKeyframes.length === 0) {
    const existingTrack = (clip.boneTracks ?? []).find(
      (t) => t.rigId === rigId && t.boneId === boneId,
    );
    return { clip, trackId: existingTrack?.id ?? '', pastedKeyframeIds: [] };
  }

  const orderedSource = sortBoneKeyframes(sourceKeyframes);
  const anchorTime = orderedSource[0].timeMs;
  const existingTracks = clip.boneTracks ?? [];
  const trackIndex = existingTracks.findIndex(
    (track) => track.rigId === rigId && track.boneId === boneId,
  );
  const existingTrack = trackIndex >= 0 ? existingTracks[trackIndex] : undefined;
  const resolvedTrackId = existingTrack?.id ?? options?.trackId ?? createBoneAnimId('btrk');

  const existingIdSet = new Set((existingTrack?.keyframes ?? []).map((kf) => kf.id));
  const pastedEntries: BoneAnimationKeyframe[] = [];
  for (let i = 0; i < orderedSource.length; i += 1) {
    const src = orderedSource[i];
    const offset = src.timeMs - anchorTime;
    const targetTime = normalizeBoneKeyframeTimeMs(targetStartTimeMs + offset, clip.durationMs);
    let nextId = options?.idFactory ? options.idFactory(i) : createBoneAnimId('bkf');
    while (existingIdSet.has(nextId)) {
      nextId = createBoneAnimId('bkf');
    }
    existingIdSet.add(nextId);
    pastedEntries.push({
      id: nextId,
      timeMs: targetTime,
      pose: sanitizeBonePose(src.pose),
      easing: src.easing,
    });
  }

  // First normalize pasted batch itself (if multiple pasted keyframes clamp onto durationMs,
  // latest original timestamp wins), then merge onto existing track where pasted entries win.
  const originalTimeById = new Map<string, number>();
  for (let i = 0; i < pastedEntries.length; i += 1) {
    const src = orderedSource[i];
    originalTimeById.set(pastedEntries[i].id, targetStartTimeMs + (src.timeMs - anchorTime));
  }
  const normalizedPasted = normalizeBoneTrackKeyframes(pastedEntries, {
    durationMs: clip.durationMs,
    collisionPolicy: 'prefer-latest-original',
    originalTimeById,
  });

  const combined = [...(existingTrack?.keyframes ?? []), ...normalizedPasted];
  // Since pasted entries come AFTER existing entries, 'prefer-last' guarantees pasted
  // keyframes always win collisions over existing keyframes while keeping pasted IDs!
  const finalKeyframes = normalizeBoneTrackKeyframes(combined, {
    durationMs: clip.durationMs,
    collisionPolicy: 'prefer-last',
  });

  const nextBoneTracks: BoneAnimationTrack[] = existingTrack
    ? existingTracks.map((item, idx) =>
        idx === trackIndex ? { ...item, keyframes: finalKeyframes } : item,
      )
    : [
        ...existingTracks,
        { id: resolvedTrackId, rigId, boneId, keyframes: finalKeyframes },
      ];

  return {
    clip: {
      ...clip,
      boneTracks: nextBoneTracks,
      updatedAt: new Date().toISOString(),
    },
    trackId: resolvedTrackId,
    pastedKeyframeIds: normalizedPasted.map((kf) => kf.id),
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
