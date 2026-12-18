export const CHARACTER_INPUT_ACTIONS = [
  'left',
  'right',
  'up',
  'down',
  'run',
  'crouch',
  'jump',
  'dash',
  'attack',
] as const;

export type CharacterInputAction = (typeof CHARACTER_INPUT_ACTIONS)[number];

export interface CharacterGamepadSnapshot {
  readonly id: string;
  readonly axes: readonly number[];
  readonly buttons: readonly (boolean | number)[];
}

export interface CharacterInputSnapshot {
  readonly keysDown: readonly string[];
  readonly gamepads?: readonly CharacterGamepadSnapshot[];
}

export interface CharacterGamepadMapping {
  readonly axisX: number;
  readonly axisY: number;
  readonly deadzone: number;
  readonly buttons: Partial<Record<CharacterInputAction, number>>;
}

export interface CharacterInputMapping {
  readonly version: 1;
  readonly keyboard: Partial<Record<CharacterInputAction, readonly string[]>>;
  readonly gamepad: CharacterGamepadMapping;
}

export interface CharacterResolvedInput {
  readonly moveX: number;
  readonly moveY: number;
  readonly run: boolean;
  readonly crouching: boolean;
  readonly jumpPressed: boolean;
  readonly dashPressed: boolean;
  readonly attackPressed: boolean;
  readonly down: Readonly<Record<CharacterInputAction, boolean>>;
  readonly justPressed: Readonly<Record<CharacterInputAction, boolean>>;
}

export const DEFAULT_CHARACTER_INPUT_MAPPING: CharacterInputMapping = Object.freeze({
  version: 1,
  keyboard: {
    left: ['a', 'arrowleft'],
    right: ['d', 'arrowright'],
    up: ['w', 'arrowup'],
    down: ['s', 'arrowdown'],
    run: ['shift'],
    crouch: ['c'],
    jump: ['space'],
    dash: ['e'],
    attack: ['f'],
  },
  gamepad: {
    axisX: 0,
    axisY: 1,
    deadzone: 0.18,
    buttons: {
      jump: 0,
      dash: 1,
      attack: 2,
      run: 4,
      crouch: 3,
    },
  },
});

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeKey(key: string): string {
  const normalized = key.trim().toLowerCase();
  return normalized === ' ' ? 'space' : normalized;
}

function sanitizeAxis(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, -1, 1) : 0;
}

/** Rescales an analog stick outside the deadzone back into the full [-1, 1] range. */
export function applyGamepadDeadzone(value: number, deadzone: number): number {
  const axis = sanitizeAxis(value);
  const zone = clamp(Number.isFinite(deadzone) ? deadzone : 0.18, 0, 0.95);
  const magnitude = Math.abs(axis);
  if (magnitude <= zone) return 0;
  return Math.sign(axis) * ((magnitude - zone) / (1 - zone));
}

function buttonIsDown(value: boolean | number | undefined): boolean {
  if (typeof value === 'boolean') return value;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0.5;
}

function chooseStrongestAxis(
  gamepads: readonly CharacterGamepadSnapshot[],
  axisIndex: number,
  deadzone: number,
): number {
  let strongest = 0;
  if (!Number.isInteger(axisIndex) || axisIndex < 0) return strongest;
  for (const gamepad of gamepads) {
    const raw = sanitizeAxis(gamepad.axes[axisIndex]);
    const normalized = applyGamepadDeadzone(raw, deadzone);
    if (Math.abs(normalized) > Math.abs(strongest)) strongest = normalized;
  }
  return strongest;
}

function gamepadActionDown(
  gamepads: readonly CharacterGamepadSnapshot[],
  action: CharacterInputAction,
  buttonIndex: number | undefined,
): boolean {
  if (buttonIndex === undefined || !Number.isInteger(buttonIndex) || buttonIndex < 0) return false;
  return gamepads.some((gamepad) => buttonIsDown(gamepad.buttons[buttonIndex]));
}

function emptyActionRecord(): Record<CharacterInputAction, boolean> {
  return {
    left: false,
    right: false,
    up: false,
    down: false,
    run: false,
    crouch: false,
    jump: false,
    dash: false,
    attack: false,
  };
}

/**
 * Resolves multiple keyboards/gamepads into one stable character intent snapshot.
 * Previous down flags are supplied by the caller to derive edge-triggered actions.
 */
export function resolveCharacterInput(
  snapshot: CharacterInputSnapshot,
  mapping: CharacterInputMapping = DEFAULT_CHARACTER_INPUT_MAPPING,
  previousDown?: Readonly<Partial<Record<CharacterInputAction, boolean>>>,
): CharacterResolvedInput {
  const keys = new Set(snapshot.keysDown.map(normalizeKey));
  const gamepads = snapshot.gamepads ?? [];
  const axes = mapping.gamepad;
  const axisX = chooseStrongestAxis(gamepads, axes.axisX, axes.deadzone);
  const axisY = chooseStrongestAxis(gamepads, axes.axisY, axes.deadzone);
  const down = emptyActionRecord();
  const justPressed = emptyActionRecord();

  for (const action of CHARACTER_INPUT_ACTIONS) {
    const configuredKeys = mapping.keyboard[action] ?? [];
    const keyboardDown = configuredKeys.some((key) => keys.has(normalizeKey(key)));
    const buttonDown = gamepadActionDown(gamepads, action, axes.buttons[action]);
    down[action] = keyboardDown || buttonDown;
    justPressed[action] = down[action] && previousDown?.[action] !== true;
  }

  const left = down.left ? 1 : 0;
  const right = down.right ? 1 : 0;
  const up = down.up ? 1 : 0;
  const downAxis = down.down ? 1 : 0;

  return {
    moveX: clamp(right - left + axisX, -1, 1),
    moveY: clamp(downAxis - up + axisY, -1, 1),
    run: down.run,
    crouching: down.crouch,
    jumpPressed: justPressed.jump,
    dashPressed: justPressed.dash,
    attackPressed: justPressed.attack,
    down,
    justPressed,
  };
}
