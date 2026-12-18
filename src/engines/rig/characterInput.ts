/**
 * Device-independent character input normalization.
 *
 * Keyboard and Gamepad API values are normalized into the same action frame.
 * Gamepad sampling accepts injected snapshots, so it is deterministic in tests
 * and usable in browser runtimes without coupling the rig engine to window APIs.
 */

export type CharacterInputButtonAction =
  | 'jump'
  | 'attack'
  | 'dash'
  | 'crouch'
  | 'run'
  | 'interact';

export interface CharacterKeyboardBindings {
  readonly moveLeft: readonly string[];
  readonly moveRight: readonly string[];
  readonly moveUp: readonly string[];
  readonly moveDown: readonly string[];
  readonly buttons: Readonly<Record<CharacterInputButtonAction, readonly string[]>>;
}

export interface CharacterGamepadBindings {
  readonly moveAxes: readonly [number, number];
  readonly lookAxes: readonly [number, number];
  readonly buttons: Readonly<Record<CharacterInputButtonAction, number>>;
  readonly stickDeadzone: number;
  readonly triggerThreshold: number;
  readonly invertMoveY: boolean;
  readonly invertLookY: boolean;
}

export interface CharacterInputMapping {
  readonly keyboard: CharacterKeyboardBindings;
  readonly gamepad: CharacterGamepadBindings;
}

export interface CharacterInputFrame {
  readonly moveX: number;
  readonly moveY: number;
  readonly lookX: number;
  readonly lookY: number;
  readonly run: boolean;
  readonly crouch: boolean;
  readonly jumpPressed: boolean;
  readonly attackPressed: boolean;
  readonly dashPressed: boolean;
  readonly interactPressed: boolean;
}

export interface GamepadButtonSnapshot {
  readonly pressed?: boolean;
  readonly value?: number;
}

export interface GamepadSnapshot {
  readonly index: number;
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly GamepadButtonSnapshot[];
}

export const DEFAULT_CHARACTER_INPUT_MAPPING: CharacterInputMapping = Object.freeze({
  keyboard: {
    moveLeft: ['a', 'arrowleft'],
    moveRight: ['d', 'arrowright'],
    moveUp: ['w', 'arrowup'],
    moveDown: ['s', 'arrowdown'],
    buttons: {
      jump: [' ', 'space', 'spacebar'],
      attack: ['f'],
      dash: ['e'],
      crouch: ['c'],
      run: ['shift'],
      interact: ['r'],
    },
  },
  gamepad: {
    moveAxes: [0, 1],
    lookAxes: [2, 3],
    buttons: {
      jump: 0,
      attack: 2,
      dash: 1,
      crouch: 3,
      run: 4,
      interact: 5,
    },
    stickDeadzone: 0.16,
    triggerThreshold: 0.5,
    invertMoveY: false,
    invertLookY: false,
  },
});

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : 0));
}

function isPressed(pressedKeys: ReadonlySet<string>, bindings: readonly string[]): boolean {
  return bindings.some((key) => pressedKeys.has(key.toLowerCase()));
}

function normalizeStick(xValue: number, yValue: number, deadzoneValue: number): readonly [number, number] {
  const x = clamp(xValue, -1, 1);
  const y = clamp(yValue, -1, 1);
  const magnitude = Math.hypot(x, y);
  const deadzone = clamp(deadzoneValue, 0, 0.95);
  if (magnitude <= deadzone || magnitude <= 1e-8) return [0, 0];
  const normalizedMagnitude = clamp((Math.min(1, magnitude) - deadzone) / (1 - deadzone), 0, 1);
  const scale = normalizedMagnitude / magnitude;
  return [x * scale, y * scale];
}

