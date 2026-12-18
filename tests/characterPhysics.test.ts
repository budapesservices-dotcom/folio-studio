import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  getCharacterPhysicsRootAnchorOffset,
  stepCharacterPhysics,
} from '../src/engines/physics';
import type { CharacterPhysicsConfig, CharacterPhysicsCollider } from '../src/engines/physics';
import { evaluateDocumentRigsFk } from '../src/engines/rig';
import { createInitialProject } from '../src/core/document/factory';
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

  it('buffers jump input and applies upward velocity while preserving the grounded contract', () => {
    const initial = { ...createCharacterPhysicsState({ x: 0, y: 200 }), grounded: true };
    const result = stepCharacterPhysics(initial, { jumpPressed: true }, [floor], config(), 16.67);

    expect(result.firedTriggers).toContain('jump');
    expect(result.state.grounded).toBe(false);
    expect(result.state.velocity.y).toBeLessThan(0);
    expect(result.state.position.y).toBeLessThan(200);
    expect(result.animation.grounded).toBe(false);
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

  it('drops excessive frame time deterministically instead of running an unbounded catch-up loop', () => {
    const initial = createCharacterPhysicsState({ x: 0, y: 0 });
    const limited = config({ fixedStepMs: 10, maxSubSteps: 4 });
    const result = stepCharacterPhysics(initial, {}, [], limited, 500);

    expect(result.simulatedSteps).toBe(4);
    expect(result.droppedTimeMs).toBe(460);
    expect(result.state.tick).toBe(4);
  });
});
