import { describe, expect, it } from 'vitest';
import type { AnimationClip, RigDefinition } from '../src/core/document/types';
import { bakeSecondaryMotionIntoClip } from '../src/engines/animation/secondaryMotionBaker';

function makeRig(): RigDefinition {
  return {
    id: 'rig-bake',
    name: 'Bake Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
      joint: { type: 'hinge' },
      capabilities: { elasticSpring: true },
      spring: { stiffness: 140, damping: 18 },
    }],
    bindings: [],
  };
}

function makeClip(loop = false): AnimationClip {
  return {
    id: 'clip-bake',
    name: 'Spring Bake',
    pageId: 'page-1',
    durationMs: 100,
    loop,
    autoplay: false,
    tracks: [],
    boneTracks: [{
      id: 'track-root',
      rigId: 'rig-bake',
      boneId: 'root',
      keyframes: [
        { id: 'start', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
        { id: 'end', timeMs: 100, pose: { rotationDeg: 60 }, easing: 'linear' },
      ],
    }],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  };
}

describe('Secondary motion offline clip baking', () => {
  it('bakes spring simulation into standard bone tracks without mutating inputs', () => {
    const rig = makeRig();
    const clip = makeClip();
    const sourceSnapshot = JSON.parse(JSON.stringify(clip));
    const result = bakeSecondaryMotionIntoClip(clip, [rig], { frameStepMs: 10, fixedStepMs: 5 });

    expect(result.changed).toBe(true);
    expect(result.bakedTrackCount).toBe(1);
    expect(result.clip.boneTracks?.[0].keyframes.length).toBe(11);
    expect(result.clip.boneTracks?.[0].keyframes[0].pose.rotationDeg).toBe(0);
    expect(result.clip.boneTracks?.[0].keyframes[1].pose.rotationDeg).toBeLessThan(60);
    expect(result.clip.boneTracks?.[0].keyframes.at(-1)?.timeMs).toBe(100);
    expect(clip).toEqual(sourceSnapshot);
    expect(rig.bones[0].capabilities.elasticSpring).toBe(true);
  });

  it('warms up looping clips before recording the final loop', () => {
    const result = bakeSecondaryMotionIntoClip(makeClip(true), [makeRig()], {
      frameStepMs: 20,
      fixedStepMs: 5,
      warmupLoopCount: 1,
    });
    expect(result.warmupLoopCount).toBe(1);
    expect(result.sampledFrameCount).toBe(12);
    expect(result.clip.boneTracks?.[0].keyframes).toHaveLength(6);
  });

  it('preserves the original clip when no spring-capable track exists', () => {
    const rig = { ...makeRig(), bones: [{ ...makeRig().bones[0], capabilities: {} }] };
    const clip = makeClip();
    const result = bakeSecondaryMotionIntoClip(clip, [rig]);
    expect(result.changed).toBe(false);
    expect(result.clip).toBe(clip);
    expect(result.bakedTrackCount).toBe(0);
  });

  it('rejects invalid durations and protects against accidental frame explosions', () => {
    expect(() => bakeSecondaryMotionIntoClip({ ...makeClip(), durationMs: 0 }, [makeRig()])).toThrow();
    expect(() => bakeSecondaryMotionIntoClip(makeClip(), [makeRig()], {
      frameStepMs: 1,
      maxFrames: 3,
    })).toThrow(/maxFrames/);
  });
});
