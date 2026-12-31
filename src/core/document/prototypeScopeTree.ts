import type { PrototypeScopeAST } from './types';

/**
 * Read-time, deterministic migration for pre-release Prototype scopes.
 * Ambiguous transition ancestry is intentionally left at the root: behavior
 * edges are not authoritative organization metadata.
 */
export function normalizePrototypeScopeV1ToV2(scope: PrototypeScopeAST): PrototypeScopeAST {
  if (scope.schemaVersion === 2) return scope;

  const stateIds = Object.keys(scope.states).sort((left, right) => left.localeCompare(right));
  const inbound = new Map<string, Set<string>>();
  for (const edge of Object.values(scope.transitions).sort((left, right) => left.id.localeCompare(right.id))) {
    if (edge.action.type !== 'setState') continue;
    const sourceId = edge.sourceStateId;
    const targetId = edge.action.targetStateId;
    if (sourceId === targetId || !Object.hasOwn(scope.states, sourceId) || !Object.hasOwn(scope.states, targetId)) continue;
    const sources = inbound.get(targetId) ?? new Set<string>();
    sources.add(sourceId);
    inbound.set(targetId, sources);
  }

  const parentByState = new Map<string, string | null>();
  for (const stateId of stateIds) {
    const candidates = [...(inbound.get(stateId) ?? [])].sort((left, right) => left.localeCompare(right));
    parentByState.set(stateId, stateId === scope.initialStateId || candidates.length !== 1 ? null : candidates[0]);
  }

  // Break every detected cycle at its participating nodes. This avoids making
  // file/object insertion order decide which side of a corrupt cycle survives.
  const completed = new Set<string>();
  for (const startId of stateIds) {
    const path: string[] = [];
    const position = new Map<string, number>();
    let cursor: string | null = startId;
    while (cursor !== null && !completed.has(cursor)) {
      const cycleStart = position.get(cursor);
      if (cycleStart !== undefined) {
        for (const cycleId of path.slice(cycleStart)) parentByState.set(cycleId, null);
        break;
      }
      position.set(cursor, path.length);
      path.push(cursor);
      cursor = parentByState.get(cursor) ?? null;
    }
    for (const id of path) completed.add(id);
  }

  const states = Object.fromEntries(Object.entries(scope.states).map(([id, state]) => [
    id,
    { ...state, parentStateId: parentByState.get(id) ?? null },
  ]));
  return { ...scope, schemaVersion: 2, states };
}

export function getPrototypeStatePath(scope: PrototypeScopeAST, stateId: string | null): string[] {
  if (!stateId || !Object.hasOwn(scope.states, stateId)) return [];
  const path: string[] = [];
  const seen = new Set<string>();
  let cursor: string | null = stateId;
  while (cursor !== null && Object.hasOwn(scope.states, cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    path.push(cursor);
    const parentStateId: string | null | undefined = scope.states[cursor].parentStateId;
    cursor = typeof parentStateId === 'string' ? parentStateId : null;
  }
  return path.reverse();
}

export function getPrototypeStateSubtreeIds(scope: PrototypeScopeAST, rootStateId: string): string[] {
  if (!Object.hasOwn(scope.states, rootStateId)) return [];
  const children = new Map<string, string[]>();
  for (const state of Object.values(scope.states)) {
    const parentId = state.parentStateId;
    if (typeof parentId !== 'string') continue;
    const entries = children.get(parentId) ?? [];
    entries.push(state.id);
    children.set(parentId, entries);
  }
  for (const entries of children.values()) entries.sort((left, right) => left.localeCompare(right));

  const result: string[] = [];
  const seen = new Set<string>();
  const visit = (stateId: string) => {
    if (seen.has(stateId)) return;
    seen.add(stateId);
    result.push(stateId);
    for (const childId of children.get(stateId) ?? []) visit(childId);
  };
  visit(rootStateId);
  return result;
}

export function canReparentPrototypeState(
  scope: PrototypeScopeAST,
  stateId: string,
  parentStateId: string | null,
): boolean {
  if (!Object.hasOwn(scope.states, stateId)) return false;
  if (parentStateId === null) return true;
  if (parentStateId === stateId || !Object.hasOwn(scope.states, parentStateId)) return false;
  if (stateId === scope.initialStateId) return false;
  return !getPrototypeStateSubtreeIds(scope, stateId).includes(parentStateId);
}

/** Deterministic tree layout; transition edges never influence Dock clusters. */
export function calculatePrototypeStateTreeLayout(
  scope: PrototypeScopeAST,
  options: { originX?: number; originY?: number; columnGap?: number; rowGap?: number } = {},
): Record<string, { x: number; y: number }> {
  const originX = options.originX ?? 80;
  const originY = options.originY ?? 80;
  const columnGap = options.columnGap ?? 300;
  const rowGap = options.rowGap ?? 150;
  const children = new Map<string, string[]>();
  const roots: string[] = [];

  for (const state of Object.values(scope.states)) {
    const parentId = state.parentStateId;
    if (typeof parentId === 'string' && Object.hasOwn(scope.states, parentId)) {
      const entries = children.get(parentId) ?? [];
      entries.push(state.id);
      children.set(parentId, entries);
    } else roots.push(state.id);
  }
  const compareState = (left: string, right: string) => left.localeCompare(right);
  roots.sort(compareState);
  for (const entries of children.values()) entries.sort(compareState);

  const positions: Record<string, { x: number; y: number }> = {};
  const placed = new Set<string>();
  let row = 0;
  const visit = (stateId: string, depth: number) => {
    if (placed.has(stateId)) return;
    placed.add(stateId);
    positions[stateId] = { x: originX + depth * columnGap, y: originY + row * rowGap };
    row += 1;
    for (const childId of children.get(stateId) ?? []) visit(childId, depth + 1);
  };
  for (const rootId of roots) visit(rootId, 0);
  for (const stateId of Object.keys(scope.states).sort(compareState)) {
    if (!placed.has(stateId)) visit(stateId, 0);
  }
  return positions;
}
