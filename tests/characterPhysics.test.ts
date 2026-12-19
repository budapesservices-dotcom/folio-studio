import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  getCharacterPhysicsRootAnchorOffset,
  stepCharacterPhysics,
} from '../src/engines/physics';
import type { CharacterPhysicsConfig, CharacterPhysicsCollider, CharacterPhysicsState } from '../src/engines/physics';
import { evaluateDocumentRigsFk } from '../src/engines/rig';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { isDesignNode } from '../src/core/document/validation/nodesAndDocument';
import { isValidCharacterPhysicsConfig } from '../src/core/document/validation/stateMachineCharacterPhysics';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset';
import { isDesignNodeData } from '../src/core/commands/validation/nodeSchema';
import { samplePhysicsTerrainProfile } from '../src/core/document/physicsTerrain';
import type { RigDefinition } from '../src/core/document/types';
import { createCharacterPhysicsKernel } from '../src/engines/physics/characterPhysicsKernel';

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

  it('lands on and follows a custom multi-point terrain profile', () => {
    const terrain: CharacterPhysicsCollider = {
      id: 'custom-terrain',
      x: 0,
      y: 100,
      width: 100,
      height: 100,
      terrainPoints: [
        { x: 0, y: 1 },
        { x: 0.3, y: 0.65 },
        { x: 0.7, y: 0.75 },
        { x: 1, y: 1 },
      ],
    };
    const physicsConfig = config({
      body: { width: 12, height: 24 },
      groundProbeDistance: 3,
      gravity: 1800,
    });
    const startX = 50;
    const expectedY = 100 + 100 * (0.65 + ((0.5 - 0.3) / 0.4) * 0.1);
    let state = createCharacterPhysicsState({ x: startX, y: 80 });
    let result = stepCharacterPhysics(state, {}, [terrain], physicsConfig, 16.67);
    state = result.state;
    for (let frame = 0; frame < 90 && !state.grounded; frame += 1) {
      result = stepCharacterPhysics(state, {}, [terrain], physicsConfig, 16.67);
      state = result.state;
    }

    expect(state.grounded).toBe(true);
    expect(state.groundedColliderId).toBe(terrain.id);
    expect(state.position.y).toBeCloseTo(expectedY, 3);
    const contact = result.contacts.find((entry) => entry.colliderId === terrain.id && entry.kind === 'ground');
    expect(contact).toBeDefined();
    expect(contact?.normal.y).toBeLessThan(0);
  });

  it('lands on a smooth cubic terrain profile using the same interpolated height as the editor sampler', () => {
    const terrain: CharacterPhysicsCollider = {
      id: 'smooth-custom-terrain', x: 0, y: 100, width: 100, height: 100,
      terrainMode: 'smooth',
      terrainPoints: [{ x: 0, y: 1 }, { x: 0.5, y: 0.2 }, { x: 1, y: 1 }],
    };
    const expectedNormalizedY = samplePhysicsTerrainProfile(terrain.terrainPoints!, 'smooth', 8)
      .find((point) => Math.abs(point.x - 0.25) < 1e-8)!.y;
    expect(expectedNormalizedY).toBeCloseTo(0.5, 5);
    let state = createCharacterPhysicsState({ x: 25, y: 80 });
    let result = stepCharacterPhysics(state, {}, [terrain], config(), 16.67);
    state = result.state;
    for (let frame = 0; frame < 90 && !state.grounded; frame += 1) {
      result = stepCharacterPhysics(state, {}, [terrain], config(), 16.67);
      state = result.state;
    }
    expect(state.grounded).toBe(true);
    expect(state.position.y).toBeCloseTo(100 + expectedNormalizedY * 100, 3);
    expect(result.contacts.some((contact) => contact.colliderId === terrain.id && contact.kind === 'ground')).toBe(true);
  });

  it('keeps legacy custom terrain profiles linear unless smooth mode is explicitly enabled', () => {
    const points = [{ x: 0, y: 1 }, { x: 0.5, y: 0.2 }, { x: 1, y: 1 }];
    expect(samplePhysicsTerrainProfile(points)).toEqual(points);
    expect(samplePhysicsTerrainProfile(points, 'linear')).toEqual(points);
  });

  it('follows a custom terrain profile continuously while walking across multiple segments', () => {
    const terrain: CharacterPhysicsCollider = {
      id: 'multi-segment-terrain',
      x: 0,
      y: 100,
      width: 120,
      height: 80,
      terrainPoints: [
        { x: 0, y: 1 },
        { x: 0.25, y: 0.25 },
        { x: 0.6, y: 0.7 },
        { x: 1, y: 0.1 },
      ],
    };
    const physicsConfig = config({
      body: { width: 10, height: 20 },
      walkSpeed: 120,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
      groundDeceleration: 100_000,
    });
    const startX = 12;
    const startY = 100 + 80 * (1 - ((startX / 120) / 0.25) * 0.75);
    let state: ReturnType<typeof createCharacterPhysicsState> = {
      ...createCharacterPhysicsState({ x: startX, y: startY }),
      grounded: true,
      groundedColliderId: terrain.id,
    };
    for (let frame = 0; frame < 36; frame += 1) {
      state = stepCharacterPhysics(state, { moveX: 1 }, [terrain], physicsConfig, 16.67).state;
    }

    const progress = state.position.x / terrain.width;
    const profile = terrain.terrainPoints!;
    let segmentIndex = profile.findIndex((_, index) => index < profile.length - 1 && progress <= profile[index + 1].x);
    if (segmentIndex < 0) segmentIndex = profile.length - 2;
    const left = profile[segmentIndex];
    const right = profile[segmentIndex + 1];
    const alpha = (progress - left.x) / (right.x - left.x);
    const expectedY = terrain.y + terrain.height * (left.y + (right.y - left.y) * alpha);

    expect(state.grounded).toBe(true);
    expect(state.position.x).toBeGreaterThan(startX);
    expect(state.position.y).toBeCloseTo(expectedY, 3);
  });

  it('steps up onto a low solid platform when the height is within the configured limit', () => {
    const baseFloor: CharacterPhysicsCollider = {
      id: 'step-base-floor',
      x: -100,
      y: 200,
      width: 220,
      height: 30,
    };
    const step: CharacterPhysicsCollider = {
      id: 'step-up-platform',
      x: 20,
      y: 184,
      width: 100,
      height: 24,
    };
    const physicsConfig = config({
      body: { width: 20, height: 40 },
      walkSpeed: 240,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
      maxStepHeight: 18,
      stepDownDistance: 24,
    });
    let state: ReturnType<typeof createCharacterPhysicsState> = {
      ...createCharacterPhysicsState({ x: 0, y: baseFloor.y }),
      grounded: true,
      groundedColliderId: baseFloor.id,
    };
    for (let frame = 0; frame < 24; frame += 1) {
      state = stepCharacterPhysics(state, { moveX: 1 }, [baseFloor, step], physicsConfig, 16.67).state;
    }

    expect(state.position.x).toBeGreaterThan(step.x);
    expect(state.position.y).toBe(step.y);
    expect(state.grounded).toBe(true);
    expect(state.groundedColliderId).toBe(step.id);
  });

  it('does not step onto a platform higher than the configured step-up limit', () => {
    const baseFloor: CharacterPhysicsCollider = {
      id: 'tall-step-base',
      x: -100,
      y: 200,
      width: 220,
      height: 30,
    };
    const tallStep: CharacterPhysicsCollider = {
      id: 'tall-step-platform',
      x: 20,
      y: 160,
      width: 100,
      height: 40,
    };
    const physicsConfig = config({
      body: { width: 20, height: 40 },
      walkSpeed: 240,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
      maxStepHeight: 18,
    });
    let state: ReturnType<typeof createCharacterPhysicsState> = {
      ...createCharacterPhysicsState({ x: 0, y: baseFloor.y }),
      grounded: true,
      groundedColliderId: baseFloor.id,
    };
    for (let frame = 0; frame < 24; frame += 1) {
      state = stepCharacterPhysics(state, { moveX: 1 }, [baseFloor, tallStep], physicsConfig, 16.67).state;
    }

    expect(state.position.x).toBeCloseTo(tallStep.x - physicsConfig.body.width / 2, 2);
    expect(state.position.y).toBe(baseFloor.y);
    expect(state.grounded).toBe(true);
    expect(state.groundedColliderId).toBe(baseFloor.id);
  });

  it('steps down onto a lower platform while the drop is within the configured distance', () => {
    const upperFloor: CharacterPhysicsCollider = {
      id: 'upper-step-floor',
      x: -100,
      y: 180,
      width: 112,
      height: 30,
    };
    const lowerFloor: CharacterPhysicsCollider = {
      id: 'lower-step-floor',
      x: 12,
      y: 195,
      width: 120,
      height: 30,
    };
    const physicsConfig = config({
      body: { width: 20, height: 30 },
      walkSpeed: 240,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
      maxStepHeight: 10,
      stepDownDistance: 20,
    });
    let state: ReturnType<typeof createCharacterPhysicsState> = {
      ...createCharacterPhysicsState({ x: 0, y: upperFloor.y }),
      grounded: true,
      groundedColliderId: upperFloor.id,
    };
    for (let frame = 0; frame < 24; frame += 1) {
      state = stepCharacterPhysics(state, { moveX: 1 }, [upperFloor, lowerFloor], physicsConfig, 16.67).state;
    }

    expect(state.position.x).toBeGreaterThan(upperFloor.x + upperFloor.width);
    expect(state.position.y).toBe(lowerFloor.y);
    expect(state.grounded).toBe(true);
    expect(state.groundedColliderId).toBe(lowerFloor.id);
  });

  it('lets low-traction ice slide downhill while a default surface holds position', () => {
    const ramp: CharacterPhysicsCollider = {
      id: 'material-test-ramp',
      x: 0,
      y: 100,
      width: 200,
      height: 100,
      slopeDirection: 'rising-right',
    };
    const iceRamp = { ...ramp, id: 'ice-ramp', surfaceMaterial: 'ice' as const };
    const start = {
      ...createCharacterPhysicsState({ x: 100, y: 150 }),
      grounded: true,
      groundedColliderId: ramp.id,
    };
    let defaultState: CharacterPhysicsState = start;
    let iceState: CharacterPhysicsState = { ...start, groundedColliderId: iceRamp.id };
    for (let frame = 0; frame < 30; frame += 1) {
      defaultState = stepCharacterPhysics(defaultState, {}, [ramp], config(), 16.67).state;
      iceState = stepCharacterPhysics(iceState, {}, [iceRamp], config(), 16.67).state;
    }

    expect(defaultState.position.x).toBeCloseTo(100, 2);
    expect(iceState.position.x).toBeLessThan(defaultState.position.x - 8);
    expect(iceState.grounded).toBe(true);
    expect(iceState.groundedColliderId).toBe(iceRamp.id);
    expect(iceState.position.y).toBeGreaterThan(defaultState.position.y);
  });

  it('uses low traction on ice and reduces the target speed on mud', () => {
    const brakingConfig = config({ groundDeceleration: 1200 });
    const iceFloor: CharacterPhysicsCollider = { ...floor, id: 'ice-floor', surfaceMaterial: 'ice' };
    const initialIce = {
      ...createCharacterPhysicsState({ x: 0, y: floor.y }),
      velocity: { x: 120, y: 0 },
      grounded: true,
      groundedColliderId: iceFloor.id,
    };
    let iceState: CharacterPhysicsState = initialIce;
    let defaultState: CharacterPhysicsState = { ...initialIce, groundedColliderId: floor.id };
    for (let frame = 0; frame < 24; frame += 1) {
      iceState = stepCharacterPhysics(iceState, {}, [iceFloor], brakingConfig, 16.67).state;
      defaultState = stepCharacterPhysics(defaultState, {}, [floor], brakingConfig, 16.67).state;
    }
    expect(iceState.velocity.x).toBeGreaterThan(defaultState.velocity.x + 70);

    const mudFloor: CharacterPhysicsCollider = { ...floor, id: 'mud-floor', surfaceMaterial: 'mud' };
    const mudConfig = config({
      walkSpeed: 200,
      groundAcceleration: 100_000,
      airAcceleration: 100_000,
    });
    let mudState: CharacterPhysicsState = {
      ...createCharacterPhysicsState({ x: 0, y: floor.y }),
      grounded: true,
      groundedColliderId: mudFloor.id,
    };
    for (let frame = 0; frame < 24; frame += 1) {
      mudState = stepCharacterPhysics(mudState, { moveX: 1 }, [mudFloor], mudConfig, 16.67).state;
    }
    expect(mudState.velocity.x).toBeCloseTo(110, 2);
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
    expect(physics?.dashSpeed).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.dashSpeed);
    expect(physics?.dashDurationMs).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.dashDurationMs);
    expect(physics?.dashCooldownMs).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.dashCooldownMs);
    expect(physics?.crouchHeight).toBe(DEFAULT_CHARACTER_PHYSICS_CONFIG.crouchHeight);
    expect(preset.stateMachine.parameters.some((parameter) => parameter.name === 'isDashing' && parameter.type === 'boolean')).toBe(true);
    expect(physics?.keyBindings?.jump).toBe('space,w,arrowup');
  });

  it('validates persisted variable-jump tuning values and backward-compatible omissions', () => {
    const persisted = {
      enabled: true,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
    };

    expect(isValidCharacterPhysicsConfig(persisted)).toBe(true);
    expect(isValidCharacterPhysicsConfig({ ...persisted, crouchHeight: 2 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, crouchHeight: persisted.body.height + 1 })).toBe(false);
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
    expect(isValidCharacterPhysicsConfig({
      ...persisted,
      maxStepHeight: 201,
    })).toBe(false);
    expect(isValidCharacterPhysicsConfig({
      ...persisted,
      stepDownDistance: -1,
    })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, dashSpeed: 5001 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, dashDurationMs: 1001 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, dashCooldownMs: -1 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, wallSlideEnabled: 'yes' })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, wallSlideSpeed: 5001 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, wallJumpSpeed: -1 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, wallJumpHorizontalSpeed: 5001 })).toBe(false);
    expect(isValidCharacterPhysicsConfig({ ...persisted, wallJumpControlLockMs: 1001 })).toBe(false);

    const legacy = { ...persisted };
    delete (legacy as Partial<typeof persisted>).crouchHeight;
    delete (legacy as Partial<typeof persisted>).jumpHoldDurationMs;
    delete (legacy as Partial<typeof persisted>).jumpHoldGravityMultiplier;
    delete (legacy as Partial<typeof persisted>).jumpReleaseVelocityMultiplier;
    delete (legacy as Partial<typeof persisted>).wallSlideEnabled;
    delete (legacy as Partial<typeof persisted>).wallSlideSpeed;
    delete (legacy as Partial<typeof persisted>).wallJumpEnabled;
    delete (legacy as Partial<typeof persisted>).wallJumpSpeed;
    delete (legacy as Partial<typeof persisted>).wallJumpHorizontalSpeed;
    delete (legacy as Partial<typeof persisted>).wallJumpControlLockMs;
    expect(isValidCharacterPhysicsConfig(legacy)).toBe(true);
  });

  it('caps downward velocity while sliding against a wall and reports the animation signal', () => {
    const wall: CharacterPhysicsCollider = { id: 'wall-slide', x: 10, y: 0, width: 20, height: 300 };
    const physicsConfig = config({
      body: { width: 20, height: 40 },
      walkSpeed: 0,
      airAcceleration: 0,
      wallSlideEnabled: true,
      wallSlideSpeed: 80,
    });
    const falling = {
      ...createCharacterPhysicsState({ x: 0, y: 100 }),
      velocity: { x: 0, y: 320 },
    };
    const result = stepCharacterPhysics(falling, { moveX: 1 }, [wall], physicsConfig, 16.67);

    expect(result.state.wallContactDirection).toBe(1);
    expect(result.state.velocity.y).toBeLessThanOrEqual(80);
    expect(result.animation.isWallSliding).toBe(true);
  });

  it('wall-jumps away from contact and preserves launch velocity during the control lock', () => {
    const wall: CharacterPhysicsCollider = { id: 'wall-jump', x: 10, y: 0, width: 20, height: 300 };
    const physicsConfig = config({
      body: { width: 20, height: 40 },
      walkSpeed: 240,
      airAcceleration: 100_000,
      wallJumpEnabled: true,
      wallJumpSpeed: 620,
      wallJumpHorizontalSpeed: 420,
      wallJumpControlLockMs: 140,
      coyoteTimeMs: 0,
    });
    const falling = {
      ...createCharacterPhysicsState({ x: 0, y: 100 }),
      velocity: { x: 0, y: 120 },
    };
    const jumped = stepCharacterPhysics(falling, { jumpPressed: true }, [wall], physicsConfig, 16.67);

    expect(jumped.firedTriggers).toContain('jump');
    expect(jumped.state.velocity.x).toBe(-420);
    expect(jumped.state.velocity.y).toBeLessThan(0);
    expect(jumped.state.position.x).toBeLessThan(0);
    expect(jumped.state.facing).toBe(-1);
    expect(jumped.state.wallContactDirection).toBe(0);
    expect(jumped.state.wallJumpControlRemainingMs).toBeGreaterThan(0);
    expect(jumped.animation.isWallSliding).toBe(false);

    const locked = stepCharacterPhysics(jumped.state, { moveX: 1 }, [wall], physicsConfig, 16.67);
    expect(locked.state.velocity.x).toBe(-420);
    expect(locked.state.facing).toBe(-1);
  });

  it('buffers Dash until a fixed step, locks direction, and respects its cooldown', () => {
    const dashConfig = config({ dashSpeed: 600, dashDurationMs: 100, dashCooldownMs: 300 });
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true, groundedColliderId: floor.id };
    const queued = stepCharacterPhysics(initial, { dashPressed: true, moveX: -1 }, [floor], dashConfig, 0);
    expect(queued.firedTriggers).not.toContain('dash');
    expect(queued.state.dashPressPending).toBe(true);
    expect(queued.state.position.x).toBe(initial.position.x);

    const started = stepCharacterPhysics(queued.state, { moveX: -1 }, [floor], dashConfig, 16.67);
    expect(started.firedTriggers).toContain('dash');
    expect(started.state.dashDirection).toBe(-1);
    expect(started.state.position.x).toBeLessThan(initial.position.x);
    expect(started.animation.isDashing).toBe(true);
    expect(started.animation.moveSpeed).toBe(2);

    let recovered = started.state;
    for (let frame = 0; frame < 12 && recovered.dashRemainingMs > 0; frame += 1) {
      recovered = stepCharacterPhysics(recovered, {}, [floor], dashConfig, 16.67).state;
    }
    expect(recovered.dashRemainingMs).toBe(0);
    expect(recovered.dashCooldownRemainingMs).toBeGreaterThan(0);
    const cooldownPress = stepCharacterPhysics(recovered, { dashPressed: true, moveX: 1 }, [floor], dashConfig, 16.67);
    expect(cooldownPress.firedTriggers).not.toContain('dash');
    expect(cooldownPress.state.dashPressPending).toBe(false);
    expect(cooldownPress.animation.isDashing).toBe(false);
  });

  it('stops an active dash at a solid wall without tunneling through it', () => {
    const wall: CharacterPhysicsCollider = { id: 'dash-wall', x: 40, y: 80, width: 30, height: 120 };
    const dashConfig = config({
      body: { width: 20, height: 40 },
      dashSpeed: 1200,
      dashDurationMs: 200,
      dashCooldownMs: 400,
    });
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: floor.id,
    };
    const result = stepCharacterPhysics(initial, { moveX: 1, dashPressed: true }, [floor, wall], dashConfig, 50);
    expect(result.firedTriggers).toContain('dash');
    expect(result.state.position.x).toBeCloseTo(30, 5);
    expect(result.state.velocity.x).toBe(0);
    expect(result.state.dashRemainingMs).toBe(0);
    expect(result.state.dashCooldownRemainingMs).toBeGreaterThan(0);
    expect(result.contacts.some((contact) => contact.colliderId === wall.id && contact.kind === 'wall')).toBe(true);
    expect(result.animation.isDashing).toBe(false);
  });

  it('publishes signed vertical speed and rising/falling locomotion signals', () => {
    const risingState = {
      ...createCharacterPhysicsState({ x: 0, y: 100 }),
      grounded: false,
      velocity: { x: -48, y: -180 },
    };
    const rising = stepCharacterPhysics(risingState, {}, [], config(), 0);
    expect(rising.animation.velocityX).toBe(-48);
    expect(rising.animation.velocityY).toBe(-180);
    expect(rising.animation.isJumping).toBe(true);
    expect(rising.animation.isFalling).toBe(false);

    const fallingState = { ...risingState, velocity: { x: 0, y: 220 } };
    const falling = stepCharacterPhysics(fallingState, {}, [], config(), 0);
    expect(falling.animation.velocityY).toBe(220);
    expect(falling.animation.isJumping).toBe(false);
    expect(falling.animation.isFalling).toBe(true);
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
      isDashing: false,
      isWallSliding: false,
      velocityX: result.state.velocity.x,
      velocityY: result.state.velocity.y,
      isJumping: false,
      isFalling: false,
    });
    expect(stepCharacterPhysics(initial, { moveX: 1, attackPressed: true, dashPressed: true }, [floor], config(), 16.67).firedTriggers)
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

  it('uses measured platform displacement even when the simulation delta is capped', () => {
    const movingPlatform: CharacterPhysicsCollider = {
      id: 'moving-platform-measured-delta',
      x: -100,
      y: 200,
      width: 240,
      height: 12,
      oneWay: true,
      motionDeltaX: 36,
      motionDeltaY: 0,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: movingPlatform.id,
    };

    const result = stepCharacterPhysics(initial, {}, [movingPlatform], config(), 1_000);

    expect(result.droppedTimeMs).toBeGreaterThan(0);
    expect(result.state.position.x).toBeCloseTo(36, 3);
    expect(result.state.position.y).toBeCloseTo(200, 3);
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

  it('inherits horizontal and vertical platform velocity when jumping away from a moving platform', () => {
    const movingPlatform: CharacterPhysicsCollider = {
      id: 'moving-platform-launch',
      x: -100,
      y: 200,
      width: 240,
      height: 12,
      oneWay: true,
      velocityX: 120,
      velocityY: -120,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: movingPlatform.id,
    };

    const result = stepCharacterPhysics(
      initial,
      { jumpPressed: true, jumpHeld: true },
      [movingPlatform],
      config({ groundDeceleration: 0 }),
      16.67,
    );

    expect(result.firedTriggers).toContain('jump');
    expect(result.state.grounded).toBe(false);
    expect(result.state.velocity.x).toBeCloseTo(120, 5);
    expect(result.state.velocity.y).toBeLessThan(-700);
    expect(result.animation.isJumping).toBe(true);
  });

  it('inherits moving platform velocity when walking off its edge', () => {
    const movingPlatform: CharacterPhysicsCollider = {
      id: 'moving-platform-walk-off',
      x: -20,
      y: 200,
      width: 35,
      height: 12,
      oneWay: true,
      velocityX: 120,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      velocity: { x: 1000, y: 0 },
      grounded: true,
      groundedColliderId: movingPlatform.id,
    };

    const result = stepCharacterPhysics(
      initial,
      {},
      [movingPlatform],
      config({ groundDeceleration: 0, airAcceleration: 0, walkSpeed: 0 }),
      50,
    );

    expect(result.state.grounded).toBe(false);
    expect(result.state.velocity.x).toBeCloseTo(1120, 5);
  });

  it('preserves horizontal platform momentum when dropping through a moving one-way surface', () => {
    const movingPlatform: CharacterPhysicsCollider = {
      id: 'moving-one-way-drop-through',
      x: -100,
      y: 200,
      width: 240,
      height: 12,
      oneWay: true,
      velocityX: 160,
      velocityY: 120,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: movingPlatform.id,
    };

    const result = stepCharacterPhysics(
      initial,
      { jumpPressed: true, dropThroughPressed: true },
      [movingPlatform],
      config({ groundDeceleration: 0 }),
      16.67,
    );

    expect(result.firedTriggers).not.toContain('jump');
    expect(result.state.dropThroughColliderId).toBe(movingPlatform.id);
    expect(result.state.dropThroughRemainingMs).toBeGreaterThan(0);
    expect(result.state.velocity.x).toBeCloseTo(160, 5);
    expect(result.state.velocity.y).toBeGreaterThan(120);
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

    const terrainNode = {
      ...node,
      physicsColliderTerrain: [
        { x: 0, y: 1 },
        { x: 0.4, y: 0.65 },
        { x: 1, y: 1 },
      ],
    };
    expect(isDesignNode(terrainNode)).toBe(true);
    expect(isDesignNodeData(terrainNode)).toBe(true);
    expect(isDesignNode({ ...terrainNode, physicsCollider: false })).toBe(false);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderTerrain: [{ x: 0, y: 1 }, { x: 1, y: 2 }] })).toBe(false);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderTerrain: [{ x: 0.1, y: 1 }, { x: 1, y: 1 }] })).toBe(false);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderTerrain: [{ x: 0, y: 1 }, { x: 0, y: 0.5 }, { x: 1, y: 1 }] })).toBe(false);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderSlope: 'rising-left' })).toBe(false);

    const iceTerrainNode = { ...terrainNode, physicsColliderMaterial: 'ice' };
    expect(isDesignNode(iceTerrainNode)).toBe(true);
    expect(isDesignNodeData(iceTerrainNode)).toBe(true);
    expect(isDesignNodeData({ ...iceTerrainNode, physicsCollider: false })).toBe(false);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderMaterial: 'lava' })).toBe(false);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderTerrainMode: 'smooth' })).toBe(true);
    expect(isDesignNodeData({ ...terrainNode, physicsColliderTerrainMode: 'bezier' })).toBe(false);
    expect(isDesignNodeData({ ...node, physicsColliderTerrainMode: 'smooth' })).toBe(false);
  });

  it('produces equivalent fixed-step motion across common frame-rate partitions', () => {
    const rates = [10, 20, 30, 60, 120, 240];
    const simulate = (framesPerSecond: number): CharacterPhysicsState => {
      let state: CharacterPhysicsState = {
        ...createCharacterPhysicsState({ x: 0, y: floor.y }),
        grounded: true,
        groundedColliderId: floor.id,
      };
      const deltaMs = 1_000 / framesPerSecond;
      for (let frame = 0; frame < framesPerSecond; frame += 1) {
        state = stepCharacterPhysics(state, { moveX: 1 }, [floor], config(), deltaMs).state;
      }
      return state;
    };

    const reference = simulate(120);
    for (const rate of rates) {
      const actual = simulate(rate);
      expect(actual.tick, `fixed-step tick count at ${rate} FPS`).toBe(reference.tick);
      expect(actual.position.x, `horizontal position at ${rate} FPS`).toBeCloseTo(reference.position.x, 5);
      expect(actual.position.y, `vertical position at ${rate} FPS`).toBeCloseTo(reference.position.y, 5);
      expect(actual.velocity.x, `horizontal velocity at ${rate} FPS`).toBeCloseTo(reference.velocity.x, 5);
      expect(actual.velocity.y, `vertical velocity at ${rate} FPS`).toBeCloseTo(reference.velocity.y, 5);
      expect(actual.accumulatorMs, `remainder at ${rate} FPS`).toBeCloseTo(reference.accumulatorMs, 5);
      expect(actual.grounded).toBe(true);
    }
  });

  it('drops excessive frame time deterministically instead of running an unbounded catch-up loop', () => {
    const initial = createCharacterPhysicsState({ x: 0, y: 0 });
    const limited = config({ fixedStepMs: 10, maxSubSteps: 4 });
    const result = stepCharacterPhysics(initial, {}, [], limited, 500);

    expect(result.simulatedSteps).toBe(4);
    expect(result.droppedTimeMs).toBe(460);
    expect(result.state.tick).toBe(4);
  });

  it('shrinks the crouch hitbox around the feet and blocks standing under a solid ceiling', () => {
    const ceiling: CharacterPhysicsCollider = {
      id: 'low-solid-ceiling',
      x: -80,
      y: 135,
      width: 160,
      height: 15,
    };
    const physicsConfig = config({
      body: { width: 28, height: 64 },
      crouchHeight: 40,
      gravity: 0,
    });
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: floor.id,
    };

    const crouched = stepCharacterPhysics(initial, { crouch: true }, [floor, ceiling], physicsConfig, 16.67);
    expect(crouched.state.crouching).toBe(true);
    expect(crouched.animation.isCrouching).toBe(true);
    expect(crouched.state.position.y).toBeCloseTo(initial.position.y, 6);
    expect(crouched.state.grounded).toBe(true);

    const stillBlocked = stepCharacterPhysics(crouched.state, {}, [floor, ceiling], physicsConfig, 16.67);
    expect(stillBlocked.state.crouching).toBe(true);
    expect(stillBlocked.animation.isCrouching).toBe(true);
    expect(stillBlocked.state.position.y).toBeCloseTo(initial.position.y, 6);

    const standing = stepCharacterPhysics(stillBlocked.state, {}, [floor], physicsConfig, 16.67);
    expect(standing.state.crouching).toBe(false);
    expect(standing.animation.isCrouching).toBe(false);
    expect(standing.state.position.y).toBeCloseTo(initial.position.y, 6);
  });

  it('does not treat a one-way platform underside as a crouch stand-up obstruction', () => {
    const overheadPlatform: CharacterPhysicsCollider = {
      id: 'one-way-overhead',
      x: -80,
      y: 135,
      width: 160,
      height: 15,
      oneWay: true,
    };
    const physicsConfig = config({
      body: { width: 28, height: 64 },
      crouchHeight: 40,
      gravity: 0,
    });
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: floor.id,
    };

    const crouched = stepCharacterPhysics(initial, { crouch: true }, [floor, overheadPlatform], physicsConfig, 16.67);
    expect(crouched.state.crouching).toBe(true);
    const standing = stepCharacterPhysics(crouched.state, {}, [floor, overheadPlatform], physicsConfig, 16.67);
    expect(standing.state.crouching).toBe(false);
    expect(standing.state.position.y).toBeCloseTo(initial.position.y, 6);
  });

  it('tracks sensor enter/stay/exit without treating the sensor volume as a solid collider', () => {
    const sensor: CharacterPhysicsCollider = {
      id: 'checkpoint-zone',
      x: 0,
      y: 0,
      width: 20,
      height: 200,
      sensor: true,
    };
    const physicsConfig = config({
      gravity: 0,
      walkSpeed: 2_000,
      groundAcceleration: 0,
      airAcceleration: 0,
      groundDeceleration: 0,
      fixedStepMs: 10,
      maxSubSteps: 1,
    });
    const initial = {
      ...createCharacterPhysicsState({ x: -30, y: 100 }),
      velocity: { x: 2_000, y: 0 },
    };

    const entered = stepCharacterPhysics(initial, { moveX: 1 }, [sensor], physicsConfig, 10);
    expect(entered.state.position.x).toBeCloseTo(-10, 6);
    expect(entered.state.overlappingSensorIds).toEqual(['checkpoint-zone']);
    expect(entered.sensorEvents.enteredSensorIds).toEqual(['checkpoint-zone']);
    expect(entered.sensorEvents.exitedSensorIds).toEqual([]);
    expect(entered.contacts).toEqual([]);

    const stayed = stepCharacterPhysics(
      { ...entered.state, velocity: { x: 0, y: 0 } },
      {},
      [sensor],
      physicsConfig,
      10,
    );
    expect(stayed.state.overlappingSensorIds).toEqual(['checkpoint-zone']);
    expect(stayed.sensorEvents.enteredSensorIds).toEqual([]);
    expect(stayed.sensorEvents.exitedSensorIds).toEqual([]);

    const exited = stepCharacterPhysics(
      { ...stayed.state, velocity: { x: 5_000, y: 0 } },
      { moveX: 1 },
      [sensor],
      physicsConfig,
      10,
    );
    expect(exited.state.position.x).toBeGreaterThan(20 + physicsConfig.body.width / 2);
    expect(exited.state.overlappingSensorIds).toEqual([]);
    expect(exited.sensorEvents.enteredSensorIds).toEqual([]);
    expect(exited.sensorEvents.exitedSensorIds).toEqual(['checkpoint-zone']);
  });


  it('consumes external root motion once without changing controller velocity', () => {
    const velocity = { x: 37, y: -19 };
    const initial = {
      ...createCharacterPhysicsState({ x: 10, y: 100 }),
      velocity,
    };
    const requested = { x: 26, y: -12 };
    const result = stepCharacterPhysics(
      initial,
      { rootMotionDelta: requested },
      [],
      config({ gravity: 0 }),
      0,
    );

    expect(result.simulatedSteps).toBe(0);
    expect(result.state.position).toEqual({ x: 36, y: 88 });
    expect(result.state.velocity).toEqual(velocity);
    expect(result.rootMotion).toEqual({
      requested,
      applied: requested,
      blocked: { x: 0, y: 0 },
      supportAdjustment: { x: 0, y: 0 },
    });
  });

  it('reports wall-blocked root motion separately from physical velocity', () => {
    const wall: CharacterPhysicsCollider = {
      id: 'root-motion-wall',
      x: 20,
      y: 0,
      width: 20,
      height: 200,
    };
    const velocity = { x: 125, y: -8 };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 100 }),
      velocity,
    };
    const result = stepCharacterPhysics(
      initial,
      { rootMotionDelta: { x: 30, y: 0 } },
      [wall],
      config({ gravity: 0 }),
      0,
    );

    expect(result.state.position.x).toBe(6);
    expect(result.state.velocity).toEqual(velocity);
    expect(result.rootMotion.requested).toEqual({ x: 30, y: 0 });
    expect(result.rootMotion.applied).toEqual({ x: 6, y: 0 });
    expect(result.rootMotion.blocked).toEqual({ x: 24, y: 0 });
  });

  it('reports ceiling-blocked vertical root motion without changing jump velocity', () => {
    const ceiling: CharacterPhysicsCollider = {
      id: 'root-motion-ceiling',
      x: -100,
      y: 80,
      width: 200,
      height: 40,
    };
    const velocity = { x: 0, y: -75 };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      velocity,
    };
    const result = stepCharacterPhysics(
      initial,
      { rootMotionDelta: { x: 0, y: -40 } },
      [ceiling],
      config({ gravity: 0 }),
      0,
    );

    expect(result.state.position.y).toBe(184);
    expect(result.state.velocity).toEqual(velocity);
    expect(result.rootMotion.applied).toEqual({ x: 0, y: -16 });
    expect(result.rootMotion.blocked).toEqual({ x: 0, y: -24 });
  });


  it('reports root-motion displacement accepted while stepping onto a low platform', () => {
    const lowStep: CharacterPhysicsCollider = {
      id: 'root-motion-low-step',
      x: 20,
      y: 185,
      width: 20,
      height: 15,
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 0, y: 200 }),
      grounded: true,
      groundedColliderId: floor.id,
    };
    const result = stepCharacterPhysics(
      initial,
      { rootMotionDelta: { x: 30, y: 0 } },
      [floor, lowStep],
      config({ gravity: 0 }),
      0,
    );

    expect(result.state.position).toEqual({ x: 30, y: 185 });
    expect(result.rootMotion.applied).toEqual({ x: 30, y: 0 });
    expect(result.rootMotion.blocked).toEqual({ x: 0, y: 0 });
    expect(result.rootMotion.supportAdjustment).toEqual({ x: 0, y: -15 });
    expect(result.state.grounded).toBe(true);
  });

  it('reports terrain-follow correction separately from requested root displacement', () => {
    const ramp: CharacterPhysicsCollider = {
      id: 'root-motion-ramp',
      x: 0,
      y: 100,
      width: 100,
      height: 100,
      slopeDirection: 'rising-right',
    };
    const initial = {
      ...createCharacterPhysicsState({ x: 20, y: 180 }),
      grounded: true,
      groundedColliderId: ramp.id,
    };
    const result = stepCharacterPhysics(
      initial,
      { rootMotionDelta: { x: 10, y: 0 } },
      [ramp],
      config({ gravity: 0 }),
      0,
    );

    expect(result.state.position).toEqual({ x: 30, y: 170 });
    expect(result.rootMotion.applied).toEqual({ x: 10, y: 0 });
    expect(result.rootMotion.blocked).toEqual({ x: 0, y: 0 });
    expect(result.rootMotion.supportAdjustment).toEqual({ x: 0, y: -10 });
    expect(result.state.grounded).toBe(true);
  });

  it('keeps the live facade and serializable physics kernel behavior identical for root motion', () => {
    const input = { rootMotionDelta: { x: 18, y: -7 } };
    const initial = {
      ...createCharacterPhysicsState({ x: 5, y: 80 }),
      velocity: { x: 12, y: 4 },
    };
    const physicsConfig = config({ gravity: 0 });
    const live = stepCharacterPhysics(initial, input, [], physicsConfig, 0);
    const serializedKernel = createCharacterPhysicsKernel();
    const generated = serializedKernel.step(initial, input, [], physicsConfig, 0);

    expect(generated).toEqual(live);
  });

  it('emits exit events when a sensor is removed or disabled between frames', () => {
    const state = {
      ...createCharacterPhysicsState({ x: 0, y: 100 }),
      overlappingSensorIds: ['removed-sensor'],
    };
    const result = stepCharacterPhysics(state, {}, [], config({ gravity: 0 }), 16.67);
    expect(result.state.overlappingSensorIds).toEqual([]);
    expect(result.sensorEvents.exitedSensorIds).toEqual(['removed-sensor']);
  });
});
