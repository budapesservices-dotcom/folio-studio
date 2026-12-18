import { describe, expect, it } from 'vitest';
import type { AnimationClip, RigBone, RigDefinition } from '../src/core/document/types';
import { createAnimationClip, evaluateClipAtTime } from '../src/engines/animation/evaluator';
import { evaluateClipBonePosesAtTime } from '../src/engines/animation/boneAnimation';
import { bakeNativeCharacterFramesIntoClip } from '../src/engines/animation/characterBaking';
import {
  createNativeCharacterRuntimeState,
  stepNativeCharacterRuntime,
} from '../src/engines/rig/nativeCharacterRuntime';

function makeBone(
  id: string,
  parentBoneId: string | null,
  joint: RigBone['joint']['type'],
): RigBone {
  return {
    id,
    name: id === 'jaw' ? 'Jaw' : id === 'root' ? 'Root' : 'Hair Tip',
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
    joint: { type: joint, limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
    capabilities: id === 'hair' ? { elasticSpring: true } : {},
  };
}

function makeRig(): RigDefinition {
  return {
    id: 'rig-bake',
    name: 'Baked Character',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      makeBone('root', null, 'fixed'),
      makeBone('jaw', 'root', 'hinge'),
      makeBone('hair', 'root', 'hinge'),
    ],
    bindings: [],
  };
}

function makeClip(): AnimationClip {
  return createAnimationClip({
    id: 'clip-character-bake',
    name: 'Baked Character',
    pageId: 'page-character-bake',
    durationMs: 1000,
    loop: false,
    autoplay: false,
  });
}

describe('Native character runtime animation baking', () => {
  it('bakes procedural bone pose and physics root movement into standard clip tracks', () => {
    const rig = makeRig();
    const initial = createNativeCharacterRuntimeState({
      x: 10,
      y: 20,
      width: 20,
      height: 20,
    });
    const options = {
      physics: { gravity: 0, fixedStepMs: 10, maxSubSteps: 4 },
      secondaryMotion: { fixedStepMs: 10, maxSubSteps: 4 },
    };
    const first = stepNativeCharacterRuntime(
      rig,
      initial,
      {
        deltaMs: 10,
        animationPoses: { jaw: { rotationDeg: 4 } },
        facialControls: { jawOpen: 0.5 },
      },
      options,
    );
    const second = stepNativeCharacterRuntime(
      rig,
      first.state,
      {
        deltaMs: 20,
        rootMotionDelta: { x: 10, y: 6 },
        animationPoses: { jaw: { rotationDeg: 5 } },
        facialControls: { jawOpen: 0.8 },
      },
      options,
    );

    const baked = bakeNativeCharacterFramesIntoClip(
      makeClip(),
      rig,
      [
        { timeMs: 0, result: first },
        { timeMs: 100, result: second },
      ],
      { rootNodeId: 'character-root' },
    );

    expect(baked.boneTracks?.some((track) => track.rigId === rig.id && track.boneId === 'jaw')).toBe(true);
    expect(baked.tracks.filter((track) => track.targetNodeId === 'character-root').map((track) => track.property))
      .toEqual(expect.arrayContaining(['x', 'y']));

    const boneAtStart = evaluateClipBonePosesAtTime(baked, 0, { exactTime: true });
    const boneAtEnd = evaluateClipBonePosesAtTime(baked, 100, { exactTime: true });
    expect(boneAtStart[rig.id].jaw.rotationDeg).toBeCloseTo(18, 5);
    expect(boneAtEnd[rig.id].jaw.rotationDeg).toBeCloseTo(27.4, 5);

    const nodeAtEnd = evaluateClipAtTime(baked, 100);
    expect(nodeAtEnd['character-root'].x).toBeCloseTo(second.state.physics.x, 5);
    expect(nodeAtEnd['character-root'].y).toBeCloseTo(second.state.physics.y, 5);
  });

  it('clamps, sorts, and resolves duplicate timestamps deterministically', () => {
    const rig = makeRig();
    const initial = createNativeCharacterRuntimeState({ width: 20, height: 20 });
    const result = stepNativeCharacterRuntime(rig, initial, { deltaMs: 10 }, {
      physics: { gravity: 0, fixedStepMs: 10 },
    });
    const clip = makeClip();
    const baked = bakeNativeCharacterFramesIntoClip(clip, rig, [
      { timeMs: 1100, result },
      { timeMs: 50, result },
      { timeMs: 50.2, result: { ...result, state: { ...result.state, physics: { ...result.state.physics, x: 25 } } } },
    ], { rootNodeId: 'root-node' });

    const rootX = baked.tracks.find((track) => track.targetNodeId === 'root-node' && track.property === 'x');
    expect(rootX?.keyframes.map((keyframe) => keyframe.timeMs)).toEqual([50, 1000]);
    expect(rootX?.keyframes[0].value).toBe(25);
  });

  it('returns the original clip for an empty frame list', () => {
    const clip = makeClip();
    expect(bakeNativeCharacterFramesIntoClip(clip, makeRig(), [])).toBe(clip);
  });
});
