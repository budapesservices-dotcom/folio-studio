import { isPrototypeActiveTargetBinding } from '../../document/validation/prototype';

/** Validates a bounded, unique item-to-state mapping mutation payload. */
export function isActiveTargetBindingsMutationPayload(value: unknown): boolean {
  if (value === null) return true;
  if (!Array.isArray(value) || value.length > 128) return false;
  const seenBindingKeys = new Set<string>();
  for (const binding of value) {
    if (!isPrototypeActiveTargetBinding(binding)) return false;
    const key = binding.itemNodeId + '\\0' + (binding.trigger ?? 'click');
    if (seenBindingKeys.has(key)) return false;
    seenBindingKeys.add(key);
  }
  return true;
}
