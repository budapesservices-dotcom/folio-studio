import type { AnimationStateMachine } from '../../core/document/types';
export type CharacterInputAction =
  | 'moveX' | 'moveY' | 'jump' | 'attack' | 'dash' | 'run' | 'crouch' | 'interact' | 'hurt' | 'die';

export interface CharacterKeyboardBinding {
  readonly key: string;
  /** Signed value for analog actions; button actions ignore this field. */
  readonly value?: number;
}

export type CharacterGamepadBinding =
  | { readonly kind: 'button'; readonly index: number; readonly threshold?: number }
  | { readonly kind: 'axis'; readonly index: number; readonly scale?: number };

export interface CharacterInputMap {
  readonly deadzone: number;
  readonly keyboard: Partial<Record<CharacterInputAction, readonly CharacterKeyboardBinding[]>>;
  readonly gamepad: Partial<Record<CharacterInputAction, readonly CharacterGamepadBinding[]>>;
}

export interface CharacterGamepadSnapshot {
  readonly index: number;
  readonly id: string;
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly { readonly pressed: boolean; readonly value: number }[];
}

export interface CharacterInputFrame {
  readonly moveX: number;
  readonly moveY: number;
  readonly jump: boolean;
  readonly attack: boolean;
  readonly dash: boolean;
  readonly hurt: boolean;
  readonly die: boolean;
  readonly run: boolean;
  readonly crouch: boolean;
  readonly interact: boolean;
  readonly connectedGamepadCount: number;
}

const ACTIONS: readonly CharacterInputAction[] = [
  'moveX', 'moveY', 'jump', 'attack', 'dash', 'run', 'crouch', 'interact', 'hurt', 'die',
];

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function normalizeKey(key: string): string {
  return key.trim().toLowerCase();
}

function defaultAxisValue(action: CharacterInputAction, key: string, index: number): number | undefined {
  if (action === 'moveX') {
    if (['a', 'arrowleft', 'left'].includes(key)) return -1;
    if (['d', 'arrowright', 'right'].includes(key)) return 1;
    return index === 0 ? -1 : 1;
  }
  if (action === 'moveY') {
    if (['w', 'arrowup', 'up'].includes(key)) return -1;
    if (['s', 'arrowdown', 'down'].includes(key)) return 1;
    return index === 0 ? -1 : 1;
  }
  return undefined;
}

export function applyRadialDeadzone(
  x: number,
  y: number,
  deadzone: number,
): { readonly x: number; readonly y: number } {
  const safeX = clamp(finite(x), -1, 1);
  const safeY = clamp(finite(y), -1, 1);
  const magnitude = Math.min(1, Math.hypot(safeX, safeY));
  const threshold = clamp(finite(deadzone, 0.18), 0, 0.95);
  if (magnitude <= threshold || magnitude <= 1e-8) return { x: 0, y: 0 };
  const normalizedMagnitude = (magnitude - threshold) / (1 - threshold);
  const scale = normalizedMagnitude / magnitude;
  return { x: safeX * scale, y: safeY * scale };
}

export function createDefaultCharacterInputMap(): CharacterInputMap {
  return {
    deadzone: 0.18,
    keyboard: {
      moveX: [{ key: 'a', value: -1 }, { key: 'arrowleft', value: -1 }, { key: 'd', value: 1 }, { key: 'arrowright', value: 1 }],
      moveY: [{ key: 'w', value: -1 }, { key: 'arrowup', value: -1 }, { key: 's', value: 1 }, { key: 'arrowdown', value: 1 }],
      jump: [{ key: ' ' }],
      attack: [{ key: 'f' }, { key: 'j' }],
      dash: [{ key: 'e' }],
      run: [{ key: 'shift' }],
      crouch: [{ key: 'c' }, { key: 's' }, { key: 'arrowdown' }],
      interact: [{ key: 'enter' }],
      hurt: [{ key: 'h' }],
      die: [{ key: 'x' }],
    },
    gamepad: {
      moveX: [{ kind: 'axis', index: 0 }],
      moveY: [{ kind: 'axis', index: 1 }],
      jump: [{ kind: 'button', index: 0 }],
      attack: [{ kind: 'button', index: 2 }],
      dash: [{ kind: 'button', index: 1 }],
      run: [{ kind: 'button', index: 6 }],
      crouch: [{ kind: 'button', index: 3 }],
      interact: [{ kind: 'button', index: 4 }],
    },
  };
}

