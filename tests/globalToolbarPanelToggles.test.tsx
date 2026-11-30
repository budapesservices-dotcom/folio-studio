import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RefObject, VNode } from 'preact';

const hookState = vi.hoisted(() => ({
  slots: [] as unknown[],
  cursor: 0,
  reset() {
    this.slots = [];
    this.cursor = 0;
  },
  beginRender() {
    this.cursor = 0;
  },
}));

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => {
    const idx = hookState.cursor++;
    if (!(idx in hookState.slots)) {
      hookState.slots[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    }
    const setValue = (next: unknown) => {
      hookState.slots[idx] =
        typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(hookState.slots[idx])
          : next;
    };
    return [hookState.slots[idx], setValue];
  }),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => ({ current: initial })),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import { createToolbarHintStore } from '../src/app/ToolbarHintBar';
import {
  GlobalToolbar,
  type GlobalToolbarMenuActions,
  type GlobalToolbarProps,
} from '../src/app/workspace/GlobalToolbar';
import {
  GlobalToolbarPanelToggles,
  type GlobalToolbarPanelTogglesProps,
} from '../src/app/workspace/GlobalToolbarPanelToggles';

import globalToolbarSource from '../src/app/workspace/GlobalToolbar.tsx?raw';
import panelTogglesSource from '../src/app/workspace/GlobalToolbarPanelToggles.tsx?raw';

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

function createRef<T>(): RefObject<T> {
  return { current: null };
}

