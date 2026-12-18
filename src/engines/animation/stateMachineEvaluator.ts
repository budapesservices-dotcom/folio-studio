import {
  STATE_MACHINE_EXIT_STATE_ID,
  type AnimationClip,
  type AnimationStateMachine,
  type AnimationStateNode,
  type BonePose,
  type ComponentDefinition,
  type DesignNode,
  type DocumentRigPoseInput,
  type FolioDocument,
  type RigPoseMap,
  type RigDefinition,
} from '../../core/document/types';
import {
  evaluateClipBonePosesAtTime,
  interpolateBonePose,
  mergeDocumentRigPoses,
} from './boneAnimation';
import { resolveClipSampleTimeMs } from './clipResolver';
import {
  applyAnimatedPosesToDocument,
  evaluateClipAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateDocumentWithRigsAtTime,
  getDefaultNodePropertyValue,
  type ComponentInstanceRigEvaluationResult,
  type EvaluateDocumentWithRigsOptions,
  type UnifiedMotionRigEvaluationResult,
} from './evaluator';
import { composeMotionPoseLayers } from './preparedClip';
import {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  type AnimatedNodePose,
  type MotionPoseLayer,
  type MotionPoseMap,
  type MotionBlendMode,
} from './runtimeContracts';
import { getPreparedTransformHierarchy } from './transformHierarchy';
import { solveRigIk } from '../rig/ikSolver';
import { stepSecondaryMotion, type SecondaryMotionConfig, type SecondaryMotionKinematics, type SecondaryMotionState } from '../character/secondaryMotion';
import { evaluateFacialAnimation, type FacialAnimationInput, type FacialAnimationResult } from '../character/facialAnimation';
import { applyRigPathSkinningToDocument } from '../rig/pathSkinningRuntime';
import { resolveBlend2DWeights } from './blendSpace2D';
import {
  evaluateDocumentRigsFk,
  evaluateRigFk,
  scopeBoneId,
  scopeNodeId,
  scopeRigId,
  type DocumentRigsEvaluationResult,
  type EvaluatedBoneState,
  type RigEvaluationResult,
} from '../rig/fkEvaluator';
import {
  getPreparedStateMachine,
  resolveStateEffectiveLoop,
  STATE_MACHINE_SNAPSHOT_SOURCE_ID,
  stepStateMachine,
  type ActiveStateTransition,
  type StateMachineFrozenPoseSnapshot,
  type StateMachineRuntimeState,
  type StateMachineStepEvent,
  type StateMachineStepInputs,
  type StateMachineRecoveryWarning,
} from './stateMachine';

 
function applyRuntimeRigRootAnchors(
  document: FolioDocument,
  anchors: Readonly<Record<string, { readonly x: number; readonly y: number; readonly rotationDeg?: number }>> | undefined,
): FolioDocument {
  if (!anchors || !document.rigs?.length) return document;
  let changed = false;
  const rigs = document.rigs.map((rig) => {
    const anchor = anchors[rig.id];
    if (!anchor || !Number.isFinite(anchor.x) || !Number.isFinite(anchor.y)) return rig;
    const nextAnchor = {
      ...rig.rootAnchor,
      x: anchor.x,
      y: anchor.y,
      ...(Number.isFinite(anchor.rotationDeg) ? { rotationDeg: anchor.rotationDeg } : {}),
    };
    if (
      nextAnchor.x === rig.rootAnchor.x &&
      nextAnchor.y === rig.rootAnchor.y &&
      nextAnchor.rotationDeg === rig.rootAnchor.rotationDeg
    ) return rig;
    changed = true;
    return { ...rig, rootAnchor: nextAnchor };
  });
  return changed ? { ...document, rigs } : document;
}

function applySecondaryAndFacialPoseLayers(
  rigs: readonly RigDefinition[] | undefined,
  sourcePoses: Readonly<DocumentRigPoseInput>,
  dtMs: number,
  options: Pick<EvaluateStateMachineDocumentOptions, 'secondaryMotionStates' | 'secondaryMotionConfig' | 'secondaryMotionKinematics' | 'facialByRigId'>,
): {
  readonly poses: DocumentRigPoseInput;
  readonly secondaryMotionStates: Readonly<Record<string, SecondaryMotionState>>;
  readonly facialResults: Readonly<Record<string, FacialAnimationResult>>;
} {
  const poses: DocumentRigPoseInput = {};
  for (const [rigId, rigPoses] of Object.entries(sourcePoses)) poses[rigId] = { ...rigPoses };
  const secondaryMotionStates: Record<string, SecondaryMotionState> = {
    ...(options.secondaryMotionStates ?? {}),
  };
  const facialResults: Record<string, FacialAnimationResult> = {};
  if (!rigs?.length) return { poses, secondaryMotionStates, facialResults };

  for (const rig of rigs) {
    let rigPoses = poses[rig.id] ?? {};
    if (rig.bones.some((bone) => bone.capabilities?.elasticSpring === true)) {
      const spring = stepSecondaryMotion(
        rig,
        rigPoses,
        secondaryMotionStates[rig.id],
        dtMs,
        options.secondaryMotionConfig,
        options.secondaryMotionKinematics?.[rig.id],
      );
      secondaryMotionStates[rig.id] = spring.state;
      rigPoses = { ...rigPoses, ...spring.poses };
    }
    const facialInput = options.facialByRigId?.[rig.id];
    if (facialInput) {
      const facial = evaluateFacialAnimation(rig, facialInput, rigPoses);
      facialResults[rig.id] = facial;
      rigPoses = { ...rigPoses, ...facial.poses };
    }
    if (Object.keys(rigPoses).length > 0) poses[rig.id] = rigPoses;
  }

  return { poses, secondaryMotionStates, facialResults };
}

function hasSecondaryOrFacialRigMotion(
  rigs: readonly RigDefinition[] | undefined,
  facialByRigId: Readonly<Record<string, FacialAnimationInput>> | undefined,
): boolean {
  return Boolean(
    rigs?.some((rig) => rig.bones.some((bone) => bone.capabilities?.elasticSpring === true)) ||
    (facialByRigId && Object.keys(facialByRigId).length > 0),
  );
}

const EMPTY_BONE_POSE: Readonly<BonePose> = Object.freeze({});

/**
 * Pure pre-FK joint-space bone pose blending between two `DocumentRigPoseInput` maps.
 * Bones animated on only one side smoothly interpolate from/to their neutral identity rest delta.
 */
