import { describe, expect, it } from 'vitest';
import {
  applyRadialDeadzone,
  createDefaultCharacterInputMap,
  readConnectedGamepads,
  remapCharacterInput,
  resolveCharacterInputFrame,
} from '../src/engines/rig/characterInput';
import type { CharacterGamepadSnapshot } from '../src/engines/rig/characterInput';

function gamepad(
  index: number,
  axes: number[],
  pressedButtons: number[] = [],
  connected = true,
): CharacterGamepadSnapshot {
  return {
    index,
    id: 'test-pad-' + index,
    connected,
    axes,
    buttons: Array.from({ length: 8 }, (_, buttonIndex) => ({
      pressed: pressedButtons.includes(buttonIndex),
      value: pressedButtons.includes(buttonIndex) ? 1 : 0,
    })),
  };
}

describe('Character keyboard/gamepad input mapping', () => {
  it('applies a radial deadzone and preserves full-range analog direction', () => {
    expect(applyRadialDeadzone(0.05, 0.05, 0.2)).toEqual({ x: 0, y: 0 });
    const full = applyRadialDeadzone(0.6, 0.8, 0.2);
    expect(full.x).toBeCloseTo(0.6, 6);
    expect(full.y).toBeCloseTo(0.8, 6);
  });

  it('combines keyboard actions and input from multiple connected gamepads', () => {
    const map = createDefaultCharacterInputMap();
    const frame = resolveCharacterInputFrame(
      new Set(['ArrowRight', ' ']),
      [gamepad(0, [0.4, 0], [0]), gamepad(1, [-0.8, 0.2], [1, 2]), gamepad(2, [1, 1], [], false)],
      map,
    );
    expect(frame.moveX).toBe(1); // keyboard takes priority over conflicting analog direction
    expect(frame.moveY).toBeCloseTo(0.2 / 0.8 * (0.8 - map.deadzone) / (1 - map.deadzone), 4);
    expect(frame.jump).toBe(true);
    expect(frame.attack).toBe(true);
    expect(frame.dash).toBe(true);
    expect(frame.connectedGamepadCount).toBe(2);
  });

  it('supports immutable keyboard and gamepad remapping', () => {
    const original = createDefaultCharacterInputMap();
    const remapped = remapCharacterInput(original, 'moveX', 'keyboard', ['j', 'l']);
    const frame = resolveCharacterInputFrame(new Set(['l']), [], remapped);
    expect(frame.moveX).toBe(1);
    expect(original.keyboard.moveX).not.toEqual(remapped.keyboard.moveX);

    const withCustomButton = remapCharacterInput(remapped, 'jump', 'gamepad', [{ kind: 'button', index: 7 }]);
    const customFrame = resolveCharacterInputFrame(new Set(), [gamepad(0, [0, 0], [7])], withCustomButton);
    expect(customFrame.jump).toBe(true);
  });

  it('polls hot-plugged gamepads safely and ignores disconnected slots', () => {
    const devices = [
      null,
      {
        index: 1,
        id: 'controller',
        connected: true,
        axes: [0.5, -0.25],
        buttons: [{ pressed: true, value: 1 }, { pressed: false, value: 0 }],
      },
      {
        index: 2,
        id: 'disconnected',
        connected: false,
        axes: [1, 1],
        buttons: [],
      },
    ];
    const result = readConnectedGamepads(() => devices);
    expect(result).toHaveLength(1);
    expect(result[0].index).toBe(1);
    expect(result[0].axes).toEqual([0.5, -0.25]);
    expect(result[0].buttons[0].pressed).toBe(true);
  });
});
