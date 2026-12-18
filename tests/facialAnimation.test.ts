import { describe, expect, it } from 'vitest';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import {
  evaluateFacialAnimation,
  resolveFacialRigBindings,
  resolveFacialViseme,
} from '../src/engines/rig/facialAnimation';

function bone(id: string, name: string, parentBoneId: string | null): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 12 },
    joint: { type: 'hinge' },
    capabilities: {},
  };
}

function makeFacialRig(): RigDefinition {
  return {
    id: 'rig-face',
    name: 'Facial Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      bone('root', 'Root', null),
      bone('head', 'Head', 'root'),
      bone('lid-l', 'Left Eyelid', 'head'),
      bone('lid-r', 'Right Eyelid', 'head'),
      bone('brow-l', 'Left Eyebrow', 'head'),
      bone('brow-r', 'Right Eyebrow', 'head'),
      bone('jaw', 'Jaw', 'head'),
      bone('mouth', 'Mouth', 'jaw'),
    ],
    bindings: [],
  };
}

describe('Native facial animation pose driver', () => {
  it('resolves semantic facial bones and combines blink, expression and speech viseme', () => {
    const rig = makeFacialRig();
    const bindings = resolveFacialRigBindings(rig);
    expect(bindings.byRole.leftEyelid).toBe('lid-l');
    expect(bindings.byRole.rightEyelid).toBe('lid-r');
    expect(bindings.byRole.jaw).toBe('jaw');

    const poses = evaluateFacialAnimation(rig, {
      blink: 0.5,
      rightBlink: 0.25,
      expressions: { smile: 0.75 },
      viseme: 'AA',
      visemeWeight: 0.5,
    }, bindings);

    expect(poses[rig.id]['lid-l'].rotationDeg).toBe(14);
    expect(poses[rig.id]['lid-r'].rotationDeg).toBe(-7);
    expect(poses[rig.id].jaw.rotationDeg).toBeGreaterThan(0);
    expect(poses[rig.id].mouth.translateY).toBeLessThan(0);
  });

  it('maps common phonemes into reusable viseme classes', () => {
    expect(resolveFacialViseme('m')).toBe('PP');
    expect(resolveFacialViseme('f')).toBe('FF');
    expect(resolveFacialViseme('th')).toBe('TH');
    expect(resolveFacialViseme('aa')).toBe('AA');
    expect(resolveFacialViseme('ee')).toBe('I');
    expect(resolveFacialViseme('unknown')).toBe('silence');
  });

  it('does not guess when a facial role has ambiguous matching bones', () => {
    const rig = makeFacialRig();
    const duplicate = {
      ...rig,
      bones: [...rig.bones, bone('lid-l-duplicate', 'Left Eye Lid', 'head')],
    };
    const bindings = resolveFacialRigBindings(duplicate);
    expect(bindings.byRole.leftEyelid).toBeUndefined();
    const poses = evaluateFacialAnimation(duplicate, { leftBlink: 1 }, bindings);
    expect(poses[rig.id]?.['lid-l']).toBeUndefined();
  });
});
