// @ts-nocheck -- this plain-JS kernel is serialized verbatim into CSP-safe browser runtimes.
/**
 * Serializable, dependency-free Character Physics kernel.
 * This function is intentionally written in plain JavaScript syntax so the
 * identical implementation can be embedded into CSP-safe HTML/React runtimes.
 */
export function createCharacterPhysicsKernel() {
  const EPSILON = 1e-7;
  const MAX_COORDINATE = 1_000_000_000;
  const DROP_THROUGH_DURATION_MS = 260;

  const SURFACE_TUNING = {
    default: { traction: 1, speedMultiplier: 1 },
    ice: { traction: 0.08, speedMultiplier: 1 },
    mud: { traction: 1.8, speedMultiplier: 0.55 },
    rubber: { traction: 1.35, speedMultiplier: 0.9 },
  };
  function getSurfaceTuning(material) {
    return SURFACE_TUNING[material] || SURFACE_TUNING.default;
  }

  function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }
  function approach(current, target, amount) {
    if (current < target) return Math.min(target, current + amount);
    if (current > target) return Math.max(target, current - amount);
    return target;
  }
  function sanitizeConfig(config) {
    const bodyWidth = clamp(finite(config && config.body && config.body.width, 28), 1, 100_000);
    const bodyHeight = clamp(finite(config && config.body && config.body.height, 64), 1, 100_000);
    const defaultCrouchHeight = Math.max(4, Math.min(40, bodyHeight * 0.625));
    const crouchHeight = clamp(finite(config && config.crouchHeight, defaultCrouchHeight), 4, bodyHeight);
    return {
      body: { width: bodyWidth, height: bodyHeight },
      crouchHeight,
      gravity: clamp(finite(config && config.gravity, 1800), 0, 100_000),
      maxFallSpeed: clamp(finite(config && config.maxFallSpeed, 1200), 0, 100_000),
      walkSpeed: clamp(finite(config && config.walkSpeed, 220), 0, 100_000),
      runSpeed: clamp(finite(config && config.runSpeed, 360), 0, 100_000),
      groundAcceleration: clamp(finite(config && config.groundAcceleration, 1800), 0, 1_000_000),
      airAcceleration: clamp(finite(config && config.airAcceleration, 900), 0, 1_000_000),
      groundDeceleration: clamp(finite(config && config.groundDeceleration, 2200), 0, 1_000_000),
      jumpSpeed: clamp(finite(config && config.jumpSpeed, 620), 0, 100_000),
      dashSpeed: clamp(finite(config && config.dashSpeed, 640), 0, 5_000),
      dashDurationMs: clamp(finite(config && config.dashDurationMs, 140), 0, 1_000),
      dashCooldownMs: clamp(finite(config && config.dashCooldownMs, 450), 0, 5_000),
      wallSlideEnabled: !config || config.wallSlideEnabled !== false,
      wallSlideSpeed: clamp(finite(config && config.wallSlideSpeed, 140), 0, 5_000),
      wallJumpEnabled: !config || config.wallJumpEnabled !== false,
      wallJumpSpeed: clamp(finite(config && config.wallJumpSpeed, 620), 0, 5_000),
      wallJumpHorizontalSpeed: clamp(finite(config && config.wallJumpHorizontalSpeed, 420), 0, 5_000),
      wallJumpControlLockMs: clamp(finite(config && config.wallJumpControlLockMs, 120), 0, 1_000),
      jumpHoldDurationMs: clamp(finite(config && config.jumpHoldDurationMs, 180), 0, 1_000),
      jumpHoldGravityMultiplier: clamp(finite(config && config.jumpHoldGravityMultiplier, 0.35), 0, 1),
      jumpReleaseVelocityMultiplier: clamp(finite(config && config.jumpReleaseVelocityMultiplier, 0.45), 0, 1),
      maxStepHeight: clamp(finite(config && config.maxStepHeight, 18), 0, 200),
      stepDownDistance: clamp(finite(config && config.stepDownDistance, 24), 0, 200),
      coyoteTimeMs: clamp(finite(config && config.coyoteTimeMs, 90), 0, 2_000),
      jumpBufferMs: clamp(finite(config && config.jumpBufferMs, 120), 0, 2_000),
      fixedStepMs: clamp(finite(config && config.fixedStepMs, 1000 / 120), 1, 50),
      maxSubSteps: Math.round(clamp(finite(config && config.maxSubSteps, 16), 1, 64)),
      groundProbeDistance: clamp(finite(config && config.groundProbeDistance, 2), 0, 100),
      crouchSpeedMultiplier: clamp(finite(config && config.crouchSpeedMultiplier, 0.45), 0, 1),
    };
  }
  function sanitizeColliders(colliders) {
    return (Array.isArray(colliders) ? colliders : [])
      .filter((collider) =>
        collider && collider.enabled !== false &&
        typeof collider.id === 'string' && collider.id.length > 0 &&
        Number.isFinite(collider.x) && Number.isFinite(collider.y) &&
        Number.isFinite(collider.width) && Number.isFinite(collider.height) &&
        collider.width > 0 && collider.height > 0 &&
        Math.abs(collider.x) <= MAX_COORDINATE &&
        Math.abs(collider.y) <= MAX_COORDINATE &&
        collider.width <= MAX_COORDINATE && collider.height <= MAX_COORDINATE,
      )
      .map((collider) => {
        const normalizedCollider = { ...collider };
        if (!['default', 'ice', 'mud', 'rubber'].includes(normalizedCollider.surfaceMaterial)) {
          delete normalizedCollider.surfaceMaterial;
        }
        if (normalizedCollider.terrainMode !== 'linear' && normalizedCollider.terrainMode !== 'smooth') delete normalizedCollider.terrainMode;
        const points = Array.isArray(normalizedCollider.terrainPoints) ? normalizedCollider.terrainPoints : null;
        if (!points || points.length < 2 || points.length > 16) return normalizedCollider;
        let previousX = -1;
        const valid = points.every((point) => {
          if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
            point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1 || point.x <= previousX) return false;
          previousX = point.x;
          return true;
        });
        if (!valid || points[0].x !== 0 || points[points.length - 1].x !== 1) {
          const { terrainPoints, terrainMode, ...flatCollider } = normalizedCollider;
          return flatCollider;
        }
        return { ...normalizedCollider, terrainPoints: points.map((point) => ({ x: point.x, y: point.y })) };
      })
      .slice()
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  function horizontalOverlap(centerX, width, collider) {
    const half = width / 2;
    return centerX + half > collider.x + EPSILON &&
      centerX - half < collider.x + collider.width - EPSILON;
  }
  function findWallContactDirection(position, body, colliders, probeDistance) {
    const halfWidth = body.width / 2;
    let bestGap = Infinity;
    let direction = 0;
    for (const collider of colliders) {
      if (!collider || collider.oneWay === true || isTerrainSurfaceCollider(collider)) continue;
      if (!verticalOverlap(position.y, body.height, collider)) continue;
      const rightGap = collider.x - (position.x + halfWidth);
      if (rightGap >= -EPSILON && rightGap <= probeDistance + EPSILON && rightGap < bestGap) {
        bestGap = rightGap;
        direction = 1;
      }
      const leftGap = (position.x - halfWidth) - (collider.x + collider.width);
      if (leftGap >= -EPSILON && leftGap <= probeDistance + EPSILON && leftGap < bestGap) {
        bestGap = leftGap;
        direction = -1;
      }
    }
    return direction;
  }
  function verticalOverlap(feetY, bodyHeight, collider) {
    const top = feetY - bodyHeight;
    const bottom = feetY;
    return top < collider.y + collider.height - EPSILON &&
      bottom > collider.y + EPSILON;
  }
  function addContact(contacts, colliderId, kind, normal) {
    contacts.set(colliderId + ':' + kind, { colliderId, kind, normal });
  }
  function isSlopeCollider(collider) {
    return collider && (collider.slopeDirection === 'rising-right' || collider.slopeDirection === 'rising-left');
  }
  function isTerrainSurfaceCollider(collider) {
    return isSlopeCollider(collider) || (collider && Array.isArray(collider.terrainPoints) && collider.terrainPoints.length >= 2);
  }
  function getTerrainPoints(collider) {
    return Array.isArray(collider.terrainPoints) && collider.terrainPoints.length >= 2 ? collider.terrainPoints
      : collider.slopeDirection === 'rising-right' ? [{ x: 0, y: 1 }, { x: 1, y: 0 }]
      : collider.slopeDirection === 'rising-left' ? [{ x: 0, y: 0 }, { x: 1, y: 1 }] : null;
  }
  function getTerrainSegment(collider, centerX) {
    const progress = clamp((centerX - collider.x) / collider.width, 0, 1);
    const points = getTerrainPoints(collider);
    if (!points) return null;
    for (let index = 0; index < points.length - 1; index += 1) {
      if (progress <= points[index + 1].x + EPSILON) return { left: points[index], right: points[index + 1], points, index, progress };
    }
    const index = points.length - 2;
    return { left: points[index], right: points[index + 1], points, index, progress };
  }
  function getTerrainSurfaceSample(collider, centerX) {
    const segment = getTerrainSegment(collider, centerX);
    if (!segment) return { normalizedY: 0, normalizedGradient: 0 };
    const span = Math.max(EPSILON, segment.right.x - segment.left.x);
    const t = clamp((segment.progress - segment.left.x) / span, 0, 1);
    if (collider.terrainMode !== 'smooth' || !Array.isArray(collider.terrainPoints)) {
      return { normalizedY: segment.left.y + (segment.right.y - segment.left.y) * t, normalizedGradient: (segment.right.y - segment.left.y) / span };
    }
    const points = segment.points;
    const tangentAt = (index) => {
      if (index <= 0) return (points[1].y - points[0].y) / Math.max(EPSILON, points[1].x - points[0].x);
      if (index >= points.length - 1) return (points[index].y - points[index - 1].y) / Math.max(EPSILON, points[index].x - points[index - 1].x);
      return (points[index + 1].y - points[index - 1].y) / Math.max(EPSILON, points[index + 1].x - points[index - 1].x);
    };
    const t2 = t * t, t3 = t2 * t;
    const h00 = 2*t3 - 3*t2 + 1, h10 = t3 - 2*t2 + t, h01 = -2*t3 + 3*t2, h11 = t3 - t2;
    const m0 = tangentAt(segment.index), m1 = tangentAt(segment.index + 1);
    const rawY = h00*segment.left.y + h10*span*m0 + h01*segment.right.y + h11*span*m1;
    const derivative = ((6*t2-6*t)*segment.left.y + (3*t2-4*t+1)*span*m0 +
      (-6*t2+6*t)*segment.right.y + (3*t2-2*t)*span*m1) / span;
    const normalizedY = clamp(rawY, 0, 1);
    return { normalizedY, normalizedGradient: Math.abs(normalizedY - rawY) > EPSILON ? 0 : derivative };
  }
  function getTerrainSurfaceY(collider, centerX) {
    return collider.y + collider.height * getTerrainSurfaceSample(collider, centerX).normalizedY;
  }
  function getTerrainNormal(collider, centerX) {
    const sample = getTerrainSurfaceSample(collider, centerX);
    const gradient = sample.normalizedGradient * collider.height / Math.max(EPSILON, collider.width);
    const length = Math.hypot(gradient, 1);
    return { x: gradient / length, y: -1 / length };
  }
  function getColliderSurfaceY(collider, centerX) {
    return isTerrainSurfaceCollider(collider) ? getTerrainSurfaceY(collider, centerX) : collider.y;
  }
  function getColliderSurfaceNormal(collider, centerX) {
    return isTerrainSurfaceCollider(collider) ? getTerrainNormal(collider, centerX) : { x: 0, y: -1 };
  }
  function getColliderSlopeGravityX(collider, centerX, gravity) {
    if (!isTerrainSurfaceCollider(collider)) return 0;
    const sample = getTerrainSurfaceSample(collider, centerX);
    const gradient = sample.normalizedGradient * collider.height / Math.max(EPSILON, collider.width);
    return gravity * gradient / (1 + gradient * gradient);
  }
  function buildGroundSupport(collider, position, body) {
    if (!collider || !horizontalOverlap(position.x, body.width, collider)) return undefined;
    if (isTerrainSurfaceCollider(collider) && (position.x < collider.x - EPSILON || position.x > collider.x + collider.width + EPSILON)) return undefined;
    return {
      ...collider,
      surfaceY: getColliderSurfaceY(collider, position.x),
      normal: getColliderSurfaceNormal(collider, position.x),
    };
  }
  function resolveHorizontal(position, dx, body, colliders, contacts) {
    if (Math.abs(dx) <= EPSILON) return { position, hit: false };
    const halfWidth = body.width / 2;
    const currentLeft = position.x - halfWidth;
    const currentRight = position.x + halfWidth;
    const nextLeft = currentLeft + dx;
    const nextRight = currentRight + dx;
    let resolvedX = position.x + dx;
    let hit = false;
    for (const collider of colliders) {
      if (collider.oneWay === true) continue;
      if (isTerrainSurfaceCollider(collider) && !isSlopeCollider(collider)) {
        if (!verticalOverlap(position.y, body.height, collider)) continue;
        const leftSurfaceY = getColliderSurfaceY(collider, collider.x);
        const rightSurfaceY = getColliderSurfaceY(collider, collider.x + collider.width);
        if (dx > 0 && currentRight <= collider.x + EPSILON && nextRight > collider.x &&
          position.y > leftSurfaceY + EPSILON) {
          resolvedX = Math.min(resolvedX, collider.x - halfWidth);
          hit = true;
          addContact(contacts, collider.id, 'wall', { x: -1, y: 0 });
        } else if (dx < 0 && currentLeft >= collider.x + collider.width - EPSILON &&
          nextLeft < collider.x + collider.width && position.y > rightSurfaceY + EPSILON) {
          resolvedX = Math.max(resolvedX, collider.x + collider.width + halfWidth);
          hit = true;
          addContact(contacts, collider.id, 'wall', { x: 1, y: 0 });
        }
        continue;
      }
      if (isSlopeCollider(collider)) {
        if (!verticalOverlap(position.y, body.height, collider)) continue;
        if (collider.slopeDirection === 'rising-right' && dx < 0) {
          const highEdgeX = collider.x + collider.width;
          if (currentLeft >= highEdgeX - EPSILON && nextLeft < highEdgeX) {
            resolvedX = Math.max(resolvedX, highEdgeX + halfWidth);
            hit = true;
            addContact(contacts, collider.id, 'wall', { x: 1, y: 0 });
          }
        } else if (collider.slopeDirection === 'rising-left' && dx > 0) {
          const highEdgeX = collider.x;
          if (currentRight <= highEdgeX + EPSILON && nextRight > highEdgeX) {
            resolvedX = Math.min(resolvedX, highEdgeX - halfWidth);
            hit = true;
            addContact(contacts, collider.id, 'wall', { x: -1, y: 0 });
          }
        }
        const lowEdgeX = collider.slopeDirection === 'rising-right'
          ? collider.x
          : collider.x + collider.width;
        const lowSurfaceY = collider.y + collider.height;
        const crossesLowEdge = collider.slopeDirection === 'rising-right'
          ? dx > 0 && currentRight <= lowEdgeX + EPSILON && nextRight > lowEdgeX
          : dx < 0 && currentLeft >= lowEdgeX - EPSILON && nextLeft < lowEdgeX;
        if (crossesLowEdge && position.y > lowSurfaceY + EPSILON && verticalOverlap(position.y, body.height, collider)) {
          if (collider.slopeDirection === 'rising-right') {
            resolvedX = Math.min(resolvedX, lowEdgeX - halfWidth);
            addContact(contacts, collider.id, 'wall', { x: -1, y: 0 });
          } else {
            resolvedX = Math.max(resolvedX, lowEdgeX + halfWidth);
            addContact(contacts, collider.id, 'wall', { x: 1, y: 0 });
          }
          hit = true;
        }
        continue;
      }
      if (!verticalOverlap(position.y, body.height, collider)) continue;
      if (dx > 0 && currentRight <= collider.x + EPSILON && nextRight > collider.x) {
        resolvedX = Math.min(resolvedX, collider.x - halfWidth);
        hit = true;
        addContact(contacts, collider.id, 'wall', { x: -1, y: 0 });
      } else if (dx < 0 && currentLeft >= collider.x + collider.width - EPSILON &&
        nextLeft < collider.x + collider.width) {
        resolvedX = Math.max(resolvedX, collider.x + collider.width + halfWidth);
        hit = true;
        addContact(contacts, collider.id, 'wall', { x: 1, y: 0 });
      }
    }
    return { position: { x: resolvedX, y: position.y }, hit };
  }
  function resolveVertical(position, dy, body, colliders, contacts) {
    if (dy > 0) {
      let resolvedY = position.y + dy;
      let grounded = false;
      let groundColliderId = null;
      let groundNormal = { x: 0, y: -1 };
      let groundSurfaceY = Infinity;
      for (const collider of colliders) {
        if (!horizontalOverlap(position.x, body.width, collider)) continue;
        if (isTerrainSurfaceCollider(collider) && (position.x < collider.x - EPSILON || position.x > collider.x + collider.width + EPSILON)) continue;
        const surfaceY = getColliderSurfaceY(collider, position.x);
        if (collider.oneWay === true && position.y > surfaceY + EPSILON) continue;
        const crossesTop = position.y <= surfaceY + EPSILON && resolvedY >= surfaceY - EPSILON;
        if (crossesTop && surfaceY < groundSurfaceY) {
          groundSurfaceY = surfaceY;
          resolvedY = surfaceY;
          grounded = true;
          groundColliderId = collider.id;
          groundNormal = getColliderSurfaceNormal(collider, position.x);
        }
      }
      if (grounded && groundColliderId) addContact(contacts, groundColliderId, 'ground', groundNormal);
      return { position: { x: position.x, y: resolvedY }, grounded, groundColliderId, hitCeiling: false };
    }
    if (dy < 0) {
      const previousTop = position.y - body.height;
      let resolvedY = position.y + dy;
      let hitCeiling = false;
      for (const collider of colliders) {
        if (collider.oneWay === true) continue;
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
      return { position: { x: position.x, y: resolvedY }, grounded: false, groundColliderId: null, hitCeiling };
    }
    return { position, grounded: false, groundColliderId: null, hitCeiling: false };
  }
  function findGroundSupport(position, body, colliders, probeDistance) {
    let bestSupport;
    let bestGap = Infinity;
    for (const collider of colliders) {
      const support = buildGroundSupport(collider, position, body);
      if (!support) continue;
      const gap = support.surfaceY - position.y;
      if (gap < -EPSILON || gap > probeDistance + EPSILON) continue;
      if (gap < bestGap) {
        bestSupport = support;
        bestGap = gap;
      }
    }
    return bestSupport;
  }
  function findTerrainGroundSupport(position, body, colliders, maxStepDistance) {
    let bestSupport;
    let bestDistance = Infinity;
    for (const collider of colliders) {
      if (!isTerrainSurfaceCollider(collider)) continue;
      const support = buildGroundSupport(collider, position, body);
      if (!support) continue;
      const distance = Math.abs(support.surfaceY - position.y);
      if (distance > Math.max(maxStepDistance, 2) + EPSILON) continue;
      if (distance < bestDistance) {
        bestSupport = support;
        bestDistance = distance;
      }
    }
    return bestSupport;
  }
  function findStepUpSupport(position, dx, body, colliders, maxStepHeight) {
    if (Math.abs(dx) <= EPSILON || maxStepHeight <= EPSILON) return undefined;
    const halfWidth = body.width / 2;
    const currentLeft = position.x - halfWidth;
    const currentRight = position.x + halfWidth;
    const nextX = position.x + dx;
    const nextLeft = nextX - halfWidth;
    const nextRight = nextX + halfWidth;
    let bestSupport;
    let bestRise = Infinity;
    for (const collider of colliders) {
      if (!collider || collider.oneWay === true || isTerrainSurfaceCollider(collider)) continue;
      const crossesSide = dx > 0
        ? currentRight <= collider.x + EPSILON && nextRight > collider.x + EPSILON
        : currentLeft >= collider.x + collider.width - EPSILON && nextLeft < collider.x + collider.width - EPSILON;
      if (!crossesSide || !horizontalOverlap(nextX, body.width, collider)) continue;
      const rise = position.y - collider.y;
      if (rise <= EPSILON || rise > maxStepHeight + EPSILON) continue;
      const blocked = colliders.some((other) =>
        other && other.id !== collider.id && other.oneWay !== true &&
        horizontalOverlap(nextX, body.width, other) &&
        verticalOverlap(collider.y, body.height, other),
      );
      if (blocked) continue;
      if (rise < bestRise) {
        bestRise = rise;
        bestSupport = {
          ...collider,
          surfaceY: collider.y,
          normal: { x: 0, y: -1 },
        };
      }
    }
    return bestSupport;
  }

  /**
   * @param {{x:number,y:number}} spawn
   */
  function createState(spawn) {
    const x = clamp(finite(spawn && spawn.x, 0), -MAX_COORDINATE, MAX_COORDINATE);
    const y = clamp(finite(spawn && spawn.y, 0), -MAX_COORDINATE, MAX_COORDINATE);
    return {
      position: { x, y },
      spawnPosition: { x, y },
      velocity: { x: 0, y: 0 },
      grounded: false,
      groundedColliderId: null,
      jumpHoldRemainingMs: 0,
      jumpReleasePending: false,
      dashRemainingMs: 0,
      dashCooldownRemainingMs: 0,
      dashDirection: 1,
      dashPressPending: false,
      wallContactDirection: 0,
      wallJumpControlRemainingMs: 0,
      wallSliding: false,
      dropThroughRemainingMs: 0,
      dropThroughColliderId: null,
      facing: 1,
      coyoteTimeRemainingMs: 0,
      jumpBufferRemainingMs: 0,
      accumulatorMs: 0,
      tick: 0,
      overlappingSensorIds: [],
      crouching: false,
    };
  }

  /**
   * @param {any} previous
   * @param {any} input
   * @param {any} world
   * @param {any} rawConfig
   * @param {number} deltaMs
   */
  function step(previous, input, world, rawConfig, deltaMs) {
    const config = sanitizeConfig(rawConfig || {});
    const allColliders = sanitizeColliders(world);
    const sensorColliders = allColliders.filter((collider) => collider.sensor === true);
    const colliders = allColliders.filter((collider) => collider.sensor !== true);
    const contacts = new Map();
    const moveX = clamp(finite(input && input.moveX, 0), -1, 1);
    const wantsCrouch = Boolean(input && input.crouch);
    const triggers = [];
    if (input && input.attackPressed) triggers.push('attack');
    if (input && input.hurtPressed) triggers.push('hurt');
    if (input && input.diePressed) triggers.push('die');

    const fixedStep = config.fixedStepMs;
    const maxAcceptedDelta = fixedStep * config.maxSubSteps;
    const incomingDelta = clamp(finite(deltaMs, 0), 0, 60_000);
    const acceptedDelta = Math.min(incomingDelta, maxAcceptedDelta);
    const droppedTimeMs = Math.max(0, incomingDelta - acceptedDelta);
    const acceptedSeconds = acceptedDelta / 1000;
    const frameColliders = colliders.map((collider) => {
      // DOM-sampled colliders already describe their current position. Applying
      // velocity again would predict them past the sample and desynchronize
      // grounded bodies. Velocity-only callers keep the legacy prediction.
      if (Number.isFinite(collider.motionDeltaX) || Number.isFinite(collider.motionDeltaY)) return collider;
      const velocityX = finite(collider.velocityX, 0);
      const velocityY = finite(collider.velocityY, 0);
      return velocityX === 0 && velocityY === 0
        ? collider
        : { ...collider, x: collider.x + velocityX * acceptedSeconds, y: collider.y + velocityY * acceptedSeconds };
    });
    let accumulatorMs = Math.max(0, finite(previous.accumulatorMs, 0)) + acceptedDelta;
    const simulatedSteps = Math.min(config.maxSubSteps, Math.floor((accumulatorMs + EPSILON) / fixedStep));
    accumulatorMs = Math.max(0, accumulatorMs - simulatedSteps * fixedStep);

    let position = {
      x: clamp(finite(previous.position && previous.position.x, 0), -MAX_COORDINATE, MAX_COORDINATE),
      y: clamp(finite(previous.position && previous.position.y, 0), -MAX_COORDINATE, MAX_COORDINATE),
    };
    let crouching = previous.crouching === true || wantsCrouch;
    let body = {
      width: config.body.width,
      height: crouching ? config.crouchHeight : config.body.height,
    };
    let velocity = {
      x: clamp(finite(previous.velocity && previous.velocity.x, 0), -100_000, 100_000),
      y: clamp(finite(previous.velocity && previous.velocity.y, 0), -100_000, 100_000),
    };
    let grounded = previous.grounded === true;
    let groundedColliderId = typeof previous.groundedColliderId === 'string' ? previous.groundedColliderId : null;
    let jumpHoldRemainingMs = clamp(finite(previous.jumpHoldRemainingMs, 0), 0, 1_000);
    let jumpReleasePending = previous.jumpReleasePending === true || Boolean(input && input.jumpReleased);
    let dashRemainingMs = clamp(finite(previous.dashRemainingMs, 0), 0, 1_000);
    let dashCooldownRemainingMs = clamp(finite(previous.dashCooldownRemainingMs, 0), 0, 5_000);
    let dashDirection = previous.dashDirection === -1 ? -1 : 1;
    let dashPressPending = previous.dashPressPending === true || Boolean(input && input.dashPressed);
    let wallContactDirection = previous.wallContactDirection === -1 ? -1 : previous.wallContactDirection === 1 ? 1 : 0;
    let wallJumpControlRemainingMs = clamp(finite(previous.wallJumpControlRemainingMs, 0), 0, 1_000);
    let wallSliding = previous.wallSliding === true;
    let facing = previous.facing === -1 ? -1 : 1;
    let coyoteRemaining = clamp(finite(previous.coyoteTimeRemainingMs, 0), 0, 2_000);
    let jumpBufferRemaining = Math.max(0, finite(previous.jumpBufferRemainingMs, 0));
    let dropThroughRemainingMs = clamp(finite(previous.dropThroughRemainingMs, 0), 0, 1_000);
    let dropThroughColliderId = typeof previous.dropThroughColliderId === 'string' ? previous.dropThroughColliderId : null;
    const groundedCollider = grounded && groundedColliderId
      ? colliders.find((collider) => collider.id === groundedColliderId)
      : undefined;
    const groundedSupport = grounded
      ? (buildGroundSupport(groundedCollider, position, body) ||
        findGroundSupport(position, body, colliders, config.groundProbeDistance))
      : undefined;
    if (groundedSupport) {
      groundedColliderId = groundedSupport.id;
      const hasMeasuredMotion = Number.isFinite(groundedSupport.motionDeltaX) ||
        Number.isFinite(groundedSupport.motionDeltaY);
      position = {
        // A sampled displacement is authoritative and must not be scaled by
        // the capped simulation delta. This preserves platform carry after
        // dropped frames or a temporarily suspended tab.
        x: position.x + (hasMeasuredMotion
          ? finite(groundedSupport.motionDeltaX, 0)
          : finite(groundedSupport.velocityX, 0) * acceptedSeconds),
        y: position.y + (hasMeasuredMotion
          ? finite(groundedSupport.motionDeltaY, 0)
          : finite(groundedSupport.velocityY, 0) * acceptedSeconds),
      };
      if (isTerrainSurfaceCollider(groundedSupport)) {
        const movedSurfaceY = getColliderSurfaceY(groundedSupport, position.x);
        if (Math.abs(movedSurfaceY - position.y) <= 12) position = { ...position, y: movedSurfaceY };
        else {
          grounded = false;
          groundedColliderId = null;
        }
      }
    } else if (grounded) {
      grounded = false;
      groundedColliderId = null;
    }

    // Expand the hitbox upward while keeping the feet at position.y. A solid
    // ceiling delays standing; one-way platforms do not block from underneath.
    if (!wantsCrouch && crouching) {
      const standingBlocked = frameColliders.some((collider) =>
        collider.id !== groundedColliderId &&
        collider.oneWay !== true &&
        horizontalOverlap(position.x, body.width, collider) &&
        verticalOverlap(position.y, config.body.height, collider),
      );
      if (!standingBlocked) {
        crouching = false;
        body = { width: config.body.width, height: config.body.height };
      }
    }
    const running = Boolean(input && input.run) && Math.abs(moveX) > EPSILON && !crouching;
    const targetSpeed = moveX * (running ? config.runSpeed : config.walkSpeed * (crouching ? config.crouchSpeedMultiplier : 1));

    const dropThroughSupport = grounded ? groundedSupport : undefined;
    const shouldDropThrough = Boolean(input && input.dropThroughPressed) &&
      Boolean(dropThroughSupport && dropThroughSupport.oneWay === true);
    if (input && input.jumpPressed && !shouldDropThrough) jumpBufferRemaining = config.jumpBufferMs;
    if (shouldDropThrough && dropThroughSupport) {
      dropThroughRemainingMs = DROP_THROUGH_DURATION_MS;
      dropThroughColliderId = dropThroughSupport.id;
      grounded = false;
      groundedColliderId = null;
      coyoteRemaining = 0;
      jumpBufferRemaining = 0;
      dashRemainingMs = 0;
      dashPressPending = false;
      velocity = {
        x: velocity.x + finite(dropThroughSupport.velocityX, 0),
        y: Math.max(0, velocity.y) + Math.max(0, finite(dropThroughSupport.velocityY, 0)),
      };
    }

    for (let currentStep = 0; currentStep < simulatedSteps; currentStep += 1) {
      const dt = fixedStep / 1000;
      const wasGrounded = grounded;
      let jumpedThisStep = false;
      const collidersForStep = dropThroughRemainingMs > EPSILON && dropThroughColliderId
        ? frameColliders.filter((collider) => collider.id !== dropThroughColliderId)
        : frameColliders;
      const stepGroundedSupport = grounded && groundedColliderId
        ? collidersForStep.find((collider) => collider.id === groundedColliderId)
        : undefined;
      wallContactDirection = findWallContactDirection(position, body, collidersForStep, 2);
      if (Math.abs(moveX) > EPSILON && wallJumpControlRemainingMs <= EPSILON) facing = moveX < 0 ? -1 : 1;
      if (grounded) coyoteRemaining = config.coyoteTimeMs;
      let wallJumpedThisStep = false;
      const canWallJump = !grounded && coyoteRemaining <= EPSILON &&
        config.wallJumpEnabled && wallContactDirection !== 0;
      if (jumpBufferRemaining > 0 && (grounded || coyoteRemaining > 0 || canWallJump)) {
        triggers.push('jump');
        if (canWallJump) {
          velocity = { x: -wallContactDirection * config.wallJumpHorizontalSpeed, y: -config.wallJumpSpeed };
          wallJumpControlRemainingMs = config.wallJumpControlLockMs;
          facing = wallContactDirection > 0 ? -1 : 1;
          wallContactDirection = 0;
          wallSliding = false;
          wallJumpedThisStep = true;
        } else {
          velocity = {
            x: velocity.x + finite(stepGroundedSupport && stepGroundedSupport.velocityX, 0),
            y: -config.jumpSpeed + finite(stepGroundedSupport && stepGroundedSupport.velocityY, 0),
          };
        }
        grounded = false;
        groundedColliderId = null;
        jumpedThisStep = true;
        jumpHoldRemainingMs = config.jumpHoldDurationMs;
        coyoteRemaining = 0;
        jumpBufferRemaining = 0;
        dashRemainingMs = 0;
      }

      if (dashPressPending) {
        dashPressPending = false;
        if (!jumpedThisStep && !crouching && dashRemainingMs <= EPSILON &&
          dashCooldownRemainingMs <= EPSILON && config.dashSpeed > EPSILON && config.dashDurationMs > EPSILON) {
          dashDirection = Math.abs(moveX) > EPSILON ? (moveX < 0 ? -1 : 1) : facing;
          dashRemainingMs = config.dashDurationMs;
          dashCooldownRemainingMs = config.dashCooldownMs;
          triggers.push('dash');
        }
      }
      const dashingThisStep = dashRemainingMs > EPSILON;
      if (dashingThisStep) facing = dashDirection;
      const dashStepMs = dashingThisStep ? Math.min(fixedStep, dashRemainingMs) : 0;

      const jumpHeld = Boolean(input && input.jumpHeld);
      if (jumpHoldRemainingMs > EPSILON && velocity.y < -EPSILON &&
        (jumpReleasePending || !jumpHeld)) {
        velocity = {
          ...velocity,
          y: Math.max(velocity.y, -config.jumpSpeed * config.jumpReleaseVelocityMultiplier),
        };
        jumpHoldRemainingMs = 0;
        jumpReleasePending = false;
      } else if (jumpReleasePending && (grounded || velocity.y >= -EPSILON)) {
        jumpReleasePending = false;
      }

      const sustainingJump = jumpHeld && jumpHoldRemainingMs > EPSILON && velocity.y < -EPSILON;
      const gravityMultiplier = sustainingJump ? config.jumpHoldGravityMultiplier : 1;
      if (jumpHoldRemainingMs > EPSILON) {
        jumpHoldRemainingMs = sustainingJump
          ? Math.max(0, jumpHoldRemainingMs - fixedStep)
          : 0;
      }
      const activeGroundCollider = grounded && groundedColliderId
        ? collidersForStep.find((collider) => collider.id === groundedColliderId)
        : undefined;
      const surfaceTuning = getSurfaceTuning(activeGroundCollider && activeGroundCollider.surfaceMaterial);
      const horizontalTargetSpeed = targetSpeed * (grounded ? surfaceTuning.speedMultiplier : 1);
      const slopeGravityX = grounded
        ? getColliderSlopeGravityX(activeGroundCollider, position.x, config.gravity)
        : 0;
      const velocityAfterSlopeGravity = velocity.x + slopeGravityX * dt;
      const acceleration = grounded
        ? config.groundAcceleration * surfaceTuning.traction
        : config.airAcceleration;
      const horizontalRate = Math.abs(horizontalTargetSpeed) > EPSILON
        ? acceleration
        : config.groundDeceleration * (grounded ? surfaceTuning.traction : 1);
      velocity = {
        x: dashingThisStep ? dashDirection * config.dashSpeed
          : wallJumpedThisStep || wallJumpControlRemainingMs > EPSILON
            ? velocityAfterSlopeGravity
            : approach(velocityAfterSlopeGravity, horizontalTargetSpeed, horizontalRate * dt),
        y: dashingThisStep || grounded ? 0 : Math.min(config.maxFallSpeed, velocity.y + config.gravity * gravityMultiplier * dt),
      };

      const horizontalDelta = dashingThisStep
        ? dashDirection * config.dashSpeed * dashStepMs / 1000
        : velocity.x * dt;
      const horizontal = resolveHorizontal(position, horizontalDelta, body, collidersForStep, contacts);
      const steppedUp = horizontal.hit && wasGrounded && !jumpedThisStep
        ? findStepUpSupport(position, horizontalDelta, body, collidersForStep, config.maxStepHeight)
        : undefined;
      if (steppedUp) {
        position = { x: position.x + horizontalDelta, y: steppedUp.surfaceY };
        grounded = true;
        groundedColliderId = steppedUp.id;
        velocity = { ...velocity, y: 0 };
        contacts.delete(steppedUp.id + ':wall');
        addContact(contacts, steppedUp.id, 'ground', steppedUp.normal);
      } else {
        position = horizontal.position;
        if (horizontal.hit) {
          velocity = { ...velocity, x: 0 };
          if (dashingThisStep) dashRemainingMs = 0;
        }
      }

      wallContactDirection = findWallContactDirection(position, body, collidersForStep, 2);
      const wallSlideRequested = config.wallSlideEnabled && !grounded &&
        wallContactDirection !== 0 && velocity.y > EPSILON &&
        (Math.abs(moveX) <= EPSILON || moveX * wallContactDirection > 0) && !dashingThisStep;
      wallSliding = wallSlideRequested;
      if (wallSliding && velocity.y > config.wallSlideSpeed) velocity = { ...velocity, y: config.wallSlideSpeed };

      const followedTerrain = !steppedUp && wasGrounded && !jumpedThisStep
        ? findTerrainGroundSupport(position, body, collidersForStep, Math.abs(horizontalDelta) * 2.5 + 3)
        : undefined;
      if (followedTerrain) {
        position = { ...position, y: followedTerrain.surfaceY };
        grounded = true;
        groundedColliderId = followedTerrain.id;
        velocity = { ...velocity, y: 0 };
        addContact(contacts, followedTerrain.id, 'ground', followedTerrain.normal);
      }

      const followedStepDown = !steppedUp && !followedTerrain && wasGrounded && !jumpedThisStep
        ? findGroundSupport(position, body, collidersForStep, config.stepDownDistance)
        : undefined;
      if (followedStepDown && followedStepDown.surfaceY >= position.y - EPSILON) {
        position = { ...position, y: followedStepDown.surfaceY };
        grounded = true;
        groundedColliderId = followedStepDown.id;
        velocity = { ...velocity, y: 0 };
        addContact(contacts, followedStepDown.id, 'ground', followedStepDown.normal);
      }

      if (dashingThisStep && wasGrounded && !steppedUp && !followedTerrain &&
        !(followedStepDown && followedStepDown.surfaceY >= position.y - EPSILON)) {
        const dashGroundSupport = findGroundSupport(position, body, collidersForStep, config.groundProbeDistance);
        if (dashGroundSupport) {
          position = { ...position, y: dashGroundSupport.surfaceY };
          grounded = true;
          groundedColliderId = dashGroundSupport.id;
          addContact(contacts, dashGroundSupport.id, 'ground', dashGroundSupport.normal);
        } else {
          grounded = false;
          groundedColliderId = null;
        }
      }

      if (!dashingThisStep && !steppedUp && !followedTerrain && !(followedStepDown && followedStepDown.surfaceY >= position.y - EPSILON)) {
        const vertical = resolveVertical(position, velocity.y * dt, body, collidersForStep, contacts);
        position = vertical.position;
        if (vertical.grounded) {
          grounded = true;
          groundedColliderId = vertical.groundColliderId || null;
          jumpHoldRemainingMs = 0;
          jumpReleasePending = false;
          velocity = { ...velocity, y: 0 };
        } else if (vertical.hitCeiling) {
          velocity = { ...velocity, y: 0 };
          grounded = false;
          groundedColliderId = null;
          jumpHoldRemainingMs = 0;
          jumpReleasePending = false;
        } else {
          grounded = false;
          groundedColliderId = null;
        }
      }

      if (!dashingThisStep && !grounded && velocity.y >= 0) {
        const support = findGroundSupport(position, body, collidersForStep, config.groundProbeDistance);
        if (support) {
          position = { ...position, y: support.surfaceY };
          grounded = true;
          groundedColliderId = support.id;
          velocity = { ...velocity, y: 0 };
          addContact(contacts, support.id, 'ground', support.normal);
        }
      }

      if (wasGrounded && !grounded && !jumpedThisStep && !dashingThisStep) {
        velocity = {
          x: velocity.x + finite(stepGroundedSupport && stepGroundedSupport.velocityX, 0),
          y: velocity.y + finite(stepGroundedSupport && stepGroundedSupport.velocityY, 0),
        };
      }

      wallContactDirection = findWallContactDirection(position, body, collidersForStep, 2);
      if (grounded || wallContactDirection === 0 || velocity.y <= EPSILON) wallSliding = false;
      if (grounded && !wasGrounded && triggers.indexOf('land') < 0) triggers.push('land');
      if (grounded) coyoteRemaining = config.coyoteTimeMs;
      else if (wasGrounded) coyoteRemaining = Math.max(0, config.coyoteTimeMs - fixedStep);
      else coyoteRemaining = Math.max(0, coyoteRemaining - fixedStep);
      if (jumpBufferRemaining > 0) jumpBufferRemaining = Math.max(0, jumpBufferRemaining - fixedStep);
      if (dashingThisStep && dashRemainingMs > EPSILON) dashRemainingMs = Math.max(0, dashRemainingMs - dashStepMs);
      if (dashCooldownRemainingMs > EPSILON) dashCooldownRemainingMs = Math.max(0, dashCooldownRemainingMs - fixedStep);
      if (wallJumpControlRemainingMs > EPSILON) wallJumpControlRemainingMs = Math.max(0, wallJumpControlRemainingMs - fixedStep);
      if (dropThroughRemainingMs > 0) {
        dropThroughRemainingMs = Math.max(0, dropThroughRemainingMs - fixedStep);
        if (dropThroughRemainingMs <= EPSILON) dropThroughColliderId = null;
      }
    }

    const requestedRootMotion = {
      x: clamp(finite(input && input.rootMotionDelta && input.rootMotionDelta.x, 0), -MAX_COORDINATE, MAX_COORDINATE),
      y: clamp(finite(input && input.rootMotionDelta && input.rootMotionDelta.y, 0), -MAX_COORDINATE, MAX_COORDINATE),
    };
    const rootMotionStartPosition = { x: position.x, y: position.y };
    const appliedRootMotion = { x: 0, y: 0 };
    const rootMotionSupportAdjustment = { x: 0, y: 0 };

    if (Math.abs(requestedRootMotion.x) > EPSILON || Math.abs(requestedRootMotion.y) > EPSILON) {
      const rootMotionWasGrounded = grounded;
      const rootMotionColliders = dropThroughRemainingMs > EPSILON && dropThroughColliderId
        ? frameColliders.filter((collider) => collider.id !== dropThroughColliderId)
        : frameColliders;

      if (Math.abs(requestedRootMotion.x) > EPSILON) {
        const horizontal = resolveHorizontal(
          position,
          requestedRootMotion.x,
          body,
          rootMotionColliders,
          contacts,
        );
        const steppedUp = horizontal.hit && rootMotionWasGrounded
          ? findStepUpSupport(position, requestedRootMotion.x, body, rootMotionColliders, config.maxStepHeight)
          : undefined;

        if (steppedUp) {
          const previousY = position.y;
          position = { x: position.x + requestedRootMotion.x, y: steppedUp.surfaceY };
          appliedRootMotion.x = position.x - rootMotionStartPosition.x;
          rootMotionSupportAdjustment.y += position.y - previousY;
          grounded = true;
          groundedColliderId = steppedUp.id;
          contacts.delete(steppedUp.id + ':wall');
          addContact(contacts, steppedUp.id, 'ground', steppedUp.normal);
        } else {
          position = horizontal.position;
          appliedRootMotion.x = position.x - rootMotionStartPosition.x;

          if (rootMotionWasGrounded) {
            const terrainSupport = findTerrainGroundSupport(
              position,
              body,
              rootMotionColliders,
              Math.abs(requestedRootMotion.x) * 2.5 + 3,
            );
            if (terrainSupport) {
              const previousY = position.y;
              position = { ...position, y: terrainSupport.surfaceY };
              rootMotionSupportAdjustment.y += position.y - previousY;
              grounded = true;
              groundedColliderId = terrainSupport.id;
              addContact(contacts, terrainSupport.id, 'ground', terrainSupport.normal);
            } else {
              const stepDownSupport = findGroundSupport(
                position,
                body,
                rootMotionColliders,
                config.stepDownDistance,
              );
              if (stepDownSupport && stepDownSupport.surfaceY >= position.y - EPSILON) {
                const previousY = position.y;
                position = { ...position, y: stepDownSupport.surfaceY };
                rootMotionSupportAdjustment.y += position.y - previousY;
                grounded = true;
                groundedColliderId = stepDownSupport.id;
                addContact(contacts, stepDownSupport.id, 'ground', stepDownSupport.normal);
              } else {
                grounded = false;
                groundedColliderId = null;
              }
            }
          } else {
            const nearbySupport = findGroundSupport(
              position,
              body,
              rootMotionColliders,
              config.groundProbeDistance,
            );
            if (nearbySupport) {
              const previousY = position.y;
              position = { ...position, y: nearbySupport.surfaceY };
              rootMotionSupportAdjustment.y += position.y - previousY;
              grounded = true;
              groundedColliderId = nearbySupport.id;
              addContact(contacts, nearbySupport.id, 'ground', nearbySupport.normal);
            }
          }
        }
      }

      if (Math.abs(requestedRootMotion.y) > EPSILON) {
        const verticalStartY = position.y;
        const vertical = resolveVertical(
          position,
          requestedRootMotion.y,
          body,
          rootMotionColliders,
          contacts,
        );
        position = vertical.position;
        appliedRootMotion.y = position.y - verticalStartY;
        if (vertical.grounded && velocity.y >= -EPSILON) {
          grounded = true;
          groundedColliderId = vertical.groundColliderId;
        } else {
          grounded = false;
          groundedColliderId = null;
        }
      }

      if (grounded && !rootMotionWasGrounded && triggers.indexOf('land') < 0) triggers.push('land');
      wallContactDirection = findWallContactDirection(position, body, rootMotionColliders, 2);
      if (grounded || wallContactDirection === 0 || velocity.y <= EPSILON) wallSliding = false;
    }

    const rootMotion = {
      requested: requestedRootMotion,
      applied: appliedRootMotion,
      blocked: {
        x: requestedRootMotion.x - appliedRootMotion.x,
        y: requestedRootMotion.y - appliedRootMotion.y,
      },
      supportAdjustment: rootMotionSupportAdjustment,
    };

    if (dashRemainingMs <= EPSILON) dashRemainingMs = 0;
    if (dashCooldownRemainingMs <= EPSILON) dashCooldownRemainingMs = 0;

    const overlappingSensorIds = Array.from(new Set(sensorColliders
      .filter((collider) =>
        horizontalOverlap(position.x, body.width, collider) &&
        verticalOverlap(position.y, body.height, collider),
      )
      .map((collider) => collider.id))).sort();
    const previousSensorIds = new Set(
      Array.isArray(previous.overlappingSensorIds)
        ? previous.overlappingSensorIds.filter((id) => typeof id === 'string' && id.length > 0)
        : [],
    );
    const currentSensorIds = new Set(overlappingSensorIds);
    const enteredSensorIds = overlappingSensorIds.filter((id) => !previousSensorIds.has(id));
    const exitedSensorIds = Array.from(previousSensorIds)
      .filter((id) => !currentSensorIds.has(id))
      .sort();

    const state = {
      position,
      spawnPosition: previous.spawnPosition,
      velocity,
      grounded,
      crouching,
      groundedColliderId: grounded ? groundedColliderId : null,
      jumpHoldRemainingMs,
      jumpReleasePending,
      dashRemainingMs,
      dashCooldownRemainingMs,
      dashDirection,
      dashPressPending,
      wallContactDirection,
      wallJumpControlRemainingMs,
      wallSliding,
      dropThroughRemainingMs,
      dropThroughColliderId: dropThroughRemainingMs > EPSILON ? dropThroughColliderId : null,
      facing,
      coyoteTimeRemainingMs: coyoteRemaining,
      jumpBufferRemainingMs: jumpBufferRemaining,
      accumulatorMs,
      tick: previous.tick + simulatedSteps,
      overlappingSensorIds,
    };
    const isDashing = dashRemainingMs > EPSILON;
    const animation = {
      moveSpeed: isDashing ? 2 : Math.abs(moveX) <= EPSILON ? 0 : running ? 2 : 1,
      facing,
      isRunning: running && !isDashing,
      grounded,
      isCrouching: crouching,
      isDashing,
      isWallSliding: wallSliding,
      velocityX: velocity.x,
      velocityY: velocity.y,
      isJumping: !grounded && velocity.y < -EPSILON,
      isFalling: !grounded && velocity.y > EPSILON,
    };
    return {
      state,
      rootMotion,
      contacts: Array.from(contacts.values()),
      animation,
      firedTriggers: triggers,
      sensorEvents: { enteredSensorIds, exitedSensorIds },
      simulatedSteps,
      droppedTimeMs,
    };
  }

  /**
   * @param {any} state
   */
  function rootOffset(state) {
    return {
      x: state.position.x - state.spawnPosition.x,
      y: state.position.y - state.spawnPosition.y,
    };
  }

  return { createState, step, rootOffset };
}
