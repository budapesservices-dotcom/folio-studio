import { describe, expect, it } from 'vitest';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import { createCharacterFacialPose } from '../src/engines/rig/facialAnimation';

function makeBone(id: string, name: string, parentBoneId: string | null): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 12 },
    joint: { type: 'hinge' },
    capabilities: { stretch: true, squashStretch: true },
  };
}

function makeRig(): RigDefinition {
  const bones = [
    makeBone('root', 'Root', null),
    makeBone('head', 'Head', 'root'),
    makeBone('lid-l', 'Eyelid_L', 'head'),
    makeBone('lid-r', 'Eyelid_R', 'head'),
    makeBone('brow-l', 'Eyebrow_L', 'head'),
    makeBone('brow-r', 'Eyebrow_R', 'head'),
    makeBone('jaw', 'Jaw', 'head'),
    makeBone('mouth', 'Mouth', 'head'),
  ];
  return {
    id: 'rig-face',
    name: 'Face',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones,
    bindings: [],
  };
}

describe('Procedural facial animation', () => {
  it('creates independent left/right blink and jaw poses', () => {
    const result = createCharacterFacialPose(makeRig(), {
      blinkLeft: 1,
      blinkRight: 0.5,
      jawOpen: 0.8,
    });
    expect(result.poses['lid-l'].rotationDeg).toBe(42);
    expect(result.poses['lid-r'].rotationDeg).toBe(-21);
    expect(result.poses.jaw.rotationDeg).toBeCloseTo(22.4, 6);
  });

  it('maps expressions and visemes to composable mouth channels', () => {
    const happy = createCharacterFacialPose(makeRig(), { expression: 'happy' });
    const aa = createCharacterFacialPose(makeRig(), { viseme: 'aa', visemeWeight: 1 });
    const oo = createCharacterFacialPose(makeRig(), { viseme: 'oo', visemeWeight: 1 });

    expect(happy.poses.mouth.translateY).toBeLessThan(0);
    expect(aa.poses.jaw.rotationDeg).toBeGreaterThan(0);
    expect(oo.poses.mouth.squashStrength).toBeGreaterThan(aa.poses.mouth.squashStrength ?? 1);
    expect(oo.poses.mouth.stretch).toBeLessThan(aa.poses.mouth.stretch ?? 1);
  });

  it('does not arbitrarily choose between ambiguous facial bones', () => {
    const rig = makeRig();
    const duplicate: RigBone = makeBone('lid-l-2', 'Left Eyelid', 'head');
    const ambiguous = { ...rig, bones: [...rig.bones, duplicate] };
    const result = createCharacterFacialPose(ambiguous, { blink: 1 });
    expect(result.poses['lid-l']).toBeUndefined();
    expect(result.skippedAmbiguousRoles).toContain('leftEyelid');
    expect(result.poses['lid-r'].rotationDeg).toBe(-42);
  });

  it('clamps invalid control values and leaves absent roles untouched', () => {
    const minimal = { ...makeRig(), bones: [makeBone('root', 'Root', null)] };
    const result = createCharacterFacialPose(minimal, {
      blink: Number.NaN,
      jawOpen: 5,
      expressionWeight: Number.POSITIVE_INFINITY,
    });
    expect(result.poses).toEqual({});
    expect(result.matchedRoles).toEqual(['root']);
  });
});