/** Pure remapping helper; string bindings infer axis direction or accept explicit signed objects. */
export function remapCharacterInput(
  map: CharacterInputMap,
  action: CharacterInputAction,
  device: 'keyboard' | 'gamepad',
  bindings: readonly (string | CharacterKeyboardBinding | CharacterGamepadBinding)[],
): CharacterInputMap {
  if (!ACTIONS.includes(action)) return map;
  if (device === 'keyboard') {
    const keys: CharacterKeyboardBinding[] = [];
    for (let index = 0; index < bindings.length; index += 1) {
      const binding = bindings[index];
      if (typeof binding === 'string') {
        const key = normalizeKey(binding);
        if (key) keys.push({ key, ...(defaultAxisValue(action, key, index) !== undefined
          ? { value: defaultAxisValue(action, key, index) } : {}) });
      } else if ('key' in binding && typeof binding.key === 'string') {
        const key = normalizeKey(binding.key);
        if (key) keys.push({
          key,
          ...(Number.isFinite(binding.value) ? { value: clamp(binding.value as number, -1, 1) } : {}),
        });
      }
    }
    return { ...map, keyboard: { ...map.keyboard, [action]: keys } };
  }
  const gamepad = bindings.filter((value): value is CharacterGamepadBinding =>
    typeof value === 'object' && value !== null && 'kind' in value &&
    ((value.kind === 'button' && Number.isInteger(value.index) && value.index >= 0) ||
      (value.kind === 'axis' && Number.isInteger(value.index) && value.index >= 0)),
  );
  return { ...map, gamepad: { ...map.gamepad, [action]: gamepad } };
}

function readAxis(
  gamepad: CharacterGamepadSnapshot,
  binding: Extract<CharacterGamepadBinding, { kind: 'axis' }>,
): number {
  return clamp(finite(gamepad.axes[binding.index] ?? 0) * finite(binding.scale ?? 1, 1), -1, 1);
}

function readButton(
  gamepad: CharacterGamepadSnapshot,
  binding: Extract<CharacterGamepadBinding, { kind: 'button' }>,
): boolean {
  const button = gamepad.buttons[binding.index];
  return Boolean(button && (button.pressed || finite(button.value) >= clamp(finite(binding.threshold ?? 0.5), 0, 1)));
}

/**
 * Combines keyboard and every connected gamepad. Digital actions are OR-combined;
 * analog movement uses the strongest axis value before radial deadzone normalization.
 */
export function resolveCharacterInputFrame(
  pressedKeys: ReadonlySet<string>,
  gamepads: readonly CharacterGamepadSnapshot[],
  map: CharacterInputMap = createDefaultCharacterInputMap(),
): CharacterInputFrame {
  const keys = new Set([...pressedKeys].map(normalizeKey));
  const connected = gamepads.filter((gamepad) => gamepad.connected);
  let moveX = 0;
  let moveY = 0;
  const buttons: Record<Exclude<CharacterInputAction, 'moveX' | 'moveY'>, boolean> = {
    jump: false, attack: false, dash: false, run: false, crouch: false, interact: false, hurt: false, die: false,
  };

  for (const gamepad of connected) {
    for (const binding of map.gamepad.moveX ?? []) {
      if (binding.kind !== 'axis') continue;
      const value = readAxis(gamepad, binding);
      if (Math.abs(value) > Math.abs(moveX)) moveX = value;
    }
    for (const binding of map.gamepad.moveY ?? []) {
      if (binding.kind !== 'axis') continue;
      const value = readAxis(gamepad, binding);
      if (Math.abs(value) > Math.abs(moveY)) moveY = value;
    }
    for (const action of ['jump', 'attack', 'dash', 'run', 'crouch', 'interact', 'hurt', 'die'] as const) {
      for (const binding of map.gamepad[action] ?? []) {
        if (binding.kind === 'button' && readButton(gamepad, binding)) buttons[action] = true;
      }
    }
  }

  const keyboardAxis = (action: 'moveX' | 'moveY'): number => {
    let value = 0;
    for (const binding of map.keyboard[action] ?? []) {
      if (keys.has(normalizeKey(binding.key))) value += clamp(finite(binding.value ?? 0), -1, 1);
    }
    return clamp(value, -1, 1);
  };
  const keyboardX = keyboardAxis('moveX');
  const keyboardY = keyboardAxis('moveY');
  if (keyboardX !== 0) moveX = keyboardX;
  if (keyboardY !== 0) moveY = keyboardY;

  for (const action of ['jump', 'attack', 'dash', 'run', 'crouch', 'interact', 'hurt', 'die'] as const) {
    if ((map.keyboard[action] ?? []).some((binding) => keys.has(normalizeKey(binding.key)))) {
      buttons[action] = true;
    }
  }

  const movement = applyRadialDeadzone(moveX, moveY, map.deadzone);
  return {
    moveX: movement.x,
    moveY: movement.y,
    ...buttons,
    connectedGamepadCount: connected.length,
  };
}