export function blendDocumentRigPoses(
  fromPoses: Readonly<DocumentRigPoseInput>,
  toPoses: Readonly<DocumentRigPoseInput>,
  alpha: number,
): DocumentRigPoseInput {
  const clampedAlpha = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 0));
  if (clampedAlpha <= 0) {
    return mergeDocumentRigPoses(fromPoses, undefined);
  }
  if (clampedAlpha >= 1) {
    return mergeDocumentRigPoses(undefined, toPoses);
  }

  const blended: DocumentRigPoseInput = {};
  const rigIds = new Set<string>([...Object.keys(fromPoses), ...Object.keys(toPoses)]);

  for (const rigId of rigIds) {
    const fromRig = fromPoses[rigId] ?? {};
    const toRig = toPoses[rigId] ?? {};
    const boneIds = new Set<string>([...Object.keys(fromRig), ...Object.keys(toRig)]);
    if (boneIds.size === 0) continue;

    const rigResult: RigPoseMap = {};
    for (const boneId of boneIds) {
      const fromPose = fromRig[boneId] ?? EMPTY_BONE_POSE;
      const toPose = toRig[boneId] ?? EMPTY_BONE_POSE;
      rigResult[boneId] = interpolateBonePose(fromPose, toPose, clampedAlpha);
    }
    blended[rigId] = rigResult;
  }

  return blended;
}

const VISUAL_NUMERIC_KEYS: ReadonlyArray<keyof AnimatedNodePose & import('../../core/document/types').AnimatableProperty> = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'scale',
  'radius',
  'strokeWidth',
  'layerBlur',
  'backdropBlur',
  'shadowOffsetX',
  'shadowOffsetY',
  'shadowBlur',
  'shadowSpread',
  'shadowOpacity',
  'brightness',
  'contrast',
  'saturate',
  'grayscale',
  'trimStart',
  'trimEnd',
  'trimOffset',
  'motionPathProgress',
  'motionPathStart',
  'motionPathEnd',
  'motionPathOffset',
];

