import { describe, expect, it } from 'vitest';
import type { PrototypeScopeAST, PrototypeStateDef, PrototypeTransitionEdge } from '../src/core/document/types';
import { isPrototypeScopeAST } from '../src/core/document/validation/prototype';
import {
  calculatePrototypeStateTreeLayout,
  canReparentPrototypeState,
  getPrototypeStatePath,
  getPrototypeStateSubtreeIds,
  normalizePrototypeScopeV1ToV2,
} from '../src/core/document/prototypeScopeTree';

function state(id: string, layer: 'base' | 'modifier' = 'modifier'): PrototypeStateDef {
  return {
    id,
    name: id,
    layer,
    propertyOverrides: {},
    addedNodeIds: [],
    graphPosition: { x: 0, y: 0 },
  };
}

function transition(id: string, sourceStateId: string, targetStateId: string): PrototypeTransitionEdge {
  return {
    id,
    sourceStateId,
    targetStateId,
    trigger: { type: 'click' },
    action: { type: 'setState', targetStateId },
    motion: { easing: 'ease-out', durationMs: 180 },
  };
}

function legacyScope(): PrototypeScopeAST {
  return {
    schemaVersion: 1,
    scopeId: 'page:home',
    scopeKind: 'page',
    initialStateId: 'base',
    states: {
      base: state('base', 'base'),
      open: state('open'),
      ambiguous: state('ambiguous'),
      sourceA: state('sourceA'),
      sourceB: state('sourceB'),
      cycleA: state('cycleA'),
      cycleB: state('cycleB'),
    },
    transitions: {
      open: transition('edge-open', 'base', 'open'),
      ambiguousA: transition('edge-ambiguous-a', 'base', 'ambiguous'),
      ambiguousB: transition('edge-ambiguous-b', 'open', 'ambiguous'),
      cycleForward: transition('edge-cycle-forward', 'cycleA', 'cycleB'),
      cycleBackward: transition('edge-cycle-backward', 'cycleB', 'cycleA'),
    },
  };
}

describe('PrototypeScope branch tree schema v2', () => {
  it('normalizes v1 branch relationships deterministically and roots ambiguous or cyclic ancestry', () => {
    const first = normalizePrototypeScopeV1ToV2(legacyScope());
    const second = normalizePrototypeScopeV1ToV2(legacyScope());

    expect(first.schemaVersion).toBe(2);
    expect(first.states.base.parentStateId).toBeNull();
    expect(first.states.open.parentStateId).toBe('base');
    expect(first.states.ambiguous.parentStateId).toBeNull();
    expect(first.states.cycleA.parentStateId).toBeNull();
    expect(first.states.cycleB.parentStateId).toBeNull();
    expect(first).toEqual(second);
  });

  it('derives branch breadcrumbs and subtree membership without looking at transition edges', () => {
    const scope = normalizePrototypeScopeV1ToV2(legacyScope());
    expect(getPrototypeStatePath(scope, 'open')).toEqual(['base', 'open']);
    expect(getPrototypeStateSubtreeIds(scope, 'base')).toEqual(['base', 'open']);
    expect(getPrototypeStatePath(scope, 'missing')).toEqual([]);
  });

  it('rejects self-parenting and moving a state beneath its own descendant', () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 2,
      scopeId: 'page:home',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { ...state('base', 'base'), parentStateId: null },
        child: { ...state('child'), parentStateId: 'base' },
        grandchild: { ...state('grandchild'), parentStateId: 'child' },
      },
      transitions: {},
    };
    expect(canReparentPrototypeState(scope, 'child', 'grandchild')).toBe(false);
    expect(canReparentPrototypeState(scope, 'child', 'child')).toBe(false);
    expect(canReparentPrototypeState(scope, 'child', null)).toBe(true);
    expect(canReparentPrototypeState(scope, 'base', 'child')).toBe(false);
  });

  it('validates schema v2 parent references and acyclicity', () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 2,
      scopeId: 'page:home',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { ...state('base', 'base'), parentStateId: null },
        child: { ...state('child'), parentStateId: 'base' },
      },
      transitions: {},
    };
    expect(isPrototypeScopeAST(scope, 'page:home', 'page', new Set())).toBe(true);
    expect(isPrototypeScopeAST({
      ...scope,
      states: {
        ...scope.states,
        child: { ...scope.states.child, parentStateId: 'child' },
      },
    }, 'page:home', 'page', new Set())).toBe(false);
    expect(isPrototypeScopeAST({
      ...scope,
      states: {
        ...scope.states,
        child: { ...scope.states.child, parentStateId: 'missing' },
      },
    }, 'page:home', 'page', new Set())).toBe(false);
  });

  it('lays out cards from the organization tree, independently of transition structure', () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 2,
      scopeId: 'page:home',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { ...state('base', 'base'), parentStateId: null },
        child: { ...state('child'), parentStateId: 'base' },
        root: { ...state('root'), parentStateId: null },
      },
      transitions: {
        unrelated: transition('edge-unrelated', 'root', 'child'),
      },
    };
    expect(calculatePrototypeStateTreeLayout(scope)).toEqual({
      base: { x: 80, y: 80 },
      child: { x: 380, y: 230 },
      root: { x: 80, y: 380 },
    });
  });
});
