import type { Point2D } from '../rig/affine2d';

export interface CharacterPhysicsBody {
  /** Body width in document pixels. */
  readonly width: number;
  /** Body height in document pixels. */
  readonly height: number;
}

export interface CharacterPhysicsCollider {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly enabled?: boolean;
}

export interface CharacterPhysicsConfig {
  readonly body: CharacterPhysicsBody;
  /** Positive acceleration in document pixels / second². */
  readonly gravity: number;
  readonly maxFallSpeed: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  readonly groundAcceleration: number;
  readonly airAcceleration: number;
  readonly groundDeceleration: number;
  readonly jumpSpeed: number;
  readonly coyoteTimeMs: number;
  readonly jumpBufferMs: number;
  readonly fixedStepMs: number;
  readonly maxSubSteps: number;
  readonly groundProbeDistance: number;
  readonly crouchSpeedMultiplier: number;
}

export interface CharacterPhysicsInput {
  /** Horizontal input in [-1, 1]. */
  readonly moveX?: number;
  readonly run?: boolean;
  readonly crouch?: boolean;
  /** Edge-triggered input; buffered until grounded or the coyote window expires. */
  readonly jumpPressed?: boolean;
  readonly attackPressed?: boolean;
  readonly dashPressed?: boolean;
  readonly hurtPressed?: boolean;
  readonly diePressed?: boolean;
}

export interface CharacterPhysicsState {
  /** Horizontal body center and vertical feet position, in document coordinates. */
  readonly position: Point2D;
  readonly spawnPosition: Point2D;
  /** Positive Y points down. */
  readonly velocity: Point2D;
  readonly grounded: boolean;
  readonly facing: -1 | 1;
  readonly coyoteTimeRemainingMs: number;
  readonly jumpBufferRemainingMs: number;
  readonly accumulatorMs: number;
  readonly tick: number;
}

export interface CharacterPhysicsContact {
  readonly colliderId: string;
  readonly kind: 'ground' | 'ceiling' | 'wall';
  readonly normal: Point2D;
}

export interface CharacterPhysicsAnimationSignals {
  /** Matches the Character Controller's 2D locomotion Blend Space: 0 idle, 1 walk, 2 run. */
  readonly moveSpeed: number;
  readonly facing: -1 | 1;
  readonly isRunning: boolean;
  readonly grounded: boolean;
  readonly isCrouching: boolean;
}

export interface CharacterPhysicsStepResult {
  readonly state: CharacterPhysicsState;
  readonly contacts: readonly CharacterPhysicsContact[];
  readonly animation: CharacterPhysicsAnimationSignals;
  readonly firedTriggers: readonly ('jump' | 'attack' | 'dash' | 'hurt' | 'die')[];
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_CHARACTER_PHYSICS_CONFIG: CharacterPhysicsConfig = Object.freeze({
  body: Object.freeze({ width: 28, height: 64 }),
  gravity: 1800,
  maxFallSpeed: 1200,
  walkSpeed: 220,
  runSpeed: 360,
  groundAcceleration: 1800,
  airAcceleration: 900,
  groundDeceleration: 2200,
  jumpSpeed: 620,
  coyoteTimeMs: 90,
  jumpBufferMs: 120,
  fixedStepMs: 1000 / 120,
  maxSubSteps: 16,
  groundProbeDistance: 2,
  crouchSpeedMultiplier: 0.45,
});

const EPSILON = 1e-7;
const MAX_COORDINATE = 1_000_000_000;

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function approach(current: number, target: number, amount: number): number {
  if (current < target) return Math.min(target, current + amount);
  if (current > target) return Math.max(target, current - amount);
  return target;
}

function sanitizeConfig(config: CharacterPhysicsConfig): CharacterPhysicsConfig {
  const bodyWidth = clamp(finite(config.body?.width, 28), 1, 100_000);
  const bodyHeight = clamp(finite(config.body?.height, 64), 1, 100_000);
  return {
    body: { width: bodyWidth, height: bodyHeight },
    gravity: clamp(finite(config.gravity, 1800), 0, 100_000),
    maxFallSpeed: clamp(finite(config.maxFallSpeed, 1200), 0, 100_000),
    walkSpeed: clamp(finite(config.walkSpeed, 220), 0, 100_000),
    runSpeed: clamp(finite(config.runSpeed, 360), 0, 100_000),
    groundAcceleration: clamp(finite(config.groundAcceleration, 1800), 0, 1_000_000),
    airAcceleration: clamp(finite(config.airAcceleration, 900), 0, 1_000_000),
    groundDeceleration: clamp(finite(config.groundDeceleration, 2200), 0, 1_000_000),
    jumpSpeed: clamp(finite(config.jumpSpeed, 620), 0, 100_000),
    coyoteTimeMs: clamp(finite(config.coyoteTimeMs, 90), 0, 2_000),
    jumpBufferMs: clamp(finite(config.jumpBufferMs, 120), 0, 2_000),
    fixedStepMs: clamp(finite(config.fixedStepMs, 1000 / 120), 1, 50),
    maxSubSteps: Math.round(clamp(finite(config.maxSubSteps, 16), 1, 64)),
    groundProbeDistance: clamp(finite(config.groundProbeDistance, 2), 0, 100),
    crouchSpeedMultiplier: clamp(finite(config.crouchSpeedMultiplier, 0.45), 0, 1),
  };
}

function sanitizeColliders(colliders: readonly CharacterPhysicsCollider[]): CharacterPhysicsCollider[] {
  return colliders
    .filter((collider) =>
      collider.enabled !== false &&
      typeof collider.id === 'string' &&
      collider.id.length > 0 &&
      Number.isFinite(collider.x) &&
      Number.isFinite(collider.y) &&
      Number.isFinite(collider.width) &&
      Number.isFinite(collider.height) &&
      collider.width > 0 &&
      collider.height > 0 &&
      Math.abs(collider.x) <= MAX_COORDINATE &&
      Math.abs(collider.y) <= MAX_COORDINATE &&
      collider.width <= MAX_COORDINATE &&
      collider.height <= MAX_COORDINATE,
    )
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id));
}