function getNodeBaseNumericChannel(
  node: DesignNode | undefined,
  key: keyof AnimatedNodePose & import('../../core/document/types').AnimatableProperty,
): number | undefined {
  if (!node) return undefined;
  const val = getDefaultNodePropertyValue(node, key);
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

/**
 * Converts an absolute sampled state pose into a base-relative additive layer.
 * Discrete channels (fill, stroke, Path Morph and trim mode) are deliberately
 * omitted: additive composition is numeric-only and must never fall back to override.
 */
function convertAbsoluteVisualPosesToAdditive(
  poses: Readonly<MotionPoseMap>,
  baseNodesById: ReadonlyMap<string, DesignNode>,
): MotionPoseMap {
  const additive: MotionPoseMap = {};
  for (const nodeId in poses) {
    const source = poses[nodeId];
    if (!source) continue;
    const baseNode = baseNodesById.get(nodeId);
    const target: AnimatedNodePose = {};
    for (let i = 0; i < VISUAL_NUMERIC_KEYS.length; i += 1) {
      const key = VISUAL_NUMERIC_KEYS[i];
      const value = source[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) continue;
      if (key === 'scale') {
        // The canonical compositor interprets scale as a multiplier around 1.
        target.scale = value;
        continue;
      }
      const baseValue = getNodeBaseNumericChannel(baseNode, key);
      if (baseValue !== undefined) {
        (target as Record<string, unknown>)[key] = value - baseValue;
      }
    }
    if (Object.keys(target).length > 0) additive[nodeId] = target;
  }
  return additive;
}

function resolveStateMachineOutputBlendMode(
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
): MotionBlendMode {
  const targetStateId = runtimeState.activeTransition?.toStateId ??
    (runtimeState.exited ? runtimeState.exitHeldStateId : runtimeState.activeStateId);
  const targetState = targetStateId
    ? machine.states.find((state) => state.id === targetStateId)
    : undefined;
  if (machine.layer?.blendMode) return machine.layer.blendMode;
  return targetState?.blendMode === 'additive' ? 'additive' : 'override';
}

function resolveStateMachineLayerWeight(
  machine: AnimationStateMachine,
  parameters: Readonly<Record<string, boolean | number>>,
): number {
  const baseWeight = Math.min(1, Math.max(0, machine.layer?.weight ?? 1));
  const parameterId = machine.layer?.weightParameterId;
  if (!parameterId) return baseWeight;

  const parameter = machine.parameters.find((candidate) => candidate.id === parameterId);
  if (!parameter) return baseWeight;
  const rawValue = parameters[parameterId];
  if (parameter.type === 'boolean') {
    const booleanValue = typeof rawValue === 'boolean' ? rawValue : parameter.defaultValue;
    return baseWeight * (booleanValue ? 1 : 0);
  }
  if (parameter.type !== 'number') return baseWeight;

  const value = typeof rawValue === 'number' && Number.isFinite(rawValue)
    ? rawValue
    : parameter.defaultValue;
  const min = parameter.min ?? 0;
  const max = parameter.max ?? 1;
  const normalized = max > min ? (value - min) / (max - min) : (value >= max ? 1 : 0);
  return baseWeight * Math.min(1, Math.max(0, normalized));
}

function filterDocumentRigPoseInputsByBoneMask(
  sourcePoses: Readonly<DocumentRigPoseInput>,
  boneMask: Readonly<Record<string, readonly string[]>> | undefined,
): DocumentRigPoseInput {
  if (!boneMask) return sourcePoses as DocumentRigPoseInput;
  const filtered: DocumentRigPoseInput = {};
  for (const rigId of Object.keys(boneMask)) {
    const sourceRigPoses = sourcePoses[rigId];
    if (!sourceRigPoses) continue;
    const allowedBoneIds = new Set(boneMask[rigId] ?? []);
    if (allowedBoneIds.size === 0) continue;
    const rigPoses: RigPoseMap = {};
    for (const boneId of allowedBoneIds) {
      const pose = sourceRigPoses[boneId];
      if (pose) rigPoses[boneId] = pose;
    }
    if (Object.keys(rigPoses).length > 0) filtered[rigId] = rigPoses;
  }
  return filtered;
}

function filterRigPoseLayersByBoneMask(
  poseLayers: readonly MotionPoseLayer[],
  rigs: readonly RigDefinition[] | undefined,
  boneMask: Readonly<Record<string, readonly string[]>> | undefined,
): MotionPoseLayer[] {
  if (!boneMask) return [...poseLayers];
  const allowedNodeIds = new Set<string>();
  for (const rig of rigs ?? []) {
    const allowedBoneIds = new Set(boneMask[rig.id] ?? []);
    if (allowedBoneIds.size === 0) continue;
    for (const binding of rig.bindings) {
      if (allowedBoneIds.has(binding.boneId)) allowedNodeIds.add(binding.targetNodeId);
    }
  }
  return poseLayers
    .map((layer) => {
      const poses: MotionPoseMap = {};
      for (const nodeId in layer.poses) {
        if (allowedNodeIds.has(nodeId)) poses[nodeId] = layer.poses[nodeId];
      }
      return { ...layer, poses };
    })
    .filter((layer) => Object.keys(layer.poses).length > 0);
}

/**
 * State Machine rig constraints run after state/transition/Blend Space blending
 * and before canonical final FK. Order is IK → Follow → Aim.
 */
function hasActiveStateMachineRigConstraints(machine: AnimationStateMachine): boolean {
  return Boolean(
    machine.ikConstraints?.some((constraint) => constraint.enabled !== false && (constraint.weight ?? 1) > 0) ||
    machine.followConstraints?.some((constraint) => constraint.enabled !== false && (constraint.weight ?? 1) > 0) ||
    machine.aimConstraints?.some((constraint) => constraint.enabled !== false && (constraint.weight ?? 1) > 0)
  );
}

function normalizeConstraintAngle(degrees: number): number {
  const normalized = ((degrees + 180) % 360 + 360) % 360 - 180;
  return normalized <= -180 ? 180 : normalized;
}

function resolveBoneMaskIkChainLength(
  rig: RigDefinition,
  endEffectorBoneId: string,
  boneMask: readonly string[] | undefined,
  requestedChainLength: number | undefined,
): number | undefined {
  if (!boneMask) return requestedChainLength;
  const allowedBoneIds = new Set(boneMask);
  const boneById = new Map(rig.bones.map((bone) => [bone.id, bone]));
  let cursor = boneById.get(endEffectorBoneId);
  let allowedChainLength = 0;
  while (cursor && allowedBoneIds.has(cursor.id)) {
    allowedChainLength += 1;
    cursor = cursor.parentBoneId ? boneById.get(cursor.parentBoneId) : undefined;
  }
  if (allowedChainLength === 0) return 0;
  const requested = requestedChainLength === undefined
    ? allowedChainLength
    : Math.max(1, Math.floor(requestedChainLength));
  return Math.min(requested, allowedChainLength);
}

function applyWeightedRigSolve(
  target: DocumentRigPoseInput,
  rigId: string,
  current: Readonly<RigPoseMap>,
  solved: Readonly<RigPoseMap>,
  chainBoneIds: readonly string[],
  weight: number,
): void {
  if (weight >= 1) {
    target[rigId] = solved as RigPoseMap;
    return;
  }
  const blended: RigPoseMap = { ...current };
  for (const boneId of chainBoneIds) {
    blended[boneId] = interpolateBonePose(
      current[boneId] ?? EMPTY_BONE_POSE,
      solved[boneId] ?? EMPTY_BONE_POSE,
      weight,
    );
  }
  target[rigId] = blended;
}

function applyStateMachineRigConstraints(
  machine: AnimationStateMachine,
  rigs: readonly RigDefinition[] | undefined,
  sourcePoses: Readonly<DocumentRigPoseInput>,
  parameters: Readonly<Record<string, boolean | number>>,
): DocumentRigPoseInput {
  const ikConstraints = machine.ikConstraints ?? [];
  const followConstraints = machine.followConstraints ?? [];
  const aimConstraints = machine.aimConstraints ?? [];
  const maskedSourcePoses = filterDocumentRigPoseInputsByBoneMask(sourcePoses, machine.layer?.boneMask);
  if (!hasActiveStateMachineRigConstraints(machine) || !rigs?.length) {
    return maskedSourcePoses;
  }

  const rigById = new Map(rigs.map((rig) => [rig.id, rig]));
  const result: DocumentRigPoseInput = {};
  for (const rigId of Object.keys(maskedSourcePoses)) {
    result[rigId] = { ...(maskedSourcePoses[rigId] ?? {}) };
  }
  const isBoneAllowed = (rigId: string, boneId: string): boolean =>
    !machine.layer?.boneMask || (machine.layer.boneMask[rigId] ?? []).includes(boneId);

  const parameterById = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));
  for (const constraint of ikConstraints) {
    if (constraint.enabled === false || (constraint.weight ?? 1) <= 0) continue;
    const rig = rigById.get(constraint.rigId);
    if (!rig || !isBoneAllowed(constraint.rigId, constraint.endEffectorBoneId)) continue;
    const parameterX = parameterById.get(constraint.targetXParameterId);
    const parameterY = parameterById.get(constraint.targetYParameterId);
    if (parameterX?.type !== 'number' || parameterY?.type !== 'number') continue;

    const rawX = parameters[constraint.targetXParameterId];
    const rawY = parameters[constraint.targetYParameterId];
    const targetX = typeof rawX === 'number' && Number.isFinite(rawX) ? rawX : parameterX.defaultValue;
    const targetY = typeof rawY === 'number' && Number.isFinite(rawY) ? rawY : parameterY.defaultValue;
    const currentRigPoses = result[rig.id] ?? {};
    const maskedChainLength = resolveBoneMaskIkChainLength(
      rig,
      constraint.endEffectorBoneId,
      machine.layer?.boneMask?.[rig.id],
      constraint.chainLength,
    );
    if (maskedChainLength === 0) continue;
    const solved = solveRigIk(rig, {
      endEffectorBoneId: constraint.endEffectorBoneId,
      target: { x: targetX, y: targetY },
      initialPoses: currentRigPoses,
      ...(maskedChainLength !== undefined ? { chainLength: maskedChainLength } : {}),
      ...(constraint.maxIterations !== undefined ? { maxIterations: constraint.maxIterations } : {}),
      ...(constraint.tolerancePx !== undefined ? { tolerancePx: constraint.tolerancePx } : {}),
      ...(constraint.damping !== undefined ? { damping: constraint.damping } : {}),
    });
    if (!solved.valid) continue;

    applyWeightedRigSolve(
      result, rig.id, currentRigPoses, solved.poses, solved.chainBoneIds,
      Math.min(1, Math.max(0, constraint.weight ?? 1)),
    );
  }

  for (const constraint of followConstraints) {
    if (constraint.enabled === false || (constraint.weight ?? 1) <= 0) continue;
    const rig = rigById.get(constraint.rigId);
    if (!rig || !isBoneAllowed(constraint.rigId, constraint.boneId)) continue;
    const parameterX = parameterById.get(constraint.targetXParameterId);
    const parameterY = parameterById.get(constraint.targetYParameterId);
    if (parameterX?.type !== 'number' || parameterY?.type !== 'number') continue;
    const rawX = parameters[constraint.targetXParameterId];
    const rawY = parameters[constraint.targetYParameterId];
    const targetX = typeof rawX === 'number' && Number.isFinite(rawX) ? rawX : parameterX.defaultValue;
    const targetY = typeof rawY === 'number' && Number.isFinite(rawY) ? rawY : parameterY.defaultValue;
    const currentRigPoses = result[rig.id] ?? {};
    const solved = solveRigIk(rig, {
      endEffectorBoneId: constraint.boneId,
      target: { x: targetX, y: targetY },
      initialPoses: currentRigPoses,
      chainLength: 1,
      ...(constraint.maxIterations !== undefined ? { maxIterations: constraint.maxIterations } : {}),
      ...(constraint.tolerancePx !== undefined ? { tolerancePx: constraint.tolerancePx } : {}),
      ...(constraint.damping !== undefined ? { damping: constraint.damping } : {}),
    });
    if (!solved.valid) continue;
    applyWeightedRigSolve(
      result, rig.id, currentRigPoses, solved.poses, solved.chainBoneIds,
      Math.min(1, Math.max(0, constraint.weight ?? 1)),
    );
  }

  for (const constraint of aimConstraints) {
    if (constraint.enabled === false || (constraint.weight ?? 1) <= 0) continue;
    const rig = rigById.get(constraint.rigId);
    if (!rig || !isBoneAllowed(constraint.rigId, constraint.boneId)) continue;
    const bone = rig.bones.find((candidate) => candidate.id === constraint.boneId);
    if (!bone || (bone.joint.type !== 'hinge' && bone.joint.type !== 'free')) continue;
    const parameterX = parameterById.get(constraint.targetXParameterId);
    const parameterY = parameterById.get(constraint.targetYParameterId);
    if (parameterX?.type !== 'number' || parameterY?.type !== 'number') continue;
    const rawX = parameters[constraint.targetXParameterId];
    const rawY = parameters[constraint.targetYParameterId];
    const targetX = typeof rawX === 'number' && Number.isFinite(rawX) ? rawX : parameterX.defaultValue;
    const targetY = typeof rawY === 'number' && Number.isFinite(rawY) ? rawY : parameterY.defaultValue;
    const currentRigPoses = result[rig.id] ?? {};
    const evaluated = evaluateRigFk(rig, currentRigPoses);
    const boneState = evaluated.valid ? evaluated.bonesById[constraint.boneId] : undefined;
    if (!boneState) continue;
    const dx = targetX - boneState.headX;
    const dy = targetY - boneState.headY;
    if (dx * dx + dy * dy <= 1e-10) continue;
    const desiredWorldAngle = Math.atan2(dy, dx) * 180 / Math.PI + (constraint.offsetDeg ?? 0);
    const delta = normalizeConstraintAngle(desiredWorldAngle - boneState.worldRotationDeg);
    const weight = Math.min(1, Math.max(0, constraint.weight ?? 1));
    if (Math.abs(delta) <= 1e-8 || weight <= 0) continue;
    const currentBonePose = currentRigPoses[constraint.boneId] ?? EMPTY_BONE_POSE;
    const localRotation = boneState.clampedLocalPose.rotationDeg;
    result[rig.id] = {
      ...currentRigPoses,
      [constraint.boneId]: {
        ...currentBonePose,
        rotationDeg: localRotation + delta * weight,
      },
    };
  }

  return filterDocumentRigPoseInputsByBoneMask(result, machine.layer?.boneMask);
}

