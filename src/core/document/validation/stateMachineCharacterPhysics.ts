import type { AnimationStateMachine, RigDefinition } from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';

const CHARACTER_PHYSICS_KEY_ACTIONS = [
  'left', 'right', 'run', 'jump', 'crouch', 'attack', 'dash', 'hurt', 'die',
] as const;

export function isValidCharacterPhysicsKeyBindingsOverride(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([action, key]) =>
    CHARACTER_PHYSICS_KEY_ACTIONS.includes(action as (typeof CHARACTER_PHYSICS_KEY_ACTIONS)[number]) &&
    isString(key) &&
    key.length <= 32
  );
}

export function isValidCharacterPhysicsConfig(value: unknown): boolean {
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || !isRecord(value.body)) return false;
  if (value.characterCollisionEnabled !== undefined && typeof value.characterCollisionEnabled !== 'boolean') return false;
  if (
    value.rigId !== undefined &&
    (!isString(value.rigId) || value.rigId.trim().length === 0 || value.rigId.length > 128)
  ) return false;
  if (value.keyBindings !== undefined) {
    if (!isRecord(value.keyBindings)) return false;
    for (const action of CHARACTER_PHYSICS_KEY_ACTIONS) {
      const key = value.keyBindings[action];
      if (!isString(key) || key.length > 32) return false;
    }
  }
  const inRange = (candidate: unknown, min: number, max: number): boolean =>
    isFiniteNumber(candidate) && candidate >= min && candidate <= max;
  const bodyHeight = value.body.height;
  const crouchHeight = value.crouchHeight;
  const isValidCrouchHeight = crouchHeight === undefined ||
    (isFiniteNumber(crouchHeight) && crouchHeight >= 4 &&
      isFiniteNumber(bodyHeight) && crouchHeight <= bodyHeight);
  return (
    inRange(value.body.width, 4, 2000) &&
    inRange(value.body.height, 4, 2000) &&
    isValidCrouchHeight &&
    inRange(value.gravity, 0, 20000) &&
    inRange(value.maxFallSpeed, 0, 10000) &&
    inRange(value.walkSpeed, 0, 2000) &&
    inRange(value.runSpeed, 0, 4000) &&
    inRange(value.groundAcceleration, 0, 100000) &&
    inRange(value.airAcceleration, 0, 100000) &&
    inRange(value.groundDeceleration, 0, 100000) &&
    inRange(value.jumpSpeed, 0, 5000) &&
    (value.dashSpeed === undefined || inRange(value.dashSpeed, 0, 5000)) &&
    (value.dashDurationMs === undefined || inRange(value.dashDurationMs, 0, 1000)) &&
    (value.dashCooldownMs === undefined || inRange(value.dashCooldownMs, 0, 5000)) &&
    (value.wallSlideEnabled === undefined || typeof value.wallSlideEnabled === 'boolean') &&
    (value.wallSlideSpeed === undefined || inRange(value.wallSlideSpeed, 0, 5000)) &&
    (value.wallJumpEnabled === undefined || typeof value.wallJumpEnabled === 'boolean') &&
    (value.wallJumpSpeed === undefined || inRange(value.wallJumpSpeed, 0, 5000)) &&
    (value.wallJumpHorizontalSpeed === undefined || inRange(value.wallJumpHorizontalSpeed, 0, 5000)) &&
    (value.wallJumpControlLockMs === undefined || inRange(value.wallJumpControlLockMs, 0, 1000)) &&
    (value.jumpHoldDurationMs === undefined || inRange(value.jumpHoldDurationMs, 0, 1000)) &&
    (value.jumpHoldGravityMultiplier === undefined || inRange(value.jumpHoldGravityMultiplier, 0, 1)) &&
    (value.jumpReleaseVelocityMultiplier === undefined || inRange(value.jumpReleaseVelocityMultiplier, 0, 1)) &&
    (value.maxStepHeight === undefined || inRange(value.maxStepHeight, 0, 200)) &&
    (value.stepDownDistance === undefined || inRange(value.stepDownDistance, 0, 200)) &&
    inRange(value.coyoteTimeMs, 0, 1000) &&
    inRange(value.jumpBufferMs, 0, 1000) &&
    inRange(value.fixedStepMs, 2, 50) &&
    inRange(value.maxSubSteps, 1, 32) &&
    Number.isSafeInteger(value.maxSubSteps) &&
    inRange(value.groundProbeDistance, 0, 100) &&
    inRange(value.crouchSpeedMultiplier, 0, 1)
  );
}

export function validateCharacterPhysicsRigReference(
  machine: Pick<AnimationStateMachine, 'name' | 'pageId' | 'characterPhysics'>,
  options: {
    scope: 'page' | 'component';
    ownerLabel: string;
    rigs?: readonly RigDefinition[];
    rigsByPage?: ReadonlyMap<string, readonly RigDefinition[]>;
  },
): string | null {
  const rigId = machine.characterPhysics?.rigId;
  if (!rigId) return null;
  const ownerRigs = options.scope === 'component' ? options.rigs : options.rigsByPage?.get(machine.pageId);
  if (ownerRigs?.some((rig) => rig.id === rigId)) return null;
  return `Character Physics controller "${machine.name}" in ${options.ownerLabel} references missing rig "${rigId}".`;
}
