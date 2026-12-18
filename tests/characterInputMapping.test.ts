import { describe, expect, it } from 'vitest';
import {
  applyRadialDeadzone,
  createCharacterInputRuntimeState,
  mapCharacterInput,
  type GamepadSnapshot,
} from '../src/engines/character';

describe('Character Controller input mapping', () => {
  it('applies a radial deadzone and rescales the remaining analog range', () => {
    expect(applyRadialDeadzone(0.1, 0.1, 0.2)).toEqual({ x: 0, y: 0 });
    const value = applyRadialDeadzone(0.6, 0, 0.2);
    expect(value.x).toBeCloseTo(0.5, 4);
    expect(value.y).toBe(0);
  });

  it('normalizes the browser Space key to remapped "space" tokens and edge-detects actions', () => {
    const space = mapCharacterInput({
      keyboard: new Set([' ']),
      keyboardMapping: { jump: ['space'] },
    }, createCharacterInputRuntimeState());
    expect(space.frame.jumpHeld).toBe(true);
    expect(space.frame.jumpPressed).toBe(true);
    const first = mapCharacterInput({
      keyboard: new Set(['l', 'j']),
      keyboardMapping: { moveRight: ['l'], jump: ['j'] },
    }, createCharacterInputRuntimeState());
    expect(first.frame.moveX).toBe(1);
    expect(first.frame.jumpHeld).toBe(true);
    expect(first.frame.jumpPressed).toBe(true);

    const held = mapCharacterInput({
      keyboard: new Set(['l', 'j']),
      keyboardMapping: { moveRight: ['l'], jump: ['j'] },
    }, first.nextState);
    expect(held.frame.jumpHeld).toBe(true);
    expect(held.frame.jumpPressed).toBe(false);

    const actionKeys = mapCharacterInput({
      keyboard: new Set(['h', 'x']),
    }, createCharacterInputRuntimeState());
    expect(actionKeys.frame.hurtPressed).toBe(true);
    expect(actionKeys.frame.diePressed).toBe(true);
  });

  it('merges multiple connected gamepads, selecting the strongest stick and OR-ing buttons', () => {
    const pads: GamepadSnapshot[] = [
      {
        id: 'pad-a',
        index: 0,
        connected: true,
        axes: [0.45, 0],
        buttons: [{ pressed: false }, { pressed: true }],
      },
      {
        id: 'pad-b',
        index: 1,
        connected: true,
        axes: [0.9, -0.3],
        buttons: [
          { pressed: true },
          { pressed: false },
          { pressed: true },
          { pressed: true },
          { pressed: false },
          { pressed: false },
          { pressed: false },
          { pressed: true },
        ],
      },
    ];
    const result = mapCharacterInput({ gamepads: pads }, createCharacterInputRuntimeState());
    expect(result.frame.connectedGamepadCount).toBe(2);
    expect(result.frame.moveX).toBeGreaterThan(0.8);
    expect(result.frame.moveY).toBeLessThan(0);
    expect(result.frame.jumpPressed).toBe(true);
    expect(result.frame.dashPressed).toBe(true);
    expect(result.frame.hurtPressed).toBe(true);
    expect(result.frame.diePressed).toBe(true);
  });

  it('honors per-device remapping and clamps invalid axis values safely', () => {
    const result = mapCharacterInput({
      gamepads: [{
        id: 'custom-pad',
        index: 0,
        connected: true,
        axes: [NaN, 0, -0.75],
        buttons: [0, 0, 1, 0],
      }],
      gamepadMappingsById: {
        'custom-pad': { moveXAxis: 2, moveYAxis: 1, attackButton: 2 },
      },
    }, createCharacterInputRuntimeState());
    expect(result.frame.moveX).toBeLessThan(-0.5);
    expect(result.frame.attackPressed).toBe(true);
  });
});
