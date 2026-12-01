import type {
  AnimationClip,
  AnimationEasing,
  BoneAnimationKeyframe,
  BoneAnimationTrack,
  BonePose,
  RigDefinition,
} from './types';

/**
 * Canonical timestamp precision (in integer milliseconds) shared across ALL
 * bone animation operations: recording, moving, pasting, duration clamping,
 * validation, import, and legacy recovery.
 */
export const BONE_KEYFRAME_TIME_PRECISION_MS = 1;
export const MIN_CLIP_DURATION_MS = 100;
export const MAX_CLIP_DURATION_MS = 60_000;

export type BoneKeyframeCollisionPolicy =
  | 'prefer-id'
  | 'prefer-latest-original'
  | 'prefer-last';

export type BoneAnimationRecoveryReason =
  | 'legacy-rig-tracks-migrated'
  | 'invalid-track-entry'
  | 'missing-rig-or-bone-id'
  | 'missing-or-out-of-scope-rig'
  | 'missing-bone'
  | 'duplicate-track-merged'
  | 'empty-track-pruned'
  | 'duration-normalized'
  | 'keyframes-normalized';

export interface BoneAnimationRecoveryEntry {
  readonly scope: 'page' | 'component';
  readonly ownerId: string;
  readonly clipId: string;
  readonly clipName?: string;
  readonly trackId?: string;
  readonly rigId?: string;
  readonly boneId?: string;
  readonly reason: BoneAnimationRecoveryReason;
  readonly detail: string;
}

export interface BoneAnimationRecoveryReport {
  readonly entries: readonly BoneAnimationRecoveryEntry[];
  readonly discardedTrackCount: number;
  readonly preservedValidTrackCount: number;
  readonly mutated: boolean;
  readonly persistedToStorage?: boolean;
  readonly recordedAtIso?: string;
}

export interface NormalizeBoneKeyframesOptions {
  /** Clip duration upper bound in milliseconds (all timestamps clamp into `[0, durationMs]`). */
  readonly durationMs: number;
  /** Deterministic collision resolution strategy when two keyframes land on the same timestamp. */
  readonly collisionPolicy?: BoneKeyframeCollisionPolicy;
  /** Keyframe ID that must win any timestamp collision (used by move, update, upsert, paste). */
  readonly preferredKeyframeId?: string;
  /** Optional map of pre-clamp original timestamps per keyframe ID (used by duration clamping). */
  readonly originalTimeById?: ReadonlyMap<string, number>;
}

const KNOWN_EASING_STRINGS = new Set<string>([
  'linear',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'ease-in-sine',
  'ease-out-sine',
  'ease-in-out-sine',
  'ease-in-quad',
  'ease-out-quad',
  'ease-in-out-quad',
  'ease-in-cubic',
  'ease-out-cubic',
  'ease-in-out-cubic',
  'ease-in-quart',
  'ease-out-quart',
  'ease-in-out-quart',
  'ease-in-quint',
  'ease-out-quint',
  'ease-in-out-quint',
  'ease-in-expo',
  'ease-out-expo',
  'ease-in-out-expo',
  'ease-in-circ',
  'ease-out-circ',
  'ease-in-out-circ',
  'ease-in-back',
  'ease-out-back',
  'ease-in-out-back',
  'ease-out-bounce',
  'ease-out-elastic',
  'spring',
  'spring-gentle',
  'spring-snappy',
  'spring-bouncy',
  'step-start',
  'step-end',
]);

