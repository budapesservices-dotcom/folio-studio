import { describe, expect, it } from 'vitest';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  applyGamepadDeadzone,
  resolveCharacterInput,
  stepCharacterControllerRuntime,
  type CharacterInputMapping,
} from '../src/engines/animation';
import {
  createCharacterPhysicsState,
  deriveCharacterAnimationParameters,
  stepCharacterPhysics,
  type CharacterAabbCollider,
} from '../src/engines/animation';
import {
  evaluateFacialAnimation,
  sampleVisemesFromPhonemes,
} from '../src/engines/animation';
import {
  createSecondaryMotionState,
  evaluateRigWithSecondaryMotion,
  resetSecondaryMotionState,
  stepSecondaryMotion,
} from '../src/engines/rig';

function makeBone(
  id: string,
  name: string,
  parentBoneId: string | null,
  joint: RigBone['joint']['type'] = 'hinge',
  capabilities: RigBone['capabilities'] = {},
): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 24 },
    joint: { type: joint, limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
    capabilities,
  };
}

function makeFacialRig(): RigDefinition {
  const bones = [
    makeBone('root', 'Root', null, 'fixed'),
    makeBone('jaw', 'Jaw', 'root'),
    makeBone('left-eyelid', 'Left Eyelid', 'root'),
    makeBone('right-eyelid', 'Right Eyelid', 'root'),
    makeBone('left-brow', 'Left Eyebrow', 'root'),
    makeBone('right-brow', 'Right Eyebrow', 'root'),
    makeBone('left-eye', 'Left Eye', 'root', 'free'),
    makeBone('right-eye', 'Right Eye', 'root', 'free'),
    makeBone('mouth', 'Mouth', 'root', 'free'),
  ];
  return {
    id: 'rig-face',
    name: 'Face Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones,
    bindings: [],
  };
}

function makeSpringRig(): RigDefinition {
  return {
    id: 'rig-spring',
    name: 'Spring Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      makeBone('root', 'Root', null, 'fixed'),
      makeBone('hair', 'Hair Spring', 'root', 'free', {
        elasticSpring: true,
        elasticSpringSettings: {
          mass: 1,
          stiffness: 120,
          damping: 8,
          translation: false,
          rotation: true,
        },
      }),
    ],
    bindings: [],
  };
}

describe('Character physics runtime', () => {
  const floor: CharacterAabbCollider = {
    id: 'floor',
    minX: -500,
    minY: 100,
    maxX: 500,
    maxY: 300,
  };

  it('detects ground contact, jump, and landing using swept AABB collision', () => {
    const config = {
      bodyWidth: 20,
      bodyHeight: 20,
      gravityY: 1000,
      jumpSpeed: 600,
      fixedStepS: 1 / 120,
    };
    const airborne = createCharacterPhysicsState({ x: 0, y: 80 });
    const landed = stepCharacterPhysics(airborne, {}, [floor], 1 / 60, config);
    expect(landed.state.grounded).toBe(true);
    expect(landed.state.y).toBe(80);
    expect(landed.events.landed).toBe(true);

    const jumping = stepCharacterPhysics(landed.state, { jumpPressed: true }, [floor], 1 / 60, config);
    expect(jumping.events.jumped).toBe(true);
    expect(jumping.state.grounded).toBe(false);
    expect(jumping.state.velocityY).toBeLessThan(0);
    expect(jumping.state.y).toBeLessThan(80);
  });

  it('supports coyote-time jumps after leaving a ledge', () => {
    const state = createCharacterPhysicsState({ x: 0, y: 0, coyoteTimerS: 0.05 });
    const result = stepCharacterPhysics(
      state,
      { jumpPressed: true },
      [],
      1 / 120,
      { gravityY: 0, fixedStepS: 1 / 120 },
    );
    expect(result.events.jumped).toBe(true);
    expect(result.state.velocityY).toBeLessThan(0);
  });

  it('collision-resolves root motion and reports the blocked displacement', () => {
    const wall: CharacterAabbCollider = {
      id: 'wall',
      minX: 20,
      minY: -100,
      maxX: 40,
      maxY: 100,
    };
    const result = stepCharacterPhysics(
      createCharacterPhysicsState({ x: 0, y: 0 }),
      {},
      [wall],
      1 / 60,
      { bodyWidth: 10, bodyHeight: 10, gravityY: 0 },
      { x: 30, y: 0 },
    );
    expect(result.state.x).toBe(10);
    expect(result.appliedRootMotion.x).toBe(10);
    expect(result.blockedRootMotion.x).toBe(20);
    expect(result.events.hitWall).toBe(true);
  });

  it('caps catch-up work and reports dropped simulation time', () => {
    const result = stepCharacterPhysics(
      createCharacterPhysicsState(),
      {},
      [],
      2,
      { fixedStepS: 1 / 120, maxSubSteps: 8, maxFrameDeltaS: 0.25 },
    );
    expect(result.substeps).toBe(8);
    expect(result.state.tick).toBe(8);
    expect(result.droppedTimeS).toBeGreaterThan(0);
    expect(Number.isFinite(result.state.y)).toBe(true);
  });

  it('exposes physics-derived locomotion parameters for state machines', () => {
    const state = createCharacterPhysicsState({
      velocityX: -120,
      velocityY: 240,
      grounded: false,
      facing: -1,
    });
    expect(deriveCharacterAnimationParameters(state, { run: true, crouching: true })).toEqual({
      moveSpeed: 120,
      facing: -1,
      grounded: false,
      verticalSpeed: 240,
      isRunning: true,
      isCrouching: true,
    });
  });
});

