import { describe, expect, it } from 'vitest';
import type { RigDefinition } from '../src/core/document/types';
import { createSecondaryMotionState, stepSecondaryMotion } from '../src/engines/character';

function makeRig(): RigDefinition {
  return {
    id: 'rig-spring',
    name: 'Spring Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
        joint: { type: 'fixed' },
        capabilities: {},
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
}

describe('secondary motion spring kernel', () => {
  it('smoothly follows animated targets without mutating the rig or input poses', () => {
    const rig = makeRig();
    const originalTarget = { hair: { rotationDeg: 0 } };
    const initialized = stepSecondaryMotion(rig, originalTarget, createSecondaryMotionState(), 0);
    const moved = stepSecondaryMotion(
      rig,
      { hair: { rotationDeg: 42 } },
      initialized.state,
      16.667,
    );

    expect(moved.simulatedSteps).toBeGreaterThan(0);
    expect(moved.poses.hair.rotationDeg).toBeGreaterThan(0);
    expect(moved.poses.hair.rotationDeg).toBeLessThan(42);
    expect(originalTarget.hair.rotationDeg).toBe(0);
    expect(rig.bones[1].capabilities.elasticSpring).toBe(true);
  });

  it('adds inertial body-follow offsets from root velocity and acceleration', () => {
    const rig = makeRig();
    const initialized = stepSecondaryMotion(rig, { hair: { rotationDeg: 0 } }, createSecondaryMotionState(), 0);
    const result = stepSecondaryMotion(
      rig,
      { hair: { rotationDeg: 0 } },
      initialized.state,
      16.667,
      {},
      { rootVelocityX: 120, rootVelocityY: 0, rootAccelerationX: 1000, rootAccelerationY: 0 },
    );

    expect(result.poses.hair.translateX).toBeLessThan(0);
    expect(result.poses.hair.rotationDeg).toBeLessThan(0);
  });

  it('keeps per-bone spring state independent and converges toward a stable target', () => {
    const rig = makeRig();
    let state = createSecondaryMotionState();
    let result = stepSecondaryMotion(rig, { hair: { rotationDeg: 0 } }, state, 0);
    state = result.state;
    for (let i = 0; i < 90; i += 1) {
      result = stepSecondaryMotion(rig, { hair: { rotationDeg: 20 } }, state, 16.667);
      state = result.state;
    }
    expect(result.poses.hair.rotationDeg).toBeCloseTo(20, 0);
    expect(Object.keys(state.bones)).toEqual(['hair']);
  });
});
