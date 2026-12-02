import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject, VNode } from 'preact';

const hookState = vi.hoisted(() => {
  const cells: unknown[] = [];
  let cursor = 0;
  let totalCalls = 0;
  return {
    reset() {
      cells.length = 0;
      cursor = 0;
      totalCalls = 0;
    },
    beginRender() {
      cursor = 0;
    },
    getTotalCalls() {
      return totalCalls;
    },
    resetCallCount() {
      totalCalls = 0;
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((prev: T) => T)) => void] {
      totalCalls += 1;
      const idx = cursor++;
      if (!(idx in cells)) {
        cells[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        cells[idx] = typeof next === 'function'
          ? (next as (prev: T) => T)(cells[idx] as T)
          : next;
      };
      return [cells[idx] as T, setState];
    },
  };
});

vi.mock('preact/hooks', () => ({
  useState: <T,>(initial: T | (() => T)) => hookState.useState(initial),
  useEffect: () => {},
}));

import { createToolbarHintStore } from '../src/app/ToolbarHintBar';
import {
  GlobalToolbar,
  type GlobalToolbarMenuActions,
  type GlobalToolbarProps,
} from '../src/app/workspace/GlobalToolbar';
import {
  GlobalToolbarUtilities,
  type GlobalToolbarUtilitiesProps,
} from '../src/app/workspace/GlobalToolbarUtilities';
import { StudioIcon } from '../src/app/workspace/StudioIcon';
import globalToolbarSource from '../src/app/workspace/GlobalToolbar.tsx?raw';
import utilitiesSource from '../src/app/workspace/GlobalToolbarUtilities.tsx?raw';

interface InspectableVNode {
  type: unknown;
  props: Record<string, unknown>;
}

function isVNode(value: unknown): value is InspectableVNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value;
}

function expandVNode(node: unknown, options: { preserveStudioIcon?: boolean } = {}): unknown {
  if (Array.isArray(node)) return node.map((child) => expandVNode(child, options));
  if (!isVNode(node)) return node;
  if (typeof node.type === 'function') {
    if (options.preserveStudioIcon && node.type === StudioIcon) {
      return node;
    }
    const rendered = (node.type as (props: Record<string, unknown>) => unknown)(node.props);
    return expandVNode(rendered, options);
  }
  if ('children' in node.props) {
    return {
      ...node,
      props: {
        ...node.props,
        children: expandVNode(node.props.children, options),
      },
    };
  }
  return node;
}

function findAll(
  node: unknown,
  predicate: (vnode: InspectableVNode) => boolean,
  out: InspectableVNode[] = [],
): InspectableVNode[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out);
    return out;
  }
  if (!isVNode(node)) return out;
  if (predicate(node)) out.push(node);
  findAll(node.props.children, predicate, out);
  return out;
}

function findOne(
  node: unknown,
  predicate: (vnode: InspectableVNode) => boolean,
): InspectableVNode | null {
  return findAll(node, predicate)[0] ?? null;
}

function invokeClick(vnode: InspectableVNode | null): void {
  expect(vnode).not.toBeNull();
  if (vnode?.props.disabled) {
    throw new Error('Attempted to click disabled button');
  }
  const handler = (vnode!.props.onClick ?? vnode!.props.onclick) as (() => void) | undefined;
  expect(typeof handler).toBe('function');
  handler!();
}

function invokeMouseEnter(vnode: InspectableVNode | null): void {
  expect(vnode).not.toBeNull();
  const handler = (vnode!.props.onMouseEnter ?? vnode!.props.onmouseenter) as (() => void) | undefined;
  expect(typeof handler).toBe('function');
  handler!();
}

function createRef<T>(): RefObject<T> {
  return { current: null };
}

