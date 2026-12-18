import type { BonePose, RigDefinition, RigPoseMap } from '../../core/document/types';

export interface SecondaryMotionSpringSettings {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
  readonly maxRotationDeg: number;
  readonly maxTranslationPx: number;
  readonly gravityX: number;
  readonly gravityY: number;
}

export interface SecondaryMotionBoneState {
  readonly rotationDeg: number;
  readonly rotationVelocity: number;
  readonly translateX: number;
  readonly translateY: number;
  readonly velocityX: number;
  readonly velocityY: number;
}

export interface SecondaryMotionRuntimeState {
  readonly rigId: string;
  readonly accumulatorMs: number;
  readonly tick: number;
  readonly bones: Readonly<Record<string, SecondaryMotionBoneState>>;
}

export interface SecondaryMotionStepOptions {
  /** Fixed integration step. Defaults to 120 Hz. */
  readonly fixedStepMs?: number;
  /** Maximum fixed steps in one call. Defaults to 16 to bound low-spec frame cost. */
  readonly maxSubSteps?: number;
  /** Large frame stalls are clamped before integration. Defaults to 100 ms. */
  readonly maxFrameDeltaMs?: number;
  /** Runtime defaults; an authored bone.capabilities.spring value takes precedence. */
  readonly defaults?: Partial<SecondaryMotionSpringSettings>;
}

