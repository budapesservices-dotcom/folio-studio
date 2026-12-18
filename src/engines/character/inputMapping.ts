export type CharacterInputAction = 'jump' | 'attack' | 'dash' | 'run' | 'crouch' | 'hurt' | 'die';

export interface GamepadButtonSnapshot {
  readonly pressed?: boolean;
  readonly value?: number;
}

export interface GamepadSnapshot {
  readonly id: string;
  readonly index: number;
  readonly connected: boolean;
  readonly axes: readonly number[];
  readonly buttons: readonly (number | GamepadButtonSnapshot)[];
}

export interface GamepadInputMapping {
  readonly moveXAxis: number;
  readonly moveYAxis: number;
  readonly jumpButton: number;
  readonly attackButton: number;
  readonly dashButton: number;
  readonly runButton: number;
  readonly crouchButton: number;
  readonly hurtButton: number;
  readonly dieButton: number;
  readonly deadzone: number;
}

export interface CharacterKeyboardMapping {
  readonly moveLeft: readonly string[];
  readonly moveRight: readonly string[];
  readonly moveUp: readonly string[];
  readonly moveDown: readonly string[];
  readonly jump: readonly string[];
  readonly attack: readonly string[];
  readonly dash: readonly string[];
  readonly run: readonly string[];
  readonly crouch: readonly string[];
  readonly hurt: readonly string[];
  readonly die: readonly string[];
}

export interface CharacterInputRuntimeState {
  readonly previousActions: Readonly<Record<CharacterInputAction, boolean>>;
}

export interface CharacterInputFrame {
  readonly moveX: number;
  readonly moveY: number;
  readonly jumpHeld: boolean;
  readonly jumpPressed: boolean;
  readonly attackHeld: boolean;
  readonly attackPressed: boolean;
  readonly dashHeld: boolean;
  readonly dashPressed: boolean;
  readonly runHeld: boolean;
  readonly crouchHeld: boolean;
  readonly hurtPressed: boolean;
  readonly diePressed: boolean;
  readonly connectedGamepadCount: number;
}

export interface CharacterInputMappingOptions {
  readonly keyboard?: readonly string[] | ReadonlySet<string>;
  readonly keyboardMapping?: Partial<CharacterKeyboardMapping>;
  readonly gamepads?: readonly GamepadSnapshot[];
  readonly gamepadMappingsById?: Readonly<Record<string, Partial<GamepadInputMapping>>>;
  readonly defaultGamepadMapping?: Partial<GamepadInputMapping>;
}

export const DEFAULT_KEYBOARD_MAPPING: CharacterKeyboardMapping = Object.freeze({
  moveLeft: ['a', 'arrowleft'],
  moveRight: ['d', 'arrowright'],
  moveUp: ['w', 'arrowup'],
  moveDown: ['s', 'arrowdown'],
  jump: ['space'],
  attack: ['f'],
  dash: ['e'],
  run: ['shift'],
  crouch: ['c'],
  hurt: ['h'],
  die: ['x'],
});

export const DEFAULT_GAMEPAD_MAPPING: GamepadInputMapping = Object.freeze({
  moveXAxis: 0,
  moveYAxis: 1,
  jumpButton: 0,
  attackButton: 2,
  dashButton: 1,
  runButton: 5,
  crouchButton: 4,
  hurtButton: 3,
  dieButton: 7,
  deadzone: 0.18,
});

