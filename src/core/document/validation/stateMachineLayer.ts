import type { StateBlendMode, StateMachineLayerConfig } from '../types';
import { STATE_BLEND_MODES, STATE_MACHINE_LIMITS } from '../stateMachineModel';
import { isFiniteNumber, isRecord, isString } from './primitives';

/** Validates optional State Machine Animation Layer settings without coupling them to UI code. */
export function isAnimationStateMachineLayer(value: unknown): value is StateMachineLayerConfig {
  if (!isRecord(value)) return false;
  const layer = value;
  if (layer.weight !== undefined && (!isFiniteNumber(layer.weight) || layer.weight < 0 || layer.weight > 1)) {
    return false;
  }
  if (
    layer.priority !== undefined &&
    (!isFiniteNumber(layer.priority) || !Number.isSafeInteger(layer.priority) ||
      layer.priority < STATE_MACHINE_LIMITS.MIN_PRIORITY || layer.priority > STATE_MACHINE_LIMITS.MAX_PRIORITY)
  ) {
    return false;
  }
  if (
    layer.blendMode !== undefined &&
    (!isString(layer.blendMode) || !STATE_BLEND_MODES.has(layer.blendMode as StateBlendMode))
  ) {
    return false;
  }
  if (layer.boneMask !== undefined) {
    if (!isRecord(layer.boneMask)) return false;
    const rigIds = Object.keys(layer.boneMask);
    if (rigIds.length > STATE_MACHINE_LIMITS.MAX_LAYER_MASK_RIGS) return false;
    for (const rigId of rigIds) {
      const boneIds = layer.boneMask[rigId];
      if (
        !isString(rigId) || rigId.trim().length === 0 || rigId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !Array.isArray(boneIds) || boneIds.length > STATE_MACHINE_LIMITS.MAX_LAYER_MASK_BONES_PER_RIG
      ) {
        return false;
      }
      const uniqueBoneIds = new Set<string>();
      for (const boneId of boneIds) {
        if (
          !isString(boneId) || boneId.trim().length === 0 || boneId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
          uniqueBoneIds.has(boneId)
        ) {
          return false;
        }
        uniqueBoneIds.add(boneId);
      }
    }
  }
  return true;
}
