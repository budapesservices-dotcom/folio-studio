import { describe, expect, it } from 'vitest';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationStateMachine,
  type RigBone,
  type RigDefinition,
} from '../src/core/document/types';
import { createEmptyDocument } from '../src/core/document/factory';
import { isRigDefinition } from '../src/core/document/validation/rig';
import {
  applyAnalogDeadzone,
  createCharacterPhysicsState,
  createCharacterRuntimeState,
  createCharacterStateMachineRuntimeState,
  createSecondaryMotionRuntimeState,
  evaluateCharacterRootMotionVelocity,
  evaluateFacialAnimation,
  mapCharacterInputToStateMachine,
  remapCharacterInputBinding,
  resolveFacialVisemeFromPhoneme,
  sampleCharacterInput,
  stepCharacterController,
  stepCharacterRuntimeOnDocument,
  stepSecondaryMotion,
} from '../src/engines/animation';

function makeBone(
  id: string,
  name: string,
  parentBoneId: string | null,
  capabilities: RigBone['capabilities'] = {},
): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 24 },
    joint: { type: 'free' },
    capabilities,
  };
}

function makeRig(bones: RigBone[]): RigDefinition {
  return {
    id: 'rig-character',
    name: 'Character',
    schemaVersion: 1,
    rootBoneId: bones[0]?.id ?? 'root',
    rootAnchor: { x: 0, y: 0 },
    bones,
    bindings: [],
  };
}