function convertRigResultsToAdditive(
  rigs: DocumentRigsEvaluationResult,
  baseNodesById: ReadonlyMap<string, DesignNode>,
): DocumentRigsEvaluationResult {
  const results = rigs.results.map((result) => {
    const poseLayer: MotionPoseLayer = {
      ...result.poseLayer,
      blendMode: 'additive',
      coordinateSpace: 'delta',
      poses: convertAbsoluteVisualPosesToAdditive(result.poseLayer.poses, baseNodesById),
    };
    return { ...result, poseLayer };
  });
  const resultsByRigId: Record<string, RigEvaluationResult> = {};
  for (const result of results) resultsByRigId[result.rigId] = result;
  return {
    ...rigs,
    results,
    resultsByRigId,
    poseLayers: results.filter((result) => result.valid).map((result) => result.poseLayer),
  };
}


/**
 * Composes a cross-fade between `fromPoses` and `toPoses` at eased weight `alpha` in `[0, 1]`
 * using FOLIO's canonical `composeMotionPoseLayers`. Properties animated only in `fromPoses`
 * smoothly fade back to their canonical AST base value as `alpha -> 1`.
 */
export function blendVisualMotionPoses(
  baseNodesById: ReadonlyMap<string, DesignNode>,
  fromPoses: Readonly<MotionPoseMap>,
  toPoses: Readonly<MotionPoseMap>,
  alpha: number,
): MotionPoseMap {
  const clampedAlpha = Math.min(1, Math.max(0, Number.isFinite(alpha) ? alpha : 0));
  const hasFrom = Object.keys(fromPoses).length > 0;
  const hasTo = Object.keys(toPoses).length > 0;
  if (!hasFrom && !hasTo) return {};
  if (clampedAlpha <= 0) return hasFrom ? { ...fromPoses } : {};
  if (clampedAlpha >= 1) return hasTo ? { ...toPoses } : {};

  // Build destination pose map supplemented with canonical AST base values for any
  // numeric channel animated in `fromPoses` but absent in `toPoses`, ensuring exact
  // linear `from * (1 - alpha) + base * alpha` fade-out via composeMotionPoseLayers.
  const augmentedToPoses: MotionPoseMap = {};
  for (const nodeId in toPoses) {
    augmentedToPoses[nodeId] = { ...toPoses[nodeId] };
  }
  for (const nodeId in fromPoses) {
    const fromNodePose = fromPoses[nodeId];
    if (!fromNodePose) continue;
    const baseNode = baseNodesById.get(nodeId);
    let toNodePose = augmentedToPoses[nodeId];
    for (let i = 0; i < VISUAL_NUMERIC_KEYS.length; i += 1) {
      const key = VISUAL_NUMERIC_KEYS[i];
      if (fromNodePose[key] !== undefined && toNodePose?.[key] === undefined) {
        const baseVal = getNodeBaseNumericChannel(baseNode, key);
        if (baseVal !== undefined) {
          if (!toNodePose) {
            toNodePose = {};
            augmentedToPoses[nodeId] = toNodePose;
          }
          (toNodePose as Record<string, unknown>)[key] = baseVal;
        }
      }
    }
  }

  const layers: MotionPoseLayer[] = [];
  if (hasFrom) {
    layers.push({
      id: 'sm-transition-from',
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: 1,
      coordinateSpace: 'absolute',
      priority: 100,
      poses: fromPoses as MotionPoseMap,
    });
  }
  if (Object.keys(augmentedToPoses).length > 0) {
    layers.push({
      id: 'sm-transition-to',
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: clampedAlpha,
      coordinateSpace: 'absolute',
      priority: 101,
      poses: augmentedToPoses,
    });
  }

  return composeMotionPoseLayers(layers, { baseNodesById });
}

function sampleClipVisualAndBonePoses(
  clip: AnimationClip | undefined,
  timeMs: number,
  isLoop: boolean,
): StateMachineFrozenPoseSnapshot {
  if (!clip) {
    return { visualPoses: {}, bonePoses: {} };
  }
  const sampleTimeMs = resolveClipSampleTimeMs(clip.durationMs, timeMs, isLoop);
  const visualPoses = evaluateClipAtTime(clip, sampleTimeMs);
  const bonePoses = evaluateClipBonePosesAtTime(clip, sampleTimeMs, { exactTime: true });
  return { visualPoses, bonePoses };
}

function resolveStateBlendLoop(
  stateNode: AnimationStateNode | undefined,
  clipsById: ReadonlyMap<string, AnimationClip>,
): boolean {
  if (!stateNode) return false;
  if (stateNode.playbackMode === 'loop') return true;
  if (stateNode.playbackMode === 'once' || stateNode.playbackMode === 'hold') return false;
  if (!stateNode.blend1D && !stateNode.blend2D) {
    return Boolean(stateNode.clipId && clipsById.get(stateNode.clipId)?.loop);
  }
  const entries = stateNode.blend1D?.entries ?? stateNode.blend2D?.entries ?? [];
  return entries.every((entry) => Boolean(clipsById.get(entry.clipId)?.loop));
}