function getAxis(pad: GamepadSnapshot, index: number): number {
  const value = pad.axes[index];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function getButton(pad: GamepadSnapshot, index: number, threshold: number): boolean {
  const button = pad.buttons[index];
  if (!button) return false;
  return Boolean(button.pressed) || (typeof button.value === 'number' && button.value >= threshold);
}

function strongestStick(
  pads: readonly GamepadSnapshot[],
  axisIndices: readonly [number, number],
  deadzone: number,
  invertY: boolean,
): readonly [number, number] {
  let bestX = 0;
  let bestY = 0;
  let bestMagnitude = 0;
  for (const pad of pads) {
    if (!pad.connected) continue;
    const [x, rawY] = normalizeStick(
      getAxis(pad, axisIndices[0]),
      getAxis(pad, axisIndices[1]),
      deadzone,
    );
    const y = invertY ? -rawY : rawY;
    const magnitude = Math.hypot(x, y);
    if (magnitude > bestMagnitude) {
      bestMagnitude = magnitude;
      bestX = x;
      bestY = y;
    }
  }
  return [bestX, bestY];
}

export function readCharacterKeyboardInput(
  pressedKeys: ReadonlySet<string>,
  mapping: CharacterKeyboardBindings = DEFAULT_CHARACTER_INPUT_MAPPING.keyboard,
): CharacterInputFrame {
  const moveX = Number(isPressed(pressedKeys, mapping.moveRight)) - Number(isPressed(pressedKeys, mapping.moveLeft));
  const moveY = Number(isPressed(pressedKeys, mapping.moveDown)) - Number(isPressed(pressedKeys, mapping.moveUp));
  const button = (action: CharacterInputButtonAction) => isPressed(pressedKeys, mapping.buttons[action]);
  return {
    moveX: clamp(moveX, -1, 1),
    moveY: clamp(moveY, -1, 1),
    lookX: 0,
    lookY: 0,
    run: button('run'),
    crouch: button('crouch'),
    jumpPressed: button('jump'),
    attackPressed: button('attack'),
    dashPressed: button('dash'),
    interactPressed: button('interact'),
  };
}

export function readCharacterGamepadInput(
  gamepads: readonly GamepadSnapshot[],
  mapping: CharacterGamepadBindings = DEFAULT_CHARACTER_INPUT_MAPPING.gamepad,
): CharacterInputFrame {
  const connected = gamepads.filter((pad) => pad.connected);
  const [moveX, moveY] = strongestStick(
    connected,
    mapping.moveAxes,
    mapping.stickDeadzone,
    mapping.invertMoveY,
  );
  const [lookX, lookY] = strongestStick(
    connected,
    mapping.lookAxes,
    mapping.stickDeadzone,
    mapping.invertLookY,
  );
  const anyButton = (action: CharacterInputButtonAction) =>
    connected.some((pad) => getButton(pad, mapping.buttons[action], mapping.triggerThreshold));

  return {
    moveX,
    moveY,
    lookX,
    lookY,
    run: anyButton('run'),
    crouch: anyButton('crouch'),
    jumpPressed: anyButton('jump'),
    attackPressed: anyButton('attack'),
    dashPressed: anyButton('dash'),
    interactPressed: anyButton('interact'),
  };
}

function strongestAxis(a: number, b: number): number {
  return Math.abs(a) >= Math.abs(b) ? a : b;
}

/** Merges devices: strongest analog intent wins, digital actions are OR-composed. */
export function mergeCharacterInputFrames(
  keyboard: CharacterInputFrame,
  gamepad: CharacterInputFrame,
): CharacterInputFrame {
  return {
    moveX: clamp(strongestAxis(keyboard.moveX, gamepad.moveX), -1, 1),
    moveY: clamp(strongestAxis(keyboard.moveY, gamepad.moveY), -1, 1),
    lookX: clamp(strongestAxis(keyboard.lookX, gamepad.lookX), -1, 1),
    lookY: clamp(strongestAxis(keyboard.lookY, gamepad.lookY), -1, 1),
    run: keyboard.run || gamepad.run,
    crouch: keyboard.crouch || gamepad.crouch,
    jumpPressed: keyboard.jumpPressed || gamepad.jumpPressed,
    attackPressed: keyboard.attackPressed || gamepad.attackPressed,
    dashPressed: keyboard.dashPressed || gamepad.dashPressed,
    interactPressed: keyboard.interactPressed || gamepad.interactPressed,
  };
}

/** Maps a normalized input frame to the native Character Controller parameter names. */
export function toCharacterControllerInput(frame: CharacterInputFrame, grounded?: boolean, previousFacing: -1 | 1 = 1): {
  readonly parameters: Readonly<Record<string, boolean | number>>;
  readonly triggers: readonly string[];
} {
  const horizontal = clamp(frame.moveX, -1, 1);
  const vertical = clamp(frame.moveY, -1, 1);
  const baseSpeed = Math.min(1, Math.hypot(horizontal, vertical));
  const triggers: string[] = [];
  if (frame.jumpPressed) triggers.push('jump');
  if (frame.attackPressed) triggers.push('attack');
  if (frame.dashPressed) triggers.push('dash');

  return {
    parameters: {
      moveSpeed: baseSpeed * (frame.run ? 2 : 1),
      facing: Math.abs(horizontal) > 0.05 ? Math.sign(horizontal) : previousFacing,
      isRunning: frame.run && baseSpeed > 0.05,
      isCrouching: frame.crouch,
      lookX: clamp(frame.lookX, -1, 1),
      lookY: clamp(frame.lookY, -1, 1),
      ...(typeof grounded === 'boolean' ? { grounded } : {}),
    },
    triggers,
  };
}