function horizontalOverlap(centerX: number, width: number, collider: CharacterPhysicsCollider): boolean {
  const half = width / 2;
  return centerX + half > collider.x + EPSILON &&
    centerX - half < collider.x + collider.width - EPSILON;
}

function verticalOverlap(feetY: number, bodyHeight: number, collider: CharacterPhysicsCollider): boolean {
  const top = feetY - bodyHeight;
  const bottom = feetY;
  return top < collider.y + collider.height - EPSILON &&
    bottom > collider.y + EPSILON;
}

function addContact(
  contacts: Map<string, CharacterPhysicsContact>,
  colliderId: string,
  kind: CharacterPhysicsContact['kind'],
  normal: Point2D,
): void {
  contacts.set(`${colliderId}:${kind}`, { colliderId, kind, normal });
}

function resolveHorizontal(
  position: Point2D,
  dx: number,
  body: CharacterPhysicsBody,
  colliders: readonly CharacterPhysicsCollider[],
  contacts: Map<string, CharacterPhysicsContact>,
): { position: Point2D; hit: boolean } {
  if (Math.abs(dx) <= EPSILON) return { position, hit: false };
  const halfWidth = body.width / 2;
  const currentLeft = position.x - halfWidth;
  const currentRight = position.x + halfWidth;
  const nextLeft = currentLeft + dx;
  const nextRight = currentRight + dx;
  let resolvedX = position.x;
  let hit = false;

  for (const collider of colliders) {
    if (!verticalOverlap(position.y, body.height, collider)) continue;
    if (dx > 0 && currentRight <= collider.x + EPSILON && nextRight > collider.x) {
      const candidate = collider.x - halfWidth;
      if (candidate < resolvedX + dx) resolvedX = Math.min(resolvedX + dx, candidate);
      hit = true;
      addContact(contacts, collider.id, 'wall', { x: -1, y: 0 });
    } else if (dx < 0 && currentLeft >= collider.x + collider.width - EPSILON &&
      nextLeft < collider.x + collider.width) {
      const candidate = collider.x + collider.width + halfWidth;
      if (candidate > resolvedX + dx) resolvedX = Math.max(resolvedX + dx, candidate);
      hit = true;
      addContact(contacts, collider.id, 'wall', { x: 1, y: 0 });
    }
  }

  return { position: { x: resolvedX, y: position.y }, hit };
}

