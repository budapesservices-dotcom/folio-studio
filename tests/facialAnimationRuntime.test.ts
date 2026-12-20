import { describe, expect, it } from 'vitest';
import type { AnimationStateMachine, RigDefinition } from '../src/core/document/types';
import { createEmptyDocument } from '../src/core/document/factory';
import {
  createStateMachineRuntimeState,
  stepCharacterRuntimePlayback,
} from '../src/engines/animation';
import {
  evaluateFacialAnimation,
  sampleVisemesFromPhonemes,
} from '../src/engines/animation/facialAnimation';
import { evaluateFacialAnimationForRigs } from '../src/engines/animation/evaluator/facialAnimationRuntime';

function makeFacialRig(): RigDefinition {
  return {
    id: 'facial-rig',
    name: 'Facial Rig',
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

describe('Facial animation pose layer', () => {
  it('mixes expressions, visemes and independent facial channels into rig-role poses', () => {
    const rig = makeFacialRig();
    const result = evaluateFacialAnimation(rig, {
      expressions: { surprised: 1 },
      visemes: { AA: 1 },
      channels: { blinkLeft: 0.5, blinkRight: 0.25, eyeLookX: 0.5 },
    });

    expect(result.channels.jawOpen).toBe(1);
    expect(result.poses.jaw?.rotationDeg).toBe(32);
    expect(result.poses['left-lid']?.rotationDeg).toBe(17.5);
    expect(result.poses['right-lid']?.rotationDeg).toBe(8.75);
    expect(result.poses['left-eye']?.translateX).toBe(1.5);
    expect(result.poses['right-eye']?.translateX).toBe(1.5);
    expect(result.matchedRoles).toContain('jaw');
    expect(result.missingRoles).toContain('head');
  });

  it('normalizes simultaneously weighted expressions into a deterministic blend', () => {
    const result = evaluateFacialAnimation(makeFacialRig(), {
      expressions: { happy: 1, sad: 0.5 },
    });

    expect(result.channels.smile).toBeCloseTo((1 - 0.75 * 0.5) / 1.5, 8);
    expect(result.channels.browRaise).toBeCloseTo((0.12 + 0.2 * 0.5) / 1.5, 8);
    expect(result.channels.browFurrow).toBeCloseTo(0.25 * 0.5 / 1.5, 8);
    expect(result.channels.mouthWide).toBeCloseTo(0.25 / 1.5, 8);
  });

  it('samples supplied phoneme timing with bounded coarticulation windows', () => {
    const tokens = [
      { phoneme: 'AA0', startMs: 100, endMs: 200 },
      { phoneme: 'B', startMs: 200, endMs: 260 },
    ];
    const middle = sampleVisemesFromPhonemes(tokens, 150);
    const overlap = sampleVisemesFromPhonemes(tokens, 205);
    const before = sampleVisemesFromPhonemes(tokens, 0);

    expect(middle.AA).toBe(1);
    expect(overlap.AA).toBeGreaterThan(0);
    expect(overlap.MBP).toBeGreaterThan(0);
    expect(before.AA).toBeUndefined();
  });

  it('adds facial offsets to clip poses without mutating the source rig pose map', () => {
    const rig = makeFacialRig();
    const source = { [rig.id]: { jaw: { rotationDeg: 10 } } };
    const result = evaluateFacialAnimationForRigs(
      [rig],
      source,
      { [rig.id]: { channels: { jawOpen: 0.5 } } },
    );

    expect(result[rig.id].jaw?.rotationDeg).toBe(26);
    expect(source[rig.id].jaw.rotationDeg).toBe(10);
  });

  it('routes facial pose inputs through the canonical Character Runtime evaluation boundary', () => {
    const rig = makeFacialRig();
    const document = {
      ...createEmptyDocument('Facial Animation'),
      id: 'facial-document',
      rigs: [rig],
      nodes: [],
    };
    const machine: AnimationStateMachine = {
      id: 'facial-machine',
      name: 'Facial Machine',
      schemaVersion: 1,
      pageId: 'facial-page',
      enabled: true,
      defaultStateId: 'idle',
      parameters: [],
      states: [{ id: 'idle', name: 'Idle', clipId: null }],
      transitions: [],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };
    const result = stepCharacterRuntimePlayback({
      document,
      clips: [],
      machine,
      runtimeState: createStateMachineRuntimeState(machine),
      deltaMs: 16,
      evaluationOptions: {
        facialAnimationInputsByRigId: { [rig.id]: { channels: { jawOpen: 0.5, blinkLeft: 1 } } },
      },
    });

    expect(result.evaluation.blendedBonePoses[rig.id].jaw?.rotationDeg).toBe(16);
    expect(result.evaluation.blendedBonePoses[rig.id]['left-lid']?.rotationDeg).toBe(35);
  });
});
