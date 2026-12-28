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
      dockExpanded: true,
      dockPathStateIds: [],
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

  it('preserves map identity for equivalent dock memory, including empty and copied path arrays', () => {
    const empty: Record<string, PrototypeScopeUiMemory> = {};
    const unchangedEmpty = updatePrototypeScopeUiMemory(empty, 'page:home', {
      inspectorOpen: false,
      selectedEdgeId: null,
      dockPathStateIds: [],
    });
    expect(unchangedEmpty).toBe(empty);

    const populated = updatePrototypeScopeUiMemory(empty, 'page:home', {
      dockExpanded: false,
      dockPathStateIds: ['default', 'active'],
    });
    const unchangedPopulated = updatePrototypeScopeUiMemory(populated, 'page:home', {
      dockExpanded: false,
      dockPathStateIds: ['default', 'active'],
    });
    expect(unchangedPopulated).toBe(populated);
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
      dockExpanded: true,
      dockPathStateIds: [],
    });
    expect(parsed['component:menu']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      selectedNodeId: 'nav',
    });
    expect(parsePrototypeScopeUiMemory('{broken')).toEqual({});
  });
});


describe('Prototype State Dock local memory', () => {
  it('persists expansion and drill-down breadcrumbs without adding fields to the AST', () => {
    const memory = updatePrototypeScopeUiMemory({}, 'page:home', {
      dockExpanded: false,
      dockPathStateIds: ['default', 'active'],
    });
    expect(memory['page:home'].dockExpanded).toBe(false);
    expect(memory['page:home'].dockPathStateIds).toEqual(['default', 'active']);
    const parsed = parsePrototypeScopeUiMemory(JSON.stringify(memory));
    expect(parsed['page:home'].dockExpanded).toBe(false);
    expect(parsed['page:home'].dockPathStateIds).toEqual(['default', 'active']);
  });

  it('bounds invalid drill-down entries and defaults old sessions to Expanded Dock', () => {
    const parsed = parsePrototypeScopeUiMemory(JSON.stringify({
      'page:home': { dockExpanded: 'false', dockPathStateIds: ['ok', 1, '', 'also-ok', 'ok'] },
      'page:old': {},
    }));
    expect(parsed['page:home'].dockExpanded).toBe(true);
    expect(parsed['page:home'].dockPathStateIds).toEqual(['ok', 'also-ok']);
    expect(parsed['page:old'].dockPathStateIds).toEqual([]);
  });
});
