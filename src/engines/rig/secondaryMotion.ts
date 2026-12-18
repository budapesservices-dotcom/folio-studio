import {
  evaluateRigFk,
  type RigEvaluationOptions,
  type RigEvaluationResult,
} from './fkEvaluator';
import type {
  BoneElasticSpringSettings,
  BonePose,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';

export type { BoneElasticSpringSettings } from '../../core/document/types';

export interface SecondaryMotionSettings {
  readonly fixedStepS?: number;
  readonly maxSubSteps?: number;
  readonly maxFrameDeltaS?: number;
  readonly defaults?: BoneElasticSpringSettings;
  readonly boneOverrides?: Readonly<Record<string, BoneElasticSpringSettings>>;
}

export interface SpringChannelState {
  readonly value: number;
  readonly velocity: number;
  readonly initialized: boolean;
}

export interface BoneSecondaryMotionState {
  readonly rotation: SpringChannelState;
  readonly translateX: SpringChannelState;
  readonly translateY: SpringChannelState;
}

export interface SecondaryMotionState {
  readonly accumulatorS: number;
  readonly bones: Readonly<Record<string, BoneSecondaryMotionState>>;
  readonly tick: number;
}

export interface SecondaryMotionResult {
  readonly state: SecondaryMotionState;
  /** Copy of the input pose map with spring-driven channels replaced. */
  readonly poses: RigPoseMap;
  readonly simulatedBones: number;
  readonly substeps: number;
  readonly droppedTimeS: number;
}

const DEFAULT_SETTINGS: Required<BoneElasticSpringSettings> = {
  mass: 1,
  stiffness: 170,
  damping: 24,
  gravityX: 0,
  gravityY: 0,
  rotation: true,
  translation: true,
  maxTranslationOffsetPx: 240,
  maxRotationOffsetDeg: 180,
};

const DEFAULT_STEP_S = 1 / 120;
const DEFAULT_MAX_SUBSTEPS = 8;
const DEFAULT_MAX_FRAME_DELTA_S = 0.25;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveBoneSettings(
  settings: SecondaryMotionSettings,
  boneId: string,
  stored: BoneElasticSpringSettings | undefined,
): Required<BoneElasticSpringSettings> {
  const source = {
    ...DEFAULT_SETTINGS,
    ...settings.defaults,
    ...stored,
    ...settings.boneOverrides?.[boneId],
  };
  return {
    mass: clamp(finite(source.mass, DEFAULT_SETTINGS.mass), 0.01, 100),
    stiffness: clamp(finite(source.stiffness, DEFAULT_SETTINGS.stiffness), 0, 5000),
    damping: clamp(finite(source.damping, DEFAULT_SETTINGS.damping), 0, 500),
    gravityX: clamp(finite(source.gravityX, 0), -2000, 2000),
    gravityY: clamp(finite(source.gravityY, 0), -2000, 2000),
    rotation: source.rotation !== false,
    translation: source.translation !== false,
    maxTranslationOffsetPx: clamp(
      finite(source.maxTranslationOffsetPx, DEFAULT_SETTINGS.maxTranslationOffsetPx), 0.1, 10000,
    ),
    maxRotationOffsetDeg: clamp(
      finite(source.maxRotationOffsetDeg, DEFAULT_SETTINGS.maxRotationOffsetDeg), 0.1, 1440,
    ),
  };
}

function createChannel(value: number): SpringChannelState {
  return { value, velocity: 0, initialized: true };
}

function advanceChannel(
  previous: SpringChannelState | undefined,
  target: number,
  dt: number,
  mass: number,
  stiffness: number,
  damping: number,
  gravity: number,
  maxOffset: number,
): SpringChannelState {
  const safeTarget = Number.isFinite(target) ? target : 0;
  if (!previous?.initialized) return createChannel(safeTarget);
  const offset = previous.value - safeTarget;
  const clampedPosition = clamp(offset, -maxOffset, maxOffset) + safeTarget;
  const velocity = clamp(finite(previous.velocity, 0), -20000, 20000);
  const acceleration = (stiffness * (safeTarget - clampedPosition) - damping * velocity) / mass + gravity;
  const nextVelocity = clamp(velocity + acceleration * dt, -20000, 20000);
  const nextValue = clamp(clampedPosition + nextVelocity * dt, safeTarget - maxOffset, safeTarget + maxOffset);
  return {
    value: Number.isFinite(nextValue) ? nextValue : safeTarget,
    velocity: Number.isFinite(nextVelocity) ? nextVelocity : 0,
    initialized: true,
  };
}

function emptyBoneState(): BoneSecondaryMotionState {
  return {
    rotation: { value: 0, velocity: 0, initialized: false },
    translateX: { value: 0, velocity: 0, initialized: false },
    translateY: { value: 0, velocity: 0, initialized: false },
  };
}

export function createSecondaryMotionState(): SecondaryMotionState {
  return { accumulatorS: 0, bones: {}, tick: 0 };
}

/** Clears velocity and re-seeds active spring channels from the currently sampled pose. */
export function resetSecondaryMotionState(
  rig: RigDefinition,
  targetPoses: Readonly<RigPoseMap> = {},
): SecondaryMotionState {
  const bones: Record<string, BoneSecondaryMotionState> = {};
  for (const bone of rig.bones) {
    if (!bone.capabilities.elasticSpring) continue;
    const pose = targetPoses[bone.id] ?? {};
    bones[bone.id] = {
      rotation: createChannel(finite(pose.rotationDeg, 0)),
      translateX: createChannel(finite(pose.translateX, 0)),
      translateY: createChannel(finite(pose.translateY, 0)),
    };
  }
  return { accumulatorS: 0, bones, tick: 0 };
}

/**
 * Simulates elastic bones with a deterministic fixed-step spring-damper solver.
 * The authored animation pose is the moving equilibrium; velocity, damping,
 * per-bone gravity and clamps create inertial follow-through. Source clips and
 * the authored RigDefinition are never mutated.
 */
export function stepSecondaryMotion(
  rig: RigDefinition,
  targetPoses: Readonly<RigPoseMap>,
  previous: SecondaryMotionState,
  deltaSeconds: number,
  settings: SecondaryMotionSettings = {},
): SecondaryMotionResult {
  const fixedStepS = clamp(finite(settings.fixedStepS, DEFAULT_STEP_S), 1 / 1000, 1 / 30);
  const maxSubSteps = Math.round(clamp(finite(settings.maxSubSteps, DEFAULT_MAX_SUBSTEPS), 1, 32));
  const maxFrameDeltaS = clamp(finite(settings.maxFrameDeltaS, DEFAULT_MAX_FRAME_DELTA_S), 1 / 30, 1);
  const frameDelta = clamp(finite(deltaSeconds, 0), 0, maxFrameDeltaS);
  const accumulated = Math.max(0, finite(previous.accumulatorS, 0)) + frameDelta;
  const maxAccumulated = fixedStepS * maxSubSteps;
  const bounded = Math.min(accumulated, maxAccumulated);
  const droppedTimeS = Math.max(0, accumulated - bounded);
  const substeps = Math.min(maxSubSteps, Math.floor((bounded + 1e-8) / fixedStepS));
  const accumulatorS = Math.max(0, bounded - substeps * fixedStepS);

  const active = rig.bones.filter((bone) => bone.capabilities.elasticSpring);
  const bones: Record<string, BoneSecondaryMotionState> = { ...previous.bones };
  const poses: RigPoseMap = {};
  for (const [boneId, pose] of Object.entries(targetPoses)) poses[boneId] = { ...pose };

  for (const bone of active) {
    const target: BonePose = targetPoses[bone.id] ?? {};
    const settingsForBone = resolveBoneSettings(
      settings,
      bone.id,
      bone.capabilities.elasticSpringSettings,
    );
    let spring = bones[bone.id] ?? emptyBoneState();

    if (substeps > 0) {
      for (let step = 0; step < substeps; step += 1) {
        const dt = fixedStepS;
        if (settingsForBone.rotation) {
          spring = {
            ...spring,
            rotation: advanceChannel(
              spring.rotation,
              finite(target.rotationDeg, 0),
              dt,
              settingsForBone.mass,
              settingsForBone.stiffness,
              settingsForBone.damping,
              0,
              settingsForBone.maxRotationOffsetDeg,
            ),
          };
        }
        if (settingsForBone.translation) {
          spring = {
            ...spring,
            translateX: advanceChannel(
              spring.translateX,
              finite(target.translateX, 0),
              dt,
              settingsForBone.mass,
              settingsForBone.stiffness,
              settingsForBone.damping,
              settingsForBone.gravityX,
              settingsForBone.maxTranslationOffsetPx,
            ),
            translateY: advanceChannel(
              spring.translateY,
              finite(target.translateY, 0),
              dt,
              settingsForBone.mass,
              settingsForBone.stiffness,
              settingsForBone.damping,
              settingsForBone.gravityY,
              settingsForBone.maxTranslationOffsetPx,
            ),
          };
        }
      }
    } else if (
      !spring.rotation.initialized ||
      !spring.translateX.initialized ||
      !spring.translateY.initialized
    ) {
      spring = {
        rotation: spring.rotation.initialized ? spring.rotation : createChannel(finite(target.rotationDeg, 0)),
        translateX: spring.translateX.initialized ? spring.translateX : createChannel(finite(target.translateX, 0)),
        translateY: spring.translateY.initialized ? spring.translateY : createChannel(finite(target.translateY, 0)),
      };
    }

    bones[bone.id] = spring;
    poses[bone.id] = {
      ...target,
      ...(settingsForBone.rotation ? { rotationDeg: spring.rotation.value } : {}),
      ...(settingsForBone.translation
        ? { translateX: spring.translateX.value, translateY: spring.translateY.value }
        : {}),
    };
  }

  return {
    state: {
      accumulatorS,
      bones,
      tick: Math.max(0, Math.floor(previous.tick)) + substeps,
    },
    poses,
    simulatedBones: active.length,
    substeps,
    droppedTimeS,
  };
}


export interface SecondaryMotionRigEvaluationResult extends SecondaryMotionResult {
  readonly evaluation: RigEvaluationResult;
}

/** Runs the secondary spring layer immediately before the canonical native FK evaluator. */
export function evaluateRigWithSecondaryMotion(
  rig: RigDefinition,
  targetPoses: Readonly<RigPoseMap>,
  previous: SecondaryMotionState,
  deltaSeconds: number,
  evaluationOptions: RigEvaluationOptions = {},
  settings: SecondaryMotionSettings = {},
): SecondaryMotionRigEvaluationResult {
  const secondary = stepSecondaryMotion(rig, targetPoses, previous, deltaSeconds, settings);
  const evaluation = evaluateRigFk(rig, secondary.poses, evaluationOptions);
  return { ...secondary, evaluation };
}
