import { hasOnlyKeys, isNonEmptyString } from './runtime';

/** Exact payload shape checks for the state-tree-only Native Command operations. */
export function isPrototypeStateMutationPayload(value: Record<string, unknown>): boolean {
  if (value.type === 'state.delete' || value.type === 'state.delete-branch' || value.type === 'initial.set') {
    return hasOnlyKeys(value, ['type', 'stateId']) && isNonEmptyString(value.stateId, 128);
  }
  if (value.type === 'state.reparent') {
    return hasOnlyKeys(value, ['type', 'stateId', 'parentStateId'])
      && isNonEmptyString(value.stateId, 128)
      && (value.parentStateId === null || isNonEmptyString(value.parentStateId, 128));
  }
  return false;
}
