import type {
  AnimationStateMachine,
  AnimationStateNode,
  FolioPage,
  FolioProject,
  LogicGraph,
  StateMachineParameter,
  StateTransition,
  StateTransitionCondition,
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

export interface CharacterControllerPresetBundle {
  readonly graph: LogicGraph;
  readonly stateMachine: AnimationStateMachine;
  readonly trackedLayerId: string | null;
  readonly clipBindingReport: CharacterClipBindingReport;
}

/**
 * Creates a 2D character controller as one native preset bundle:
 * a locomotion/action State Machine plus the Node Logic input graph. Existing
 * page clips are bound only when their names provide one unambiguous state match.
 * Rig-specific constraints remain opt-in because target coordinates are rig-space.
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

  const parameters: StateMachineParameter[] = [
    { id: createLogicId('param'), name: 'moveSpeed', type: 'number', defaultValue: 0, min: 0, max: 3 },
    { id: createLogicId('param'), name: 'facing', type: 'number', defaultValue: 1, min: -1, max: 1 },
    { id: createLogicId('param'), name: 'isRunning', type: 'boolean', defaultValue: false },
    { id: createLogicId('param'), name: 'lookX', type: 'number', defaultValue: 0, min: -1, max: 1 },
    { id: createLogicId('param'), name: 'lookY', type: 'number', defaultValue: 0, min: -1, max: 1 },
    { id: createLogicId('param'), name: 'grounded', type: 'boolean', defaultValue: true },
    { id: createLogicId('param'), name: 'jump', type: 'trigger' },
    { id: createLogicId('param'), name: 'attack', type: 'trigger' },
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
  ] as const;
  const states: AnimationStateNode[] = stateNames.map(([name, playbackMode, col, row]) => ({
    id: createLogicId('st'),
    name,
    clipId: null,
    speed: 1,
    playbackMode,
    editorPosition: { x: 112 + col * 220, y: 80 + row * 112 },
  }));
  const stateId = (name: string): string => {
    const state = states.find((item) => item.name === name);
    if (!state) throw new Error(`Character Controller state "${name}" was not created.`);
    return state.id;
  };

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

  const grounded = () => condition('grounded', 'isTrue');
  const transitions: StateTransition[] = [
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

  const stateMachine: AnimationStateMachine = {
    id: machineId,
    name: machineName,
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: page.id,
    enabled: !existingMachines.some((machine) => machine.enabled),
    defaultStateId: idleRight,
    exitBehavior: 'hold-last-pose',
    parameters,
    states,
    transitions,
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

  const keyA = addKeyEvent('a', 'down', 220);
  const markLeftHeld = addStateUpdate(leftHeld.id, true, 320, 210);
  const setFacingLeft = addStateAction('set-param', 'facing', -1, 570, 210);
  const startWalkLeft = addStateAction('set-param', 'moveSpeed', 1, 820, 210);
  connectExec(keyA, markLeftHeld);
  connectNext(markLeftHeld, setFacingLeft);
  connectNext(setFacingLeft, startWalkLeft);

  const keyD = addKeyEvent('d', 'down', 370);
  const markRightHeld = addStateUpdate(rightHeld.id, true, 320, 360);
  const setFacingRight = addStateAction('set-param', 'facing', 1, 570, 360);
  const startWalkRight = addStateAction('set-param', 'moveSpeed', 1, 820, 360);
  connectExec(keyD, markRightHeld);
  connectNext(markRightHeld, setFacingRight);
  connectNext(setFacingRight, startWalkRight);

  const keyAUp = addKeyEvent('a', 'up', 520);
  const releaseLeft = addStateUpdate(leftHeld.id, false, 320, 510);
  const readRightHeld = addStateRead(rightHeld.id, 570, 500);
  const branchAfterA = addBranch(820, 510);
  const resumeRightAfterA = addStateAction('set-param', 'facing', 1, 1080, 470);
  const resumeRightSpeedAfterA = addStateAction('set-param', 'moveSpeed', 1, 1330, 470);
  const stopAfterA = addStateAction('set-param', 'moveSpeed', 0, 1080, 610);
  connectExec(keyAUp, releaseLeft);
  connectNext(releaseLeft, branchAfterA);
  connectPort(readRightHeld, 'value', branchAfterA, 'condition');
  connectPort(branchAfterA, 'true', resumeRightAfterA, 'exec');
  connectNext(resumeRightAfterA, resumeRightSpeedAfterA);
  connectPort(branchAfterA, 'false', stopAfterA, 'exec');

  const keyDUp = addKeyEvent('d', 'up', 650);
  const releaseRight = addStateUpdate(rightHeld.id, false, 320, 640);
  const readLeftHeld = addStateRead(leftHeld.id, 570, 630);
  const branchAfterD = addBranch(820, 640);
  const resumeLeftAfterD = addStateAction('set-param', 'facing', -1, 1080, 600);
  const resumeLeftSpeedAfterD = addStateAction('set-param', 'moveSpeed', 1, 1330, 600);
  const stopAfterD = addStateAction('set-param', 'moveSpeed', 0, 1080, 740);
  connectExec(keyDUp, releaseRight);
  connectNext(releaseRight, branchAfterD);
  connectPort(readLeftHeld, 'value', branchAfterD, 'condition');
  connectPort(branchAfterD, 'true', resumeLeftAfterD, 'exec');
  connectNext(resumeLeftAfterD, resumeLeftSpeedAfterD);
  connectPort(branchAfterD, 'false', stopAfterD, 'exec');

  const shiftDown = addKeyEvent('shift', 'down', 790);
  const setRun = addStateAction('set-param', 'isRunning', true, 350, 780);
  connectExec(shiftDown, setRun);

  const shiftUp = addKeyEvent('shift', 'up', 920);
  const restoreWalk = addStateAction('set-param', 'isRunning', false, 350, 910);
  connectExec(shiftUp, restoreWalk);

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

  const graph = createLogicGraph({
    id: createLogicId('lgraph'),
    name: 'Character Controller · 2D',
    scope: 'page',
    targetId: page.id,
    variables: [leftHeld, rightHeld],
    nodes,
    connections,
  });

  const clipBinding = autoBindCharacterClips(
    stateMachine,
    (project.animations ?? []).filter((clip) => clip.pageId === page.id),
  );

  return {
    graph,
    stateMachine: clipBinding.machine,
    trackedLayerId: trackedLayer?.id ?? null,
    clipBindingReport: clipBinding.report,
  };
}
