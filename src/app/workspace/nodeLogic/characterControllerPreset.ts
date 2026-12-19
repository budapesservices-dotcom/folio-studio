import type {
  AnimationStateMachine,
  AnimationStateNode,
  FolioPage,
  FolioProject,
  LogicGraph,
  StateMachineAimConstraint,
  StateMachineParameter,
  StateTransition,
  StateTransitionCondition,
  RigDefinition,
} from '../../../core/document/types';
import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
} from '../../../core/document/types/stateMachine';
import {
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createLogicVariable,
} from '../../../engines/prototype';
import type { BuiltInLogicNodeType } from '../../../engines/prototype/catalog';
import { createLogicId } from './geometry';
import { autoBindCharacterClips, type CharacterClipBindingReport } from '../../../engines/animation';
import { evaluateRigFk, inferCharacterRigRoles } from '../../../engines/rig';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
} from '../../../engines/physics/characterPhysics';

export interface CharacterControllerPresetBundle {
  readonly graph: LogicGraph;
  readonly stateMachine: AnimationStateMachine;
  readonly trackedLayerId: string | null;
  readonly clipBindingReport: CharacterClipBindingReport;
  readonly aimBindingReport: CharacterControllerAimBindingReport;
}

export interface CharacterControllerAimBindingReport {
  readonly status: 'bound' | 'no-compatible-rig' | 'ambiguous-rig';
  readonly rigId: string | null;
  readonly bindings: readonly {
    readonly role: 'spine' | 'neck' | 'head' | 'leftEye' | 'rightEye';
    readonly boneId: string;
    readonly boneName: string;
    readonly weight: number;
  }[];
  readonly ambiguousRigIds: readonly string[];
}

interface CharacterControllerAimPlan {
  readonly rig: RigDefinition | null;
  readonly targets: CharacterControllerAimBindingReport['bindings'];
  readonly report: CharacterControllerAimBindingReport;
}

function buildCharacterControllerAimPlan(rigs: readonly RigDefinition[]): CharacterControllerAimPlan {
  const candidates = rigs.map((rig) => {
    const inference = inferCharacterRigRoles(rig);
    const matches = new Map(inference.matches.map((match) => [match.role, match]));
    const aimable = (role: 'spine' | 'neck' | 'head' | 'leftEye' | 'rightEye') => {
      const match = matches.get(role);
      const bone = match ? rig.bones.find((entry) => entry.id === match.boneId) : undefined;
      return bone && (bone.joint.type === 'hinge' || bone.joint.type === 'free')
        ? { role, boneId: bone.id, boneName: bone.name }
        : null;
    };

    const spine = aimable('spine');
    const neck = aimable('neck');
    const head = aimable('head');
    const eyes = [aimable('leftEye'), aimable('rightEye')].filter(
      (entry): entry is NonNullable<typeof entry> => entry !== null,
    );
    const targets: Array<CharacterControllerAimBindingReport['bindings'][number]> = [];
    // Low-weight torso and neck response keeps the rig's gaze from feeling detached
    // from its body, while preserving stronger independent head and eye tracking.
    if (spine) targets.push({ ...spine, weight: 0.08 });
    if (neck) targets.push({ ...neck, weight: 0.18 });
    if (head) targets.push({ ...head, weight: 0.35 });
    for (const eye of eyes) targets.push({ ...eye, weight: 0.9 });

    const score = (head ? 100 : 0) + eyes.length * 20 + (neck ? 40 : 0) + (spine ? 10 : 0);
    return { rig, targets, score };
  }).filter((candidate) => candidate.targets.length > 0)
    .sort((a, b) => b.score - a.score || a.rig.id.localeCompare(b.rig.id));

  if (candidates.length === 0) {
    return {
      rig: null,
      targets: [],
      report: { status: 'no-compatible-rig', rigId: null, bindings: [], ambiguousRigIds: [] },
    };
  }

  const bestScore = candidates[0].score;
  const best = candidates.filter((candidate) => candidate.score === bestScore);
  if (best.length > 1) {
    return {
      rig: null,
      targets: [],
      report: {
        status: 'ambiguous-rig',
        rigId: null,
        bindings: [],
        ambiguousRigIds: best.map((candidate) => candidate.rig.id),
      },
    };
  }

  return {
    rig: best[0].rig,
    targets: best[0].targets,
    report: {
      status: 'bound',
      rigId: best[0].rig.id,
      bindings: best[0].targets,
      ambiguousRigIds: [],
    },
  };
}

