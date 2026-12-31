import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, PrototypeScopeAST } from '../src/core/document/types';
import { attachPrototypeScrollExperienceBridge } from '../src/engines/prototype/prototypeScrollExperienceBridge';

function makeScope(): PrototypeScopeAST {
  return {
    schemaVersion: 1,
    scopeId: 'component:component-menu',
    scopeKind: 'component',
    initialStateId: 'base',
    states: {
      base: {
        id: 'base',
        name: 'Base',
        layer: 'base',
        propertyOverrides: {},
        addedNodeIds: [],
        graphPosition: { x: 0, y: 0 },
      },
      open: {
        id: 'open',
        name: 'Open',
        layer: 'modifier',
        propertyOverrides: {},
        addedNodeIds: [],
        graphPosition: { x: 320, y: 0 },
      },
    },
    transitions: {
      scrollOpen: {
        id: 'scrollOpen',
        sourceStateId: 'base',
        trigger: {
          type: 'scrollTrigger',
          sectionId: 'section',
          start: 0.25,
          end: 0.75,
          targetInstanceId: 'instance-a',
        },
        action: {
          type: 'setState',
          targetStateId: 'open',
          targetInstanceId: 'instance-a',
        },
        motion: { easing: 'linear', durationMs: 0 },
      },
    },
  };
}

function dispatchProgress(target: EventTarget, detail: Record<string, unknown>): void {
  const event = new Event('folio-scroll-progress');
  Object.defineProperty(event, 'detail', { value: detail });
  target.dispatchEvent(event);
}

