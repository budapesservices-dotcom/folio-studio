import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  getCharacterPhysicsRootAnchorOffset,
  stepCharacterPhysics,
} from '../src/engines/physics';
import type { CharacterPhysicsConfig, CharacterPhysicsCollider } from '../src/engines/physics';
import { evaluateDocumentRigsFk } from '../src/engines/rig';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { isDesignNode } from '../src/core/document/validation/nodesAndDocument';
import { isValidCharacterPhysicsConfig } from '../src/core/document/validation/stateMachineCharacterPhysics';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset';
import { isDesignNodeData } from '../src/core/commands/validation/nodeSchema';
import type { RigDefinition } from '../src/core/document/types';

const floor: CharacterPhysicsCollider = {
  id: 'floor',
  x: -500,
  y: 200,
  width: 1_000,
  height: 40,
};

function config(overrides: Partial<CharacterPhysicsConfig> = {}): CharacterPhysicsConfig {
  return { ...DEFAULT_CHARACTER_PHYSICS_CONFIG, ...overrides };
}

describe('Character Physics Engine', () => {
  it('detects ground contact and keeps a grounded body stable', () => {
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(initial, {}, [floor], config(), 16.67);

    expect(result.state.grounded).toBe(true);
    expect(result.state.position.y).toBe(200);
    expect(result.state.velocity.y).toBe(0);
    expect(result.contacts).toContainEqual({
      colliderId: 'floor',
      kind: 'ground',
      normal: { x: 0, y: -1 },
    });
  });

  it('applies gravity and resolves landing on a solid platform', () => {
    const initial = createCharacterPhysicsState({ x: 0, y: 100 });
    let state = initial;
    let latest = stepCharacterPhysics(state, {}, [floor], config(), 16.67);
    state = latest.state;
    for (let frame = 0; frame < 24 && !state.grounded; frame += 1) {
      latest = stepCharacterPhysics(state, {}, [floor], config(), 16.67);
      state = latest.state;
    }

    expect(state.grounded).toBe(true);
    expect(state.position.y).toBe(200);
    expect(state.velocity.y).toBe(0);
  });

  it('lands on both ramp orientations and reports an upward-facing surface normal', () => {
    const physicsConfig = config({
      body: { width: 20, height: 20 },
      gravity: 1800,
      groundProbeDistance: 2,
    });
    const ramps: CharacterPhysicsCollider[] = [
      { id: 'ramp-right', x: 0, y: 100, width: 100, height: 100, slopeDirection: 'rising-right' },
      { id: 'ramp-left', x: 200, y: 100, width: 100, height: 100, slopeDirection: 'rising-left' },
    ];

    for (const ramp of ramps) {
      const centerX = ramp.x + 50;
      let state = createCharacterPhysicsState({ x: centerX, y: 50 });
      let result = stepCharacterPhysics(state, {}, [ramp], physicsConfig, 16.67);
      state = result.state;
      for (let frame = 0; frame < 90 && !state.grounded; frame += 1) {
        result = stepCharacterPhysics(state, {}, [ramp], physicsConfig, 16.67);
        state = result.state;
      }

      expect(state.grounded).toBe(true);
      expect(state.position.y).toBeCloseTo(150, 4);
      const groundContact = result.contacts.find((contact) => contact.colliderId === ramp.id && contact.kind === 'ground');
      expect(groundContact).toBeDefined();
      expect(groundContact?.normal.y).toBeLessThan(0);
      if (ramp.slopeDirection === 'rising-right') {
        expect(groundContact?.normal.x).toBeLessThan(0);
      } else {
        expect(groundContact?.normal.x).toBeGreaterThan(0);
      }
    }
  });

  it('keeps a grounded character aligned while walking uphill on either ramp orientation', () => {
    const physicsConfig = config({
      body: { width: 12, height: 24 },
      walkSpeed: 120,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
      groundDeceleration: 100_000,
    });
    const cases = [
      {
        ramp: { id: 'walk-ramp-right', x: 0, y: 100, width: 100, height: 100, slopeDirection: 'rising-right' as const },
        startX: 10,
        direction: 1,
      },
      {
        ramp: { id: 'walk-ramp-left', x: 200, y: 100, width: 100, height: 100, slopeDirection: 'rising-left' as const },
        startX: 290,
        direction: -1,
      },
    ];

    for (const entry of cases) {
      const surfaceAtStart = entry.ramp.slopeDirection === 'rising-right'
        ? entry.ramp.y + entry.ramp.height * (1 - (entry.startX - entry.ramp.x) / entry.ramp.width)
        : entry.ramp.y + entry.ramp.height * ((entry.startX - entry.ramp.x) / entry.ramp.width);
      let state: ReturnType<typeof createCharacterPhysicsState> = {
        ...createCharacterPhysicsState({ x: entry.startX, y: surfaceAtStart }),
        grounded: true,
        groundedColliderId: entry.ramp.id,
      };
      for (let frame = 0; frame < 24; frame += 1) {
        state = stepCharacterPhysics(state, { moveX: entry.direction }, [entry.ramp], physicsConfig, 16.67).state;
      }

      const progress = (state.position.x - entry.ramp.x) / entry.ramp.width;
      const expectedSurface = entry.ramp.y + entry.ramp.height * (
        entry.ramp.slopeDirection === 'rising-right' ? 1 - progress : progress
      );
      expect(state.grounded).toBe(true);
      expect(state.position.x).not.toBeCloseTo(entry.startX, 1);
      expect(state.position.y).toBeCloseTo(expectedSurface, 3);
    }
  });

  it('blocks entry through a ramp high edge while leaving its low edge climbable', () => {
    const ramp: CharacterPhysicsCollider = {
      id: 'high-edge-ramp',
      x: 0,
      y: 100,
      width: 100,
      height: 100,
      slopeDirection: 'rising-right',
    };
    const physicsConfig = config({
      body: { width: 20, height: 20 },
      gravity: 0,
      fixedStepMs: 10,
      walkSpeed: 100,
      airAcceleration: 100_000,
    });
    let state = {
      ...createCharacterPhysicsState({ x: 120, y: 180 }),
      velocity: { x: -100, y: 0 },
    };
    let result = stepCharacterPhysics(state, { moveX: -1 }, [ramp], physicsConfig, 10);
    state = result.state;
    for (let frame = 0; frame < 20; frame += 1) {
      result = stepCharacterPhysics(state, { moveX: -1 }, [ramp], physicsConfig, 10);
      state = result.state;
    }

    expect(state.position.x).toBeGreaterThanOrEqual(110 - 1e-6);
    expect(result.contacts.some((contact) => contact.colliderId === ramp.id && contact.kind === 'wall')).toBe(true);
  });

  it('buffers jump input and applies upward velocity while preserving the grounded contract', () => {
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(initial, { jumpPressed: true }, [floor], config(), 16.67);

    expect(result.firedTriggers).toContain('jump');
    expect(result.state.grounded).toBe(false);
    expect(result.state.velocity.y).toBeLessThan(0);
    expect(result.state.position.y).toBeLessThan(200);
    expect(result.animation.grounded).toBe(false);
  });

  it('cuts upward velocity when Jump is released before the variable-height window ends', () => {
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const physicsConfig = config();
    const launched = stepCharacterPhysics(
      initial,
      { jumpPressed: true, jumpHeld: true },
      [floor],
      physicsConfig,
      16.67,
    );
    const released = stepCharacterPhysics(
      launched.state,
      { jumpHeld: false, jumpReleased: true },
      [floor],
      physicsConfig,
      16.67,
    );

    expect(launched.state.jumpHoldRemainingMs).toBeLessThan(physicsConfig.jumpHoldDurationMs);
    expect(released.state.velocity.y).toBeGreaterThan(launched.state.velocity.y);
    expect(released.state.jumpHoldRemainingMs).toBe(0);
    expect(released.state.position.y).toBeLessThan(launched.state.position.y);
  });

  it('produces a higher jump when Jump is held and caps the initial hold window', () => {
    const physicsConfig = config();
    const simulateJump = (holdFrames: number) => {
      let state = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
      let peakY = state.position.y;
      let result = stepCharacterPhysics(
        state,
        { jumpPressed: true, jumpHeld: holdFrames > 0 },
        [floor],
        physicsConfig,
        16.67,
      );
      state = result.state;
      peakY = Math.min(peakY, state.position.y);

      for (let frame = 1; frame < holdFrames; frame += 1) {
        result = stepCharacterPhysics(state, { jumpHeld: true }, [floor], physicsConfig, 16.67);
        state = result.state;
        peakY = Math.min(peakY, state.position.y);
      }
      if (holdFrames > 0) {
        result = stepCharacterPhysics(
          state,
          { jumpHeld: false, jumpReleased: true },
          [floor],
          physicsConfig,
          16.67,
        );
        state = result.state;
        peakY = Math.min(peakY, state.position.y);
      }
      for (let frame = 0; frame < 90 && !state.grounded; frame += 1) {
        result = stepCharacterPhysics(state, {}, [floor], physicsConfig, 16.67);
        state = result.state;
        peakY = Math.min(peakY, state.position.y);
      }
      return { height: 200 - peakY, state };
    };

    const tapJump = simulateJump(0);
    const heldJump = simulateJump(12);
    const overHeldJump = simulateJump(80);

    expect(heldJump.height).toBeGreaterThan(tapJump.height + 30);
    expect(overHeldJump.height).toBeCloseTo(heldJump.height, 1);
    expect(heldJump.state.grounded).toBe(true);
    expect(tapJump.state.grounded).toBe(true);
  });

  it('stops horizontal motion at a wall without tunneling through it', () => {
    const wall: CharacterPhysicsCollider = {
      id: 'wall',
      x: 20,
      y: 80,
      width: 30,
      height: 120,
    };
    const fast = config({
      body: { width: 20, height: 40 },
      walkSpeed: 600,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
    });
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(initial, { moveX: 1 }, [floor, wall], fast, 50);

    expect(result.state.position.x).toBeCloseTo(10, 5);
    expect(result.state.velocity.x).toBe(0);
    expect(result.contacts.some((contact) => contact.colliderId === 'wall' && contact.kind === 'wall')).toBe(true);
  });

  it('maintains coyote time when a character walks off a ledge', () => {
    const platform: CharacterPhysicsCollider = { id: 'ledge', x: -40, y: 200, width: 50, height: 30 };
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const fast = config({
      body: { width: 12, height: 30 },
      walkSpeed: 400,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
      coyoteTimeMs: 120,
    });
    const walkedOff = stepCharacterPhysics(initial, { moveX: 1 }, [platform], fast, 50);
    expect(walkedOff.state.grounded).toBe(false);
    expect(walkedOff.state.coyoteTimeRemainingMs).toBeGreaterThan(0);

    const jumped = stepCharacterPhysics(walkedOff.state, { jumpPressed: true }, [platform], fast, 16.67);
    expect(jumped.state.velocity.y).toBeLessThan(0);
    expect(jumped.state.grounded).toBe(false);
  });

  it('persists default Character Physics and variable-jump tuning in new controller presets', () => {
    const project = createInitialProject('Variable Jump Controller Preset');
    const page = project.pages[0];
    const preset = createCharacterControllerPresetBundle(project, page);
    const physics = preset.stateMachine.characterPhysics;

    expect(physics?.enabled).toBe(true);
    expect(physics?.jumpHoldDurationMs).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpHoldDurationMs);
    expect(physics?.jumpHoldGravityMultiplier).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpHoldGravityMultiplier);
    expect(physics?.jumpReleaseVelocityMultiplier).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpReleaseVelocityMultiplier);
    expect(physics?.keyBindings?.jump).toBe('space,w,arrowup');
  });

  it('validates persisted variable-jump tuning values and backward-compatible omissions', () => {
    const persisted = {
      enabled: true,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
    };

    expect(isValidCharacterPhysicsConfig(persisted)).toBe(true);
    expect(isValidCharacterPhysicsConfig({
      ...persisted,
      jumpHoldDurationMs: 1001,
    })).toBe(false);
    expect(isValidCharacterPhysicsConfig({
      ...persisted,
      jumpHoldGravityMultiplier: 1.1,
    })).toBe(false);
    expect(isValidCharacterPhysicsConfig({
      ...persisted,
      jumpReleaseVelocityMultiplier: -0.1,
    })).toBe(false);

    const legacy = { ...persisted };
    delete (legacy as Partial<typeof persisted>).jumpHoldDurationMs;
    delete (legacy as Partial<typeof persisted>).jumpHoldGravityMultiplier;
    delete (legacy as Partial<typeof persisted>).jumpReleaseVelocityMultiplier;
    expect(isValidCharacterPhysicsConfig(legacy)).toBe(true);
  });

  it('maps physics movement into the existing Character Controller blend parameters', () => {
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(initial, { moveX: -1, run: true, crouch: false }, [floor], config(), 16.67);

    expect(result.animation).toEqual({
      moveSpeed: 2,
      facing: -1,
      isRunning: true,
      grounded: true,
      isCrouching: false,
    });
    expect(stepCharacterPhysics(initial, { moveX: 1, attackPressed: true, dashPressed: true }, [floor], config(), 0).firedTriggers)
      .toEqual(['attack', 'dash']);
  });

  it('provides root-anchor offsets that compose through the native document rig evaluator', () => {
    const base = createInitialProject('Physics Root Motion');
    const page = base.pages[0];
    const rig: RigDefinition = {
      id: 'physics-rig',
      name: 'Physics Rig',
      schemaVersion: 1,
      rootBoneId: 'root',
      rootAnchor: { x: 100, y: 80 },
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
    const movedState = {
      ...createCharacterPhysicsState({ x: 0, y: 0 }),
      position: { x: 36, y: -12 },
    };
    const offset = getCharacterPhysicsRootAnchorOffset(movedState);
    const document = {
      ...page.document,
      rigs: [rig],
    };
    const evaluated = evaluateDocumentRigsFk(document, {}, {
      rootAnchorOffsetsByRigId: { [rig.id]: offset },
    });

    expect(evaluated.resultsByRigId[rig.id].bonesById.root.headX).toBe(136);
    expect(evaluated.resultsByRigId[rig.id].bonesById.root.headY).toBe(68);
    expect(base.pages[0].document.rigs).toBeUndefined();
  });


  it('lets a character jump through a one-way platform from below and land on its top', () => {
    const lowerFloor: CharacterPhysicsCollider = { id: 'lower-floor', x: -200, y: 300, width: 400, height: 40 };
    const oneWay: CharacterPhysicsCollider = { id: 'one-way', x: -120, y: 200, width: 240, height: 12, oneWay: true };
    const physicsConfig = config({ jumpSpeed: 700 });
    let state = { ...createCharacterPhysicsState({ x: 0, y: 300 }), grounded: true };
    let result = stepCharacterPhysics(
      state,
      { jumpPressed: true, jumpHeld: true },
      [lowerFloor, oneWay],
      physicsConfig,
      16.67,
    );
    state = result.state;

    for (let frame = 0; frame < 20; frame += 1) {
      result = stepCharacterPhysics(state, { jumpHeld: true }, [lowerFloor, oneWay], physicsConfig, 16.67);
      state = result.state;
    }
    expect(state.position.y).toBeLessThan(oneWay.y);

    for (let frame = 0; frame < 100 && !state.grounded; frame += 1) {
      result = stepCharacterPhysics(state, {}, [lowerFloor, oneWay], physicsConfig, 16.67);
      state = result.state;
    }
    expect(state.grounded).toBe(true);
    expect(state.position.y).toBe(oneWay.y);
    expect(result.contacts.some((contact) => contact.colliderId === oneWay.id && contact.kind === 'ground')).toBe(true);
  });

  it('does not block horizontal movement or upward motion against one-way platform sides and undersides', () => {
    const oneWay: CharacterPhysicsCollider = { id: 'one-way-wall', x: 20, y: 80, width: 30, height: 120, oneWay: true };
    const fast = config({
      body: { width: 20, height: 40 },
      walkSpeed: 600,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
    });
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(initial, { moveX: 1 }, [oneWay], fast, 50);
    expect(result.state.position.x).toBeGreaterThan(0);
    expect(result.contacts.some((contact) => contact.colliderId === oneWay.id && contact.kind === 'wall')).toBe(false);

    const rising = { ...createCharacterPhysicsState({ x: 0, y: 210 }), velocity: { x: 0, y: -500 } };
    const passedUpward = stepCharacterPhysics(rising, {}, [oneWay], fast, 16.67);
    expect(passedUpward.state.position.y).toBeLessThan(rising.position.y);
    expect(passedUpward.contacts.some((contact) => contact.colliderId === oneWay.id && contact.kind === 'ceiling')).toBe(false);
  });

  it('carries grounded characters with a horizontally moving platform', () => {
    const movingPlatform: CharacterPhysicsCollider = {
      id: 'moving-platform-x',
      x: -100,
      y: 200,
      width: 240,
      height: 12,
      oneWay: true,
      velocityX: 120,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: movingPlatform.id,
    };

    const result = stepCharacterPhysics(initial, {}, [movingPlatform], config(), 16.67);

    expect(result.state.position.x).toBeCloseTo(2, 1);
    expect(result.state.position.y).toBeCloseTo(200, 1);
    expect(result.state.grounded).toBe(true);
    expect(result.state.groundedColliderId).toBe(movingPlatform.id);
  });

  it('carries grounded characters vertically with a moving platform without losing ground contact', () => {
    const movingPlatform: CharacterPhysicsCollider = {
      id: 'moving-platform-y',
      x: -100,
      y: 200,
      width: 240,
      height: 12,
      oneWay: true,
      velocityY: -120,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: movingPlatform.id,
    };

    const result = stepCharacterPhysics(initial, {}, [movingPlatform], config(), 16.67);

    expect(result.state.position.y).toBeCloseTo(198, 1);
    expect(result.state.grounded).toBe(true);
    expect(result.state.groundedColliderId).toBe(movingPlatform.id);
  });

  it('drops through the supporting one-way platform with down+jump and lands on the lower floor', () => {
    const oneWay: CharacterPhysicsCollider = {
      id: 'upper-one-way',
      x: -120,
      y: 200,
      width: 240,
      height: 12,
      oneWay: true,
    };
    const lowerFloor: CharacterPhysicsCollider = {
      id: 'lower-floor',
      x: -200,
      y: 320,
      width: 400,
      height: 24,
    };
    let state = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    let result = stepCharacterPhysics(
      state,
      { jumpPressed: true, dropThroughPressed: true },
      [oneWay, lowerFloor],
      config(),
      16.67,
    );

    expect(result.firedTriggers).not.toContain('jump');
    expect(result.state.grounded).toBe(false);
    expect(result.state.dropThroughColliderId).toBe(oneWay.id);
    state = result.state;

    for (let frame = 0; frame < 120 && !state.grounded; frame += 1) {
      result = stepCharacterPhysics(state, {}, [oneWay, lowerFloor], config(), 16.67);
      state = result.state;
    }

    expect(state.grounded).toBe(true);
    expect(state.position.y).toBe(lowerFloor.y);
    expect(result.contacts.some((contact) => contact.colliderId === lowerFloor.id && contact.kind === 'ground')).toBe(true);
  });

  it('does not start a drop-through when the character is standing on a regular solid floor', () => {
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(
      initial,
      { jumpPressed: true, dropThroughPressed: true },
      [floor],
      config(),
      16.67,
    );

    expect(result.firedTriggers).toContain('jump');
    expect(result.state.grounded).toBe(false);
    expect(result.state.dropThroughColliderId).toBe(null);
  });

  it('persists and validates the one-way collider mode only when a solid collider is enabled', () => {
    const node = { ...createRectNode(0), physicsCollider: true, physicsColliderOneWay: true };
    expect(isDesignNode(node)).toBe(true);
    expect(isDesignNodeData(node)).toBe(true);
    expect(isDesignNode({ ...node, physicsCollider: false })).toBe(false);
    expect(isDesignNodeData({ ...node, physicsColliderOneWay: 'true' })).toBe(false);

    const movingNode = { ...node, physicsColliderMoving: true };
    expect(isDesignNode(movingNode)).toBe(true);
    expect(isDesignNodeData(movingNode)).toBe(true);
    expect(isDesignNode({ ...movingNode, physicsCollider: false })).toBe(false);
    expect(isDesignNodeData({ ...node, physicsColliderMoving: 'true' })).toBe(false);

    const rampNode = { ...node, physicsColliderSlope: 'rising-right' };
    expect(isDesignNode(rampNode)).toBe(true);
    expect(isDesignNodeData(rampNode)).toBe(true);
    expect(isDesignNode({ ...rampNode, physicsCollider: false })).toBe(false);
    expect(isDesignNodeData({ ...node, physicsColliderSlope: 'diagonal' })).toBe(false);
    expect(isDesignNodeData({ ...node, physicsColliderSlope: 45 })).toBe(false);
  });

  it('drops excessive frame time deterministically instead of running an unbounded catch-up loop', () => {
    const initial = createCharacterPhysicsState({ x: 0, y: 0 });
    const limited = config({ fixedStepMs: 10, maxSubSteps: 4 });
    const result = stepCharacterPhysics(initial, {}, [], limited, 500);

    expect(result.simulatedSteps).toBe(4);
    expect(result.droppedTimeMs).toBe(460);
    expect(result.state.tick).toBe(4);
  });
});
