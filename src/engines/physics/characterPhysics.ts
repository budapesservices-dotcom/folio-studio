import type { Point2D } from '../rig/affine2d';
import { createCharacterPhysicsKernel } from './characterPhysicsKernel';

export interface CharacterPhysicsBody {
  readonly width: number;
  readonly height: number;
}
export interface CharacterPhysicsCollider {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly enabled?: boolean;
  /** Non-blocking AABB that emits overlap enter/exit events. */
  readonly sensor?: boolean;
  readonly oneWay?: boolean;
  /** Triangular top surface; rising-right climbs toward +X, rising-left toward -X. */
  readonly slopeDirection?: 'rising-right' | 'rising-left';
  /** Normalized custom top profile; x strictly increases from 0 to 1. */
  readonly terrainPoints?: readonly { readonly x: number; readonly y: number }[];
  /** Cubic Hermite interpolation for custom terrain surfaces. */
  readonly terrainMode?: 'linear' | 'smooth';
  /** Surface traction/speed preset sampled while the character is grounded here. */
  readonly surfaceMaterial?: 'default' | 'ice' | 'mud' | 'rubber';
  /** World-space platform surface velocity in document units per second (for jump momentum). */
  readonly velocityX?: number;
  readonly velocityY?: number;
  /** Measured collider displacement since the previous physics sample, in document units. */
  readonly motionDeltaX?: number;
  readonly motionDeltaY?: number;
}
export interface CharacterPhysicsConfig {
  readonly body: CharacterPhysicsBody;
  /** Optional crouch hitbox height; omitted legacy configs use a safe fraction of body height. */
  readonly crouchHeight?: number;
  readonly gravity: number;
  readonly maxFallSpeed: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  readonly groundAcceleration: number;
  readonly airAcceleration: number;
  readonly groundDeceleration: number;
  readonly jumpSpeed: number;
  readonly dashSpeed: number;
  readonly dashDurationMs: number;
  readonly dashCooldownMs: number;
  readonly wallSlideEnabled: boolean;
  readonly wallSlideSpeed: number;
  readonly wallJumpEnabled: boolean;
  readonly wallJumpSpeed: number;
  readonly wallJumpHorizontalSpeed: number;
  readonly wallJumpControlLockMs: number;
  /** Maximum initial ascent window in which holding Jump reduces gravity. */
  readonly jumpHoldDurationMs: number;
  /** Gravity multiplier while Jump remains held during initial ascent (0..1). */
  readonly jumpHoldGravityMultiplier: number;
  /** Upward velocity multiplier applied when Jump is released early (0..1). */
  readonly jumpReleaseVelocityMultiplier: number;
  /** Maximum grounded step-up height in document pixels. */
  readonly maxStepHeight: number;
  /** Maximum grounded step-down distance in document pixels. */
  readonly stepDownDistance: number;
  readonly coyoteTimeMs: number;
  readonly jumpBufferMs: number;
  readonly fixedStepMs: number;
  readonly maxSubSteps: number;
  readonly groundProbeDistance: number;
  readonly crouchSpeedMultiplier: number;
}
export interface CharacterPhysicsInput {
  readonly moveX?: number;
  readonly run?: boolean;
  readonly crouch?: boolean;
  readonly jumpPressed?: boolean;
  /** True while the configured Jump key is held. */
  readonly jumpHeld?: boolean;
  /** One-frame edge emitted when the configured Jump key is released. */
  readonly jumpReleased?: boolean;
  /** Drops through the one-way surface currently supporting the character. */
  readonly dropThroughPressed?: boolean;
  /**
   * External world-space displacement sampled from the active animation root for
   * this frame. It is collision-resolved once and never added to physics velocity.
   */
  readonly rootMotionDelta?: Point2D;
  readonly attackPressed?: boolean;
  readonly dashPressed?: boolean;
  readonly hurtPressed?: boolean;
  readonly diePressed?: boolean;
}
export interface CharacterPhysicsState {
  readonly position: Point2D;
  readonly spawnPosition: Point2D;
  readonly velocity: Point2D;
  readonly grounded: boolean;
  /** Actual crouch state, retained while a solid ceiling blocks standing. */
  readonly crouching: boolean;
  /** Stable ID of the surface carrying the grounded character, when available. */
  readonly groundedColliderId: string | null;
  /** Remaining time in the variable-jump low-gravity window. */
  readonly jumpHoldRemainingMs: number;
  /** Carries a released Jump edge across frames that have not simulated a fixed step. */
  readonly jumpReleasePending: boolean;
  readonly dashRemainingMs: number;
  readonly dashCooldownRemainingMs: number;
  readonly dashDirection: -1 | 1;
  readonly dashPressPending: boolean;
  /** Direction of the nearest adjacent wall: -1 left, +1 right, 0 none. */
  readonly wallContactDirection: -1 | 0 | 1;
  readonly wallJumpControlRemainingMs: number;
  readonly wallSliding: boolean;
  readonly dropThroughRemainingMs: number;
  readonly dropThroughColliderId: string | null;
  readonly facing: -1 | 1;
  readonly coyoteTimeRemainingMs: number;
  readonly jumpBufferRemainingMs: number;
  readonly accumulatorMs: number;
  readonly tick: number;
  /** Stable, sorted sensor IDs overlapped at the end of the previous frame. */
  readonly overlappingSensorIds: readonly string[];
}
export interface CharacterPhysicsContact {
  readonly colliderId: string;
  readonly kind: 'ground' | 'ceiling' | 'wall';
  readonly normal: Point2D;
}
export interface CharacterPhysicsAnimationSignals {
  readonly moveSpeed: number;
  readonly facing: -1 | 1;
  readonly isRunning: boolean;
  readonly grounded: boolean;
  readonly isCrouching: boolean;
  readonly isDashing: boolean;
  readonly isWallSliding: boolean;
  /** World-space horizontal and vertical velocity in document units per second. */
  readonly velocityX: number;
  readonly velocityY: number;
  readonly isJumping: boolean;
  readonly isFalling: boolean;
}
export interface CharacterPhysicsSensorEvents {
  readonly enteredSensorIds: readonly string[];
  readonly exitedSensorIds: readonly string[];
}
export interface CharacterPhysicsRootMotionResult {
  /** Requested world-space displacement for this frame. */
  readonly requested: Point2D;
  /** Portion of the requested displacement accepted by collision resolution. */
  readonly applied: Point2D;
  /** Portion rejected by walls, floors, or ceilings (requested minus applied). */
  readonly blocked: Point2D;
  /** Terrain/step support correction caused by horizontal root movement, not root motion itself. */
  readonly supportAdjustment: Point2D;
}
export interface CharacterPhysicsStepResult {
  readonly state: CharacterPhysicsState;
  readonly rootMotion: CharacterPhysicsRootMotionResult;
  readonly contacts: readonly CharacterPhysicsContact[];
  readonly animation: CharacterPhysicsAnimationSignals;
  readonly firedTriggers: readonly ('jump' | 'land' | 'attack' | 'dash' | 'hurt' | 'die')[];
  readonly sensorEvents: CharacterPhysicsSensorEvents;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS = Object.freeze({
  left: 'a,arrowleft',
  right: 'd,arrowright',
  run: 'shift',
  jump: 'space,w,arrowup',
  crouch: 'c,s,arrowdown',
  attack: 'f',
  dash: 'e',
  hurt: 'h',
  die: 'x',
});

export const DEFAULT_CHARACTER_PHYSICS_CONFIG: CharacterPhysicsConfig = Object.freeze({
  body: Object.freeze({ width: 28, height: 64 }),
  crouchHeight: 40,
  gravity: 1800,
  maxFallSpeed: 1200,
  walkSpeed: 220,
  runSpeed: 360,
  groundAcceleration: 1800,
  airAcceleration: 900,
  groundDeceleration: 2200,
  jumpSpeed: 620,
  dashSpeed: 640,
  dashDurationMs: 140,
  dashCooldownMs: 450,
  wallSlideEnabled: true,
  wallSlideSpeed: 140,
  wallJumpEnabled: true,
  wallJumpSpeed: 620,
  wallJumpHorizontalSpeed: 420,
  wallJumpControlLockMs: 120,
  jumpHoldDurationMs: 180,
  jumpHoldGravityMultiplier: 0.35,
  jumpReleaseVelocityMultiplier: 0.45,
  maxStepHeight: 18,
  stepDownDistance: 24,
  coyoteTimeMs: 90,
  jumpBufferMs: 120,
  fixedStepMs: 1000 / 120,
  maxSubSteps: 16,
  groundProbeDistance: 2,
  crouchSpeedMultiplier: 0.45,
});

const kernel = createCharacterPhysicsKernel();

export function createCharacterPhysicsState(spawn: Point2D): CharacterPhysicsState {
  return kernel.createState(spawn) as CharacterPhysicsState;
}
export function stepCharacterPhysics(
  previous: CharacterPhysicsState,
  input: CharacterPhysicsInput,
  world: readonly CharacterPhysicsCollider[],
  rawConfig: CharacterPhysicsConfig,
  deltaMs: number,
): CharacterPhysicsStepResult {
  return kernel.step(previous, input, world, rawConfig, deltaMs) as CharacterPhysicsStepResult;
}
export function getCharacterPhysicsRootAnchorOffset(state: CharacterPhysicsState): Point2D {
  return kernel.rootOffset(state) as Point2D;
}

export { createCharacterPhysicsKernel } from './characterPhysicsKernel';
