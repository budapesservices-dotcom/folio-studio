import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, FolioDocument, PrototypeScopeAST, PrototypeTransitionEdge } from '../src/core/document/types';
import type { PrototypeNodeOverride } from '../src/engines/prototype/overrideResolution';
import { applyPrototypeScopeModeUpdate, isDisabledPrototypePath, dispatchPrototypeScopeEvent, runPrototypeScopeTransition, type PrototypeScopeEventRuntime } from '../src/engines/prototype/prototypeInteractionBridge';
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

describe('Prototype active-target binding hover commit', () => {
  it('commits a click on the currently hovered item instead of restoring its old state on leave', async () => {
    const scope: PrototypeScopeAST = {
      schemaVersion: 1,
      scopeId: 'page:active-nav',
      scopeKind: 'page',
      initialStateId: 'home',
      states: {
        home: { id: 'home', name: 'Home', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        about: { id: 'about', name: 'About', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 200, y: 0 } },
      },
      transitions: {
        hover: {
          id: 'hover-about',
          sourceStateId: 'home',
          sourceNodeId: 'nav-about',
          trigger: { type: 'hover', reversible: true },
          action: { type: 'setState', targetStateId: 'about' },
          motion: { easing: 'linear', durationMs: 0 },
        },
      },
      activeTargetBindings: [
        { itemNodeId: 'nav-about', targetStateId: 'about', trigger: 'click' },
      ],
    };
    const runtime = {
      resolvePrototypeScopeAction,
      resolvePrototypeScopeTransition,
      resolvePrototypeScrollTransition,
    } as unknown as PrototypeScopeEventRuntime;
    let currentState = 'home';
    const transitions: Array<[string, string]> = [];
    const memory = { mode: 'interact' as const, editPreviewStateId: null, autoRevealNodeIds: [] };
    const hoverOriginsByScopeRef = { current: new Map() };
    const dispatch = (type: 'pointerEnter' | 'click' | 'pointerLeave') => {
      dispatchPrototypeScopeEvent({
        scopeId: 'page:active-nav',
        scope,
        document: { id: 'page-active-nav', nodes: [] } as unknown as FolioDocument,
        workspace: 'main',
        ambientOverrides: {},
        event: { type, nodePath: ['nav-about'] },
        components: [],
        getMemory: () => memory,
        hoverOriginsByScopeRef,
        loadRuntime: async () => runtime,
        currentStateForScope: () => currentState,
        runScopeTransition: (_id, _scope, _doc, _workspace, _ambient, from, to) => {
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
    expect(currentState).toBe('about');
    expect(hoverOriginsByScopeRef.current.get('page:active-nav')?.has('hover:nav-about')).toBe(true);

    dispatch('click');
    await flushRuntime();
    expect(currentState).toBe('about');
    expect(hoverOriginsByScopeRef.current.get('page:active-nav')?.has('hover:nav-about')).toBe(false);

    dispatch('pointerLeave');
    await flushRuntime();
    expect(currentState).toBe('about');
    expect(transitions).toEqual([['home', 'about']]);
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
