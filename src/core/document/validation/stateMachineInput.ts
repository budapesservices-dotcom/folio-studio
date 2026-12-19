import type { StateMachineParameter } from '../types';
import { STATE_MACHINE_LIMITS } from '../stateMachineModel';
import { isFiniteNumber, isRecord, isString } from './primitives';

const STATE_MACHINE_INPUT_ACTIONS = new Set([
  'moveX', 'moveY', 'lookX', 'lookY',
  'jump', 'run', 'crouch', 'dash', 'attack', 'interact',
]);
const STATE_MACHINE_AXIS_ACTIONS = new Set(['moveX', 'moveY', 'lookX', 'lookY']);
const STATE_MACHINE_INPUT_CONFIG_KEYS = new Set(['enabled', 'bindings', 'parameterMap']);
const STATE_MACHINE_INPUT_BINDING_KEYS = {
  keyboard: new Set(['device', 'code', 'value']),
  'gamepad-button': new Set(['device', 'button', 'gamepadIndex']),
  'gamepad-axis': new Set(['device', 'axis', 'gamepadIndex', 'deadzone', 'invert', 'direction']),
} as const;

export function isValidStateMachineInputConfig(
  value: unknown,
  paramById: ReadonlyMap<string, StateMachineParameter>,
): boolean {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !STATE_MACHINE_INPUT_CONFIG_KEYS.has(key)) ||
    typeof value.enabled !== 'boolean' ||
    !isRecord(value.bindings) ||
    !isRecord(value.parameterMap)
  ) return false;

  for (const action of Object.keys(value.bindings)) {
    if (!STATE_MACHINE_INPUT_ACTIONS.has(action)) return false;
    const bindings = value.bindings[action];
    if (!Array.isArray(bindings) || bindings.length > 12) return false;
    for (const binding of bindings) {
      if (!isRecord(binding) || !isString(binding.device)) return false;
      const allowedKeys = STATE_MACHINE_INPUT_BINDING_KEYS[
        binding.device as keyof typeof STATE_MACHINE_INPUT_BINDING_KEYS
      ];
      if (!allowedKeys || Object.keys(binding).some((key) => !allowedKeys.has(key as never))) return false;

      if (binding.device === 'keyboard') {
        if (!isString(binding.code) || binding.code.trim().length === 0 || binding.code.length > 64) return false;
        if (binding.value !== undefined && binding.value !== -1 && binding.value !== 1) return false;
      } else if (binding.device === 'gamepad-button') {
        if (
          !isFiniteNumber(binding.button) ||
          !Number.isSafeInteger(binding.button) ||
          binding.button < 0 ||
          binding.button > 63
        ) return false;
        if (
          binding.gamepadIndex !== undefined &&
          (!isFiniteNumber(binding.gamepadIndex) ||
            !Number.isSafeInteger(binding.gamepadIndex) ||
            binding.gamepadIndex < 0 ||
            binding.gamepadIndex > 15)
        ) return false;
      } else if (binding.device === 'gamepad-axis') {
        if (
          !isFiniteNumber(binding.axis) ||
          !Number.isSafeInteger(binding.axis) ||
          binding.axis < 0 ||
          binding.axis > 31
        ) return false;
        if (
          binding.gamepadIndex !== undefined &&
          (!isFiniteNumber(binding.gamepadIndex) ||
            !Number.isSafeInteger(binding.gamepadIndex) ||
            binding.gamepadIndex < 0 ||
            binding.gamepadIndex > 15)
        ) return false;
        if (binding.deadzone !== undefined &&
          (!isFiniteNumber(binding.deadzone) || binding.deadzone < 0 || binding.deadzone > 0.95)) return false;
        if (binding.invert !== undefined && typeof binding.invert !== 'boolean') return false;
        if (binding.direction !== undefined && binding.direction !== -1 && binding.direction !== 1) return false;
      } else {
        return false;
      }
    }
  }

  for (const action of Object.keys(value.parameterMap)) {
    if (!STATE_MACHINE_INPUT_ACTIONS.has(action)) return false;
    const parameterId = value.parameterMap[action];
    if (
      !isString(parameterId) ||
      parameterId.trim().length === 0 ||
      parameterId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH
    ) return false;
    const parameter = paramById.get(parameterId);
    if (!parameter) return false;
    if (STATE_MACHINE_AXIS_ACTIONS.has(action)) {
      if (parameter.type !== 'number') return false;
    } else if (parameter.type !== 'boolean' && parameter.type !== 'trigger') {
      return false;
    }
  }
  return true;
}