function createMenuActions(): GlobalToolbarMenuActions {
  return {
    canUndo: false,
    canRedo: false,
    hasSelection: false,
    hasClipboard: false,
    canGroup: false,
    canUngroup: false,
    canMask: false,
    canUnmask: false,
    canPathfinder: false,
    canConvertToPath: false,
    activeToolId: 'select',
    activeThemeId: 'light',
    themes: [{ id: 'light', name: 'Light' }],
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onCut: vi.fn(),
    onCopy: vi.fn(),
    onPaste: vi.fn(),
    onDuplicate: vi.fn(),
    onSelectAll: vi.fn(),
    onGroup: vi.fn(),
    onUngroup: vi.fn(),
    onCreateMask: vi.fn(),
    onRemoveMask: vi.fn(),
    onDelete: vi.fn(),
    onZoomIn: vi.fn(),
    onZoomOut: vi.fn(),
    onZoomReset: vi.fn(),
    onSelectTool: vi.fn(),
    onPathfinder: vi.fn(),
    onConvertToPath: vi.fn(),
    onRotate90: vi.fn(),
    onSelectTheme: vi.fn(),
  };
}

function buildUtilitiesProps(
  overrides: Partial<GlobalToolbarUtilitiesProps> = {},
): GlobalToolbarUtilitiesProps {
  return {
    studioTheme: 'dark',
    projectLibraryOpen: false,
    shortcutsModalOpen: false,
    isHydrating: false,
    onOpenProjectLibrary: vi.fn(),
    onToggleStudioTheme: vi.fn(),
    onOpenShortcutsModal: vi.fn(),
    onEnterFullscreen: vi.fn(),
    onUpdateToolbarHint: vi.fn(),
    ...overrides,
  };
}

function buildToolbarProps(
  overrides: Partial<GlobalToolbarProps> = {},
): GlobalToolbarProps {
  return {
    projectName: 'Studio Project',
    isHydrating: false,
    openMenu: null,
    menuActions: createMenuActions(),
    menuBarRef: createRef<HTMLDivElement>(),
    projectFileInputRef: createRef<HTMLInputElement>(),
    pagesRackToggleRef: createRef<HTMLButtonElement>(),
    componentRackToggleRef: createRef<HTMLButtonElement>(),
    tokensRackToggleRef: createRef<HTMLButtonElement>(),
    projectNameEditing: false,
    projectNameDraft: 'Studio Project',
    pagesRackOpen: false,
    componentRackOpen: false,
    tokensRackOpen: false,
    layersVisible: true,
    inspectorVisible: true,
    canvasClosed: false,
    canvasMinimized: false,
    componentCanvasOpen: false,
    componentCanvasClosed: true,
    componentCanvasMinimized: false,
    nodeLogicOpen: false,
    nodeLogicClosed: true,
    nodeLogicMinimized: false,
    animationWorkspaceOpen: false,
    codeWorkspaceOpen: false,
    shortcutsModalOpen: false,
    projectLibraryOpen: false,
    toolbarHintStore: createToolbarHintStore(),
    onToggleMenu: vi.fn(),
    onCloseMenus: vi.fn(),
    onOpenProjectPicker: vi.fn(),
    onProjectFileSelected: vi.fn(),
    onExportCurrentProject: vi.fn(),
    onOpenProjectLibrary: vi.fn(),
    onExportActiveCanvasSvg: vi.fn(),
    onExportActiveCanvasPng: vi.fn(),
    onResetWindowLayout: vi.fn(),
    onOpenShortcutsModal: vi.fn(),
    onStartProjectRename: vi.fn(),
    onProjectNameDraftChange: vi.fn(),
    onCommitProjectRename: vi.fn(),
    onCancelProjectRename: vi.fn(),
    onTogglePagesRack: vi.fn(),
    onToggleComponentRack: vi.fn(),
    onToggleTokensRack: vi.fn(),
    onToggleLayersVisible: vi.fn(),
    onToggleInspectorVisible: vi.fn(),
    onToggleMainCanvas: vi.fn(),
    onToggleComponentCanvas: vi.fn(),
    onToggleNodeLogic: vi.fn(),
    onToggleAnimationWorkspace: vi.fn(),
    onToggleCodeWorkspace: vi.fn(),
    onEnterFullscreen: vi.fn(),
    onUpdateToolbarHint: vi.fn(),
    ...overrides,
  };
}

