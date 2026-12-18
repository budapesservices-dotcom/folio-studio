import type { Point2D } from '../rig/affine2d';

export interface CharacterAabbCollider {
  readonly id: string;
  /** Solid blocks all directions; oneWay blocks downward landings only; sensor emits overlap events. */
  readonly kind?: 'solid' | 'oneWay' | 'sensor';
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly enabled?: boolean;
}

export interface CharacterPhysicsInput {
  readonly moveX?: number;
  readonly run?: boolean;
  readonly jumpPressed?: boolean;
  readonly crouching?: boolean;
  /** Allows passing downward through one-way platforms for this simulation frame. */
  readonly dropThrough?: boolean;
}

export interface CharacterPhysicsState {
  /** Character body top-left in world coordinates. */
  readonly x: number;
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly grounded: boolean;
  readonly crouching: boolean;
  readonly facing: -1 | 1;
  readonly coyoteTimerS: number;
  readonly jumpBufferTimerS: number;
  readonly jumpPending: boolean;
  readonly accumulatorS: number;
  readonly tick: number;
  readonly overlappingSensorIds: readonly string[];
}

export interface CharacterPhysicsConfig {
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly crouchBodyHeight: number;
  readonly gravityY: number;
  readonly maxFallSpeed: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  readonly groundAcceleration: number;
  readonly airAcceleration: number;
  readonly groundDeceleration: number;
  readonly jumpSpeed: number;
  readonly coyoteTimeS: number;
  readonly jumpBufferTimeS: number;
  readonly fixedStepS: number;
  readonly maxSubSteps: number;
  readonly maxFrameDeltaS: number;
}

export interface CharacterPhysicsEvents {
  readonly jumped: boolean;
  readonly landed: boolean;
  readonly leftGround: boolean;
  readonly hitWall: boolean;
  readonly hitCeiling: boolean;
  readonly enteredSensorIds: readonly string[];
  readonly exitedSensorIds: readonly string[];
}

export interface CharacterPhysicsResult {
  readonly state: CharacterPhysicsState;
  readonly events: CharacterPhysicsEvents;
  readonly substeps: number;
  readonly droppedTimeS: number;
  readonly appliedRootMotion: Point2D;
  readonly blockedRootMotion: Point2D;
}

export interface CharacterRootMotionDelta {
  /** Frame-sampled world-space displacement, not velocity. */
  readonly x: number;
  readonly y: number;
}

export const DEFAULT_CHARACTER_PHYSICS_CONFIG: CharacterPhysicsConfig = Object.freeze({
  bodyWidth: 32,
  bodyHeight: 64,
  crouchBodyHeight: 40,
  gravityY: 1800,
  maxFallSpeed: 1800,
  walkSpeed: 240,
  runSpeed: 420,
  groundAcceleration: 2400,
  airAcceleration: 1200,
  groundDeceleration: 2800,
  jumpSpeed: 620,
  coyoteTimeS: 0.09,
  jumpBufferTimeS: 0.12,
  fixedStepS: 1 / 120,
  maxSubSteps: 8,
  maxFrameDeltaS: 0.25,
});

const EPSILON = 1e-8;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function sanitizeConfig(config: Partial<CharacterPhysicsConfig> = {}): CharacterPhysicsConfig {
  const positive = (value: number | undefined, fallback: number, minimum = 0.01) =>
    Math.max(minimum, finite(value, fallback));
  const bodyHeight = positive(config.bodyHeight, DEFAULT_CHARACTER_PHYSICS_CONFIG.bodyHeight);
  const crouchBodyHeight = clamp(
    positive(config.crouchBodyHeight, Math.min(DEFAULT_CHARACTER_PHYSICS_CONFIG.crouchBodyHeight, bodyHeight)),
    0.01,
    bodyHeight,
  );
  return {
    bodyWidth: positive(config.bodyWidth, DEFAULT_CHARACTER_PHYSICS_CONFIG.bodyWidth),
    bodyHeight,
    crouchBodyHeight,
    gravityY: Math.max(0, finite(config.gravityY, DEFAULT_CHARACTER_PHYSICS_CONFIG.gravityY)),
    maxFallSpeed: positive(config.maxFallSpeed, DEFAULT_CHARACTER_PHYSICS_CONFIG.maxFallSpeed),
    walkSpeed: positive(config.walkSpeed, DEFAULT_CHARACTER_PHYSICS_CONFIG.walkSpeed, 0),
    runSpeed: positive(config.runSpeed, DEFAULT_CHARACTER_PHYSICS_CONFIG.runSpeed, 0),
    groundAcceleration: positive(config.groundAcceleration, DEFAULT_CHARACTER_PHYSICS_CONFIG.groundAcceleration, 0),
    airAcceleration: positive(config.airAcceleration, DEFAULT_CHARACTER_PHYSICS_CONFIG.airAcceleration, 0),
    groundDeceleration: positive(config.groundDeceleration, DEFAULT_CHARACTER_PHYSICS_CONFIG.groundDeceleration, 0),
    jumpSpeed: positive(config.jumpSpeed, DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpSpeed, 0),
    coyoteTimeS: clamp(finite(config.coyoteTimeS, DEFAULT_CHARACTER_PHYSICS_CONFIG.coyoteTimeS), 0, 1),
    jumpBufferTimeS: clamp(finite(config.jumpBufferTimeS, DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpBufferTimeS), 0, 1),
    fixedStepS: clamp(finite(config.fixedStepS, DEFAULT_CHARACTER_PHYSICS_CONFIG.fixedStepS), 1 / 1000, 1 / 30),
    maxSubSteps: Math.round(clamp(finite(config.maxSubSteps, DEFAULT_CHARACTER_PHYSICS_CONFIG.maxSubSteps), 1, 32)),
    maxFrameDeltaS: clamp(finite(config.maxFrameDeltaS, DEFAULT_CHARACTER_PHYSICS_CONFIG.maxFrameDeltaS), 1 / 30, 1),
  };
}

