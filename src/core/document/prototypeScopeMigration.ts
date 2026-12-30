import type { PrototypeScopeAST, PrototypeStateDef, PrototypeTransitionEdge } from './types/prototype';

/**
 * Pure read-time migration for Prototype Scope v1.
 * Only an unambiguous incoming setState source is inferred as the organizational
 * parent. Ambiguous / cyclic relationships become roots; transition data is untouched.
 */
export function normalizePrototypeScopeV2(scope: PrototypeScopeAST): PrototypeScopeAST {
  if (scope.schemaVersion === 2 && Object.values(scope.states).every((state) =>
    Object.hasOwn(state, 'parentStateId'))) return scope;

  const states: Record<string, PrototypeStateDef> = {};
  for (const [id, state] of Object.entries(scope.states)) {
    states[id] = { ...state, parentStateId: null };
  }

  const edges = Object.values(scope.transitions) as PrototypeTransitionEdge[];
  const orderedIds = Object.keys(states).sort((a, b) => a.localeCompare(b));
  for (const stateId of orderedIds) {
    if (stateId === scope.initialStateId) continue;
    const sources = new Set(edges
      .filter((edge) => edge.action.type === 'setState' && edge.action.targetStateId === stateId)
      .map((edge) => edge.sourceStateId)
      .filter((sourceId) => sourceId !== stateId && Object.hasOwn(states, sourceId)));
    if (sources.size === 1) states[stateId] = { ...states[stateId], parentStateId: [...sources][0] };
  }

  // Break only the members of detected cycles. Every other unambiguous relationship survives.
  const cycleMembers = new Set<string>();
  for (const startId of orderedIds) {
    const path: string[] = [];
    const seenAt = new Map<string, number>();
    let cursor: string | null = startId;
    while (cursor && Object.hasOwn(states, cursor)) {
      const prior = seenAt.get(cursor);
      if (prior !== undefined) {
        for (const member of path.slice(prior)) cycleMembers.add(member);
        break;
      }
      seenAt.set(cursor, path.length);
      path.push(cursor);
      cursor = states[cursor].parentStateId ?? null;
    }
  }
  for (const id of cycleMembers) states[id] = { ...states[id], parentStateId: null };
  return { ...scope, schemaVersion: 2, states };
}

/** Returns a deterministic pre-order list containing the target and all descendants. */
export function getPrototypeStateSubtreeIds(
  scope: Pick<PrototypeScopeAST, 'states'>,
  rootStateId: string,
): string[] {
  if (!Object.hasOwn(scope.states, rootStateId)) return [];
  const children = new Map<string, string[]>();
  for (const state of Object.values(scope.states)) {
    const parentId = state.parentStateId ?? null;
    if (!parentId) continue;
    const entries = children.get(parentId) ?? [];
    entries.push(state.id);
    children.set(parentId, entries);
  }
  const result: string[] = [];
  const visited = new Set<string>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    result.push(id);
    for (const child of (children.get(id) ?? []).sort((a, b) => a.localeCompare(b))) visit(child);
  };
  visit(rootStateId);
  return result;
}
