/**
 * Deterministic 2D character-body simulation.
 *
 * Coordinates use the same canvas convention as FOLIO: +X right, +Y down.
 * The solver is intentionally independent from DOM, Preact and project AST.
 */

export interface PhysicsCollider2D {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** One-way platforms only block downward movement from above. */
  readonly oneWay?: boolean;
  readonly enabled?: boolean;
}

export interface CharacterPhysicsWorld {
  readonly gravityY?: number;
  readonly colliders: readonly PhysicsCollider2D[];
}

export interface CharacterPhysicsState {
  readonly x: number;
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly grounded: boolean;
  readonly coyoteTimeMs: number;
  readonly jumpBufferMs: number;
  readonly accumulatorMs: number;
  readonly originX: number;
  readonly originY: number;
  readonly facing: -1 | 1;
}

export interface CharacterPhysicsInput {
  /** Horizontal movement in [-1, 1]. */
  readonly moveX?: number;
  /** Optional vertical movement, currently exposed to custom controllers. */
  readonly moveY?: number;
  readonly jumpPressed?: boolean;
  readonly jumpHeld?: boolean;
  readonly runHeld?: boolean;
}

export interface CharacterPhysicsConfig {
  readonly bodyWidth: number;
  readonly bodyHeight: number;
  readonly gravityY: number;
  readonly walkSpeed: number;
  readonly runSpeed: number;
  readonly groundAcceleration: number;
  readonly airAcceleration: number;
  readonly groundDeceleration: number;
  readonly airDeceleration: number;
  readonly jumpVelocity: number;
  readonly maxFallSpeed: number;
  readonly coyoteTimeMs: number;
  readonly jumpBufferMs: number;
  readonly fixedStepMs: number;
  readonly maxSubSteps: number;
  /** Offset from the body top-left to the rig root anchor. */
  readonly rootAnchorOffsetX: number;
  readonly rootAnchorOffsetY: number;
}

export interface CharacterPhysicsContacts {
  readonly grounded: boolean;
  readonly hitCeiling: boolean;
  readonly hitLeftWall: boolean;
  readonly hitRightWall: boolean;
  readonly colliderIds: readonly string[];
}

export interface CharacterPhysicsResult {
  readonly state: CharacterPhysicsState;
  readonly contacts: CharacterPhysicsContacts;
  readonly rootMotionDelta: { readonly x: number; readonly y: number };
  readonly rootAnchor: { readonly x: number; readonly y: number };
  readonly normalizedMoveSpeed: number;
  readonly facing: -1 | 1;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
}

export const DEFAULT_CHARACTER_PHYSICS_CONFIG: CharacterPhysicsConfig = Object.freeze({
  bodyWidth: 34,
  bodyHeight: 72,
  gravityY: 1800,
  walkSpeed: 210,
  runSpeed: 340,
  groundAcceleration: 1900,
  airAcceleration: 950,
  groundDeceleration: 2400,
  airDeceleration: 450,
  jumpVelocity: 620,
  maxFallSpeed: 1250,
  coyoteTimeMs: 90,
  jumpBufferMs: 120,
  fixedStepMs: 1000 / 120,
  maxSubSteps: 12,
  rootAnchorOffsetX: 17,
  rootAnchorOffsetY: 72,
});

const EPSILON = 1e-7;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function approach(current: number, target: number, amount: number): number {
  if (current < target) return Math.min(target, current + amount);
  return Math.max(target, current - amount);
}

function isValidCollider(collider: PhysicsCollider2D): boolean {
  return Boolean(
    collider &&
    collider.enabled !== false &&
    collider.id &&
    Number.isFinite(collider.x) &&
    Number.isFinite(collider.y) &&
    Number.isFinite(collider.width) &&
    Number.isFinite(collider.height) &&
    collider.width > 0 &&
    collider.height > 0
  );
}

function overlaps(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return aMax > bMin + EPSILON && aMin < bMax - EPSILON;
}

export function createCharacterPhysicsState(
  x = 0,
  y = 0,
  facing: -1 | 1 = 1,
): CharacterPhysicsState {
  const startX = finite(x, 0);
  const startY = finite(y, 0);
  return {
    x: startX,
    y: startY,
    velocityX: 0,
    velocityY: 0,
    grounded: false,
    coyoteTimeMs: 0,
    jumpBufferMs: 0,
    accumulatorMs: 0,
    originX: startX,
    originY: startY,
    facing,
  };
}

function probeGround(
  x: number,
  y: number,
  width: number,
  height: number,
  colliders: readonly PhysicsCollider2D[],
): string | null {
  const bottom = y + height;
  for (const collider of colliders) {
    if (!isValidCollider(collider)) continue;
    if (
      overlaps(x, x + width, collider.x, collider.x + collider.width) &&
      bottom <= collider.y + 1 &&
      bottom + 1 >= collider.y &&
      (collider.oneWay || bottom <= collider.y + 1)
    ) return collider.id;
  }
  return null;
}

