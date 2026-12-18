import { describe, expect, it } from 'vitest';
import type { RigDefinition } from '../src/core/document/types';
import { evaluateFacialAnimation } from '../src/engines/character';

function bone(id: string, name: string, parentBoneId: string | null) {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 10 },
    joint: { type: parentBoneId ? 'hinge' as const : 'fixed' as const },
    capabilities: {},
  };
}

function makeFaceRig(): RigDefinition {
  return {
    id: 'face-rig',
    name: 'Face Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      bone('root', 'Root', null),
      bone('head', 'Head', 'root'),
      bone('left-eye-lid', 'Left Eyelid', 'head'),
      bone('right-eye-lid', 'Right Eyelid', 'head'),
      bone('left-brow', 'Left Eyebrow', 'head'),
      bone('right-brow', 'Right Eyebrow', 'head'),
      bone('jaw', 'Jaw', 'head'),
      bone('mouth', 'Mouth', 'jaw'),
    ],
    bindings: [],
  };
}

describe('facial animation pose channels', () => {
  it('maps expressions and blink to semantically inferred bones', () => {
    const result = evaluateFacialAnimation(makeFaceRig(), {
      expression: 'surprised',
      blink: 1,
    });

    expect(result.matchedRoles).toContain('leftEyelid');
    expect(result.matchedRoles).toContain('rightEyelid');
    expect(result.matchedRoles).toContain('jaw');
    expect(result.poses['left-eye-lid'].rotationDeg).toBe(82);
    expect(result.poses['right-eye-lid'].rotationDeg).toBe(-82);
    expect(result.poses.jaw.rotationDeg).toBeGreaterThan(0);
  });

  it('combines phoneme visemes with jaw open and mouth shape channels', () => {
    const result = evaluateFacialAnimation(makeFaceRig(), {
      expression: 'happy',
      mouthOpen: 0.5,
      viseme: 'ou',
      visemeWeight: 1,
    });

    expect(result.poses.jaw.rotationDeg).toBeGreaterThan(0);
    expect(result.poses.mouth.stretch).toBeLessThan(1);
    expect(result.poses.mouth.translateY).toBe(0);
  });

  it('keeps ambiguous role matches out of the resulting pose map', () => {
    const rig = makeFaceRig();
    const duplicate = bone('left-eye-lid-duplicate', 'Left Eyelid', 'head');
    const result = evaluateFacialAnimation({
      ...rig,
      bones: [...rig.bones, duplicate],
    }, { blink: 1 });
    expect(result.ignoredAmbiguousRoles).toContain('leftEyelid');
    expect(result.poses['left-eye-lid']).toBeUndefined();
  });
});
