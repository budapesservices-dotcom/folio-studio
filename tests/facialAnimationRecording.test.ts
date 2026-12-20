import { describe, expect, it } from 'vitest';
import type { AnimationClip, RigDefinition } from '../src/core/document/types';
import { recordFacialPoseKeyframesInClip } from '../src/engines/animation/facialAnimationRecording';

const NOW = '2026-12-20T00:00:00.000Z';

function makeFacialRig(): RigDefinition {
  return {
    id: 'rig-face',
    name: 'Hero Face',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      { id: 'root', name: 'Root', parentBoneId: null, restPose: { x: 0, y: 0, rotationDeg: 0, length: 50 }, joint: { type: 'fixed' }, capabilities: {} },
      { id: 'jaw', name: 'Jaw', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 18 }, joint: { type: 'hinge' }, capabilities: {} },
      { id: 'left-lid', name: 'Left Eyelid', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 8 }, joint: { type: 'hinge' }, capabilities: {} },
      { id: 'right-lid', name: 'Right Eyelid', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 8 }, joint: { type: 'hinge' }, capabilities: {} },
      { id: 'left-brow', name: 'Left Eyebrow', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 10 }, joint: { type: 'hinge' }, capabilities: {} },
      { id: 'right-brow', name: 'Right Eyebrow', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 10 }, joint: { type: 'hinge' }, capabilities: {} },
      { id: 'left-eye', name: 'Left Eye', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 6 }, joint: { type: 'free' }, capabilities: {} },
      { id: 'right-eye', name: 'Right Eye', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 6 }, joint: { type: 'free' }, capabilities: {} },
      { id: 'mouth', name: 'Mouth', parentBoneId: 'root', restPose: { x: 0, y: 0, rotationDeg: 0, length: 8 }, joint: { type: 'free' }, capabilities: {} },
    ],
    bindings: [],
  };
}

function makeClip(): AnimationClip {
  return {
    id: 'clip-face',
    name: 'Face Performance',
    pageId: 'page-1',
    durationMs: 1200,
    loop: false,
    autoplay: false,
    tracks: [],
    boneTracks: [
      {
        id: 'body-track',
        rigId: 'rig-face',
        boneId: 'root',
        keyframes: [{ id: 'body-start', timeMs: 0, pose: { rotationDeg: 4 }, easing: 'linear' }],
      },
      {
        id: 'jaw-track',
        rigId: 'rig-face',
        boneId: 'jaw',
        keyframes: [{ id: 'jaw-start', timeMs: 0, pose: { rotationDeg: 3 }, easing: 'linear' }],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe('Facial animation keyframe recording', () => {
  it('records only facial-role bones into existing clip tracks using evaluated absolute poses', () => {
    const rig = makeFacialRig();
    const clip = makeClip();
    const evaluated = {
      [rig.id]: {
        root: { rotationDeg: 9 },
        jaw: { rotationDeg: 28 },
        'left-lid': { rotationDeg: 35 },
        'right-lid': { rotationDeg: 9 },
        'left-brow': { rotationDeg: -8 },
        'right-brow': { rotationDeg: 8 },
        'left-eye': { translateX: 1.5, translateY: -1 },
        'right-eye': { translateX: 1.5, translateY: -1 },
        mouth: { rotationDeg: 6, translateX: 2, translateY: 1 },
      },
    };

    const result = recordFacialPoseKeyframesInClip(
      clip,
      rig,
      { expressions: { surprised: 1 }, channels: { blinkLeft: 1 } },
      evaluated,
      480,
    );

    expect(result.recordedBoneIds).toContain('jaw');
    expect(result.recordedBoneIds).toContain('left-lid');
    expect(result.recordedBoneIds).toContain('mouth');
    expect(result.recordedBoneIds).not.toContain('root');
    expect(result.clip.boneTracks).toHaveLength(9);
    expect(result.clip.boneTracks?.find((track) => track.boneId === 'jaw')?.keyframes).toContainEqual(
      expect.objectContaining({ timeMs: 480, pose: { rotationDeg: 28 }, easing: 'ease-in-out' }),
    );
    expect(result.clip.boneTracks?.find((track) => track.boneId === 'left-lid')?.keyframes).toContainEqual(
      expect.objectContaining({ timeMs: 480, pose: { rotationDeg: 35 } }),
    );
    expect(result.clip.boneTracks?.find((track) => track.boneId === 'root')?.keyframes).toEqual(
      clip.boneTracks?.find((track) => track.boneId === 'root')?.keyframes,
    );
  });

  it('creates neutral face keys so recorded expressions can return to neutral', () => {
    const rig = makeFacialRig();
    const result = recordFacialPoseKeyframesInClip(
      makeClip(),
      rig,
      {},
      { [rig.id]: { jaw: { rotationDeg: 0 }, 'left-lid': { rotationDeg: 0 } } },
      0,
    );

    expect(result.recordedBoneIds).toContain('jaw');
    expect(result.clip.boneTracks?.some((track) => track.boneId === 'jaw')).toBe(true);
  });

  it('returns the unchanged clip when the rig has no compatible facial bone roles', () => {
    const clip = makeClip();
    const sourceRig = makeFacialRig();
    const rig = { ...sourceRig, bones: [sourceRig.bones[0]] };
    const result = recordFacialPoseKeyframesInClip(
      clip,
      rig,
      { expressions: { happy: 1 } },
      {},
      300,
    );

    expect(result.clip).toBe(clip);
    expect(result.recordedBoneIds).toEqual([]);
  });
});
