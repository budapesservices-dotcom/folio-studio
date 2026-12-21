import type { DesignNode } from '../types';
import { isOverrideFieldCompatibleWithNodeType } from '../components';
import { isRecord, isString } from './primitives';

function isComponentVariantOverride(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.fill === undefined || isString(value.fill)) &&
    (value.stroke === undefined || isString(value.stroke)) &&
    (value.text === undefined || isString(value.text)) &&
    (value.visible === undefined || typeof value.visible === 'boolean')
  );
}

export function isComponentVariantsList(
  value: unknown,
  validNodes?: ReadonlySet<string> | ReadonlyMap<string, DesignNode>,
): boolean {
  if (!Array.isArray(value)) return false;
  const axisIds = new Set<string>();
  for (const axis of value) {
    if (
      !isRecord(axis) ||
      !isString(axis.id) || !axis.id.trim() ||
      !isString(axis.name) || !axis.name.trim() ||
      !isString(axis.defaultOptionId) || !axis.defaultOptionId.trim() ||
      !Array.isArray(axis.options) || axis.options.length === 0
    ) {
      return false;
    }
    if (axisIds.has(axis.id)) return false;
    axisIds.add(axis.id);

    const optionIds = new Set<string>();
    for (const option of axis.options) {
      if (
        !isRecord(option) ||
        !isString(option.id) || !option.id.trim() ||
        !isString(option.label) || !option.label.trim() ||
        !isRecord(option.overrides)
      ) {
        return false;
      }
      if (optionIds.has(option.id)) return false;
      optionIds.add(option.id);

      for (const [nodeId, patch] of Object.entries(option.overrides)) {
        if (!isString(nodeId) || !nodeId.trim() || !isComponentVariantOverride(patch)) return false;
        if (validNodes) {
          if (validNodes instanceof Map) {
            const targetNode = validNodes.get(nodeId);
            if (!targetNode) return false;
            const typedPatch = patch as Record<string, unknown>;
            if (typedPatch.text !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'text')) return false;
            if (typedPatch.fill !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'fill')) return false;
            if (typedPatch.stroke !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'stroke')) return false;
          } else if (!validNodes.has(nodeId)) {
            return false;
          }
        }
      }
    }
    if (!optionIds.has(axis.defaultOptionId)) return false;
  }
  return true;
}

export function isComponentSlotsList(
  value: unknown,
  validNodes?: ReadonlySet<string> | ReadonlyMap<string, DesignNode>,
): boolean {
  if (!Array.isArray(value)) return false;
  const slotIds = new Set<string>();
  for (const slot of value) {
    if (
      !isRecord(slot) ||
      !isString(slot.id) || !slot.id.trim() ||
      !isString(slot.name) || !slot.name.trim() ||
      !isString(slot.targetNodeId) || !slot.targetNodeId.trim() ||
      (slot.description !== undefined && !isString(slot.description)) ||
      (slot.defaultText !== undefined && !isString(slot.defaultText))
    ) {
      return false;
    }
    if (slotIds.has(slot.id)) return false;
    slotIds.add(slot.id);
    if (validNodes) {
      if (validNodes instanceof Map) {
        const targetNode = validNodes.get(slot.targetNodeId);
        if (!targetNode) return false;
        if (slot.defaultText !== undefined && !isOverrideFieldCompatibleWithNodeType(targetNode.type, 'text')) {
          return false;
        }
      } else if (!validNodes.has(slot.targetNodeId)) {
        return false;
      }
    }
  }
  return true;
}
