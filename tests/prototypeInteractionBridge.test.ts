import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, FolioDocument, PrototypeScopeAST, PrototypeTransitionEdge } from '../src/core/document/types';
import type { PrototypeNodeOverride } from '../src/engines/prototype/overrideResolution';
import { applyPrototypeScopeModeUpdate, isDisabledPrototypePath, dispatchPrototypeScopeEvent, runPrototypeScopeTransition, type PrototypeScopeEventRuntime } from '../src/engines/prototype/prototypeInteractionBridge';
import {
  resolvePrototypeActiveTargetBinding,
  resolvePrototypeScopeAction,
  resolvePrototypeScrollTransition,
  resolvePrototypeScopeTransition,
} from '../src/engines/prototype/scopeEventEvaluator';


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

describe('Prototype Active Target binding interaction dispatch', () => {
  it('selects four item bindings from any state and does not generate pairwise edges', async () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:navbar-bindings',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        home: { id: 'home', name: 'Home', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 180, y: 0 } },
        search: { id: 'search', name: 'Search', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 360, y: 0 } },
        saved: { id: 'saved', name: 'Saved', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 540, y: 0 } },
        profile: { id: 'profile', name: 'Profile', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 720, y: 0 } },
      },
      transitions: {},
      activeTargetBindings: [
        { itemNodeId: 'item-home', targetStateId: 'home' },
        { itemNodeId: 'item-search', targetStateId: 'search' },
        { itemNodeId: 'item-saved', targetStateId: 'saved' },
        { itemNodeId: 'item-profile', targetStateId: 'profile' },
      ],
    };
    const runtime = {
      resolvePrototypeScopeAction,
      resolvePrototypeScopeTransition,
      resolvePrototypeScrollTransition,
      resolvePrototypeActiveTargetBinding,
    } as unknown as PrototypeScopeEventRuntime;
    const memory = { mode: 'interact' as const, editPreviewStateId: null, autoRevealNodeIds: [] };
    let currentState = 'base';
    const transitions: Array<{ from: string; to: string; sourceNodeId?: string; activeTargetNodeId?: string }> = [];
    const hoverOriginsByScopeRef = { current: new Map() };
    const dispatch = async (nodeId: string) => {
      dispatchPrototypeScopeEvent({
        scopeId: scope.scopeId,
        scope,
        document: { id: 'navbar-document', nodes: [] } as unknown as FolioDocument,
        workspace: 'main',
        ambientOverrides: {},
        event: { type: 'click', nodePath: [nodeId] },
        components: [],
        getMemory: () => memory,
        hoverOriginsByScopeRef,
        loadRuntime: async () => runtime,
        currentStateForScope: () => currentState,
        runScopeTransition: (_scopeId, _scope, _document, _workspace, _ambient, from, to, edge, _runtime, _instance, _frame, activeTargetNodeId) => {
          transitions.push({ from, to, sourceNodeId: edge.sourceNodeId, activeTargetNodeId });
          currentState = to;
        },
        setOverlayVisibility: () => undefined,
        closeOverlayVisibility: () => undefined,
      });
      await Promise.resolve();
      await Promise.resolve();
    };

    for (const [nodeId, targetStateId] of [
      ['item-home', 'home'],
      ['item-search', 'search'],
      ['item-saved', 'saved'],
      ['item-profile', 'profile'],
      ['item-home', 'home'],
    ] as const) {
      await dispatch(nodeId);
      expect(currentState).toBe(targetStateId);
      expect(transitions.at(-1)).toMatchObject({
        to: targetStateId,
        sourceNodeId: nodeId,
        activeTargetNodeId: nodeId,
      });
    }
    expect(scope.transitions).toEqual({});
    expect(scope.activeTargetBindings).toHaveLength(4);
    expect(transitions).toHaveLength(5);
  });

  it('returns a reversible hover preview to an already selected modifier state', async () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:active-hover-return',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        selected: { id: 'selected', name: 'Selected', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 180, y: 0 } },
        preview: { id: 'preview', name: 'Hover preview', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 360, y: 0 } },
      },
      transitions: {},
      activeTargetBindings: [
        { itemNodeId: 'item-preview', targetStateId: 'preview', trigger: 'hover' },
      ],
    };
    const runtime = {
      resolvePrototypeScopeAction,
      resolvePrototypeScopeTransition,
      resolvePrototypeScrollTransition,
      resolvePrototypeActiveTargetBinding,
    } as unknown as PrototypeScopeEventRuntime;
    const memory = { mode: 'interact' as const, editPreviewStateId: null, autoRevealNodeIds: [] };
    let currentState = 'selected';
    const transitions: Array<[string, string]> = [];
    const hoverOriginsByScopeRef = { current: new Map() };
    const dispatch = async (type: 'pointerEnter' | 'pointerLeave') => {
      dispatchPrototypeScopeEvent({
        scopeId: scope.scopeId,
        scope,
        document: { id: 'navbar-hover-return-document', nodes: [] } as unknown as FolioDocument,
        workspace: 'main',
        ambientOverrides: {},
        event: { type, nodePath: ['item-preview'] },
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
      await Promise.resolve();
      await Promise.resolve();
    };

    await dispatch('pointerEnter');
    expect(currentState).toBe('preview');
    await dispatch('pointerLeave');
    expect(currentState).toBe('selected');
    expect(transitions).toEqual([
      ['selected', 'preview'],
      ['preview', 'selected'],
    ]);
  });

  it('keeps an explicit sourceNodeId transition ahead of a scope-wide item binding', async () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:navbar-explicit-edge',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        manual: { id: 'manual', name: 'Manual', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 180, y: 0 } },
        automatic: { id: 'automatic', name: 'Automatic', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 360, y: 0 } },
      },
      transitions: {
        'explicit-nav-edge': {
          id: 'explicit-nav-edge',
          sourceStateId: 'base',
          sourceNodeId: 'nav-search',
          targetStateId: 'manual',
          trigger: { type: 'click' },
          action: { type: 'setState', targetStateId: 'manual' },
          motion: { easing: 'ease-out', durationMs: 120 },
        },
      },
      activeTargetBindings: [
        { itemNodeId: 'nav-search', targetStateId: 'automatic' },
      ],
    };
    const runtime = {
      resolvePrototypeScopeAction,
      resolvePrototypeScopeTransition,
      resolvePrototypeScrollTransition,
      resolvePrototypeActiveTargetBinding,
    } as unknown as PrototypeScopeEventRuntime;
    const memory = { mode: 'interact' as const, editPreviewStateId: null, autoRevealNodeIds: [] };
    let currentState = 'base';
    const calls: Array<{ from: string; to: string; edgeId: string; activeTargetNodeId?: string }> = [];
    dispatchPrototypeScopeEvent({
      scopeId: scope.scopeId,
      scope,
      document: { id: 'navbar-explicit-edge-document', nodes: [] } as unknown as FolioDocument,
      workspace: 'main',
      ambientOverrides: {},
      event: { type: 'click', nodePath: ['nav-search'] },
      components: [],
      getMemory: () => memory,
      hoverOriginsByScopeRef: { current: new Map() },
      loadRuntime: async () => runtime,
      currentStateForScope: () => currentState,
      runScopeTransition: (_scopeId, _scope, _document, _workspace, _ambient, from, to, edge, _runtime, _instance, _frame, activeTargetNodeId) => {
        calls.push({ from, to, edgeId: edge.id, activeTargetNodeId });
        currentState = to;
      },
      setOverlayVisibility: () => undefined,
      closeOverlayVisibility: () => undefined,
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(currentState).toBe('manual');
    expect(calls).toEqual([{
      from: 'base',
      to: 'manual',
      edgeId: 'explicit-nav-edge',
      activeTargetNodeId: undefined,
    }]);
  });

  it('lets click selection supersede reversible hover so pointer leave cannot undo the selection', async () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:navbar-hover',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        hover: { id: 'hover', name: 'Hover', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 180, y: 0 } },
        selected: { id: 'selected', name: 'Selected', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 360, y: 0 } },
      },
      transitions: {},
      activeTargetBindings: [
        { itemNodeId: 'item-hover', targetStateId: 'hover', trigger: 'hover' },
        { itemNodeId: 'item-click', targetStateId: 'selected', trigger: 'click' },
      ],
    };
    const runtime = {
      resolvePrototypeScopeAction,
      resolvePrototypeScopeTransition,
      resolvePrototypeScrollTransition,
      resolvePrototypeActiveTargetBinding,
    } as unknown as PrototypeScopeEventRuntime;
    const memory = { mode: 'interact' as const, editPreviewStateId: null, autoRevealNodeIds: [] };
    let currentState = 'base';
    const transitions: Array<[string, string, string?]> = [];
    const hoverOriginsByScopeRef = { current: new Map() };
    const dispatch = async (type: 'pointerEnter' | 'pointerLeave' | 'click', nodeId: string) => {
      dispatchPrototypeScopeEvent({
        scopeId: scope.scopeId,
        scope,
        document: { id: 'navbar-hover-document', nodes: [] } as unknown as FolioDocument,
        workspace: 'main',
        ambientOverrides: {},
        event: { type, nodePath: [nodeId] },
        components: [],
        getMemory: () => memory,
        hoverOriginsByScopeRef,
        loadRuntime: async () => runtime,
        currentStateForScope: () => currentState,
        runScopeTransition: (_scopeId, _scope, _document, _workspace, _ambient, from, to, edge) => {
          transitions.push([from, to, edge.sourceNodeId]);
          currentState = to;
        },
        setOverlayVisibility: () => undefined,
        closeOverlayVisibility: () => undefined,
      });
      await Promise.resolve();
      await Promise.resolve();
    };

    await dispatch('pointerEnter', 'item-hover');
    expect(currentState).toBe('hover');
    await dispatch('click', 'item-click');
    expect(currentState).toBe('selected');
    await dispatch('pointerLeave', 'item-hover');
    expect(currentState).toBe('selected');
    expect(transitions).toEqual([
      ['base', 'hover', 'item-hover'],
      ['base', 'selected', 'item-click'],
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



describe('Prototype Interact Mode persistent state frames', () => {
  it('applies state overrides when an interaction transition has no tween tracks', () => {
    const document = { id: 'document-interact-no-track', nodes: [] } as unknown as FolioDocument;
    const scope: PrototypeScopeAST = {
      schemaVersion: 1, scopeId: 'page:interact-no-track', scopeKind: 'page', initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        hidden: { id: 'hidden', name: 'Hidden', layer: 'modifier', propertyOverrides: { target: { visible: false } }, addedNodeIds: [], graphPosition: { x: 220, y: 0 } },
      },
      transitions: {},
    };
    const transition: PrototypeTransitionEdge = {
      id: 'hide-target', sourceStateId: 'base', targetStateId: 'hidden',
      trigger: { type: 'hover', reversible: true }, action: { type: 'setState', targetStateId: 'hidden' },
      motion: { easing: 'linear', durationMs: 100 },
    };
    const scopeId = 'page:interact-no-track';
    let committedRuntimeOverrides: Readonly<Record<string, PrototypeNodeOverride>> | null = null;
    const currentStateByScopeRef = { current: new Map<string, string>() };
    const animationFrameIdsByScopeRef = { current: new Map<string, number>() };
    const commitPreviewState = vi.fn();
    const setVisibility = vi.fn();
    const runtime = {
      createPrototypeScopeAnimationTracks: vi.fn(() => []),
      evaluateLayerTransitionProgress: vi.fn((progress: number) => progress),
      samplePrototypeScopeAnimationTracks: vi.fn(() => ({})),
    } as unknown as PrototypeScopeEventRuntime;
    runPrototypeScopeTransition(
        {
          currentStateByScopeRef, animationFrameIdsByScopeRef,
          getMemory: () => ({ mode: 'interact', editPreviewStateId: null, autoRevealNodeIds: [] }),
          resolveStateOverrides: (_scope, stateId): Readonly<Record<string, PrototypeNodeOverride>> =>
            stateId === 'hidden' ? { target: { visible: false } } : {},
          mergeNodeOverrides: (...sources) => Object.assign({}, ...sources),
          cancelScopeAnimation: vi.fn(), commitPreviewState,
          setScopeAnimationVisibilityOverrides: setVisibility,
          setScopeRuntimeStateOverrides: (_scopeId, overrides) => { committedRuntimeOverrides = overrides; },
        },
        {
          scopeId, scope, document, workspace: 'main',
          ambientOverrides: { ambient: { opacity: 0.75 } },
          fromStateId: 'base', toStateId: 'hidden', transition, runtime,
        },
      );
      expect(currentStateByScopeRef.current.get(scopeId)).toBe('hidden');
      expect(committedRuntimeOverrides).toEqual({ target: { visible: false } });
      expect(setVisibility).toHaveBeenLastCalledWith(scopeId, null);
      expect(commitPreviewState).toHaveBeenCalledWith(scopeId, 'hidden');
      expect(animationFrameIdsByScopeRef.current.has(scopeId)).toBe(false);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Prototype live reduced-motion handling', () => {
  it('finishes an active tween and releases its frame when reduced motion is enabled mid-transition', () => {
    let prefersReducedMotion = false;
    let nextFrameId = 1;
    const callbacks = new Map<number, FrameRequestCallback>();
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId++;
      callbacks.set(id, callback);
      return id;
    });
    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => ({
        get matches() { return prefersReducedMotion; },
      })),
    });
    vi.stubGlobal('requestAnimationFrame', requestFrame);

    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:home',
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: { id: 'base', name: 'Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        open: { id: 'open', name: 'Open', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 220, y: 0 } },
      },
      transitions: {},
    };
    const document = { id: 'document-home', nodes: [] } as unknown as FolioDocument;
    const transition: PrototypeTransitionEdge = {
      id: 'transition-open',
      sourceStateId: 'base',
      targetStateId: 'open',
      trigger: { type: 'click' },
      action: { type: 'setState', targetStateId: 'open' },
      motion: { easing: 'linear', durationMs: 500 },
    };
    const currentStateByScopeRef = { current: new Map<string, string>() };
    const animationFrameIdsByScopeRef = { current: new Map<string, number>() };
    const commitPreviewState = vi.fn();
    const setScopeAnimationVisibilityOverrides = vi.fn();
    const setScopeRuntimeStateOverrides = vi.fn();
    const runtime = {
      createPrototypeScopeAnimationTracks: vi.fn(() => [{ id: 'track-open' }]),
      evaluateLayerTransitionProgress: vi.fn((progress: number) => progress),
      samplePrototypeScopeAnimationTracks: vi.fn(() => ({ button: { x: 10 } })),
    } as unknown as PrototypeScopeEventRuntime;

    runPrototypeScopeTransition(
      {
        currentStateByScopeRef,
        animationFrameIdsByScopeRef,
        getMemory: () => ({ mode: 'interact', editPreviewStateId: null, autoRevealNodeIds: [] }),
        resolveStateOverrides: () => ({ button: { visible: true } }),
        mergeNodeOverrides: (...sources) => Object.assign({}, ...sources),
        cancelScopeAnimation: vi.fn(),
        commitPreviewState,
        setScopeAnimationVisibilityOverrides,
        setScopeRuntimeStateOverrides,
      },
      {
        scopeId: 'page:home',
        scope,
        document,
        workspace: 'main',
        ambientOverrides: {},
        fromStateId: 'base',
        toStateId: 'open',
        transition,
        runtime,
      },
    );

    expect(requestFrame).toHaveBeenCalledTimes(1);
    expect(animationFrameIdsByScopeRef.current.get('page:home')).toBe(1);
    expect(setScopeAnimationVisibilityOverrides).toHaveBeenLastCalledWith('page:home', { button: { visible: true } });

    prefersReducedMotion = true;
    callbacks.get(1)?.(16);

    expect(commitPreviewState).toHaveBeenCalledTimes(1);
    expect(commitPreviewState).toHaveBeenCalledWith('page:home', 'open');
    expect(setScopeAnimationVisibilityOverrides).toHaveBeenLastCalledWith('page:home', null);
    expect(setScopeRuntimeStateOverrides).toHaveBeenCalledWith('page:home', { button: { visible: true } });
    expect(animationFrameIdsByScopeRef.current.get('page:home')).toBe(2);
    expect(requestFrame).toHaveBeenCalledTimes(2);
    callbacks.get(2)?.(32);
    expect(animationFrameIdsByScopeRef.current.get('page:home')).toBe(3);
    callbacks.get(3)?.(48);
    expect(animationFrameIdsByScopeRef.current.has('page:home')).toBe(false);
    expect(requestFrame).toHaveBeenCalledTimes(3);
    expect(runtime.samplePrototypeScopeAnimationTracks).not.toHaveBeenCalled();
  });
});
