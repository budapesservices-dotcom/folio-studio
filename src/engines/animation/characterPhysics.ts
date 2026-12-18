export interface CharacterCollider {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Reserved for a future one-way-platform phase; omitted means solid AABB. */
  readonly oneWay?: boolean;
}

export interface CharacterBodyState {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly grounded: boolean;
  readonly facing: -1 | 1;
  readonly crouched: boolean;
}

export interface CharacterPhysicsState {
  readonly body: CharacterBodyState;
  readonly standingHeight: number;
  readonly accumulatorMs: number;
  readonly tick: number;
  readonly pendingJump: boolean;
}

export interface CharacterControllerConfig {
  readonly fixedStepMs: number;
  readonly maxSubSteps: number;
  readonly maxFrameDeltaMs: number;
  readonly moveSpeed: number;
  readonly runMultiplier: number;
  readonly acceleration: number;
  readonly deceleration: number;
  readonly gravity: number;
  readonly terminalVelocity: number;
  readonly jumpSpeed: number;
  readonly crouchHeight: number;
  readonly collisionSkin: number;
  readonly groundProbe: number;
}

export interface CharacterControllerInput {
  /** Horizontal and vertical analog axes, normally in [-1, 1]. */
  readonly moveX?: number;
  readonly moveY?: number;
  readonly run?: boolean;
  readonly crouch?: boolean;
  /** Edge-triggered jump. It is retained until the next fixed physics step. */
  readonly jumpPressed?: boolean;
  /** Root-motion velocity from the sampled animation, in document px/s. */
  readonly rootMotionVelocityX?: number;
  readonly rootMotionVelocityY?: number;
  /** Elapsed wall-clock time since the previous simulation tick. */
  readonly dtMs?: number;
}

export interface CharacterControllerEvents {
  readonly jumped: boolean;
  readonly landed: boolean;
  readonly hitWall: boolean;
  readonly hitCeiling: boolean;
}

