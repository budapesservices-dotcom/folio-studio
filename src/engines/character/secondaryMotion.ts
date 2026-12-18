import type { BonePose, RigDefinition, RigPoseMap } from '../../core/document/types';

export interface BoneSpringConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly maxRotationDeg: number;
  readonly maxTranslationPx: number;
  /** Strength of inertial lag driven by Character Controller root velocity/acceleration. */
  readonly inertiaStrength: number;
}

export interface SecondaryMotionKinematics {
  readonly rootVelocityX?: number;
  readonly rootVelocityY?: number;
  readonly rootAccelerationX?: number;
  readonly rootAccelerationY?: number;
}

export interface SecondaryMotionConfig {
  readonly fixedStepMs: number;
  readonly maxSubSteps: number;
  readonly defaultSpring: BoneSpringConfig;
  readonly perBone?: Readonly<Record<string, Partial<BoneSpringConfig>>>;
}

export interface BoneSpringState {
  readonly rotationDeg: number;
  readonly rotationVelocity: number;
  readonly translateX: number;
  readonly translateVelocityX: number;
  readonly translateY: number;
  readonly translateVelocityY: number;
}

export interface SecondaryMotionState {
  readonly accumulatorMs: number;
  readonly bones: Readonly<Record<string, BoneSpringState>>;
}

export interface SecondaryMotionResult {
  readonly state: SecondaryMotionState;
  /** Full pose values for spring-enabled bones, ready to merge over sampled animation poses. */
  readonly poses: RigPoseMap;
  readonly simulatedSteps: number;
}

export const DEFAULT_SECONDARY_MOTION_CONFIG: SecondaryMotionConfig = Object.freeze({
  fixedStepMs: 1000 / 120,
  maxSubSteps: 12,
  defaultSpring: {
    stiffness: 165,
    damping: 23,
    mass: 1,
    maxRotationDeg: 55,
    maxTranslationPx: 24,
    inertiaStrength: 0.75,
  },
});

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const finite = (value: number | undefined, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % 360;
  if (delta > 180) delta -= 360;
  if (delta < -180) delta += 360;
  return delta;
}

function integrateSpring(
  position: number,
  velocity: number,
  target: number,
  config: BoneSpringConfig,
  deltaSeconds: number,
  maxOffset: number,
): { position: number; velocity: number } {
  const mass = Math.max(0.05, finite(config.mass, 1));
  const stiffness = clamp(finite(config.stiffness, 165), 0, 2400);
  const damping = clamp(finite(config.damping, 23), 0, 160);
  const offset = clamp(target - position, -maxOffset, maxOffset);
  const acceleration = (offset * stiffness - velocity * damping) / mass;
  const nextVelocity = clamp(velocity + acceleration * deltaSeconds, -4000, 4000);
  const nextPosition = position + nextVelocity * deltaSeconds;
  return {
    position: clamp(nextPosition, target - maxOffset, target + maxOffset),
    velocity: nextPosition <= target - maxOffset || nextPosition >= target + maxOffset ? 0 : nextVelocity,
  };
}

function readPose(pose: Readonly<BonePose> | undefined) {
  return {
    rotationDeg: finite(pose?.rotationDeg, 0),
    translateX: finite(pose?.translateX, 0),
    translateY: finite(pose?.translateY, 0),
  };
}

export function createSecondaryMotionState(): SecondaryMotionState {
  return { accumulatorMs: 0, bones: {} };
}

/**
 * Applies a damped spring to the animated target of every bone with
 * capabilities.elasticSpring enabled. State is caller-owned and immutable;
 * resetting playback means passing createSecondaryMotionState() again.
 */
