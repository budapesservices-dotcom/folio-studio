import { describe, expect, it } from 'vitest';
import type { AnimationClip, RigDefinition } from '../src/core/document/types';
import { bakeSecondaryMotionIntoClip } from '../src/engines/animation/secondaryMotionBaker';

const timestamp = '2026-12-19T00:00:00.000Z';

function makeRig(): RigDefinition {
  return {
    id: 'rig-bake',
    name: 'Bake Rig',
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
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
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
        { id: 'root-start', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
        { id: 'root-end', timeMs: 100, pose: { rotationDeg: 60 }, easing: 'linear' },
      ],
    }],
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

describe('Canonical secondary-motion clip baking', () => {
  it('creates spring tracks for animated spring bones even without authored tracks', () => {
    const rig = makeRig();
    const clip = makeClip();
    const snapshot = JSON.parse(JSON.stringify(clip)) as AnimationClip;

    const result = bakeSecondaryMotionIntoClip(clip, [rig], {
      frameStepMs: 10,
      warmupLoopCount: 0,
    });

    expect(result.changed).toBe(true);
    expect(result.bakedTrackCount).toBe(1);
    expect(result.sampledFrameCount).toBe(11);
    expect(result.clip.boneTracks).toHaveLength(2);
    const springTrack = result.clip.boneTracks?.find((track) => track.boneId === 'hair-tip');
    expect(springTrack?.keyframes).toHaveLength(11);
    expect(springTrack?.keyframes[0].pose.rotationDeg ?? 0).toBe(0);
    expect(springTrack?.keyframes[1].pose.rotationDeg ?? 0).toBeLessThan(0);
    expect(clip).toEqual(snapshot);
    expect(rig.bones[1].capabilities.elasticSpring).toBe(true);
  });

  it('replaces an authored spring track in place and preserves unrelated tracks', () => {
    const rig = makeRig();
    const clip = makeClip();
    const originalRootTrack = clip.boneTracks?.[0];
    if (!originalRootTrack) throw new Error('Missing root fixture track.');
    const springTrack = {
      id: 'track-hair',
      rigId: rig.id,
      boneId: 'hair-tip',
      keyframes: [
        { id: 'hair-start', timeMs: 0, pose: { rotationDeg: 20 }, easing: 'linear' as const },
        { id: 'hair-end', timeMs: 100, pose: { rotationDeg: 20 }, easing: 'linear' as const },
      ],
    };
    const withExisting: AnimationClip = {
      ...clip,
      boneTracks: [originalRootTrack, springTrack],
    };

    const result = bakeSecondaryMotionIntoClip(withExisting, [rig], {
      frameStepMs: 10,
      warmupLoopCount: 0,
    });

    expect(result.bakedTrackCount).toBe(1);
    expect(result.clip.boneTracks).toHaveLength(2);
    expect(result.clip.boneTracks?.[0]).toBe(originalRootTrack);
    expect(result.clip.boneTracks?.[1].id).toBe('track-hair');
    expect(result.clip.boneTracks?.[1].keyframes[1].pose.rotationDeg).toBeLessThan(20);
  });

  it('warms up looping clips before recording the final loop', () => {
    const result = bakeSecondaryMotionIntoClip(makeClip(true), [makeRig()], {
      frameStepMs: 20,
      warmupLoopCount: 1,
    });

    expect(result.warmupLoopCount).toBe(1);
    expect(result.sampledFrameCount).toBe(12);
    expect(result.clip.boneTracks?.find((track) => track.boneId === 'hair-tip')?.keyframes)
      .toHaveLength(6);
  });

  it('keeps the original clip when no spring-capable bone exists in an animated rig', () => {
    const clip = makeClip();
    const rig = makeRig();
    const noSpringRig: RigDefinition = {
      ...rig,
      bones: rig.bones.map((bone) => ({
        ...bone,
        capabilities: { ...bone.capabilities, elasticSpring: false },
      })),
    };
    const result = bakeSecondaryMotionIntoClip(clip, [noSpringRig]);

    expect(result.changed).toBe(false);
    expect(result.clip).toBe(clip);
    expect(result.bakedTrackCount).toBe(0);
    expect(result.sampledFrameCount).toBe(0);
  });

  it('rejects invalid durations, unsafe time steps, and accidental frame explosions', () => {
    const clip = makeClip();
    expect(() => bakeSecondaryMotionIntoClip({ ...clip, durationMs: 0 }, [makeRig()])).toThrow(/duration/);
    expect(() => bakeSecondaryMotionIntoClip(clip, [makeRig()], { frameStepMs: 100 })).toThrow(/substep/);
    expect(() => bakeSecondaryMotionIntoClip(clip, [makeRig()], {
      frameStepMs: 1,
      warmupLoopCount: 1,
      maxFrames: 3,
    })).toThrow(/maxFrames/);
    expect(() => bakeSecondaryMotionIntoClip(clip, [makeRig()], { maxFrames: 1 })).toThrow(/maxFrames/);
  });
});