/**
 * Creates a 2D character controller as one native preset bundle:
 * a locomotion/action State Machine plus the Node Logic input graph. Existing
 * page clips are bound only when their names provide one unambiguous state match.
 * A single confident character rig can also receive native Head/Eye Aim constraints;
 * pointer page coordinates are gated so unavailable or perspective-mapped targets
 * never overwrite the last valid world-space aim target.
 */
export function createCharacterControllerPresetBundle(
  project: FolioProject,
  page: FolioPage,
): CharacterControllerPresetBundle {
  const now = new Date().toISOString();
  const existingMachines = (project.stateMachines ?? []).filter((machine) => machine.pageId === page.id);
  const namedCount = existingMachines.filter((machine) => machine.name.startsWith('Character Controller')).length;
  const machineName = namedCount === 0 ? 'Character Controller · 2D' : `Character Controller · 2D (${namedCount + 1})`;
  const machineId = createLogicId('sm');

  const aimPlan = buildCharacterControllerAimPlan(page.document.rigs ?? []);
  const primaryAimBoneId =
    aimPlan.targets.find((target) => target.role === 'head')?.boneId
    ?? aimPlan.targets[0]?.boneId;
  const primaryAimState = aimPlan.rig && primaryAimBoneId
    ? evaluateRigFk(aimPlan.rig).bonesById[primaryAimBoneId]
    : undefined;
  const aimDefaultX = primaryAimState?.tailX ?? aimPlan.rig?.rootAnchor.x ?? 0;
  const aimDefaultY = primaryAimState?.tailY ?? aimPlan.rig?.rootAnchor.y ?? 0;

  const parameters: StateMachineParameter[] = [
    { id: createLogicId('param'), name: 'moveSpeed', type: 'number', defaultValue: 0, min: 0, max: 2 },
    { id: createLogicId('param'), name: 'facing', type: 'number', defaultValue: 1, min: -1, max: 1 },
    { id: createLogicId('param'), name: 'velocityX', type: 'number', defaultValue: 0 },
    { id: createLogicId('param'), name: 'velocityY', type: 'number', defaultValue: 0 },
    { id: createLogicId('param'), name: 'isJumping', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'isFalling', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'isRunning', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'isDashing', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'isWallSliding', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'lookX', type: 'number', defaultValue: 0, min: -1, max: 1 },
    { id: createLogicId('param'), name: 'lookY', type: 'number', defaultValue: 0, min: -1, max: 1 },
    ...(aimPlan.targets.length > 0 ? [
      { id: createLogicId('param'), name: 'aimTargetX', type: 'number' as const, defaultValue: aimDefaultX },
      { id: createLogicId('param'), name: 'aimTargetY', type: 'number' as const, defaultValue: aimDefaultY },
    ] : []),
    { id: createLogicId('param'), name: 'grounded', type: 'boolean', defaultValue: true },
    { id: createLogicId('param'), name: 'isCrouching', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'jump', type: 'trigger' },
    { id: createLogicId('param'), name: 'attack', type: 'trigger' },
    { id: createLogicId('param'), name: 'dash', type: 'trigger' },
    { id: createLogicId('param'), name: 'hurt', type: 'trigger' },
    { id: createLogicId('param'), name: 'die', type: 'trigger' },
  ];
  const parameterId = (name: string): string => {
    const parameter = parameters.find((item) => item.name === name);
    if (!parameter) throw new Error(`Character Controller parameter "${name}" was not created.`);
    return parameter.id;
  };

  const stateNames = [
    ['Idle Left', 'loop', 0, 0],
    ['Idle Right', 'loop', 1, 0],
    ['Walk Left', 'loop', 0, 1],
    ['Walk Right', 'loop', 1, 1],
    ['Run Left', 'loop', 0, 2],
    ['Run Right', 'loop', 1, 2],
    ['Jump', 'once', 2, 0],
    ['Attack', 'once', 2, 1],
    ['Fall', 'loop', 3, 0],
    ['Land', 'once', 3, 1],
    ['Dash', 'once', 3, 2],
    ['Crouch', 'loop', 4, 0],
    ['Hurt', 'once', 4, 1],
    ['Die', 'once', 4, 2],
  ] as const;
  const provisionalStates: AnimationStateNode[] = stateNames.map(([name, playbackMode, col, row]) => ({
    id: createLogicId('st'),
    name,
    clipId: null,
    speed: 1,
    playbackMode,
    editorPosition: { x: 112 + col * 220, y: 80 + row * 112 },
  }));
  const provisionalMachine: AnimationStateMachine = {
    id: machineId,
    name: machineName,
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: page.id,
    enabled: !existingMachines.some((machine) => machine.enabled),
    defaultStateId: provisionalStates.find((state) => state.name === 'Idle Right')!.id,
    exitBehavior: 'hold-last-pose',
    parameters,
    states: provisionalStates,
    transitions: [],
    createdAt: now,
    updatedAt: now,
  };
  const clipBinding = autoBindCharacterClips(
    provisionalMachine,
    (project.animations ?? []).filter((clip) => clip.pageId === page.id),
  );
  const boundStatesByName = new Map(clipBinding.machine.states.map((state) => [state.name, state]));
  const locomotionSlots = [
    { stateName: 'Idle Left', x: 0, y: -1 },
    { stateName: 'Idle Right', x: 0, y: 1 },
    { stateName: 'Walk Left', x: 1, y: -1 },
    { stateName: 'Walk Right', x: 1, y: 1 },
    { stateName: 'Run Left', x: 2, y: -1 },
    { stateName: 'Run Right', x: 2, y: 1 },
  ] as const;
  const useLocomotionBlendSpace = locomotionSlots.every((slot) =>
    Boolean(boundStatesByName.get(slot.stateName)?.clipId),
  );
  const locomotionBlendStateId = createLogicId('st');
  const locomotionBlendState: AnimationStateNode = {
    id: locomotionBlendStateId,
    name: 'Locomotion · 2D Blend',
    clipId: null,
    blend2D: {
      parameterXId: parameterId('moveSpeed'),
      parameterYId: parameterId('facing'),
      entries: locomotionSlots.map((slot) => ({
        id: createLogicId('blend'),
        clipId: boundStatesByName.get(slot.stateName)!.clipId!,
        x: slot.x,
        y: slot.y,
      })),
    },
    speed: 1,
    playbackMode: 'loop',
    editorPosition: { x: 112, y: 80 },
  };
  const optionalActionStateNames = new Set(['Fall', 'Land', 'Dash', 'Crouch', 'Hurt', 'Die']);
  const optionalActionStates = clipBinding.machine.states.filter((state) =>
    optionalActionStateNames.has(state.name) && Boolean(state.clipId),
  );
  const states: AnimationStateNode[] = useLocomotionBlendSpace
    ? [
        locomotionBlendState,
        boundStatesByName.get('Jump')!,
        boundStatesByName.get('Attack')!,
        ...optionalActionStates,
      ]
    : clipBinding.machine.states.filter((state) =>
        !optionalActionStateNames.has(state.name) || Boolean(state.clipId),
      );
  const optionalStateId = (name: string): string | null =>
    states.find((state) => state.name === name)?.id ?? null;
  const locomotionStateNames = new Set<string>(locomotionSlots.map((slot) => slot.stateName));
  const stateId = (name: string): string => {
    if (useLocomotionBlendSpace && locomotionStateNames.has(name)) return locomotionBlendStateId;
    const state = states.find((item) => item.name === name);
    if (!state) throw new Error(`Character Controller state "${name}" was not created.`);
    return state.id;
  };
  const clipBindingReport: CharacterClipBindingReport = useLocomotionBlendSpace
    ? {
        ...clipBinding.report,
        bindings: clipBinding.report.bindings.map((binding) => locomotionStateNames.has(binding.stateName)
          ? { ...binding, stateId: locomotionBlendStateId, stateName: `Locomotion · ${binding.stateName}` }
          : binding),
      }
    : clipBinding.report;

  const condition = (
    name: string,
    op: StateTransitionCondition['op'],
    value?: number,
  ): StateTransitionCondition => ({
    id: createLogicId('cond'),
    parameterId: parameterId(name),
    op,
    ...(value !== undefined ? { value } : {}),
  });
  const transition = (
    fromStateId: string,
    toStateId: string,
    conditions: StateTransitionCondition[],
    priority = 0,
    hasExitTime = false,
  ): StateTransition => ({
    id: createLogicId('tr'),
    fromStateId,
    toStateId,
    priority,
    hasExitTime,
    ...(hasExitTime ? { exitTimeNormalized: 0.95 } : {}),
    durationMs: 180,
    easing: 'ease-in-out',
    interruptionPolicy: 'any',
    conditions,
  });

  const idleLeft = stateId('Idle Left');
  const idleRight = stateId('Idle Right');
  const walkLeft = stateId('Walk Left');
  const walkRight = stateId('Walk Right');
  const runLeft = stateId('Run Left');
  const runRight = stateId('Run Right');
  const jump = stateId('Jump');
  const attack = stateId('Attack');
  const facingLeft = () => condition('facing', 'lt', 0);
  const facingRight = () => condition('facing', 'gte', 0);
  const speedMoving = () => condition('moveSpeed', 'gt', 0.1);
  const speedIdle = () => condition('moveSpeed', 'lte', 0.1);
  const runEnabled = () => condition('isRunning', 'isTrue');
  const runDisabled = () => condition('isRunning', 'isFalse');
  const crouching = () => condition('isCrouching', 'isTrue');
  const standing = () => condition('isCrouching', 'isFalse');

  const grounded = () => condition('grounded', 'isTrue');
  const transitions: StateTransition[] = useLocomotionBlendSpace
    ? [
        transition(STATE_MACHINE_ANY_STATE_ID, jump, [condition('jump', 'fired')], 80),
        transition(STATE_MACHINE_ANY_STATE_ID, attack, [condition('attack', 'fired')], 100),
        transition(attack, locomotionBlendStateId, [], 4, true),
      ]
    : [
        transition(idleRight, idleLeft, [facingLeft()]),
        transition(idleLeft, idleRight, [facingRight()]),
        transition(idleRight, walkRight, [speedMoving(), runDisabled(), facingRight()], 2),
        transition(idleLeft, walkLeft, [speedMoving(), runDisabled(), facingLeft()], 2),
        transition(idleRight, runRight, [speedMoving(), runEnabled(), facingRight()], 3),
        transition(idleLeft, runLeft, [speedMoving(), runEnabled(), facingLeft()], 3),
        transition(walkRight, idleRight, [speedIdle()], 4),
        transition(walkLeft, idleLeft, [speedIdle()], 4),
        transition(walkRight, walkLeft, [speedMoving(), runDisabled(), facingLeft()], 6),
        transition(walkLeft, walkRight, [speedMoving(), runDisabled(), facingRight()], 6),
        transition(walkRight, runRight, [speedMoving(), runEnabled(), facingRight()], 5),
        transition(walkLeft, runLeft, [speedMoving(), runEnabled(), facingLeft()], 5),
        transition(walkRight, runLeft, [speedMoving(), runEnabled(), facingLeft()], 7),
        transition(walkLeft, runRight, [speedMoving(), runEnabled(), facingRight()], 7),
        transition(runRight, idleRight, [speedIdle()], 5),
        transition(runLeft, idleLeft, [speedIdle()], 5),
        transition(runRight, runLeft, [speedMoving(), runEnabled(), facingLeft()], 8),
        transition(runLeft, runRight, [speedMoving(), runEnabled(), facingRight()], 8),
        transition(runRight, walkRight, [speedMoving(), runDisabled(), facingRight()], 3),
        transition(runLeft, walkLeft, [speedMoving(), runDisabled(), facingLeft()], 3),
        transition(runRight, walkLeft, [speedMoving(), runDisabled(), facingLeft()], 7),
        transition(runLeft, walkRight, [speedMoving(), runDisabled(), facingRight()], 7),
        transition(STATE_MACHINE_ANY_STATE_ID, jump, [condition('jump', 'fired')], 80),
        transition(STATE_MACHINE_ANY_STATE_ID, attack, [condition('attack', 'fired')], 100),
        transition(jump, runRight, [grounded(), speedMoving(), runEnabled(), facingRight()], 8),
        transition(jump, runLeft, [grounded(), speedMoving(), runEnabled(), facingLeft()], 8),
        transition(jump, walkRight, [grounded(), speedMoving(), runDisabled(), facingRight()], 7),
        transition(jump, walkLeft, [grounded(), speedMoving(), runDisabled(), facingLeft()], 7),
        transition(jump, idleRight, [grounded(), speedIdle(), facingRight()], 4),
        transition(jump, idleLeft, [grounded(), speedIdle(), facingLeft()], 4),
        transition(attack, runRight, [speedMoving(), runEnabled(), facingRight()], 8, true),
        transition(attack, runLeft, [speedMoving(), runEnabled(), facingLeft()], 8, true),
        transition(attack, walkRight, [speedMoving(), runDisabled(), facingRight()], 7, true),
        transition(attack, walkLeft, [speedMoving(), runDisabled(), facingLeft()], 7, true),
        transition(attack, idleRight, [speedIdle(), facingRight()], 4, true),
        transition(attack, idleLeft, [speedIdle(), facingLeft()], 4, true),
      ];

  const addReturnToLocomotion = (
    fromStateId: string,
    priority = 4,
    exitTime = true,
    extraConditions: StateTransitionCondition[] = [],
  ) => {
    if (useLocomotionBlendSpace) {
      transitions.push(transition(fromStateId, locomotionBlendStateId, extraConditions, priority, exitTime));
      return;
    }
    transitions.push(
      transition(fromStateId, runRight, [...extraConditions, speedMoving(), runEnabled(), facingRight()], priority + 4, exitTime),
      transition(fromStateId, runLeft, [...extraConditions, speedMoving(), runEnabled(), facingLeft()], priority + 4, exitTime),
      transition(fromStateId, walkRight, [...extraConditions, speedMoving(), runDisabled(), facingRight()], priority + 3, exitTime),
      transition(fromStateId, walkLeft, [...extraConditions, speedMoving(), runDisabled(), facingLeft()], priority + 3, exitTime),
      transition(fromStateId, idleRight, [...extraConditions, speedIdle(), facingRight()], priority, exitTime),
      transition(fromStateId, idleLeft, [...extraConditions, speedIdle(), facingLeft()], priority, exitTime),
    );
  };

  const fallState = optionalStateId('Fall');
  const landState = optionalStateId('Land');
  const dashState = optionalStateId('Dash');
  const crouchState = optionalStateId('Crouch');
  const hurtState = optionalStateId('Hurt');
  const dieState = optionalStateId('Die');

  if (fallState) {
    transitions.push(transition(jump, fallState, [condition('isFalling', 'isTrue')], 70));
    if (landState) {
      transitions.push(transition(fallState, landState, [grounded()], 80));
    } else {
      addReturnToLocomotion(fallState, 60, false, [grounded()]);
    }
  }
  if (landState) {
    transitions.push(transition(jump, landState, [grounded()], 80));
    addReturnToLocomotion(landState, 8, true);
  } else if (!fallState && useLocomotionBlendSpace) {
    // Without optional Fall/Land clips, a grounded character returns directly to locomotion.
    transitions.push(transition(jump, locomotionBlendStateId, [grounded()], 8));
  }

  if (dashState) {
    transitions.push(transition(STATE_MACHINE_ANY_STATE_ID, dashState, [condition('dash', 'fired')], 105));
    addReturnToLocomotion(dashState, 10, true);
  }
  if (hurtState) {
    transitions.push(transition(STATE_MACHINE_ANY_STATE_ID, hurtState, [condition('hurt', 'fired')], 115));
    addReturnToLocomotion(hurtState, 12, true);
  }
  if (dieState) {
    transitions.push(transition(STATE_MACHINE_ANY_STATE_ID, dieState, [condition('die', 'fired')], 125));
  }

  if (crouchState) {
    if (useLocomotionBlendSpace) {
      transitions.push(
        transition(locomotionBlendStateId, crouchState, [crouching()], 30),
        transition(crouchState, locomotionBlendStateId, [standing()], 30),
      );
    } else {
      for (const locomotionId of [idleLeft, idleRight, walkLeft, walkRight, runLeft, runRight]) {
        transitions.push(transition(locomotionId, crouchState, [crouching()], 30));
      }
      transitions.push(
        transition(crouchState, runRight, [standing(), speedMoving(), runEnabled(), facingRight()], 38),
        transition(crouchState, runLeft, [standing(), speedMoving(), runEnabled(), facingLeft()], 38),
        transition(crouchState, walkRight, [standing(), speedMoving(), runDisabled(), facingRight()], 37),
        transition(crouchState, walkLeft, [standing(), speedMoving(), runDisabled(), facingLeft()], 37),
        transition(crouchState, idleRight, [standing(), speedIdle(), facingRight()], 34),
        transition(crouchState, idleLeft, [standing(), speedIdle(), facingLeft()], 34),
      );
    }
  }

  const aimConstraints: StateMachineAimConstraint[] = aimPlan.rig && aimPlan.targets.length > 0
    ? aimPlan.targets.map((target) => ({
        id: createLogicId('aim'),
        name: `Character ${target.role === 'leftEye' ? 'Left Eye' : target.role === 'rightEye' ? 'Right Eye' : target.role === 'head' ? 'Head' : target.role === 'neck' ? 'Neck' : 'Spine'} Aim`,
        rigId: aimPlan.rig!.id,
        boneId: target.boneId,
        targetXParameterId: parameterId('aimTargetX'),
        targetYParameterId: parameterId('aimTargetY'),
        enabled: true,
        weight: target.weight,
      }))
    : [];

  const stateMachine: AnimationStateMachine = {
    id: machineId,
    name: machineName,
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: page.id,
    enabled: !existingMachines.some((machine) => machine.enabled),
    defaultStateId: useLocomotionBlendSpace ? locomotionBlendStateId : idleRight,
    exitBehavior: 'hold-last-pose',
    characterPhysics: {
      enabled: true,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
      keyBindings: { ...DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS },
      ...(aimPlan.rig ? { rigId: aimPlan.rig.id } : {}),
    },
    parameters,
    states,
    transitions,
    ...(aimConstraints.length > 0 ? { aimConstraints } : {}),
    createdAt: now,
    updatedAt: now,
  };

  const trackedLayer = page.document.nodes.find((node) =>
    node.type !== 'group' && node.onCanvas !== false && node.visible !== false,
  ) ?? page.document.nodes[0] ?? null;

  const leftHeld = createLogicVariable({
    id: createLogicId('lvar'),
    name: 'leftHeld',
    valueType: 'boolean',
    initialValue: false,
    scope: 'local',
    persist: 'none',
  });
  const rightHeld = createLogicVariable({
    id: createLogicId('lvar'),
    name: 'rightHeld',
    valueType: 'boolean',
    initialValue: false,
    scope: 'local',
    persist: 'none',
  });
  const runHeld = createLogicVariable({
    id: createLogicId('lvar'),
    name: 'runHeld',
    valueType: 'boolean',
    initialValue: false,
    scope: 'local',
    persist: 'none',
  });
  const nodes = [] as ReturnType<typeof createLogicNode>[];
  const connections = [] as ReturnType<typeof createLogicConnection>[];
  const addEvent = (type: BuiltInLogicNodeType, data: Record<string, string | number | boolean | null>, x: number, y: number) => {
    const node = createLogicNode({ id: createLogicId('lnode'), type, x, y, data });
    nodes.push(node);
    return node;
  };
  const addStateAction = (
    action: 'set-param' | 'fire-trigger',
    parameter: string,
    value: number | boolean | undefined,
    x: number,
    y: number,
  ) => {
    const node = createLogicNode({
      id: createLogicId('lnode'),
      type: 'action.media-animation',
      x,
      y,
      data: {
        targetKind: 'state-machine',
        stateMachineId: machineId,
        stateMachineAction: action,
        stateMachineParameterId: parameterId(parameter),
        ...(value !== undefined ? { stateMachineValue: value } : {}),
      },
    });
    nodes.push(node);
    return node;
  };
  const addStateUpdate = (variableId: string, value: boolean, x: number, y: number) => {
    const node = createLogicNode({
      id: createLogicId('lnode'),
      type: 'state.update',
      x,
      y,
      data: { variableId, operation: 'set', value },
    });
    nodes.push(node);
    return node;
  };
  const addStateRead = (variableId: string, x: number, y: number) => {
    const node = createLogicNode({
      id: createLogicId('lnode'),
      type: 'state.get',
      x,
      y,
      data: { variableId },
    });
    nodes.push(node);
    return node;
  };
  const addBranch = (x: number, y: number) => {
    const node = createLogicNode({
      id: createLogicId('lnode'),
      type: 'logic.branch',
      x,
      y,
      data: { mode: 'if-else', condition: false },
    });
    nodes.push(node);
    return node;
  };
  const connectPort = (from: { id: string }, sourcePortId: string, to: { id: string }, targetPortId: string) => {
    connections.push(createLogicConnection({
      id: createLogicId('lconn'),
      sourceNodeId: from.id,
      sourcePortId,
      targetNodeId: to.id,
      targetPortId,
    }));
  };
  const connectExec = (from: { id: string }, to: { id: string }) => connectPort(from, 'exec', to, 'exec');
  const connectNext = (from: { id: string }, to: { id: string }) => connectPort(from, 'next', to, 'exec');
  const connectValue = (from: { id: string }, port: string, to: { id: string }) => connectPort(from, port, to, 'value');
  const addKeyEvent = (combo: string, phase: 'down' | 'up', y: number) =>
    addEvent('event.on-key-press', { keyCombo: combo, phase, direction: phase }, 40, y);
  const addSpeedFromRunHeld = (from: { id: string }, x: number, y: number) => {
    const readRun = addStateRead(runHeld.id, x, y);
    const branch = addBranch(x + 220, y);
    const setRunSpeed = addStateAction('set-param', 'moveSpeed', 2, x + 470, y - 44);
    const setWalkSpeed = addStateAction('set-param', 'moveSpeed', 1, x + 470, y + 54);
    connectNext(from, branch);
    connectPort(readRun, 'value', branch, 'condition');
    connectPort(branch, 'true', setRunSpeed, 'exec');
    connectPort(branch, 'false', setWalkSpeed, 'exec');
  };
  const addSpeedFromHeldDirection = (from: { id: string }, speed: number, x: number, y: number) => {
    const readLeft = addStateRead(leftHeld.id, x, y);
    const checkLeft = addBranch(x + 220, y);
    const readRight = addStateRead(rightHeld.id, x + 220, y + 130);
    const checkRight = addBranch(x + 470, y + 130);
    const setSpeed = addStateAction('set-param', 'moveSpeed', speed, x + 720, y + 24);
    const stop = addStateAction('set-param', 'moveSpeed', 0, x + 720, y + 190);
    connectNext(from, checkLeft);
    connectPort(readLeft, 'value', checkLeft, 'condition');
    connectPort(checkLeft, 'true', setSpeed, 'exec');
    connectPort(checkLeft, 'false', checkRight, 'exec');
    connectPort(readRight, 'value', checkRight, 'condition');
    connectPort(checkRight, 'true', setSpeed, 'exec');
    connectPort(checkRight, 'false', stop, 'exec');
  };

  const pointer = addEvent(
    'event.on-pointer-move',
    { targetNodeId: trackedLayer?.id ?? '', throttleMs: 16 },
    40,
    60,
  );
  const setLookX = addStateAction('set-param', 'lookX', 0, 350, 54);
  const setLookY = addStateAction('set-param', 'lookY', 0, 650, 54);
  connectExec(pointer, setLookX);
  connectNext(setLookX, setLookY);
  connectValue(pointer, 'localCenteredX', setLookX);
  connectValue(pointer, 'localCenteredY', setLookY);

  if (aimPlan.targets.length > 0) {
    const pageTargetAvailable = addBranch(900, 54);
    const setAimTargetX = addStateAction('set-param', 'aimTargetX', aimDefaultX, 1160, 14);
    const setAimTargetY = addStateAction('set-param', 'aimTargetY', aimDefaultY, 1420, 14);
    connectNext(setLookY, pageTargetAvailable);
    connectPort(pointer, 'pageTargetAvailable', pageTargetAvailable, 'condition');
    connectPort(pageTargetAvailable, 'true', setAimTargetX, 'exec');
    connectNext(setAimTargetX, setAimTargetY);
    connectValue(pointer, 'pageX', setAimTargetX);
    connectValue(pointer, 'pageY', setAimTargetY);
  }

  const keyA = addKeyEvent('a', 'down', 220);
  const markLeftHeld = addStateUpdate(leftHeld.id, true, 320, 210);
  const setFacingLeft = addStateAction('set-param', 'facing', -1, 570, 210);
  connectExec(keyA, markLeftHeld);
  connectNext(markLeftHeld, setFacingLeft);
  addSpeedFromRunHeld(setFacingLeft, 820, 210);

  const keyD = addKeyEvent('d', 'down', 370);
  const markRightHeld = addStateUpdate(rightHeld.id, true, 320, 360);
  const setFacingRight = addStateAction('set-param', 'facing', 1, 570, 360);
  connectExec(keyD, markRightHeld);
  connectNext(markRightHeld, setFacingRight);
  addSpeedFromRunHeld(setFacingRight, 820, 360);

  const keyAUp = addKeyEvent('a', 'up', 520);
  const releaseLeft = addStateUpdate(leftHeld.id, false, 320, 510);
  const readRightHeld = addStateRead(rightHeld.id, 570, 500);
  const branchAfterA = addBranch(820, 510);
  const resumeRightAfterA = addStateAction('set-param', 'facing', 1, 1080, 470);
  const stopAfterA = addStateAction('set-param', 'moveSpeed', 0, 1080, 610);
  connectExec(keyAUp, releaseLeft);
  connectNext(releaseLeft, branchAfterA);
  connectPort(readRightHeld, 'value', branchAfterA, 'condition');
  connectPort(branchAfterA, 'true', resumeRightAfterA, 'exec');
  addSpeedFromRunHeld(resumeRightAfterA, 1330, 470);
  connectPort(branchAfterA, 'false', stopAfterA, 'exec');

  const keyDUp = addKeyEvent('d', 'up', 650);
  const releaseRight = addStateUpdate(rightHeld.id, false, 320, 640);
  const readLeftHeld = addStateRead(leftHeld.id, 570, 630);
  const branchAfterD = addBranch(820, 640);
  const resumeLeftAfterD = addStateAction('set-param', 'facing', -1, 1080, 600);
  const stopAfterD = addStateAction('set-param', 'moveSpeed', 0, 1080, 740);
  connectExec(keyDUp, releaseRight);
  connectNext(releaseRight, branchAfterD);
  connectPort(readLeftHeld, 'value', branchAfterD, 'condition');
  connectPort(branchAfterD, 'true', resumeLeftAfterD, 'exec');
  addSpeedFromRunHeld(resumeLeftAfterD, 1330, 600);
  connectPort(branchAfterD, 'false', stopAfterD, 'exec');

  const shiftDown = addKeyEvent('shift', 'down', 790);
  const setRun = addStateAction('set-param', 'isRunning', true, 320, 780);
  const markRunHeld = addStateUpdate(runHeld.id, true, 570, 780);
  connectExec(shiftDown, setRun);
  connectNext(setRun, markRunHeld);
  addSpeedFromHeldDirection(markRunHeld, 2, 820, 780);

  const shiftUp = addKeyEvent('shift', 'up', 920);
  const restoreWalk = addStateAction('set-param', 'isRunning', false, 320, 910);
  const releaseRunHeld = addStateUpdate(runHeld.id, false, 570, 910);
  connectExec(shiftUp, restoreWalk);
  connectNext(restoreWalk, releaseRunHeld);
  addSpeedFromHeldDirection(releaseRunHeld, 1, 820, 910);

  const spaceDown = addKeyEvent('space', 'down', 1060);
  const fireJump = addStateAction('fire-trigger', 'jump', undefined, 350, 1050);
  const markAirborne = addStateAction('set-param', 'grounded', false, 650, 1050);
  connectExec(spaceDown, fireJump);
  connectNext(fireJump, markAirborne);

  const landKey = addKeyEvent('g', 'down', 1200);
  const markGrounded = addStateAction('set-param', 'grounded', true, 350, 1190);
  connectExec(landKey, markGrounded);

  const attackKey = addKeyEvent('f', 'down', 1340);
  const fireAttack = addStateAction('fire-trigger', 'attack', undefined, 350, 1330);
  connectExec(attackKey, fireAttack);

  const dashKey = addKeyEvent('e', 'down', 1480);
  const fireDash = addStateAction('fire-trigger', 'dash', undefined, 350, 1470);
  connectExec(dashKey, fireDash);

  const hurtKey = addKeyEvent('h', 'down', 1620);
  const fireHurt = addStateAction('fire-trigger', 'hurt', undefined, 350, 1610);
  connectExec(hurtKey, fireHurt);

  const dieKey = addKeyEvent('x', 'down', 1760);
  const fireDie = addStateAction('fire-trigger', 'die', undefined, 350, 1750);
  connectExec(dieKey, fireDie);

  if (crouchState) {
    const crouchDown = addKeyEvent('c', 'down', 1900);
    const crouchUp = addKeyEvent('c', 'up', 2040);
    const setCrouching = addStateAction('set-param', 'isCrouching', true, 350, 1890);
    const releaseCrouch = addStateAction('set-param', 'isCrouching', false, 350, 2030);
    connectExec(crouchDown, setCrouching);
    connectExec(crouchUp, releaseCrouch);
  }

  const graph = createLogicGraph({
    id: createLogicId('lgraph'),
    name: 'Character Controller · 2D',
    scope: 'page',
    targetId: page.id,
    variables: [leftHeld, rightHeld, runHeld],
    nodes,
    connections,
  });

  return {
    graph,
    stateMachine,
    trackedLayerId: trackedLayer?.id ?? null,
    clipBindingReport,
    aimBindingReport: aimPlan.report,
  };
}