/**
 * Advances a character body using a bounded fixed-step accumulator.
 *
 * Collision resolution is swept per axis, so fast horizontal/vertical motion
 * cannot skip thin platforms between fixed steps. Root-motion delta is the
 * displacement produced by this call; state positions remain the replay source.
 */
export function stepCharacterPhysics(
  state: CharacterPhysicsState,
  input: CharacterPhysicsInput,
  world: CharacterPhysicsWorld,
  dtMs: number,
  config: Partial<CharacterPhysicsConfig> = {},
): CharacterPhysicsResult {
  const cfg: CharacterPhysicsConfig = { ...DEFAULT_CHARACTER_PHYSICS_CONFIG, ...config };
  const fixedStepMs = clamp(finite(cfg.fixedStepMs, DEFAULT_CHARACTER_PHYSICS_CONFIG.fixedStepMs), 1, 1000 / 30);
  const maxSubSteps = Math.round(clamp(finite(cfg.maxSubSteps, 12), 1, 64));
  const safeDt = clamp(finite(dtMs, 0), 0, 250);
  const validColliders = (world?.colliders ?? []).filter(isValidCollider);
  const moveX = clamp(finite(input.moveX, 0), -1, 1);
  const targetSpeed = moveX * (input.runHeld ? cfg.runSpeed : cfg.walkSpeed);
  let x = finite(state.x, 0);
  let y = finite(state.y, 0);
  let velocityX = finite(state.velocityX, 0);
  let velocityY = finite(state.velocityY, 0);
  let grounded = Boolean(state.grounded);
  let coyoteTimeMs = clamp(finite(state.coyoteTimeMs, 0), 0, cfg.coyoteTimeMs);
  let jumpBufferMs = clamp(finite(state.jumpBufferMs, 0), 0, cfg.jumpBufferMs);
  let accumulatorMs = clamp(finite(state.accumulatorMs, 0), 0, fixedStepMs * maxSubSteps);
  let facing: -1 | 1 = state.facing === -1 ? -1 : 1;
  let hitCeiling = false;
  let hitLeftWall = false;
  let hitRightWall = false;
  const contacted = new Set<string>();

  if (input.jumpPressed) jumpBufferMs = cfg.jumpBufferMs;
  if (moveX < -0.05) facing = -1;
  else if (moveX > 0.05) facing = 1;

  // Resolve a character already touching a floor before consuming jump input.
  if (!grounded) {
    const initialGroundId = probeGround(x, y, cfg.bodyWidth, cfg.bodyHeight, validColliders);
    if (initialGroundId) {
      grounded = true;
      coyoteTimeMs = cfg.coyoteTimeMs;
      contacted.add(initialGroundId);
    }
  }

  accumulatorMs += safeDt;
  let simulatedSteps = 0;
  while (accumulatorMs + EPSILON >= fixedStepMs && simulatedSteps < maxSubSteps) {
    const stepSeconds = fixedStepMs / 1000;
    const wasGrounded = grounded;
    if (wasGrounded) coyoteTimeMs = cfg.coyoteTimeMs;
    else coyoteTimeMs = Math.max(0, coyoteTimeMs - fixedStepMs);
    jumpBufferMs = Math.max(0, jumpBufferMs - (input.jumpPressed && simulatedSteps === 0 ? 0 : fixedStepMs));

    const acceleration = grounded ? cfg.groundAcceleration : cfg.airAcceleration;
    const deceleration = grounded ? cfg.groundDeceleration : cfg.airDeceleration;
    velocityX = moveX === 0
      ? approach(velocityX, 0, deceleration * stepSeconds)
      : approach(velocityX, targetSpeed, acceleration * stepSeconds);

    if (jumpBufferMs > 0 && (grounded || coyoteTimeMs > 0)) {
      velocityY = -Math.abs(cfg.jumpVelocity);
      grounded = false;
      coyoteTimeMs = 0;
      jumpBufferMs = 0;
    }
    if (input.jumpHeld === false && velocityY < -Math.abs(cfg.jumpVelocity) * 0.35) {
      velocityY = Math.max(velocityY, -Math.abs(cfg.jumpVelocity) * 0.42);
    }

    // Horizontal sweep.
    const previousX = x;
    let nextX = x + velocityX * stepSeconds;
    if (Math.abs(velocityX) > EPSILON) {
      for (const collider of validColliders) {
        if (collider.oneWay) continue;
        if (!overlaps(y, y + cfg.bodyHeight, collider.y, collider.y + collider.height)) continue;
        if (velocityX > 0) {
          const wallX = collider.x;
          if (previousX + cfg.bodyWidth <= wallX + EPSILON && nextX + cfg.bodyWidth > wallX) {
            nextX = Math.min(nextX, wallX - cfg.bodyWidth);
            velocityX = 0;
            hitRightWall = true;
            contacted.add(collider.id);
          } else if (overlaps(nextX, nextX + cfg.bodyWidth, collider.x, collider.x + collider.width)) {
            nextX = Math.min(nextX, collider.x - cfg.bodyWidth);
            velocityX = 0;
            hitRightWall = true;
            contacted.add(collider.id);
          }
        } else {
          const wallRight = collider.x + collider.width;
          if (previousX >= wallRight - EPSILON && nextX < wallRight) {
            nextX = Math.max(nextX, wallRight);
            velocityX = 0;
            hitLeftWall = true;
            contacted.add(collider.id);
          } else if (overlaps(nextX, nextX + cfg.bodyWidth, collider.x, collider.x + collider.width)) {
            nextX = Math.max(nextX, wallRight);
            velocityX = 0;
            hitLeftWall = true;
            contacted.add(collider.id);
          }
        }
      }
    }
    x = nextX;

    // Vertical sweep. One-way surfaces only catch a body descending from above.
    const previousY = y;
    const previousBottom = previousY + cfg.bodyHeight;
    let nextY = y + velocityY * stepSeconds;
    grounded = false;
    if (velocityY >= 0) {
      for (const collider of validColliders) {
        if (!overlaps(x, x + cfg.bodyWidth, collider.x, collider.x + collider.width)) continue;
        if (collider.oneWay && previousBottom > collider.y + EPSILON) continue;
        if (previousBottom <= collider.y + EPSILON && nextY + cfg.bodyHeight >= collider.y) {
          nextY = Math.min(nextY, collider.y - cfg.bodyHeight);
          velocityY = 0;
          grounded = true;
          contacted.add(collider.id);
        } else if (!collider.oneWay && overlaps(nextY, nextY + cfg.bodyHeight, collider.y, collider.y + collider.height)) {
          const penetrationTop = nextY + cfg.bodyHeight - collider.y;
          const penetrationBottom = collider.y + collider.height - nextY;
          if (penetrationTop <= penetrationBottom) {
            nextY -= penetrationTop;
            velocityY = 0;
            grounded = true;
          } else {
            nextY += penetrationBottom;
            velocityY = Math.max(0, velocityY);
          }
          contacted.add(collider.id);
        }
      }
    } else {
      for (const collider of validColliders) {
        if (collider.oneWay) continue;
        if (!overlaps(x, x + cfg.bodyWidth, collider.x, collider.x + collider.width)) continue;
        const previousTop = previousY;
        const ceilingBottom = collider.y + collider.height;
        if (previousTop >= ceilingBottom - EPSILON && nextY < ceilingBottom) {
          nextY = Math.max(nextY, ceilingBottom);
          velocityY = 0;
          hitCeiling = true;
          contacted.add(collider.id);
        } else if (overlaps(nextY, nextY + cfg.bodyHeight, collider.y, collider.y + collider.height)) {
          nextY = Math.max(nextY, ceilingBottom);
          velocityY = 0;
          hitCeiling = true;
          contacted.add(collider.id);
        }
      }
    }
    y = nextY;
    if (!grounded) {
      const groundId = probeGround(x, y, cfg.bodyWidth, cfg.bodyHeight, validColliders);
      if (groundId) {
        grounded = true;
        velocityY = Math.max(0, velocityY);
        contacted.add(groundId);
      }
    }
    if (grounded) {
      coyoteTimeMs = cfg.coyoteTimeMs;
      velocityY = 0;
    } else {
      velocityY = clamp(
        velocityY + finite(world?.gravityY, cfg.gravityY) * stepSeconds,
        -Math.abs(cfg.jumpVelocity) * 1.5,
        cfg.maxFallSpeed,
      );
    }
    accumulatorMs -= fixedStepMs;
    simulatedSteps += 1;
  }

  let droppedTimeMs = 0;
  if (accumulatorMs >= fixedStepMs) {
    const retained = accumulatorMs % fixedStepMs;
    droppedTimeMs = accumulatorMs - retained;
    accumulatorMs = retained;
  }

  const nextState: CharacterPhysicsState = {
    x,
    y,
    velocityX,
    velocityY,
    grounded,
    coyoteTimeMs,
    jumpBufferMs,
    accumulatorMs,
    originX: finite(state.originX, x),
    originY: finite(state.originY, y),
    facing,
  };
  const walkSpeed = Math.max(1, Math.abs(cfg.walkSpeed));
  const normalizedMoveSpeed = clamp(Math.abs(velocityX) / walkSpeed, 0, Math.max(1, cfg.runSpeed / walkSpeed));
  return {
    state: nextState,
    contacts: {
      grounded,
      hitCeiling,
      hitLeftWall,
      hitRightWall,
      colliderIds: [...contacted],
    },
    rootMotionDelta: {
      x: x - finite(state.x, x),
      y: y - finite(state.y, y),
    },
    rootAnchor: {
      x: x + cfg.rootAnchorOffsetX,
      y: y + cfg.rootAnchorOffsetY,
    },
    normalizedMoveSpeed,
    facing,
    simulatedSteps,
    droppedTimeMs,
  };
}
