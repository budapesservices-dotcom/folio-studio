import type {
  AnimationClip,
  DocumentRigPoseInput,
  FolioDocument,
} from '../../../core/document/types';
import {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  type MotionBlendMode,
  type MotionPoseLayer,
  type MotionPoseMap,
} from '../runtimeContracts';
import { composeMotionPoseLayers } from '../preparedClip';
import {
  resolveClipSampleTimeMs,
  resolveComponentClipsPlaybackPolicy,
  type ComponentClipPlaybackPolicyOptions,
} from '../clipResolver';
import {
  evaluateClipsBonePosesAtTime,
  mergeDocumentRigPoses,
} from '../boneAnimation';
import { getPreparedTransformHierarchy } from '../transformHierarchy';
import { applyRigPathSkinningToDocument } from '../../rig/pathSkinningRuntime';
import type { PathSkinningIssue } from '../../rig/pathSkinningKernel';
import type { SecondaryMotionSettings, SecondaryMotionState } from '../../rig/secondaryMotion';
import { evaluateSecondaryMotionForRigs } from './secondaryMotionRuntime';
import { evaluateFacialAnimationForRigs, type FacialAnimationInputsByRigId } from './facialAnimationRuntime';
import {
  evaluateDocumentRigsFk,
  type DocumentRigsEvaluationResult,
} from '../../rig/fkEvaluator';
import { evaluateClipAtTime } from './interpolation';
import { applyAnimatedPosesToDocument } from './poseApplication';
export interface EvaluateComponentMotionOptions extends ComponentClipPlaybackPolicyOptions {
  /**
   * Optional explicit subset of clip IDs to evaluate (in canonical `animations` order),
   * overriding `effectiveAutoplay` filtering when explicitly previewing triggered clips.
   */
  readonly clipIds?: ReadonlySet<string>;
}
/**
 * Evaluates all active animation clips owned by a `ComponentDefinition` at `timeMs`
 * using the canonical multi-clip playback policy and `composeMotionPoseLayers`:
 *   - Respects each clip's effective `autoplay` and `loop` flags (`resolveComponentClipsPlaybackPolicy`).
 *   - Evaluates each active clip independently at its own wrapped/clamped local timestamp.
 *   - Composes multiple active clips in canonical `ComponentDefinition.animations` order
 *     (`blendMode: 'override', weight: 1`), so non-conflicting nodes and properties combine
 *     cleanly while later clips deterministically override conflicting properties.
 */
export function evaluateComponentPosesAtTime(
  animations: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateComponentMotionOptions,
): MotionPoseMap {
  const policyEntries = resolveComponentClipsPlaybackPolicy(animations, options);
  if (policyEntries.length === 0) return {};
  const activeEntries = options?.clipIds
    ? policyEntries.filter((entry) => options.clipIds!.has(entry.clip.id))
    : policyEntries.filter((entry) => entry.effectiveAutoplay);
  if (activeEntries.length === 0) return {};
  // Fast path: single active clip avoids intermediate layer array & composition overhead
  if (activeEntries.length === 1) {
    const { clip, effectiveLoop } = activeEntries[0];
    const sampleTime = resolveClipSampleTimeMs(clip.durationMs, timeMs, effectiveLoop);
    return evaluateClipAtTime(clip, sampleTime);
  }
  const layers: MotionPoseLayer[] = [];
  for (let i = 0; i < activeEntries.length; i += 1) {
    const { clip, effectiveLoop } = activeEntries[i];
    const sampleTime = resolveClipSampleTimeMs(clip.durationMs, timeMs, effectiveLoop);
    const poses = evaluateClipAtTime(clip, sampleTime);
    if (Object.keys(poses).length === 0) continue;
    layers.push({
      id: clip.id,
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: 1,
      poses,
    });
  }
  return composeMotionPoseLayers(layers);
}

/**
 * Evaluates ALL active animation clips of a `ComponentDefinition` at `timeMs` and applies
 * the composed `MotionPoseMap` to `document` without mutating the canonical AST.
 */
