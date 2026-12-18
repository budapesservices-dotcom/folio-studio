import { describe, expect, it } from 'vitest';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import {
  composeAdditiveRigPoseMaps,
  createNativeCharacterRuntimeState,
  stepNativeCharacterRuntime,
} from '../src/engines/rig/nativeCharacterRuntime';

function makeBone(
  id: string,
  name: string,
  parentBoneId: string | null,
  joint: RigBone['joint']['type'],
  capabilities: RigBone['capabilities'] = {},
): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
    joint: { type: joint, limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
    capabilities,
  };
}

function makeRig(): RigDefinition {
  return {
    id: 'rig-runtime',
    name: 'Runtime Character',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [
      makeBone('root', 'Root', null, 'fixed'),
      makeBone('jaw', 'Jaw', 'root', 'hinge'),
      makeBone('hair', 'Hair Tip', 'root', 'hinge', { elasticSpring: true }),
    ],
    bindings: [],
  };
}

describe('Unified native character runtime', () => {
  it('composes facial pose as additive rather than destructive bone overrides', () => {
    const combined = composeAdditiveRigPoseMaps(
      {
        jaw: { rotationDeg: 20, translateY: 2, stretch: 1.2, squashStrength: 1 },
      },
      {
        jaw: { rotationDeg: 14, translateY: -3, stretch: 1.1, squashStrength: 1.4 },
      },
    );
    expect(combined.jaw.rotationDeg).toBe(34);
    expect(combined.jaw.translateY).toBe(-1);
    expect(combined.jaw.stretch).toBeCloseTo(1.32, 6);
    expect(combined.jaw.squashStrength).toBeCloseTo(1.4, 6);
  });

  it('composes keyboard input, buffered physics, state-machine triggers, facial controls, and FK', () => {
    const rig = makeRig();
    const initial = createNativeCharacterRuntimeState({
      x: 10,
      y: 80,
      width: 20,
      height: 20,
      grounded: true,
    });
    const result = stepNativeCharacterRuntime(
      rig,
      initial,
      {
        deltaMs: 10,
        pressedKeys: new Set(['d', ' ', 'f', 'shift']),
        colliders: [{ id: 'floor', x: -100, y: 100, width: 500, height: 40 }],
        facialControls: { jawOpen: 0.5 },
      },
      {
        physics: { gravity: 0, fixedStepMs: 10, jumpVelocity: 500 },
      },
    );

    expect(result.input.moveX).toBe(1);
    expect(result.state.physics.velocityY).toBe(-500);
    expect(result.stateMachineInput.triggers).toEqual(['jump', 'attack']);
    expect(result.stateMachineInput.parameters.isRunning).toBe(true);
    expect(result.stateMachineInput.parameters.grounded).toBe(false);
    expect(result.facialPose.poses.jaw.rotationDeg).toBe(14);
    expect(result.rigEvaluation.valid).toBe(true);
    expect(result.rigEvaluation.bonesById.jaw).toBeDefined();
  });

  it('turns held action buttons into one-shot triggers instead of repeating every frame', () => {
    const rig = makeRig();
    const initial = createNativeCharacterRuntimeState({
      width: 20,
      height: 20,
      grounded: true,
    });
    const frame = {
      deltaMs: 10,
      pressedKeys: new Set([' ', 'f', 'e']),
    };
    const first = stepNativeCharacterRuntime(rig, initial, frame, {
      physics: { gravity: 0, fixedStepMs: 10 },
    });
    const second = stepNativeCharacterRuntime(rig, first.state, frame, {
      physics: { gravity: 0, fixedStepMs: 10 },
    });

    expect(first.stateMachineInput.triggers).toEqual(['jump', 'attack', 'dash']);
    expect(second.stateMachineInput.triggers).toEqual([]);
    expect(second.state.physics.velocityY).toBe(first.state.physics.velocityY);
  });

  it('uses the same controller parameters for gamepad analog input and keyboard input', () => {
    const rig = makeRig();
    const initial = createNativeCharacterRuntimeState({ width: 20, height: 20 });
    const result = stepNativeCharacterRuntime(
      rig,
      initial,
      {
        deltaMs: 10,
        gamepads: [{
          index: 0,
          connected: true,
          axes: [0.8, 0, 0.25, -0.4],
          buttons: [{ pressed: true }, { pressed: true }],
        }],
      },
      { physics: { gravity: 0, fixedStepMs: 10 } },
    );
    expect(result.stateMachineInput.parameters.moveSpeed).toBeGreaterThan(0.7);
    expect(result.stateMachineInput.parameters.facing).toBe(1);
    expect(result.stateMachineInput.parameters.lookX).toBeGreaterThan(0);
    expect(result.stateMachineInput.triggers).toEqual(['jump', 'dash']);
  });

  it('composes facial overrides and secondary spring output over authored clip poses', () => {
    const rig = makeRig();
    const initial = createNativeCharacterRuntimeState({ width: 20, height: 20 });
    const options = {
      physics: { gravity: 0, fixedStepMs: 10 },
      secondaryMotion: {
        fixedStepMs: 10,
        maxSubSteps: 1,
        bones: { hair: { stiffness: 100, damping: 0 } },
      },
    };
    const neutral = stepNativeCharacterRuntime(
      rig,
      initial,
      { deltaMs: 10, animationPoses: { hair: { rotationDeg: 0 } } },
      options,
    );
    const animated = stepNativeCharacterRuntime(
      rig,
      neutral.state,
      {
        deltaMs: 10,
        animationPoses: { jaw: { rotationDeg: 5 }, hair: { rotationDeg: 90 } },
        facialControls: { jawOpen: 0.5 },
      },
      options,
    );

    expect(animated.rigPoses.jaw.rotationDeg).toBe(14);
    expect(animated.rigPoses.hair.rotationDeg).toBeGreaterThan(0);
    expect(animated.rigPoses.hair.rotationDeg).toBeLessThan(90);
    expect(animated.rigEvaluation.valid).toBe(true);
  });
});