export function createCharacterPhysicsState(
  initial: Partial<CharacterPhysicsState> = {},
): CharacterPhysicsState {
  return {
    x: finite(initial.x, 0),
    y: finite(initial.y, 0),
    velocityX: finite(initial.velocityX, 0),
    velocityY: finite(initial.velocityY, 0),
    grounded: Boolean(initial.grounded),
    crouching: Boolean(initial.crouching),
    facing: initial.facing === -1 ? -1 : 1,
    coyoteTimerS: Math.max(0, finite(initial.coyoteTimerS, 0)),
    jumpBufferTimerS: Math.max(0, finite(initial.jumpBufferTimerS, 0)),
    jumpPending: Boolean(initial.jumpPending),
    accumulatorS: Math.max(0, finite(initial.accumulatorS, 0)),
    tick: Math.max(0, Math.floor(finite(initial.tick, 0))),
    overlappingSensorIds: [...new Set(initial.overlappingSensorIds ?? [])].sort(),
  };
}

function approach(current: number, target: number, maxDelta: number): number {
  if (current < target) return Math.min(target, current + maxDelta);
  if (current > target) return Math.max(target, current - maxDelta);
  return target;
}

function isColliderValid(collider: CharacterAabbCollider): boolean {
  return collider.enabled !== false &&
    Number.isFinite(collider.minX) &&
    Number.isFinite(collider.minY) &&
    Number.isFinite(collider.maxX) &&
    Number.isFinite(collider.maxY) &&
    collider.maxX > collider.minX &&
    collider.maxY > collider.minY;
}

function overlapsY(y: number, height: number, collider: CharacterAabbCollider): boolean {
  return y < collider.maxY - EPSILON && y + height > collider.minY + EPSILON;
}

function overlapsX(x: number, width: number, collider: CharacterAabbCollider): boolean {
  return x < collider.maxX - EPSILON && x + width > collider.minX + EPSILON;
}

function canOccupyAabb(
  x: number,
  y: number,
  width: number,
  height: number,
  colliders: readonly CharacterAabbCollider[],
): boolean {
  for (const collider of colliders) {
    if (!isColliderValid(collider) || collider.kind === 'sensor' || collider.kind === 'oneWay') continue;
    if (overlapsX(x, width, collider) && overlapsY(y, height, collider)) return false;
  }
  return true;
}

function moveHorizontal(
  x: number,
  y: number,
  width: number,
  height: number,
  deltaX: number,
  colliders: readonly CharacterAabbCollider[],
): { position: number; blocked: boolean } {
  if (Math.abs(deltaX) <= EPSILON) return { position: x, blocked: false };
  let next = x + deltaX;
  let blocked = false;
  for (const collider of colliders) {
    if (!isColliderValid(collider) || collider.kind === 'sensor' || collider.kind === 'oneWay' || !overlapsY(y, height, collider)) continue;
    if (deltaX > 0 && x + width <= collider.minX + EPSILON && next + width > collider.minX) {
      next = Math.min(next, collider.minX - width);
      blocked = true;
    } else if (deltaX < 0 && x >= collider.maxX - EPSILON && next < collider.maxX) {
      next = Math.max(next, collider.maxX);
      blocked = true;
    }
  }
  return { position: next, blocked };
}

