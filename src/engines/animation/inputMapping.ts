import type { AnimationStateMachine } from '../../core/document/types';

export type CharacterInputAction =
  | 'moveX'
  | 'moveY'
  | 'lookX'
  | 'lookY'
  | 'jump'
  | 'run'
  | 'crouch'
  | 'dash'
  | 'attack'
  | 'interact';

export type CharacterInputBinding =
  | { readonly device: 'keyboard'; readonly code: string }
  | { readonly device: 'gamepad-button'; readonly button: number; readonly gamepadIndex?: number }
  | {
      readonly device: 'gamepad-axis';
      readonly axis: number;
      readonly gamepadIndex?: number;
      readonly deadzone?: number;
      readonly invert?: boolean;
      /** Use a one-sided trigger value instead of the signed axis value. */
      readonly direction?: -1 | 1;
    };

export type CharacterInputBindings = Readonly<Partial<Record<CharacterInputAction, readonly CharacterInputBinding[]>>>;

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

export const DEFAULT_GAMEPAD_DEADZONE = 0.16;

const AXIS_ACTIONS = new Set<CharacterInputAction>(['moveX', 'moveY', 'lookX', 'lookY']);

export function applyAnalogDeadzone(value: number, deadzone = DEFAULT_GAMEPAD_DEADZONE): number {
  if (!Number.isFinite(value)) return 0;
  const safeDeadzone = Math.min(0.95, Math.max(0, Number.isFinite(deadzone) ? deadzone : DEFAULT_GAMEPAD_DEADZONE));
  const clamped = Math.min(1, Math.max(-1, value));
  const magnitude = Math.abs(clamped);
  if (magnitude <= safeDeadzone) return 0;
  const scaled = (magnitude - safeDeadzone) / (1 - safeDeadzone);
  return Math.sign(clamped) * Math.min(1, Math.max(0, scaled));
}

function findGamepads(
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
  if (binding.device === 'keyboard') return keyboardCodes.has(binding.code) ? 1 : 0;
  const candidates = findGamepads(gamepads, binding.gamepadIndex);
  let value = 0;
  for (const gamepad of candidates) {
    if (binding.device === 'gamepad-button') {
      const button = gamepad.buttons[binding.button];
      if (!button) continue;
      value = Math.max(value, button.pressed ? 1 : Math.min(1, Math.max(0, button.value)));
      continue;
    }
    const raw = gamepad.axes[binding.axis];
    if (typeof raw !== 'number') continue;
    const deadzoned = applyAnalogDeadzone(raw * (binding.invert ? -1 : 1), binding.deadzone);
    const directed = binding.direction === undefined
      ? deadzoned
      : Math.max(0, deadzoned * binding.direction);
    if (Math.abs(directed) > Math.abs(value)) value = directed;
  }
  return value;
}

/**
 * Reads a normalized action snapshot from any combination of keyboard and connected
 * gamepads. This function is deliberately polling-library/browser independent so the
 * editor, preview and exported runtime can share the same input semantics.
 */
export function sampleCharacterInput(
  bindings: CharacterInputBindings,
  keyboardCodes: ReadonlySet<string>,
  gamepads: readonly GamepadSnapshot[] = [],
): CharacterInputSnapshot {
  const values: Record<CharacterInputAction, number> = {
    moveX: 0, moveY: 0, lookX: 0, lookY: 0,
    jump: 0, run: 0, crouch: 0, dash: 0, attack: 0, interact: 0,
  };
  for (const action of Object.keys(bindings) as CharacterInputAction[]) {
    const actionBindings = bindings[action] ?? [];
    let strongest = 0;
    for (const binding of actionBindings) {
      const sampled = sampleBinding(binding, keyboardCodes, gamepads);
      if (Math.abs(sampled) > Math.abs(strongest)) strongest = sampled;
    }
    values[action] = AXIS_ACTIONS.has(action) ? strongest : (strongest >= 0.5 ? 1 : 0);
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

/** Returns a new bindings object; the caller can persist this value in project/user settings. */
export function remapCharacterInputBinding(
  bindings: CharacterInputBindings,
  action: CharacterInputAction,
  nextBinding: CharacterInputBinding,
  mode: 'replace' | 'append' = 'replace',
): CharacterInputBindings {
  const next = { ...bindings };
  const current = bindings[action] ?? [];
  next[action] = mode === 'append' ? [...current, nextBinding] : [nextBinding];
  return next;
}

export interface CharacterInputParameterMap {
  readonly [action: string]: string | undefined;
}

export interface MappedStateMachineInput {
  readonly parameters: Readonly<Record<string, boolean | number>>;
  readonly triggers: readonly string[];
}

/**
 * Maps an input action snapshot to existing State Machine parameters by stable parameter ID.
 * Trigger parameters are emitted as edge triggers and are never persisted as booleans.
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
      const wasPressed = previousSnapshot?.[action] === true ||
        (typeof previousSnapshot?.[action] === 'number' && (previousSnapshot[action] as number) >= 0.5);
      if (isPressed && !wasPressed) triggers.push(parameter.id);
    } else if (parameter.type === 'boolean') {
      parameters[parameter.id] = typeof value === 'boolean' ? value : value >= 0.5;
    } else if (parameter.type === 'number') {
      const numeric = typeof value === 'number' ? value : value ? 1 : 0;
      const min = parameter.min ?? Number.NEGATIVE_INFINITY;
      const max = parameter.max ?? Number.POSITIVE_INFINITY;
      parameters[parameter.id] = Math.min(max, Math.max(min, numeric));
    }
  }
  return { parameters, triggers };
}