function sampleStateVisualAndBonePoses(
  stateNode: AnimationStateNode | undefined,
  timeMs: number,
  isLoop: boolean,
  parameters: Readonly<Record<string, boolean | number>>,
  machine: AnimationStateMachine,
  clipsById: ReadonlyMap<string, AnimationClip>,
  baseNodesById: ReadonlyMap<string, DesignNode>,
): StateMachineFrozenPoseSnapshot {
  if (stateNode?.blend2D) {
    const availableEntries = stateNode.blend2D.entries.filter((entry) => clipsById.has(entry.clipId));
    const weights = resolveBlend2DWeights(stateNode.blend2D, machine.parameters, parameters, availableEntries);
    if (weights.length === 0) return { visualPoses: {}, bonePoses: {} };
    // The blend timeline must not change when the query lands exactly on a point
    // (which intentionally returns a single weighted entry).
    let durationMs = 1;
    for (const entry of availableEntries) durationMs = Math.max(durationMs, clipsById.get(entry.clipId)?.durationMs ?? 0);
    const normalizedTime = isLoop
      ? ((timeMs % durationMs) + durationMs) % durationMs / durationMs
      : Math.max(0, Math.min(1, timeMs / durationMs));
    let accumulatedWeight = 0;
    let blended: StateMachineFrozenPoseSnapshot | null = null;
    for (const { entry, weight } of weights) {
      const clip = clipsById.get(entry.clipId);
      if (!clip) continue;
      const snapshot = sampleClipVisualAndBonePoses(clip, normalizedTime * clip.durationMs, isLoop);
      if (!blended || accumulatedWeight <= 0) {
        blended = snapshot;
        accumulatedWeight = weight;
        continue;
      }
      const alpha = weight / (accumulatedWeight + weight);
      blended = {
        visualPoses: blendVisualMotionPoses(baseNodesById, blended.visualPoses, snapshot.visualPoses, alpha),
        bonePoses: blendDocumentRigPoses(blended.bonePoses, snapshot.bonePoses, alpha),
      };
      accumulatedWeight += weight;
    }
    return blended ?? { visualPoses: {}, bonePoses: {} };
  }

  if (!stateNode?.blend1D) {
    const clip = stateNode?.clipId ? clipsById.get(stateNode.clipId) : undefined;
    return sampleClipVisualAndBonePoses(clip, timeMs, isLoop);
  }

  const blend = stateNode.blend1D;
  const parameter = machine.parameters.find((candidate) =>
    candidate.id === blend.parameterId && candidate.type === 'number',
  );
  const rawValue = parameters[blend.parameterId];
  const blendValue = typeof rawValue === 'number' && Number.isFinite(rawValue)
    ? rawValue
    : parameter && parameter.type === 'number' ? parameter.defaultValue : blend.entries[0].threshold;

  const availableEntries = blend.entries.filter((entry) => clipsById.has(entry.clipId));
  if (availableEntries.length === 0) return { visualPoses: {}, bonePoses: {} };
  if (availableEntries.length === 1) {
    const onlyClip = clipsById.get(availableEntries[0].clipId);
    return sampleClipVisualAndBonePoses(onlyClip, timeMs, isLoop);
  }

  let durationMs = 1;
  for (const entry of availableEntries) {
    durationMs = Math.max(durationMs, clipsById.get(entry.clipId)?.durationMs ?? 0);
  }
  const normalizedTime = isLoop
    ? ((timeMs % durationMs) + durationMs) % durationMs / durationMs
    : Math.max(0, Math.min(1, timeMs / durationMs));

  let lower = availableEntries[0];
  let upper = availableEntries[availableEntries.length - 1];
  let alpha = 0;
  if (blendValue <= lower.threshold) {
    upper = lower;
  } else if (blendValue >= upper.threshold) {
    lower = upper;
  } else {
    for (let i = 0; i < availableEntries.length - 1; i += 1) {
      const candidateA = availableEntries[i];
      const candidateB = availableEntries[i + 1];
      if (blendValue >= candidateA.threshold && blendValue <= candidateB.threshold) {
        lower = candidateA;
        upper = candidateB;
        alpha = (blendValue - candidateA.threshold) / (candidateB.threshold - candidateA.threshold);
        break;
      }
    }
  }

  const clipA = clipsById.get(lower.clipId);
  const clipB = clipsById.get(upper.clipId);
  const snapshotA = sampleClipVisualAndBonePoses(
    clipA,
    normalizedTime * (clipA?.durationMs ?? durationMs),
    isLoop,
  );
  if (lower.id === upper.id || !clipB) return snapshotA;

  const snapshotB = sampleClipVisualAndBonePoses(
    clipB,
    normalizedTime * clipB.durationMs,
    isLoop,
  );
  return {
    visualPoses: blendVisualMotionPoses(
      baseNodesById,
      snapshotA.visualPoses,
      snapshotB.visualPoses,
      alpha,
    ),
    bonePoses: blendDocumentRigPoses(snapshotA.bonePoses, snapshotB.bonePoses, alpha),
  };
}

