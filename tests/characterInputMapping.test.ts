import { describe, expect, it } from 'vitest';
import type { AnimationStateMachine } from '../src/core/document/types';
import {
  applyAnalogDeadzone,
  mapCharacterInputToStateMachine,
  remapCharacterInputBinding,
  sampleCharacterInput,
  type CharacterInputBindings,
  type CharacterInputSnapshot,
} from '../src/engines/animation';

describe('Character input mapping', () => {
  it('normalizes analog deadzones symmetrically and rejects non-finite values', () => {
    expect(applyAnalogDeadzone(0.1, 0.2)).toBe(0);
    expect(applyAnalogDeadzone(-0.1, 0.2)).toBe(0);
    expect(applyAnalogDeadzone(0.6, 0.2)).toBeCloseTo(0.5, 6);
    expect(applyAnalogDeadzone(-0.6, 0.2)).toBeCloseTo(-0.5, 6);
    expect(applyAnalogDeadzone(Number.NaN, 0.2)).toBe(0);
    expect(applyAnalogDeadzone(1, 0.95)).toBe(1);
  });

  it('combines keyboard and connected multi-gamepad snapshots using strongest input', () => {
    const bindings: CharacterInputBindings = {
      moveX: [
        { device: 'gamepad-axis', axis: 0, deadzone: 0.2 },
        { device: 'keyboard', code: 'KeyA', value: -1 },
      ],
      jump: [
        { device: 'gamepad-button', button: 0, gamepadIndex: 0 },
        { device: 'keyboard', code: 'Space' },
      ],
      run: [{ device: 'gamepad-button', button: 1 }],
    };
    const snapshot = sampleCharacterInput(
      bindings,
      new Set(['Space']),
      [
        {
          index: 0,
          connected: true,
          axes: [-0.6],
          buttons: [{ pressed: false, value: 0.2 }, { pressed: true, value: 1 }],
        },
        {
          index: 1,
          connected: false,
          axes: [1],
          buttons: [{ pressed: true, value: 1 }],
        },
      ],
    );

    expect(snapshot.moveX).toBeCloseTo(-0.5, 6);
    expect(snapshot.jump).toBe(true);
    expect(snapshot.run).toBe(true);
  });

  it('supports axis inversion/direction and immutable binding remapping', () => {
    const original: CharacterInputBindings = {
      moveX: [{ device: 'gamepad-axis', axis: 0, invert: true, direction: 1, deadzone: 0 }],
      jump: [{ device: 'keyboard', code: 'Space' }],
    };
    const sampled = sampleCharacterInput(original, new Set(), [{
      index: 0,
      connected: true,
      axes: [-0.75],
      buttons: [],
    }]);
    expect(sampled.moveX).toBeCloseTo(0.75, 6);

    const appended = remapCharacterInputBinding(
      original,
      'jump',
      { device: 'gamepad-button', button: 2, gamepadIndex: 0 },
      'append',
    );
    const replaced = remapCharacterInputBinding(
      original,
      'jump',
      { device: 'keyboard', code: 'KeyJ' },
    );
    expect(appended.jump).toHaveLength(2);
    expect(replaced.jump).toEqual([{ device: 'keyboard', code: 'KeyJ' }]);
    expect(original.jump).toEqual([{ device: 'keyboard', code: 'Space' }]);
  });

  it('maps stable parameter IDs, clamps numeric values and emits triggers only on rising edges', () => {
    const machine = {
      parameters: [
        { id: 'param-move-x', name: 'Move X', type: 'number', defaultValue: 0, min: -1, max: 1 },
        { id: 'param-running', name: 'Running', type: 'boolean', defaultValue: false },
        { id: 'param-jump', name: 'Jump', type: 'trigger' },
      ],
    } as unknown as AnimationStateMachine;
    const snapshot: CharacterInputSnapshot = {
      moveX: 1.8,
      moveY: 0,
      lookX: 0,
      lookY: 0,
      jump: true,
      run: true,
      crouch: false,
      dash: false,
      attack: false,
      interact: false,
    };
    const map = { moveX: 'param-move-x', run: 'param-running', jump: 'param-jump' };
    const pressed = mapCharacterInputToStateMachine(machine, snapshot, map, { jump: false });
    const held = mapCharacterInputToStateMachine(machine, snapshot, map, snapshot);

    expect(pressed.parameters).toEqual({
      'param-move-x': 1,
      'param-running': true,
    });
    expect(pressed.triggers).toEqual(['param-jump']);
    expect(held.triggers).toEqual([]);
  });
});
