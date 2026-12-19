import { describe, expect, it } from 'vitest';
import type { AnimationClip, AnimationStateMachine, RigDefinition } from '../src/core/document/types';
import { createEmptyDocument } from '../src/core/document/factory';
import {
  createStateMachineRuntimeState,
  evaluateStateMachineOnDocument,
} from '../src/engines/animation';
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

  it('steps spring motion inside the canonical State Machine evaluator and returns transient state', () => {
    const clip: AnimationClip = {
      id: 'secondary-motion-turn',
      name: 'Secondary Motion Turn',
      pageId: 'page-secondary-motion',
      durationMs: 1000,
      loop: true,
      autoplay: false,
      tracks: [],
      boneTracks: [{
        id: 'secondary-motion-root-track',
        rigId: rig.id,
        boneId: 'root',
        keyframes: [
          { id: 'secondary-motion-start', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
          { id: 'secondary-motion-end', timeMs: 1000, pose: { rotationDeg: 90 }, easing: 'linear' },
        ],
      }],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const machine: AnimationStateMachine = {
      id: 'secondary-motion-machine',
      name: 'Secondary Motion Machine',
      schemaVersion: 1,
      pageId: 'page-secondary-motion',
      enabled: true,
      defaultStateId: 'turn-state',
      parameters: [],
      states: [{ id: 'turn-state', name: 'Turn', clipId: clip.id, playbackMode: 'loop' }],
      transitions: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const document = {
      ...createEmptyDocument('Secondary Motion Evaluation'),
      id: 'secondary-motion-document',
      nodes: [],
      rigs: [rig],
    };

    const first = evaluateStateMachineOnDocument(
      document,
      [clip],
      machine,
      createStateMachineRuntimeState(machine),
      16.67,
    );
    const second = evaluateStateMachineOnDocument(
      document,
      [clip],
      machine,
      first.nextState,
      16.67,
      undefined,
      { secondaryMotionState: first.secondaryMotionState },
    );

    expect(first.secondaryMotionState).toBeDefined();
    expect(second.secondaryMotionState).toBeDefined();
    expect(second.blendedBonePoses[rig.id]['hair-tip']?.rotationDeg).toBeLessThan(0);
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
