import { describe, expect, it } from 'vitest';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import { stepRigSecondaryMotion } from '../src/engines/rig/secondaryMotion';
import { CAP_ROADMAP_SPRING, decodeCapabilityFlags, getPreparedRig } from '../src/engines/rig';

function makeRig(capabilities: RigBone['capabilities'] = { elasticSpring: true }, joint: RigBone['joint']['type'] = 'hinge'): RigDefinition {
  const bone: RigBone = {
    id: 'hair-tip',
    name: 'Hair Tip',
    parentBoneId: null,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
    joint: { type: joint },
    capabilities,
  };
  return {
    id: 'rig-hair',
    name: 'Hair Rig',
    schemaVersion: 1,
    rootBoneId: bone.id,
    rootAnchor: { x: 0, y: 0 },
    bones: [bone],
    bindings: [],
  };
}

describe('Native secondary motion spring solver', () => {
  it('smoothly follows animated targets using persistent per-bone velocity state', () => {
    const rig = makeRig();
    const neutral = stepRigSecondaryMotion(rig, {}, null, 10, {
      fixedStepMs: 10,
      maxSubSteps: 1,
      bones: { 'hair-tip': { stiffness: 100, damping: 0 } },
    });
    const moving = stepRigSecondaryMotion(
      rig,
      { 'hair-tip': { rotationDeg: 45, translateX: 12 } },
      neutral.state,
      10,
      {
        fixedStepMs: 10,
        maxSubSteps: 1,
        bones: { 'hair-tip': { stiffness: 100, damping: 0 } },
      },
    );

    expect(moving.poseOverrides['hair-tip'].rotationDeg).toBeGreaterThan(0);
    expect(moving.poseOverrides['hair-tip'].rotationDeg).toBeLessThan(45);
    expect(moving.poseOverrides['hair-tip'].translateX).toBeGreaterThan(0);
    expect(moving.state.bones['hair-tip'].angularVelocity).toBeGreaterThan(0);
  });

  it('honors per-bone limits and drops excess catch-up time safely', () => {
    const rig = makeRig();
    const result = stepRigSecondaryMotion(
      rig,
      { 'hair-tip': { rotationDeg: 180, translateX: 200 } },
      null,
      100,
      {
        fixedStepMs: 10,
        maxSubSteps: 2,
        bones: {
          'hair-tip': {
            stiffness: 5000,
            damping: 0,
            maxRotationDeg: 20,
            maxTranslationPx: 8,
          },
        },
      },
    );
    expect(result.simulatedSteps).toBe(2);
    expect(result.droppedTimeMs).toBe(80);
    expect(Math.abs(result.poseOverrides['hair-tip'].rotationDeg ?? 0)).toBeLessThanOrEqual(20);
    expect(Math.abs(result.poseOverrides['hair-tip'].translateX ?? 0)).toBeLessThanOrEqual(8);
  });

  it('does not simulate bones that have not opted in or use fixed joints', () => {
    const noSpring = stepRigSecondaryMotion(makeRig({}), {}, null, 30);
    const fixed = stepRigSecondaryMotion(makeRig({ elasticSpring: true }, 'fixed'), {}, null, 30);
    expect(noSpring.poseOverrides).toEqual({});
    expect(fixed.poseOverrides).toEqual({});
  });

  it('marks elasticSpring as active and does not emit the old roadmap-inactive warning', () => {
    const rig = makeRig();
    const prepared = getPreparedRig(rig);
    const springBoneIndex = prepared.evalIndexByBoneId.get('hair-tip');
    expect(springBoneIndex).toBeDefined();
    expect(decodeCapabilityFlags(prepared.capabilityFlags[springBoneIndex!]).elasticSpring).toBe(true);
    expect(prepared.diagnostics.some((entry) => entry.code === 'ROADMAP_CAPABILITY_INACTIVE')).toBe(false);
    expect(CAP_ROADMAP_SPRING).toBeGreaterThan(0);
  });

  it('resets runtime state when the rig identity changes', () => {
    const first = stepRigSecondaryMotion(makeRig(), {}, null, 10, { fixedStepMs: 10 });
    const otherRig = { ...makeRig(), id: 'rig-other' };
    const next = stepRigSecondaryMotion(otherRig, {}, first.state, 10, { fixedStepMs: 10 });
    expect(next.state.rigId).toBe('rig-other');
  });
});