describe('Remappable keyboard and gamepad input', () => {
  it('rescales analog stick values outside the deadzone', () => {
    expect(applyGamepadDeadzone(0.1, 0.2)).toBe(0);
    expect(applyGamepadDeadzone(0.6, 0.2)).toBeCloseTo(0.5, 6);
    expect(applyGamepadDeadzone(-1, 0.2)).toBe(-1);
  });

  it('supports custom keyboard bindings, remapped buttons, and edge-triggered actions', () => {
    const mapping: CharacterInputMapping = {
      version: 1,
      keyboard: { left: ['j'], right: ['l'], jump: ['k'] },
      gamepad: { axisX: 0, axisY: 1, deadzone: 0.2, buttons: { jump: 5, dash: 7 } },
    };
    const first = resolveCharacterInput({ keysDown: ['J', 'K'] }, mapping);
    expect(first.moveX).toBe(-1);
    expect(first.jumpPressed).toBe(true);
    const held = resolveCharacterInput({ keysDown: ['j', 'k'] }, mapping, first.down);
    expect(held.jumpPressed).toBe(false);
  });

  it('combines multiple connected gamepads by strongest analog intent and supports analog buttons', () => {
    const result = resolveCharacterInput({
      keysDown: [],
      gamepads: [
        { id: 'pad-1', axes: [0.4, 0], buttons: [false, false, false, false] },
        { id: 'pad-2', axes: [-0.8, 0.3], buttons: [1, 0, 0, 0] },
      ],
    });
    expect(result.moveX).toBeLessThan(-0.7);
    expect(result.moveY).toBeGreaterThan(0);
    expect(result.jumpPressed).toBe(true);
    expect(DEFAULT_CHARACTER_INPUT_MAPPING.version).toBe(1);
  });

  it('feeds gamepad movement and jump through the physics-to-animation bridge', () => {
    const result = stepCharacterControllerRuntime(
      createCharacterPhysicsState({ x: 0, y: 80, grounded: true }),
      undefined,
      {
        keysDown: [],
        gamepads: [{ id: 'pad', axes: [0.7, 0], buttons: [1] }],
      },
      [{
        id: 'floor',
        minX: -100,
        minY: 100,
        maxX: 100,
        maxY: 200,
      }],
      1 / 60,
      DEFAULT_CHARACTER_INPUT_MAPPING,
      { bodyWidth: 20, bodyHeight: 20, gravityY: 1000 },
    );
    expect(result.input.moveX).toBeGreaterThan(0.5);
    expect(result.physics.events.jumped).toBe(true);
    expect(result.animationParameters.grounded).toBe(false);
    expect(result.animationParameters.jump).toBe(true);
  });
});

