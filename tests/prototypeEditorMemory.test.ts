import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
  parsePrototypeScopeUiMemory,
  updatePrototypeScopeUiMemory,
  type PrototypeScopeUiMemory,
} from '../src/app/workspace/prototypeScopeUiMemory';

describe('Prototype Canvas graph UI memory', () => {
  it('keeps pan, zoom, selections and inspector state isolated by scopeId', () => {
    let memory: Record<string, PrototypeScopeUiMemory> = {};
    memory = updatePrototypeScopeUiMemory(memory, 'component:menu-a', {
      graphPanX: 240,
      graphPanY: -80,
      graphZoom: 1.4,
      selectedStateId: 'open',
      selectedNodeId: 'logic-guard',
      selectedEdgeId: 'edge-open',
      inspectorOpen: false,
    });
    memory = updatePrototypeScopeUiMemory(memory, 'component:menu-b', {
      selectedStateId: 'hover',
      selectedEdgeId: null,
    });
    memory = updatePrototypeScopeUiMemory(memory, 'page:home', {
      graphZoom: 0.5,
    });

    expect(memory['component:menu-a']).toEqual({
      graphPanX: 240,
      graphPanY: -80,
      graphZoom: 1.4,
      selectedStateId: 'open',
      selectedNodeId: 'logic-guard',
      selectedEdgeId: 'edge-open',
      inspectorOpen: false,
    });
    expect(memory['component:menu-b']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      selectedStateId: 'hover',
    });
    expect(memory['page:home']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      graphZoom: 0.5,
    });
    const changed = updatePrototypeScopeUiMemory(memory, 'component:menu-a', {
      selectedEdgeId: null,
      inspectorOpen: true,
    });
    expect(changed['component:menu-a'].selectedEdgeId).toBeNull();
    expect(changed['component:menu-a'].graphPanX).toBe(240);
    expect(changed['component:menu-b']).toEqual(memory['component:menu-b']);
  });

  it('parses and clamps graph-only persisted memory without runtime or project AST fields', () => {
    const parsed = parsePrototypeScopeUiMemory(JSON.stringify({
      'page:home': {
        graphPanX: 500000,
        graphPanY: -50,
        graphZoom: 99,
        selectedStateId: 'open',
        selectedNodeId: 'node-a',
        selectedEdgeId: 'edge-a',
        inspectorOpen: false,
        mode: 'interact',
        editPreviewStateId: 'should-not-be-graph-memory',
      },
      'component:menu': { selectedStateId: 900, selectedNodeId: 'nav' },
      bad: null,
    }));
    expect(parsed['page:home']).toEqual({
      graphPanX: 100000,
      graphPanY: -50,
      graphZoom: 2.5,
      selectedStateId: 'open',
      selectedNodeId: 'node-a',
      selectedEdgeId: 'edge-a',
      inspectorOpen: false,
    });
    expect(parsed['component:menu']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      selectedNodeId: 'nav',
    });
    expect(parsePrototypeScopeUiMemory('{broken')).toEqual({});
  });
});