function moveVertical(
  x: number,
  y: number,
  width: number,
  height: number,
  deltaY: number,
  colliders: readonly CharacterAabbCollider[],
  dropThrough = false,
): { position: number; blocked: boolean; grounded: boolean; hitCeiling: boolean } {
  if (Math.abs(deltaY) <= EPSILON) {
    return { position: y, blocked: false, grounded: false, hitCeiling: false };
  }
  let next = y + deltaY;
  let blocked = false;
  let grounded = false;
  let hitCeiling = false;
  for (const collider of colliders) {
    if (!isColliderValid(collider) || collider.kind === 'sensor' || (dropThrough && collider.kind === 'oneWay') || !overlapsX(x, width, collider)) continue;
    if (deltaY > 0 && y + height <= collider.minY + EPSILON && next + height >= collider.minY) {
      next = Math.min(next, collider.minY - height);
      blocked = true;
      grounded = true;
    } else if (deltaY < 0 && collider.kind !== 'oneWay' && y >= collider.maxY - EPSILON && next < collider.maxY) {
      next = Math.max(next, collider.maxY);
      blocked = true;
      hitCeiling = true;
    }
  }
  return { position: next, blocked, grounded, hitCeiling };
}

/**
 * Fixed-step semi-implicit character physics with swept AABB collision resolution.
 * Colliders should be supplied in stable order for deterministic tie-breaking.
 * Root motion is a sampled per-frame displacement and is collision-resolved
 * separately from velocity; it never silently changes the physics velocity.
 */
