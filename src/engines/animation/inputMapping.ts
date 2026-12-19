import type {
  AnimationStateMachine,
  StateMachineInputAction,
  StateMachineInputBinding,
  StateMachineInputBindings,
  StateMachineInputParameterMap,
} from '../../core/document/types';

export type CharacterInputAction = StateMachineInputAction;
export type CharacterInputBinding = StateMachineInputBinding;
export type CharacterInputBindings = StateMachineInputBindings;
export type CharacterInputParameterMap = StateMachineInputParameterMap;

export interface GamepadButtonSnapshot {
  readonly pressed: boolean;
  readonly value: number;
}

export interface GamepadSnapshot {
  readonly index: number;
  readonly connected: boolean;
  readonly buttons: readonly GamepadButtonSnapshot[];
  readonly axes: readonly number[];
}

export interface CharacterInputSnapshot {
  readonly moveX: number;
  readonly moveY: number;
  readonly lookX: number;
  readonly lookY: number;
  readonly jump: boolean;
  readonly run: boolean;
  readonly crouch: boolean;
  readonly dash: boolean;
  readonly attack: boolean;
  readonly interact: boolean;
}

export interface MappedStateMachineInput {
  readonly parameters: Readonly<Record<string, boolean | number>>;
  readonly triggers: readonly string[];
}

export const DEFAULT_GAMEPAD_DEADZONE = 0.16;

const AXIS_ACTIONS = new Set<CharacterInputAction>(['moveX', 'moveY', 'lookX', 'lookY']);

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function applyAnalogDeadzone(value: number, deadzone = DEFAULT_GAMEPAD_DEADZONE): number {
  if (!Number.isFinite(value)) return 0;
  const safeDeadzone = clamp(
    Number.isFinite(deadzone) ? deadzone : DEFAULT_GAMEPAD_DEADZONE,
    0,
    0.95,
  );
  const clamped = clamp(value, -1, 1);
  const magnitude = Math.abs(clamped);
  if (magnitude <= safeDeadzone) return 0;
  return Math.sign(clamped) * clamp((magnitude - safeDeadzone) / (1 - safeDeadzone), 0, 1);
}

function getConnectedGamepads(
  gamepads: readonly GamepadSnapshot[],
  gamepadIndex?: number,
): readonly GamepadSnapshot[] {
  return gamepads.filter((gamepad) =>
    gamepad.connected && (gamepadIndex === undefined || gamepad.index === gamepadIndex),
  );
}

function sampleBinding(
  binding: CharacterInputBinding,
  keyboardCodes: ReadonlySet<string>,
  gamepads: readonly GamepadSnapshot[],
): number {
  if (binding.device === 'keyboard') {
    return keyboardCodes.has(binding.code) ? (binding.value ?? 1) : 0;
  }

  let strongest = 0;
  for (const gamepad of getConnectedGamepads(gamepads, binding.gamepadIndex)) {
    if (binding.device === 'gamepad-button') {
      const button = gamepad.buttons[binding.button];
      if (!button) continue;
      const value = button.pressed ? 1 : clamp(
        Number.isFinite(button.value) ? button.value : 0,
        0,
        1,
      );
      strongest = Math.max(strongest, value);
      continue;
    }

    const rawAxis = gamepad.axes[binding.axis];
    if (typeof rawAxis !== 'number' || !Number.isFinite(rawAxis)) continue;
    const signedAxis = rawAxis * (binding.invert ? -1 : 1);
    const deadzoned = applyAnalogDeadzone(signedAxis, binding.deadzone);
    const directed = binding.direction === undefined
      ? deadzoned
      : Math.max(0, deadzoned * binding.direction);
    if (Math.abs(directed) > Math.abs(strongest)) strongest = directed;
  }
  return strongest;
}

/**
 * Resolves normalized actions from keyboard and gamepad snapshots.
 * This module is pure: it never reads browser globals or physical devices.
 * Multiple bindings for one action use the strongest absolute input.
 */
export function sampleCharacterInput(
  bindings: CharacterInputBindings,
  keyboardCodes: ReadonlySet<string>,
  gamepads: readonly GamepadSnapshot[] = [],
): CharacterInputSnapshot {
  const values: Record<CharacterInputAction, number> = {
    moveX: 0,
    moveY: 0,
    lookX: 0,
    lookY: 0,
    jump: 0,
    run: 0,
    crouch: 0,
    dash: 0,
    attack: 0,
    interact: 0,
  };

  for (const action of Object.keys(bindings) as CharacterInputAction[]) {
    let strongest = 0;
    for (const binding of bindings[action] ?? []) {
      const sampled = sampleBinding(binding, keyboardCodes, gamepads);
      if (Math.abs(sampled) > Math.abs(strongest)) strongest = sampled;
    }
    values[action] = AXIS_ACTIONS.has(action)
      ? strongest
      : strongest >= 0.5 ? 1 : 0;
  }

  return {
    moveX: values.moveX,
    moveY: values.moveY,
    lookX: values.lookX,
    lookY: values.lookY,
    jump: values.jump >= 0.5,
    run: values.run >= 0.5,
    crouch: values.crouch >= 0.5,
    dash: values.dash >= 0.5,
    attack: values.attack >= 0.5,
    interact: values.interact >= 0.5,
  };
}

/** Returns a new map; other actions and the original bindings remain untouched. */
export function remapCharacterInputBinding(
  bindings: CharacterInputBindings,
  action: CharacterInputAction,
  nextBinding: CharacterInputBinding,
  mode: 'replace' | 'append' = 'replace',
): CharacterInputBindings {
  return {
    ...bindings,
    [action]: mode === 'append'
      ? [...(bindings[action] ?? []), nextBinding]
      : [nextBinding],
  };
}

/**
 * Maps actions to existing State Machine parameter IDs. Trigger parameters emit
 * only on a rising edge and are never persisted as booleans.
 */
export function mapCharacterInputToStateMachine(
  machine: AnimationStateMachine,
  snapshot: CharacterInputSnapshot,
  parameterMap: CharacterInputParameterMap,
  previousSnapshot?: Partial<CharacterInputSnapshot>,
): MappedStateMachineInput {
  const parameters: Record<string, boolean | number> = {};
  const triggers: string[] = [];
  const parameterById = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));

  for (const action of Object.keys(parameterMap) as CharacterInputAction[]) {
    const parameterId = parameterMap[action];
    if (!parameterId) continue;
    const parameter = parameterById.get(parameterId);
    if (!parameter) continue;

    const value = snapshot[action];
    if (parameter.type === 'trigger') {
      const isPressed = value === true || (typeof value === 'number' && value >= 0.5);
      const previousValue = previousSnapshot?.[action];
      const wasPressed = previousValue === true ||
        (typeof previousValue === 'number' && previousValue >= 0.5);
      if (isPressed && !wasPressed) triggers.push(parameter.id);
    } else if (parameter.type === 'boolean') {
      parameters[parameter.id] = typeof value === 'boolean' ? value : value >= 0.5;
    } else if (parameter.type === 'number') {
      const numeric = typeof value === 'number' ? value : value ? 1 : 0;
      parameters[parameter.id] = clamp(
        numeric,
        parameter.min ?? Number.NEGATIVE_INFINITY,
        parameter.max ?? Number.POSITIVE_INFINITY,
      );
    }
  }

  return { parameters, triggers };
}
