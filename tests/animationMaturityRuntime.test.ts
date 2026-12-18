import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/core/document/factory';
import type { AnimationStateMachine, FolioDocument, RigBone, RigDefinition } from '../src/core/document/types';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  applyCharacterControllerOutputToStateMachine,
  applyGamepadDeadzone,
  createBrowserCharacterInputDeviceBridge,
  createBrowserCharacterControllerRuntime,
  resolveCharacterInput,
  stepCharacterControllerRuntime,
  evaluateDocumentWithRigsAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateFacialAnimationForRigs,
  createStateMachineRuntimeState,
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

    const decayed = stepCharacterPhysics(
      createCharacterPhysicsState({ coyoteTimerS: 0.05 }),
      {},
      [],
      1 / 120,
      { gravityY: 0, fixedStepS: 1 / 120 },
    );
    expect(decayed.state.coyoteTimerS).toBeCloseTo(0.05 - 1 / 120, 8);
  });

  it('keeps feet fixed while crouching and refuses to stand beneath a low ceiling', () => {
    const config = {
      bodyWidth: 20,
      bodyHeight: 60,
      crouchBodyHeight: 30,
      gravityY: 1000,
      fixedStepS: 1 / 120,
    };
    const floorCollider: CharacterAabbCollider = {
      id: 'floor',
      minX: 0,
      minY: 100,
      maxX: 200,
      maxY: 200,
    };
    const lowCeiling: CharacterAabbCollider = {
      id: 'ceiling',
      minX: 0,
      minY: 40,
      maxX: 100,
      maxY: 55,
    };

    const standing = createCharacterPhysicsState({ x: 10, y: 40, grounded: true });
    const crouched = stepCharacterPhysics(
      standing,
      { crouching: true },
      [floorCollider],
      1 / 60,
      config,
    );
    expect(crouched.state.crouching).toBe(true);
    expect(crouched.state.y).toBeCloseTo(70, 5);
    expect(crouched.state.y + config.crouchBodyHeight).toBeCloseTo(100, 5);
    expect(deriveCharacterAnimationParameters(crouched.state).isCrouching).toBe(true);

    const blockedStand = stepCharacterPhysics(
      crouched.state,
      {},
      [floorCollider, lowCeiling],
      1 / 60,
      config,
    );
    expect(blockedStand.state.crouching).toBe(true);
    expect(blockedStand.state.y).toBeCloseTo(70, 5);

    const clearStand = stepCharacterPhysics(
      blockedStand.state,
      {},
      [floorCollider],
      1 / 60,
      config,
    );
    expect(clearStand.state.crouching).toBe(false);
    expect(clearStand.state.y).toBeCloseTo(40, 5);
    expect(clearStand.state.y + config.bodyHeight).toBeCloseTo(100, 5);
  });

  it('lets characters jump through one-way platforms but land on them from above', () => {
    const platform: CharacterAabbCollider = {
      id: 'platform-one-way',
      kind: 'oneWay',
      minX: -100,
      minY: 100,
      maxX: 100,
      maxY: 110,
    };
    const config = { bodyWidth: 20, bodyHeight: 20, gravityY: 0, fixedStepS: 1 / 120 };
    const ascending = stepCharacterPhysics(
      createCharacterPhysicsState({ x: 0, y: 120, velocityY: -300 }),
      {},
      [platform],
      1 / 60,
      config,
    );
    expect(ascending.state.y).toBeLessThan(120);
    expect(ascending.state.grounded).toBe(false);

    const descending = stepCharacterPhysics(
      createCharacterPhysicsState({ x: 0, y: 60, velocityY: 600 }),
      {},
      [platform],
      1 / 30,
      config,
    );
    expect(descending.state.y).toBeCloseTo(80, 6);
    expect(descending.state.grounded).toBe(true);

    const droppedThrough = stepCharacterPhysics(
      createCharacterPhysicsState({ x: 0, y: 80, grounded: true }),
      { dropThrough: true },
      [platform],
      1 / 60,
      { ...config, gravityY: 900 },
    );
    expect(droppedThrough.state.y).toBeGreaterThan(80);
    expect(droppedThrough.state.grounded).toBe(false);
  });

  it('emits deterministic enter and exit events for environment sensors', () => {
    const sensor: CharacterAabbCollider = {
      id: 'checkpoint-zone',
      kind: 'sensor',
      minX: 10,
      minY: 10,
      maxX: 30,
      maxY: 30,
    };
    const config = { bodyWidth: 20, bodyHeight: 20, gravityY: 0 };
    const entered = stepCharacterPhysics(
      createCharacterPhysicsState({ x: 0, y: 0 }),
      {},
      [sensor],
      1 / 60,
      config,
    );
    expect(entered.events.enteredSensorIds).toEqual(['checkpoint-zone']);
    expect(entered.state.overlappingSensorIds).toEqual(['checkpoint-zone']);

    const stayed = stepCharacterPhysics(entered.state, {}, [sensor], 1 / 60, config);
    expect(stayed.events.enteredSensorIds).toEqual([]);
    expect(stayed.events.exitedSensorIds).toEqual([]);

    const exited = stepCharacterPhysics(
      stayed.state,
      {},
      [sensor],
      1 / 60,
      config,
      { x: 40, y: 0 },
    );
    expect(exited.events.exitedSensorIds).toEqual(['checkpoint-zone']);
    expect(exited.state.overlappingSensorIds).toEqual([]);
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

  it('preserves a jump edge across a partial frame when jump buffering is set to zero', () => {
    const config = { fixedStepS: 1 / 120, jumpBufferTimeS: 0, gravityY: 0 };
    const initial = createCharacterPhysicsState({ grounded: true });
    const partial = stepCharacterPhysics(initial, { jumpPressed: true }, [], 1 / 240, config);
    expect(partial.substeps).toBe(0);
    expect(partial.state.jumpPending).toBe(true);

    const completed = stepCharacterPhysics(partial.state, {}, [], 1 / 120, config);
    expect(completed.events.jumped).toBe(true);
    expect(completed.state.jumpPending).toBe(false);
    expect(completed.state.velocityY).toBeLessThan(0);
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

describe('Browser Character Controller lifecycle', () => {
  it('polls devices, simulates world collision, and commits locomotion/triggers to permanent parameter IDs', () => {
    const listeners = new Map<string, EventListener>();
    const target = {
      addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    };
    const machine: AnimationStateMachine = {
      id: 'browser-character',
      name: 'Browser Character',
      schemaVersion: 1,
      pageId: 'page-browser-character',
      enabled: true,
      defaultStateId: 'idle',
      parameters: [
        { id: 'speed-id', name: 'moveSpeed', type: 'number', defaultValue: 0 },
        { id: 'facing-id', name: 'facing', type: 'number', defaultValue: 1 },
        { id: 'grounded-id', name: 'grounded', type: 'boolean', defaultValue: true },
        { id: 'vertical-id', name: 'verticalSpeed', type: 'number', defaultValue: 0 },
        { id: 'running-id', name: 'isRunning', type: 'boolean', defaultValue: false },
        { id: 'crouching-id', name: 'isCrouching', type: 'boolean', defaultValue: false },
        { id: 'jump-id', name: 'jump', type: 'trigger' },
        { id: 'dash-id', name: 'dash', type: 'trigger' },
        { id: 'attack-id', name: 'attack', type: 'trigger' },
      ],
      states: [{ id: 'idle', name: 'Idle', clipId: null }],
      transitions: [],
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const controller = createBrowserCharacterControllerRuntime({
      keyboardTarget: target,
      gamepadSource: {
        getGamepads: () => [{
          id: 'connected-pad',
          axes: [1, 0],
          buttons: [
            { pressed: true, value: 1 },
            { pressed: true, value: 1 },
            { pressed: false, value: 0 },
          ],
        }],
      },
      machine,
      colliders: [{
        id: 'ground',
        minX: -100,
        minY: 100,
        maxX: 200,
        maxY: 200,
      }],
      physicsConfig: { bodyWidth: 20, bodyHeight: 20, gravityY: 900 },
      initialPhysicsState: createCharacterPhysicsState({ x: 0, y: 80, grounded: true }),
    });

    const frame = controller.step(1 / 60);
    expect(frame.lastInput.gamepads).toHaveLength(1);
    expect(frame.physicsState.x).toBeGreaterThan(0);
    expect(frame.physicsState.grounded).toBe(false);
    expect(frame.stateMachineState.parameters['speed-id']).toBeGreaterThan(0);
    expect(frame.stateMachineState.parameters['grounded-id']).toBe(false);
    expect(frame.stateMachineState.pendingTriggers).toEqual(['jump-id', 'dash-id']);
    expect(frame.lastControllerResult?.physics.events.jumped).toBe(true);

    const reset = controller.reset();
    expect(reset.physicsState.x).toBe(0);
    expect(reset.physicsState.y).toBe(80);
    expect(reset.physicsState.grounded).toBe(true);
    expect(reset.stateMachineState.pendingTriggers).toEqual([]);

    controller.dispose();
    expect(controller.step(1 / 60)).toEqual(controller.getSnapshot());
    expect(listeners.size).toBe(0);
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

  it('runs spring state through the Unified Motion Runtime before FK and Path Skinning', () => {
    const blank = createBlankProject('Secondary Motion Pipeline');
    const document: FolioDocument = {
      ...blank.pages[0].document,
      rigs: [makeSpringRig()],
    };

    const seeded = evaluateDocumentWithRigsAtTime(
      document,
      undefined,
      0,
      { 'rig-spring': { hair: { rotationDeg: 0 } } },
      { secondaryMotionDeltaSeconds: 0 },
    );
    expect(seeded.secondaryMotionStates?.['rig-spring'].bones.hair.rotation.initialized).toBe(true);

    const advanced = evaluateDocumentWithRigsAtTime(
      document,
      undefined,
      16.67,
      { 'rig-spring': { hair: { rotationDeg: 60 } } },
      {
        secondaryMotionDeltaSeconds: 1 / 30,
        secondaryMotionStates: seeded.secondaryMotionStates,
      },
    );
    const hair = advanced.rigs.results[0].bonesById.hair;
    expect(hair.worldRotationDeg).toBeGreaterThan(0);
    expect(hair.worldRotationDeg).toBeLessThan(60);
    expect(advanced.secondaryMotionStates?.['rig-spring'].tick).toBe(4);
    expect(document.rigs?.[0].bones[1].restPose.rotationDeg).toBe(0);
  });

  it('keeps spring snapshots isolated for separate Component Instance paths', () => {
    const blank = createBlankProject('Secondary Motion Component');
    const component = {
      id: 'component-spring',
      name: 'Spring Component',
      document: { ...blank.pages[0].document, rigs: [makeSpringRig()] },
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };

    const first = evaluateComponentInstanceWithRigsAtTime(
      component,
      'instance-a',
      0,
      {},
      { secondaryMotionDeltaSeconds: 0 },
    );
    const second = evaluateComponentInstanceWithRigsAtTime(
      component,
      'instance-b',
      0,
      {},
      { secondaryMotionDeltaSeconds: 0 },
    );
    expect(Object.keys(first.secondaryMotionStates ?? {})).toContain('instance-a__rig-spring');
    expect(Object.keys(second.secondaryMotionStates ?? {})).toContain('instance-b__rig-spring');
    expect(first.secondaryMotionStates).not.toBe(second.secondaryMotionStates);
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
    expect(weights.MBP ?? 0).toBe(0);

    const facial = evaluateFacialAnimation(makeFacialRig(), { visemes: { AA: 1 } });
    expect(facial.channels.jawOpen).toBe(1);
    expect(facial.poses.jaw.rotationDeg).toBe(32);
  });

  it('adds facial transform channels on top of authored clip poses instead of replacing them', () => {
    const rig = makeFacialRig();
    const composed = evaluateFacialAnimationForRigs(
      [rig],
      { 'rig-face': { jaw: { rotationDeg: 10, translateX: 2 }, 'left-eye': { translateX: 4 } } },
      {
        'rig-face': {
          expressions: { surprised: 1 },
          channels: { eyeLookX: 0.5 },
        },
      },
    );
    expect(composed['rig-face'].jaw.rotationDeg).toBeCloseTo(35.6, 6);
    expect(composed['rig-face'].jaw.translateX).toBe(2);
    expect(composed['rig-face']['left-eye'].translateX).toBeCloseTo(5.5, 6);
  });

  it('applies facial animation inputs in the Unified Motion Runtime before FK evaluation', () => {
    const blank = createBlankProject('Facial Motion Pipeline');
    const document: FolioDocument = {
      ...blank.pages[0].document,
      rigs: [makeFacialRig()],
    };
    const evaluated = evaluateDocumentWithRigsAtTime(
      document,
      undefined,
      0,
      {},
      {
        facialAnimationInputsByRigId: {
          'rig-face': {
            expressions: { surprised: 1 },
            channels: { blinkLeft: 1, eyeLookX: 0.5 },
          },
        },
      },
    );
    expect(evaluated.rigs.results[0].bonesById.jaw.worldRotationDeg).toBeCloseTo(25.6, 6);
    expect(evaluated.rigs.results[0].bonesById['left-eyelid'].worldRotationDeg).toBeCloseTo(35, 6);
    expect(evaluated.rigs.results[0].bonesById['left-eye'].headX).not.toBe(0);
  });

  it('applies facial animation inputs inside an isolated Component Instance evaluator', () => {
    const blank = createBlankProject('Facial Component Pipeline');
    const component = {
      id: 'component-face',
      name: 'Facial Component',
      document: {
        ...blank.pages[0].document,
        rigs: [makeFacialRig()],
      },
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const evaluated = evaluateComponentInstanceWithRigsAtTime(
      component,
      'instance-face',
      0,
      {},
      {
        facialAnimationInputsByRigId: {
          'rig-face': { expressions: { happy: 1 } },
        },
      },
    );
    const jaw = Object.values(evaluated.rigs.results[0].bonesById)
      .find((bone) => bone.boneId === 'jaw');
    expect(jaw?.scopedBoneId).toBe('instance-face__jaw');
    expect(jaw?.worldRotationDeg).toBeCloseTo(0, 6);
    const mouth = Object.values(evaluated.rigs.results[0].bonesById)
      .find((bone) => bone.boneId === 'mouth');
    expect(mouth?.headX).not.toBe(0);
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


describe('Character controller browser and State Machine adapters', () => {
  it('reads keyboard events and live multi-gamepad snapshots from injected browser hosts', () => {
    const listeners = new Map<string, EventListener>();
    const removed: string[] = [];
    const target = {
      addEventListener: (type: string, listener: EventListener) => listeners.set(type, listener),
      removeEventListener: (type: string) => { removed.push(type); listeners.delete(type); },
    };
    const gamepadSource = {
      getGamepads: () => [{
        id: 'Browser Gamepad',
        axes: [0.75, -0.25],
        buttons: [
          { pressed: true, value: 1 },
          { pressed: false, value: 0.4 },
        ],
      }],
    };
    const bridge = createBrowserCharacterInputDeviceBridge(target, gamepadSource);

    listeners.get('keydown')?.({ key: ' ' } as unknown as Event);
    const snapshot = bridge.readSnapshot();
    expect(snapshot.keysDown).toContain(' ');
    expect(snapshot.gamepads).toEqual([{
      id: 'Browser Gamepad',
      axes: [0.75, -0.25],
      buttons: [1, 0.4],
    }]);

    listeners.get('keyup')?.({ key: ' ' } as unknown as Event);
    expect(bridge.readSnapshot().keysDown).toEqual([]);
    listeners.get('keydown')?.({ key: 'a' } as unknown as Event);
    listeners.get('blur')?.({} as Event);
    expect(bridge.readSnapshot().keysDown).toEqual([]);

    bridge.dispose();
    expect(removed).toEqual(['keydown', 'keyup', 'blur']);
    expect(bridge.readSnapshot()).toEqual({ keysDown: [], gamepads: [] });
  });

  it('writes controller locomotion to permanent State Machine parameter IDs and fires edge triggers', () => {
    const machine: AnimationStateMachine = {
      id: 'machine-character',
      name: 'Character',
      schemaVersion: 1,
      pageId: 'page-character',
      enabled: true,
      defaultStateId: 'idle',
      parameters: [
        { id: 'param-speed', name: 'moveSpeed', type: 'number', defaultValue: 0, min: 0, max: 1000 },
        { id: 'param-facing', name: 'facing', type: 'number', defaultValue: 1, min: -1, max: 1 },
        { id: 'param-grounded', name: 'grounded', type: 'boolean', defaultValue: true },
        { id: 'param-vertical', name: 'verticalSpeed', type: 'number', defaultValue: 0 },
        { id: 'param-run', name: 'isRunning', type: 'boolean', defaultValue: false },
        { id: 'param-crouch', name: 'isCrouching', type: 'boolean', defaultValue: false },
        { id: 'param-jump', name: 'jump', type: 'trigger' },
        { id: 'param-dash', name: 'dash', type: 'trigger' },
        { id: 'param-attack', name: 'attack', type: 'trigger' },
      ],
      states: [{ id: 'idle', name: 'Idle', clipId: null }],
      transitions: [],
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const runtime = stepCharacterControllerRuntime(
      createCharacterPhysicsState({ x: 0, y: 80, grounded: true }),
      undefined,
      { keysDown: ['space', 'e'] },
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
    const initialState = createStateMachineRuntimeState(machine);
    const output = applyCharacterControllerOutputToStateMachine(machine, initialState, runtime);

    expect(output.state.parameters['param-speed']).toBe(0);
    expect(output.state.parameters['param-grounded']).toBe(false);
    expect(output.firedTriggerIds).toEqual(['param-jump', 'param-dash']);
    expect(output.state.pendingTriggers).toEqual(['param-jump', 'param-dash']);
  });
});
