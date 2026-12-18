import type {
  ComponentDefinition,
  DocumentRigPoseInput,
} from '../../../core/document/types';
import {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  type MotionPoseLayer,
  type MotionPoseMap,
} from '../runtimeContracts';
import { composeMotionPoseLayers } from '../preparedClip';
import {
  resolveClipSampleTimeMs,
  resolveComponentClipsPlaybackPolicy,
} from '../clipResolver';
import {
  evaluateClipBonePosesAtTime,
  mergeDocumentRigPoses,
} from '../boneAnimation';
import { getPreparedTransformHierarchy } from '../transformHierarchy';
import { applyRigPathSkinningToDocument } from '../../rig/pathSkinningRuntime';
import {
  evaluateDocumentRigsFk,
  scopeBoneId,
  scopeNodeId,
  scopeRigId,
  type DocumentRigsEvaluationResult,
  type EvaluatedBoneState,
  type RigEvaluationResult,
} from '../../rig/fkEvaluator';
import { evaluateSecondaryMotionForRigs } from './secondaryMotionRuntime';
import { evaluateFacialAnimationForRigs } from './facialAnimationRuntime';
import { clamp } from './math';
import { evaluateComponentPosesAtTime } from './runtimeEvaluation';
import { applyAnimatedPosesToDocument } from './poseApplication';
import type {
  EvaluateComponentMotionOptions,
  EvaluateDocumentWithRigsOptions,
  UnifiedMotionRigEvaluationResult,
} from './runtimeEvaluation';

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
  const facialComponentRigPoses = evaluateFacialAnimationForRigs(
    component.document.rigs,
    effectiveComponentRigPoses,
    options.facialAnimationInputsByRigId,
  );
  const secondaryMotion = evaluateSecondaryMotionForRigs(
    component.document.rigs,
    facialComponentRigPoses,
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
