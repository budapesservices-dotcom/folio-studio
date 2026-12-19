import type {
  StateMachineInputAction,
  StateMachineInputBinding,
  StateMachineInputConfig,
} from '../../core/document/types';

export interface StateMachineInputActionDefinition {
  readonly id: StateMachineInputAction;
  readonly label: string;
  readonly isAxis: boolean;
}

/** Canonical starter bindings; users can edit or clear every action in the Inspector. */
export const STATE_MACHINE_INPUT_ACTIONS: readonly StateMachineInputActionDefinition[] = [
  { id: 'moveX', label: 'Move Horizontal', isAxis: true },
  { id: 'moveY', label: 'Move Vertical', isAxis: true },
  { id: 'lookX', label: 'Look Horizontal', isAxis: true },
  { id: 'lookY', label: 'Look Vertical', isAxis: true },
  { id: 'jump', label: 'Jump', isAxis: false },
  { id: 'run', label: 'Run', isAxis: false },
  { id: 'crouch', label: 'Crouch', isAxis: false },
  { id: 'dash', label: 'Dash', isAxis: false },
  { id: 'attack', label: 'Attack', isAxis: false },
  { id: 'interact', label: 'Interact', isAxis: false },
];

export const DEFAULT_STATE_MACHINE_GAMEPAD_DEADZONE = 0.16;

export function createDefaultStateMachineInputConfig(): StateMachineInputConfig {
  return {
    enabled: true,
    bindings: {
      moveX: [
        { device: 'keyboard', code: 'KeyA', value: -1 },
        { device: 'keyboard', code: 'KeyD', value: 1 },
        { device: 'gamepad-axis', axis: 0, deadzone: DEFAULT_STATE_MACHINE_GAMEPAD_DEADZONE },
      ],
      moveY: [
        { device: 'keyboard', code: 'KeyW', value: -1 },
        { device: 'keyboard', code: 'KeyS', value: 1 },
        { device: 'gamepad-axis', axis: 1, deadzone: DEFAULT_STATE_MACHINE_GAMEPAD_DEADZONE },
      ],
      lookX: [{ device: 'gamepad-axis', axis: 2, deadzone: DEFAULT_STATE_MACHINE_GAMEPAD_DEADZONE }],
      lookY: [{ device: 'gamepad-axis', axis: 3, deadzone: DEFAULT_STATE_MACHINE_GAMEPAD_DEADZONE }],
      jump: [
        { device: 'keyboard', code: 'Space' },
        { device: 'gamepad-button', button: 0 },
      ],
      run: [
        { device: 'keyboard', code: 'ShiftLeft' },
        { device: 'gamepad-button', button: 4 },
      ],
      crouch: [
        { device: 'keyboard', code: 'KeyC' },
        { device: 'gamepad-button', button: 1 },
      ],
      dash: [
        { device: 'keyboard', code: 'KeyE' },
        { device: 'gamepad-button', button: 5 },
      ],
      attack: [
        { device: 'keyboard', code: 'KeyF' },
        { device: 'gamepad-button', button: 2 },
      ],
      interact: [
        { device: 'keyboard', code: 'KeyG' },
        { device: 'gamepad-button', button: 3 },
      ],
    },
    parameterMap: {},
  };
}

function withActionBindings(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  bindings: readonly StateMachineInputBinding[],
): StateMachineInputConfig {
  return {
    ...config,
    bindings: { ...config.bindings, [action]: bindings },
  };
}

export function updateStateMachineKeyboardBinding(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  slot: number,
  rawCode: string,
): StateMachineInputConfig {
  const definition = STATE_MACHINE_INPUT_ACTIONS.find((entry) => entry.id === action);
  if (!definition) return config;
  const code = rawCode.trim();
  const current = config.bindings[action] ?? [];
  const keyboard = current.filter(
    (binding): binding is Extract<StateMachineInputBinding, { device: 'keyboard' }> =>
      binding.device === 'keyboard',
  );
  const otherBindings = current.filter((binding) => binding.device !== 'keyboard');

  if (!definition.isAxis) {
    const codes = code.split(',').map((entry) => entry.trim()).filter(Boolean);
    return withActionBindings(
      config,
      action,
      [...otherBindings, ...codes.map((entry) => ({ device: 'keyboard' as const, code: entry }))],
    );
  }

  if (slot !== 0 && slot !== 1) return config;
  const sign: -1 | 1 = slot === 0 ? -1 : 1;
  const otherKeyboard = keyboard.filter((binding) => (binding.value ?? 1) !== sign);
  const nextKeyboard = code
    ? [...otherKeyboard, { device: 'keyboard' as const, code, value: sign }]
    : otherKeyboard;
  nextKeyboard.sort((a, b) => (a.value ?? 1) - (b.value ?? 1));
  return withActionBindings(config, action, [...otherBindings, ...nextKeyboard]);
}