describe('Prototype Scroll Experience bridge', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fires once on range entry and isolates the transition by Component Instance', () => {
    const documentTarget = new EventTarget();
    vi.stubGlobal('document', documentTarget);
    const scope = makeScope();
    const component = {
      id: 'component-menu',
      prototypeScope: scope,
    } as ComponentDefinition;
    const states: Array<{ instanceId: string | null; targetStateId: string; transitionId: string }> = [];
    const detach = attachPrototypeScrollExperienceBridge({
      pageScopeId: 'page:home',
      components: [component],
      getPageState: () => 'base',
      onStateAction: (candidate, match, targetStateId, targetInstanceId) => {
        states.push({
          instanceId: candidate.instanceId,
          targetStateId,
          transitionId: match.transition.id,
        });
        expect(targetInstanceId).toBe('instance-a');
      },
      onSideEffect: () => {
        throw new Error('A state transition must not be dispatched as a side effect.');
      },
    });

    dispatchProgress(documentTarget, {
      sectionId: 'instance-b__section',
      progress: 0.5,
      componentId: 'component-menu',
      instanceId: 'instance-b',
    });
    expect(states).toHaveLength(0);

    dispatchProgress(documentTarget, {
      sectionId: 'instance-a__section',
      progress: 0.5,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    });
    dispatchProgress(documentTarget, {
      sectionId: 'instance-a__section',
      progress: 0.6,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    });
    expect(states).toEqual([{
      instanceId: 'instance-a',
      targetStateId: 'open',
      transitionId: 'scrollOpen',
    }]);

    dispatchProgress(documentTarget, {
      sectionId: 'instance-a__section',
      progress: 0.9,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    });
    dispatchProgress(documentTarget, {
      sectionId: 'instance-a__section',
      progress: 0.5,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    });
    expect(states).toHaveLength(2);

    detach();
    dispatchProgress(documentTarget, {
      sectionId: 'instance-a__section',
      progress: 0.5,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    });
    expect(states).toHaveLength(2);
  });

  it('does not consume an active range while a Component Instance is still in a different state', () => {
    const documentTarget = new EventTarget();
    vi.stubGlobal('document', documentTarget);
    const component = {
      id: 'component-menu',
      prototypeScope: makeScope(),
    } as ComponentDefinition;
    const statesByPage = new Map<string, Map<string, string>>([
      ['page:home', new Map([['instance-a', 'stale-state']])],
    ]);
    const stateActions: string[] = [];
    const detail = {
      sectionId: 'instance-a__section',
      progress: 0.5,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    };
    const detach = attachPrototypeScrollExperienceBridge({
      pageScopeId: 'page:home',
      components: [component],
      getPageState: () => 'base',
      componentInstanceStateByPageScopeRef: { current: statesByPage },
      onStateAction: (_candidate, match, targetStateId) => {
        stateActions.push(match.transition.id + ':' + targetStateId);
      },
    });

    dispatchProgress(documentTarget, detail);
    expect(stateActions).toEqual([]);

    statesByPage.get('page:home')?.set('instance-a', 'base');
    dispatchProgress(documentTarget, detail);
    expect(stateActions).toEqual(['scrollOpen:open']);

    detach();
  });

  it('replays progress events captured while the lazy bridge is loading', () => {
    const documentTarget = new EventTarget();
    vi.stubGlobal('document', documentTarget);
    const component = {
      id: 'component-menu',
      prototypeScope: makeScope(),
    } as ComponentDefinition;
    const stateActions: Array<{ transitionId: string; targetStateId: string }> = [];

    const detach = attachPrototypeScrollExperienceBridge({
      pageScopeId: 'page:home',
      components: [component],
      getPageState: () => 'base',
      initialProgressEvents: [
        {
          sectionId: 'instance-a__section',
          progress: 0.5,
          componentId: 'component-menu',
          instanceId: 'instance-a',
        },
        {
          sectionId: 'instance-a__section',
          progress: Number.NaN,
          componentId: 'component-menu',
          instanceId: 'instance-a',
        },
      ],
      onStateAction: (_candidate, match, targetStateId) => {
        stateActions.push({ transitionId: match.transition.id, targetStateId });
      },
    });

    expect(stateActions).toEqual([{ transitionId: 'scrollOpen', targetStateId: 'open' }]);
    detach();
  });

  it('fails closed for malformed progress and detaches without a second scroll observer', () => {
    const documentTarget = new EventTarget();
    vi.stubGlobal('document', documentTarget);
    const sideEffects: string[] = [];
    const detach = attachPrototypeScrollExperienceBridge({
      pageScopeId: 'page:home',
      activePageScope: {
        ...makeScope(),
        scopeKind: 'page',
        scopeId: 'page:home',
      },
      components: [],
      getPageState: () => 'base',
      onStateAction: () => {
        throw new Error('Malformed or out-of-range progress must not change state.');
      },
      onSideEffect: (_candidate, _match, action) => sideEffects.push(action.type),
    });
    dispatchProgress(documentTarget, { sectionId: 'section', progress: Number.NaN });
    dispatchProgress(documentTarget, { sectionId: 'section', progress: 1.5 });
    expect(sideEffects).toHaveLength(0);
    detach();
    expect(documentTarget).toBeInstanceOf(EventTarget);
  });

  it('accepts iframe progress only from an owned sandbox frame with a bounded numeric payload', () => {
    const documentTarget = Object.assign(new EventTarget(), {
      querySelectorAll: () => [{ contentWindow: ownedFrameWindow }],
    });
    const ownedFrameWindow = {} as unknown as Window;
    const unownedFrameWindow = {} as unknown as Window;
    const windowTarget = Object.assign(new EventTarget(), {
      location: { origin: 'https://folio.local' },
    });
    vi.stubGlobal('document', documentTarget);
    vi.stubGlobal('window', windowTarget);

    const component = {
      id: 'component-menu',
      prototypeScope: makeScope(),
    } as ComponentDefinition;
    const stateActions: string[] = [];
    const detach = attachPrototypeScrollExperienceBridge({
      pageScopeId: 'page:home',
      components: [component],
      getPageState: () => 'base',
      onStateAction: (_candidate, match) => stateActions.push(match.transition.id),
    });

    const dispatchMessage = (
      source: Window,
      origin: string,
      detail: Record<string, unknown>,
    ) => {
      const event = new Event('message');
      Object.defineProperties(event, {
        data: { value: { type: 'folio-scroll-progress', detail } },
        origin: { value: origin },
        source: { value: source },
      });
      windowTarget.dispatchEvent(event);
    };
    const validDetail = {
      sectionId: 'instance-a__section',
      progress: 0.5,
      componentId: 'component-menu',
      instanceId: 'instance-a',
    };

    dispatchMessage(unownedFrameWindow, 'null', validDetail);
    dispatchMessage(ownedFrameWindow, 'https://attacker.example', validDetail);
    dispatchMessage(ownedFrameWindow, 'null', { ...validDetail, progress: '0.5' });
    dispatchMessage(ownedFrameWindow, 'null', { ...validDetail, progress: 1.01 });
    dispatchMessage(ownedFrameWindow, 'null', { ...validDetail, componentId: 42 });
    expect(stateActions).toHaveLength(0);

    dispatchMessage(ownedFrameWindow, 'null', validDetail);
    expect(stateActions).toEqual(['scrollOpen']);

    detach();
    dispatchMessage(ownedFrameWindow, 'null', validDetail);
    expect(stateActions).toEqual(['scrollOpen']);
  });
});
