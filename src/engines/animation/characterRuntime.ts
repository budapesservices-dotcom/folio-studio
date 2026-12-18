import type {
  AnimationClip,
  AnimationStateMachine,
  DocumentRigPoseInput,
  FolioDocument,
} from '../../core/document/types';
import {
  sampleCharacterInput,
  mapCharacterInputToStateMachine,
  type CharacterInputAction,
  type CharacterInputBindings,
  type CharacterInputParameterMap,
  type CharacterInputSnapshot,
  type GamepadSnapshot,
} from './inputMapping';
import {
  createCharacterPhysicsState,
  stepCharacterController,
  type CharacterCollider,
  type CharacterControllerConfig,
  type CharacterControllerEvents,
  type CharacterControllerInput,
  type CharacterPhysicsState,
} from './characterPhysics';
import {
  createSecondaryMotionRuntimeState,
  type SecondaryMotionRuntimeState,
  type SecondaryMotionStepOptions,
} from './secondaryMotion';
import {
  evaluateStateMachineOnDocument,
  type EvaluateStateMachineDocumentOptions,
  type StateMachineDocumentEvaluationResult,
} from './stateMachineEvaluator';
import {
  createStateMachineRuntimeState,
  type StateMachineRuntimeState,
} from './stateMachine';

export type CharacterPhysicsParameter =
  | 'moveX'
  | 'moveY'
  | 'horizontalSpeed'
  | 'verticalSpeed'
  | 'grounded'
  | 'isGrounded'
  | 'isFalling'
  | 'isJumping'
  | 'isCrouching'
  | 'isRunning'
  | 'facingRight';

export type CharacterPhysicsEvent = keyof CharacterControllerEvents;

export interface CharacterRuntimeState {
  readonly physics: CharacterPhysicsState;
  readonly previousInput: CharacterInputSnapshot;
  readonly secondaryMotionStatesByRigId: Readonly<Record<string, SecondaryMotionRuntimeState>>;
}

export interface CharacterRuntimeStepInput {
  readonly dtMs: number;
  readonly keyboardCodes: ReadonlySet<string>;
  readonly gamepads?: readonly GamepadSnapshot[];
  readonly colliders: readonly CharacterCollider[];
  readonly rootMotionVelocityX?: number;
  readonly rootMotionVelocityY?: number;
}

export interface CharacterRuntimeOptions {
  readonly inputBindings: CharacterInputBindings;
  /** Maps sampled actions to existing State Machine parameter IDs. */
  readonly actionParameterMap?: CharacterInputParameterMap;
  /** Maps deterministic physics outputs to existing Number/Boolean parameter IDs. */
  readonly physicsParameterMap?: Readonly<Partial<Record<CharacterPhysicsParameter, string>>>;
  /** Maps jump/landing/collision events to existing Trigger parameter IDs. */
  readonly physicsEventParameterMap?: Readonly<Partial<Record<CharacterPhysicsEvent, string>>>;
  readonly controllerConfig?: Partial<CharacterControllerConfig>;
  readonly stateMachineOptions?: Omit<
    EvaluateStateMachineDocumentOptions,
    'secondaryMotionStatesByRigId' | 'secondaryMotionOptions'
  > & {
    readonly secondaryMotionOptions?: SecondaryMotionStepOptions;
  };
}

export interface CharacterRuntimeStepResult extends StateMachineDocumentEvaluationResult {
  readonly nextCharacterState: CharacterRuntimeState;
  readonly inputSnapshot: CharacterInputSnapshot;
  readonly physicsEvents: CharacterControllerEvents;
  readonly physicsParameters: Readonly<Record<string, boolean | number>>;
}

/** Creates isolated physics and secondary-motion state for a character instance. */
export function createCharacterRuntimeState(
  body: Parameters<typeof createCharacterPhysicsState>[0],
  document?: Pick<FolioDocument, 'rigs'>,
): CharacterRuntimeState {
  const secondaryMotionStatesByRigId: Record<string, SecondaryMotionRuntimeState> = {};
  for (const rig of document?.rigs ?? []) {
    if (rig.bones.some((bone) => bone.capabilities?.elasticSpring === true)) {
      secondaryMotionStatesByRigId[rig.id] = createSecondaryMotionRuntimeState(rig.id);
    }
  }
  return {
    physics: createCharacterPhysicsState(body),
    previousInput: {
      moveX: 0, moveY: 0, lookX: 0, lookY: 0,
      jump: false, run: false, crouch: false, dash: false, attack: false, interact: false,
    },
    secondaryMotionStatesByRigId,
  };
}

