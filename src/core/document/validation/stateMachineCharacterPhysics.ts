import { isFiniteNumber, isRecord } from './primitives';

export function isValidCharacterPhysicsConfig(value: unknown): boolean {
  if (!isRecord(value) || typeof value.enabled !== 'boolean' || !isRecord(value.body)) return false;
  const inRange = (candidate: unknown, min: number, max: number): boolean =>
    isFiniteNumber(candidate) && candidate >= min && candidate <= max;
  return (
    inRange(value.body.width, 4, 2000) &&
    inRange(value.body.height, 4, 2000) &&
    inRange(value.gravity, 0, 20000) &&
    inRange(value.maxFallSpeed, 0, 10000) &&
    inRange(value.walkSpeed, 0, 2000) &&
    inRange(value.runSpeed, 0, 4000) &&
    inRange(value.groundAcceleration, 0, 100000) &&
    inRange(value.airAcceleration, 0, 100000) &&
    inRange(value.groundDeceleration, 0, 100000) &&
    inRange(value.jumpSpeed, 0, 5000) &&
    inRange(value.coyoteTimeMs, 0, 1000) &&
    inRange(value.jumpBufferMs, 0, 1000) &&
    inRange(value.fixedStepMs, 2, 50) &&
    inRange(value.maxSubSteps, 1, 32) &&
    Number.isSafeInteger(value.maxSubSteps) &&
    inRange(value.groundProbeDistance, 0, 100) &&
    inRange(value.crouchSpeedMultiplier, 0, 1)
  );
}
