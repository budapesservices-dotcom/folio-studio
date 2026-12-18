export interface CharacterPhysicsCollider {
  readonly id: string;
  /** Top-left world coordinate. */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CharacterPhysicsConfig {
  readonly spawnX?: number;
  readonly spawnY?: number;
  readonly bodyWidth?: number;
  readonly bodyHeight?: number;
  readonly crouchHeight?: number;
  readonly groundY?: number;
  readonly gravityY?: number;
  readonly walkSpeed?: number;
  readonly acceleration?: number;
  readonly airAcceleration?: number;
  readonly jumpVelocity?: number;
  readonly terminalVelocity?: number;
  readonly dashSpeed?: number;
  readonly dashDurationMs?: number;
  readonly dashCooldownMs?: number;
  readonly fixedStepMs?: number;
  readonly maxSubSteps?: number;
  readonly maxFrameDeltaMs?: number;
}

export interface CharacterPhysicsInput {
  /** Horizontal intent in [-1, 1]. */
  readonly moveX?: number;
  readonly jumpPressed?: boolean;
  readonly dashPressed?: boolean;
  readonly crouch?: boolean;
}

export interface CharacterPhysicsState {
  /** Character center in world/document coordinates. */
  readonly x: number;
  readonly y: number;
  readonly velocityX: number;
  readonly velocityY: number;
  readonly grounded: boolean;
  readonly facing: -1 | 1;
  readonly crouching: boolean;
  readonly dashRemainingMs: number;
  readonly dashCooldownRemainingMs: number;
}

export interface CharacterPhysicsFrame {
  readonly state: CharacterPhysicsState;
  /** World-space displacement since the previous call, suitable for root motion. */
  readonly rootMotion: { readonly x: number; readonly y: number };
  readonly contacts: readonly string[];
  readonly events: {
    readonly jumped: boolean;
    readonly landed: boolean;
    readonly dashed: boolean;
    readonly hitWall: boolean;
    readonly hitCeiling: boolean;
  };
}

export interface CharacterRootMotion { readonly x: number; readonly y: number; }

export interface CharacterPhysicsRuntime {
  step(
    input: CharacterPhysicsInput,
    colliders: readonly CharacterPhysicsCollider[],
    dtMs: number,
  ): CharacterPhysicsFrame;
  getState(): CharacterPhysicsState;
  reset(x?: number, y?: number): void;
}

const EPSILON = 1e-6;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function approach(value: number, target: number, maxDelta: number): number {
  if (value < target) return Math.min(target, value + maxDelta);
  if (value > target) return Math.max(target, value - maxDelta);
  return target;
}

function validCollider(collider: CharacterPhysicsCollider): boolean {
  return Number.isFinite(collider.x) && Number.isFinite(collider.y) &&
    Number.isFinite(collider.width) && Number.isFinite(collider.height) &&
    collider.width > 0 && collider.height > 0;
}

/**
 * Returns a transient rig definition with world-space root motion applied to its
 * root anchor. Unlike a root-bone pose delta, this also works when the root joint
 * is fixed; the caller should keep the returned rig out of the canonical project AST.
 */
export function applyCharacterRootMotionToRig(
  rig: import('../../core/document/types').RigDefinition,
  motion: CharacterRootMotion,
): import('../../core/document/types').RigDefinition {
  return {
    ...rig,
    rootAnchor: {
      ...rig.rootAnchor,
      x: rig.rootAnchor.x + finite(motion.x, 0),
      y: rig.rootAnchor.y + finite(motion.y, 0),
    },
  };
}

/**
 * Adds one frame of world-space physics displacement to the rig root pose.
 * Existing root animation deltas are preserved and offset rather than replaced.
 */
export function addCharacterRootMotionToRigPoses(
  rig: import('../../core/document/types').RigDefinition,
  poses: Readonly<import('../../core/document/types').DocumentRigPoseInput>,
  motion: CharacterRootMotion,
): import('../../core/document/types').DocumentRigPoseInput {
  const currentRig = poses[rig.id] ?? {};
  const currentRoot = currentRig[rig.rootBoneId] ?? {};
  return {
    ...poses,
    [rig.id]: {
      ...currentRig,
      [rig.rootBoneId]: {
        ...currentRoot,
        translateX: (currentRoot.translateX ?? 0) + finite(motion.x, 0),
        translateY: (currentRoot.translateY ?? 0) + finite(motion.y, 0),
      },
    },
  };
}

/**
 * Deterministic 2D character controller with swept axis collision, automatic
 * ground/ceiling detection, jump, dash, crouch and root-motion deltas.
 *
 * Coordinates use +X right / +Y down. The state stores the character center;
 * colliders and groundY describe world-space surfaces. No DOM or browser API is used.
 */
export function createCharacterPhysicsRuntime(
  options: CharacterPhysicsConfig = {},
): CharacterPhysicsRuntime {
  const width = Math.max(1, finite(options.bodyWidth, 36));
  const height = Math.max(1, finite(options.bodyHeight, 72));
  const crouchHeight = clamp(finite(options.crouchHeight, height * 0.62), 1, height);
  const groundY = options.groundY !== undefined && Number.isFinite(options.groundY)
    ? options.groundY
    : undefined;
  const gravityY = Math.max(0, finite(options.gravityY, 1800));
  const walkSpeed = Math.max(0, finite(options.walkSpeed, 240));
  const acceleration = Math.max(0, finite(options.acceleration, 1800));
  const airAcceleration = Math.max(0, finite(options.airAcceleration, 900));
  const jumpVelocity = Math.max(0, finite(options.jumpVelocity, 620));
  const terminalVelocity = Math.max(0, finite(options.terminalVelocity, 1600));
  const dashSpeed = Math.max(0, finite(options.dashSpeed, 520));
  const dashDurationMs = Math.max(0, finite(options.dashDurationMs, 140));
  const dashCooldownMs = Math.max(0, finite(options.dashCooldownMs, 320));
  const fixedStepMs = Math.max(1, finite(options.fixedStepMs, 1000 / 120));
  const maxSubSteps = Math.max(1, Math.floor(finite(options.maxSubSteps, 12)));
  const maxFrameDeltaMs = Math.max(fixedStepMs, finite(options.maxFrameDeltaMs, 100));

  let accumulatorMs = 0;
  let state: CharacterPhysicsState = {
    x: finite(options.spawnX, 0),
    y: finite(options.spawnY, 0),
    velocityX: 0,
    velocityY: 0,
    grounded: false,
    facing: 1,
    crouching: false,
    dashRemainingMs: 0,
    dashCooldownRemainingMs: 0,
  };

  const bodyHeightFor = (value: CharacterPhysicsState) => value.crouching ? crouchHeight : height;
  const halfWidth = width / 2;
  const halfHeightFor = (value: CharacterPhysicsState) => bodyHeightFor(value) / 2;

  const getState = () => ({ ...state });
  const reset = (x = finite(options.spawnX, 0), y = finite(options.spawnY, 0)) => {
    accumulatorMs = 0;
    state = {
      x: finite(x, 0),
      y: finite(y, 0),
      velocityX: 0,
      velocityY: 0,
      grounded: false,
      facing: 1,
      crouching: false,
      dashRemainingMs: 0,
      dashCooldownRemainingMs: 0,
    };
  };

  return {
    getState,
    reset,

    step(input, colliders, dtMs) {
      const oldX = state.x;
      const oldY = state.y;
      const safeDelta = clamp(finite(dtMs, 0), 0, maxFrameDeltaMs);
      accumulatorMs = Math.min(accumulatorMs + safeDelta, fixedStepMs * maxSubSteps);
      const stepCount = Math.min(maxSubSteps, Math.floor(accumulatorMs / fixedStepMs));
      accumulatorMs -= stepCount * fixedStepMs;
      const dt = fixedStepMs / 1000;
      const moveX = clamp(finite(input.moveX, 0), -1, 1);
      const worldColliders = colliders.filter(validCollider);
      const contacts = new Set<string>();
      let jumped = false;
      let landed = false;
      let dashed = false;
      let hitWall = false;
      let hitCeiling = false;

      let next = { ...state };
      if (input.crouch !== undefined && input.crouch !== next.crouching) {
        const oldHalfHeight = halfHeightFor(next);
        const candidate = { ...next, crouching: input.crouch };
        const newHalfHeight = halfHeightFor(candidate);
        if (input.crouch) {
          candidate.y += oldHalfHeight - newHalfHeight;
          next = candidate;
        } else {
          const expandedTop = next.y - newHalfHeight;
          const blocked = worldColliders.some((collider) =>
            next.x + halfWidth > collider.x &&
            next.x - halfWidth < collider.x + collider.width &&
            expandedTop < collider.y + collider.height &&
            next.y + oldHalfHeight > collider.y,
          );
          if (!blocked) {
            candidate.y -= newHalfHeight - oldHalfHeight;
            next = candidate;
          }
        }
      }

      // Resolve a resting contact before consuming edge-triggered jump input.
      // This permits a character spawned exactly on a platform/floor to jump on frame 1.
      if (!next.grounded && next.velocityY >= 0) {
        const halfHeight = halfHeightFor(next);
        const restingBottom = next.y + halfHeight;
        if (groundY !== undefined && restingBottom >= groundY - EPSILON) {
          // Depenetrate a spawn/fall that starts below the floor surface.
          next.y = groundY - halfHeight;
          next.velocityY = 0;
          next.grounded = true;
        } else {
          const support = worldColliders
            .filter((collider) =>
              next.x + halfWidth > collider.x + EPSILON &&
              next.x - halfWidth < collider.x + collider.width - EPSILON &&
              restingBottom >= collider.y - EPSILON &&
              next.y - halfHeight < collider.y + collider.height - EPSILON,
            )
            .sort((a, b) => a.y - b.y)[0];
          if (support) {
            next.y = support.y - halfHeight;
            next.velocityY = 0;
            next.grounded = true;
            contacts.add(support.id + ':top');
          }
        }
      }

      if (input.jumpPressed && next.grounded) {
        next.velocityY = -jumpVelocity;
        next.grounded = false;
        jumped = true;
      }
      if (input.dashPressed && next.dashCooldownRemainingMs <= 0 && dashDurationMs > 0) {
        if (moveX < -EPSILON) next.facing = -1;
        else if (moveX > EPSILON) next.facing = 1;
        next.dashRemainingMs = dashDurationMs;
        next.dashCooldownRemainingMs = dashCooldownMs;
        dashed = true;
      }
      if (Math.abs(moveX) > EPSILON && next.dashRemainingMs <= 0) {
        next.facing = moveX < 0 ? -1 : 1;
      }

      for (let index = 0; index < stepCount; index += 1) {
        const wasGrounded = next.grounded;
        next.dashCooldownRemainingMs = Math.max(0, next.dashCooldownRemainingMs - fixedStepMs);
        if (next.dashRemainingMs > 0) {
          next.velocityX = next.facing * dashSpeed;
          next.dashRemainingMs = Math.max(0, next.dashRemainingMs - fixedStepMs);
        } else {
          const targetVelocityX = moveX * walkSpeed;
          const rate = (next.grounded ? acceleration : airAcceleration) * dt;
          next.velocityX = approach(next.velocityX, targetVelocityX, rate);
        }

        next.velocityY = Math.min(terminalVelocity, next.velocityY + gravityY * dt);

        // Resolve horizontal movement first, preserving vertical overlap for wall contacts.
        let candidateX = next.x + next.velocityX * dt;
        const halfHeight = halfHeightFor(next);
        for (const collider of worldColliders) {
          const top = next.y - halfHeight;
          const bottom = next.y + halfHeight;
          const overlapsY = bottom > collider.y + EPSILON && top < collider.y + collider.height - EPSILON;
          if (!overlapsY) continue;
          const currentRight = next.x + halfWidth;
          const currentLeft = next.x - halfWidth;
          const candidateRight = candidateX + halfWidth;
          const candidateLeft = candidateX - halfWidth;
          if (next.velocityX > 0 && currentRight <= collider.x + EPSILON && candidateRight >= collider.x) {
            candidateX = collider.x - halfWidth;
            next.velocityX = 0;
            next.dashRemainingMs = 0;
            contacts.add(collider.id + ':right');
            hitWall = true;
          } else if (next.velocityX < 0 && currentLeft >= collider.x + collider.width - EPSILON &&
            candidateLeft <= collider.x + collider.width) {
            candidateX = collider.x + collider.width + halfWidth;
            next.velocityX = 0;
            next.dashRemainingMs = 0;
            contacts.add(collider.id + ':left');
            hitWall = true;
          }
        }
        next.x = candidateX;

        // Resolve vertical movement and infer grounded state from actual contacts.
        next.grounded = false;
        let candidateY = next.y + next.velocityY * dt;
        const currentHalfHeight = halfHeightFor(next);
        for (const collider of worldColliders) {
          const left = next.x - halfWidth;
          const right = next.x + halfWidth;
          const overlapsX = right > collider.x + EPSILON && left < collider.x + collider.width - EPSILON;
          if (!overlapsX) continue;
          const currentTop = next.y - currentHalfHeight;
          const currentBottom = next.y + currentHalfHeight;
          const candidateTop = candidateY - currentHalfHeight;
          const candidateBottom = candidateY + currentHalfHeight;
          if (next.velocityY >= 0 && currentBottom <= collider.y + EPSILON && candidateBottom >= collider.y) {
            candidateY = collider.y - currentHalfHeight;
            next.velocityY = 0;
            next.grounded = true;
            contacts.add(collider.id + ':top');
          } else if (next.velocityY < 0 && currentTop >= collider.y + collider.height - EPSILON &&
            candidateTop <= collider.y + collider.height) {
            candidateY = collider.y + collider.height + currentHalfHeight;
            next.velocityY = 0;
            contacts.add(collider.id + ':bottom');
            hitCeiling = true;
          }
        }

        if (groundY !== undefined && next.velocityY >= 0 &&
          candidateY + currentHalfHeight >= groundY) {
          candidateY = groundY - currentHalfHeight;
          next.velocityY = 0;
          next.grounded = true;
          contacts.add('ground');
        }
        next.y = candidateY;
        if (!wasGrounded && next.grounded) landed = true;
      }

      state = next;
      return {
        state: getState(),
        rootMotion: { x: state.x - oldX, y: state.y - oldY },
        contacts: [...contacts],
        events: { jumped, landed, dashed, hitWall, hitCeiling },
      };
    },
  };
}