export function createCharacterInputRuntimeState(): CharacterInputRuntimeState {
  return {
    previousActions: {
      jump: false,
      attack: false,
      dash: false,
      run: false,
      crouch: false,
      hurt: false,
      die: false,
    },
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function buttonPressed(button: number | GamepadButtonSnapshot | undefined): boolean {
  if (typeof button === 'number') return button >= 0.5;
  return Boolean(button?.pressed || (button?.value ?? 0) >= 0.5);
}

function readAxis(axes: readonly number[], index: number): number {
  const value = axes[index];
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, -1, 1) : 0;
}

/** Applies a circular/radial deadzone, preserving direction and the full outer range. */
export function applyRadialDeadzone(x: number, y: number, deadzone: number): { x: number; y: number } {
  const safeX = clamp(Number.isFinite(x) ? x : 0, -1, 1);
  const safeY = clamp(Number.isFinite(y) ? y : 0, -1, 1);
  const safeDeadzone = clamp(Number.isFinite(deadzone) ? deadzone : DEFAULT_GAMEPAD_MAPPING.deadzone, 0, 0.95);
  const magnitude = Math.hypot(safeX, safeY);
  if (magnitude <= safeDeadzone || magnitude <= 1e-8) return { x: 0, y: 0 };
  const scaledMagnitude = clamp((magnitude - safeDeadzone) / (1 - safeDeadzone), 0, 1);
  const scale = scaledMagnitude / magnitude;
  return { x: safeX * scale, y: safeY * scale };
}

function normalizeKeyboardKey(value: string): string {
  if (value === ' ') return 'space';
  const normalized = value.trim().toLowerCase();
  if (normalized === 'spacebar' || normalized === 'space') return 'space';
  if (normalized === 'esc') return 'escape';
  return normalized;
}

function isDown(keys: ReadonlySet<string>, values: readonly string[]): boolean {
  return values.some((key) => keys.has(normalizeKeyboardKey(key)));
}

/**
 * Merges keyboard and every connected mapped gamepad. When multiple controllers
 * are active, movement uses the strongest stick vector and buttons are ORed.
 * Trigger actions are edge-detected against caller-owned previous state.
 */
export function mapCharacterInput(
  options: CharacterInputMappingOptions,
  previousState: CharacterInputRuntimeState = createCharacterInputRuntimeState(),
): { readonly frame: CharacterInputFrame; readonly nextState: CharacterInputRuntimeState } {
  // Normalize both KeyboardEvent.key values and saved mapping tokens. In
  // particular, browsers report Space as " " while the UI naturally writes "space".
  const keys = new Set(Array.from(options.keyboard ?? [], normalizeKeyboardKey));
  const keyMap: CharacterKeyboardMapping = { ...DEFAULT_KEYBOARD_MAPPING, ...(options.keyboardMapping ?? {}) };
  const keyMoveX = Number(isDown(keys, keyMap.moveRight)) - Number(isDown(keys, keyMap.moveLeft));
  const keyMoveY = Number(isDown(keys, keyMap.moveDown)) - Number(isDown(keys, keyMap.moveUp));

  let padMoveX = 0;
  let padMoveY = 0;
  let padMagnitude = 0;
  let padJump = false;
  let padAttack = false;
  let padDash = false;
  let padRun = false;
  let padCrouch = false;
  let padHurt = false;
  let padDie = false;
  let connectedGamepadCount = 0;

  for (const gamepad of options.gamepads ?? []) {
    if (!gamepad.connected) continue;
    connectedGamepadCount += 1;
    const mapping: GamepadInputMapping = {
      ...DEFAULT_GAMEPAD_MAPPING,
      ...(options.defaultGamepadMapping ?? {}),
      ...(options.gamepadMappingsById?.[gamepad.id] ?? {}),
    };
    const vector = applyRadialDeadzone(
      readAxis(gamepad.axes, mapping.moveXAxis),
      readAxis(gamepad.axes, mapping.moveYAxis),
      mapping.deadzone,
    );
    const magnitude = Math.hypot(vector.x, vector.y);
    if (magnitude > padMagnitude) {
      padMagnitude = magnitude;
      padMoveX = vector.x;
      padMoveY = vector.y;
    }
    padJump ||= buttonPressed(gamepad.buttons[mapping.jumpButton]);
    padAttack ||= buttonPressed(gamepad.buttons[mapping.attackButton]);
    padDash ||= buttonPressed(gamepad.buttons[mapping.dashButton]);
    padRun ||= buttonPressed(gamepad.buttons[mapping.runButton]);
    padCrouch ||= buttonPressed(gamepad.buttons[mapping.crouchButton]);
    padHurt ||= buttonPressed(gamepad.buttons[mapping.hurtButton]);
    padDie ||= buttonPressed(gamepad.buttons[mapping.dieButton]);
  }

  const moveMagnitudeKeyboard = Math.hypot(keyMoveX, keyMoveY);
  const moveMagnitudeGamepad = Math.hypot(padMoveX, padMoveY);
  const useGamepadMove = moveMagnitudeGamepad > moveMagnitudeKeyboard;
  const moveX = clamp(useGamepadMove ? padMoveX : keyMoveX, -1, 1);
  const moveY = clamp(useGamepadMove ? padMoveY : keyMoveY, -1, 1);

  const actionDown = {
    jump: isDown(keys, keyMap.jump) || padJump,
    attack: isDown(keys, keyMap.attack) || padAttack,
    dash: isDown(keys, keyMap.dash) || padDash,
    run: isDown(keys, keyMap.run) || padRun,
    crouch: isDown(keys, keyMap.crouch) || padCrouch,
    hurt: isDown(keys, keyMap.hurt) || padHurt,
    die: isDown(keys, keyMap.die) || padDie,
  };
  const prev = previousState.previousActions;
  const frame: CharacterInputFrame = {
    moveX,
    moveY,
    jumpHeld: actionDown.jump,
    jumpPressed: actionDown.jump && !prev.jump,
    attackHeld: actionDown.attack,
    attackPressed: actionDown.attack && !prev.attack,
    dashHeld: actionDown.dash,
    dashPressed: actionDown.dash && !prev.dash,
    runHeld: actionDown.run,
    crouchHeld: actionDown.crouch,
    hurtPressed: actionDown.hurt && !prev.hurt,
    diePressed: actionDown.die && !prev.die,
    connectedGamepadCount,
  };

  return { frame, nextState: { previousActions: actionDown } };
}