function sampleCurrentRuntimePoses(
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  clipsById: ReadonlyMap<string, AnimationClip>,
  baseNodesById: ReadonlyMap<string, DesignNode>,
): StateMachineFrozenPoseSnapshot {
  const prepared = getPreparedStateMachine(machine);

  if (runtimeState.exited) {
    if (runtimeState.exitBehaviorApplied === 'hold-last-pose') {
      if (runtimeState.exitHeldStateId) {
        return sampleStateVisualAndBonePoses(
          prepared.statesById.get(runtimeState.exitHeldStateId),
          runtimeState.exitHeldTimeMs,
          runtimeState.exitHeldLoop,
          runtimeState.exitHeldParameters ?? runtimeState.parameters,
          machine,
          clipsById,
          baseNodesById,
        );
      }
      if (runtimeState.exitHeldClipId) {
        const heldClip = clipsById.get(runtimeState.exitHeldClipId);
        return sampleClipVisualAndBonePoses(heldClip, runtimeState.exitHeldTimeMs, runtimeState.exitHeldLoop);
      }
    }
    return { visualPoses: {}, bonePoses: {} };
  }

  const transition: ActiveStateTransition | null = runtimeState.activeTransition;
  if (transition) {
    let fromSnapshot: StateMachineFrozenPoseSnapshot;
    if (transition.fromStateId === STATE_MACHINE_SNAPSHOT_SOURCE_ID) {
      if (transition.fromFrozenPose) {
        fromSnapshot = transition.fromFrozenPose;
      } else if (transition.fromInterruptedBlend) {
        const desc = transition.fromInterruptedBlend;
        const innerFromState = desc.fromStateId
          ? prepared.statesById.get(desc.fromStateId)
          : undefined;
        const innerToState = desc.toStateId
          ? prepared.statesById.get(desc.toStateId)
          : undefined;
        const innerFrom = innerFromState
          ? sampleStateVisualAndBonePoses(
              innerFromState,
              desc.fromTimeMs,
              desc.fromLoop,
              desc.fromParameters ?? runtimeState.parameters,
              machine,
              clipsById,
              baseNodesById,
            )
          : sampleClipVisualAndBonePoses(
              desc.fromClipId ? clipsById.get(desc.fromClipId) : undefined,
              desc.fromTimeMs,
              desc.fromLoop,
            );
        const innerTo = innerToState
          ? sampleStateVisualAndBonePoses(
              innerToState,
              desc.toTimeMs,
              desc.toLoop,
              desc.toParameters ?? runtimeState.parameters,
              machine,
              clipsById,
              baseNodesById,
            )
          : sampleClipVisualAndBonePoses(
              desc.toClipId ? clipsById.get(desc.toClipId) : undefined,
              desc.toTimeMs,
              desc.toLoop,
            );
        fromSnapshot = {
          visualPoses: blendVisualMotionPoses(
            baseNodesById,
            innerFrom.visualPoses,
            innerTo.visualPoses,
            desc.alpha,
          ),
          bonePoses: blendDocumentRigPoses(innerFrom.bonePoses, innerTo.bonePoses, desc.alpha),
        };
      } else {
        fromSnapshot = { visualPoses: {}, bonePoses: {} };
      }
    } else {
      fromSnapshot = sampleStateVisualAndBonePoses(
        prepared.statesById.get(transition.fromStateId),
        transition.fromStateTimeMs,
        transition.fromStateLoop,
        runtimeState.parameters,
        machine,
        clipsById,
        baseNodesById,
      );
    }

    const toSnapshot =
      transition.toStateId === STATE_MACHINE_EXIT_STATE_ID
        ? prepared.exitBehavior === 'reset-to-rest'
          ? { visualPoses: {}, bonePoses: {} }
          : fromSnapshot
        : sampleStateVisualAndBonePoses(
            prepared.statesById.get(transition.toStateId),
            transition.toStateTimeMs,
            transition.toStateLoop,
            runtimeState.parameters,
            machine,
            clipsById,
            baseNodesById,
          );

    return {
      visualPoses: blendVisualMotionPoses(
        baseNodesById,
        fromSnapshot.visualPoses,
        toSnapshot.visualPoses,
        transition.alpha,
      ),
      bonePoses: blendDocumentRigPoses(fromSnapshot.bonePoses, toSnapshot.bonePoses, transition.alpha),
    };
  }

  if (!runtimeState.activeStateId) {
    return { visualPoses: {}, bonePoses: {} };
  }
  const activeState = prepared.statesById.get(runtimeState.activeStateId);
  const effectiveLoop = resolveStateBlendLoop(activeState, clipsById);
  return sampleStateVisualAndBonePoses(
    activeState,
    runtimeState.activeStateTimeMs,
    effectiveLoop,
    runtimeState.parameters,
    machine,
    clipsById,
    baseNodesById,
  );
}

function resolveCurrentRuntimePoses(
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  clipsById: ReadonlyMap<string, AnimationClip>,
  baseNodesById: ReadonlyMap<string, DesignNode>,
  rigs: readonly RigDefinition[] | undefined,
): StateMachineFrozenPoseSnapshot {
  const snapshot = sampleCurrentRuntimePoses(machine, runtimeState, clipsById, baseNodesById);
  const parameters = runtimeState.exited
    ? runtimeState.exitHeldParameters ?? runtimeState.parameters
    : runtimeState.parameters;
  return {
    ...snapshot,
    bonePoses: applyStateMachineRigConstraints(machine, rigs, snapshot.bonePoses, parameters),
  };
}

function buildClipLookup(clips: readonly AnimationClip[] | undefined): Map<string, AnimationClip> {
  const map = new Map<string, AnimationClip>();
  if (!clips) return map;
  for (let i = 0; i < clips.length; i += 1) {
    map.set(clips[i].id, clips[i]);
  }
  return map;
}

