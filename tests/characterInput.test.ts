import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  mergeCharacterInputFrames,
  readCharacterGamepadInput,
  readCharacterKeyboardInput,
  toCharacterControllerInput,
  type GamepadSnapshot,
} from '../src/engines/rig/characterInput';

describe('Unified character input mapping', () => {
  it('normalizes keyboard movement and action buttons', () => {
    const frame = readCharacterKeyboardInput(new Set(['d', 'shift', 'f', ' ']));
    expect(frame.moveX).toBe(1);
    expect(frame.run).toBe(true);
    expect(frame.attackPressed).toBe(true);
    expect(frame.jumpPressed).toBe(true);
  });

  it('applies radial deadzone remapping to analog sticks', () => {
    const pad: GamepadSnapshot = {
      index: 0,
      connected: true,
      axes: [0.08, 0.08, 0.6, 0],
      buttons: [],
    };
    const frame = readCharacterGamepadInput([pad]);
    expect(frame.moveX).toBe(0);
    expect(frame.moveY).toBe(0);
    expect(frame.lookX).toBeGreaterThan(0.5);
    expect(frame.lookX).toBeLessThan(0.6);
  });

  it('combines buttons from multiple connected devices and chooses the strongest stick', () => {
    const pads: GamepadSnapshot[] = [
      {
        index: 0,
        connected: true,
        axes: [0.3, 0, 0, 0],
        buttons: [{ pressed: true }],
      },
      {
        index: 1,
        connected: true,
        axes: [-0.8, 0, 0, 0],
        buttons: [{ value: 0 }, { pressed: true }],
      },
      {
        index: 2,
        connected: false,
        axes: [1, 1, 1, 1],
        buttons: [{ pressed: true }],
      },
    ];
    const frame = readCharacterGamepadInput(pads);
    expect(frame.moveX).toBeLessThan(-0.7);
    expect(frame.jumpPressed).toBe(true);
    expect(frame.dashPressed).toBe(true);
  });

  it('merges keyboard and gamepad input then emits native controller parameters and triggers', () => {
    const keyboard = readCharacterKeyboardInput(new Set(['d']));
    const pad = readCharacterGamepadInput([{
      index: 0,
      connected: true,
      axes: [0, 0, -0.7, 0.2],
      buttons: [{ pressed: true }, { pressed: true }],
    }]);
    const frame = mergeCharacterInputFrames(keyboard, pad);
    const result = toCharacterControllerInput(frame);
    expect(result.parameters.moveSpeed).toBe(1);
    expect(result.parameters.facing).toBe(1);
    expect(result.parameters.lookX).toBeLessThan(0);
    expect(result.triggers).toEqual(['jump', 'dash']);
  });

  it('keeps mapping definitions explicit and configurable', () => {
    const mapping = DEFAULT_CHARACTER_INPUT_MAPPING;
    expect(mapping.gamepad.stickDeadzone).toBeGreaterThan(0);
    expect(mapping.gamepad.buttons.jump).toBe(0);
    const custom = readCharacterKeyboardInput(new Set(['j']), {
      ...mapping.keyboard,
      moveLeft: ['j'],
    });
    expect(custom.moveX).toBe(-1);
  });
});