describe('FOLIO character runtime maturity', () => {
  it('runs elasticSpring as a bounded, deterministic fixed-step secondary motion stage', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null, {
        elasticSpring: true,
        spring: { stiffness: 180, damping: 18, mass: 1, maxRotationDeg: 30 },
      }),
    ]);
    const initialized = stepSecondaryMotion(rig, { root: { rotationDeg: 0 } }, undefined, 0);
    const first = stepSecondaryMotion(
      rig,
      { root: { rotationDeg: 45, translateX: 20, translateY: 0 } },
      initialized.state,
      1000 / 30,
    );
    expect(first.simulatedSteps).toBe(4);
    expect(first.poses.root.rotationDeg).toBeGreaterThan(0);
    expect(first.poses.root.rotationDeg).toBeLessThan(45);
    expect(first.poses.root.translateX).toBeGreaterThan(0);
    expect(first.state.bones.root.rotationDeg - 45).toBeGreaterThanOrEqual(-30);

    let sixtyHz = createSecondaryMotionRuntimeState(rig.id);
    let oneTwentyHz = createSecondaryMotionRuntimeState(rig.id);
    sixtyHz = stepSecondaryMotion(rig, { root: { rotationDeg: 0 } }, sixtyHz, 0).state;
    oneTwentyHz = stepSecondaryMotion(rig, { root: { rotationDeg: 0 } }, oneTwentyHz, 0).state;
    for (let frame = 0; frame < 60; frame += 1) {
      sixtyHz = stepSecondaryMotion(rig, { root: { rotationDeg: 30 } }, sixtyHz, 1000 / 60).state;
    }
    for (let frame = 0; frame < 120; frame += 1) {
      oneTwentyHz = stepSecondaryMotion(rig, { root: { rotationDeg: 30 } }, oneTwentyHz, 1000 / 120).state;
    }
    expect(sixtyHz.tick).toBe(120);
    expect(oneTwentyHz.tick).toBe(120);
    expect(sixtyHz.bones.root.rotationDeg).toBeCloseTo(oneTwentyHz.bones.root.rotationDeg, 5);
  });

  it('detects ground contact, jumps, resolves swept wall collisions and consumes root motion', () => {
    const floor = { id: 'floor', x: 0, y: 100, width: 300, height: 40 };
    const start = createCharacterPhysicsState({
      x: 20, y: 60, width: 20, height: 40, velocityX: 0, velocityY: 0,
    });
    const grounded = stepCharacterController(start, { dtMs: 1000 / 60 }, [floor]);
    expect(grounded.state.body.grounded).toBe(true);
    expect(grounded.state.body.y).toBeCloseTo(60, 3);

    const jumped = stepCharacterController(
      grounded.state,
      { dtMs: 1000 / 60, jumpPressed: true, moveX: 1 },
      [floor],
    );
    expect(jumped.events.jumped).toBe(true);
    expect(jumped.state.body.grounded).toBe(false);
    expect(jumped.state.body.velocityY).toBeLessThan(0);

    const wallStart = createCharacterPhysicsState({
      x: 10, y: 40, width: 20, height: 40, velocityX: 0, velocityY: 0, grounded: true,
    });
    const wall = { id: 'wall', x: 40, y: 0, width: 10, height: 160 };
    const hitWall = stepCharacterController(
      wallStart,
      { dtMs: 100, moveX: 1, rootMotionVelocityX: 80 },
      [wall],
      { moveSpeed: 400, acceleration: 10000, gravity: 0 },
    );
    expect(hitWall.events.hitWall).toBe(true);
    expect(hitWall.state.body.x + hitWall.state.body.width).toBeCloseTo(40, 3);
  });

  it('normalizes deadzones, combines keyboard and gamepad bindings and maps parameters by ID', () => {
    expect(applyAnalogDeadzone(0.1, 0.2)).toBe(0);
    expect(applyAnalogDeadzone(-0.6, 0.2)).toBeCloseTo(-0.5, 5);

    const bindings = {
      moveX: [
        { device: 'gamepad-axis' as const, axis: 0, deadzone: 0.2 },
        { device: 'keyboard' as const, code: 'KeyA' },
      ],
      jump: [
        { device: 'gamepad-button' as const, button: 0 },
        { device: 'keyboard' as const, code: 'Space' },
      ],
    };
    const snapshot = sampleCharacterInput(
      bindings,
      new Set(['Space']),
      [{
        index: 0,
        connected: true,
        axes: [-0.6],
        buttons: [{ pressed: false, value: 0 }],
      }],
    );
    expect(snapshot.moveX).toBeCloseTo(-0.5, 5);
    expect(snapshot.jump).toBe(true);

    const remapped = remapCharacterInputBinding(
      bindings,
      'jump',
      { device: 'gamepad-button', button: 1, gamepadIndex: 0 },
      'append',
    );
    expect(remapped.jump).toHaveLength(3);

    const machine = {
      parameters: [
        { id: 'param-horizontal', name: 'Horizontal', type: 'number', defaultValue: 0, min: -1, max: 1 },
        { id: 'param-jump', name: 'Jump', type: 'trigger' },
      ],
    } as unknown as AnimationStateMachine;
    const mapped = mapCharacterInputToStateMachine(machine, snapshot, {
      moveX: 'param-horizontal',
      jump: 'param-jump',
    });
    expect(mapped.parameters['param-horizontal']).toBeCloseTo(-0.5, 5);
    expect(mapped.triggers).toEqual(['param-jump']);
    const held = mapCharacterInputToStateMachine(machine, snapshot, {
      moveX: 'param-horizontal',
      jump: 'param-jump',
    }, snapshot);
    expect(held.triggers).toEqual([]);
  });

  
  it('round-trips validated per-bone spring tuning without changing the rig schema version', () => {
    const valid = makeRig([
      makeBone('root', 'Root', null, {
        elasticSpring: true,
        spring: { stiffness: 250, damping: 24, mass: 1.2, maxRotationDeg: 45, gravityY: 180 },
      }),
    ]);
    expect(valid.schemaVersion).toBe(1);
    expect(isRigDefinition(valid)).toBe(true);

    const invalid = makeRig([
      makeBone('root', 'Root', null, {
        elasticSpring: true,
        spring: { stiffness: 2501 },
      }),
    ]);
    expect(isRigDefinition(invalid)).toBe(false);
  });



  it('derives rotated root-motion velocity from the active clip root track', () => {
    const rig = {
      ...makeRig([makeBone('root', 'Root', null)]),
      rootAnchor: { x: 0, y: 0, rotationDeg: 90 },
    };
    const document = { ...createEmptyDocument('Root Motion'), rigs: [rig] };
    const clip = {
      id: 'clip-root-motion',
      name: 'Root Motion',
      pageId: 'page-character',
      durationMs: 1000,
      loop: true,
      autoplay: false,
      tracks: [],
      boneTracks: [{
        id: 'root-motion-track',
        rigId: rig.id,
        boneId: rig.rootBoneId,
        keyframes: [
          { id: 'root-start', timeMs: 0, pose: { translateX: 0, translateY: 0 }, easing: 'linear' as const },
          { id: 'root-end', timeMs: 1000, pose: { translateX: 100, translateY: 0 }, easing: 'linear' as const },
        ],
      }],
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const machine: AnimationStateMachine = {
      id: 'sm-root-motion',
      name: 'Root Motion',
      schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
      pageId: 'page-character',
      enabled: true,
      defaultStateId: 'walk',
      parameters: [],
      states: [{ id: 'walk', name: 'Walk', clipId: clip.id, playbackMode: 'loop' }],
      transitions: [],
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const velocity = evaluateCharacterRootMotionVelocity(
      document,
      [clip],
      machine,
      createCharacterStateMachineRuntimeState(machine),
      rig.id,
      100,
    );
    expect(velocity.x).toBeCloseTo(0, 5);
    expect(velocity.y).toBeCloseTo(100, 3);
  });

  it('connects keyboard/gamepad actions and collision events to the State Machine in one character step', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null, { elasticSpring: true }),
    ]);
    const document = { ...createEmptyDocument('Character Runtime'), rigs: [rig] };
    const machine: AnimationStateMachine = {
      id: 'sm-character',
      name: 'Character',
      schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
      pageId: 'page-character',
      enabled: true,
      defaultStateId: 'idle',
      parameters: [
        { id: 'move-x', name: 'Move X', type: 'number', defaultValue: 0, min: -1, max: 1 },
        { id: 'grounded', name: 'Grounded', type: 'boolean', defaultValue: false },
        { id: 'jump', name: 'Jump', type: 'trigger' },
      ],
      states: [
        { id: 'idle', name: 'Idle', clipId: null },
        { id: 'jumping', name: 'Jumping', clipId: null },
      ],
      transitions: [{
        id: 'idle-jump',
        fromStateId: 'idle',
        toStateId: 'jumping',
        priority: 1,
        hasExitTime: false,
        durationMs: 0,
        conditions: [{ id: 'jump-fired', parameterId: 'jump', op: 'fired' }],
      }],
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
    };
    const previousCharacterState = createCharacterRuntimeState({
      x: 20, y: 60, width: 20, height: 40, velocityX: 0, velocityY: 0, grounded: true,
    }, document);
    const previousMachineState = createCharacterStateMachineRuntimeState(machine);
    const result = stepCharacterRuntimeOnDocument(
      document,
      [],
      machine,
      previousMachineState,
      previousCharacterState,
      {
        dtMs: 1000 / 60,
        keyboardCodes: new Set(['Space', 'KeyD']),
        colliders: [{ id: 'floor', x: 0, y: 100, width: 300, height: 40 }],
      },
      {
        inputBindings: {
          moveX: [{ device: 'keyboard', code: 'KeyD' }],
          jump: [{ device: 'keyboard', code: 'Space' }],
        },
        actionParameterMap: { jump: 'jump' },
        physicsParameterMap: { moveX: 'move-x', grounded: 'grounded' },
        physicsEventParameterMap: { jumped: 'jump' },
      },
    );

    expect(result.nextState.activeStateId).toBe('jumping');
    expect(result.nextState.parameters['move-x']).toBeGreaterThan(0);
    expect(result.nextCharacterState.physics.body.grounded).toBe(false);
    expect(result.physicsEvents.jumped).toBe(true);
    expect(result.nextCharacterState.secondaryMotionStatesByRigId['rig-character']).toBeDefined();
  });

  it('drives facial expressions, independent blinks, jaw and phoneme-to-viseme poses from inferred rig roles', () => {
    const rig = makeRig([
      makeBone('root', 'Root', null),
      makeBone('left-lid', 'Left Eyelid', 'root'),
      makeBone('right-lid', 'Right Eyelid', 'root'),
      makeBone('left-brow', 'Left Eyebrow', 'root'),
      makeBone('right-brow', 'Right Eyebrow', 'root'),
      makeBone('jaw', 'Jaw', 'root'),
      makeBone('mouth', 'Mouth', 'root'),
    ]);
    const poses = evaluateFacialAnimation(rig, {
      expression: 'surprised',
      blinkLeft: 0.5,
      blinkRight: 0.25,
      viseme: 'A',
      visemeWeight: 1,
    });
    expect(poses['left-lid'].rotationDeg).toBeCloseTo(36, 5);
    expect(poses['right-lid'].rotationDeg).toBeCloseTo(-18, 5);
    expect(poses.jaw.rotationDeg).toBeCloseTo(46, 5);
    expect(poses.mouth.translateY).toBeCloseTo(9, 5);
    expect(resolveFacialVisemeFromPhoneme('AH0')).toBe('A');
    expect(resolveFacialVisemeFromPhoneme('B')).toBe('MBP');
  });
});
