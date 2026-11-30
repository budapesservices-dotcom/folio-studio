import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { JSX, RefObject, VNode } from 'preact';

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
  type TopMenuId,
} from '../src/app/workspace/GlobalToolbar';
import {
  GlobalToolbarMenus,
  TOOLS_MENU_ITEMS,
  type GlobalToolbarMenusProps,
} from '../src/app/workspace/GlobalToolbarMenus';
import globalToolbarSource from '../src/app/workspace/GlobalToolbar.tsx?raw';
import menusSource from '../src/app/workspace/GlobalToolbarMenus.tsx?raw';

interface InspectableVNode {
  type: unknown;
  props: Record<string, unknown>;
  ref?: unknown;
}

function isVNode(value: unknown): value is InspectableVNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value;
}

function expandVNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expandVNode);
  if (!isVNode(node)) return node;
  if (typeof node.type === 'function') {
    const rendered = (node.type as (props: Record<string, unknown>) => unknown)(node.props);
    return expandVNode(rendered);
  }
  if ('children' in node.props) {
    return {
      ...node,
      props: {
        ...node.props,
        children: expandVNode(node.props.children),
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

function extractText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isVNode(node)) return extractText(node.props.children);
  return '';
}

function invokeClick(vnode: InspectableVNode | null): void {
  expect(vnode).not.toBeNull();
  if (vnode?.props.disabled) {
    throw new Error(`Attempted to click disabled element: ${extractText(vnode)}`);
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

function createMenuActions(
  overrides: Partial<GlobalToolbarMenuActions> = {},
): GlobalToolbarMenuActions {
  return {
    canUndo: true,
    canRedo: true,
    hasSelection: true,
    hasClipboard: true,
    canGroup: true,
    canUngroup: true,
    canMask: true,
    canUnmask: true,
    canPathfinder: true,
    canCombine: true,
    canConvertToPath: true,
    activeToolId: 'select',
    activeThemeId: 'light',
    themes: [
      { id: 'light', name: 'Light' },
      { id: 'dark', name: 'Dark' },
    ],
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onCut: vi.fn(),
    onCopy: vi.fn(),
    onPaste: vi.fn(),
    onDuplicate: vi.fn(),
    onSelectAll: vi.fn(),
    onGroup: vi.fn(),
    onUngroup: vi.fn(),
    onCombine: vi.fn(),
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
    ...overrides,
  };
}

function buildMenusProps(
  overrides: Partial<GlobalToolbarMenusProps> = {},
): GlobalToolbarMenusProps {
  const onCloseMenus = overrides.onCloseMenus ?? vi.fn();
  const onRunMenuAction = overrides.onRunMenuAction ?? vi.fn((action: () => void) => {
    onCloseMenus();
    action();
  });

  return {
    isHydrating: false,
    openMenu: null,
    menuActions: createMenuActions(),
    menuBarRef: createRef<HTMLDivElement>(),
    projectFileInputRef: createRef<HTMLInputElement>(),
    pagesRackOpen: false,
    componentRackOpen: false,
    tokensRackOpen: false,
    layersVisible: true,
    inspectorVisible: true,
    nodeLogicOpen: false,
    animationWorkspaceOpen: false,
    codeWorkspaceOpen: false,
    onToggleMenu: vi.fn(),
    onCloseMenus,
    onRunMenuAction,
    onRequestNewProject: vi.fn(),
    onOpenProjectPicker: vi.fn(),
    onProjectFileInputChange: vi.fn(),
    onExportCurrentProject: vi.fn(),
    onExportCurrentProjectArchive: vi.fn(),
    onOpenProjectLibrary: vi.fn(),
    onExportActiveCanvasSvg: vi.fn(),
    onExportActiveCanvasPng: vi.fn(),
    onOpenMotionExport: vi.fn(),
    onResetWindowLayout: vi.fn(),
    onOpenShortcutsModal: vi.fn(),
    onOpenDiagnosticsModal: vi.fn(),
    onTogglePagesRack: vi.fn(),
    onToggleComponentRack: vi.fn(),
    onToggleTokensRack: vi.fn(),
    onToggleLayersVisible: vi.fn(),
    onToggleInspectorVisible: vi.fn(),
    onToggleNodeLogic: vi.fn(),
    onToggleAnimationWorkspace: vi.fn(),
    onToggleCodeWorkspace: vi.fn(),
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
    onRequestNewProject: vi.fn(),
    onOpenProjectPicker: vi.fn(),
    onProjectFileSelected: vi.fn(),
    onExportCurrentProject: vi.fn(),
    onExportCurrentProjectArchive: vi.fn(),
    onOpenProjectLibrary: vi.fn(),
    onExportActiveCanvasSvg: vi.fn(),
    onExportActiveCanvasPng: vi.fn(),
    onOpenMotionExport: vi.fn(),
    onResetWindowLayout: vi.fn(),
    onOpenShortcutsModal: vi.fn(),
    onOpenDiagnosticsModal: vi.fn(),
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

describe('GlobalToolbarMenus — Phase 3C extraction', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('is strictly presentational and hook-free while preserving GlobalToolbar orchestration and siblings', () => {
    expect(menusSource).not.toMatch(/from ['"]preact\/hooks['"]/);
    expect(menusSource).not.toMatch(/\buse(State|Effect|Memo|Callback|Ref|Reducer|Context)\b/);

    expect(globalToolbarSource).toContain("import { GlobalToolbarMenus } from './GlobalToolbarMenus'");
    expect(globalToolbarSource).toContain('<GlobalToolbarMenus');
    expect(globalToolbarSource).toContain('<GlobalToolbarProjectName');
    expect(globalToolbarSource).toContain('<GlobalToolbarPanelToggles');
    expect(globalToolbarSource).toContain('const GlobalToolbarInner = memo(GlobalToolbarBody);');
    expect(globalToolbarSource).toContain('function buildGlobalToolbarInnerProps(');
    expect(globalToolbarSource).toContain('export function MemoGlobalToolbar(props: GlobalToolbarProps)');
    expect(globalToolbarSource).toContain('const runMenuAction = (action: () => void) =>');
    expect(globalToolbarSource).toContain('const handleFileInputChange = async');

    hookState.resetCallCount();
    const menus: Array<TopMenuId | null> = [null, 'file', 'edit', 'view', 'tools', 'option', 'help'];
    for (const openMenu of menus) {
      GlobalToolbarMenus(buildMenusProps({ openMenu }));
    }
    expect(hookState.getTotalCalls()).toBe(0);
  });

  it('renders all 6 menu triggers in order with separators, refs, ARIA, hover-switch, hints, and hidden file input', () => {
    const props = buildMenusProps({ openMenu: null });
    const tree = expandVNode(GlobalToolbarMenus(props)) as InspectableVNode;

    expect(tree.type).toBe('div');
    expect(tree.props.class).toBe('global-menu-items');
    expect(tree.ref ?? tree.props.ref).toBe(props.menuBarRef);

    const entries = findAll(tree, (v) => v.type === 'div' && v.props.class === 'global-menu-entry');
    expect(entries).toHaveLength(6);

    const separators = findAll(tree, (v) => v.type === 'span' && v.props.class === 'global-menu-separator');
    expect(separators).toHaveLength(5);
    for (const sep of separators) {
      expect(sep.props['aria-hidden']).toBe('true');
      expect(extractText(sep)).toBe('|');
    }

    const triggers = findAll(
      tree,
      (v) => v.type === 'button' && v.props.class === 'global-menu-item menu-trigger',
    );
    expect(triggers.map(extractText)).toEqual(['File', 'Edit', 'View', 'Tools', 'Option', 'Help']);

    const expectedHints: Array<{ id: TopMenuId; args: [string, string] | [string, string, string[]] }> = [
      { id: 'file', args: ['FILE', 'Create, open, or export native .flop projects.'] },
      { id: 'edit', args: ['EDIT', 'History, clipboard, grouping, masking, and selection commands.'] },
      { id: 'view', args: ['VIEW', 'Workspace display, panels, zoom and window layout controls.'] },
      { id: 'tools', args: ['TOOLS', 'Switch canvas tools and invoke vector pathfinder or transform operations.'] },
      { id: 'option', args: ['OPTION', 'Design token themes, workspace racks, and layout preferences.'] },
      { id: 'help', args: ['HELP', 'Open the categorized Keyboard Shortcuts cheat sheet.', ['KEY: ?', 'CTRL/CMD + /']] },
    ];

    triggers.forEach((trigger, index) => {
      expect(trigger.props['aria-haspopup']).toBe('menu');
      expect(trigger.props['aria-expanded']).toBe(false);
      invokeMouseEnter(trigger);
      expect(props.onToggleMenu).not.toHaveBeenCalled();
      expect(props.onUpdateToolbarHint).toHaveBeenLastCalledWith(...expectedHints[index].args);
    });

    // Clicking each trigger toggles its menu id
    triggers.forEach((trigger, index) => {
      invokeClick(trigger);
      expect(props.onToggleMenu).toHaveBeenLastCalledWith(expectedHints[index].id);
    });
    expect(props.onToggleMenu).toHaveBeenCalledTimes(6);

    // Hidden file input stays mounted even when File menu is closed
    const fileInput = findOne(tree, (v) => v.type === 'input' && v.props.type === 'file');
    expect(fileInput).not.toBeNull();
    expect(fileInput?.ref ?? fileInput?.props.ref).toBe(props.projectFileInputRef);
    expect(fileInput?.props.accept).toBe('.flop,application/vnd.folio.project+json,application/zip');
    expect(fileInput?.props['aria-label']).toBe('Choose a FOLIO project file');
    expect(fileInput?.props.hidden).toBe(true);
    const fakeEvent = { currentTarget: { files: null, value: '' } } as unknown as JSX.TargetedEvent<HTMLInputElement, Event>;
    const onChange = (fileInput!.props.onChange ?? fileInput!.props.onchange) as (
      e: JSX.TargetedEvent<HTMLInputElement, Event>,
    ) => void;
    onChange(fakeEvent);
    expect(props.onProjectFileInputChange).toHaveBeenCalledWith(fakeEvent);

    // Hovering another trigger while a menu is open switches directly to that menu
    const openFileProps = buildMenusProps({ openMenu: 'file' });
    const openFileTree = expandVNode(GlobalToolbarMenus(openFileProps));
    const openTriggers = findAll(
      openFileTree,
      (v) => v.type === 'button' && v.props.class === 'global-menu-item menu-trigger',
    );
    expect(openTriggers[0].props['aria-expanded']).toBe(true);
    expect(openTriggers[1].props['aria-expanded']).toBe(false);

    // Hovering already-open File trigger updates hint without calling onToggleMenu
    invokeMouseEnter(openTriggers[0]);
    expect(openFileProps.onToggleMenu).not.toHaveBeenCalled();

    // Hovering Edit, View, Tools, Option, Help triggers switches open menu
    for (let i = 1; i < openTriggers.length; i++) {
      invokeMouseEnter(openTriggers[i]);
      expect(openFileProps.onToggleMenu).toHaveBeenLastCalledWith(expectedHints[i].id);
    }
    expect(openFileProps.onToggleMenu).toHaveBeenCalledTimes(5);
  });

  it('renders File menu items, testids, callbacks, optional visibility, and disabled state while hydrating', () => {
    const props = buildMenusProps({ openMenu: 'file' });
    const tree = expandVNode(GlobalToolbarMenus(props));
    const menu = findOne(tree, (v) => v.props.role === 'menu' && v.props['aria-label'] === 'File menu');
    expect(menu).not.toBeNull();

    const items = findAll(menu, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(items.map(extractText)).toEqual([
      'New Project…',
      'Open Project…',
      'Export Project (.flop)',
      'Export Archive (.flop ZIP)',
      'Local Project Library…',
      'Export SVG',
      'Export PNG (2×)',
      'Export Animation (MP4, MOV, GIF)…',
    ]);
    expect(findAll(menu, (v) => v.props.role === 'separator')).toHaveLength(3);

    expect(items[0].props['data-testid']).toBe('file-new-project-btn');
    expect(items[3].props['data-testid']).toBe('file-export-archive-btn');
    expect(items[4].props['data-testid']).toBe('file-project-library-btn');
    expect(items[7].props['data-testid']).toBe('file-export-animation-btn');

    invokeClick(items[0]);
    expect(props.onRequestNewProject).toHaveBeenCalledTimes(1);
    expect(props.onCloseMenus).toHaveBeenCalledTimes(1);

    // Open Project… calls onOpenProjectPicker directly (without runMenuAction)
    invokeClick(items[1]);
    expect(props.onOpenProjectPicker).toHaveBeenCalledTimes(1);
    expect(props.onCloseMenus).toHaveBeenCalledTimes(1);

    invokeClick(items[2]);
    expect(props.onExportCurrentProject).toHaveBeenCalledTimes(1);
    invokeClick(items[3]);
    expect(props.onExportCurrentProjectArchive).toHaveBeenCalledTimes(1);
    invokeClick(items[4]);
    expect(props.onOpenProjectLibrary).toHaveBeenCalledTimes(1);
    invokeClick(items[5]);
    expect(props.onExportActiveCanvasSvg).toHaveBeenCalledTimes(1);
    invokeClick(items[6]);
    expect(props.onExportActiveCanvasPng).toHaveBeenCalledTimes(1);
    invokeClick(items[7]);
    expect(props.onOpenMotionExport).toHaveBeenCalledTimes(1);
    expect(props.onCloseMenus).toHaveBeenCalledTimes(7);

    // Optional items hidden when callbacks omitted
    const minimalTree = expandVNode(
      GlobalToolbarMenus(
        buildMenusProps({
          openMenu: 'file',
          onRequestNewProject: undefined,
          onExportCurrentProjectArchive: undefined,
          onOpenProjectLibrary: undefined,
          onOpenMotionExport: undefined,
        }),
      ),
    );
    const minimalItems = findAll(minimalTree, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(minimalItems.map(extractText)).toEqual([
      'Open Project…',
      'Export Project (.flop)',
      'Export SVG',
      'Export PNG (2×)',
    ]);

    // Hydrating disables every File menu item
    const hydratingTree = expandVNode(GlobalToolbarMenus(buildMenusProps({ openMenu: 'file', isHydrating: true })));
    const hydratingItems = findAll(hydratingTree, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(hydratingItems.every((item) => item.props.disabled === true)).toBe(true);
  });

  it('renders Edit menu items, shortcuts, callbacks, and enforces all disabled conditions', () => {
    const props = buildMenusProps({ openMenu: 'edit' });
    const tree = expandVNode(GlobalToolbarMenus(props));
    const menu = findOne(tree, (v) => v.props.role === 'menu' && v.props['aria-label'] === 'Edit menu');
    expect(menu).not.toBeNull();

    const items = findAll(menu, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(items).toHaveLength(13);
    expect(findAll(menu, (v) => v.props.role === 'separator')).toHaveLength(3);

    const shortcuts = findAll(menu, (v) => v.type === 'kbd' && v.props.class === 'global-menu-shortcut');
    expect(shortcuts.map(extractText)).toEqual([
      'Ctrl+Z',
      'Ctrl+Shift+Z',
      'Ctrl+X',
      'Ctrl+C',
      'Ctrl+V',
      'Ctrl+D',
      'Ctrl+A',
      'Ctrl+G',
      'Ctrl+Shift+G',
      'Ctrl+M',
      'Ctrl+Shift+M',
      'Del',
    ]);

    const combineBtn = findOne(menu, (v) => v.props['data-testid'] === 'edit-combine-objects-btn');
    expect(combineBtn).not.toBeNull();
    expect(extractText(combineBtn)).toBe('Render to SVG');

    const expectedCallbacks = [
      props.menuActions.onUndo,
      props.menuActions.onRedo,
      props.menuActions.onCut,
      props.menuActions.onCopy,
      props.menuActions.onPaste,
      props.menuActions.onDuplicate,
      props.menuActions.onSelectAll,
      props.menuActions.onGroup,
      props.menuActions.onCombine!,
      props.menuActions.onUngroup,
      props.menuActions.onCreateMask,
      props.menuActions.onRemoveMask,
      props.menuActions.onDelete,
    ];
    // Note: Edit has 13 items (Undo, Redo, Cut, Copy, Paste, Duplicate, Select All, Group, Render to SVG, Ungroup, Create Mask, Remove Mask, Delete)
    expect(items).toHaveLength(expectedCallbacks.length);
    items.forEach((item, index) => {
      expect(item.props.disabled).toBe(false);
      invokeClick(item);
      expect(expectedCallbacks[index]).toHaveBeenCalledTimes(1);
    });
    expect(props.onCloseMenus).toHaveBeenCalledTimes(expectedCallbacks.length);

    // Disabled conditions when capabilities are false (Select All remains enabled unless hydrating)
    const disabledActions = createMenuActions({
      canUndo: false,
      canRedo: false,
      hasSelection: false,
      hasClipboard: false,
      canGroup: false,
      canCombine: false,
      canUngroup: false,
      canMask: false,
      canUnmask: false,
    });
    const disabledTree = expandVNode(
      GlobalToolbarMenus(buildMenusProps({ openMenu: 'edit', menuActions: disabledActions })),
    );
    const disabledItems = findAll(disabledTree, (v) => v.type === 'button' && v.props.role === 'menuitem');
    disabledItems.forEach((item) => {
      const text = extractText(item);
      if (text.startsWith('Select All')) {
        expect(item.props.disabled).toBe(false);
      } else {
        expect(item.props.disabled).toBe(true);
      }
    });

    // Hydrating disables Select All as well
    const hydratingEdit = expandVNode(
      GlobalToolbarMenus(buildMenusProps({ openMenu: 'edit', isHydrating: true })),
    );
    const hydratingItems = findAll(hydratingEdit, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(hydratingItems.every((item) => item.props.disabled === true)).toBe(true);
  });

  it('renders View menu zoom items, panel toggle checkmarks, and callbacks', () => {
    const props = buildMenusProps({
      openMenu: 'view',
      layersVisible: true,
      inspectorVisible: false,
      nodeLogicOpen: true,
      animationWorkspaceOpen: true,
      codeWorkspaceOpen: false,
    });
    const tree = expandVNode(GlobalToolbarMenus(props));
    const menu = findOne(tree, (v) => v.props.role === 'menu' && v.props['aria-label'] === 'View menu');
    expect(menu).not.toBeNull();

    const items = findAll(menu, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(items).toHaveLength(9);
    expect(items.some((item) => extractText(item).includes('Motion Timeline'))).toBe(false);
    expect(items[6].props['data-testid']).toBe('view-animation-workspace-btn');

    const shortcuts = findAll(menu, (v) => v.type === 'kbd' && v.props.class === 'global-menu-shortcut');
    expect(shortcuts.map(extractText)).toEqual(['+', '−', '100%']);

    const checks = findAll(menu, (v) => v.type === 'span' && v.props.class === 'global-menu-check');
    expect(checks.map(extractText)).toEqual(['✓', '', '✓', '✓', '']);

    const callbacks = [
      props.menuActions.onZoomIn,
      props.menuActions.onZoomOut,
      props.menuActions.onZoomReset,
      props.onToggleLayersVisible,
      props.onToggleInspectorVisible,
      props.onToggleNodeLogic,
      props.onToggleAnimationWorkspace,
      props.onToggleCodeWorkspace,
      props.onResetWindowLayout,
    ];
    items.forEach((item, index) => {
      invokeClick(item);
      expect(callbacks[index]).toHaveBeenCalledTimes(1);
    });
    expect(props.onCloseMenus).toHaveBeenCalledTimes(callbacks.length);
  });

  it('renders Tools menu items, active tool checkmark, pathfinder/vector operations, and disabled states', () => {
    const props = buildMenusProps({
      openMenu: 'tools',
      menuActions: createMenuActions({ activeToolId: 'pen' }),
    });
    const tree = expandVNode(GlobalToolbarMenus(props));
    const menu = findOne(tree, (v) => v.props.role === 'menu' && v.props['aria-label'] === 'Tools menu');
    expect(menu).not.toBeNull();

    const items = findAll(menu, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(items).toHaveLength(TOOLS_MENU_ITEMS.length + 7);

    // Check active tool checkmark & shortcuts
    const checks = findAll(menu, (v) => v.type === 'span' && v.props.class === 'global-menu-check');
    expect(checks).toHaveLength(TOOLS_MENU_ITEMS.length);
    TOOLS_MENU_ITEMS.forEach((tool, idx) => {
      expect(extractText(checks[idx])).toBe(tool.id === 'pen' ? '✓' : '');
      invokeClick(items[idx]);
      expect(props.menuActions.onSelectTool).toHaveBeenLastCalledWith(tool.id);
    });

    // Combine, pathfinder ops, convert to path, rotate +90°
    const offset = TOOLS_MENU_ITEMS.length;
    expect(items[offset].props['data-testid']).toBe('tools-combine-objects-btn');
    invokeClick(items[offset]);
    expect(props.menuActions.onCombine).toHaveBeenCalledTimes(1);

    invokeClick(items[offset + 1]);
    expect(props.menuActions.onPathfinder).toHaveBeenLastCalledWith('unite');
    invokeClick(items[offset + 2]);
    expect(props.menuActions.onPathfinder).toHaveBeenLastCalledWith('subtract');
    invokeClick(items[offset + 3]);
    expect(props.menuActions.onPathfinder).toHaveBeenLastCalledWith('intersect');
    invokeClick(items[offset + 4]);
    expect(props.menuActions.onPathfinder).toHaveBeenLastCalledWith('exclude');

    invokeClick(items[offset + 5]);
    expect(props.menuActions.onConvertToPath).toHaveBeenCalledTimes(1);
    invokeClick(items[offset + 6]);
    expect(props.menuActions.onRotate90).toHaveBeenCalledTimes(1);

    // Disabled checks when pathfinder / combine / convert / selection unavailable
    const disabledTree = expandVNode(
      GlobalToolbarMenus(
        buildMenusProps({
          openMenu: 'tools',
          menuActions: createMenuActions({
            canCombine: false,
            canPathfinder: false,
            canConvertToPath: false,
            hasSelection: false,
          }),
        }),
      ),
    );
    const disabledItems = findAll(disabledTree, (v) => v.type === 'button' && v.props.role === 'menuitem');
    for (let i = 0; i < offset; i++) {
      expect(disabledItems[i].props.disabled).toBe(false);
    }
    for (let i = offset; i < disabledItems.length; i++) {
      expect(disabledItems[i].props.disabled).toBe(true);
    }
  });

  it('renders Option menu themes, rack checkmarks, disabled hydrating state, and callbacks', () => {
    const props = buildMenusProps({
      openMenu: 'option',
      menuActions: createMenuActions({
        activeThemeId: 'dark',
        themes: [
          { id: 'light', name: 'Light' },
          { id: 'dark', name: 'Dark' },
          { id: 'brand', name: 'Brand' },
        ],
      }),
      tokensRackOpen: true,
      pagesRackOpen: false,
      componentRackOpen: true,
    });
    const tree = expandVNode(GlobalToolbarMenus(props));
    const menu = findOne(tree, (v) => v.props.role === 'menu' && v.props['aria-label'] === 'Option menu');
    expect(menu).not.toBeNull();

    const sectionLabel = findOne(menu, (v) => v.props.class === 'global-menu-section-label');
    expect(extractText(sectionLabel)).toBe('Design Token Theme');

    const items = findAll(menu, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(items).toHaveLength(7);

    const checks = findAll(menu, (v) => v.type === 'span' && v.props.class === 'global-menu-check');
    expect(checks.map(extractText)).toEqual(['', '✓', '', '✓', '', '✓']);

    invokeClick(items[0]);
    expect(props.menuActions.onSelectTheme).toHaveBeenLastCalledWith('light');
    invokeClick(items[2]);
    expect(props.menuActions.onSelectTheme).toHaveBeenLastCalledWith('brand');

    invokeClick(items[3]);
    expect(props.onToggleTokensRack).toHaveBeenCalledTimes(1);
    invokeClick(items[4]);
    expect(props.onTogglePagesRack).toHaveBeenCalledTimes(1);
    invokeClick(items[5]);
    expect(props.onToggleComponentRack).toHaveBeenCalledTimes(1);
    invokeClick(items[6]);
    expect(props.onResetWindowLayout).toHaveBeenCalledTimes(1);

    // Hydrating disables theme buttons while keeping rack/layout toggles available
    const hydratingTree = expandVNode(GlobalToolbarMenus(buildMenusProps({ openMenu: 'option', isHydrating: true })));
    const hydratingItems = findAll(hydratingTree, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(hydratingItems[0].props.disabled).toBe(true);
    expect(hydratingItems[1].props.disabled).toBe(true);
    expect(hydratingItems[2].props.disabled).toBeUndefined();
  });

  it('renders Help menu shortcuts, optional diagnostics item, call order, and disabled hydrating state', () => {
    const callOrder: string[] = [];
    const onCloseMenus = vi.fn(() => callOrder.push('close'));
    const onOpenShortcutsModal = vi.fn(() => callOrder.push('shortcuts'));
    const onOpenDiagnosticsModal = vi.fn(() => callOrder.push('diagnostics'));

    const props = buildMenusProps({
      openMenu: 'help',
      onCloseMenus,
      onOpenShortcutsModal,
      onOpenDiagnosticsModal,
    });
    const tree = expandVNode(GlobalToolbarMenus(props));
    const menu = findOne(tree, (v) => v.props.role === 'menu' && v.props['aria-label'] === 'Help menu');
    expect(menu).not.toBeNull();

    const items = findAll(menu, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(items).toHaveLength(2);
    expect(extractText(items[0])).toBe('Keyboard Shortcuts?');
    expect(extractText(items[1])).toBe('Scene Profiler & Health');

    invokeClick(items[0]);
    expect(callOrder).toEqual(['shortcuts']);

    invokeClick(items[1]);
    expect(callOrder).toEqual(['shortcuts', 'close', 'diagnostics']);

    // Omitting onOpenDiagnosticsModal hides Scene Profiler & Health
    const withoutDiagnostics = expandVNode(
      GlobalToolbarMenus(buildMenusProps({ openMenu: 'help', onOpenDiagnosticsModal: undefined })),
    );
    expect(findAll(withoutDiagnostics, (v) => v.type === 'button' && v.props.role === 'menuitem')).toHaveLength(1);

    // Hydrating disables both Help menu items
    const hydratingHelp = expandVNode(
      GlobalToolbarMenus(buildMenusProps({ openMenu: 'help', isHydrating: true })),
    );
    const hydratingItems = findAll(hydratingHelp, (v) => v.type === 'button' && v.props.role === 'menuitem');
    expect(hydratingItems.every((item) => item.props.disabled === true)).toBe(true);
  });

  it('integrates seamlessly with GlobalToolbar while preserving project name, panel toggles, Utilities, and propsRef routing', () => {
    const props = buildToolbarProps({ openMenu: 'edit' });
    hookState.beginRender();
    const expandedEdit = expandVNode(GlobalToolbar(props) as VNode);

    // All 6 menu triggers present
    const triggers = findAll(
      expandedEdit,
      (v) => v.type === 'button' && String(v.props.class).includes('menu-trigger'),
    );
    expect(triggers.map(extractText)).toEqual(['File', 'Edit', 'View', 'Tools', 'Option', 'Help']);

    // Edit -> Undo routes through parent runMenuAction + propsRef
    const undoBtn = findOne(
      expandedEdit,
      (v) => v.type === 'button' && v.props.role === 'menuitem' && extractText(v).startsWith('Undo'),
    );
    invokeClick(undoBtn);
    expect(props.onCloseMenus).toHaveBeenCalledTimes(1);
    expect(props.menuActions.onUndo).toHaveBeenCalledTimes(1);

    // GlobalToolbarProjectName, GlobalToolbarPanelToggles, and Utilities remain intact
    expect(
      findOne(expandedEdit, (v) => v.type === 'button' && v.props.class === 'global-project-rename-button'),
    ).not.toBeNull();
    const panelGroups = findAll(expandedEdit, (v) => v.type === 'div' && v.props.role === 'group');
    expect(panelGroups.map((g) => g.props['aria-label'])).toEqual([
      'Racks',
      'Side panels',
      'Workspace windows',
      'Utilities',
    ]);

    // Help -> Scene Profiler & Health routes through GlobalToolbar parent
    const helpProps = buildToolbarProps({ openMenu: 'help' });
    hookState.beginRender();
    const expandedHelp = expandVNode(GlobalToolbar(helpProps) as VNode);
    const diagnosticsBtn = findOne(
      expandedHelp,
      (v) => v.type === 'button' && v.props.role === 'menuitem' && extractText(v).includes('Scene Profiler'),
    );
    invokeClick(diagnosticsBtn);
    expect(helpProps.onCloseMenus).toHaveBeenCalledTimes(1);
    expect(helpProps.onOpenDiagnosticsModal).toHaveBeenCalledTimes(1);
  });
});
