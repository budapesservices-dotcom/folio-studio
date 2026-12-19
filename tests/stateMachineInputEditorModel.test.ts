import { describe, expect, it } from 'vitest';
import {
  createDefaultStateMachineInputConfig,
  updateStateMachineGamepadAxis,
  updateStateMachineGamepadAxisSettings,
  updateStateMachineGamepadButton,
  updateStateMachineGamepadIndex,
  updateStateMachineInputParameter,
  updateStateMachineKeyboardBinding,
} from '../src/app/workspace/stateMachineInputEditorModel';

describe('State Machine input authoring model', () => {
  it('creates backward-compatible opt-in defaults for keyboard and standard gamepad controls', () => {
    const config = createDefaultStateMachineInputConfig();
    expect(config.enabled).toBe(true);
    expect(config.bindings.moveX).toContainEqual({ device: 'keyboard', code: 'KeyA', value: -1 });
    expect(config.bindings.moveX).toContainEqual({ device: 'gamepad-axis', axis: 0, deadzone: 0.16 });
    expect(config.bindings.jump).toContainEqual({ device: 'gamepad-button', button: 0 });
    expect(config.parameterMap).toEqual({});
  });

  it('remaps axis keyboard slots without deleting gamepad bindings or the other slot', () => {
    const config = createDefaultStateMachineInputConfig();
    const next = updateStateMachineKeyboardBinding(config, 'moveX', 0, 'KeyQ');
    expect(next.bindings.moveX).toContainEqual({ device: 'keyboard', code: 'KeyQ', value: -1 });
    expect(next.bindings.moveX).toContainEqual({ device: 'keyboard', code: 'KeyD', value: 1 });
    expect(next.bindings.moveX).toContainEqual({ device: 'gamepad-axis', axis: 0, deadzone: 0.16 });

    const cleared = updateStateMachineKeyboardBinding(next, 'moveX', 1, '');
    expect(cleared.bindings.moveX).not.toContainEqual(expect.objectContaining({ device: 'keyboard', value: 1 }));
    expect(cleared.bindings.moveX).toContainEqual({ device: 'keyboard', code: 'KeyQ', value: -1 });
  });

    const legacyImplicitPositive = {
      ...config,
      bindings: {
        ...config.bindings,
        moveX: [
          { device: 'keyboard' as const, code: 'KeyD' },
          { device: 'keyboard' as const, code: 'KeyA', value: -1 as const },
        ],
      },
    };
    const replacedPositive = updateStateMachineKeyboardBinding(legacyImplicitPositive, 'moveX', 1, 'KeyL');
    expect(replacedPositive.bindings.moveX).toContainEqual({ device: 'keyboard', code: 'KeyL', value: 1 });
    expect(replacedPositive.bindings.moveX).not.toContainEqual({ device: 'keyboard', code: 'KeyD' });

  it('updates gamepad axes, deadzones, inversion, and device selection without changing keyboard input', () => {
    const config = createDefaultStateMachineInputConfig();
    const changedAxis = updateStateMachineGamepadAxis(config, 'moveX', 3);
    const tuned = updateStateMachineGamepadAxisSettings(changedAxis, 'moveX', { deadzone: 0.24, invert: true });
    const directed = updateStateMachineGamepadAxisSettings(tuned, 'moveX', { direction: -1 });
    const device = updateStateMachineGamepadIndex(directed, 'moveX', 2);
    expect(device.bindings.moveX).toContainEqual({
      device: 'gamepad-axis',
      axis: 3,
      deadzone: 0.24,
      invert: true,
      direction: -1,
      gamepadIndex: 2,
    });
    const bothDirections = updateStateMachineGamepadAxisSettings(device, 'moveX', { direction: null });
    expect(bothDirections.bindings.moveX).toContainEqual({
      device: 'gamepad-axis',
      axis: 3,
      deadzone: 0.24,
      invert: true,
      gamepadIndex: 2,
    });
    expect(device.bindings.moveX).toContainEqual({ device: 'keyboard', code: 'KeyA', value: -1 });
    expect(updateStateMachineGamepadIndex(device, 'moveX', null).bindings.moveX)
      .not.toContainEqual(expect.objectContaining({ device: 'gamepad-axis', gamepadIndex: 2 }));
  });

  it('updates or clears gamepad button bindings and routes actions to parameter IDs', () => {
    const config = createDefaultStateMachineInputConfig();
    const button = updateStateMachineGamepadButton(config, 'jump', 7);
    const mapped = updateStateMachineInputParameter(button, 'jump', 'trigger-jump');
    const clearedMap = updateStateMachineInputParameter(mapped, 'jump', '');
    const clearedButton = updateStateMachineGamepadButton(clearedMap, 'jump', null);

    expect(mapped.bindings.jump).toContainEqual({ device: 'gamepad-button', button: 7 });
    expect(mapped.parameterMap.jump).toBe('trigger-jump');
    expect(clearedMap.parameterMap.jump).toBeUndefined();
    expect(clearedButton.bindings.jump).toEqual([{ device: 'keyboard', code: 'Space' }]);

    const alternateKeys = updateStateMachineKeyboardBinding(config, 'jump', 0, 'Space, KeyJ');
    expect(alternateKeys.bindings.jump).toContainEqual({ device: 'keyboard', code: 'Space' });
    expect(alternateKeys.bindings.jump).toContainEqual({ device: 'keyboard', code: 'KeyJ' });
  });
});