describe('Elastic secondary motion', () => {
  it('adds inertial spring follow-through only to opted-in bones without mutating source data', () => {
    const rig = makeSpringRig();
    const target = { hair: { rotationDeg: 0, translateX: 0, translateY: 0 } };
    const initial = resetSecondaryMotionState(rig, target);
    const movedTarget = { hair: { rotationDeg: 60, translateX: 0, translateY: 0 } };
    const result = stepSecondaryMotion(rig, movedTarget, initial, 1 / 30);
    expect(result.simulatedBones).toBe(1);
    expect(result.substeps).toBe(4);
    expect(result.poses.hair.rotationDeg).toBeGreaterThan(0);
    expect(result.poses.hair.rotationDeg).toBeLessThan(60);
    expect(target.hair.rotationDeg).toBe(0);
    expect(rig.bones[1].capabilities.elasticSpring).toBe(true);
  });

  it('uses the canonical FK evaluator after the spring layer', () => {
    const rig = makeSpringRig();
    const initial = resetSecondaryMotionState(rig, { hair: { rotationDeg: 0 } });
    const result = evaluateRigWithSecondaryMotion(
      rig,
      { hair: { rotationDeg: 45 } },
      initial,
      1 / 30,
    );
    expect(result.evaluation.valid).toBe(true);
    expect(result.evaluation.bonesById.hair.worldRotationDeg).toBeGreaterThan(0);
    expect(result.state.tick).toBe(4);
  });

  it('advances reproducibly for the same fixed-step input sequence', () => {
    const rig = makeSpringRig();
    const target = { hair: { rotationDeg: 45 } };
    let stateA = resetSecondaryMotionState(rig, { hair: { rotationDeg: 0 } });
    let stateB = resetSecondaryMotionState(rig, { hair: { rotationDeg: 0 } });
    let resultA = stepSecondaryMotion(rig, target, stateA, 1 / 30);
    stateA = resultA.state;
    for (let i = 0; i < 4; i += 1) {
      const frame = stepSecondaryMotion(rig, target, stateB, 1 / 120);
      stateB = frame.state;
    }
    resultA = stepSecondaryMotion(rig, target, stateA, 0);
    expect(resultA.state.bones.hair.rotation.value).toBeCloseTo(stateB.bones.hair.rotation.value, 8);
    expect(resultA.state.bones.hair.rotation.velocity).toBeCloseTo(stateB.bones.hair.rotation.velocity, 8);
  });

  it('returns a reusable empty state before the first active rig is sampled', () => {
    expect(createSecondaryMotionState()).toEqual({ accumulatorS: 0, bones: {}, tick: 0 });
  });
});

describe('Facial expression and speech animation', () => {
  it('converts expressions, blinks, and gaze into rig-local bone pose channels', () => {
    const rig = makeFacialRig();
    const result = evaluateFacialAnimation(rig, {
      expressions: { surprised: 1 },
      channels: { blinkLeft: 1, eyeLookX: 0.5 },
    });
    expect(result.channels.jawOpen).toBeCloseTo(0.8, 6);
    expect(result.poses.jaw.rotationDeg).toBeCloseTo(25.6, 6);
    expect(result.poses['left-eyelid'].rotationDeg).toBe(35);
    expect(result.poses['left-eye'].translateX).toBeCloseTo(1.5, 6);
    expect(result.matchedRoles).toContain('jaw');
    expect(result.matchedRoles).toContain('leftEyelid');
  });

  it('maps phoneme timing into coarticulated viseme weights and mouth poses', () => {
    const weights = sampleVisemesFromPhonemes([
      { phoneme: 'AA1', startMs: 100, endMs: 200 },
      { phoneme: 'M', startMs: 210, endMs: 260 },
    ], 75, 50);
    expect(weights.AA).toBeCloseTo(0.5, 6);
    expect(weights.MBP).toBe(0);

    const facial = evaluateFacialAnimation(makeFacialRig(), { visemes: { AA: 1 } });
    expect(facial.channels.jawOpen).toBe(1);
    expect(facial.poses.jaw.rotationDeg).toBe(32);
  });

  it('ignores malformed phoneme spans and safely clamps incoming channels', () => {
    const weights = sampleVisemesFromPhonemes([
      { phoneme: 'AA', startMs: 10, endMs: 10 },
      { phoneme: 'UNKNOWN', startMs: 0, endMs: 50 },
    ], 20);
    expect(weights).toEqual({});
    const facial = evaluateFacialAnimation(makeFacialRig(), {
      channels: { jawOpen: 99, eyeLookX: -99 },
    });
    expect(facial.channels.jawOpen).toBe(1);
    expect(facial.channels.eyeLookX).toBe(-1);
  });
});
