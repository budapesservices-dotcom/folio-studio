import { describe, expect, it } from 'vitest';
import type { RigDefinition } from '../src/core/document/types';
import { createSecondaryMotionRuntime } from '../src/engines/rig/secondaryMotion';

function makeRig(): RigDefinition {
  return {
    id: 'rig-spring',
    name: 'Spring Test Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 20 },
      joint: { type: 'free' },
      capabilities: { elasticSpring: true },
      spring: { stiffness: 120, damping: 14, mass: 1, maxOffset: 20 },
    }],
    bindings: [],
  };
}

describe('Native secondary motion spring runtime', () => {
  it('starts at the authored pose, then follows a changing target with inertial lag', () => {
    const runtime = createSecondaryMotionRuntime({ fixedStepMs: 10, maxSubSteps: 8 });
    const rig = makeRig();
    const initial = runtime.step([rig], { [rig.id]: { root: { rotationDeg: 0 } } }, 0);
    expect(initial[rig.id].root.rotationDeg).toBe(0);

    const moving = runtime.step([rig], { [rig.id]: { root: { rotationDeg: 60 } } }, 20);
    expect(moving[rig.id].root.rotationDeg).toBeGreaterThan(0);
    expect(moving[rig.id].root.rotationDeg).toBeLessThan(60);

    let settled = moving;
    for (let i = 0; i < 120; i += 1) {
      settled = runtime.step([rig], { [rig.id]: { root: { rotationDeg: 60 } } }, 16);
    }
    expect(settled[rig.id].root.rotationDeg).toBeCloseTo(60, 0);
  });

  it('supports translation inertia only when explicitly enabled', () => {
    const base = makeRig();
    const rig = {
      ...base,
      bones: [{
        ...base.bones[0],
        spring: { stiffness: 100, damping: 10, translation: true, rotation: false },
      }],
    };
    const runtime = createSecondaryMotionRuntime({ fixedStepMs: 10 });
    runtime.step([rig], { [rig.id]: { root: { translateX: 0, rotationDeg: 0 } } }, 0);
    const pose = runtime.step([rig], { [rig.id]: { root: { translateX: 30, rotationDeg: 10 } } }, 20);
    expect(pose[rig.id].root.translateX).toBeGreaterThan(0);
    expect(pose[rig.id].root.translateX).toBeLessThan(30);
    expect(pose[rig.id].root.rotationDeg).toBe(10);
  });

  it('does not mutate target poses and reset removes accumulated spring velocity', () => {
    const runtime = createSecondaryMotionRuntime({ fixedStepMs: 10 });
    const rig = makeRig();
    const target = { [rig.id]: { root: { rotationDeg: 0 } } };
    runtime.step([rig], target, 0);
    runtime.step([rig], { [rig.id]: { root: { rotationDeg: 90 } } }, 30);
    expect(target[rig.id].root.rotationDeg).toBe(0);
    runtime.reset();
    const resetPose = runtime.step([rig], { [rig.id]: { root: { rotationDeg: -20 } } }, 0);
    expect(resetPose[rig.id].root.rotationDeg).toBe(-20);
  });

  it('clamps lag and ignores invalid frame deltas without producing non-finite poses', () => {
    const base = makeRig();
    const rig = {
      ...base,
      bones: [{ ...base.bones[0], spring: { stiffness: 2000, damping: 0, maxOffset: 5 } }],
    };
    const runtime = createSecondaryMotionRuntime({ fixedStepMs: 8, maxSubSteps: 4 });
    runtime.step([rig], { [rig.id]: { root: { rotationDeg: 0 } } }, 0);
    const result = runtime.step([rig], { [rig.id]: { root: { rotationDeg: 180 } } }, Number.NaN);
    expect(Number.isFinite(result[rig.id].root.rotationDeg)).toBe(true);
    expect(Math.abs((result[rig.id].root.rotationDeg ?? 0) - 180)).toBeLessThanOrEqual(5);
  });
});
