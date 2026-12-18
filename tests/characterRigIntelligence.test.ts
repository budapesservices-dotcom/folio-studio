import { describe, expect, it } from 'vitest';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import {
  inferCharacterRigRoles,
  resolvePreferredCharacterAimBone,
} from '../src/engines/rig';

function makeBone(
  id: string,
  name: string,
  parentBoneId: string | null,
  joint: RigBone['joint']['type'] = 'fixed',
): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
    joint: { type: joint },
    capabilities: {},
  };
}

function makeRig(bones: RigBone[], rootBoneId = bones[0]?.id ?? 'root'): RigDefinition {
  return {
    id: 'rig-character',
    name: 'Character',
    schemaVersion: 1,
    rootBoneId,
    rootAnchor: { x: 0, y: 0 },
    bones,
    bindings: [],
  };
}

describe('Character Rig Intelligence', () => {
  it('infers English and Indonesian semantic bone names without relying on array position', () => {
    const rig = makeRig([
      makeBone('hips', 'Panggul', null),
      makeBone('spine', 'Torso', 'hips'),
      makeBone('neck', 'Leher', 'spine', 'hinge'),
      makeBone('head', 'Kepala', 'neck', 'hinge'),
      makeBone('eye-left', 'Mata Kiri', 'head', 'hinge'),
      makeBone('eye-right', 'eye_R', 'head', 'hinge'),
      makeBone('arm-left', 'UpperArm_L', 'spine', 'hinge'),
      makeBone('arm-right', 'Right Arm', 'spine', 'hinge'),
      makeBone('foot-left', 'Left Foot', 'hips', 'hinge'),
    ]);

    const result = inferCharacterRigRoles(rig);
    const byRole = Object.fromEntries(result.matches.map((match) => [match.role, match.boneId]));

    expect(byRole).toMatchObject({
      pelvis: 'hips',
      spine: 'spine',
      neck: 'neck',
      head: 'head',
      leftEye: 'eye-left',
      rightEye: 'eye-right',
      leftArm: 'arm-left',
      rightArm: 'arm-right',
      leftFoot: 'foot-left',
    });
  });

  it('reports ambiguous role names instead of silently selecting one', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null),
      makeBone('head-a', 'Head', 'root', 'hinge'),
      makeBone('head-b', 'Skull', 'root', 'hinge'),
    ]);

    const result = inferCharacterRigRoles(rig);
    expect(result.matches.some((match) => match.role === 'head')).toBe(false);
    expect(result.ambiguousRoles.find((entry) => entry.role === 'head')?.candidates.map((entry) => entry.boneId))
      .toEqual(['head-a', 'head-b']);
  });

  it('infers facial rig roles for eyelids, brows, jaw, mouth, and nose', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null),
      makeBone('head', 'Head', 'root', 'hinge'),
      makeBone('lid-l', 'Eyelid_L', 'head', 'hinge'),
      makeBone('lid-r', 'Right Eyelid', 'head', 'hinge'),
      makeBone('brow-l', 'Left Eyebrow', 'head', 'hinge'),
      makeBone('brow-r', 'Brow_R', 'head', 'hinge'),
      makeBone('jaw', 'Rahang', 'head', 'hinge'),
      makeBone('mouth', 'Mouth', 'head', 'hinge'),
      makeBone('nose', 'Hidung', 'head'),
    ]);
    const result = inferCharacterRigRoles(rig);
    const byRole = Object.fromEntries(result.matches.map((match) => [match.role, match.boneId]));

    expect(byRole).toMatchObject({
      leftEyelid: 'lid-l',
      rightEyelid: 'lid-r',
      leftEyebrow: 'brow-l',
      rightEyebrow: 'brow-r',
      jaw: 'jaw',
      mouth: 'mouth',
      nose: 'nose',
    });
    expect(result.ambiguousRoles).toEqual([]);
  });

  it('prefers the semantic head over a later leaf bone when choosing the default Aim bone', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null),
      makeBone('head', 'Head', 'root', 'hinge'),
      makeBone('hand', 'Right Hand', 'root', 'hinge'),
    ]);

    expect(resolvePreferredCharacterAimBone(rig)?.id).toBe('head');
  });

  it('falls back to a compatible neck when the named head cannot rotate', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null),
      makeBone('neck', 'Neck', 'root', 'free'),
      makeBone('head', 'Head', 'neck', 'fixed'),
    ]);

    expect(resolvePreferredCharacterAimBone(rig)?.id).toBe('neck');
  });
});