/** Polling source supports hot-plug without module-level browser access or event listeners. */
export function readConnectedGamepads(
  getGamepads: () => ArrayLike<{
    readonly index: number;
    readonly id: string;
    readonly connected: boolean;
    readonly axes: ArrayLike<number>;
    readonly buttons: ArrayLike<{ readonly pressed: boolean; readonly value: number }>;
  } | null>,
): CharacterGamepadSnapshot[] {
  const source = getGamepads();
  const result: CharacterGamepadSnapshot[] = [];
  for (let i = 0; i < source.length; i += 1) {
    const gamepad = source[i];
    if (!gamepad || !gamepad.connected) continue;
    result.push({
      index: gamepad.index,
      id: gamepad.id,
      connected: true,
      axes: Array.from(gamepad.axes, (value) => clamp(finite(value), -1, 1)),
      buttons: Array.from(gamepad.buttons, (button) => ({
        pressed: Boolean(button.pressed),
        value: clamp(finite(button.value), 0, 1),
      })),
    });
  }
  return result;
}

export interface CharacterStateMachineInputUpdate {
  readonly parameters: Readonly<Record<string, boolean | number>>;
  readonly triggers: readonly string[];
}

export interface CharacterPhysicsParameterState {
  readonly grounded?: boolean;
  readonly velocityY?: number;
}

/**
 * Bridges the normalized multi-device input frame into a FOLIO State Machine.
 * Parameter mapping is semantic by authored parameter name; unknown parameters
 * are left untouched, and trigger IDs are emitted only for matching action names.
 */
export function mapCharacterInputFrameToStateMachineInputs(
  machine: AnimationStateMachine,
  frame: CharacterInputFrame,
  physics: CharacterPhysicsParameterState = {},
): CharacterStateMachineInputUpdate {
  const parameters: Record<string, boolean | number> = {};
  const triggers: string[] = [];
  const magnitude = Math.min(1, Math.hypot(frame.moveX, frame.moveY));
  const speed = magnitude * (frame.run ? 2 : 1);
  const actionByName: Readonly<Record<string, boolean>> = {
    jump: frame.jump,
    attack: frame.attack,
    dash: frame.dash,
    run: frame.run,
    crouch: frame.crouch,
    interact: frame.interact,
    hurt: frame.hurt,
    die: frame.die,
  };

  for (const parameter of machine.parameters) {
    const name = parameter.name.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (parameter.type === 'trigger') {
      if (actionByName[name] === true) triggers.push(parameter.id);
      continue;
    }

    if (parameter.type === 'number') {
      if (name === 'movespeed' || name === 'speed' || name === 'velocity') parameters[parameter.id] = speed;
      else if (name === 'facing' && Math.abs(frame.moveX) > 1e-6) parameters[parameter.id] = frame.moveX < 0 ? -1 : 1;
      else if (name === 'movex' || name === 'horizontal' || name === 'directionx') parameters[parameter.id] = frame.moveX;
      else if (name === 'movey' || name === 'vertical' || name === 'directiony') parameters[parameter.id] = frame.moveY;
      else if (name === 'velocityy' && physics.velocityY !== undefined) parameters[parameter.id] = finite(physics.velocityY);
      continue;
    }

    if (name === 'ismoving' || name === 'moving') parameters[parameter.id] = magnitude > 1e-3;
    else if (name === 'isrunning' || name === 'running') parameters[parameter.id] = frame.run && magnitude > 1e-3;
    else if (name === 'iscrouching' || name === 'crouching') parameters[parameter.id] = frame.crouch;
    else if (name === 'isgrounded' || name === 'grounded') {
      if (physics.grounded !== undefined) parameters[parameter.id] = physics.grounded;
    } else if (name in actionByName) parameters[parameter.id] = actionByName[name];
  }

  return { parameters, triggers };
}