export function evaluateComponentDocumentAtTime(
  document: FolioDocument,
  animations: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateComponentMotionOptions,
): FolioDocument {
  const poses = evaluateComponentPosesAtTime(animations, timeMs, options);
  if (Object.keys(poses).length === 0) return document;
  return applyAnimatedPosesToDocument(document, poses);
}

export interface EvaluateClipsOptions {
  /** When true, only evaluates clips with `autoplay: true` (default: false). */
  readonly autoplayOnly?: boolean;
  /**
   * When true, samples clips directly at `Math.max(0, timeMs)` without modulo-wrapping
   * looping clips at `timeMs === durationMs` (used by timeline playhead scrubbing).
   */
  readonly exactTime?: boolean;
}

/**
 * Evaluates one or more `AnimationClip`s at `timeMs` using canonical clip order,
 * independent per-clip duration/loop sampling (`resolveClipSampleTimeMs`), and
 * deterministic last-clip-wins composition (`composeMotionPoseLayers`).
 */
export function evaluateClipsAtTime(
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateClipsOptions,
): MotionPoseMap {
  if (!clips || clips.length === 0) return {};
  const activeClips = options?.autoplayOnly
    ? clips.filter(
        (clip) =>
          clip.autoplay &&
          (clip.tracks.length > 0 || (clip.motionPaths !== undefined && clip.motionPaths.length > 0)),
      )
    : clips.filter(
        (clip) =>
          clip.tracks.length > 0 || (clip.motionPaths !== undefined && clip.motionPaths.length > 0),
      );
  if (activeClips.length === 0) return {};
  const exactTime = options?.exactTime === true;
  if (activeClips.length === 1) {
    const clip = activeClips[0];
    const sampleTime = exactTime
      ? Math.max(0, timeMs)
      : resolveClipSampleTimeMs(clip.durationMs, timeMs, clip.loop);
    return evaluateClipAtTime(clip, sampleTime);
  }
  const layers: MotionPoseLayer[] = [];
  for (let i = 0; i < activeClips.length; i += 1) {
    const clip = activeClips[i];
    const sampleTime = exactTime
      ? Math.max(0, timeMs)
      : resolveClipSampleTimeMs(clip.durationMs, timeMs, clip.loop);
    const poses = evaluateClipAtTime(clip, sampleTime);
    if (Object.keys(poses).length === 0) continue;
    layers.push({
      id: clip.id,
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: 1,
      poses,
    });
  }
  return composeMotionPoseLayers(layers);
}

/**
 * Evaluates multiple `AnimationClip`s at `timeMs` and applies the composed `MotionPoseMap`
 * to `document` without mutating canonical AST state.
 */
export function evaluateDocumentClipsAtTime(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateClipsOptions,
): FolioDocument {
  const poses = evaluateClipsAtTime(clips, timeMs, options);
  if (Object.keys(poses).length === 0) return document;
  return applyAnimatedPosesToDocument(document, poses);
}

export interface EvaluateDocumentWithRigsOptions extends EvaluateClipsOptions {
  /** Blend mode for `rig-fk` pose layers (default `'override'`). */
  readonly rigBlendMode?: MotionBlendMode;
  /** Normalized weight for `rig-fk` pose layers in `[0, 1]` (default `1`). */
  readonly rigWeight?: number;
  /** Explicit priority for `rig-fk` layers (default `MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk']` = 200). */
  readonly rigPriority?: number;
  /** Explicit priority for `keyframe-clip` layers (default `MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip']` = 100). */
  readonly clipPriority?: number;
  /** Seconds since the previous simulation tick; omit to leave spring simulation inactive. */
  readonly secondaryMotionDeltaSeconds?: number;
  /** Stateful spring snapshots keyed by rig ID (or instance-scoped rig ID for components). */
  readonly secondaryMotionStates?: Readonly<Record<string, SecondaryMotionState>>;
  /** Global and per-rig spring tuning, overridden by each bone's persisted settings. */
  readonly secondaryMotionSettings?: SecondaryMotionSettings;
  /** Optional expression/blink/gaze/viseme input per rig, evaluated before spring and FK. */
  readonly facialAnimationInputsByRigId?: FacialAnimationInputsByRigId;
}