export function updateStateMachineGamepadAxis(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  axis: number | null,
): StateMachineInputConfig {
  const definition = STATE_MACHINE_INPUT_ACTIONS.find((entry) => entry.id === action);
  if (!definition?.isAxis) return config;
  const current = config.bindings[action] ?? [];
  const previous = current.find(
    (binding): binding is Extract<StateMachineInputBinding, { device: 'gamepad-axis' }> =>
      binding.device === 'gamepad-axis',
  );
  const otherBindings = current.filter((binding) => binding.device !== 'gamepad-axis');
  if (axis === null) return withActionBindings(config, action, otherBindings);
  const next: StateMachineInputBinding = {
    device: 'gamepad-axis',
    axis: Math.max(0, Math.min(31, Math.round(axis))),
    deadzone: previous?.deadzone ?? DEFAULT_STATE_MACHINE_GAMEPAD_DEADZONE,
    ...(previous?.gamepadIndex !== undefined ? { gamepadIndex: previous.gamepadIndex } : {}),
    ...(previous?.invert !== undefined ? { invert: previous.invert } : {}),
    ...(previous?.direction !== undefined ? { direction: previous.direction } : {}),
  };
  return withActionBindings(config, action, [...otherBindings, next]);
}

export function updateStateMachineGamepadButton(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  button: number | null,
): StateMachineInputConfig {
  const definition = STATE_MACHINE_INPUT_ACTIONS.find((entry) => entry.id === action);
  if (!definition || definition.isAxis) return config;
  const current = config.bindings[action] ?? [];
  const previous = current.find(
    (binding): binding is Extract<StateMachineInputBinding, { device: 'gamepad-button' }> =>
      binding.device === 'gamepad-button',
  );
  const otherBindings = current.filter((binding) => binding.device !== 'gamepad-button');
  if (button === null) return withActionBindings(config, action, otherBindings);
  const next: StateMachineInputBinding = {
    device: 'gamepad-button',
    button: Math.max(0, Math.min(63, Math.round(button))),
    ...(previous?.gamepadIndex !== undefined ? { gamepadIndex: previous.gamepadIndex } : {}),
  };
  return withActionBindings(config, action, [...otherBindings, next]);
}

export function updateStateMachineGamepadIndex(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  gamepadIndex: number | null,
): StateMachineInputConfig {
  const definition = STATE_MACHINE_INPUT_ACTIONS.find((entry) => entry.id === action);
  if (!definition) return config;
  const current = config.bindings[action] ?? [];
  const next = current.map((binding): StateMachineInputBinding => {
    if (definition.isAxis) {
      if (binding.device !== 'gamepad-axis') return binding;
      if (gamepadIndex === null) {
        const { gamepadIndex: _removed, ...rest } = binding;
        return rest;
      }
      return { ...binding, gamepadIndex: Math.max(0, Math.min(15, Math.round(gamepadIndex))) };
    }
    if (binding.device !== 'gamepad-button') return binding;
    if (gamepadIndex === null) {
      const { gamepadIndex: _removed, ...rest } = binding;
      return rest;
    }
    return { ...binding, gamepadIndex: Math.max(0, Math.min(15, Math.round(gamepadIndex))) };
  });
  return withActionBindings(config, action, next);
}

export function updateStateMachineGamepadAxisSettings(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  patch: {
    readonly deadzone?: number;
    readonly invert?: boolean;
    readonly direction?: -1 | 1 | null;
  },
): StateMachineInputConfig {
  const current = config.bindings[action] ?? [];
  let changed = false;
  const next = current.map((binding): StateMachineInputBinding => {
    if (binding.device !== 'gamepad-axis') return binding;
    changed = true;
    const next = {
      ...binding,
      ...(patch.deadzone !== undefined
        ? { deadzone: Math.max(0, Math.min(0.95, patch.deadzone)) }
        : {}),
      ...(patch.invert !== undefined ? { invert: patch.invert } : {}),
    };
    if (patch.direction === null) {
      const { direction: _direction, ...withoutDirection } = next;
      return withoutDirection;
    }
    return patch.direction !== undefined ? { ...next, direction: patch.direction } : next;
  });
  return changed ? withActionBindings(config, action, next) : config;
}

export function updateStateMachineInputParameter(
  config: StateMachineInputConfig,
  action: StateMachineInputAction,
  parameterId: string,
): StateMachineInputConfig {
  const parameterMap = { ...config.parameterMap };
  if (parameterId) parameterMap[action] = parameterId;
  else delete parameterMap[action];
  return { ...config, parameterMap };
}
