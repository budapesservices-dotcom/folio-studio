import { describe, expect, it } from 'vitest';
import type { PrototypeScopeAST, PrototypeTransitionEdge } from '../src/core/document/types';
import {
  resolvePrototypeScopeAction,
  resolvePrototypeScopeScrollTransition,
  resolvePrototypeScopeTransition,
} from '../src/engines/prototype/scopeEventEvaluator';

function edge(
  id: string,
  sourceNodeId: string | undefined,
  trigger: PrototypeTransitionEdge['trigger'],
  action: PrototypeTransitionEdge['action'],
): PrototypeTransitionEdge {
  return {
    id,
    sourceStateId: 'closed',
    ...(sourceNodeId ? { sourceNodeId } : {}),
    trigger,
    action,
    motion: { easing: 'ease-out', durationMs: 180 },
  };
}

function fixture(): PrototypeScopeAST {
  const states = {
    closed: {
      id: 'closed',
      name: 'Closed',
      layer: 'base' as const,
      propertyOverrides: {},
      addedNodeIds: [],
      graphPosition: { x: 0, y: 0 },
    },
    open: {
      id: 'open',
      name: 'Open',
      layer: 'modifier' as const,
      propertyOverrides: {},
      addedNodeIds: [],
      graphPosition: { x: 240, y: 0 },
    },
    selected: {
      id: 'selected',
      name: 'Selected',
      layer: 'modifier' as const,
      propertyOverrides: {},
      addedNodeIds: [],
      graphPosition: { x: 480, y: 0 },
    },
  };
  return {
    schemaVersion: 1,
    scopeId: 'page:home',
    scopeKind: 'page',
    initialStateId: 'closed',
    states,
    transitions: {
      global: edge('global', undefined, { type: 'click' }, { type: 'setState', targetStateId: 'open' }),
      parent: edge('parent', 'menu', { type: 'click' }, { type: 'setState', targetStateId: 'open' }),
      button: edge('button', 'button', { type: 'click' }, { type: 'setState', targetStateId: 'selected' }),
      hover: edge('hover', 'button', { type: 'hover', reversible: true }, { type: 'setState', targetStateId: 'open' }),
      double: edge('double', 'button', { type: 'doubleClick' }, { type: 'toggleState', stateAId: 'closed', stateBId: 'selected' }),
      navigation: edge('navigation', 'button', { type: 'click' }, { type: 'navigatePage', targetPageId: 'next' }),
    },
  };
}

describe('Prototype Scope delegated event evaluator', () => {
  it('selects the deepest matching node edge before parent and scope-wide fallbacks', () => {
    const match = resolvePrototypeScopeTransition(fixture(), 'closed', {
      type: 'click',
      nodePath: ['button', 'menu'],
    });
    expect(match).toMatchObject({
      transition: { id: 'button' },
      fromStateId: 'closed',
      toStateId: 'selected',
    });
  });

  it('maps double-click and pointer-enter events to their discrete AST triggers', () => {
    expect(resolvePrototypeScopeTransition(fixture(), 'closed', {
      type: 'doubleClick',
      nodePath: ['button'],
    })?.toStateId).toBe('selected');

    expect(resolvePrototypeScopeTransition(fixture(), 'closed', {
      type: 'pointerEnter',
      nodePath: ['button'],
    })?.transition.id).toBe('hover');
  });

  it('does not execute non-state actions or dangling target states', () => {
    const scope = fixture();
    expect(resolvePrototypeScopeTransition(scope, 'closed', {
      type: 'click',
      nodePath: ['button'],
    })?.toStateId).toBe('selected');

    scope.transitions = {
      invalid: edge('invalid', 'button', { type: 'click' }, { type: 'setState', targetStateId: 'missing' }),
    };
    expect(resolvePrototypeScopeTransition(scope, 'closed', {
      type: 'click',
      nodePath: ['button'],
    })).toBeNull();
  });

  it('returns no edge for pointer-leave; reversible hover restoration is workspace memory', () => {
    expect(resolvePrototypeScopeTransition(fixture(), 'open', {
      type: 'pointerLeave',
      nodePath: ['button'],
    })).toBeNull();
  });

  it('uses a scope-wide edge when no node-scoped edge matches the event path', () => {
    const match = resolvePrototypeScopeTransition(fixture(), 'closed', {
      type: 'click',
      nodePath: ['unrelated'],
    });
    expect(match?.transition.id).toBe('global');
    expect(match?.toStateId).toBe('open');
  });
});


