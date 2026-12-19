import { describe, expect, it } from 'vitest';
import { createRigSecondaryMotionKernel } from '../src/engines/rig/secondaryMotionKernel';

const SPRING_FLAG = 1 << 4;

const rig = {
  id: 'secondary-motion-rig',
  rootAnchorRotDeg: 0,
  bones: [
    { id: 'root', parentIndex: -1, restRotDeg: 0, jointCode: 1, capabilityFlags: 0 },
    { id: 'hair', parentIndex: 0, restRotDeg: 0, jointCode: 1, capabilityFlags: SPRING_FLAG },
  ],
};

describe('Native Rig Secondary Motion', () => {
  it('adds damped angular follow-through from parent angular velocity without mutating authored poses', () => {
    const kernel = createRigSecondaryMotionKernel();
    const restingPoses = { [rig.id]: { root: { rotationDeg: 0 } } };
    const initialized = kernel.step(kernel.createState(), [rig], restingPoses, 16.67);
    expect(initialized.posesByRigId[rig.id].hair?.rotationDeg ?? 0).toBe(0);

    const movingPoses = { [rig.id]: { root: { rotationDeg: 60 } } };
    const impulse = kernel.step(initialized.state, [rig], movingPoses, 16.67);
    const impulseAngle = impulse.posesByRigId[rig.id].hair?.rotationDeg ?? 0;

    expect(impulseAngle).toBeLessThan(0);
    expect(movingPoses[rig.id].root.rotationDeg).toBe(60);
    expect(impulse.state.bones[rig.id + '::hair'].angularVelocityDegPerSecond).toBeLessThan(0);
  });

  it('settles back toward rest when the parent stops rotating', () => {
    const kernel = createRigSecondaryMotionKernel();
    let state = kernel.createState();
    const poses = { [rig.id]: { root: { rotationDeg: 0 } } };
    state = kernel.step(state, [rig], poses, 16.67).state;
    const moving = kernel.step(state, [rig], { [rig.id]: { root: { rotationDeg: 60 } } }, 16.67);
    const initialAngle = Math.abs(moving.state.bones[rig.id + '::hair'].angleDeg);

    state = moving.state;
    for (let frame = 0; frame < 90; frame += 1) {
      state = kernel.step(state, [rig], { [rig.id]: { root: { rotationDeg: 60 } } }, 16.67).state;
    }

    expect(Math.abs(state.bones[rig.id + '::hair'].angleDeg)).toBeLessThan(initialAngle);
  });

  it('propagates secondary motion through a parent-to-child spring chain', () => {
    const kernel = createRigSecondaryMotionKernel();
    const chainRig = {
      id: 'secondary-motion-chain',
      rootAnchorRotDeg: 0,
      bones: [
        { id: 'body', parentIndex: -1, restRotDeg: 0, jointCode: 1, capabilityFlags: 0 },
        { id: 'mid', parentIndex: 0, restRotDeg: 0, jointCode: 1, capabilityFlags: SPRING_FLAG },
        { id: 'tip', parentIndex: 1, restRotDeg: 0, jointCode: 1, capabilityFlags: SPRING_FLAG },
      ],
    };
    const noMiddleSpringRig = {
      ...chainRig,
      id: 'secondary-motion-chain-without-middle',
      bones: chainRig.bones.map((bone) => bone.id === 'mid' ? { ...bone, capabilityFlags: 0 } : bone),
    };
    let chainState = kernel.createState();
    let plainState = kernel.createState();

    chainState = kernel.step(chainState, [chainRig], { [chainRig.id]: { body: { rotationDeg: 0 } } }, 16.67).state;
    plainState = kernel.step(plainState, [noMiddleSpringRig], { [noMiddleSpringRig.id]: { body: { rotationDeg: 0 } } }, 16.67).state;
    chainState = kernel.step(chainState, [chainRig], { [chainRig.id]: { body: { rotationDeg: 60 } } }, 16.67).state;
    plainState = kernel.step(plainState, [noMiddleSpringRig], { [noMiddleSpringRig.id]: { body: { rotationDeg: 60 } } }, 16.67).state;
    const firstChainParentAngle = chainState.bones[chainRig.id + '::tip'].parentAngleDeg;
    const firstPlainParentAngle = plainState.bones[noMiddleSpringRig.id + '::tip'].parentAngleDeg;
    expect(firstChainParentAngle).toBeCloseTo(firstPlainParentAngle, 4);

    chainState = kernel.step(chainState, [chainRig], { [chainRig.id]: { body: { rotationDeg: 60 } } }, 16.67).state;
    plainState = kernel.step(plainState, [noMiddleSpringRig], { [noMiddleSpringRig.id]: { body: { rotationDeg: 60 } } }, 16.67).state;
    const chainedParentAngle = chainState.bones[chainRig.id + '::tip'].parentAngleDeg;
    const unchainedParentAngle = plainState.bones[noMiddleSpringRig.id + '::tip'].parentAngleDeg;
    expect(chainedParentAngle).toBeLessThan(firstChainParentAngle);
    expect(unchainedParentAngle).toBeCloseTo(firstPlainParentAngle, 4);
    expect(chainState.bones[chainRig.id + '::tip'].angularVelocityDegPerSecond).not.toBe(0);
  });

  it('adds linear translation follow-through when the body moves without rotating', () => {
    const kernel = createRigSecondaryMotionKernel();
    const linearRig = {
      id: 'secondary-motion-linear',
      rootAnchorX: 0,
      rootAnchorY: 0,
      rootAnchorRotDeg: 0,
      bones: [
        { id: 'body', parentIndex: -1, restX: 0, restY: 0, restRotDeg: 0, restLength: 80, restScaleX: 1, jointCode: 1, capabilityFlags: 0 },
        {
          id: 'hair',
          parentIndex: 0,
          attachRatio: 1,
          restX: 0,
          restY: 0,
          restRotDeg: 90,
          restLength: 50,
          restScaleX: 1,
          jointCode: 1,
          capabilityFlags: SPRING_FLAG,
          secondaryMotion: { inertiaSeconds: 0, linearInertiaSeconds: 0.06 },
        },
      ],
    };
    const stepMs = 1000 / 60;
    let state = kernel.step(
      kernel.createState(),
      [linearRig],
      { [linearRig.id]: {} },
      stepMs,
    ).state;

    const movedRig = { ...linearRig, rootAnchorX: 12 };
    const moved = kernel.step(state, [movedRig], { [linearRig.id]: {} }, stepMs);
    state = moved.state;

    expect(state.bones[linearRig.id + '::hair'].angularVelocityDegPerSecond).toBeGreaterThan(0);
    expect(state.bones[linearRig.id + '::hair'].angleDeg).toBeGreaterThan(0);
    expect(moved.posesByRigId[linearRig.id].hair.rotationDeg).toBeGreaterThan(0);
  });

  it('can disable translational follow-through independently from angular inertia', () => {
    const kernel = createRigSecondaryMotionKernel();
    const linearRig = {
      id: 'secondary-motion-no-linear',
      rootAnchorX: 0,
      rootAnchorY: 0,
      rootAnchorRotDeg: 0,
      bones: [
        { id: 'body', parentIndex: -1, restX: 0, restY: 0, restRotDeg: 0, restLength: 80, restScaleX: 1, jointCode: 1, capabilityFlags: 0 },
        {
          id: 'hair',
          parentIndex: 0,
          attachRatio: 1,
          restX: 0,
          restY: 0,
          restRotDeg: 90,
          restLength: 50,
          restScaleX: 1,
          jointCode: 1,
          capabilityFlags: SPRING_FLAG,
          secondaryMotion: { inertiaSeconds: 0, linearInertiaSeconds: 0 },
        },
      ],
    };
    const stepMs = 1000 / 60;
    let state = kernel.step(
      kernel.createState(),
      [linearRig],
      { [linearRig.id]: {} },
      stepMs,
    ).state;
    const moved = kernel.step(
      state,
      [{ ...linearRig, rootAnchorX: 12 }],
      { [linearRig.id]: {} },
      stepMs,
    );

    expect(moved.state.bones[linearRig.id + '::hair'].angleDeg).toBe(0);
    expect(moved.state.bones[linearRig.id + '::hair'].angularVelocityDegPerSecond).toBe(0);
    expect(moved.posesByRigId[linearRig.id].hair.rotationDeg).toBe(0);
  });

  it('interpolates spring output between fixed steps without mutating simulation state', () => {
    const kernel = createRigSecondaryMotionKernel();
    const fixedStepMs = 1000 / 120;
    const key = rig.id + '::hair';

    let state = kernel.step(
      kernel.createState(),
      [rig],
      { [rig.id]: { root: { rotationDeg: 0 } } },
      fixedStepMs,
    ).state;
    const impulse = kernel.step(
      state,
      [rig],
      { [rig.id]: { root: { rotationDeg: 60 } } },
      fixedStepMs,
    );
    state = impulse.state;
    const beforeInterpolation = state.bones[key];
    const halfStep = kernel.step(
      state,
      [rig],
      { [rig.id]: { root: { rotationDeg: 60 } } },
      fixedStepMs / 2,
    );
    const afterInterpolation = halfStep.state.bones[key];
    const renderedRotation = halfStep.posesByRigId[rig.id].hair.rotationDeg ?? 0;
    const expectedRotation = beforeInterpolation.previousAngleDeg +
      (beforeInterpolation.angleDeg - beforeInterpolation.previousAngleDeg) * 0.5;

    expect(afterInterpolation.angleDeg).toBeCloseTo(beforeInterpolation.angleDeg, 8);
    expect(renderedRotation).toBeCloseTo(expectedRotation, 6);
    expect(Math.abs(renderedRotation - beforeInterpolation.angleDeg)).toBeLessThan(
      Math.abs(beforeInterpolation.previousAngleDeg - beforeInterpolation.angleDeg),
    );
  });

  it('honors per-bone spring tuning and clamps the response to its configured angle', () => {
    const kernel = createRigSecondaryMotionKernel();
    const tunedRig = {
      ...rig,
      bones: rig.bones.map((bone) => bone.id === 'hair'
        ? { ...bone, secondaryMotion: { stiffness: 220, damping: 10, inertiaSeconds: 0.6, maxAngleDeg: 5 } }
        : bone),
    };
    let state = kernel.step(kernel.createState(), [tunedRig], { [rig.id]: { root: { rotationDeg: 0 } } }, 16.67).state;
    for (let frame = 0; frame < 30; frame += 1) {
      state = kernel.step(state, [tunedRig], { [rig.id]: { root: { rotationDeg: frame === 0 ? 90 : 0 } } }, 16.67).state;
      expect(Math.abs(state.bones[rig.id + '::hair'].angleDeg)).toBeLessThanOrEqual(5);
    }
  });

  it('leaves non-spring bones and unsupported joint types untouched', () => {
    const kernel = createRigSecondaryMotionKernel();
    const noSpringRig = {
      ...rig,
      bones: rig.bones.map((bone) => ({ ...bone, capabilityFlags: 0 })),
    };
    const poses = { [noSpringRig.id]: { root: { rotationDeg: 30 } } };
    const result = kernel.step(kernel.createState(), [noSpringRig], poses, 16.67);
    expect(result.posesByRigId).toBe(poses);

    const fixedSpringRig = {
      ...rig,
      bones: rig.bones.map((bone) => bone.id === 'hair'
        ? { ...bone, jointCode: 0 }
        : bone),
    };
    const fixedResult = kernel.step(kernel.createState(), [fixedSpringRig], poses, 16.67);
    expect(fixedResult.posesByRigId).toBe(poses);
  });

  it('uses a bounded fixed-step accumulator for large frame deltas', () => {
    const kernel = createRigSecondaryMotionKernel();
    const first = kernel.step(kernel.createState(), [rig], { [rig.id]: { root: { rotationDeg: 0 } } }, 16.67);
    const next = kernel.step(first.state, [rig], { [rig.id]: { root: { rotationDeg: 90 } } }, 1000);
    expect(next.state.accumulatorMs).toBeLessThan(1000 / 120);
    expect(Number.isFinite(next.state.bones[rig.id + '::hair'].angleDeg)).toBe(true);
  });
});
