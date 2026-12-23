import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, FolioDocument, PrototypeScopeAST } from '../src/core/document/types';
import { applyPrototypeScopeModeUpdate, isDisabledPrototypePath, dispatchPrototypeScopeEvent, type PrototypeScopeEventRuntime } from '../src/engines/prototype/prototypeInteractionBridge';
import { resolvePrototypeScopeAction, resolvePrototypeScrollTransition, resolvePrototypeScopeTransition } from '../src/engines/prototype/scopeEventEvaluator';

const pageDocument = {
  id: 'page-home',
  nodes: [
    { id: 'instance-a', type: 'component-instance', componentId: 'component-a' },
    { id: 'instance-b', type: 'component-instance', componentId: 'component-b' },
    { id: 'page-disabled', type: 'rect', disabled: true },
  ],
} as unknown as FolioDocument;

const components = [
  {
    id: 'component-a',
    document: { id: 'component-doc-a', nodes: [{ id: 'button', type: 'rect', disabled: true }] },
  },
  {
    id: 'component-b',
    document: { id: 'component-doc-b', nodes: [{ id: 'button', type: 'rect', disabled: false }] },
  },
] as unknown as ComponentDefinition[];

describe('Prototype Disabled hard lock', () => {
  it('blocks disabled page nodes and their direct delegated event paths', () => {
    expect(isDisabledPrototypePath(pageDocument, ['page-disabled'], components)).toBe(true);
    expect(isDisabledPrototypePath(pageDocument, ['page-enabled'], components)).toBe(false);
  });

  it('checks only the component master referenced by each concrete instance path', () => {
    expect(isDisabledPrototypePath(pageDocument, ['instance-a', 'instance-a__button'], components)).toBe(true);
    expect(isDisabledPrototypePath(pageDocument, ['instance-b', 'instance-b__button'], components)).toBe(false);
  });

  it('does not let a similarly named disabled master node lock unrelated component instances', () => {
    const unrelatedPage = {
      ...pageDocument,
      nodes: [{ id: 'instance-b', type: 'component-instance', componentId: 'component-b' }],
    } as unknown as FolioDocument;
    expect(isDisabledPrototypePath(unrelatedPage, ['instance-b', 'instance-b__button'], components)).toBe(false);
  });
});


describe('Prototype reversible interaction bridge', () => {
  it('restores Base State on rapid pointer leave and pointer up for reversible modifiers', async () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:home',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        hover: { id: 'hover', name: 'Hover', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 220, y: 0 } },
        pressed: { id: 'pressed', name: 'Pressed', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 440, y: 0 } },
      },
      transitions: {
        hover: {
          id: 'hover-edge', sourceStateId: 'base', sourceNodeId: 'button',
          trigger: { type: 'hover', reversible: true },
          action: { type: 'setState', targetStateId: 'hover' },
          motion: { easing: 'linear', durationMs: 0 },
        },
        pressed: {
          id: 'pressed-edge', sourceStateId: 'base', sourceNodeId: 'button',
          trigger: { type: 'pointerDown', reversible: true },
          action: { type: 'setState', targetStateId: 'pressed' },
          motion: { easing: 'linear', durationMs: 0 },
        },
      },
    };
    const runtime = {
      resolvePrototypeScopeAction,
      resolvePrototypeScopeTransition,
      resolvePrototypeScrollTransition,
    } as unknown as PrototypeScopeEventRuntime;
    let currentState = 'base';
    const transitions: Array<[string, string]> = [];
    const memory = { mode: 'interact' as const, editPreviewStateId: null, autoRevealNodeIds: [] };
    const hoverOriginsByScopeRef = { current: new Map() };

    const dispatch = (type: 'pointerEnter' | 'pointerLeave' | 'pointerDown' | 'pointerUp') => {
      dispatchPrototypeScopeEvent({
        scopeId: 'page:home',
        scope,
        document: { id: 'page-home', nodes: [] } as unknown as FolioDocument,
        workspace: 'main',
        ambientOverrides: {},
        event: { type, nodePath: ['button'] },
        components: [],
        getMemory: () => memory,
        hoverOriginsByScopeRef,
        loadRuntime: async () => runtime,
        currentStateForScope: () => currentState,
        runScopeTransition: (_scopeId, _scope, _document, _workspace, _ambient, from, to) => {
          transitions.push([from, to]);
          currentState = to;
        },
        setOverlayVisibility: () => undefined,
        closeOverlayVisibility: () => undefined,
      });
    };
    const flushRuntime = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    dispatch('pointerEnter');
    await flushRuntime();
    expect(currentState).toBe('hover');
    dispatch('pointerLeave');
    await flushRuntime();
    expect(currentState).toBe('base');

    dispatch('pointerDown');
    await flushRuntime();
    expect(currentState).toBe('pressed');
    dispatch('pointerUp');
    await flushRuntime();
    expect(currentState).toBe('base');
    expect(transitions).toEqual([
      ['base', 'hover'],
      ['hover', 'base'],
      ['base', 'pressed'],
      ['pressed', 'base'],
    ]);
  });
});

describe('Prototype Edit Mode state restoration', () => {
  const scope: PrototypeScopeAST = {
    schemaVersion: 1,
    scopeId: 'page:home',
    scopeKind: 'page',
    initialStateId: 'closed',
    states: {
      closed: { id: 'closed', name: 'Closed', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
      open: { id: 'open', name: 'Open', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 220, y: 0 } },
      selected: { id: 'selected', name: 'Selected', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 440, y: 0 } },
    },
    transitions: {},
  };

  it('preserves an explicit Edit Mode preview over the latest Interact Mode state', () => {
    const currentStateByScopeRef = { current: new Map([['page:home', 'open']]) };
    let settledStateId = '';
    let memoryPatch: Record<string, unknown> = {};
    applyPrototypeScopeModeUpdate({
      scopeId: 'page:home',
      mode: 'edit',
      scope,
      document: null,
      workspace: 'main',
      memory: { mode: 'interact', editPreviewStateId: 'selected', autoRevealNodeIds: [] },
      currentStateByScopeRef,
      resolveNodeOverrides: (stateId) => { settledStateId = stateId; return {}; },
      settleScopeAnimation: () => undefined,
      updateMemory: (patch) => { memoryPatch = patch; },
    });

    expect(settledStateId).toBe('selected');
    expect(currentStateByScopeRef.current.get('page:home')).toBe('selected');
    expect(memoryPatch).toEqual({ mode: 'edit', editPreviewStateId: 'selected' });
  });

  it('freezes the last runtime state when Edit Mode had no explicit preview selection', () => {
    const currentStateByScopeRef = { current: new Map([['page:home', 'open']]) };
    let settledStateId = '';
    let memoryPatch: Record<string, unknown> = {};
    applyPrototypeScopeModeUpdate({
      scopeId: 'page:home',
      mode: 'edit',
      scope,
      document: null,
      workspace: 'main',
      memory: { mode: 'interact', editPreviewStateId: null, autoRevealNodeIds: [] },
      currentStateByScopeRef,
      resolveNodeOverrides: (stateId) => { settledStateId = stateId; return {}; },
      settleScopeAnimation: () => undefined,
      updateMemory: (patch) => { memoryPatch = patch; },
    });

    expect(settledStateId).toBe('open');
    expect(currentStateByScopeRef.current.get('page:home')).toBe('open');
    expect(memoryPatch).toEqual({ mode: 'edit', editPreviewStateId: 'open' });
  });
});
