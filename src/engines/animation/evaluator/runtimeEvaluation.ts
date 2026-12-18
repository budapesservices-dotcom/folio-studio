import type {
  AnimationClip,
  ComponentDefinition,
  DocumentRigPoseInput,
  FolioDocument,
  RigDefinition,
  RigPoseMap,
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
  evaluateClipBonePosesAtTime,
  evaluateClipsBonePosesAtTime,
  mergeDocumentRigPoses,
} from '../boneAnimation';
import { getPreparedTransformHierarchy } from '../transformHierarchy';
import { applyRigPathSkinningToDocument } from '../../rig/pathSkinningRuntime';
import type { PathSkinningIssue } from '../../rig/pathSkinningKernel';
import {
  createSecondaryMotionState,
  stepSecondaryMotion,
  type SecondaryMotionSettings,
  type SecondaryMotionState,
} from '../../rig/secondaryMotion';
import {
  evaluateDocumentRigsFk,
  scopeBoneId,
  scopeNodeId,
  scopeRigId,
  type DocumentRigsEvaluationResult,
  type EvaluatedBoneState,
  type RigEvaluationResult,
} from '../../rig/fkEvaluator';
import { clamp } from './math';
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

type SecondaryMotionRigPassResult = {
  readonly rigPoses: Readonly<DocumentRigPoseInput>;
  readonly states?: Readonly<Record<string, SecondaryMotionState>>;
};

/**
 * Adds stateful secondary motion between clip sampling and native FK.
 * State keys are supplied by the caller so component instances can remain isolated.
 */
