import { describe, expect, it } from 'vitest';
import { applyCharacterRootMotionToRig, addCharacterRootMotionToRigPoses, createCharacterPhysicsRuntime } from '../src/engines/rig/characterPhysics';
import type { RigDefinition } from '../src/core/document/types';

describe('Native character physics controller', () => {
  it('detects the ground automatically and reports jump/landing transitions', () => {
    const runtime = createCharacterPhysicsRuntime({
      spawnX: 0,
      spawnY: 0,
      bodyWidth: 20,
      bodyHeight: 20,
      gravityY: 1000,
      jumpVelocity: 500,
      groundY: 100,
      fixedStepMs: 10,
      maxSubSteps: 10,
      maxFrameDeltaMs: 100,
    });

    let landed = false;
    for (let i = 0; i < 6; i += 1) {
      const frame = runtime.step({}, [], 100);
      landed ||= frame.events.landed;
    }

    expect(landed).toBe(true);
    expect(runtime.getState().grounded).toBe(true);
    expect(runtime.getState().y).toBeCloseTo(90, 4);

    const jump = runtime.step({ jumpPressed: true }, [], 10);
    expect(jump.events.jumped).toBe(true);
    expect(jump.state.grounded).toBe(false);
    expect(jump.state.velocityY).toBeLessThan(0);
    expect(jump.rootMotion.y).toBeLessThan(0);

    let landedAgain = false;
    for (let i = 0; i < 30; i += 1) {
      landedAgain ||= runtime.step({}, [], 100).events.landed;
    }
    expect(landedAgain).toBe(true);
    expect(runtime.getState().grounded).toBe(true);
  });

  it('resolves platform landing and wall collision without tunnelling', () => {
    const runtime = createCharacterPhysicsRuntime({
      spawnX: 0,
      spawnY: 40,
      bodyWidth: 20,
      bodyHeight: 20,
      gravityY: 1000,
      walkSpeed: 400,
      acceleration: 4000,
      groundY: 200,
      fixedStepMs: 10,
      maxSubSteps: 10,
    });
    const colliders = [
      { id: 'platform', x: -100, y: 50, width: 200, height: 10 },
      { id: 'wall', x: 40, y: 0, width: 10, height: 120 },
    ];

    const landing = runtime.step({}, colliders, 10);
    expect(landing.state.grounded).toBe(true);
    expect(landing.contacts).toContain('platform:top');

    let wallHit = false;
    for (let i = 0; i < 8; i += 1) {
      wallHit ||= runtime.step({ moveX: 1 }, colliders, 100).events.hitWall;
    }
    expect(wallHit).toBe(true);
    expect(runtime.getState().x).toBeLessThanOrEqual(30 + 1e-5);
  });

  it('supports dash and crouch while keeping the character feet anchored', () => {
    const runtime = createCharacterPhysicsRuntime({
      spawnX: 0,
      spawnY: 90,
      bodyWidth: 20,
      bodyHeight: 20,
      crouchHeight: 10,
      groundY: 100,
      gravityY: 0,
      dashSpeed: 500,
      dashDurationMs: 100,
      fixedStepMs: 10,
    });

    const crouch = runtime.step({ crouch: true }, [], 10);
    expect(crouch.state.crouching).toBe(true);
    expect(crouch.state.y).toBeCloseTo(95, 4);

    const dash = runtime.step({ dashPressed: true }, [], 20);
    expect(dash.events.dashed).toBe(true);
    expect(dash.rootMotion.x).toBeGreaterThan(0);
    expect(dash.state.dashRemainingMs).toBeGreaterThan(0);
  });

  it('resets velocity, timers and spawn position', () => {
    const runtime = createCharacterPhysicsRuntime({ spawnX: 3, spawnY: 4, gravityY: 1000 });
    runtime.step({ moveX: 1, dashPressed: true }, [], 80);
    runtime.reset();
    expect(runtime.getState()).toMatchObject({
      x: 3, y: 4, velocityX: 0, velocityY: 0, grounded: false,
      dashRemainingMs: 0, dashCooldownRemainingMs: 0,
    });
  });
});

describe('Character physics root-motion bridge', () => {
  it('adds displacement to the rig root without overwriting animation pose', () => {
    const rig: RigDefinition = {
      id: 'rig-root-motion',
      name: 'Root Motion Rig',
      schemaVersion: 1,
      rootBoneId: 'root',
      rootAnchor: { x: 0, y: 0 },
      bones: [{
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 20 },
        joint: { type: 'free' },
        capabilities: {},
      }],
      bindings: [],
    };
    const original = { [rig.id]: { root: { translateX: 12, translateY: -4, rotationDeg: 30 } } };
    const result = addCharacterRootMotionToRigPoses(rig, original, { x: 8, y: 3 });

    expect(result[rig.id].root).toEqual({ translateX: 20, translateY: -1, rotationDeg: 30 });
    expect(original[rig.id].root).toEqual({ translateX: 12, translateY: -4, rotationDeg: 30 });
  });
});

describe('Character physics world root-motion bridge', () => {
  it('moves the transient rig root anchor even when the root joint is fixed', () => {
    const rig: RigDefinition = {
      id: 'rig-world-root-motion',
      name: 'World Root Motion Rig',
      schemaVersion: 1,
      rootBoneId: 'root',
      rootAnchor: { x: 100, y: 200, rotationDeg: 30, pinned: true },
      bones: [{
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 20 },
        joint: { type: 'fixed' },
        capabilities: {},
      }],
      bindings: [],
    };
    const moved = applyCharacterRootMotionToRig(rig, { x: 12, y: -5 });

    expect(moved.rootAnchor).toEqual({ x: 112, y: 195, rotationDeg: 30, pinned: true });
    expect(rig.rootAnchor).toEqual({ x: 100, y: 200, rotationDeg: 30, pinned: true });
    expect(moved.bones).toBe(rig.bones);
  });
});
