import { describe, expect, it } from 'vitest';
import type { RigDefinition } from '../src/core/document/types';
import {
  createCharacterRuntimeState,
  stepCharacterRuntimeFrame,
} from '../src/engines/character';

const rig: RigDefinition = {
  id: 'runtime-rig',
  name: 'Runtime Rig',
  schemaVersion: 1,
  rootBoneId: 'root',
  rootAnchor: { x: 10, y: 172 },
  bones: [
    {
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
      joint: { type: 'fixed' },
      capabilities: { characterRoot: true },
    },
    {
      id: 'hair',
      name: 'Hair',
      parentBoneId: 'root',
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 24 },
      joint: { type: 'hinge' },
      capabilities: { elasticSpring: true },
    },
  ],
  bindings: [],
};

describe('Character Runtime frame orchestration', () => {
  it('composes keyboard actions, physics, root motion and secondary motion in one frame', () => {
    const state = createCharacterRuntimeState(rig);
    const result = stepCharacterRuntimeFrame({
      rig,
      state,
      dtMs: 16.667,
      world: {
        gravityY: 1800,
        colliders: [{ id: 'floor', x: -100, y: 172, width: 300, height: 20 }],
      },
      input: {
        keyboard: new Set(['d', ' ', 'h', 'x']),
      },
      basePoses: { hair: { rotationDeg: 10 } },
    });

    expect(result.physics.contacts.grounded).toBe(false);
    expect(result.rootMotionDelta.x).toBeGreaterThan(0);
    expect(result.stateMachineParameters.grounded).toBe(false);
    expect(result.stateMachineTriggers).toEqual(['jump', 'hurt', 'die']);
    expect(result.nextState.physics.x).toBeGreaterThan(state.physics.x);
    expect(result.nextState.secondaryMotion.bones.hair).toBeDefined();
  });
});
