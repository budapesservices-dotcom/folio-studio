import { describe, expect, it } from 'vitest';
import type { PrototypeScopeAST, PrototypeStateDef } from '../src/core/document/types';
import { resolvePrototypeActiveTargetBinding } from '../src/engines/prototype/scopeEventEvaluator';
import { cleanupPrototypeScopeNodeReferences } from '../src/core/document/nodeReferenceCleanup';

function state(id: string, layer: 'base' | 'modifier'): PrototypeStateDef {
  return {
    id,
    name: id,
    layer,
    propertyOverrides: {},
    addedNodeIds: [],
    graphPosition: { x: 0, y: 0 },
  };
}

function scopeWithFourItems(): PrototypeScopeAST {
  const states = Object.fromEntries([
    ['home', state('home', 'base')],
    ['search', state('search', 'modifier')],
    ['saved', state('saved', 'modifier')],
    ['profile', state('profile', 'modifier')],
  ]) as Record<string, PrototypeStateDef>;
  return {
    schemaVersion: 1,
    scopeId: 'page:navbar',
    scopeKind: 'page',
    initialStateId: 'home',
    states,
    transitions: {},
    activeTargetBindings: [
      { itemNodeId: 'item-home', targetStateId: 'home' },
      { itemNodeId: 'item-search', targetStateId: 'search' },
      { itemNodeId: 'item-saved', targetStateId: 'saved' },
      { itemNodeId: 'item-profile', targetStateId: 'profile' },
    ],
  };
}

describe('Declarative active-target item bindings', () => {
  it('maps four items from every current state without generating transition edges', () => {
    const scope = scopeWithFourItems();
    const items = [
      ['item-home', 'home'],
      ['item-search', 'search'],
      ['item-saved', 'saved'],
      ['item-profile', 'profile'],
    ] as const;

    for (const currentStateId of Object.keys(scope.states)) {
      for (const [itemNodeId, targetStateId] of items) {
        expect(resolvePrototypeActiveTargetBinding(scope, currentStateId, {
          type: 'click',
          nodePath: [itemNodeId],
        })).toMatchObject({
          fromStateId: currentStateId,
          toStateId: targetStateId,
          binding: { itemNodeId, targetStateId },
          trigger: 'click',
        });
      }
    }
    expect(Object.keys(scope.transitions)).toHaveLength(0);
    expect(scope.activeTargetBindings).toHaveLength(4);
  });

  it('allows a fifth item to be added without changing existing mappings', () => {
    const scope = scopeWithFourItems();
    const previous = [...scope.activeTargetBindings!];
    scope.states.notifications = state('notifications', 'modifier');
    scope.activeTargetBindings = [
      ...scope.activeTargetBindings!,
      { itemNodeId: 'item-notifications', targetStateId: 'notifications' },
    ];

    for (const binding of previous) {
      expect(resolvePrototypeActiveTargetBinding(scope, 'profile', {
        type: 'click',
        nodePath: [binding.itemNodeId],
      })?.toStateId).toBe(binding.targetStateId);
    }
    expect(resolvePrototypeActiveTargetBinding(scope, 'home', {
      type: 'click',
      nodePath: ['item-notifications'],
    })?.toStateId).toBe('notifications');
    expect(scope.transitions).toEqual({});
  });

  it('works pill-less because item bindings do not depend on Follow Active Target', () => {
    const scope = scopeWithFourItems();
    expect(scope.followActiveTarget).toBeUndefined();
    expect(resolvePrototypeActiveTargetBinding(scope, 'home', {
      type: 'click',
      nodePath: ['item-saved'],
    })?.toStateId).toBe('saved');
  });

  it('keeps hover and focus as reversible base-to-modifier triggers', () => {
    const scope = scopeWithFourItems();
    scope.states.preview = state('preview', 'modifier');
    scope.activeTargetBindings = [
      { itemNodeId: 'item-search', targetStateId: 'preview', trigger: 'hover' },
      { itemNodeId: 'item-profile', targetStateId: 'profile', trigger: 'focus' },
    ];

    expect(resolvePrototypeActiveTargetBinding(scope, 'home', {
      type: 'pointerEnter',
      nodePath: ['item-search'],
    })).toMatchObject({ toStateId: 'preview', trigger: 'hover' });
    expect(resolvePrototypeActiveTargetBinding(scope, 'search', {
      type: 'pointerEnter',
      nodePath: ['item-search'],
    })).toMatchObject({ fromStateId: 'search', toStateId: 'preview', trigger: 'hover' });
    expect(resolvePrototypeActiveTargetBinding(scope, 'search', {
      type: 'focus',
      nodePath: ['item-profile'],
    })).toMatchObject({ fromStateId: 'search', toStateId: 'profile', trigger: 'focus' });
    expect(resolvePrototypeActiveTargetBinding(scope, 'home', {
      type: 'click',
      nodePath: ['item-search'],
    })).toBeNull();
  });

  it('prefers the deepest matched item in a nested event path', () => {
    const scope = scopeWithFourItems();
    scope.activeTargetBindings = [
      { itemNodeId: 'nav-group', targetStateId: 'search' },
      { itemNodeId: 'item-profile', targetStateId: 'profile' },
    ];
    expect(resolvePrototypeActiveTargetBinding(scope, 'home', {
      type: 'click',
      nodePath: ['item-profile', 'nav-group'],
    })?.toStateId).toBe('profile');
  });

  it('cleans deleted item, follower and transition node references without mutating the original scope', () => {
    const scope = scopeWithFourItems();
    scope.states.search.activeTargetNodeId = 'item-search';
    scope.followActiveTarget = {
      indicatorNodeId: 'item-search',
      fallbackTargetNodeId: 'item-saved',
      motion: { easing: 'ease-out', durationMs: 180 },
    };
    scope.transitions = {
      removedSource: {
        id: 'removedSource',
        sourceStateId: 'home',
        sourceNodeId: 'item-search',
        targetStateId: 'search',
        trigger: { type: 'click' },
        action: { type: 'setState', targetStateId: 'search' },
        motion: { easing: 'ease-out', durationMs: 180 },
      },
      retained: {
        id: 'retained',
        sourceStateId: 'home',
        sourceNodeId: 'item-home',
        targetStateId: 'home',
        trigger: { type: 'click' },
        action: { type: 'setState', targetStateId: 'home' },
        motion: { easing: 'ease-out', durationMs: 180 },
      },
    };

    const cleaned = cleanupPrototypeScopeNodeReferences(scope, new Set(['item-search']));

    expect(cleaned).not.toBe(scope);
    expect(cleaned.activeTargetBindings?.map((binding) => binding.itemNodeId)).toEqual([
      'item-home', 'item-saved', 'item-profile',
    ]);
    expect(cleaned.states.search.activeTargetNodeId).toBeUndefined();
    expect(cleaned.followActiveTarget).toEqual({
      fallbackTargetNodeId: 'item-saved',
      motion: { easing: 'ease-out', durationMs: 180 },
    });
    expect(cleaned.transitions).not.toHaveProperty('removedSource');
    expect(cleaned.transitions).toHaveProperty('retained');
    expect(scope.activeTargetBindings).toHaveLength(4);
    expect(scope.transitions).toHaveProperty('removedSource');
  });
});
