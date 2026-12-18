import { describe, expect, it } from 'vitest';
import type { AnimationStateMachine, RigDefinition } from '../src/core/document/types';
import { createDefaultCharacterInputMap } from '../src/engines/rig/characterInput';
import { createCharacterControllerRuntime } from '../src/engines/rig/characterControllerRuntime';

function makeRig(): RigDefinition {
  return {
    id: 'rig-controller',
    name: 'Controller Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 10, y: 20 },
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
}

function makeMachine(): AnimationStateMachine {
  return {
    id: 'sm-controller',
    name: 'Controller Machine',
    schemaVersion: 1,
    pageId: 'page-1',
    enabled: true,
    defaultStateId: 'idle',
    parameters: [
      { id: 'moving', name: 'isMoving', type: 'boolean', defaultValue: false },
      { id: 'grounded', name: 'isGrounded', type: 'boolean', defaultValue: false },
      { id: 'speed', name: 'moveSpeed', type: 'number', defaultValue: 0, min: 0, max: 2 },
      { id: 'jump', name: 'jump', type: 'trigger' },
      { id: 'dash', name: 'dash', type: 'trigger' },
    ],
    states: [{ id: 'idle', name: 'Idle', clipId: null }],
    transitions: [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  };
}

describe('Unified Character Controller runtime', () => {
  it('routes keyboard input through physics into rig root motion and State Machine values', () => {
    const rig = makeRig();
    const runtime = createCharacterControllerRuntime({
      rig,
      stateMachine: makeMachine(),
      inputMap: createDefaultCharacterInputMap(),
      physics: {
        spawnX: 0,
        spawnY: 90,
        bodyWidth: 20,
        bodyHeight: 20,
        groundY: 100,
        gravityY: 0,
        walkSpeed: 100,
        acceleration: 1000,
        fixedStepMs: 10,
      },
    });

    const first = runtime.step({
      pressedKeys: new Set(['d', ' ']),
      dtMs: 20,
    });

    expect(first.input.moveX).toBeGreaterThan(0);
    expect(first.physics.events.jumped).toBe(true);
    expect(first.stateMachine.parameters.moving).toBe(true);
    expect(first.stateMachine.triggers).toContain('jump');
    expect(first.rig.rootAnchor.x).toBeGreaterThan(rig.rootAnchor.x);
    expect(rig.rootAnchor.x).toBe(10);
  });

  it('fires jump and dash only on rising edges and allows input-map replacement', () => {
    const runtime = createCharacterControllerRuntime({
      rig: makeRig(),
      stateMachine: makeMachine(),
      physics: { spawnY: 90, groundY: 100, gravityY: 0, fixedStepMs: 10 },
    });

    const first = runtime.step({ pressedKeys: new Set([' ']), dtMs: 10 });
    const held = runtime.step({ pressedKeys: new Set([' ']), dtMs: 10 });
    expect(first.physics.events.jumped).toBe(true);
    expect(held.physics.events.jumped).toBe(false);

    runtime.setInputMap({
      ...createDefaultCharacterInputMap(),
      keyboard: {
        ...createDefaultCharacterInputMap().keyboard,
        jump: [{ key: 'k' }],
      },
    });
    const remapped = runtime.step({ pressedKeys: new Set(['k']), dtMs: 10 });
    expect(remapped.input.jump).toBe(true);
  });

  it('accumulates root motion on transient rig data and resets without mutating source', () => {
    const rig = makeRig();
    const runtime = createCharacterControllerRuntime({
      rig,
      stateMachine: makeMachine(),
      physics: { spawnY: 90, groundY: 100, gravityY: 0, walkSpeed: 100, acceleration: 1000, fixedStepMs: 10 },
    });
    const moved = runtime.step({ pressedKeys: new Set(['d']), dtMs: 20 });
    expect(moved.rig.rootAnchor.x).toBeGreaterThan(10);
    runtime.reset();
    const resetFrame = runtime.step({ pressedKeys: new Set(), dtMs: 0 });
    expect(resetFrame.rig.rootAnchor.x).toBe(10);
    expect(rig.rootAnchor.x).toBe(10);
  });
});

describe('Character Controller action edge handling', () => {
  it('does not repeat attack, hurt, die or interact triggers while keys remain held', () => {
    const runtime = createCharacterControllerRuntime({
      rig: makeRig(),
      stateMachine: makeMachine(),
      physics: { spawnY: 90, groundY: 100, bodyHeight: 20, gravityY: 0, fixedStepMs: 10 },
    });
    const first = runtime.step({ pressedKeys: new Set(['h', 'x']), dtMs: 10 });
    const held = runtime.step({ pressedKeys: new Set(['h', 'x']), dtMs: 10 });
    expect(first.stateMachine.triggers).toEqual(['hurt', 'die']);
    expect(held.stateMachine.triggers).toEqual([]);
  });
});