export function stepCharacterPhysics(
  previous: CharacterPhysicsState,
  input: CharacterPhysicsInput,
  colliders: readonly CharacterAabbCollider[],
  deltaSeconds: number,
  configOverrides: Partial<CharacterPhysicsConfig> = {},
  rootMotion: CharacterRootMotionDelta = { x: 0, y: 0 },
): CharacterPhysicsResult {
  const config = sanitizeConfig(configOverrides);
  const frameDelta = clamp(finite(deltaSeconds, 0), 0, config.maxFrameDeltaS);
  const rawAccumulator = previous.accumulatorS + frameDelta;
  const maxAccumulated = config.fixedStepS * config.maxSubSteps;
  const accumulatorS = Math.min(rawAccumulator, maxAccumulated);
  const droppedTimeS = Math.max(0, rawAccumulator - accumulatorS);
  const substeps = Math.min(config.maxSubSteps, Math.floor((accumulatorS + EPSILON) / config.fixedStepS));
  const remainingS = Math.max(0, accumulatorS - substeps * config.fixedStepS);

  let x = finite(previous.x, 0);
  let y = finite(previous.y, 0);
  let velocityX = finite(previous.velocityX, 0);
  let velocityY = finite(previous.velocityY, 0);
  let grounded = Boolean(previous.grounded);
  let crouching = Boolean(previous.crouching);
  let bodyHeight = crouching ? config.crouchBodyHeight : config.bodyHeight;
  const wantsCrouch = Boolean(input.crouching);
  if (wantsCrouch && !crouching) {
    y += config.bodyHeight - config.crouchBodyHeight;
    bodyHeight = config.crouchBodyHeight;
    crouching = true;
  } else if (!wantsCrouch && crouching) {
    const standingY = y - (config.bodyHeight - config.crouchBodyHeight);
    if (canOccupyAabb(x, standingY, config.bodyWidth, config.bodyHeight, colliders)) {
      y = standingY;
      bodyHeight = config.bodyHeight;
      crouching = false;
    }
  }
  let facing: -1 | 1 = previous.facing === -1 ? -1 : 1;
  let coyoteTimerS = Math.max(0, finite(previous.coyoteTimerS, 0));
  let jumpBufferTimerS = Math.max(0, finite(previous.jumpBufferTimerS, 0));
  let jumpPending = Boolean(previous.jumpPending || input.jumpPressed);
  let hitWall = false;
  let hitCeiling = false;
  let jumped = false;
  const wasGrounded = grounded;

  if (input.jumpPressed) jumpBufferTimerS = config.jumpBufferTimeS;
  const moveX = clamp(finite(input.moveX, 0), -1, 1);
  if (moveX < -EPSILON) facing = -1;
  else if (moveX > EPSILON) facing = 1;

  const speed = input.run ? config.runSpeed : config.walkSpeed;
  const targetVelocityX = moveX * speed;
  const motionAcceleration = grounded ? config.groundAcceleration : config.airAcceleration;
  const horizontalRate = Math.abs(moveX) > EPSILON
    ? motionAcceleration
    : (grounded ? config.groundDeceleration : config.airAcceleration * 0.25);

  for (let step = 0; step < substeps; step += 1) {
    const dt = config.fixedStepS;
    if (grounded) coyoteTimerS = config.coyoteTimeS;

    if (jumpPending && (grounded || coyoteTimerS > 0)) {
      velocityY = -config.jumpSpeed;
      grounded = false;
      coyoteTimerS = 0;
      jumpBufferTimerS = 0;
      jumpPending = false;
      jumped = true;
    }

    velocityX = approach(velocityX, targetVelocityX, horizontalRate * dt);
    velocityY = Math.min(config.maxFallSpeed, velocityY + config.gravityY * dt);

    const horizontal = moveHorizontal(x, y, config.bodyWidth, bodyHeight, velocityX * dt, colliders);
    x = horizontal.position;
    if (horizontal.blocked) {
      velocityX = 0;
      hitWall = true;
    }

    grounded = false;
    const vertical = moveVertical(x, y, config.bodyWidth, bodyHeight, velocityY * dt, colliders, Boolean(input.dropThrough));
    y = vertical.position;
    if (vertical.blocked) {
      velocityY = 0;
      grounded = vertical.grounded;
      hitCeiling = hitCeiling || vertical.hitCeiling;
    }

    if (jumpBufferTimerS > 0) jumpBufferTimerS = Math.max(0, jumpBufferTimerS - dt);
    if (jumpPending && jumpBufferTimerS <= 0 && !grounded && coyoteTimerS <= 0) jumpPending = false;
    if (grounded) coyoteTimerS = config.coyoteTimeS;
    else coyoteTimerS = Math.max(0, coyoteTimerS - dt);
  }

  let appliedRootMotionX = 0;
  let appliedRootMotionY = 0;
  let blockedRootMotionX = 0;
  let blockedRootMotionY = 0;
  const requestedRootX = finite(rootMotion.x, 0);
  const requestedRootY = finite(rootMotion.y, 0);
  if (substeps > 0 && (requestedRootX !== 0 || requestedRootY !== 0)) {
    const horizontal = moveHorizontal(x, y, config.bodyWidth, bodyHeight, requestedRootX, colliders);
    appliedRootMotionX = horizontal.position - x;
    blockedRootMotionX = requestedRootX - appliedRootMotionX;
    x = horizontal.position;
    hitWall = hitWall || horizontal.blocked;

    const vertical = moveVertical(x, y, config.bodyWidth, bodyHeight, requestedRootY, colliders, Boolean(input.dropThrough));
    appliedRootMotionY = vertical.position - y;
    blockedRootMotionY = requestedRootY - appliedRootMotionY;
    y = vertical.position;
    if (vertical.blocked) {
      velocityY = 0;
      grounded = vertical.grounded;
      hitCeiling = hitCeiling || vertical.hitCeiling;
    }
  }

  if (substeps === 0) {
    jumpBufferTimerS = Math.max(jumpBufferTimerS, input.jumpPressed ? config.jumpBufferTimeS : 0);
  }

  const nextSensorIds = colliders
    .filter((collider) =>
      collider.kind === 'sensor' &&
      isColliderValid(collider) &&
      overlapsX(x, config.bodyWidth, collider) &&
      overlapsY(y, bodyHeight, collider),
    )
    .map((collider) => collider.id)
    .sort();
  const previousSensorIds = new Set(previous.overlappingSensorIds ?? []);
  const nextSensorIdSet = new Set(nextSensorIds);
  const enteredSensorIds = nextSensorIds.filter((id) => !previousSensorIds.has(id));
  const exitedSensorIds = [...previousSensorIds].filter((id) => !nextSensorIdSet.has(id)).sort();

  const state: CharacterPhysicsState = {
    x,
    y,
    velocityX,
    velocityY,
    grounded,
    crouching,
    facing,
    coyoteTimerS,
    jumpBufferTimerS,
    jumpPending,
    accumulatorS: remainingS,
    tick: Math.max(0, Math.floor(previous.tick)) + substeps,
    overlappingSensorIds: nextSensorIds,
  };

  return {
    state,
    events: {
      jumped,
      landed: !wasGrounded && grounded,
      leftGround: wasGrounded && !grounded,
      hitWall,
      hitCeiling,
      enteredSensorIds,
      exitedSensorIds,
    },
    substeps,
    droppedTimeS,
    appliedRootMotion: { x: appliedRootMotionX, y: appliedRootMotionY },
    blockedRootMotion: { x: blockedRootMotionX, y: blockedRootMotionY },
  };
}

/** Stable, ID-keyed values suitable for feeding a Character State Machine. */
export function deriveCharacterAnimationParameters(
  state: CharacterPhysicsState,
  input: CharacterPhysicsInput = {},
): Readonly<Record<string, number | boolean>> {
  return {
    moveSpeed: Math.abs(state.velocityX),
    facing: state.facing,
    grounded: state.grounded,
    verticalSpeed: state.velocityY,
    isRunning: Boolean(input.run),
    isCrouching: state.crouching || Boolean(input.crouching),
  };
}