function scopeDocumentRigsResult(
  baseRigs: DocumentRigsEvaluationResult,
  instancePath: string,
): DocumentRigsEvaluationResult {
  if (baseRigs.results.length === 0) return baseRigs;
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

export interface EvaluateStateMachineDocumentOptions extends EvaluateDocumentWithRigsOptions {
  /** Optional interactive transient rig pose overrides (e.g. Pose Tool drags). */
  readonly interactiveRigPoses?: Readonly<DocumentRigPoseInput>;
  /** Runtime-only root-anchor overrides, usually supplied by Character Controller physics. */
  readonly runtimeRigRootAnchors?: Readonly<Record<string, { readonly x: number; readonly y: number; readonly rotationDeg?: number }>>;
  /** Per-rig spring integration state. Kept outside the canonical .flop document. */
  readonly secondaryMotionStates?: Readonly<Record<string, SecondaryMotionState>>;
  readonly secondaryMotionConfig?: Partial<SecondaryMotionConfig>;
  /** Per-rig transient root velocity/acceleration supplied by Character Controller physics. */
  readonly secondaryMotionKinematics?: Readonly<Record<string, SecondaryMotionKinematics>>;
  /** Optional transient face-expression / viseme controls keyed by RigDefinition.id. */
  readonly facialByRigId?: Readonly<Record<string, FacialAnimationInput>>;
}

export interface StateMachineDocumentEvaluationResult extends UnifiedMotionRigEvaluationResult {
  readonly nextState: StateMachineRuntimeState;
  readonly events: readonly StateMachineStepEvent[];
  readonly recoveryWarnings: readonly StateMachineRecoveryWarning[];
  readonly blendedBonePoses: Readonly<DocumentRigPoseInput>;
  readonly secondaryMotionStates: Readonly<Record<string, SecondaryMotionState>>;
  readonly facialResults: Readonly<Record<string, FacialAnimationResult>>;
}

export interface StateMachineComponentInstanceEvaluationResult
  extends ComponentInstanceRigEvaluationResult {
  readonly nextState: StateMachineRuntimeState;
  readonly events: readonly StateMachineStepEvent[];
  readonly recoveryWarnings: readonly StateMachineRecoveryWarning[];
  readonly blendedBonePoses: Readonly<DocumentRigPoseInput>;
  readonly secondaryMotionStates: Readonly<Record<string, SecondaryMotionState>>;
  readonly facialResults: Readonly<Record<string, FacialAnimationResult>>;
}

/**
 * Steps a Page-scoped `AnimationStateMachine` by `dtMs` and evaluates visual tracks +
 * pre-FK joint-space blended Bone Rig poses through FOLIO's Unified Motion Runtime in a single FK pass.
 *
 * Non-destructive: never mutates `document`, `document.rigs`, `clips`, `machine`, or `runtimeState`.
 */
export function evaluateStateMachineOnDocument(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  dtMs: number,
  inputs?: Omit<StateMachineStepInputs, 'captureCurrentPose'>,
  options: EvaluateStateMachineDocumentOptions = {},
): StateMachineDocumentEvaluationResult {
  const runtimeDocument = applyRuntimeRigRootAnchors(document, options.runtimeRigRootAnchors);
  const clipsById = buildClipLookup(clips);
  const hierarchy = getPreparedTransformHierarchy(runtimeDocument.nodes);

  const stepResult = stepStateMachine(machine, runtimeState, clips, dtMs, {
    ...inputs,
    captureCurrentPose: () =>
      resolveCurrentRuntimePoses(machine, runtimeState, clipsById, hierarchy.nodeById, runtimeDocument.rigs),
  });

  const nextState = stepResult.nextState;
  const outputBlendMode = resolveStateMachineOutputBlendMode(machine, nextState);

  // Fast steady-state path: delegate directly to FOLIO's existing Unified Motion Runtime
  if (!nextState.activeTransition && !nextState.exited && nextState.activeStateId) {
    const prepared = getPreparedStateMachine(machine);
    const activeState = prepared.statesById.get(nextState.activeStateId);
    const activeClip = activeState?.clipId ? clipsById.get(activeState.clipId) : undefined;
    if (
      activeClip &&
      machine.layer === undefined &&
      outputBlendMode === 'override' &&
      !hasActiveStateMachineRigConstraints(machine) &&
      !options.runtimeRigRootAnchors &&
      !hasSecondaryOrFacialRigMotion(runtimeDocument.rigs, options.facialByRigId)
    ) {
      const effectiveLoop = resolveStateEffectiveLoop(activeState, activeClip);
      const sampleTimeMs = resolveClipSampleTimeMs(
        activeClip.durationMs,
        nextState.activeStateTimeMs,
        effectiveLoop,
      );
      const clipBonePoses = evaluateClipBonePosesAtTime(activeClip, sampleTimeMs, { exactTime: true });
      const unified = evaluateDocumentWithRigsAtTime(
        runtimeDocument,
        [activeClip],
        sampleTimeMs,
        options.interactiveRigPoses ?? {},
        {
          ...options,
          exactTime: true,
          autoplayOnly: false,
        },
      );
      return {
        ...unified,
        nextState,
        events: stepResult.events,
        recoveryWarnings: stepResult.recoveryWarnings,
        blendedBonePoses: mergeDocumentRigPoses(clipBonePoses, options.interactiveRigPoses),
        secondaryMotionStates: options.secondaryMotionStates ?? {},
        facialResults: {},
      };
    }
  }

  // Blended cross-fade / empty / exited path: blend BonePose in joint space BEFORE calling FK once
  const sampled = sampleCurrentRuntimePoses(machine, nextState, clipsById, hierarchy.nodeById);
  const characterPoses = applySecondaryAndFacialPoseLayers(
    runtimeDocument.rigs,
    mergeDocumentRigPoses(sampled.bonePoses, options.interactiveRigPoses),
    dtMs,
    options,
  );
  const effectiveRigPoses = applyStateMachineRigConstraints(
    machine,
    runtimeDocument.rigs,
    characterPoses.poses,
    nextState.parameters,
  );

  const layerWeight = nextState.layerWeight ?? resolveStateMachineLayerWeight(machine, nextState.parameters);
  const layerPriority = machine.layer?.priority;
  const clipPriority = layerPriority ?? options.clipPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip'];
  const rigPriority = layerPriority ?? options.rigPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk'];

  const layers: MotionPoseLayer[] = [];
  const stateVisualPoses = outputBlendMode === 'additive'
    ? convertAbsoluteVisualPosesToAdditive(sampled.visualPoses, hierarchy.nodeById)
    : sampled.visualPoses;
  if (Object.keys(stateVisualPoses).length > 0) {
    layers.push({
      id: `state-machine:${machine.id}`,
      source: 'keyframe-clip',
      blendMode: outputBlendMode,
      weight: layerWeight,
      coordinateSpace: outputBlendMode === 'additive' ? 'delta' : 'absolute',
      priority: clipPriority,
      poses: stateVisualPoses,
    });
  }

  const canonicalRigs = evaluateDocumentRigsFk(runtimeDocument, effectiveRigPoses, {
    blendMode: options.rigBlendMode ?? 'override',
    weight: (options.rigWeight ?? 1) * layerWeight,
    priority: rigPriority,
  });
  const rigs = outputBlendMode === 'additive'
    ? convertRigResultsToAdditive(canonicalRigs, hierarchy.nodeById)
    : canonicalRigs;

  const composedRigPoseLayers = filterRigPoseLayersByBoneMask(
    rigs.poseLayers,
    runtimeDocument.rigs,
    machine.layer?.boneMask,
  );
  for (let i = 0; i < composedRigPoseLayers.length; i += 1) {
    layers.push(composedRigPoseLayers[i]);
  }

  if (layers.length === 0) {
    const skinned = applyRigPathSkinningToDocument(runtimeDocument, runtimeDocument, canonicalRigs.results);
    return {
      timeMs: nextState.activeStateTimeMs,
      document: skinned.document,
      poses: {},
      layers: [],
      rigs,
      nextState,
      events: stepResult.events,
      recoveryWarnings: stepResult.recoveryWarnings,
      blendedBonePoses: effectiveRigPoses,
      secondaryMotionStates: characterPoses.secondaryMotionStates,
      facialResults: characterPoses.facialResults,
      pathSkinningDiagnostics: skinned.diagnostics,
    };
  }

  const poses = composeMotionPoseLayers(layers, {
    baseNodesById: hierarchy.nodeById,
  });
  const posedDocument = applyAnimatedPosesToDocument(runtimeDocument, poses);
  const skinned = applyRigPathSkinningToDocument(runtimeDocument, posedDocument, canonicalRigs.results);

  return {
    timeMs: nextState.activeStateTimeMs,
    document: skinned.document,
    poses,
    layers,
    rigs,
    nextState,
    events: stepResult.events,
    recoveryWarnings: stepResult.recoveryWarnings,
    blendedBonePoses: effectiveRigPoses,
    secondaryMotionStates: characterPoses.secondaryMotionStates,
    facialResults: characterPoses.facialResults,
    pathSkinningDiagnostics: skinned.diagnostics,
  };
}

/**
 * Steps a Component-scoped `AnimationStateMachine` strictly isolated to `instancePath`
 * (e.g. `inst-hero-1` or nested `outer__inner`) and evaluates visual tracks + pre-FK
 * joint-space blended Bone Rig poses without mutating `component.document` or leaking into sibling instances.
 */
export function evaluateStateMachineOnComponentInstance(
  component: ComponentDefinition,
  instancePath: string,
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  dtMs: number,
  inputs?: Omit<StateMachineStepInputs, 'captureCurrentPose'>,
  options: EvaluateStateMachineDocumentOptions = {},
): StateMachineComponentInstanceEvaluationResult {
  if (!instancePath.trim()) {
    throw new Error('evaluateStateMachineOnComponentInstance requires a non-empty instancePath.');
  }

  const clips = component.animations;
  const runtimeDocument = applyRuntimeRigRootAnchors(component.document, options.runtimeRigRootAnchors);
  const runtimeComponent = runtimeDocument === component.document
    ? component
    : { ...component, document: runtimeDocument };
  const clipsById = buildClipLookup(clips);
  const hierarchy = getPreparedTransformHierarchy(runtimeDocument.nodes);

  const stepResult = stepStateMachine(machine, runtimeState, clips, dtMs, {
    ...inputs,
    captureCurrentPose: () =>
      resolveCurrentRuntimePoses(machine, runtimeState, clipsById, hierarchy.nodeById, runtimeDocument.rigs),
  });

  const nextState = stepResult.nextState;
  const outputBlendMode = resolveStateMachineOutputBlendMode(machine, nextState);

  // Steady-state single-clip fast path delegating directly to evaluateComponentInstanceWithRigsAtTime
  if (!nextState.activeTransition && !nextState.exited && nextState.activeStateId) {
    const prepared = getPreparedStateMachine(machine);
    const activeState = prepared.statesById.get(nextState.activeStateId);
    const activeClip = activeState?.clipId ? clipsById.get(activeState.clipId) : undefined;
    if (
      activeClip &&
      machine.layer === undefined &&
      outputBlendMode === 'override' &&
      !hasActiveStateMachineRigConstraints(machine) &&
      !options.runtimeRigRootAnchors &&
      !hasSecondaryOrFacialRigMotion(runtimeDocument.rigs, options.facialByRigId)
    ) {
      const effectiveLoop = resolveStateEffectiveLoop(activeState, activeClip);
      const sampleTimeMs = resolveClipSampleTimeMs(
        activeClip.durationMs,
        nextState.activeStateTimeMs,
        effectiveLoop,
      );
      const clipBonePoses = evaluateClipBonePosesAtTime(activeClip, sampleTimeMs, { exactTime: true });
      const singleClipComponent: ComponentDefinition = {
        ...component,
        animations: [activeClip],
      };
      const unified = evaluateComponentInstanceWithRigsAtTime(
        singleClipComponent,
        instancePath,
        sampleTimeMs,
        options.interactiveRigPoses ?? {},
        {
          ...options,
          exactTime: true,
          autoplayOnly: false,
        },
      );
      return {
        ...unified,
        nextState,
        events: stepResult.events,
        recoveryWarnings: stepResult.recoveryWarnings,
        blendedBonePoses: mergeDocumentRigPoses(clipBonePoses, options.interactiveRigPoses),
        secondaryMotionStates: options.secondaryMotionStates ?? {},
        facialResults: {},
      };
    }
  }

  // Cross-fade / empty / exited path: single pre-FK pass + instance scoping
  const sampled = sampleCurrentRuntimePoses(machine, nextState, clipsById, hierarchy.nodeById);
  const characterPoses = applySecondaryAndFacialPoseLayers(
    runtimeDocument.rigs,
    mergeDocumentRigPoses(sampled.bonePoses, options.interactiveRigPoses),
    dtMs,
    options,
  );
  const effectiveRigPoses = applyStateMachineRigConstraints(
    machine,
    runtimeDocument.rigs,
    characterPoses.poses,
    nextState.parameters,
  );

  const layerWeight = nextState.layerWeight ?? resolveStateMachineLayerWeight(machine, nextState.parameters);
  const layerPriority = machine.layer?.priority;
  const clipPriority = layerPriority ?? options.clipPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip'];
  const rigPriority = layerPriority ?? options.rigPriority ?? MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk'];

  const layers: MotionPoseLayer[] = [];
  const stateVisualPoses = outputBlendMode === 'additive'
    ? convertAbsoluteVisualPosesToAdditive(sampled.visualPoses, hierarchy.nodeById)
    : sampled.visualPoses;
  if (Object.keys(stateVisualPoses).length > 0) {
    layers.push({
      id: `state-machine:${instancePath}:${machine.id}`,
      source: 'keyframe-clip',
      blendMode: outputBlendMode,
      weight: layerWeight,
      coordinateSpace: outputBlendMode === 'additive' ? 'delta' : 'absolute',
      priority: clipPriority,
      poses: stateVisualPoses,
    });
  }

  const canonicalRigs = evaluateDocumentRigsFk(runtimeDocument, effectiveRigPoses, {
    blendMode: options.rigBlendMode ?? 'override',
    weight: (options.rigWeight ?? 1) * layerWeight,
    priority: rigPriority,
  });

  const finalCanonicalRigs = outputBlendMode === 'additive'
    ? convertRigResultsToAdditive(canonicalRigs, hierarchy.nodeById)
    : canonicalRigs;
  const composedRigPoseLayers = filterRigPoseLayersByBoneMask(
    finalCanonicalRigs.poseLayers,
    runtimeDocument.rigs,
    machine.layer?.boneMask,
  );
  for (let i = 0; i < composedRigPoseLayers.length; i += 1) {
    layers.push(composedRigPoseLayers[i]);
  }
  // Scope only the returned diagnostic/result shape. Composition above must use
  // canonical IDs so the final scopedPoses projection applies the instance prefix once.
  const scopedRigs = scopeDocumentRigsResult(finalCanonicalRigs, instancePath);

  if (layers.length === 0) {
    const skinned = applyRigPathSkinningToDocument(runtimeDocument, runtimeDocument, canonicalRigs.results);
    return {
      timeMs: nextState.activeStateTimeMs,
      document: skinned.document,
      poses: {},
      layers: [],
      rigs: scopedRigs,
      instancePath,
      scopedPoses: {},
      nextState,
      events: stepResult.events,
      recoveryWarnings: stepResult.recoveryWarnings,
      blendedBonePoses: effectiveRigPoses,
      secondaryMotionStates: characterPoses.secondaryMotionStates,
      facialResults: characterPoses.facialResults,
      pathSkinningDiagnostics: skinned.diagnostics,
    };
  }

  const poses = composeMotionPoseLayers(layers, {
    baseNodesById: hierarchy.nodeById,
  });
  const posedDocument = applyAnimatedPosesToDocument(runtimeDocument, poses);
  const skinned = applyRigPathSkinningToDocument(runtimeDocument, posedDocument, canonicalRigs.results);
  const scopedPoses: MotionPoseMap = {};
  for (const nodeId in poses) {
    scopedPoses[scopeNodeId(instancePath, nodeId)] = { ...poses[nodeId] };
  }

  return {
    timeMs: nextState.activeStateTimeMs,
    document: skinned.document,
    poses,
    layers,
    rigs: scopedRigs,
    instancePath,
    scopedPoses,
    nextState,
    events: stepResult.events,
    recoveryWarnings: stepResult.recoveryWarnings,
    blendedBonePoses: effectiveRigPoses,
    secondaryMotionStates: characterPoses.secondaryMotionStates,
    facialResults: characterPoses.facialResults,
    pathSkinningDiagnostics: skinned.diagnostics,
  };
}