export function stepSecondaryMotion(
  rig: RigDefinition,
  targetPoses: Readonly<RigPoseMap> | undefined,
  state: SecondaryMotionState | undefined,
  dtMs: number,
  options: Partial<SecondaryMotionConfig> = {},
  kinematics: SecondaryMotionKinematics = {},
): SecondaryMotionResult {
  const config: SecondaryMotionConfig = {
    ...DEFAULT_SECONDARY_MOTION_CONFIG,
    ...options,
    defaultSpring: { ...DEFAULT_SECONDARY_MOTION_CONFIG.defaultSpring, ...(options.defaultSpring ?? {}) },
    perBone: options.perBone ?? {},
  };
  const fixedStepMs = clamp(finite(config.fixedStepMs, 1000 / 120), 1, 1000 / 30);
  const maxSubSteps = Math.round(clamp(finite(config.maxSubSteps, 12), 1, 64));
  const safeDelta = clamp(finite(dtMs, 0), 0, 250);
  const sourceState = state ?? createSecondaryMotionState();
  let accumulatorMs = clamp(finite(sourceState.accumulatorMs, 0), 0, fixedStepMs * maxSubSteps) + safeDelta;
  const bones: Record<string, BoneSpringState> = {};
  const poses: RigPoseMap = {};
  let simulatedSteps = 0;

  const enabledBones = rig.bones.filter((bone) => bone.capabilities?.elasticSpring === true);
  for (const bone of enabledBones) {
    const target = readPose(targetPoses?.[bone.id]);
    const previous = sourceState.bones[bone.id] ?? {
      rotationDeg: target.rotationDeg,
      rotationVelocity: 0,
      translateX: target.translateX,
      translateVelocityX: 0,
      translateY: target.translateY,
      translateVelocityY: 0,
    };
    bones[bone.id] = { ...previous };
  }

  while (accumulatorMs >= fixedStepMs && simulatedSteps < maxSubSteps) {
    const deltaSeconds = fixedStepMs / 1000;
    for (const bone of enabledBones) {
      const target = readPose(targetPoses?.[bone.id]);
      const spring = {
        ...config.defaultSpring,
        ...(config.perBone?.[bone.id] ?? {}),
      };
      const current = bones[bone.id];
      const inertiaStrength = clamp(finite(spring.inertiaStrength, 0.75), 0, 3);
      // Root acceleration creates a small counter-rotation; root velocity creates
      // translational lag. This gives spring bones body-follow behavior without
      // tying the solver to DOM transforms or a particular character controller.
      const inertialRotation = clamp(
        -finite(kinematics.rootAccelerationX, 0) * 0.0008 * inertiaStrength,
        -Math.max(0.1, spring.maxRotationDeg),
        Math.max(0.1, spring.maxRotationDeg),
      );
      const inertialX = clamp(
        -finite(kinematics.rootVelocityX, 0) * 0.015 * inertiaStrength,
        -Math.max(0.1, spring.maxTranslationPx),
        Math.max(0.1, spring.maxTranslationPx),
      );
      const inertialY = clamp(
        -finite(kinematics.rootVelocityY, 0) * 0.012 * inertiaStrength,
        -Math.max(0.1, spring.maxTranslationPx),
        Math.max(0.1, spring.maxTranslationPx),
      );
      const rotationTarget = target.rotationDeg + inertialRotation;
      const rotation = integrateSpring(
        current.rotationDeg,
        current.rotationVelocity,
        current.rotationDeg + shortestAngleDelta(current.rotationDeg, rotationTarget),
        spring,
        deltaSeconds,
        Math.max(0.1, spring.maxRotationDeg),
      );
      const tx = integrateSpring(
        current.translateX,
        current.translateVelocityX,
        target.translateX + inertialX,
        spring,
        deltaSeconds,
        Math.max(0.1, spring.maxTranslationPx),
      );
      const ty = integrateSpring(
        current.translateY,
        current.translateVelocityY,
        target.translateY + inertialY,
        spring,
        deltaSeconds,
        Math.max(0.1, spring.maxTranslationPx),
      );
      bones[bone.id] = {
        rotationDeg: rotation.position,
        rotationVelocity: rotation.velocity,
        translateX: tx.position,
        translateVelocityX: tx.velocity,
        translateY: ty.position,
        translateVelocityY: ty.velocity,
      };
    }
    accumulatorMs -= fixedStepMs;
    simulatedSteps += 1;
  }

  if (accumulatorMs >= fixedStepMs) accumulatorMs %= fixedStepMs;

  for (const bone of enabledBones) {
    const springPose = bones[bone.id];
    const target = targetPoses?.[bone.id] ?? {};
    poses[bone.id] = {
      ...target,
      rotationDeg: springPose.rotationDeg,
      translateX: springPose.translateX,
      translateY: springPose.translateY,
    };
  }

  return {
    state: { accumulatorMs, bones },
    poses,
    simulatedSteps,
  };
}
