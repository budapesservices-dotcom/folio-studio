import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
  createPrototypeScopeRuntimeMemoryStore,
  parsePrototypeScopeRuntimeMemory,
  updatePrototypeScopeRuntimeMemory,
  type PrototypeScopeRuntimeMemory,
} from '../src/app/workspace/prototypeScopeRuntimeMemory';

describe('Prototype Canvas interaction memory', () => {
  it('keeps mode, preview state and auto-reveal state isolated by scopeId', () => {
    let memory: Record<string, PrototypeScopeRuntimeMemory> = {};
    memory = updatePrototypeScopeRuntimeMemory(memory, 'component:menu-a', {
      mode: 'interact', editPreviewStateId: 'open', autoRevealNodeIds: ['drawer', 'navbar'],
    });
    memory = updatePrototypeScopeRuntimeMemory(memory, 'component:menu-b', {
      mode: 'edit', editPreviewStateId: 'hover',
    });
    memory = updatePrototypeScopeRuntimeMemory(memory, 'page:home', { editPreviewStateId: 'mobile' });

    expect(memory['component:menu-a']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
      mode: 'interact', editPreviewStateId: 'open', autoRevealNodeIds: ['drawer', 'navbar'],
    });
    expect(memory['component:menu-b']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
      editPreviewStateId: 'hover',
    });
    expect(memory['page:home']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
      editPreviewStateId: 'mobile',
    });
    const changed = updatePrototypeScopeRuntimeMemory(memory, 'component:menu-a', {
      editPreviewStateId: null, autoRevealNodeIds: [],
    });
    expect(changed['component:menu-a'].editPreviewStateId).toBeNull();
    expect(changed['component:menu-a'].mode).toBe('interact');
    expect(changed['component:menu-b']).toEqual(memory['component:menu-b']);
  });

  it('preserves map identity when clearing already-empty auto-reveal state', () => {
    const empty: Record<string, PrototypeScopeRuntimeMemory> = {};
    expect(updatePrototypeScopeRuntimeMemory(empty, 'page:home', {
      autoRevealNodeIds: [],
    })).toBe(empty);

    const populated = updatePrototypeScopeRuntimeMemory(empty, 'page:home', {
      autoRevealNodeIds: ['drawer'],
    });
    expect(updatePrototypeScopeRuntimeMemory(populated, 'page:home', {
      autoRevealNodeIds: ['drawer'],
    })).toBe(populated);
  });

  it('parses legacy combined local UI memory safely and bounds runtime fields', () => {
    const parsed = parsePrototypeScopeRuntimeMemory(JSON.stringify({
      'page:home': { mode: 'interact', editPreviewStateId: 'open', autoRevealNodeIds: ['drawer', 'drawer', 3, ''] },
      'component:menu': { mode: 'runtime', editPreviewStateId: 900, autoRevealNodeIds: ['nav'] },
      bad: null,
    }));
    expect(parsed['page:home']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
      mode: 'interact', editPreviewStateId: 'open', autoRevealNodeIds: ['drawer'],
    });
    expect(parsed['component:menu']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
      autoRevealNodeIds: ['nav'],
    });
    expect(parsePrototypeScopeRuntimeMemory('{broken')).toEqual({});
  });

  it('seeds a delayed runtime store with changes made before its lazy chunk loaded', () => {
    const initial = updatePrototypeScopeRuntimeMemory({}, 'page:home', {
      mode: 'interact',
      editPreviewStateId: 'menu-open',
      autoRevealNodeIds: ['drawer'],
    });
    const store = createPrototypeScopeRuntimeMemoryStore(initial);
    expect(store.getSnapshot()).toEqual(initial);
    const next = store.update('page:home', { editPreviewStateId: 'menu-closed' });
    expect(next['page:home']).toEqual({
      ...DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
      mode: 'interact',
      editPreviewStateId: 'menu-closed',
      autoRevealNodeIds: ['drawer'],
    });
  });

});