function evaluateSecondaryMotionForRigs(
  rigs: readonly RigDefinition[] | undefined,
  sourceRigPoses: Readonly<DocumentRigPoseInput>,
  previousStates: Readonly<Record<string, SecondaryMotionState>> | undefined,
  deltaSeconds: number | undefined,
  settings: SecondaryMotionSettings | undefined,
  stateKeyForRig: (rigId: string) => string,
): SecondaryMotionRigPassResult {
  if (typeof deltaSeconds !== 'number' || !Number.isFinite(deltaSeconds) || !rigs?.length) {
    return { rigPoses: sourceRigPoses };
  }

  let rigPoses: Record<string, RigPoseMap> | undefined;
  let states: Record<string, SecondaryMotionState> | undefined;
  for (let i = 0; i < rigs.length; i += 1) {
    const rig = rigs[i];
    if (!rig.bones.some((bone) => bone.capabilities.elasticSpring)) continue;
    const stateKey = stateKeyForRig(rig.id);
    const previous = previousStates?.[stateKey] ?? createSecondaryMotionState();
    const result = stepSecondaryMotion(
      rig,
      sourceRigPoses[rig.id] ?? {},
      previous,
      deltaSeconds,
      settings,
    );
    if (result.simulatedBones === 0) continue;
    if (!rigPoses) rigPoses = { ...sourceRigPoses };
    if (!states) states = { ...previousStates };
    rigPoses[rig.id] = result.poses;
    states[stateKey] = result.state;
  }
  return {
    rigPoses: rigPoses ?? sourceRigPoses,
    ...(states ? { states } : {}),
  };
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
  const secondaryMotion = evaluateSecondaryMotionForRigs(
    document.rigs,
    effectiveRigPoses,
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

export interface EvaluateComponentInstanceWithRigsOptions
  extends EvaluateDocumentWithRigsOptions,
    EvaluateComponentMotionOptions {
  /**
   * When false, skips evaluating `component.animations` while still evaluating
   * `component.document.rigs` (used when a canvas instance has rigs but no active
   * animation playback clock). Defaults to `true`.
   */
  readonly evaluateAnimations?: boolean;
}

export interface ComponentInstanceRigEvaluationResult extends UnifiedMotionRigEvaluationResult {
  readonly instancePath: string;
  /** Identical poses keyed by instance-scoped runtime IDs (`${instancePath}__${nodeId}`). */
  readonly scopedPoses: MotionPoseMap;
}

function scopeDocumentRigsEvaluationResult(
  baseRigs: DocumentRigsEvaluationResult,
  instancePath: string,
): DocumentRigsEvaluationResult {
  if (baseRigs.results.length === 0) {
    return baseRigs;
  }

  const results: RigEvaluationResult[] = [];
  const resultsByRigId: Record<string, RigEvaluationResult> = {};
  const poseLayers: MotionPoseLayer[] = [];

  for (let i = 0; i < baseRigs.results.length; i += 1) {
    const src = baseRigs.results[i];
    const scopedRig = scopeRigId(instancePath, src.rigId);

    const scopedBonesById: Record<string, EvaluatedBoneState> = {};
    for (const boneId in src.bonesById) {
      const boneState = src.bonesById[boneId];
      scopedBonesById[boneId] = {
        ...boneState,
        scopedBoneId: scopeBoneId(instancePath, boneState.boneId),
      };
    }

    const scopedBoundPoses: MotionPoseMap = {};
    for (const nodeId in src.boundNodePoses) {
      scopedBoundPoses[scopeNodeId(instancePath, nodeId)] = { ...src.boundNodePoses[nodeId] };
    }

    const scopedLayer: MotionPoseLayer = {
      ...src.poseLayer,
      id: `rig-fk:${scopedRig}`,
      poses: scopedBoundPoses,
    };

    const scopedResult: RigEvaluationResult = {
      ...src,
      scopedRigId: scopedRig,
      instancePath,
      bonesById: scopedBonesById,
      boundNodePoses: scopedBoundPoses,
      poseLayer: scopedLayer,
    };

    results.push(scopedResult);
    resultsByRigId[src.rigId] = scopedResult;
    if (scopedResult.valid) {
      poseLayers.push(scopedLayer);
    }
  }

  return {
    results,
    resultsByRigId,
    poseLayers,
    diagnostics: baseRigs.diagnostics,
  };
}

/**
 * Evaluates a `ComponentDefinition`'s animations + native rigs strictly isolated for a
 * single Component Instance path (`inst-1` or nested `outer__inner`) in ONE unified pass:
 *   1. Base Component AST (`component.document`)
 *   2. Component Keyframe Motion Clips (using canonical `evaluateComponentPosesAtTime` policy)
 *   3. Native Rig FK (single evaluation pass, zero duplicate FK work)
 *   4. Priority-ordered pose composition (`composeMotionPoseLayers`)
 *   5. Non-destructive application onto the instance document + instance-scoped runtime IDs
 *
 * Never mutates `component.document` or leaks state into sibling instances.
 */
export function evaluateComponentInstanceWithRigsAtTime(
  component: ComponentDefinition,
  instancePath: string,
  timeMs: number,
  rigPosesByRigId: Readonly<DocumentRigPoseInput> = {},
  options: EvaluateComponentInstanceWithRigsOptions = {},
): ComponentInstanceRigEvaluationResult {
  if (!instancePath.trim()) {
    throw new Error('evaluateComponentInstanceWithRigsAtTime requires a non-empty instancePath.');
  }

  const clipPriority = options.clipPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip'];
  const rigPriority = options.rigPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk'];
  const layers: MotionPoseLayer[] = [];

  if (options.evaluateAnimations !== false && component.animations && component.animations.length > 0) {
    const clipPoses = evaluateComponentPosesAtTime(component.animations, timeMs, options);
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

  let componentClipBonePoses: DocumentRigPoseInput = {};
  if (options.evaluateAnimations !== false && component.animations && component.animations.length > 0) {
    const resolvedEntries = resolveComponentClipsPlaybackPolicy(component.animations, options);
    const activeEntries = options.clipIds
      ? resolvedEntries.filter((entry) => options.clipIds!.has(entry.clip.id))
      : resolvedEntries.filter((entry) => entry.effectiveAutoplay);
    for (let i = 0; i < activeEntries.length; i += 1) {
      const { clip, effectiveLoop } = activeEntries[i];
      if (!clip.boneTracks || clip.boneTracks.length === 0) continue;
      const sampleTime = options.exactTime
        ? clamp(timeMs, 0, Math.max(1, clip.durationMs))
        : resolveClipSampleTimeMs(clip.durationMs, timeMs, effectiveLoop);
      const nextPoses = evaluateClipBonePosesAtTime(clip, sampleTime, { exactTime: true });
      if (Object.keys(nextPoses).length > 0) {
        componentClipBonePoses = mergeDocumentRigPoses(componentClipBonePoses, nextPoses);
      }
    }
  }
  const effectiveComponentRigPoses = mergeDocumentRigPoses(componentClipBonePoses, rigPosesByRigId);
  const secondaryMotion = evaluateSecondaryMotionForRigs(
    component.document.rigs,
    effectiveComponentRigPoses,
    options.secondaryMotionStates,
    options.secondaryMotionDeltaSeconds,
    options.secondaryMotionSettings,
    (rigId) => scopeRigId(instancePath, rigId),
  );

  const canonicalRigs = evaluateDocumentRigsFk(component.document, secondaryMotion.rigPoses, {
    blendMode: options.rigBlendMode ?? 'override',
    weight: options.rigWeight ?? 1,
    priority: rigPriority,
  });

  for (let i = 0; i < canonicalRigs.poseLayers.length; i += 1) {
    layers.push(canonicalRigs.poseLayers[i]);
  }

  const scopedRigs = scopeDocumentRigsEvaluationResult(canonicalRigs, instancePath);

  if (layers.length === 0) {
    const skinned = applyRigPathSkinningToDocument(component.document, component.document, canonicalRigs.results);
    return {
      timeMs,
      document: skinned.document,
      poses: {},
      layers: [],
      rigs: scopedRigs,
      instancePath,
      scopedPoses: {},
      pathSkinningDiagnostics: skinned.diagnostics,
      ...(secondaryMotion.states ? { secondaryMotionStates: secondaryMotion.states } : {}),
    };
  }

  const hierarchy = getPreparedTransformHierarchy(component.document.nodes);
  const poses = composeMotionPoseLayers(layers, {
    baseNodesById: hierarchy.nodeById,
  });
  const posedDocument = applyAnimatedPosesToDocument(component.document, poses);
  const skinned = applyRigPathSkinningToDocument(component.document, posedDocument, canonicalRigs.results);

  const scopedPoses: MotionPoseMap = {};
  for (const nodeId in poses) {
    scopedPoses[scopeNodeId(instancePath, nodeId)] = { ...poses[nodeId] };
  }

  return {
    timeMs,
    document: skinned.document,
    poses,
    layers,
    rigs: scopedRigs,
    instancePath,
    scopedPoses,
    pathSkinningDiagnostics: skinned.diagnostics,
    ...(secondaryMotion.states ? { secondaryMotionStates: secondaryMotion.states } : {}),
  };
}