function clampNum(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function roundPoseNum(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Canonical integer-millisecond normalizer for `AnimationClip.durationMs`.
 * Guarantees clip duration shares the exact same precision rule as bone keyframe timestamps.
 */
export function normalizeClipDurationMs(durationMs: number, fallbackMs = 1200): number {
  const raw = Number.isFinite(durationMs) ? durationMs : fallbackMs;
  const snapped =
    BONE_KEYFRAME_TIME_PRECISION_MS === 1
      ? Math.round(raw)
      : Math.round(raw / BONE_KEYFRAME_TIME_PRECISION_MS) * BONE_KEYFRAME_TIME_PRECISION_MS;
  const clamped = Math.min(MAX_CLIP_DURATION_MS, Math.max(MIN_CLIP_DURATION_MS, snapped));
  return Object.is(clamped, -0) ? MIN_CLIP_DURATION_MS : clamped;
}

/**
 * Normalizes any keyframe timestamp to canonical integer millisecond precision
 * clamped within `[0, floor(durationMs)]`. Using `Math.floor` on the upper bound
 * guarantees a normalized integer keyframe timestamp can never exceed `durationMs`
 * even if an unnormalized fractional duration is passed.
 */
export function normalizeBoneKeyframeTimeMs(timeMs: number, durationMs: number): number {
  const safeDuration =
    Number.isFinite(durationMs) && durationMs > 0
      ? BONE_KEYFRAME_TIME_PRECISION_MS === 1
        ? Math.floor(durationMs)
        : Math.floor(durationMs / BONE_KEYFRAME_TIME_PRECISION_MS) * BONE_KEYFRAME_TIME_PRECISION_MS
      : 0;
  if (!Number.isFinite(timeMs)) return 0;
  const snapped =
    BONE_KEYFRAME_TIME_PRECISION_MS === 1
      ? Math.round(timeMs)
      : Math.round(timeMs / BONE_KEYFRAME_TIME_PRECISION_MS) * BONE_KEYFRAME_TIME_PRECISION_MS;
  const clamped = Math.min(safeDuration, Math.max(0, snapped));
  return Object.is(clamped, -0) ? 0 : clamped;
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
  if (typeof pose.stretch === 'number' && Number.isFinite(pose.stretch) && pose.stretch > 0) {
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

/**
 * Deterministic ascending sort by `(timeMs, id)` so track ordering is 100% stable.
 */
export function sortBoneKeyframes(
  keyframes: readonly BoneAnimationKeyframe[],
): BoneAnimationKeyframe[] {
  return [...keyframes].sort((a, b) => {
    if (a.timeMs !== b.timeMs) return a.timeMs - b.timeMs;
    return a.id.localeCompare(b.id);
  });
}

interface NormalizedCandidate {
  readonly keyframe: BoneAnimationKeyframe;
  readonly originalTimeMs: number;
  readonly originalIndex: number;
}

function selectCollisionWinner(
  current: NormalizedCandidate,
  challenger: NormalizedCandidate,
  policy: BoneKeyframeCollisionPolicy,
  preferredKeyframeId: string | undefined,
): NormalizedCandidate {
  if (policy === 'prefer-id' && preferredKeyframeId) {
    const currentIsPreferred = current.keyframe.id === preferredKeyframeId;
    const challengerIsPreferred = challenger.keyframe.id === preferredKeyframeId;
    if (currentIsPreferred && !challengerIsPreferred) return current;
    if (challengerIsPreferred && !currentIsPreferred) return challenger;
  }

  if (policy === 'prefer-latest-original') {
    if (challenger.originalTimeMs !== current.originalTimeMs) {
      return challenger.originalTimeMs > current.originalTimeMs ? challenger : current;
    }
  }

  // Deterministic tie-breaker for equal priority / equal original timestamp:
  // later element in array wins, then lexicographical ID.
  if (challenger.originalIndex !== current.originalIndex) {
    return challenger.originalIndex > current.originalIndex ? challenger : current;
  }
  return challenger.keyframe.id.localeCompare(current.keyframe.id) >= 0 ? challenger : current;
}

/**
 * Single canonical keyframe normalization function used by ALL bone animation
 * operations (recording, moving, updating, pasting, duration clamping, import,
 * and legacy recovery).
 *
 * Guarantees:
 * 1. Every timestamp is normalized with `normalizeBoneKeyframeTimeMs(timeMs, durationMs)`.
 * 2. Every pose is sanitized via `sanitizeBonePose(pose)`.
 * 3. No two keyframes in a track share the same normalized timestamp.
 * 4. Collisions resolve deterministically according to `collisionPolicy` while
 *    preserving the winning keyframe's `id`.
 * 5. Output keyframes are strictly ordered ascending by `(timeMs, id)`.
 */
export function normalizeBoneTrackKeyframes(
  keyframes: readonly BoneAnimationKeyframe[],
  options: NormalizeBoneKeyframesOptions,
): BoneAnimationKeyframe[] {
  if (keyframes.length === 0) return [];
  const policy: BoneKeyframeCollisionPolicy = options.collisionPolicy ?? 'prefer-last';
  const byTime = new Map<number, NormalizedCandidate>();

  for (let i = 0; i < keyframes.length; i += 1) {
    const raw = keyframes[i];
    const normalizedTime = normalizeBoneKeyframeTimeMs(raw.timeMs, options.durationMs);
    const originalTime =
      options.originalTimeById?.get(raw.id) ?? (Number.isFinite(raw.timeMs) ? raw.timeMs : 0);
    const normalizedKeyframe: BoneAnimationKeyframe = {
      ...raw,
      timeMs: normalizedTime,
      pose: sanitizeBonePose(raw.pose),
    };
    const candidate: NormalizedCandidate = {
      keyframe: normalizedKeyframe,
      originalTimeMs: originalTime,
      originalIndex: i,
    };

    const existing = byTime.get(normalizedTime);
    if (!existing) {
      byTime.set(normalizedTime, candidate);
    } else {
      byTime.set(
        normalizedTime,
        selectCollisionWinner(existing, candidate, policy, options.preferredKeyframeId),
      );
    }
  }

  const winners: BoneAnimationKeyframe[] = [];
  for (const entry of byTime.values()) {
    winners.push(entry.keyframe);
  }
  return sortBoneKeyframes(winners);
}

/**
 * Clamps all bone keyframe timestamps to `[0, nextDurationMs]` when clip duration changes.
 * Collisions caused by shrinking duration deterministically keep the keyframe with the
 * latest original timestamp and preserve that winning keyframe's ID.
 */
export function clampBoneTracksToDuration(
  boneTracks: readonly BoneAnimationTrack[] | undefined,
  nextDurationMs: number,
): BoneAnimationTrack[] | undefined {
  if (!boneTracks || boneTracks.length === 0) return undefined;
  const safeDuration = Math.max(0, Math.round(Number.isFinite(nextDurationMs) ? nextDurationMs : 0));
  return boneTracks.map((track) => {
    const originalTimeById = new Map<string, number>();
    for (let i = 0; i < track.keyframes.length; i += 1) {
      const kf = track.keyframes[i];
      originalTimeById.set(kf.id, Number.isFinite(kf.timeMs) ? kf.timeMs : 0);
    }
    return {
      ...track,
      keyframes: normalizeBoneTrackKeyframes(track.keyframes, {
        durationMs: safeDuration,
        collisionPolicy: 'prefer-latest-original',
        originalTimeById,
      }),
    };
  });
}

export interface BoneTrackCleanupOptions {
  /** When set, only cleans clips belonging to this exact `pageId` (strict Page isolation). */
  readonly pageId?: string;
  /** Optional ISO timestamp applied to modified clips' `updatedAt`. */
  readonly now?: string;
}

/**
 * Removes all `boneTracks` targeting a deleted `rigId` from `clips`.
 * Respects `options.pageId` so deleting a rig on one page never touches another page.
 * Returns `undefined` when no clip was modified.
 */
export function cleanupBoneTracksForDeletedRig(
  clips: readonly AnimationClip[] | undefined,
  rigId: string,
  options: BoneTrackCleanupOptions = {},
): AnimationClip[] | undefined {
  if (!clips || clips.length === 0) return undefined;
  let anyChanged = false;
  const now = options.now ?? new Date().toISOString();
  const nextClips = clips.map((clip) => {
    if (options.pageId !== undefined && clip.pageId !== options.pageId) return clip;
    if (!clip.boneTracks || clip.boneTracks.length === 0) return clip;
    const filtered = clip.boneTracks.filter((track) => track.rigId !== rigId);
    if (filtered.length === clip.boneTracks.length) return clip;
    anyChanged = true;
    const nextClip: AnimationClip = { ...clip, updatedAt: now };
    if (filtered.length > 0) {
      nextClip.boneTracks = filtered;
    } else {
      delete nextClip.boneTracks;
    }
    return nextClip;
  });
  return anyChanged ? nextClips : undefined;
}

/**
 * Removes `boneTracks` referencing bones that no longer exist in `rig` (handles single-bone
 * deletion AND parent subtree cascade deletion automatically, while preserving reparented
 * children and leaving unrelated rig edits untouched).
 * Returns `undefined` when no clip was modified.
 */
export function cleanupBoneTracksForUpdatedRig(
  clips: readonly AnimationClip[] | undefined,
  rig: RigDefinition,
  options: BoneTrackCleanupOptions = {},
): AnimationClip[] | undefined {
  if (!clips || clips.length === 0) return undefined;
  const validBoneIds = new Set(rig.bones.map((bone) => bone.id));
  let anyChanged = false;
  const now = options.now ?? new Date().toISOString();
  const nextClips = clips.map((clip) => {
    if (options.pageId !== undefined && clip.pageId !== options.pageId) return clip;
    if (!clip.boneTracks || clip.boneTracks.length === 0) return clip;
    const filtered = clip.boneTracks.filter(
      (track) => track.rigId !== rig.id || validBoneIds.has(track.boneId),
    );
    if (filtered.length === clip.boneTracks.length) return clip;
    anyChanged = true;
    const nextClip: AnimationClip = { ...clip, updatedAt: now };
    if (filtered.length > 0) {
      nextClip.boneTracks = filtered;
    } else {
      delete nextClip.boneTracks;
    }
    return nextClip;
  });
  return anyChanged ? nextClips : undefined;
}

/**
 * Removes any `boneTracks` in `clips` whose `rigId` or `boneId` does not exist in `rigs`
 * for that owning document scope (Page or Component Master).
 * Returns `undefined` when all tracks are already valid.
 */
export function cleanupBoneTracksForDocumentRigs(
  clips: readonly AnimationClip[] | undefined,
  rigs: readonly RigDefinition[] | undefined,
  options: BoneTrackCleanupOptions = {},
): AnimationClip[] | undefined {
  if (!clips || clips.length === 0) return undefined;
  const validBonesByRigId = new Map<string, Set<string>>();
  for (const rig of rigs ?? []) {
    validBonesByRigId.set(rig.id, new Set(rig.bones.map((bone) => bone.id)));
  }

  let anyChanged = false;
  const now = options.now ?? new Date().toISOString();
  const nextClips = clips.map((clip) => {
    if (options.pageId !== undefined && clip.pageId !== options.pageId) return clip;
    if (!clip.boneTracks || clip.boneTracks.length === 0) return clip;
    const filtered = clip.boneTracks.filter((track) => {
      const validBones = validBonesByRigId.get(track.rigId);
      return Boolean(validBones && validBones.has(track.boneId));
    });
    if (filtered.length === clip.boneTracks.length) return clip;
    anyChanged = true;
    const nextClip: AnimationClip = { ...clip, updatedAt: now };
    if (filtered.length > 0) {
      nextClip.boneTracks = filtered;
    } else {
      delete nextClip.boneTracks;
    }
    return nextClip;
  });
  return anyChanged ? nextClips : undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recoverEasing(raw: unknown): AnimationEasing {
  if (typeof raw === 'string' && KNOWN_EASING_STRINGS.has(raw)) {
    return raw as AnimationEasing;
  }
  if (isPlainRecord(raw)) {
    if (
      raw.type === 'cubic-bezier' &&
      typeof raw.x1 === 'number' && Number.isFinite(raw.x1) &&
      typeof raw.y1 === 'number' && Number.isFinite(raw.y1) &&
      typeof raw.x2 === 'number' && Number.isFinite(raw.x2) &&
      typeof raw.y2 === 'number' && Number.isFinite(raw.y2)
    ) {
      return raw as unknown as AnimationEasing;
    }
    if (raw.type === 'multi-point' && Array.isArray(raw.stops) && raw.stops.length >= 2) {
      return raw as unknown as AnimationEasing;
    }
  }
  return 'ease-in-out';
}

function buildValidBonesByRigMap(rawRigs: unknown): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  if (!Array.isArray(rawRigs)) return map;
  for (const rawRig of rawRigs) {
    if (!isPlainRecord(rawRig) || typeof rawRig.id !== 'string' || !rawRig.id.trim()) continue;
    const boneIds = new Set<string>();
    if (Array.isArray(rawRig.bones)) {
      for (const rawBone of rawRig.bones) {
        if (isPlainRecord(rawBone) && typeof rawBone.id === 'string' && rawBone.id.trim()) {
          boneIds.add(rawBone.id);
        }
      }
    }
    map.set(rawRig.id, boneIds);
  }
  return map;
}

export interface RecoverBoneTracksOptions {
  readonly scope?: 'page' | 'component';
  readonly resolveOwnerId?: (rawClip: Record<string, unknown>) => string;
}

export interface RecoverBoneTracksResult {
  readonly clips: unknown;
  readonly mutated: boolean;
  readonly entries: readonly BoneAnimationRecoveryEntry[];
  readonly discardedTrackCount: number;
  readonly preservedValidTrackCount: number;
}

interface MergedBoneTrackBucket {
  readonly id: string;
  readonly rigId: string;
  readonly boneId: string;
  readonly keyframes: BoneAnimationKeyframe[];
  readonly usedKeyframeIds: Set<string>;
}

/**
 * Deterministic legacy migration & recovery for clip durations, `boneTracks`, and pre-2C.1
 * `rigTracks` during `.flop` import or IndexedDB hydration:
 *   1. Aligns fractional or out-of-range `clip.durationMs` to canonical integer milliseconds
 *      and clamps track / motionPath / boneTrack timestamps into `[0, normalizedDuration]`.
 *   2. Migrates legacy `clip.rigTracks` -> `clip.boneTracks` (preserving IDs and data).
 *   3. Prunes tracks referencing non-existent or out-of-scope `(rigId, boneId)` and records
 *      explicit recovery entries with reasons while preserving all valid tracks.
 *   4. Uses collision-safe nested `(rigId -> boneId)` maps (never concatenated string keys)
 *      to merge duplicate tracks, normalize timestamps, and deduplicate keyframe IDs.
 */
export function recoverLegacyBoneTracksOnRawClips(
  rawClips: unknown,
  resolveScopeRigs: (rawClip: Record<string, unknown>) => unknown,
  options: RecoverBoneTracksOptions = {},
): RecoverBoneTracksResult {
  if (!Array.isArray(rawClips)) {
    return {
      clips: rawClips,
      mutated: false,
      entries: [],
      discardedTrackCount: 0,
      preservedValidTrackCount: 0,
    };
  }

  let anyClipMutated = false;
  const scope = options.scope ?? 'page';
  const recoveryEntries: BoneAnimationRecoveryEntry[] = [];
  let discardedTrackCount = 0;
  let preservedValidTrackCount = 0;

  const recoveredClips = rawClips.map((entry, clipIndex) => {
    if (!isPlainRecord(entry)) return entry;

    const clipId =
      typeof entry.id === 'string' && entry.id.trim().length > 0
        ? entry.id
        : `clip-${clipIndex + 1}`;
    const clipName =
      typeof entry.name === 'string' && entry.name.trim().length > 0 ? entry.name : undefined;
    const ownerId =
      options.resolveOwnerId?.(entry)
      ?? (typeof entry.pageId === 'string' ? entry.pageId : 'unknown');

    const hasLegacyRigTracks = 'rigTracks' in entry;
    const hasBoneTracks = entry.boneTracks !== undefined;

    const rawDurationValue = entry.durationMs;
    const hasNumericDuration =
      typeof rawDurationValue === 'number' && Number.isFinite(rawDurationValue);
    const normalizedDuration = hasNumericDuration
      ? normalizeClipDurationMs(rawDurationValue)
      : 1200;
    const durationNeedsNormalization =
      hasNumericDuration && rawDurationValue !== normalizedDuration;

    if (!hasLegacyRigTracks && !hasBoneTracks && !durationNeedsNormalization) {
      return entry;
    }

    let clipMutated = false;
    let nextTracks = entry.tracks;
    let nextMotionPaths = entry.motionPaths;

    if (durationNeedsNormalization) {
      clipMutated = true;
      recoveryEntries.push({
        scope,
        ownerId,
        clipId,
        clipName,
        reason: 'duration-normalized',
        detail: `Aligned clip durationMs from ${rawDurationValue}ms to ${normalizedDuration}ms.`,
      });

      if (Array.isArray(entry.tracks)) {
        let tracksChanged = false;
        const clampedTracks = entry.tracks.map((rawTrack) => {
          if (!isPlainRecord(rawTrack) || !Array.isArray(rawTrack.keyframes)) return rawTrack;
          let kfsChanged = false;
          const clampedKfs = rawTrack.keyframes.map((rawKf) => {
            if (!isPlainRecord(rawKf)) return rawKf;
            if (typeof rawKf.timeMs !== 'number' || !Number.isFinite(rawKf.timeMs)) return rawKf;
            const clampedTime = Math.min(normalizedDuration, Math.max(0, rawKf.timeMs));
            if (clampedTime === rawKf.timeMs) return rawKf;
            kfsChanged = true;
            return { ...rawKf, timeMs: clampedTime };
          });
          if (!kfsChanged) return rawTrack;
          tracksChanged = true;
          return { ...rawTrack, keyframes: clampedKfs };
        });
        if (tracksChanged) {
          nextTracks = clampedTracks;
        }
      }

      if (Array.isArray(entry.motionPaths)) {
        let pathsChanged = false;
        const clampedPaths = entry.motionPaths.map((rawMp) => {
          if (!isPlainRecord(rawMp) || !Array.isArray(rawMp.pathKeyframes)) return rawMp;
          let pkfsChanged = false;
          const clampedPkfs = rawMp.pathKeyframes.map((rawPkf) => {
            if (!isPlainRecord(rawPkf)) return rawPkf;
            if (typeof rawPkf.timeMs !== 'number' || !Number.isFinite(rawPkf.timeMs)) return rawPkf;
            const clampedTime = Math.min(normalizedDuration, Math.max(0, rawPkf.timeMs));
            if (clampedTime === rawPkf.timeMs) return rawPkf;
            pkfsChanged = true;
            return { ...rawPkf, timeMs: clampedTime };
          });
          if (!pkfsChanged) return rawMp;
          pathsChanged = true;
          return { ...rawMp, pathKeyframes: clampedPkfs };
        });
        if (pathsChanged) {
          nextMotionPaths = clampedPaths;
        }
      }
    }

    if (!hasLegacyRigTracks && !hasBoneTracks) {
      anyClipMutated = true;
      return {
        ...entry,
        durationMs: normalizedDuration,
        ...(nextTracks !== entry.tracks ? { tracks: nextTracks } : {}),
        ...(nextMotionPaths !== entry.motionPaths ? { motionPaths: nextMotionPaths } : {}),
      };
    }

    const rawList: unknown[] = [];
    if (Array.isArray(entry.boneTracks)) {
      rawList.push(...entry.boneTracks);
    } else if (hasBoneTracks) {
      clipMutated = true;
      discardedTrackCount += 1;
      recoveryEntries.push({
        scope,
        ownerId,
        clipId,
        clipName,
        reason: 'invalid-track-entry',
        detail: 'Replaced non-array boneTracks field during recovery.',
      });
    }
    if (hasLegacyRigTracks) {
      clipMutated = true;
      if (Array.isArray(entry.rigTracks)) {
        rawList.push(...entry.rigTracks);
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          reason: 'legacy-rig-tracks-migrated',
          detail: `Migrated ${entry.rigTracks.length} legacy rigTracks entry(s) into canonical boneTracks.`,
        });
      } else {
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          reason: 'legacy-rig-tracks-migrated',
          detail: 'Removed malformed legacy rigTracks field.',
        });
      }
    }

    const validBonesByRig = buildValidBonesByRigMap(resolveScopeRigs(entry));
    // Collision-safe nested lookup: rigId -> (boneId -> bucket)
    const bucketsByRigAndBone = new Map<string, Map<string, MergedBoneTrackBucket>>();
    const orderedBuckets: MergedBoneTrackBucket[] = [];
    const usedTrackIds = new Set<string>();

    for (let tIdx = 0; tIdx < rawList.length; tIdx += 1) {
      const rawTrack = rawList[tIdx];
      if (!isPlainRecord(rawTrack)) {
        discardedTrackCount += 1;
        clipMutated = true;
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          reason: 'invalid-track-entry',
          detail: `Discarded non-object bone track at index ${tIdx}.`,
        });
        continue;
      }
      const rawTrackId =
        typeof rawTrack.id === 'string' && rawTrack.id.trim().length > 0 ? rawTrack.id : undefined;
      const rigId = typeof rawTrack.rigId === 'string' ? rawTrack.rigId.trim() : '';
      const boneId = typeof rawTrack.boneId === 'string' ? rawTrack.boneId.trim() : '';
      if (!rigId || !boneId) {
        discardedTrackCount += 1;
        clipMutated = true;
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          trackId: rawTrackId,
          rigId: rigId || undefined,
          boneId: boneId || undefined,
          reason: 'missing-rig-or-bone-id',
          detail: 'Discarded bone track missing a valid rigId or boneId.',
        });
        continue;
      }

      const validBones = validBonesByRig.get(rigId);
      if (!validBones) {
        discardedTrackCount += 1;
        clipMutated = true;
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          trackId: rawTrackId,
          rigId,
          boneId,
          reason: 'missing-or-out-of-scope-rig',
          detail: `Discarded bone track targeting rig "${rigId}" not present in this ${scope} document.`,
        });
        continue;
      }
      if (!validBones.has(boneId)) {
        discardedTrackCount += 1;
        clipMutated = true;
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          trackId: rawTrackId,
          rigId,
          boneId,
          reason: 'missing-bone',
          detail: `Discarded bone track targeting missing bone "${boneId}" on rig "${rigId}".`,
        });
        continue;
      }

      let byBone = bucketsByRigAndBone.get(rigId);
      if (!byBone) {
        byBone = new Map<string, MergedBoneTrackBucket>();
        bucketsByRigAndBone.set(rigId, byBone);
      }

      let bucket = byBone.get(boneId);
      if (!bucket) {
        let trackId =
          rawTrackId && rawTrackId.length <= 128 ? rawTrackId : `btrk-rec-${tIdx + 1}`;
        while (usedTrackIds.has(trackId)) {
          trackId = `${trackId}-${usedTrackIds.size + 1}`;
        }
        usedTrackIds.add(trackId);
        bucket = {
          id: trackId,
          rigId,
          boneId,
          keyframes: [],
          usedKeyframeIds: new Set<string>(),
        };
        byBone.set(boneId, bucket);
        orderedBuckets.push(bucket);
      } else {
        clipMutated = true;
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          trackId: rawTrackId ?? bucket.id,
          rigId,
          boneId,
          reason: 'duplicate-track-merged',
          detail: `Merged duplicate bone track for (${rigId}, ${boneId}) into track "${bucket.id}".`,
        });
      }

      const rawKfs = Array.isArray(rawTrack.keyframes) ? rawTrack.keyframes : [];
      for (let kIdx = 0; kIdx < rawKfs.length; kIdx += 1) {
        const rawKf = rawKfs[kIdx];
        if (!isPlainRecord(rawKf)) continue;
        const rawTime =
          typeof rawKf.timeMs === 'number' && Number.isFinite(rawKf.timeMs) ? rawKf.timeMs : 0;
        let kfId =
          typeof rawKf.id === 'string' && rawKf.id.trim().length > 0 && rawKf.id.length <= 128
            ? rawKf.id
            : `bkf-rec-${tIdx + 1}-${kIdx + 1}`;
        while (bucket.usedKeyframeIds.has(kfId)) {
          kfId = `${kfId}-${bucket.usedKeyframeIds.size + 1}`;
        }
        bucket.usedKeyframeIds.add(kfId);

        const rawPose = isPlainRecord(rawKf.pose) ? (rawKf.pose as BonePose) : undefined;
        bucket.keyframes.push({
          id: kfId,
          timeMs: rawTime,
          pose: sanitizeBonePose(rawPose),
          easing: recoverEasing(rawKf.easing),
        });
      }
    }

    const nextBoneTracks: BoneAnimationTrack[] = [];
    for (const bucket of orderedBuckets) {
      const originalTimeById = new Map<string, number>();
      for (const kf of bucket.keyframes) {
        originalTimeById.set(kf.id, kf.timeMs);
      }
      const normalizedKfs = normalizeBoneTrackKeyframes(bucket.keyframes, {
        durationMs: normalizedDuration,
        collisionPolicy: 'prefer-latest-original',
        originalTimeById,
      });
      if (normalizedKfs.length > 0) {
        nextBoneTracks.push({
          id: bucket.id,
          rigId: bucket.rigId,
          boneId: bucket.boneId,
          keyframes: normalizedKfs,
        });
        preservedValidTrackCount += 1;
      } else {
        discardedTrackCount += 1;
        clipMutated = true;
        recoveryEntries.push({
          scope,
          ownerId,
          clipId,
          clipName,
          trackId: bucket.id,
          rigId: bucket.rigId,
          boneId: bucket.boneId,
          reason: 'empty-track-pruned',
          detail: `Pruned bone track "${bucket.id}" on (${bucket.rigId}, ${bucket.boneId}) with no valid keyframes.`,
        });
      }
    }

    const prevJson = JSON.stringify(entry.boneTracks ?? null);
    const nextJson = JSON.stringify(nextBoneTracks.length > 0 ? nextBoneTracks : null);
    const tracksNormalized = prevJson !== nextJson;
    if (tracksNormalized && !clipMutated) {
      recoveryEntries.push({
        scope,
        ownerId,
        clipId,
        clipName,
        reason: 'keyframes-normalized',
        detail: `Normalized bone track keyframe timestamps, ordering, or pose channels on clip "${clipName ?? clipId}".`,
      });
    }
    if (!clipMutated && !tracksNormalized) {
      return entry;
    }

    anyClipMutated = true;
    const nextEntry: Record<string, unknown> = {
      ...entry,
      ...(durationNeedsNormalization ? { durationMs: normalizedDuration } : {}),
      ...(nextTracks !== entry.tracks ? { tracks: nextTracks } : {}),
      ...(nextMotionPaths !== entry.motionPaths ? { motionPaths: nextMotionPaths } : {}),
    };
    delete nextEntry.rigTracks;
    if (nextBoneTracks.length > 0) {
      nextEntry.boneTracks = nextBoneTracks;
    } else {
      delete nextEntry.boneTracks;
    }
    return nextEntry;
  });

  return {
    clips: anyClipMutated ? recoveredClips : rawClips,
    mutated: anyClipMutated,
    entries: recoveryEntries,
    discardedTrackCount,
    preservedValidTrackCount,
  };
}