function mapPhysicsParameters(
  machine: AnimationStateMachine,
  source: Readonly<Record<string, boolean | number>>,
  parameterMap: CharacterRuntimeOptions['physicsParameterMap'],
): Record<string, boolean | number> {
  const result: Record<string, boolean | number> = {};
  const parameterById = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));
  for (const key of Object.keys(parameterMap ?? {}) as CharacterPhysicsParameter[]) {
    const parameterId = parameterMap?.[key];
    if (!parameterId) continue;
    const parameter = parameterById.get(parameterId);
    const value = source[key];
    if (!parameter || value === undefined) continue;
    if (parameter.type === 'number' && typeof value === 'number') {
      const min = parameter.min ?? Number.NEGATIVE_INFINITY;
      const max = parameter.max ?? Number.POSITIVE_INFINITY;
      result[parameter.id] = Math.min(max, Math.max(min, value));
    } else if (parameter.type === 'boolean' && typeof value === 'boolean') {
      result[parameter.id] = value;
    }
  }
  return result;
}

function mapPhysicsEventTriggers(
  machine: AnimationStateMachine,
  events: CharacterControllerEvents,
  mapping: CharacterRuntimeOptions['physicsEventParameterMap'],
): string[] {
  const parameterById = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));
  const triggers: string[] = [];
  for (const event of Object.keys(mapping ?? {}) as CharacterPhysicsEvent[]) {
    const parameterId = mapping?.[event];
    if (!parameterId || events[event] !== true) continue;
    const parameter = parameterById.get(parameterId);
    if (parameter?.type === 'trigger') triggers.push(parameter.id);
  }
  return triggers;
}

/**
 * One authoritative page-character step:
 * keyboard/gamepad -> normalized actions -> fixed-step collision controller ->
 * State Machine parameters/triggers -> facial/spring pose layers -> one final FK pass.
 *
 * The caller owns device polling and feeds pressed KeyboardEvent.code values and
 * standard gamepad snapshots. Runtime data remains per character instance.
 */
export function stepCharacterRuntimeOnDocument(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  machine: AnimationStateMachine,
  previousMachineState: StateMachineRuntimeState,
  previousCharacterState: CharacterRuntimeState,
  input: CharacterRuntimeStepInput,
  options: CharacterRuntimeOptions,
): CharacterRuntimeStepResult {
  const inputSnapshot = sampleCharacterInput(
    options.inputBindings,
    input.keyboardCodes,
    input.gamepads ?? [],
  );

  const physicsInput: CharacterControllerInput = {
    dtMs: input.dtMs,
    moveX: inputSnapshot.moveX,
    moveY: inputSnapshot.moveY,
    run: inputSnapshot.run,
    crouch: inputSnapshot.crouch,
    jumpPressed: inputSnapshot.jump && !previousCharacterState.previousInput.jump,
    rootMotionVelocityX: input.rootMotionVelocityX,
    rootMotionVelocityY: input.rootMotionVelocityY,
  };
  const physics = stepCharacterController(
    previousCharacterState.physics,
    physicsInput,
    input.colliders,
    options.controllerConfig,
  );

  const actionMapping = mapCharacterInputToStateMachine(
    machine,
    inputSnapshot,
    options.actionParameterMap ?? {},
    previousCharacterState.previousInput,
  );
  const physicsParameters = mapPhysicsParameters(
    machine,
    physics.parameters,
    options.physicsParameterMap,
  );
  const parameters = {
    ...actionMapping.parameters,
    ...physicsParameters,
  };
  const triggers = [
    ...actionMapping.triggers,
    ...mapPhysicsEventTriggers(machine, physics.events, options.physicsEventParameterMap),
  ];
  const stateMachineOptions = options.stateMachineOptions ?? {};
  const evaluation = evaluateStateMachineOnDocument(
    document,
    clips,
    machine,
    previousMachineState,
    input.dtMs,
    { parameters, triggers: [...new Set(triggers)] },
    {
      ...stateMachineOptions,
      secondaryMotionStatesByRigId: previousCharacterState.secondaryMotionStatesByRigId,
    },
  );

  return {
    ...evaluation,
    nextCharacterState: {
      physics: physics.state,
      previousInput: inputSnapshot,
      secondaryMotionStatesByRigId: evaluation.nextSecondaryMotionStatesByRigId ?? {},
    },
    inputSnapshot,
    physicsEvents: physics.events,
    physicsParameters: physics.parameters,
  };
}

/** Creates a valid, default State Machine runtime snapshot for new characters. */
export function createCharacterStateMachineRuntimeState(
  machine: AnimationStateMachine,
): StateMachineRuntimeState {
  return createStateMachineRuntimeState(machine);
}

/** Convenience type guard for mappings keyed by stable rig ID. */
export function hasCharacterRigPose(
  poses: Readonly<DocumentRigPoseInput>,
  rigId: string,
): boolean {
  return poses[rigId] !== undefined;
}
