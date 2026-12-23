import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
  parsePrototypeScopeUiMemory,
  updatePrototypeScopeUiMemory,
  type PrototypeScopeUiMemory,
} from '../src/app/workspace/prototypeScopeUiMemory';

describe('Prototype Canvas editor UI memory', () => {
  it('keeps mode, preview state and reveal state isolated by scopeId', () => {
    let memory: Record<string, PrototypeScopeUiMemory> = {};
    memory = updatePrototypeScopeUiMemory(memory, 'component:menu-a', {
      mode: 'interact',
      editPreviewStateId: 'open',
      autoRevealNodeIds: ['drawer', 'navbar'],
    });
    memory = updatePrototypeScopeUiMemory(memory, 'component:menu-b', {
      mode: 'edit',
      editPreviewStateId: 'hover',
    });
    memory = updatePrototypeScopeUiMemory(memory, 'page:home', {
      editPreviewStateId: 'mobile',
    });

    expect(memory['component:menu-a']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      mode: 'interact',
      editPreviewStateId: 'open',
      autoRevealNodeIds: ['drawer', 'navbar'],
    });
    expect(memory['component:menu-b']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      mode: 'edit',
      editPreviewStateId: 'hover',
      autoRevealNodeIds: [],
    });
    expect(memory['page:home']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      mode: 'edit',
      editPreviewStateId: 'mobile',
      autoRevealNodeIds: [],
    });

    const changed = updatePrototypeScopeUiMemory(memory, 'component:menu-a', {
      editPreviewStateId: null,
      autoRevealNodeIds: [],
    });
    expect(changed['component:menu-a'].editPreviewStateId).toBeNull();
    expect(changed['component:menu-a'].mode).toBe('interact');
    expect(changed['component:menu-b']).toEqual(memory['component:menu-b']);
    expect(changed['page:home']).toEqual(memory['page:home']);
  });

  it('parses and bounds persisted UI-only data without creating project AST fields', () => {
    const parsed = parsePrototypeScopeUiMemory(JSON.stringify({
      'page:home': { mode: 'interact', editPreviewStateId: 'open', autoRevealNodeIds: ['drawer', 'drawer', 3, ''] },
      'component:menu': { mode: 'runtime', editPreviewStateId: 900, autoRevealNodeIds: ['nav'] },
      'bad': null,
    }));
    expect(parsed['page:home']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      mode: 'interact',
      editPreviewStateId: 'open',
      autoRevealNodeIds: ['drawer'],
    });
    expect(parsed['component:menu']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      mode: 'edit',
      editPreviewStateId: null,
      autoRevealNodeIds: ['nav'],
    });
    expect(parsePrototypeScopeUiMemory('{broken')).toEqual({});
    expect(DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY).toMatchObject({
      mode: 'edit',
      editPreviewStateId: null,
      graphPanX: 0,
      graphPanY: 0,
      graphZoom: 1,
      selectedStateId: null,
      selectedNodeId: null,
      selectedEdgeId: null,
      inspectorOpen: true,
      autoRevealNodeIds: [],
    });
  });
});