function resolveVertical(
  position: Point2D,
  dy: number,
  body: CharacterPhysicsBody,
  colliders: readonly CharacterPhysicsCollider[],
  contacts: Map<string, CharacterPhysicsContact>,
): { position: Point2D; grounded: boolean; hitCeiling: boolean } {
  if (dy > 0) {
    let resolvedY = position.y + dy;
    let grounded = false;
    for (const collider of colliders) {
      if (!horizontalOverlap(position.x, body.width, collider)) continue;
      const crossesTop = position.y <= collider.y + EPSILON && resolvedY >= collider.y - EPSILON;
      if (crossesTop && collider.y < resolvedY + EPSILON) {
        resolvedY = Math.min(resolvedY, collider.y);
        grounded = true;
        addContact(contacts, collider.id, 'ground', { x: 0, y: -1 });
      }
    }
    return { position: { x: position.x, y: resolvedY }, grounded, hitCeiling: false };
  }

  if (dy < 0) {
    const previousTop = position.y - body.height;
    let resolvedY = position.y + dy;
    let hitCeiling = false;
    for (const collider of colliders) {
      if (!horizontalOverlap(position.x, body.width, collider)) continue;
      const colliderBottom = collider.y + collider.height;
      const nextTop = resolvedY - body.height;
      const crossesBottom = previousTop >= colliderBottom - EPSILON && nextTop <= colliderBottom + EPSILON;
      if (crossesBottom) {
        resolvedY = Math.max(resolvedY, colliderBottom + body.height);
        hitCeiling = true;
        addContact(contacts, collider.id, 'ceiling', { x: 0, y: 1 });
      }
    }
    return { position: { x: position.x, y: resolvedY }, grounded: false, hitCeiling };
  }

  return { position, grounded: false, hitCeiling: false };
}

function findGroundSupport(
  position: Point2D,
  body: CharacterPhysicsBody,
  colliders: readonly CharacterPhysicsCollider[],
  probeDistance: number,
): CharacterPhysicsCollider | undefined {
  for (const collider of colliders) {
    const gap = collider.y - position.y;
    if (gap >= -EPSILON && gap <= probeDistance + EPSILON &&
      horizontalOverlap(position.x, body.width, collider)) {
      return collider;
    }
  }
  return undefined;
}

/** Creates an immutable initial character body. position.y is the feet coordinate, not the center. */
export function createCharacterPhysicsState(spawn: Point2D): CharacterPhysicsState {
  const x = clamp(finite(spawn.x, 0), -MAX_COORDINATE, MAX_COORDINATE);
  const y = clamp(finite(spawn.y, 0), -MAX_COORDINATE, MAX_COORDINATE);
  return {
    position: { x, y },
    spawnPosition: { x, y },
    velocity: { x: 0, y: 0 },
    grounded: false,
    facing: 1,
    coyoteTimeRemainingMs: 0,
    jumpBufferRemainingMs: 0,
    accumulatorMs: 0,
    tick: 0,
  };
}

/**
 * Deterministic fixed-step 2D character simulation against static axis-aligned solids.
 * The body is represented by an upright AABB; X is its center and Y is its feet.
 * The function is pure: callers own and replace the returned state.
 */