describe('GlobalToolbarUtilities — Phase 3D extraction', () => {
  beforeEach(() => {
    hookState.reset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is strictly stateless and hook-free while keeping theme orchestration in GlobalToolbar', () => {
    expect(utilitiesSource).not.toMatch(/from ['"]preact\/hooks['"]/);
    expect(utilitiesSource).not.toMatch(/\buse(State|Effect|Memo|Callback|Ref|Reducer|Context)\b/);
    expect(utilitiesSource).not.toContain('localStorage');
    expect(utilitiesSource).not.toContain('dataset.studioTheme');

    expect(globalToolbarSource).toContain("import { GlobalToolbarUtilities } from './GlobalToolbarUtilities'");
    expect(globalToolbarSource).toContain('<GlobalToolbarUtilities');
    expect(globalToolbarSource).toContain('<GlobalToolbarMenus');
    expect(globalToolbarSource).toContain('<GlobalToolbarProjectName');
    expect(globalToolbarSource).toContain('<GlobalToolbarPanelToggles');
    expect(globalToolbarSource).toContain('const handleToggleStudioTheme = () =>');
    expect(globalToolbarSource).toContain("window.localStorage.setItem('folio.studio-theme.v1', nextTheme);");
    expect(globalToolbarSource).toContain('const GlobalToolbarInner = memo(GlobalToolbarBody);');

    hookState.resetCallCount();
    GlobalToolbarUtilities(buildUtilitiesProps({ studioTheme: 'dark' }));
    GlobalToolbarUtilities(buildUtilitiesProps({ studioTheme: 'light', isHydrating: true }));
    GlobalToolbarUtilities(buildUtilitiesProps({ onOpenProjectLibrary: undefined }));
    expect(hookState.getTotalCalls()).toBe(0);
  });

  it('renders all four buttons in exact order with expected classes, icons, ARIA attributes, callbacks, and ToolbarHints', () => {
    const props = buildUtilitiesProps({
      studioTheme: 'dark',
      projectLibraryOpen: true,
      shortcutsModalOpen: true,
      isHydrating: false,
    });
    const tree = expandVNode(GlobalToolbarUtilities(props), { preserveStudioIcon: true }) as InspectableVNode;

    expect(tree.type).toBe('div');
    expect(tree.props.class).toBe('global-panel-group');
    expect(tree.props.role).toBe('group');
    expect(tree.props['aria-label']).toBe('Utilities');

    const buttons = findAll(tree, (v) => v.type === 'button');
    expect(buttons).toHaveLength(4);

    // 1. Local Project Library
    const [libraryBtn, themeBtn, shortcutsBtn, fullscreenBtn] = buttons;
    expect(libraryBtn.props.class).toBe('global-panel-toggle project-library-header-toggle active');
    expect(libraryBtn.props.type).toBe('button');
    expect(libraryBtn.props['data-testid']).toBe('toolbar-project-library-btn');
    expect(libraryBtn.props.title).toBe('Local Project Library (Free Offline Storage)');
    expect(libraryBtn.props['aria-label']).toBe('Local Project Library');
    expect(libraryBtn.props['aria-haspopup']).toBe('dialog');
    expect(libraryBtn.props['aria-expanded']).toBe(true);
    expect(libraryBtn.props.disabled).toBe(false);
    expect(findOne(libraryBtn, (v) => v.type === StudioIcon)?.props.name).toBe('folder');
    invokeClick(libraryBtn);
    expect(props.onOpenProjectLibrary).toHaveBeenCalledTimes(1);
    invokeMouseEnter(libraryBtn);
    expect(props.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'PROJECT LIBRARY',
      'Manage, snapshot, open, and export local Folio projects saved offline in browser storage.',
    );

    // 2. Studio Theme (Dark mode)
    expect(themeBtn.props.class).toBe('global-panel-toggle studio-theme-toggle ');
    expect(themeBtn.props.type).toBe('button');
    expect(themeBtn.props.title).toBe('Switch to Light Workstation theme');
    expect(themeBtn.props['aria-label']).toBe('Switch to Light theme');
    expect(themeBtn.props['aria-pressed']).toBe(false);
    expect(findOne(themeBtn, (v) => v.type === StudioIcon)?.props.name).toBe('sun');
    invokeClick(themeBtn);
    expect(props.onToggleStudioTheme).toHaveBeenCalledTimes(1);
    invokeMouseEnter(themeBtn);
    expect(props.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'STUDIO THEME',
      'Switch workspace chrome to Light Workstation mode.',
    );

    // 3. Keyboard Shortcuts
    expect(shortcutsBtn.props.class).toBe('global-panel-toggle shortcuts-header-toggle active');
    expect(shortcutsBtn.props.type).toBe('button');
    expect(shortcutsBtn.props.title).toBe('Keyboard Shortcuts (?)');
    expect(shortcutsBtn.props['aria-label']).toBe('Keyboard Shortcuts');
    expect(shortcutsBtn.props['aria-haspopup']).toBe('dialog');
    expect(shortcutsBtn.props['aria-expanded']).toBe(true);
    expect(shortcutsBtn.props.disabled).toBe(false);
    expect(findOne(shortcutsBtn, (v) => v.type === StudioIcon)?.props.name).toBe('keyboard');
    invokeClick(shortcutsBtn);
    expect(props.onOpenShortcutsModal).toHaveBeenCalledTimes(1);
    invokeMouseEnter(shortcutsBtn);
    expect(props.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'KEYBOARD SHORTCUTS',
      'View all available keyboard shortcuts grouped by workspace and action.',
      ['KEY: ?', 'CTRL/CMD + /'],
    );

    // 4. Fullscreen
    expect(fullscreenBtn.props.class).toBe('global-panel-toggle fullscreen-toggle');
    expect(fullscreenBtn.props.type).toBe('button');
    expect(fullscreenBtn.props.title).toBe('Toggle fullscreen');
    expect(fullscreenBtn.props['aria-label']).toBe('Toggle fullscreen');
    expect(findOne(fullscreenBtn, (v) => v.type === StudioIcon)?.props.name).toBe('fullscreen');
    invokeClick(fullscreenBtn);
    expect(props.onEnterFullscreen).toHaveBeenCalledTimes(1);
    invokeMouseEnter(fullscreenBtn);
    expect(props.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'FULLSCREEN',
      'Enter or exit browser fullscreen mode.',
    );
  });

  it('hides Local Project Library when onOpenProjectLibrary is omitted and enforces hydrating disabled states', () => {
    const withoutLibrary = expandVNode(
      GlobalToolbarUtilities(buildUtilitiesProps({ onOpenProjectLibrary: undefined })),
      { preserveStudioIcon: true },
    );
    const threeButtons = findAll(withoutLibrary, (v) => v.type === 'button');
    expect(threeButtons).toHaveLength(3);
    expect(findOne(withoutLibrary, (v) => v.props['data-testid'] === 'toolbar-project-library-btn')).toBeNull();
    expect(threeButtons.map((b) => b.props['aria-label'])).toEqual([
      'Switch to Light theme',
      'Keyboard Shortcuts',
      'Toggle fullscreen',
    ]);

    const hydratingTree = expandVNode(
      GlobalToolbarUtilities(buildUtilitiesProps({ isHydrating: true })),
      { preserveStudioIcon: true },
    );
    const [libraryBtn, themeBtn, shortcutsBtn, fullscreenBtn] = findAll(hydratingTree, (v) => v.type === 'button');
    expect(libraryBtn.props.disabled).toBe(true);
    expect(shortcutsBtn.props.disabled).toBe(true);
    expect(themeBtn.props.disabled).toBeUndefined();
    expect(fullscreenBtn.props.disabled).toBeUndefined();
  });

  it('renders Light Studio Theme state with active class, moon icon, aria-pressed=true, and Dark Graphite copy', () => {
    const props = buildUtilitiesProps({ studioTheme: 'light' });
    const tree = expandVNode(GlobalToolbarUtilities(props), { preserveStudioIcon: true });
    const themeBtn = findOne(
      tree,
      (v) => v.type === 'button' && String(v.props.class).includes('studio-theme-toggle'),
    );

    expect(themeBtn).not.toBeNull();
    expect(themeBtn?.props.class).toBe('global-panel-toggle studio-theme-toggle active');
    expect(themeBtn?.props.title).toBe('Switch to Dark Graphite theme');
    expect(themeBtn?.props['aria-label']).toBe('Switch to Dark theme');
    expect(themeBtn?.props['aria-pressed']).toBe(true);
    expect(findOne(themeBtn, (v) => v.type === StudioIcon)?.props.name).toBe('moon');

    invokeMouseEnter(themeBtn);
    expect(props.onUpdateToolbarHint).toHaveBeenCalledWith(
      'STUDIO THEME',
      'Switch workspace chrome to Dark Graphite mode.',
    );
  });

  it('integrates cleanly with GlobalToolbar while preserving divider placement, propsRef routing, and theme persistence', () => {
    const setAttribute = vi.fn();
    const setItem = vi.fn();
    const fakeDocument = {
      documentElement: { dataset: {} as Record<string, string> },
      querySelector: vi.fn(() => ({ setAttribute })),
    };
    const fakeWindow = {
      localStorage: { setItem },
    };
    vi.stubGlobal('document', fakeDocument);
    vi.stubGlobal('window', fakeWindow);

    const props = buildToolbarProps({
      projectLibraryOpen: false,
      shortcutsModalOpen: false,
    });

    hookState.beginRender();
    const rawTree = GlobalToolbar(props) as VNode;
    const expanded = expandVNode(rawTree, { preserveStudioIcon: true });

    // Divider stays positioned directly between Workspace panels and Utilities
    const panelContainer = findOne(
      expanded,
      (v) => v.type === 'div' && v.props.class === 'global-panel-toggles',
    );
    expect(panelContainer).not.toBeNull();
    const dividers = findAll(
      panelContainer,
      (v) => v.type === 'span' && v.props.class === 'global-panel-group-divider',
    );
    expect(dividers).toHaveLength(3);
    const groups = findAll(panelContainer, (v) => v.type === 'div' && v.props.role === 'group');
    expect(groups.map((g) => g.props['aria-label'])).toEqual([
      'Racks',
      'Side panels',
      'Workspace windows',
      'Utilities',
    ]);

    // Project Library, Keyboard Shortcuts, and Fullscreen route through parent propsRef
    const libraryBtn = findOne(expanded, (v) => v.props['data-testid'] === 'toolbar-project-library-btn');
    const shortcutsBtn = findOne(
      expanded,
      (v) => v.type === 'button' && String(v.props.class).includes('shortcuts-header-toggle'),
    );
    const fullscreenBtn = findOne(
      expanded,
      (v) => v.type === 'button' && String(v.props.class).includes('fullscreen-toggle'),
    );
    invokeClick(libraryBtn);
    invokeClick(shortcutsBtn);
    invokeClick(fullscreenBtn);
    expect(props.onOpenProjectLibrary).toHaveBeenCalledTimes(1);
    expect(props.onOpenShortcutsModal).toHaveBeenCalledTimes(1);
    expect(props.onEnterFullscreen).toHaveBeenCalledTimes(1);

    // Clicking Studio Theme updates parent state, DOM dataset, theme-color meta, and localStorage
    const darkThemeBtn = findOne(
      expanded,
      (v) => v.type === 'button' && String(v.props.class).includes('studio-theme-toggle'),
    );
    expect(darkThemeBtn?.props['aria-pressed']).toBe(false);
    expect(findOne(darkThemeBtn, (v) => v.type === StudioIcon)?.props.name).toBe('sun');

    invokeClick(darkThemeBtn);
    expect(fakeDocument.documentElement.dataset.studioTheme).toBe('light');
    expect(fakeDocument.querySelector).toHaveBeenCalledWith('meta[name="theme-color"]');
    expect(setAttribute).toHaveBeenCalledWith('content', '#f2f3f5');
    expect(setItem).toHaveBeenCalledWith('folio.studio-theme.v1', 'light');

    // Re-render reflects light theme state in GlobalToolbarUtilities
    hookState.beginRender();
    const lightExpanded = expandVNode(GlobalToolbar(props) as VNode, { preserveStudioIcon: true });
    const lightThemeBtn = findOne(
      lightExpanded,
      (v) => v.type === 'button' && String(v.props.class).includes('studio-theme-toggle'),
    );
    expect(lightThemeBtn?.props['aria-pressed']).toBe(true);
    expect(findOne(lightThemeBtn, (v) => v.type === StudioIcon)?.props.name).toBe('moon');

    // Toggle back to dark updates DOM and localStorage again
    invokeClick(lightThemeBtn);
    expect(fakeDocument.documentElement.dataset.studioTheme).toBe('dark');
    expect(setAttribute).toHaveBeenLastCalledWith('content', '#141518');
    expect(setItem).toHaveBeenLastCalledWith('folio.studio-theme.v1', 'dark');
  });
});