export interface CharacterControllerStepResult {
  readonly state: CharacterPhysicsState;
  readonly events: CharacterControllerEvents;
  readonly parameters: Readonly<Record<string, boolean | number>>;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_CHARACTER_CONTROLLER_CONFIG: CharacterControllerConfig = Object.freeze({
  fixedStepMs: 1000 / 120,
  maxSubSteps: 16,
  maxFrameDeltaMs: 100,
  moveSpeed: 220,
  runMultiplier: 1.65,
  acceleration: 1800,
  deceleration: 2200,
  gravity: 1800,
  terminalVelocity: 1400,
  jumpSpeed: 620,
  crouchHeight: 36,
  collisionSkin: 0.5,
  groundProbe: 1.5,
});

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function overlapsX(x: number, width: number, collider: CharacterCollider, skin: number): boolean {
  return x + width > collider.x + skin && x < collider.x + collider.width - skin;
}

function overlapsY(y: number, height: number, collider: CharacterCollider, skin: number): boolean {
  return y + height > collider.y + skin && y < collider.y + collider.height - skin;
}

export function createCharacterPhysicsState(
  body: Omit<CharacterBodyState, 'grounded' | 'facing' | 'crouched'> &
    Partial<Pick<CharacterBodyState, 'grounded' | 'facing' | 'crouched'>>,
): CharacterPhysicsState {
  const normalizedBody: CharacterBodyState = {
    ...body,
    velocityX: finiteOr(body.velocityX, 0),
    velocityY: finiteOr(body.velocityY, 0),
    grounded: body.grounded ?? false,
    facing: body.facing ?? 1,
    crouched: body.crouched ?? false,
  };
  return {
    body: normalizedBody,
    standingHeight: Math.max(1, normalizedBody.height),
    accumulatorMs: 0,
    tick: 0,
    pendingJump: false,
  };
}

/**
 * Deterministic AABB character controller with a fixed-step accumulator.
 * World coordinates follow FOLIO's +X-right / +Y-down convention.
 *
 * This is a kinematic controller over static solid colliders (not a general rigid-body
 * solver): it provides swept axis collision, ground/ceiling detection, run/crouch,
 * jump buffering, and animation root-motion velocity consumption.
 */
export function stepCharacterController(
  previous: CharacterPhysicsState,
  input: CharacterControllerInput,
  colliders: readonly CharacterCollider[],
  overrides: Partial<CharacterControllerConfig> = {},
): CharacterControllerStepResult {
  const config = { ...DEFAULT_CHARACTER_CONTROLLER_CONFIG, ...overrides };
  const fixedStepMs = clamp(finiteOr(config.fixedStepMs, 1000 / 120), 1, 50);
  const maxSubSteps = Math.max(1, Math.min(64, Math.floor(finiteOr(config.maxSubSteps, 16))));
  const maxFrameDeltaMs = clamp(finiteOr(config.maxFrameDeltaMs, 100), fixedStepMs, 1000);
  const frameDelta = Math.max(0, finiteOr(input.dtMs, 0));
  const acceptedDelta = Math.min(frameDelta, maxFrameDeltaMs);
  const maxAccumulator = fixedStepMs * maxSubSteps;
  const rawAccumulator = previous.accumulatorMs + acceptedDelta;
  let accumulatorMs = Math.min(rawAccumulator, maxAccumulator);
  const droppedTimeMs = Math.max(0, frameDelta - acceptedDelta) + Math.max(0, rawAccumulator - maxAccumulator);
  const simulatedSteps = Math.min(maxSubSteps, Math.floor((accumulatorMs + 1e-9) / fixedStepMs));

  const moveX = clamp(finiteOr(input.moveX, 0), -1, 1);
  const run = input.run === true;
  const crouch = input.crouch === true;
  const orderedColliders = colliders.filter((item) =>
    Number.isFinite(item.x) && Number.isFinite(item.y) &&
    Number.isFinite(item.width) && Number.isFinite(item.height) &&
    item.width > 0 && item.height > 0,
  );

  let body: CharacterBodyState = { ...previous.body };
  let pendingJump = previous.pendingJump || input.jumpPressed === true;
  let jumped = false;
  let landed = false;
  let hitWall = false;
  let hitCeiling = false;
  const dt = fixedStepMs / 1000;

  for (let step = 0; step < simulatedSteps; step += 1) {
    const wasGrounded = body.grounded;
    let y = body.y;
    let height = body.height;
    const safeCrouchHeight = clamp(config.crouchHeight, 1, previous.standingHeight);
    if (crouch && height > safeCrouchHeight) {
      y += height - safeCrouchHeight;
      height = safeCrouchHeight;
    } else if (!crouch && body.crouched && height < previous.standingHeight) {
      const standingHeight = previous.standingHeight;
      const standingY = y - (standingHeight - height);
      const blockedAbove = orderedColliders.some((collider) =>
        collider.oneWay !== true &&
        overlapsX(body.x, body.width, collider, config.collisionSkin) &&
        overlapsY(standingY, standingHeight, collider, config.collisionSkin),
      );
      if (!blockedAbove) {
        height = standingHeight;
        y = standingY;
      }
    }

    let velocityX = body.velocityX;
    const speed = config.moveSpeed * (run ? config.runMultiplier : 1);
    const targetVelocityX = moveX * speed;
    const rate = Math.abs(targetVelocityX) > 0.001 ? config.acceleration : config.deceleration;
    const maxVelocityChange = Math.max(0, rate) * dt;
    velocityX += clamp(targetVelocityX - velocityX, -maxVelocityChange, maxVelocityChange);

    let velocityY = Math.min(config.terminalVelocity, body.velocityY + config.gravity * dt);
    if (pendingJump && wasGrounded) {
      velocityY = -Math.abs(config.jumpSpeed);
      pendingJump = false;
      jumped = true;
    }

    const rootVelocityX = finiteOr(input.rootMotionVelocityX, 0);
    const rootVelocityY = finiteOr(input.rootMotionVelocityY, 0);
    let dx = (velocityX + rootVelocityX) * dt;
    let dy = (velocityY + rootVelocityY) * dt;

    // Horizontal swept collision: clamp displacement at the first wall crossed.
    if (Math.abs(dx) > 0) {
      let allowedDx = dx;
      for (const collider of orderedColliders) {
        if (collider.oneWay === true) continue;
        if (!overlapsY(y, height, collider, config.collisionSkin)) continue;
        if (dx > 0) {
          const oldEdge = body.x + body.width;
          const newEdge = oldEdge + allowedDx;
          if (oldEdge <= collider.x + config.collisionSkin && newEdge > collider.x) {
            allowedDx = Math.min(allowedDx, collider.x - oldEdge);
            hitWall = true;
          }
        } else {
          const oldEdge = body.x;
          const newEdge = oldEdge + allowedDx;
          const colliderRight = collider.x + collider.width;
          if (oldEdge >= colliderRight - config.collisionSkin && newEdge < colliderRight) {
            allowedDx = Math.max(allowedDx, colliderRight - oldEdge);
            hitWall = true;
          }
        }
      }
      dx = allowedDx;
    }
    const x = body.x + dx;

    // Vertical swept collision: land on floors or stop at ceilings without tunnelling.
    const oldTop = y;
    const oldBottom = y + height;
    const nextTop = oldTop + dy;
    const nextBottom = oldBottom + dy;
    let grounded = false;
    if (dy >= 0) {
      for (const collider of orderedColliders) {
        if (!overlapsX(x, body.width, collider, config.collisionSkin)) continue;
        if (
          oldBottom <= collider.y + config.groundProbe &&
          nextBottom >= collider.y - config.collisionSkin
        ) {
          dy = Math.min(dy, collider.y - oldBottom);
          grounded = true;
          velocityY = 0;
        }
      }
    } else {
      for (const collider of orderedColliders) {
        if (collider.oneWay === true) continue;
        if (!overlapsX(x, body.width, collider, config.collisionSkin)) continue;
        const colliderBottom = collider.y + collider.height;
        if (oldTop >= colliderBottom - config.collisionSkin && nextTop <= colliderBottom) {
          dy = Math.max(dy, colliderBottom - oldTop);
          velocityY = 0;
          hitCeiling = true;
        }
      }
    }
    const nextY = y + dy;

    // Small downward probe retains stable grounding when vertical velocity is zero.
    if (!grounded && velocityY >= 0) {
      for (const collider of orderedColliders) {
        if (
          overlapsX(x, body.width, collider, config.collisionSkin) &&
          Math.abs(nextY + height - collider.y) <= config.groundProbe
        ) {
          grounded = true;
          break;
        }
      }
    }
    if (grounded) {
      landed = landed || !wasGrounded;
      velocityY = 0;
    }

    const facing = Math.abs(moveX) > 0.05 ? (moveX < 0 ? -1 : 1) : body.facing;
    body = {
      ...body,
      x,
      y: nextY,
      height,
      velocityX: hitWall && Math.abs(dx) < Math.abs((velocityX + rootVelocityX) * dt) ? 0 : velocityX,
      velocityY,
      grounded,
      facing,
      crouched: crouch,
    };
    accumulatorMs -= fixedStepMs;
  }

  const absoluteSpeed = Math.abs(body.velocityX);
  const parameters: Readonly<Record<string, boolean | number>> = {
    moveX,
    moveY: clamp(finiteOr(input.moveY, 0), -1, 1),
    horizontalSpeed: absoluteSpeed,
    verticalSpeed: body.velocityY,
    grounded: body.grounded,
    isGrounded: body.grounded,
    isFalling: !body.grounded && body.velocityY > 10,
    isJumping: !body.grounded && body.velocityY < -10,
    isCrouching: body.crouched,
    isRunning: run && absoluteSpeed > 1,
    facingRight: body.facing > 0,
  };

  return {
    state: {
      body,
      accumulatorMs: Math.max(0, accumulatorMs),
      standingHeight: previous.standingHeight,
      tick: previous.tick + simulatedSteps,
      pendingJump,
    },
    events: { jumped, landed, hitWall, hitCeiling },
    parameters,
    simulatedSteps,
    droppedTimeMs,
  };
}
