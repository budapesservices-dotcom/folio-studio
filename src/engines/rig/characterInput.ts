export type CharacterInputAction =
  | 'moveX' | 'moveY' | 'jump' | 'attack' | 'dash' | 'crouch' | 'interact';

export type CharacterGamepadBinding =
  | { readonly kind: 'button'; readonly index: number; readonly threshold?: number }
  | { readonly kind: 'axis'; readonly index: number; readonly scale?: number };

export interface CharacterInputMap {
  readonly deadzone: number;
  readonly keyboard: Partial<Record<CharacterInputAction, readonly string[]>>;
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
  readonly crouch: boolean;
  readonly interact: boolean;
  readonly connectedGamepadCount: number;
}

const ACTIONS: readonly CharacterInputAction[] = [
  'moveX', 'moveY', 'jump', 'attack', 'dash', 'crouch', 'interact',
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
      moveX: ['a', 'arrowleft', 'd', 'arrowright'],
      moveY: ['w', 'arrowup', 's', 'arrowdown'],
      jump: [' ', 'w', 'arrowup'],
      attack: ['f', 'j'],
      dash: ['e', 'shift'],
      crouch: ['c', 's', 'arrowdown'],
      interact: ['enter'],
    },
    gamepad: {
      moveX: [{ kind: 'axis', index: 0 }],
      moveY: [{ kind: 'axis', index: 1 }],
      jump: [{ kind: 'button', index: 0 }],
      attack: [{ kind: 'button', index: 2 }],
      dash: [{ kind: 'button', index: 1 }],
      crouch: [{ kind: 'button', index: 3 }],
      interact: [{ kind: 'button', index: 4 }],
    },
  };
}

/** Pure remapping helper; callers can persist the returned map in their project settings. */
export function remapCharacterInput(
  map: CharacterInputMap,
  action: CharacterInputAction,
  device: 'keyboard' | 'gamepad',
  bindings: readonly (string | CharacterGamepadBinding)[],
): CharacterInputMap {
  if (!ACTIONS.includes(action)) return map;
  if (device === 'keyboard') {
    const keys = bindings
      .filter((value): value is string => typeof value === 'string')
      .map(normalizeKey)
      .filter(Boolean);
    return { ...map, keyboard: { ...map.keyboard, [action]: [...new Set(keys)] } };
  }
  const gamepad = bindings.filter((value): value is CharacterGamepadBinding =>
    typeof value === 'object' && value !== null &&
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
    jump: false, attack: false, dash: false, crouch: false, interact: false,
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
    for (const action of ['jump', 'attack', 'dash', 'crouch', 'interact'] as const) {
      for (const binding of map.gamepad[action] ?? []) {
        if (binding.kind === 'button' && readButton(gamepad, binding)) buttons[action] = true;
      }
    }
  }

  const left = (map.keyboard.moveX ?? []).some((key) => keys.has(normalizeKey(key)) &&
    ['a', 'arrowleft'].includes(normalizeKey(key)));
  const right = (map.keyboard.moveX ?? []).some((key) => keys.has(normalizeKey(key)) &&
    ['d', 'arrowright'].includes(normalizeKey(key)));
  const up = (map.keyboard.moveY ?? []).some((key) => keys.has(normalizeKey(key)) &&
    ['w', 'arrowup'].includes(normalizeKey(key)));
  const down = (map.keyboard.moveY ?? []).some((key) => keys.has(normalizeKey(key)) &&
    ['s', 'arrowdown'].includes(normalizeKey(key)));
  if (left !== right) moveX = left ? -1 : 1;
  if (up !== down) moveY = up ? -1 : 1;

  for (const action of ['jump', 'attack', 'dash', 'crouch', 'interact'] as const) {
    if ((map.keyboard[action] ?? []).some((key) => keys.has(normalizeKey(key)))) buttons[action] = true;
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