export function stepCharacterPhysics(
  previous: CharacterPhysicsState,
  input: CharacterPhysicsInput,
  world: readonly CharacterPhysicsCollider[],
  rawConfig: CharacterPhysicsConfig = DEFAULT_CHARACTER_PHYSICS_CONFIG,
  deltaMs: number,
): CharacterPhysicsStepResult {
  const config = sanitizeConfig(rawConfig);
  const colliders = sanitizeColliders(world);
  const contacts = new Map<string, CharacterPhysicsContact>();
  const moveX = clamp(finite(input.moveX, 0), -1, 1);
  const crouching = input.crouch === true;
  const running = input.run === true && Math.abs(moveX) > EPSILON && !crouching;
  const targetSpeed = moveX * (running ? config.runSpeed : config.walkSpeed * (crouching ? config.crouchSpeedMultiplier : 1));
  const triggers: Array<'jump' | 'attack' | 'dash' | 'hurt' | 'die'> = [];
  if (input.jumpPressed) triggers.push('jump');
  if (input.attackPressed) triggers.push('attack');
  if (input.dashPressed) triggers.push('dash');
  if (input.hurtPressed) triggers.push('hurt');
  if (input.diePressed) triggers.push('die');

  const fixedStep = config.fixedStepMs;
  const maxAcceptedDelta = fixedStep * config.maxSubSteps;
  const incomingDelta = clamp(finite(deltaMs, 0), 0, 60_000);
  const acceptedDelta = Math.min(incomingDelta, maxAcceptedDelta);
  const droppedTimeMs = Math.max(0, incomingDelta - acceptedDelta);
  let accumulatorMs = Math.max(0, finite(previous.accumulatorMs, 0)) + acceptedDelta;
  const simulatedSteps = Math.min(config.maxSubSteps, Math.floor((accumulatorMs + EPSILON) / fixedStep));
  accumulatorMs = Math.max(0, accumulatorMs - simulatedSteps * fixedStep);

  let position = {
    x: clamp(finite(previous.position.x, 0), -MAX_COORDINATE, MAX_COORDINATE),
    y: clamp(finite(previous.position.y, 0), -MAX_COORDINATE, MAX_COORDINATE),
  };
  let velocity = {
    x: clamp(finite(previous.velocity.x, 0), -100_000, 100_000),
    y: clamp(finite(previous.velocity.y, 0), -100_000, 100_000),
  };
  let grounded = previous.grounded === true;
  let facing: -1 | 1 = previous.facing === -1 ? -1 : 1;
  let coyoteRemaining = clamp(finite(previous.coyoteTimeRemainingMs, 0), 0, 2_000);
  let jumpBufferRemaining = Math.max(0, finite(previous.jumpBufferRemainingMs, 0));
  if (input.jumpPressed) jumpBufferRemaining = config.jumpBufferMs;

  for (let step = 0; step < simulatedSteps; step += 1) {
    const dt = fixedStep / 1000;
    const wasGrounded = grounded;
    if (Math.abs(moveX) > EPSILON) facing = moveX < 0 ? -1 : 1;

    if (grounded) coyoteRemaining = config.coyoteTimeMs;
    if (jumpBufferRemaining > 0 && (grounded || coyoteRemaining > 0)) {
      velocity = { ...velocity, y: -config.jumpSpeed };
      grounded = false;
      coyoteRemaining = 0;
      jumpBufferRemaining = 0;
    }

    const acceleration = grounded ? config.groundAcceleration : config.airAcceleration;
    const horizontalRate = Math.abs(targetSpeed) > EPSILON ? acceleration : config.groundDeceleration;
    velocity = {
      x: approach(velocity.x, targetSpeed, horizontalRate * dt),
      y: grounded ? 0 : Math.min(config.maxFallSpeed, velocity.y + config.gravity * dt),
    };

    const horizontal = resolveHorizontal(position, velocity.x * dt, config.body, colliders, contacts);
    position = horizontal.position;
    if (horizontal.hit) velocity = { ...velocity, x: 0 };

    const vertical = resolveVertical(position, velocity.y * dt, config.body, colliders, contacts);
    position = vertical.position;
    if (vertical.grounded) {
      grounded = true;
      velocity = { ...velocity, y: 0 };
    } else if (vertical.hitCeiling) {
      velocity = { ...velocity, y: 0 };
    } else {
      grounded = false;
    }

    if (!grounded && velocity.y >= 0) {
      const support = findGroundSupport(position, config.body, colliders, config.groundProbeDistance);
      if (support) {
        position = { ...position, y: support.y };
        grounded = true;
        velocity = { ...velocity, y: 0 };
        addContact(contacts, support.id, 'ground', { x: 0, y: -1 });
      }
    }

    if (grounded) {
      coyoteRemaining = config.coyoteTimeMs;
    } else if (wasGrounded) {
      coyoteRemaining = Math.max(0, config.coyoteTimeMs - fixedStep);
    } else {
      coyoteRemaining = Math.max(0, coyoteRemaining - fixedStep);
    }
    if (jumpBufferRemaining > 0) {
      jumpBufferRemaining = Math.max(0, jumpBufferRemaining - fixedStep);
    }
  }

  const state: CharacterPhysicsState = {
    position,
    spawnPosition: previous.spawnPosition,
    velocity,
    grounded,
    facing,
    coyoteTimeRemainingMs: coyoteRemaining,
    jumpBufferRemainingMs: jumpBufferRemaining,
    accumulatorMs,
    tick: previous.tick + simulatedSteps,
  };
  const animation: CharacterPhysicsAnimationSignals = {
    moveSpeed: Math.abs(moveX) <= EPSILON ? 0 : running ? 2 : 1,
    facing,
    isRunning: running,
    grounded,
    isCrouching: crouching,
  };

  return {
    state,
    contacts: [...contacts.values()],
    animation,
    firedTriggers: triggers,
    simulatedSteps,
    droppedTimeMs,
  };
}

/** Offset to pass to evaluateRigFk / evaluateDocumentRigsFk for native root-motion composition. */
export function getCharacterPhysicsRootAnchorOffset(state: CharacterPhysicsState): Point2D {
  return {
    x: state.position.x - state.spawnPosition.x,
    y: state.position.y - state.spawnPosition.y,
  };
}
