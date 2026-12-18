/**
 * Per-bone deterministic secondary motion.
 *
 * Bones opt in through the persisted RigBone.capabilities.elasticSpring flag.
 * The solver is fixed-step semi-implicit Euler, uses per-bone spring settings,
 * and returns transient pose deltas without mutating the source rig or animation.
 */
import type { BonePose, RigDefinition, RigPoseMap } from '../../core/document/types';

export interface SecondaryMotionBoneConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly maxRotationDeg: number;
  readonly maxTranslationPx: number;
}

export interface SecondaryMotionBoneState {
  readonly rotationDeg: number;
  readonly angularVelocity: number;
  readonly translateX: number;
  readonly translateY: number;
  readonly velocityX: number;
  readonly velocityY: number;
}

export interface SecondaryMotionRuntimeState {
  readonly rigId: string;
  readonly accumulatorMs: number;
  readonly bones: Readonly<Record<string, SecondaryMotionBoneState>>;
}

export interface SecondaryMotionOptions {
  readonly fixedStepMs?: number;
  readonly maxSubSteps?: number;
  readonly bones?: Readonly<Record<string, Partial<SecondaryMotionBoneConfig>>>;
}

export interface SecondaryMotionResult {
  readonly state: SecondaryMotionRuntimeState;
  /** Only spring-enabled bones are included; merge with authored pose before FK. */
  readonly poseOverrides: RigPoseMap;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_SECONDARY_MOTION_CONFIG: SecondaryMotionBoneConfig = Object.freeze({
  stiffness: 150,
  damping: 20,
  mass: 1,
  maxRotationDeg: 55,
  maxTranslationPx: 90,
});

const DEFAULT_FIXED_STEP_MS = 1000 / 120;
const DEFAULT_MAX_SUB_STEPS = 12;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function normalizeConfig(
  overrides: Partial<SecondaryMotionBoneConfig> | undefined,
): SecondaryMotionBoneConfig {
  const base = DEFAULT_SECONDARY_MOTION_CONFIG;
  return {
    stiffness: clamp(finite(overrides?.stiffness, base.stiffness), 0, 5000),
    damping: clamp(finite(overrides?.damping, base.damping), 0, 500),
    mass: clamp(finite(overrides?.mass, base.mass), 0.05, 100),
    maxRotationDeg: clamp(finite(overrides?.maxRotationDeg, base.maxRotationDeg), 0, 180),
    maxTranslationPx: clamp(finite(overrides?.maxTranslationPx, base.maxTranslationPx), 0, 1000),
  };
}

function springStep(
  current: number,
  velocity: number,
  target: number,
  config: SecondaryMotionBoneConfig,
  dt: number,
): { value: number; velocity: number } {
  // Substep according to natural frequency so high-stiffness, low-mass presets
  // remain stable even when the host frame rate is low.
  const naturalFrequency = Math.sqrt(config.stiffness / config.mass);
  const integrationSteps = Math.min(64, Math.max(1, Math.ceil((dt * naturalFrequency) / 0.35)));
  const stepDt = dt / integrationSteps;
  let value = current;
  let nextVelocity = velocity;
  for (let step = 0; step < integrationSteps; step += 1) {
    const acceleration = (config.stiffness * (target - value) - config.damping * nextVelocity) / config.mass;
    nextVelocity += acceleration * stepDt;
    value += nextVelocity * stepDt;
    if (!Number.isFinite(value) || !Number.isFinite(nextVelocity)) {
      return { value: target, velocity: 0 };
    }
  }
  return { value, velocity: nextVelocity };
}

function targetFor(pose: BonePose | undefined, key: keyof BonePose): number {
  const value = pose?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

/**
 * Advances only bones with capabilities.elasticSpring === true.
 * Call after animation/state-machine pose composition and before evaluateRigFk.
 */
export function stepRigSecondaryMotion(
  rig: RigDefinition,
  targetPoses: Readonly<RigPoseMap>,
  previous: SecondaryMotionRuntimeState | null,
  deltaMs: number,
  options: SecondaryMotionOptions = {},
): SecondaryMotionResult {
  const fixedStepMs = clamp(finite(options.fixedStepMs, DEFAULT_FIXED_STEP_MS), 1, 16);
  const maxSubSteps = Math.round(clamp(finite(options.maxSubSteps, DEFAULT_MAX_SUB_STEPS), 1, 64));
  const incoming = clamp(finite(deltaMs, 0), 0, 1000);
  const accumulated = (previous?.rigId === rig.id ? previous.accumulatorMs : 0) + incoming;
  const accepted = Math.min(accumulated, fixedStepMs * maxSubSteps);
  const droppedTimeMs = Math.max(0, accumulated - accepted);
  const simulatedSteps = Math.min(maxSubSteps, Math.floor((accepted + 1e-7) / fixedStepMs));
  const accumulatorMs = accepted - simulatedSteps * fixedStepMs;
  const dt = fixedStepMs / 1000;
  const previousBones = previous?.rigId === rig.id ? previous.bones : {};
  const nextBones: Record<string, SecondaryMotionBoneState> = {};
  const poseOverrides: RigPoseMap = {};
  const basePose = targetPoses ?? {};

  for (const bone of rig.bones) {
    if (!bone.capabilities.elasticSpring || bone.joint.type === 'fixed') continue;
    const target = basePose[bone.id];
    const targetRotation = targetFor(target, 'rotationDeg');
    const targetX = targetFor(target, 'translateX');
    const targetY = targetFor(target, 'translateY');
    const config = normalizeConfig(options.bones?.[bone.id]);
    const old = previousBones[bone.id] ?? {
      rotationDeg: targetRotation,
      angularVelocity: 0,
      translateX: targetX,
      translateY: targetY,
      velocityX: 0,
      velocityY: 0,
    };

    let rotation = old.rotationDeg;
    let angularVelocity = old.angularVelocity;
    let translateX = old.translateX;
    let translateY = old.translateY;
    let velocityX = old.velocityX;
    let velocityY = old.velocityY;

    for (let step = 0; step < simulatedSteps; step += 1) {
      const angle = springStep(rotation, angularVelocity, targetRotation, config, dt);
      const x = springStep(translateX, velocityX, targetX, config, dt);
      const y = springStep(translateY, velocityY, targetY, config, dt);
      rotation = clamp(angle.value, -config.maxRotationDeg, config.maxRotationDeg);
      angularVelocity = rotation === angle.value ? angle.velocity : 0;
      translateX = clamp(x.value, -config.maxTranslationPx, config.maxTranslationPx);
      velocityX = translateX === x.value ? x.velocity : 0;
      translateY = clamp(y.value, -config.maxTranslationPx, config.maxTranslationPx);
      velocityY = translateY === y.value ? y.velocity : 0;
    }

    nextBones[bone.id] = {
      rotationDeg: rotation,
      angularVelocity,
      translateX,
      translateY,
      velocityX,
      velocityY,
    };
    poseOverrides[bone.id] = {
      ...(target ?? {}),
      rotationDeg: rotation,
      translateX,
      translateY,
    };
  }

  return {
    state: { rigId: rig.id, accumulatorMs, bones: nextBones },
    poseOverrides,
    simulatedSteps,
    droppedTimeMs,
  };
}
