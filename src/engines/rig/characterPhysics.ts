/**
 * Deterministic 2D character physics for the native rig runtime.
 *
 * Positions use document-space pixels and identify the body's top-left corner.
 * The engine is DOM-free, fixed-step, and accepts colliders as data so the same
 * simulation can run in the editor, preview, tests, and exported runtimes.
 */

export interface CharacterPhysicsVector {
  readonly x: number;
  readonly y: number;
}

export interface CharacterPhysicsCollider {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CharacterPhysicsState {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly grounded: boolean;
  readonly coyoteTimeMs: number;
  readonly jumpBufferMs: number;
  readonly accumulatorMs: number;
  readonly pendingRootMotionX: number;
  readonly pendingRootMotionY: number;
}

export interface CharacterPhysicsInput {
  /** Horizontal intent in [-1, 1]. */
  readonly moveX?: number;
  /** Edge-triggered jump request; buffered until landing/coyote expiry. */
  readonly jumpPressed?: boolean;
  /** Root-motion displacement for this call, in document-space pixels. */
  readonly rootMotionDelta?: CharacterPhysicsVector;
}

export interface CharacterPhysicsConfig {
  readonly gravity: number;
  readonly maxFallSpeed: number;
  readonly moveSpeed: number;
  readonly groundAcceleration: number;
  readonly airAcceleration: number;
  readonly groundDeceleration: number;
  readonly airDeceleration: number;
  /** Positive magnitude; jump velocity is applied upward. */
  readonly jumpVelocity: number;
  readonly fixedStepMs: number;
  readonly maxSubSteps: number;
  readonly coyoteTimeMs: number;
  readonly jumpBufferMs: number;
}

export interface CharacterPhysicsContacts {
  readonly left: boolean;
  readonly right: boolean;
  readonly ceiling: boolean;
  readonly ground: boolean;
}

export interface CharacterPhysicsStepResult {
  readonly state: CharacterPhysicsState;
  readonly contacts: CharacterPhysicsContacts;
  /** Portion of the requested root motion that was not blocked by colliders. */
  readonly appliedRootMotion: CharacterPhysicsVector;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_CHARACTER_PHYSICS_CONFIG: CharacterPhysicsConfig = Object.freeze({
  gravity: 1800,
  maxFallSpeed: 1400,
  moveSpeed: 280,
  groundAcceleration: 2400,
  airAcceleration: 1300,
  groundDeceleration: 3000,
  airDeceleration: 900,
  jumpVelocity: 620,
  fixedStepMs: 1000 / 120,
  maxSubSteps: 12,
  coyoteTimeMs: 90,
  jumpBufferMs: 120,
});

const EPSILON = 1e-7;
const SUPPORT_EPSILON = 0.75;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function approach(value: number, target: number, amount: number): number {
  if (value < target) return Math.min(target, value + amount);
  if (value > target) return Math.max(target, value - amount);
  return target;
}

function isValidCollider(collider: CharacterPhysicsCollider): boolean {
  return [collider.x, collider.y, collider.width, collider.height].every(Number.isFinite)
    && collider.width > 0
    && collider.height > 0;
}

function overlapsY(y: number, height: number, collider: CharacterPhysicsCollider): boolean {
  return y + height > collider.y + EPSILON && y < collider.y + collider.height - EPSILON;
}

function overlapsX(x: number, width: number, collider: CharacterPhysicsCollider): boolean {
  return x + width > collider.x + EPSILON && x < collider.x + collider.width - EPSILON;
}

function resolveHorizontal(
  x: number,
  y: number,
  width: number,
  height: number,
  deltaX: number,
  colliders: readonly CharacterPhysicsCollider[],
): { x: number; blocked: boolean; direction: -1 | 0 | 1 } {
  if (Math.abs(deltaX) <= EPSILON) return { x, blocked: false, direction: 0 };
  let nextX = x + deltaX;
  let blocked = false;
  const direction: -1 | 0 | 1 = deltaX < 0 ? -1 : 1;

  for (const collider of colliders) {
    if (!isValidCollider(collider) || !overlapsY(y, height, collider)) continue;
    if (direction > 0 && x + width <= collider.x + EPSILON && nextX + width > collider.x) {
      nextX = Math.min(nextX, collider.x - width);
      blocked = true;
    } else if (direction < 0 && x >= collider.x + collider.width - EPSILON && nextX < collider.x + collider.width) {
      nextX = Math.max(nextX, collider.x + collider.width);
      blocked = true;
    }
  }
  return { x: nextX, blocked, direction: blocked ? direction : 0 };
}

function resolveVertical(
  x: number,
  y: number,
  width: number,
  height: number,
  deltaY: number,
  colliders: readonly CharacterPhysicsCollider[],
): { y: number; blocked: boolean; direction: -1 | 0 | 1 } {
  if (Math.abs(deltaY) <= EPSILON) return { y, blocked: false, direction: 0 };
  let nextY = y + deltaY;
  let blocked = false;
  const direction: -1 | 0 | 1 = deltaY < 0 ? -1 : 1;

  for (const collider of colliders) {
    if (!isValidCollider(collider) || !overlapsX(x, width, collider)) continue;
    if (direction > 0 && y + height <= collider.y + EPSILON && nextY + height > collider.y) {
      nextY = Math.min(nextY, collider.y - height);
      blocked = true;
    } else if (direction < 0 && y >= collider.y + collider.height - EPSILON && nextY < collider.y + collider.height) {
      nextY = Math.max(nextY, collider.y + collider.height);
      blocked = true;
    }
  }
  return { y: nextY, blocked, direction: blocked ? direction : 0 };
}

function hasGroundSupport(
  x: number,
  y: number,
  width: number,
  height: number,
  colliders: readonly CharacterPhysicsCollider[],
): boolean {
  const bottom = y + height;
  return colliders.some((collider) =>
    isValidCollider(collider)
    && overlapsX(x, width, collider)
    && bottom <= collider.y + SUPPORT_EPSILON
    && bottom >= collider.y - SUPPORT_EPSILON,
  );
}

export function createCharacterPhysicsState(
  initial: Partial<CharacterPhysicsState> & Pick<CharacterPhysicsState, 'width' | 'height'>,
): CharacterPhysicsState {
  const width = Math.max(1, finite(initial.width, 1));
  const height = Math.max(1, finite(initial.height, 1));
  return {
    x: finite(initial.x, 0),
    y: finite(initial.y, 0),
    width,
    height,
    velocityX: finite(initial.velocityX, 0),
    velocityY: finite(initial.velocityY, 0),
    grounded: Boolean(initial.grounded),
    coyoteTimeMs: Math.max(0, finite(initial.coyoteTimeMs, 0)),
    jumpBufferMs: Math.max(0, finite(initial.jumpBufferMs, 0)),
    accumulatorMs: Math.max(0, finite(initial.accumulatorMs, 0)),
    pendingRootMotionX: finite(initial.pendingRootMotionX, 0),
    pendingRootMotionY: finite(initial.pendingRootMotionY, 0),
  };
}

function normalizeConfig(config: Partial<CharacterPhysicsConfig> = {}): CharacterPhysicsConfig {
  const base = DEFAULT_CHARACTER_PHYSICS_CONFIG;
  return {
    gravity: clamp(finite(config.gravity, base.gravity), 0, 100_000),
    maxFallSpeed: clamp(finite(config.maxFallSpeed, base.maxFallSpeed), 0, 100_000),
    moveSpeed: clamp(finite(config.moveSpeed, base.moveSpeed), 0, 100_000),
    groundAcceleration: clamp(finite(config.groundAcceleration, base.groundAcceleration), 0, 100_000),
    airAcceleration: clamp(finite(config.airAcceleration, base.airAcceleration), 0, 100_000),
    groundDeceleration: clamp(finite(config.groundDeceleration, base.groundDeceleration), 0, 100_000),
    airDeceleration: clamp(finite(config.airDeceleration, base.airDeceleration), 0, 100_000),
    jumpVelocity: clamp(finite(config.jumpVelocity, base.jumpVelocity), 0, 100_000),
    fixedStepMs: clamp(finite(config.fixedStepMs, base.fixedStepMs), 1, 50),
    maxSubSteps: Math.round(clamp(finite(config.maxSubSteps, base.maxSubSteps), 1, 64)),
    coyoteTimeMs: clamp(finite(config.coyoteTimeMs, base.coyoteTimeMs), 0, 1000),
    jumpBufferMs: clamp(finite(config.jumpBufferMs, base.jumpBufferMs), 0, 1000),
  };
}

/**
 * Advances a character with a bounded fixed-step accumulator, buffered jumping,
 * coyote time, swept axis-aligned collision resolution, and root-motion collision
 * handling. Large frame stalls are bounded to prevent a simulation spiral.
 */
export function stepCharacterPhysics(
  previous: CharacterPhysicsState,
  deltaMs: number,
  input: CharacterPhysicsInput,
  colliders: readonly CharacterPhysicsCollider[],
  partialConfig: Partial<CharacterPhysicsConfig> = {},
): CharacterPhysicsStepResult {
  const config = normalizeConfig(partialConfig);
  const safeDelta = clamp(finite(deltaMs, 0), 0, 1000);
  const accumulated = previous.accumulatorMs + safeDelta;
  const maxFrameMs = config.fixedStepMs * config.maxSubSteps;
  const acceptedTime = Math.min(accumulated, maxFrameMs);
  const droppedTimeMs = Math.max(0, accumulated - acceptedTime);
  let accumulatorMs = acceptedTime;
  const simulatedSteps = Math.min(config.maxSubSteps, Math.floor((accumulatorMs + EPSILON) / config.fixedStepMs));
  accumulatorMs -= simulatedSteps * config.fixedStepMs;

  let state = createCharacterPhysicsState({
    ...previous,
    jumpBufferMs: input.jumpPressed ? config.jumpBufferMs : previous.jumpBufferMs,
    pendingRootMotionX: previous.pendingRootMotionX + finite(input.rootMotionDelta?.x, 0),
    pendingRootMotionY: previous.pendingRootMotionY + finite(input.rootMotionDelta?.y, 0),
    accumulatorMs,
  });

  const moveX = clamp(finite(input.moveX, 0), -1, 1);
  const contacts = { left: false, right: false, ceiling: false, ground: false };
  let appliedRootX = 0;
  let appliedRootY = 0;

  if (simulatedSteps === 0) {
    return {
      state,
      contacts,
      appliedRootMotion: { x: 0, y: 0 },
      simulatedSteps,
      droppedTimeMs,
    };
  }

  const rootPerStepX = state.pendingRootMotionX / simulatedSteps;
  const rootPerStepY = state.pendingRootMotionY / simulatedSteps;
  const dt = config.fixedStepMs / 1000;

  for (let step = 0; step < simulatedSteps; step += 1) {
    let coyote = state.grounded
      ? config.coyoteTimeMs
      : Math.max(0, state.coyoteTimeMs - config.fixedStepMs);
    let jumpBuffer = Math.max(0, state.jumpBufferMs - (step === 0 ? 0 : config.fixedStepMs));
    let velocityY = state.velocityY;
    let grounded = state.grounded;

    if (jumpBuffer > 0 && (grounded || coyote > 0)) {
      velocityY = -config.jumpVelocity;
      grounded = false;
      coyote = 0;
      jumpBuffer = 0;
    }

    const targetVelocityX = moveX * config.moveSpeed;
    const acceleration = Math.abs(moveX) > EPSILON
      ? (grounded ? config.groundAcceleration : config.airAcceleration)
      : (grounded ? config.groundDeceleration : config.airDeceleration);
    const velocityX = approach(state.velocityX, targetVelocityX, acceleration * dt);
    if (grounded && velocityY > 0) velocityY = 0;
    if (!grounded || velocityY < 0) {
      velocityY = Math.min(config.maxFallSpeed, velocityY + config.gravity * dt);
    }

    let x = state.x;
    let y = state.y;
    const horizontal = resolveHorizontal(x, y, state.width, state.height, velocityX * dt, colliders);
    x = horizontal.x;
    if (horizontal.blocked) {
      contacts[horizontal.direction < 0 ? 'left' : 'right'] = true;
    }

    const vertical = resolveVertical(x, y, state.width, state.height, velocityY * dt, colliders);
    y = vertical.y;
    if (vertical.blocked) {
      if (vertical.direction > 0) {
        contacts.ground = true;
        grounded = true;
        velocityY = 0;
      } else {
        contacts.ceiling = true;
        velocityY = 0;
      }
    } else {
      grounded = hasGroundSupport(x, y, state.width, state.height, colliders);
      if (grounded && velocityY > 0) velocityY = 0;
    }

    // Root motion is a separate displacement channel and is collision-tested
    // independently so the caller can measure exactly how much was accepted.
    const rootHorizontal = resolveHorizontal(x, y, state.width, state.height, rootPerStepX, colliders);
    const beforeRootX = x;
    x = rootHorizontal.x;
    appliedRootX += x - beforeRootX;
    if (rootHorizontal.blocked) contacts[rootHorizontal.direction < 0 ? 'left' : 'right'] = true;

    const rootVertical = resolveVertical(x, y, state.width, state.height, rootPerStepY, colliders);
    const beforeRootY = y;
    y = rootVertical.y;
    appliedRootY += y - beforeRootY;
    if (rootVertical.blocked) {
      if (rootVertical.direction > 0) {
        velocityY = 0;
      } else {
        contacts.ceiling = true;
        velocityY = 0;
      }
    }
    // Root motion can walk or lift the body off a previously supported surface.
    grounded = hasGroundSupport(x, y, state.width, state.height, colliders);
    if (rootVertical.blocked && rootVertical.direction > 0) grounded = true;
    if (grounded) {
      contacts.ground = true;
      if (velocityY > 0) velocityY = 0;
    }

    state = {
      ...state,
      x,
      y,
      velocityX: horizontal.blocked ? 0 : velocityX,
      velocityY,
      grounded,
      coyoteTimeMs: grounded ? config.coyoteTimeMs : coyote,
      jumpBufferMs: jumpBuffer,
    };
  }

  state = {
    ...state,
    pendingRootMotionX: 0,
    pendingRootMotionY: 0,
  };

  return {
    state,
    contacts,
    appliedRootMotion: { x: appliedRootX, y: appliedRootY },
    simulatedSteps,
    droppedTimeMs,
  };
}
