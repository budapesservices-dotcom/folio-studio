import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  createRectNode,
} from '../src/core/document/factory';
import type {
  AnimationClip,
  AnimationStateMachine,
  RigDefinition,
} from '../src/core/document/types';
import {
  createStateMachineRuntimeState,
  evaluateStateMachineOnDocument,
  stepCharacterRuntimePlayback,
  type CharacterRuntimePlaybackState,
} from '../src/engines/animation';
import { createCharacterPhysicsState, DEFAULT_CHARACTER_PHYSICS_CONFIG } from '../src/engines/physics';

const NOW = '2026-12-01T00:00:00.000Z';

function makeRig(id = 'rig-character'): RigDefinition {
  return {
    id,
    name: 'Character',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 40, y: 30 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 100 },
      joint: { type: 'free' },
      capabilities: {},
    }],
    bindings: [],
  };
}

function makeClip(): AnimationClip {
  return {
    id: 'walk',
    name: 'Walk',
    pageId: 'page-1',
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [],
    boneTracks: [{
      id: 'walk-root-track',
      rigId: 'rig-character',
      boneId: 'root',
      keyframes: [
        { id: 'walk-start', timeMs: 0, pose: { translateX: 0, translateY: 0 }, easing: 'linear' },
        { id: 'walk-end', timeMs: 1000, pose: { translateX: 100, translateY: 0 }, easing: 'linear' },
      ],
    }],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeMachine(
  overrides: Partial<AnimationStateMachine> = {},
): AnimationStateMachine {
  const physics = {
    ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
    enabled: true,
    rigId: 'rig-character',
    keyBindings: {
      left: 'a,arrowleft',
      right: 'd,arrowright',
      run: 'shift',
      jump: 'space',
      crouch: 'c',
      attack: 'f',
      dash: 'e',
    },
  };
  return {
    id: 'machine-character',
    name: 'Character Controller',
    schemaVersion: 1,
    pageId: 'page-1',
    enabled: true,
    defaultStateId: 'walk-state',
    parameters: [
      { id: 'p-speed', name: 'moveSpeed', type: 'number', defaultValue: 0, min: 0, max: 1000 },
      { id: 'p-grounded', name: 'grounded', type: 'boolean', defaultValue: false },
      { id: 'p-jump', name: 'jump', type: 'trigger' },
    ],
    states: [{ id: 'walk-state', name: 'Walk', clipId: 'walk', speed: 1, playbackMode: 'loop' }],
    transitions: [],
    characterPhysics: physics,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as AnimationStateMachine;
}

describe('Character Runtime live playback bridge', () => {
  it.each(['follow', 'aim'] as const)(
    'evaluates %s constraints in a clipless rest state in the editor runtime',
    (kind) => {
      const rig = makeRig();
      const document = {
        ...createEmptyDocument('Constraint-only Character'),
        id: 'constraint-only-character-document',
        rigs: [rig],
        nodes: [],
      };
      const pointConstraint = {
        id: 'constraint-only-' + kind,
        name: kind === 'aim' ? 'Aim Only' : 'Follow Only',
        rigId: rig.id,
        boneId: 'root',
        targetXParameterId: 'target-x',
        targetYParameterId: 'target-y',
        enabled: true,
        weight: 1,
        ...(kind === 'follow' ? { maxIterations: 32, tolerancePx: 0.1, damping: 1 } : {}),
      };
      const machine = makeMachine({
        defaultStateId: 'rest',
        characterPhysics: undefined,
        parameters: [
          { id: 'target-x', name: 'Target X', type: 'number', defaultValue: 40 },
          { id: 'target-y', name: 'Target Y', type: 'number', defaultValue: 130 },
        ],
        states: [{ id: 'rest', name: 'Rest', clipId: null, playbackMode: 'hold', speed: 1 }],
        transitions: [],
        ...(kind === 'aim' ? { aimConstraints: [pointConstraint] } : { followConstraints: [pointConstraint] }),
      });

      const evaluated = evaluateStateMachineOnDocument(
        document,
        [],
        machine,
        createStateMachineRuntimeState(machine),
        0,
      );

      expect(evaluated.blendedBonePoses[rig.id]?.root?.rotationDeg).toBeCloseTo(90, 2);
    },
  );

  it('isolates transient character physics state by stable component instance path', () => {
    const rig = makeRig();
    const document = {
      ...createEmptyDocument('Character'),
      id: 'document-character',
      width: 1200,
      height: 800,
      rigs: [rig],
      nodes: [],
    };
    const machine = makeMachine();
    const spawn = {
      x: rig.rootAnchor.x,
      y: rig.rootAnchor.y + DEFAULT_CHARACTER_PHYSICS_CONFIG.body.height / 2,
    };
    const emptyInput = {
      moveX: 0, moveY: 0, lookX: 0, lookY: 0,
      jump: false, run: false, crouch: false, dash: false, attack: false, interact: false,
    };
    const priorInstanceState: CharacterRuntimePlaybackState = {
      machineId: machine.id,
      instancePath: 'component:player-one',
      rigId: rig.id,
      baseRootAnchor: { ...rig.rootAnchor },
      physicsState: {
        ...createCharacterPhysicsState(spawn),
        position: { x: 900, y: spawn.y },
      },
      previousInput: emptyInput,
      previousColliderPositionsById: {},
    };

    const sameInstance = stepCharacterRuntimePlayback({
      document,
      clips: [],
      machine,
      runtimeState: createStateMachineRuntimeState(machine),
      deltaMs: 0,
      inputFrame: { keyboardCodes: new Set(), gamepads: [] },
      instancePath: 'component:player-one',
      previousState: priorInstanceState,
    });
    const siblingInstance = stepCharacterRuntimePlayback({
      document,
      clips: [],
      machine,
      runtimeState: createStateMachineRuntimeState(machine),
      deltaMs: 0,
      inputFrame: { keyboardCodes: new Set(), gamepads: [] },
      instancePath: 'component:player-two',
      previousState: priorInstanceState,
    });

    expect(sameInstance.nextState?.instancePath).toBe('component:player-one');
    expect(sameInstance.document.rigs?.[0].rootAnchor.x).toBeCloseTo(900, 5);
    expect(siblingInstance.nextState?.instancePath).toBe('component:player-two');
    expect(siblingInstance.document.rigs?.[0].rootAnchor.x).toBeCloseTo(rig.rootAnchor.x, 5);
  });

  it('applies sampled root displacement through canonical physics and returns the consumed rig ID', () => {
    const rig = makeRig();
    const document = {
      ...createEmptyDocument('Character'),
      id: 'document-character',
      width: 1200,
      height: 800,
      rigs: [rig],
      nodes: [],
    };
    const machine = makeMachine();
    const runtime = createStateMachineRuntimeState(machine);
    const result = stepCharacterRuntimePlayback({
      document,
      clips: [makeClip()],
      machine,
      runtimeState: runtime,
      deltaMs: 100,
      inputFrame: { keyboardCodes: new Set(), gamepads: [] },
    });

    expect(result.physicsResult?.rootMotion.applied.x).toBeCloseTo(10, 5);
    expect(result.physicsResult?.rootMotion.blocked.x).toBeCloseTo(0, 5);
    expect(result.consumedRootMotionRigId).toBe(rig.id);
    expect(result.document.rigs?.[0].rootAnchor.x).toBeCloseTo(50, 5);
    // Physics owns the displacement now; the evaluated bone pose must not apply it again.
    expect(result.evaluation.blendedBonePoses[rig.id]?.root?.translateX).toBe(0);
    expect(result.evaluation.blendedBonePoses[rig.id]?.root?.translateY).toBe(0);
    expect(result.nextState?.physicsState).toBeTruthy();
  });

  it('resolves the legacy key map and passes the jump rising edge into physics', () => {
    const rig = makeRig();
    const document = {
      ...createEmptyDocument('Character'),
      id: 'document-character',
      width: 1200,
      height: 800,
      rigs: [rig],
      nodes: [],
    };
    const machine = makeMachine();
    const floor = {
      ...createRectNode(0),
      id: 'jump-floor',
      x: -200,
      y: 62,
      width: 600,
      height: 40,
      physicsCollider: true,
    };
    const groundedPhysicsState = {
      ...createCharacterPhysicsState({ x: 40, y: 30 }),
      grounded: true,
      groundedColliderId: 'jump-floor',
    };
    const runtime = createStateMachineRuntimeState(machine);
    const result = stepCharacterRuntimePlayback({
      document: { ...document, nodes: [floor] },
      clips: [],
      machine,
      runtimeState: runtime,
      previousState: {
        machineId: machine.id,
        rigId: rig.id,
        baseRootAnchor: { x: rig.rootAnchor.x, y: rig.rootAnchor.y },
        physicsState: groundedPhysicsState,
        previousInput: {
          moveX: 0, moveY: 0, lookX: 0, lookY: 0,
          jump: false, run: false, crouch: false, dash: false, attack: false, interact: false,
        },
        previousColliderPositionsById: {},
      },
      deltaMs: 16,
      inputFrame: { keyboardCodes: new Set(['Space', 'KeyD']), gamepads: [] },
    });

    expect(result.inputSnapshot?.moveX).toBe(1);
    expect(result.physicsResult?.state.velocity.y).toBeLessThan(0);
    expect(result.physicsResult?.firedTriggers).toContain('jump');
  });

  it('maps explicit keyboard/gamepad inputs to stable parameter IDs with trigger edges', () => {
    const rig = makeRig();
    const document = {
      ...createEmptyDocument('Character'),
      id: 'document-character',
      width: 1200,
      height: 800,
      rigs: [rig],
      nodes: [],
    };
    const machine = makeMachine({
      characterPhysics: { ...makeMachine().characterPhysics!, enabled: false },
      input: {
        enabled: true,
        bindings: {
          moveX: [{ device: 'keyboard', code: 'KeyD', value: 1 }],
          jump: [{ device: 'keyboard', code: 'Space' }],
        },
        parameterMap: { moveX: 'p-speed', jump: 'p-jump' },
      },
    });
    const baseRuntime = createStateMachineRuntimeState(machine);
    const first = stepCharacterRuntimePlayback({
      document,
      clips: [],
      machine,
      runtimeState: baseRuntime,
      deltaMs: 16,
      inputFrame: { keyboardCodes: new Set(['KeyD', 'Space']), gamepads: [] },
    });
    const second = stepCharacterRuntimePlayback({
      document,
      clips: [],
      machine,
      runtimeState: baseRuntime,
      previousState: first.nextState,
      deltaMs: 16,
      inputFrame: { keyboardCodes: new Set(['KeyD', 'Space']), gamepads: [] },
    });

    expect(first.stepInputs?.parameters).toMatchObject({ 'p-speed': 1 });
    expect(first.stepInputs?.triggers).toContain('p-jump');
    expect(first.evaluation.nextState.parameters).toMatchObject({ 'p-speed': 1 });
    expect(second.stepInputs?.triggers ?? []).not.toContain('p-jump');
    expect(second.evaluation.nextState.parameters).toMatchObject({ 'p-speed': 1 });
  });

  it('does not activate device input or physics for a legacy machine with no opt-in fields', () => {
    const rig = makeRig();
    const document = {
      ...createEmptyDocument('Character'),
      id: 'document-character',
      width: 1200,
      height: 800,
      rigs: [rig],
      nodes: [],
    };
    const machine = makeMachine({
      characterPhysics: { ...makeMachine().characterPhysics!, enabled: false },
      input: undefined,
    });
    const result = stepCharacterRuntimePlayback({
      document,
      clips: [],
      machine,
      runtimeState: createStateMachineRuntimeState(machine),
      deltaMs: 16,
      inputFrame: { keyboardCodes: new Set(['KeyD']), gamepads: [] },
    });

    expect(result.nextState).toBeNull();
    expect(result.consumedRootMotionRigId).toBeUndefined();
    expect(result.stepInputs).toBeUndefined();
    expect(result.evaluation.nextState.machineId).toBe(machine.id);
  });

  it('combines world colliders and reports blocked root motion without moving the root anchor through walls', () => {
    const rig = makeRig();
    const wall = {
      ...createRectNode(0),
      id: 'wall',
      x: 60,
      y: 0,
      width: 40,
      height: 800,
      physicsCollider: true,
    };
    const document = {
      ...createEmptyDocument('Character'),
      id: 'document-character',
      width: 1200,
      height: 800,
      rigs: [rig],
      nodes: [wall],
    };
    const machine = makeMachine();
    const result = stepCharacterRuntimePlayback({
      document,
      clips: [makeClip()],
      machine,
      runtimeState: createStateMachineRuntimeState(machine),
      deltaMs: 200,
      inputFrame: { keyboardCodes: new Set(), gamepads: [] },
    });

    expect(result.physicsResult?.rootMotion.blocked.x).toBeGreaterThan(0);
    expect(result.document.rigs?.[0].rootAnchor.x).toBeLessThan(60);
  });
});
