import { describe, expect, it } from 'vitest';
import type { RigDefinition } from '../src/core/document/types';
import { stepRigSecondaryMotion } from '../src/engines/animation/secondaryMotion';

const rig: RigDefinition = {
  id: 'secondary-runtime-rig',
  name: 'Secondary Runtime Rig',
  schemaVersion: 1,
  rootBoneId: 'root',
  rootAnchor: { x: 0, y: 0 },
  bones: [
    {
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 60 },
      joint: { type: 'hinge' },
      capabilities: {},
    },
    {
      id: 'hair-tip',
      name: 'Hair Tip',
      parentBoneId: 'root',
      attachRatio: 1,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
      joint: { type: 'hinge' },
      capabilities: { elasticSpring: true },
      secondaryMotion: {
        stiffness: 120,
        damping: 12,
        inertiaSeconds: 0.2,
        linearInertiaSeconds: 0.06,
        maxAngleDeg: 45,
      },
    },
  ],
  bindings: [],
};

describe('State Machine secondary-motion bridge', () => {
  it('applies spring follow-through to canonical rig poses without mutating the source pose map', () => {
    const initialPoses = { [rig.id]: { root: { rotationDeg: 0 } } };
    const initialized = stepRigSecondaryMotion([rig], initialPoses, undefined, 16.67);
    const movingPoses = { [rig.id]: { root: { rotationDeg: 60 } } };
    const stepped = stepRigSecondaryMotion([rig], movingPoses, initialized.state, 16.67);

    expect(stepped.posesByRigId[rig.id]['hair-tip']?.rotationDeg).toBeLessThan(0);
    expect(movingPoses[rig.id].root.rotationDeg).toBe(60);
    expect(initialized.state.bones['secondary-runtime-rig::hair-tip']).toBeDefined();
    expect(stepped.state.bones['secondary-runtime-rig::hair-tip'].angularVelocityDegPerSecond).toBeLessThan(0);
  });

  it('resets stale spring velocity when the rig capability is disabled', () => {
    const poses = { [rig.id]: { root: { rotationDeg: 60 } } };
    const active = stepRigSecondaryMotion([rig], poses, undefined, 16.67);
    const disabledRig: RigDefinition = {
      ...rig,
      bones: rig.bones.map((bone) => bone.id === 'hair-tip'
        ? { ...bone, capabilities: { ...bone.capabilities, elasticSpring: false } }
        : bone),
    };
    const disabled = stepRigSecondaryMotion([disabledRig], poses, active.state, 16.67);

    expect(disabled.state.bones).toEqual({});
    expect(disabled.posesByRigId).toBe(poses);
  });
});
