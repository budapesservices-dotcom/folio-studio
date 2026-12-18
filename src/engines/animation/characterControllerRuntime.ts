import type { AnimationStateMachine } from '../../core/document/types';
import type { StateMachineRuntimeState } from './stateMachine';
import type { CharacterAabbCollider, CharacterPhysicsConfig, CharacterPhysicsState, CharacterRootMotionDelta } from './characterPhysics';
import {
  fireStateMachineTrigger,
  setStateMachineParameter,
} from './stateMachine';
import {
  deriveCharacterAnimationParameters,
  stepCharacterPhysics,
} from './characterPhysics';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  resolveCharacterInput,
  type CharacterInputMapping,
  type CharacterInputSnapshot,
  type CharacterResolvedInput,
} from './characterInput';

export interface CharacterControllerRuntimeResult {
  readonly physics: ReturnType<typeof stepCharacterPhysics>;
  readonly input: CharacterResolvedInput;
  /** Named values can be resolved to State Machine parameter IDs by the owner document. */
  readonly animationParameters: Readonly<Record<string, number | boolean>>;
}

/**
 * Bridges remappable keyboard/gamepad intent into fixed-step character physics,
 * then produces the canonical locomotion parameters consumed by animation graphs.
 */
export function stepCharacterControllerRuntime(
  previousPhysics: CharacterPhysicsState,
  previousInputDown: CharacterResolvedInput['down'] | undefined,
  snapshot: CharacterInputSnapshot,
  colliders: readonly CharacterAabbCollider[],
  deltaSeconds: number,
  mapping: CharacterInputMapping = DEFAULT_CHARACTER_INPUT_MAPPING,
  physicsConfig: Partial<CharacterPhysicsConfig> = {},
  rootMotion: CharacterRootMotionDelta = { x: 0, y: 0 },
): CharacterControllerRuntimeResult {
  const input = resolveCharacterInput(snapshot, mapping, previousInputDown);
  const physics = stepCharacterPhysics(
    previousPhysics,
    {
      moveX: input.moveX,
      run: input.run,
      crouching: input.crouching,
      dropThrough: input.moveY > 0.55,
      jumpPressed: input.jumpPressed,
    },
    colliders,
    deltaSeconds,
    physicsConfig,
    rootMotion,
  );
  const animationParameters = {
    ...deriveCharacterAnimationParameters(physics.state, {
      run: input.run,
      crouching: input.crouching,
    }),
    jump: physics.events.jumped,
    dash: input.dashPressed,
    attack: input.attackPressed,
  };
  return { physics, input, animationParameters };
}


export interface CharacterStateMachineBridgeResult {
  readonly state: StateMachineRuntimeState;
  readonly updatedParameterIds: readonly string[];
  readonly firedTriggerIds: readonly string[];
}

/**
 * Applies controller output to a native State Machine using stable parameter IDs.
 * Locomotion values are written as parameters; jump/dash/attack are edge-triggered events.
 */
export function applyCharacterControllerOutputToStateMachine(
  machine: AnimationStateMachine,
  previous: StateMachineRuntimeState,
  controller: CharacterControllerRuntimeResult,
): CharacterStateMachineBridgeResult {
  let state = previous;
  const updatedParameterIds: string[] = [];
  const firedTriggerIds: string[] = [];
  const triggerNames = new Set(['jump', 'dash', 'attack']);

  for (const [name, value] of Object.entries(controller.animationParameters)) {
    if (triggerNames.has(name)) {
      if (value === true) {
        const parameter = machine.parameters.find((item) => item.name === name && item.type === 'trigger');
        if (!parameter) continue;
        state = fireStateMachineTrigger(machine, state, parameter.id);
        if (state.pendingTriggers.includes(parameter.id)) firedTriggerIds.push(parameter.id);
      }
      continue;
    }
    const parameter = machine.parameters.find((item) => item.name === name);
    if (!parameter || parameter.type === 'trigger') continue;
    const previousValue = state.parameters[parameter.id];
    state = setStateMachineParameter(machine, state, parameter.id, value);
    if (state.parameters[parameter.id] !== previousValue) updatedParameterIds.push(parameter.id);
  }

  return {
    state,
    updatedParameterIds: [...new Set(updatedParameterIds)],
    firedTriggerIds: [...new Set(firedTriggerIds)],
  };
}
