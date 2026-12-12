import { describe, expect, it } from 'vitest';
import {
  TAB_SIDEBAR_MEMORY_STORAGE_KEY,
  createDefaultTabSidebarMemory,
  loadTabSidebarMemory,
  resolveActiveSidebarTab,
  saveTabSidebarMemory,
  updateTabSidebarVisibility,
  type TabSidebarStorageLike,
} from '../src/app/workspace/tabSidebarMemory';

class MemoryStorage implements TabSidebarStorageLike {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

describe('Per-tab sidebar memory & Node Logic shared sidebars', () => {
  it('defaults Node Logic palette and inspector sidebars open alongside the design workspace sidebars', () => {
    const defaults = createDefaultTabSidebarMemory();
    expect(defaults['node-logic']).toEqual({ layers: true, inspector: true });
    expect(defaults['main-canvas']).toEqual({ layers: true, inspector: true });
    expect(defaults['component-canvas']).toEqual({ layers: true, inspector: true });
    expect(defaults['animation-workspace']).toEqual({ layers: true, inspector: true });

    const withHiddenMainLayers = createDefaultTabSidebarMemory({ mainCanvasDefaultLayers: false });
    expect(withHiddenMainLayers['main-canvas']).toEqual({ layers: false, inspector: true });
    expect(withHiddenMainLayers['node-logic']).toEqual({ layers: true, inspector: true });
  });

  it('remembers independent sidebar visibility per tab without clobbering other tabs', () => {
    let memory = createDefaultTabSidebarMemory();
    // Hide inspector on Main Canvas
    memory = updateTabSidebarVisibility(memory, 'main-canvas', 'inspector', false);
    // Hide layers on Component Canvas
    memory = updateTabSidebarVisibility(memory, 'component-canvas', 'layers', false);
    // Node Logic keeps independent panel state, including manually hidden sides.
    memory = updateTabSidebarVisibility(memory, 'node-logic', 'layers', true);
    memory = updateTabSidebarVisibility(memory, 'node-logic', 'inspector', false);
    // Hide both on Animation Workspace
    memory = updateTabSidebarVisibility(memory, 'animation-workspace', 'layers', false);
    memory = updateTabSidebarVisibility(memory, 'animation-workspace', 'inspector', false);

    expect(memory['main-canvas']).toEqual({ layers: true, inspector: false });
    expect(memory['component-canvas']).toEqual({ layers: false, inspector: true });
    expect(memory['node-logic']).toEqual({ layers: true, inspector: false });
    expect(memory['animation-workspace']).toEqual({ layers: false, inspector: false });

    // Functional updater works per tab
    memory = updateTabSidebarVisibility(memory, 'node-logic', 'layers', (prev) => !prev);
    expect(memory['node-logic']).toEqual({ layers: false, inspector: false });
  });

  it('persists and reloads per-tab sidebar memory and safely recovers from malformed storage', () => {
    const storage = new MemoryStorage();
    let memory = createDefaultTabSidebarMemory();
    memory = updateTabSidebarVisibility(memory, 'main-canvas', 'inspector', false);
    memory = updateTabSidebarVisibility(memory, 'node-logic', 'layers', true);
    memory = updateTabSidebarVisibility(memory, 'component-canvas', 'layers', false);

    expect(saveTabSidebarMemory(memory, storage)).toBe(true);
    expect(storage.getItem(TAB_SIDEBAR_MEMORY_STORAGE_KEY)).toBeTruthy();

    const reloaded = loadTabSidebarMemory({ storage });
    expect(reloaded).toEqual(memory);

    // Corrupted JSON falls back cleanly with Node Logic sidebars available
    storage.setItem(TAB_SIDEBAR_MEMORY_STORAGE_KEY, '{not-valid-json');
    const recovered = loadTabSidebarMemory({ storage });
    expect(recovered['node-logic']).toEqual({ layers: true, inspector: true });
    expect(recovered['main-canvas']).toEqual({ layers: true, inspector: true });
  });

  it('migrates legacy Node Logic closed defaults to the new shared sidebar defaults', () => {
    const storage = new MemoryStorage();
    storage.setItem('folio.workspace-tab-sidebars.v1', JSON.stringify({
      schemaVersion: 1,
      tabs: {
        'main-canvas': { layers: false, inspector: true },
        'node-logic': { layers: false, inspector: false },
      },
    }));

    const migrated = loadTabSidebarMemory({ storage });
    expect(migrated['main-canvas']).toEqual({ layers: false, inspector: true });
    expect(migrated['node-logic']).toEqual({ layers: true, inspector: true });
  });

  it('assigns shared sidebars to the topmost workspace when persisted active id is stale', () => {
    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'main-canvas',
        windowOrder: ['main-canvas', 'node-logic'],
        canvasOpen: true,
        componentCanvasOpen: false,
        nodeLogicOpen: true,
        animationWorkspaceOpen: false,
        animationWorkspaceFloating: false,
        animationWorkspaceFocused: false,
      }),
    ).toBe('node-logic');

    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'node-logic',
        windowOrder: ['node-logic', 'main-canvas'],
        canvasOpen: true,
        componentCanvasOpen: false,
        nodeLogicOpen: true,
        animationWorkspaceOpen: false,
        animationWorkspaceFloating: false,
        animationWorkspaceFocused: false,
      }),
    ).toBe('main-canvas');
  });

  it('resolves the active sidebar tab across opening, focusing, minimizing, closing, and floating racks', () => {
    // Opening Node Logic switches active tab to node-logic
    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'node-logic',
        windowOrder: ['main-canvas', 'node-logic'],
        canvasOpen: true,
        componentCanvasOpen: false,
        nodeLogicOpen: true,
        animationWorkspaceOpen: false,
        animationWorkspaceFloating: false,
        animationWorkspaceFocused: false,
      }),
    ).toBe('node-logic');

    // Closing/minimizing Node Logic immediately returns to Main Canvas
    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'node-logic',
        windowOrder: ['main-canvas', 'node-logic'],
        canvasOpen: true,
        componentCanvasOpen: false,
        nodeLogicOpen: false,
        animationWorkspaceOpen: false,
        animationWorkspaceFloating: false,
        animationWorkspaceFocused: false,
      }),
    ).toBe('main-canvas');

    // Focusing Pages Rack ignores the rack and keeps the topmost open workspace tab
    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'pages',
        windowOrder: ['main-canvas', 'component-canvas', 'pages'],
        canvasOpen: true,
        componentCanvasOpen: true,
        nodeLogicOpen: false,
        animationWorkspaceOpen: false,
        animationWorkspaceFloating: false,
        animationWorkspaceFocused: false,
      }),
    ).toBe('component-canvas');

    // Docked Animation Workspace takes ownership while open
    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'main-canvas',
        windowOrder: ['main-canvas'],
        canvasOpen: true,
        componentCanvasOpen: false,
        nodeLogicOpen: false,
        animationWorkspaceOpen: true,
        animationWorkspaceFloating: false,
        animationWorkspaceFocused: true,
      }),
    ).toBe('animation-workspace');

    // Floating Animation Workspace yields when user focuses Node Logic
    expect(
      resolveActiveSidebarTab({
        activeWindowId: 'node-logic',
        windowOrder: ['main-canvas', 'node-logic'],
        canvasOpen: true,
        componentCanvasOpen: false,
        nodeLogicOpen: true,
        animationWorkspaceOpen: true,
        animationWorkspaceFloating: true,
        animationWorkspaceFocused: false,
      }),
    ).toBe('node-logic');
  });
});