describe('Prototype action arbitration and Scroll Experience bridge', () => {
  it('resolves Focus and Pressed events only to reversible Modifier targets', () => {
    const scope = fixture();
    scope.transitions = {
      focus: edge('focus', 'button', { type: 'focus', reversible: true }, { type: 'setState', targetStateId: 'selected' }),
      pressed: edge('pressed', 'button', { type: 'pointerDown', reversible: true }, { type: 'setState', targetStateId: 'open' }),
    };
    expect(resolvePrototypeScopeTransition(scope, 'closed', {
      type: 'focus',
      nodePath: ['button'],
    })?.transition.id).toBe('focus');
    expect(resolvePrototypeScopeTransition(scope, 'closed', {
      type: 'pointerDown',
      nodePath: ['button'],
    })?.transition.id).toBe('pressed');
    expect(resolvePrototypeScopeTransition(scope, 'closed', {
      type: 'blur',
      nodePath: ['button'],
    })).toBeNull();
    expect(resolvePrototypeScopeTransition(scope, 'closed', {
      type: 'pointerUp',
      nodePath: ['button'],
    })).toBeNull();
  });

  it('selects one deterministic side-effect edge by deepest source node then stable ID', () => {
    const scope = fixture();
    scope.transitions = {
      global: edge('global', undefined, { type: 'click' }, { type: 'navigatePage', targetPageId: 'next' }),
      parent: edge('parent', 'menu', { type: 'click' }, { type: 'closeOverlay' }),
      childZ: edge('z-child', 'button', { type: 'click' }, { type: 'externalUrl', url: 'https://example.test', newTab: true }),
      childA: edge('a-child', 'button', { type: 'click' }, { type: 'scrollToSection', sectionId: 'section', behavior: 'instant' }),
    };
    const match = resolvePrototypeScopeAction(scope, 'closed', {
      type: 'click',
      nodePath: ['button', 'menu'],
    });
    expect(match?.transition.id).toBe('a-child');
    expect(match?.transition.action.type).toBe('scrollToSection');
  });

  it('bridges Scroll Experience progress with normalized ranges and exact Component Instance isolation', () => {
    const scope = fixture();
    scope.transitions = {
      instanceA: edge(
        'instance-a',
        'button',
        { type: 'scrollTrigger', sectionId: 'section', start: 0.25, end: 0.75, targetInstanceId: 'instance-a' },
        { type: 'setState', targetStateId: 'open', targetInstanceId: 'instance-a' },
      ),
      instanceB: edge(
        'instance-b',
        'button',
        { type: 'scrollTrigger', sectionId: 'section', start: 0.25, end: 0.75, targetInstanceId: 'instance-b' },
        { type: 'setState', targetStateId: 'selected', targetInstanceId: 'instance-b' },
      ),
    };
    expect(resolvePrototypeScopeScrollTransition(scope, 'closed', 'instance-a__section', 0.5, 'instance-a')?.transition.id)
      .toBe('instance-a');
    expect(resolvePrototypeScopeScrollTransition(scope, 'closed', 'instance-b__section', 0.5, 'instance-b')?.transition.id)
      .toBe('instance-b');
    expect(resolvePrototypeScopeScrollTransition(scope, 'closed', 'instance-a__section', 0.5, 'instance-b'))
      .toBeNull();
    expect(resolvePrototypeScopeScrollTransition(scope, 'closed', 'instance-a__section', 0.9, 'instance-a'))
      .toBeNull();
  });
});