export interface SecondaryMotionStepResult {
  readonly state: SecondaryMotionRuntimeState;
  readonly poses: RigPoseMap;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_SECONDARY_MOTION_SETTINGS: SecondaryMotionSpringSettings = Object.freeze({
  stiffness: 150,
  damping: 22,
  mass: 1,
  maxRotationDeg: 90,
  maxTranslationPx: 180,
  gravityX: 0,
  gravityY: 0,
});

export function createSecondaryMotionRuntimeState(rigId: string): SecondaryMotionRuntimeState {
  return { rigId, accumulatorMs: 0, tick: 0, bones: {} };
}

export function resetSecondaryMotionRuntimeState(
  rigId: string,
): SecondaryMotionRuntimeState {
  return createSecondaryMotionRuntimeState(rigId);
}

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function shortestAngleDelta(from: number, to: number): number {
  return ((to - from + 540) % 360) - 180;
}

function resolveSettings(
  authored: RigDefinition['bones'][number]['capabilities']['spring'],
  defaults: Partial<SecondaryMotionSpringSettings> | undefined,
): SecondaryMotionSpringSettings {
  const merged = {
    ...DEFAULT_SECONDARY_MOTION_SETTINGS,
    ...defaults,
    ...authored,
  };
  return {
    stiffness: clamp(finiteOr(merged.stiffness, DEFAULT_SECONDARY_MOTION_SETTINGS.stiffness), 0.1, 2000),
    damping: clamp(finiteOr(merged.damping, DEFAULT_SECONDARY_MOTION_SETTINGS.damping), 0, 100),
    mass: clamp(finiteOr(merged.mass, DEFAULT_SECONDARY_MOTION_SETTINGS.mass), 0.05, 100),
    maxRotationDeg: clamp(finiteOr(merged.maxRotationDeg, DEFAULT_SECONDARY_MOTION_SETTINGS.maxRotationDeg), 0, 180),
    maxTranslationPx: clamp(finiteOr(merged.maxTranslationPx, DEFAULT_SECONDARY_MOTION_SETTINGS.maxTranslationPx), 0, 10000),
    gravityX: clamp(finiteOr(merged.gravityX, DEFAULT_SECONDARY_MOTION_SETTINGS.gravityX), -2000, 2000),
    gravityY: clamp(finiteOr(merged.gravityY, DEFAULT_SECONDARY_MOTION_SETTINGS.gravityY), -2000, 2000),
  };
}

function integrateChannel(
  position: number,
  velocity: number,
  target: number,
  stiffness: number,
  damping: number,
  mass: number,
  gravity: number,
  dtSeconds: number,
): readonly [number, number] {
  const acceleration = ((target - position) * stiffness + gravity * mass - velocity * damping) / mass;
  const nextVelocity = velocity + acceleration * dtSeconds;
  return [position + nextVelocity * dtSeconds, nextVelocity];
}

/**
 * Stateful deterministic spring stage for bones that opt in with elasticSpring.
 *
 * The canonical FK evaluator remains pure/stateless: callers step this runtime once
 * per animation frame, then pass the returned poses into evaluateRigFk or the
 * State Machine evaluator. State is external and must be isolated per rig instance.
 */
export function stepSecondaryMotion(
  rig: RigDefinition,
  targetPoses: Readonly<RigPoseMap>,
  previousState: SecondaryMotionRuntimeState | undefined,
  dtMs: number,
  options: SecondaryMotionStepOptions = {},
): SecondaryMotionStepResult {
  const fixedStepMs = clamp(finiteOr(options.fixedStepMs, 1000 / 120), 1, 50);
  const maxSubSteps = Math.max(1, Math.min(64, Math.floor(finiteOr(options.maxSubSteps, 16))));
  const maxFrameDeltaMs = clamp(finiteOr(options.maxFrameDeltaMs, 100), fixedStepMs, 1000);
  const incomingDelta = Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0;
  const acceptedDelta = Math.min(incomingDelta, maxFrameDeltaMs);
  const state = previousState?.rigId === rig.id
    ? previousState
    : createSecondaryMotionRuntimeState(rig.id);

  const nextBones: Record<string, SecondaryMotionBoneState> = { ...state.bones };
  const springBones = rig.bones.filter((bone) => bone.capabilities?.elasticSpring === true);
  const activeIds = new Set(springBones.map((bone) => bone.id));
  for (const boneId of Object.keys(nextBones)) {
    if (!activeIds.has(boneId)) delete nextBones[boneId];
  }

  const maxAccumulated = fixedStepMs * maxSubSteps;
  const rawAccumulator = state.accumulatorMs + acceptedDelta;
  let accumulatorMs = Math.min(rawAccumulator, maxAccumulated);
  let droppedTimeMs = Math.max(0, incomingDelta - acceptedDelta) + Math.max(0, rawAccumulator - maxAccumulated);
  const simulatedSteps = Math.min(maxSubSteps, Math.floor((accumulatorMs + 1e-9) / fixedStepMs));
  const dtSeconds = fixedStepMs / 1000;

  for (const bone of springBones) {
    const target: BonePose = targetPoses[bone.id] ?? {};
    if (!nextBones[bone.id]) {
      nextBones[bone.id] = {
        rotationDeg: finiteOr(target.rotationDeg, 0),
        rotationVelocity: 0,
        translateX: finiteOr(target.translateX, 0),
        translateY: finiteOr(target.translateY, 0),
        velocityX: 0,
        velocityY: 0,
      };
    }
  }

  for (let step = 0; step < simulatedSteps; step += 1) {
    for (const bone of springBones) {
      const target: BonePose = targetPoses[bone.id] ?? {};
      const settings = resolveSettings(bone.capabilities.spring, options.defaults);
      const current = nextBones[bone.id];
      const targetRotation = finiteOr(target.rotationDeg, 0);
      const angularError = shortestAngleDelta(current.rotationDeg, targetRotation);
      const angularAcceleration =
        (angularError * settings.stiffness - current.rotationVelocity * settings.damping) / settings.mass;
      const rawRotationVelocity = current.rotationVelocity + angularAcceleration * dtSeconds;
      const rawRotation = current.rotationDeg + rawRotationVelocity * dtSeconds;
      const rawRotationOffset = shortestAngleDelta(targetRotation, rawRotation);
      const rotationOffset = clamp(rawRotationOffset, -settings.maxRotationDeg, settings.maxRotationDeg);
      const rotationDeg = targetRotation + rotationOffset;
      const rotationVelocity = rotationOffset !== rawRotationOffset ? 0 : rawRotationVelocity;
      const [translateX, velocityX] = integrateChannel(
        current.translateX,
        current.velocityX,
        finiteOr(target.translateX, 0),
        settings.stiffness,
        settings.damping,
        settings.mass,
        settings.gravityX,
        dtSeconds,
      );
      const [translateY, velocityY] = integrateChannel(
        current.translateY,
        current.velocityY,
        finiteOr(target.translateY, 0),
        settings.stiffness,
        settings.damping,
        settings.mass,
        settings.gravityY,
        dtSeconds,
      );
      const targetX = finiteOr(target.translateX, 0);
      const targetY = finiteOr(target.translateY, 0);
      const offsetX = translateX - targetX;
      const offsetY = translateY - targetY;
      const boundedOffsetX = clamp(offsetX, -settings.maxTranslationPx, settings.maxTranslationPx);
      const boundedOffsetY = clamp(offsetY, -settings.maxTranslationPx, settings.maxTranslationPx);
      nextBones[bone.id] = {
        rotationDeg,
        rotationVelocity,
        translateX: targetX + boundedOffsetX,
        translateY: targetY + boundedOffsetY,
        velocityX: boundedOffsetX !== offsetX ? 0 : velocityX,
        velocityY: boundedOffsetY !== offsetY ? 0 : velocityY,
      };
    }
    accumulatorMs -= fixedStepMs;
  }

  const poses: RigPoseMap = { ...targetPoses };
  for (const bone of springBones) {
    const spring = nextBones[bone.id];
    poses[bone.id] = {
      ...(targetPoses[bone.id] ?? {}),
      rotationDeg: spring.rotationDeg,
      translateX: spring.translateX,
      translateY: spring.translateY,
    };
  }

  return {
    state: {
      rigId: rig.id,
      accumulatorMs: Math.max(0, accumulatorMs),
      tick: state.tick + simulatedSteps,
      bones: nextBones,
    },
    poses,
    simulatedSteps,
    droppedTimeMs,
  };
}