function buildToggleProps(
  overrides: Partial<GlobalToolbarPanelTogglesProps> = {},
): GlobalToolbarPanelTogglesProps {
  return {
    pagesRackToggleRef: createRef<HTMLButtonElement>(),
    componentRackToggleRef: createRef<HTMLButtonElement>(),
    tokensRackToggleRef: createRef<HTMLButtonElement>(),
    pagesRackOpen: false,
    componentRackOpen: false,
    tokensRackOpen: false,
    layersVisible: false,
    inspectorVisible: false,
    canvasClosed: true,
    canvasMinimized: false,
    componentCanvasOpen: false,
    componentCanvasClosed: true,
    componentCanvasMinimized: false,
    nodeLogicOpen: false,
    nodeLogicClosed: true,
    nodeLogicMinimized: false,
    animationWorkspaceOpen: false,
    codeWorkspaceOpen: false,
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
    onUpdateToolbarHint: vi.fn(),
    ...overrides,
  };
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

function buildToolbarProps(overrides: Partial<GlobalToolbarProps> = {}): GlobalToolbarProps {
  return {
    projectName: 'Demo',
    isHydrating: false,
    openMenu: null,
    menuActions: createMenuActions(),
    menuBarRef: createRef<HTMLDivElement>(),
    projectFileInputRef: createRef<HTMLInputElement>(),
    pagesRackToggleRef: createRef<HTMLButtonElement>(),
    componentRackToggleRef: createRef<HTMLButtonElement>(),
    tokensRackToggleRef: createRef<HTMLButtonElement>(),
    projectNameEditing: false,
    projectNameDraft: 'Demo',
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
    toolbarHintStore: createToolbarHintStore(),
    onToggleMenu: vi.fn(),
    onCloseMenus: vi.fn(),
    onOpenProjectPicker: vi.fn(),
    onProjectFileSelected: vi.fn(),
    onExportCurrentProject: vi.fn(),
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

describe('GlobalToolbarPanelToggles — Phase 3A extraction', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('is strictly stateless and hook-free while preserving GlobalToolbar memoization internals', () => {
    expect(panelTogglesSource).not.toMatch(/from\s+['"]preact\/hooks['"]/);
    expect(panelTogglesSource).not.toMatch(/\buse(State|Effect|Memo|Ref|Callback|LayoutEffect)\s*\(/);
    expect(panelTogglesSource).not.toMatch(/localStorage|studioTheme/);

    expect(globalToolbarSource).toContain("import { GlobalToolbarPanelToggles } from './GlobalToolbarPanelToggles'");
    expect(globalToolbarSource).toContain('<GlobalToolbarPanelToggles');
    expect(globalToolbarSource).toContain('const GlobalToolbarInner = memo(GlobalToolbarBody);');
    expect(globalToolbarSource).toContain('function buildGlobalToolbarInnerProps(');
    expect(globalToolbarSource).toContain('export function MemoGlobalToolbar(props: GlobalToolbarProps)');
    expect(globalToolbarSource).toContain('<GlobalToolbarUtilities');
    expect(panelTogglesSource).not.toContain('aria-label="Utilities"');

    const hookCallsBefore =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    GlobalToolbarPanelToggles(buildToggleProps());

    const hookCallsAfter =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    expect(hookCallsAfter).toBe(hookCallsBefore);
  });

  it('renders the three panel groups (Racks, Side panels, Workspace windows) with dividers and excludes Utilities', () => {
    const tree = GlobalToolbarPanelToggles(buildToggleProps());
    const groups = findAll(tree, (v) => v.type === 'div' && v.props.role === 'group');
    expect(groups.map((g) => g.props['aria-label'])).toEqual([
      'Racks',
      'Side panels',
      'Workspace windows',
    ]);
    for (const group of groups) {
      expect(group.props.class).toBe('global-panel-group');
    }

    const dividers = findAll(
      tree,
      (v) => v.type === 'span' && v.props.class === 'global-panel-group-divider',
    );
    expect(dividers).toHaveLength(2);
    for (const divider of dividers) {
      expect(divider.props['aria-hidden']).toBe('true');
    }

    const buttons = findAll(tree, (v) => v.type === 'button');
    expect(buttons).toHaveLength(10);
    expect(
      buttons.some((btn) => String(btn.props.class ?? '').includes('motion-timeline-header-toggle')),
    ).toBe(false);
    expect(
      buttons.filter((btn) => btn.props['data-testid'] === 'animation-workspace-header-toggle'),
    ).toHaveLength(1);
    for (const btn of buttons) {
      expect(btn.props.type).toBe('button');
      expect(typeof btn.props['aria-label']).toBe('string');
      expect(typeof btn.props.title).toBe('string');
      expect(typeof btn.props['aria-pressed']).toBe('boolean');
    }
  });

  it('attaches all three rack refs, reflects inactive/active states accurately, and invokes all callbacks and hints', () => {
    const pagesRackToggleRef = createRef<HTMLButtonElement>();
    const componentRackToggleRef = createRef<HTMLButtonElement>();
    const tokensRackToggleRef = createRef<HTMLButtonElement>();

    const inactiveProps = buildToggleProps({
      pagesRackToggleRef,
      componentRackToggleRef,
      tokensRackToggleRef,
    });
    const inactiveTree = GlobalToolbarPanelToggles(inactiveProps);
    const inactiveButtons = findAll(inactiveTree, (v) => v.type === 'button');

    // Verify all 3 rack refs attached to exact buttons
    expect(inactiveButtons[0].ref ?? inactiveButtons[0].props.ref).toBe(pagesRackToggleRef);
    expect(inactiveButtons[1].ref ?? inactiveButtons[1].props.ref).toBe(componentRackToggleRef);
    expect(inactiveButtons[2].ref ?? inactiveButtons[2].props.ref).toBe(tokensRackToggleRef);

    // Inactive classes, titles, aria-labels, aria-pressed
    const expectedInactive = [
      { label: 'Open Pages Rack', title: 'Open Pages Rack', hint: ['PAGES RACK', 'Manage the pages in this project.'] },
      { label: 'Open Component Rack', title: 'Open Component Rack', hint: ['COMPONENT RACK', 'Browse and reuse components saved to your personal library.'] },
      { label: 'Open Design Tokens', title: 'Open Design Tokens', hint: ['DESIGN TOKENS', 'Manage semantic tokens, Light/Dark themes, and CSS custom properties.'] },
      { label: 'Show or hide Layers sidebar', title: 'Show / hide Layers sidebar', hint: ['LAYERS SIDEBAR', 'Show or hide the document Layers dock.'] },
      { label: 'Show Inspector', title: 'Show Inspector', hint: ['INSPECTOR', 'Show the properties Inspector. Selecting an object also opens it automatically.'] },
      { label: 'Open Canvas', title: 'Open Canvas', hint: ['CANVAS WINDOW', 'Open the Canvas dock.'] },
      { label: 'Open Component Canvas', title: 'Open Component Canvas', hint: ['COMPONENT CANVAS', 'Open the Component Canvas window.'] },
      { label: 'Open Node Logic', title: 'Open Node Logic', hint: ['NODE LOGIC', 'Open the Node Logic workspace.'] },
      { label: 'Open Animation Workspace', title: 'Open Animation Workspace', hint: ['ANIMATION WORKSPACE', 'Open the dedicated Component Animation workspace with stage preview and integrated Motion Timeline.'] },
      { label: 'Open Code & Preview Studio', title: 'Open Code & Preview Studio', hint: ['CODE & PREVIEW', 'Inspect compiled HTML/CSS & React TSX, sync mapped AST changes, author Custom/Extension code, and test Live Preview.'] },
    ];

    const callbackSpies = [
      inactiveProps.onTogglePagesRack,
      inactiveProps.onToggleComponentRack,
      inactiveProps.onToggleTokensRack,
      inactiveProps.onToggleLayersVisible,
      inactiveProps.onToggleInspectorVisible,
      inactiveProps.onToggleMainCanvas,
      inactiveProps.onToggleComponentCanvas,
      inactiveProps.onToggleNodeLogic,
      inactiveProps.onToggleAnimationWorkspace,
      inactiveProps.onToggleCodeWorkspace,
    ];

    inactiveButtons.forEach((btn, idx) => {
      const spec = expectedInactive[idx];
      expect(btn.props['aria-label']).toBe(spec.label);
      expect(btn.props.title).toBe(spec.title);
      expect(btn.props['aria-pressed']).toBe(false);
      expect(String(btn.props.class)).not.toContain('active');

      (btn.props.onClick as () => void)();
      expect(callbackSpies[idx]).toHaveBeenCalledTimes(1);

      (btn.props.onMouseEnter as () => void)();
      expect(inactiveProps.onUpdateToolbarHint).toHaveBeenLastCalledWith(spec.hint[0], spec.hint[1]);
    });

    // Active state check for all 10 buttons
    const activeProps = buildToggleProps({
      pagesRackOpen: true,
      componentRackOpen: true,
      tokensRackOpen: true,
      layersVisible: true,
      inspectorVisible: true,
      canvasClosed: false,
      canvasMinimized: false,
      componentCanvasOpen: true,
      componentCanvasClosed: false,
      componentCanvasMinimized: false,
      nodeLogicOpen: true,
      nodeLogicClosed: false,
      nodeLogicMinimized: false,
      animationWorkspaceOpen: true,
      codeWorkspaceOpen: true,
    });
    const activeTree = GlobalToolbarPanelToggles(activeProps);
    const activeButtons = findAll(activeTree, (v) => v.type === 'button');

    const expectedActiveLabels = [
      'Close Pages Rack',
      'Close Component Rack',
      'Close Design Tokens',
      'Show or hide Layers sidebar',
      'Hide Inspector',
      'Close Canvas',
      'Close Component Canvas',
      'Close Node Logic',
      'Close Animation Workspace',
      'Close Code & Preview Studio',
    ];

    activeButtons.forEach((btn, idx) => {
      expect(btn.props['aria-label']).toBe(expectedActiveLabels[idx]);
      expect(btn.props['aria-pressed']).toBe(true);
      expect(String(btn.props.class)).toContain('active');
    });

    // Verify conditional active hints for Inspector, Canvas, Component Canvas, Node Logic
    (activeButtons[4].props.onMouseEnter as () => void)();
    expect(activeProps.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'INSPECTOR',
      'Hide the properties Inspector. Selecting an object opens it automatically.',
    );
    (activeButtons[5].props.onMouseEnter as () => void)();
    expect(activeProps.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'CANVAS WINDOW',
      'Close the Canvas workspace.',
    );
    (activeButtons[6].props.onMouseEnter as () => void)();
    expect(activeProps.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'COMPONENT CANVAS',
      'Close the Component Canvas window.',
    );
    (activeButtons[7].props.onMouseEnter as () => void)();
    expect(activeProps.onUpdateToolbarHint).toHaveBeenLastCalledWith(
      'NODE LOGIC',
      'Close the Node Logic workspace.',
    );
  });

  it('integrates cleanly into GlobalToolbar without altering menus, Utilities, project rename, or panel toggles', () => {
    const props = buildToolbarProps({
      pagesRackOpen: true,
      animationWorkspaceOpen: true,
    });

    hookState.beginRender();
    const rawTree = GlobalToolbar(props) as VNode;
    const expanded = expandVNode(rawTree);

    const panelContainer = findOne(
      expanded,
      (v) => v.type === 'div' && v.props.class === 'global-panel-toggles',
    );
    expect(panelContainer).not.toBeNull();
    expect(panelContainer?.props['aria-label']).toBe('Workspace panels');

    // All 4 panel groups remain present inside .global-panel-toggles (3 extracted + Utilities)
    const groups = findAll(panelContainer, (v) => v.type === 'div' && v.props.role === 'group');
    expect(groups.map((g) => g.props['aria-label'])).toEqual([
      'Racks',
      'Side panels',
      'Workspace windows',
      'Utilities',
    ]);

    // All 3 dividers remain between the 4 groups
    const dividers = findAll(
      panelContainer,
      (v) => v.type === 'span' && v.props.class === 'global-panel-group-divider',
    );
    expect(dividers).toHaveLength(3);

    // Menus and project rename remain untouched
    const menuTriggers = findAll(
      expanded,
      (v) => v.type === 'button' && String(v.props.class).includes('menu-trigger'),
    );
    expect(menuTriggers).toHaveLength(6);
    expect(
      findOne(expanded, (v) => v.type === 'button' && v.props.class === 'global-project-rename-button'),
    ).not.toBeNull();

    // Clicking an extracted panel toggle inside GlobalToolbar routes through propsRef to the original callback
    const pagesBtn = findOne(
      panelContainer,
      (v) => v.type === 'button' && v.props['aria-label'] === 'Close Pages Rack',
    );
    expect(pagesBtn).not.toBeNull();
    expect(pagesBtn?.props['aria-pressed']).toBe(true);
    (pagesBtn!.props.onClick as () => void)();
    expect(props.onTogglePagesRack).toHaveBeenCalledTimes(1);

    const animationBtn = findOne(
      panelContainer,
      (v) => v.type === 'button' && v.props['aria-label'] === 'Close Animation Workspace',
    );
    expect(animationBtn).not.toBeNull();
    (animationBtn!.props.onClick as () => void)();
    expect(props.onToggleAnimationWorkspace).toHaveBeenCalledTimes(1);
    (animationBtn!.props.onMouseEnter as () => void)();
    expect(props.onUpdateToolbarHint).toHaveBeenCalledWith(
      'ANIMATION WORKSPACE',
      'Close the Component Animation workspace.',
      undefined,
    );

    // Utilities buttons remain owned by GlobalToolbar
    const themeBtn = findOne(
      panelContainer,
      (v) => v.type === 'button' && String(v.props.class).includes('studio-theme-toggle'),
    );
    expect(themeBtn).not.toBeNull();
  });
});
