import type { WindowId } from '../windowManager';

export const TAB_SIDEBAR_MEMORY_STORAGE_KEY = 'folio.workspace-tab-sidebars.v1';

export const WORKSPACE_SIDEBAR_TABS = [
  'main-canvas',
  'component-canvas',
  'node-logic',
  'animation-workspace',
] as const;

export type WorkspaceSidebarTabId = (typeof WORKSPACE_SIDEBAR_TABS)[number];

export interface TabSidebarVisibility {
  layers: boolean;
  inspector: boolean;
}

export type TabSidebarMemory = Record<WorkspaceSidebarTabId, TabSidebarVisibility>;

export interface TabSidebarStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface LoadTabSidebarMemoryOptions {
  storage?: TabSidebarStorageLike | null;
  mainCanvasDefaultLayers?: boolean;
  mainCanvasDefaultInspector?: boolean;
}

export interface ActiveSidebarTabInputs {
  activeWindowId: WindowId;
  windowOrder: readonly WindowId[];
  canvasOpen: boolean;
  componentCanvasOpen: boolean;
  nodeLogicOpen: boolean;
  animationWorkspaceOpen: boolean;
  animationWorkspaceFloating: boolean;
  animationWorkspaceFocused: boolean;
}

export function createDefaultTabSidebarMemory(options?: {
  mainCanvasDefaultLayers?: boolean;
  mainCanvasDefaultInspector?: boolean;
}): TabSidebarMemory {
  return {
    'main-canvas': {
      layers: options?.mainCanvasDefaultLayers ?? true,
      inspector: options?.mainCanvasDefaultInspector ?? true,
    },
    'component-canvas': {
      layers: true,
      inspector: true,
    },
    'node-logic': {
      layers: false,
      inspector: false,
    },
    'animation-workspace': {
      layers: true,
      inspector: true,
    },
  };
}

function resolveBrowserStorage(
  storage: TabSidebarStorageLike | null | undefined,
): TabSidebarStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Loads per-tab left/right sidebar visibility preferences from localStorage.
 * Falls back safely per tab when missing or malformed so `node-logic` always
 * defaults to both sidebars closed and design tabs default to open.
 */
export function loadTabSidebarMemory(
  options: LoadTabSidebarMemoryOptions = {},
): TabSidebarMemory {
  const defaults = createDefaultTabSidebarMemory({
    mainCanvasDefaultLayers: options.mainCanvasDefaultLayers,
    mainCanvasDefaultInspector: options.mainCanvasDefaultInspector,
  });
  const storage = resolveBrowserStorage(options.storage);
  if (!storage) return defaults;

  let raw: string | null = null;
  try {
    raw = storage.getItem(TAB_SIDEBAR_MEMORY_STORAGE_KEY);
  } catch {
    return defaults;
  }
  if (!raw || raw.length > 8 * 1024) return defaults;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaults;
  }
  if (!isPlainRecord(parsed)) return defaults;

  const tabsSource = isPlainRecord(parsed.tabs) ? parsed.tabs : parsed;
  const result: TabSidebarMemory = {
    'main-canvas': { ...defaults['main-canvas'] },
    'component-canvas': { ...defaults['component-canvas'] },
    'node-logic': { ...defaults['node-logic'] },
    'animation-workspace': { ...defaults['animation-workspace'] },
  };

  for (const tabId of WORKSPACE_SIDEBAR_TABS) {
    const entry = tabsSource[tabId];
    if (!isPlainRecord(entry)) continue;
    if (typeof entry.layers === 'boolean') {
      result[tabId].layers = entry.layers;
    }
    if (typeof entry.inspector === 'boolean') {
      result[tabId].inspector = entry.inspector;
    }
  }

  return result;
}

export function saveTabSidebarMemory(
  memory: TabSidebarMemory,
  storage?: TabSidebarStorageLike | null,
): boolean {
  const target = resolveBrowserStorage(storage);
  if (!target) return false;
  try {
    target.setItem(
      TAB_SIDEBAR_MEMORY_STORAGE_KEY,
      JSON.stringify({ schemaVersion: 1, tabs: memory }),
    );
    return true;
  } catch {
    return false;
  }
}

export function updateTabSidebarVisibility(
  memory: TabSidebarMemory,
  tabId: WorkspaceSidebarTabId,
  panel: 'layers' | 'inspector',
  nextValue: boolean | ((prev: boolean) => boolean),
): TabSidebarMemory {
  const current = memory[tabId];
  const resolved = typeof nextValue === 'function' ? nextValue(current[panel]) : nextValue;
  if (current[panel] === resolved) return memory;
  return {
    ...memory,
    [tabId]: {
      ...current,
      [panel]: resolved,
    },
  };
}

/**
 * Resolves which workspace tab currently owns the left (Layers) and right
 * (Inspector) sidebar visibility state. Floating racks (`pages`,
 * `component-rack`) are ignored so opening a rack never overwrites the
 * underlying workspace tab's sidebar memory.
 */
export function resolveActiveSidebarTab(
  input: ActiveSidebarTabInputs,
): WorkspaceSidebarTabId {
  const {
    activeWindowId,
    windowOrder,
    canvasOpen,
    componentCanvasOpen,
    nodeLogicOpen,
    animationWorkspaceOpen,
    animationWorkspaceFloating,
    animationWorkspaceFocused,
  } = input;

  if (animationWorkspaceOpen && (!animationWorkspaceFloating || animationWorkspaceFocused)) {
    return 'animation-workspace';
  }

  const isWorkspaceOpen = (id: WindowId): id is 'main-canvas' | 'component-canvas' | 'node-logic' => {
    if (id === 'main-canvas') return canvasOpen;
    if (id === 'component-canvas') return componentCanvasOpen;
    if (id === 'node-logic') return nodeLogicOpen;
    return false;
  };

  if (isWorkspaceOpen(activeWindowId)) {
    return activeWindowId;
  }

  for (let i = windowOrder.length - 1; i >= 0; i -= 1) {
    const candidate = windowOrder[i];
    if (isWorkspaceOpen(candidate)) {
      return candidate;
    }
  }

  if (nodeLogicOpen) return 'node-logic';
  if (componentCanvasOpen) return 'component-canvas';
  if (animationWorkspaceOpen) return 'animation-workspace';
  return 'main-canvas';
}

/**
 * Determines whether the left canvas Tool Rail should be displayed for the
 * active workspace tab. Node Logic does not use canvas drawing/rig tools, so
 * collapsing the Tool Rail reclaims horizontal space for the graph canvas.
 */
export function isToolRailVisibleForTab(tabId: WorkspaceSidebarTabId): boolean {
  return tabId !== 'node-logic';
}