export interface UnifiedMotionRigEvaluationResult {
  readonly timeMs: number;
  readonly document: FolioDocument;
  readonly poses: MotionPoseMap;
  readonly layers: readonly MotionPoseLayer[];
  readonly rigs: DocumentRigsEvaluationResult;
  /** Non-fatal vector path skinning diagnostics for the transient geometry stage. */
  readonly pathSkinningDiagnostics?: readonly PathSkinningIssue[];
  /** Updated fixed-step spring snapshots; pass these back to the next evaluation frame. */
  readonly secondaryMotionStates?: Readonly<Record<string, SecondaryMotionState>>;
}

/**
 * Evaluates a `FolioDocument` through the Unified Motion Runtime combining:
 *   1. Base AST transforms (`document.nodes`)
 *   2. Keyframe clips (`source: 'keyframe-clip'`, default priority 100)
 *   3. Native Rig FK (`source: 'rig-fk'`, default priority 200)
 *
 * Non-destructive: never mutates `document` or `document.rigs`.
 */
export function evaluateDocumentWithRigsAtTime(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  rigPosesByRigId: Readonly<DocumentRigPoseInput> = {},
  options: EvaluateDocumentWithRigsOptions = {},
): UnifiedMotionRigEvaluationResult {
  const clipPriority = options.clipPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip'];
  const rigPriority = options.rigPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk'];

  const layers: MotionPoseLayer[] = [];

  if (clips && clips.length > 0) {
    const clipPoses = evaluateClipsAtTime(clips, timeMs, options);
    if (Object.keys(clipPoses).length > 0) {
      layers.push({
        id: 'keyframe-clips',
        source: 'keyframe-clip',
        blendMode: 'override',
        weight: 1,
        coordinateSpace: 'absolute',
        priority: clipPriority,
        poses: clipPoses,
      });
    }
  }

  const clipBonePoses =
    clips && clips.length > 0
      ? evaluateClipsBonePosesAtTime(clips, timeMs, {
          exactTime: options.exactTime,
          autoplayOnly: options.autoplayOnly,
        })
      : {};
  const effectiveRigPoses = mergeDocumentRigPoses(clipBonePoses, rigPosesByRigId);
  const facialRigPoses = evaluateFacialAnimationForRigs(
    document.rigs,
    effectiveRigPoses,
    options.facialAnimationInputsByRigId,
  );
  const secondaryMotion = evaluateSecondaryMotionForRigs(
    document.rigs,
    facialRigPoses,
    options.secondaryMotionStates,
    options.secondaryMotionDeltaSeconds,
    options.secondaryMotionSettings,
    (rigId) => rigId,
  );

  const rigs = evaluateDocumentRigsFk(document, secondaryMotion.rigPoses, {
    blendMode: options.rigBlendMode ?? 'override',
    weight: options.rigWeight ?? 1,
    priority: rigPriority,
  });

  for (let i = 0; i < rigs.poseLayers.length; i += 1) {
    layers.push(rigs.poseLayers[i]);
  }

  if (layers.length === 0) {
    const skinned = applyRigPathSkinningToDocument(document, document, rigs.results);
    return {
      timeMs,
      document: skinned.document,
      poses: {},
      layers: [],
      rigs,
      pathSkinningDiagnostics: skinned.diagnostics,
      ...(secondaryMotion.states ? { secondaryMotionStates: secondaryMotion.states } : {}),
    };
  }

  const hierarchy = getPreparedTransformHierarchy(document.nodes);
  const poses = composeMotionPoseLayers(layers, {
    baseNodesById: hierarchy.nodeById,
  });
  const posedDocument = applyAnimatedPosesToDocument(document, poses);
  const skinned = applyRigPathSkinningToDocument(document, posedDocument, rigs.results);

  return {
    timeMs,
    document: skinned.document,
    poses,
    layers,
    rigs,
    pathSkinningDiagnostics: skinned.diagnostics,
    ...(secondaryMotion.states ? { secondaryMotionStates: secondaryMotion.states } : {}),
  };
}
