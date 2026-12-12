import type { RigDefinition, StateBlendMode, StateMachineLayerConfig, StateMachineParameter } from '../types';
import { STATE_BLEND_MODES, STATE_MACHINE_LIMITS } from '../stateMachineModel';
import { isFiniteNumber, isRecord, isString } from './primitives';
import { isAnimationEasing } from './animation';

/** Validates optional State Machine Animation Layer settings without coupling them to UI code. */
export function isAnimationStateMachineLayer(value: unknown): value is StateMachineLayerConfig {
  if (!isRecord(value)) return false;
  const layer = value;
  if (layer.weight !== undefined && (!isFiniteNumber(layer.weight) || layer.weight < 0 || layer.weight > 1)) {
    return false;
  }
  if (
    layer.weightParameterId !== undefined &&
    (!isString(layer.weightParameterId) || layer.weightParameterId.trim().length === 0 ||
      layer.weightParameterId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
  ) {
    return false;
  }
  if (
    layer.weightTransitionMs !== undefined &&
    (!isFiniteNumber(layer.weightTransitionMs) || !Number.isSafeInteger(layer.weightTransitionMs) ||
      layer.weightTransitionMs < 0 || layer.weightTransitionMs > STATE_MACHINE_LIMITS.MAX_DURATION_MS)
  ) {
    return false;
  }
  if (layer.weightEasing !== undefined && !isAnimationEasing(layer.weightEasing)) return false;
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

export function hasValidStateMachineLayerWeightParameter(
  layer: StateMachineLayerConfig | undefined,
  parametersById: ReadonlyMap<string, StateMachineParameter>,
): boolean {
  const parameterId = layer?.weightParameterId;
  if (!parameterId) return true;
  const parameter = parametersById.get(parameterId);
  return parameter?.type === 'boolean' || parameter?.type === 'number';
}

/** Ensures a layer's Bone Mask points only to rigs and bones owned by its document. */
export function validateStateMachineLayerRigReferences(
  layer: StateMachineLayerConfig | undefined,
  rigs: readonly RigDefinition[] | undefined,
  machineName: string,
  ownerLabel: string,
): string | null {
  if (!layer?.boneMask) return null;
  const rigsById = new Map((rigs ?? []).map((rig) => [rig.id, rig]));
  for (const [rigId, boneIds] of Object.entries(layer.boneMask)) {
    const rig = rigsById.get(rigId);
    if (!rig) {
      return `State machine "${machineName}" in ${ownerLabel} references missing or out-of-scope rig "${rigId}" in its Animation Layer Bone Mask.`;
    }
    const validBoneIds = new Set(rig.bones.map((bone) => bone.id));
    for (const boneId of boneIds) {
      if (!validBoneIds.has(boneId)) {
        return `State machine "${machineName}" in ${ownerLabel} references missing bone "${boneId}" in Animation Layer rig "${rigId}".`;
      }
    }
  }
  return null;
}
