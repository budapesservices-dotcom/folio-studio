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
  GlobalToolbarProjectName,
  type GlobalToolbarProjectNameProps,
} from '../src/app/workspace/GlobalToolbarProjectName';
import { StudioIcon } from '../src/app/workspace/StudioIcon';

import globalToolbarSource from '../src/app/workspace/GlobalToolbar.tsx?raw';
import projectNameSource from '../src/app/workspace/GlobalToolbarProjectName.tsx?raw';

interface InspectableVNode {
  type: unknown;
  props: Record<string, unknown>;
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

function createRef<T>(): RefObject<T> {
  return { current: null };
}

function buildProjectNameProps(
  overrides: Partial<GlobalToolbarProjectNameProps> = {},
): GlobalToolbarProjectNameProps {
  return {
    projectName: 'First canvas',
    projectNameEditing: false,
    projectNameDraft: 'First canvas',
    onStartProjectRename: vi.fn(),
    onProjectNameDraftChange: vi.fn(),
    onCommitProjectRename: vi.fn(),
    onCancelProjectRename: vi.fn(),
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
    projectName: 'First canvas',
    isHydrating: false,
    openMenu: null,
    menuActions: createMenuActions(),
    menuBarRef: createRef<HTMLDivElement>(),
    projectFileInputRef: createRef<HTMLInputElement>(),
    pagesRackToggleRef: createRef<HTMLButtonElement>(),
    componentRackToggleRef: createRef<HTMLButtonElement>(),
    tokensRackToggleRef: createRef<HTMLButtonElement>(),
    projectNameEditing: false,
    projectNameDraft: 'First canvas',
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

describe('GlobalToolbarProjectName — Phase 3B extraction', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('is strictly stateless and hook-free while keeping GlobalToolbar memoization and architecture intact', () => {
    expect(projectNameSource).not.toMatch(/from\s+['"]preact\/hooks['"]/);
    expect(projectNameSource).not.toMatch(/\buse(State|Effect|Memo|Ref|Callback|LayoutEffect)\s*\(/);

    expect(globalToolbarSource).toContain("import { GlobalToolbarProjectName } from './GlobalToolbarProjectName'");
    expect(globalToolbarSource).toContain('<GlobalToolbarProjectName');
    expect(globalToolbarSource).toContain('<GlobalToolbarPanelToggles');
    expect(globalToolbarSource).toContain('const GlobalToolbarInner = memo(GlobalToolbarBody);');
    expect(globalToolbarSource).toContain('function buildGlobalToolbarInnerProps(');
    expect(globalToolbarSource).toContain('export function MemoGlobalToolbar(props: GlobalToolbarProps)');

    const callsBefore =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    GlobalToolbarProjectName(buildProjectNameProps());
    GlobalToolbarProjectName(buildProjectNameProps({ projectNameEditing: true }));

    const callsAfter =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    expect(callsAfter).toBe(callsBefore);
  });

  it('renders project name, .flop extension, edit icon, and Rename button in normal mode and triggers onStartProjectRename on click', () => {
    const props = buildProjectNameProps({ projectName: 'Marketing Site' });
    const tree = GlobalToolbarProjectName(props) as unknown as InspectableVNode;

    expect(tree.type).toBe('div');
    expect(tree.props.class).toBe('global-project-name');
    expect(tree.props.title).toBe('Marketing Site.flop');

    const renameBtn = findOne(tree, (v) => v.type === 'button');
    expect(renameBtn).not.toBeNull();
    expect(renameBtn?.props.type).toBe('button');
    expect(renameBtn?.props.class).toBe('global-project-rename-button');
    expect(renameBtn?.props.title).toBe('Rename project');

    const labelSpan = findOne(renameBtn, (v) => v.type === 'span' && v.props.class === 'global-project-label');
    const extSpan = findOne(renameBtn, (v) => v.type === 'span' && v.props.class === 'global-project-extension');
    const editIcon = findOne(renameBtn, (v) => v.type === StudioIcon);

    expect(extractText(labelSpan)).toBe('Marketing Site');
    expect(extractText(extSpan)).toBe('.flop');
    expect(editIcon).not.toBeNull();
    expect(editIcon?.props.name).toBe('edit');

    expect(findOne(tree, (v) => v.type === 'input')).toBeNull();

    (renameBtn!.props.onClick as () => void)();
    expect(props.onStartProjectRename).toHaveBeenCalledTimes(1);
  });

  it('renders rename input with autoFocus and draft value, forwards input/blur, and preserves Enter/Escape keyboard behavior', () => {
    const props = buildProjectNameProps({
      projectName: 'Marketing Site',
      projectNameEditing: true,
      projectNameDraft: 'Marketing Site v2',
    });
    const tree = GlobalToolbarProjectName(props) as unknown as InspectableVNode;

    expect(tree.props.class).toBe('global-project-name');
    expect(tree.props.title).toBe('Marketing Site.flop');
    expect(findOne(tree, (v) => v.type === 'button')).toBeNull();

    const input = findOne(tree, (v) => v.type === 'input');
    expect(input).not.toBeNull();
    expect(input?.props.class).toBe('global-project-rename-input');
    expect(input?.props.autoFocus).toBe(true);
    expect(input?.props.value).toBe('Marketing Site v2');
    expect(input?.props['aria-label']).toBe('Project name');

    // Input change forwards value to onProjectNameDraftChange
    const onInputHandler = (input!.props.onInput ?? input!.props.oninput) as (event: {
      currentTarget: { value: string };
    }) => void;
    expect(typeof onInputHandler).toBe('function');
    onInputHandler({ currentTarget: { value: 'Landing Revamp' } });
    expect(props.onProjectNameDraftChange).toHaveBeenCalledWith('Landing Revamp');

    // Blur commits rename
    const onBlurHandler = (input!.props.onBlur ?? input!.props.onfocusout ?? input!.props.onblur) as () => void;
    expect(typeof onBlurHandler).toBe('function');
    onBlurHandler();
    expect(props.onCommitProjectRename).toHaveBeenCalledTimes(1);

    // Enter blurs the input without calling cancel
    const onKeyDownHandler = (input!.props.onKeyDown ?? input!.props.onkeydown) as (event: {
      key: string;
      currentTarget: { blur: () => void };
      preventDefault: () => void;
    }) => void;
    expect(typeof onKeyDownHandler).toBe('function');

    const blur = vi.fn();
    const enterPreventDefault = vi.fn();
    onKeyDownHandler({
      key: 'Enter',
      currentTarget: { blur },
      preventDefault: enterPreventDefault,
    });
    expect(blur).toHaveBeenCalledTimes(1);
    expect(enterPreventDefault).not.toHaveBeenCalled();
    expect(props.onCancelProjectRename).not.toHaveBeenCalled();

    // Escape calls preventDefault() then onCancelProjectRename()
    const escapeBlur = vi.fn();
    const escapePreventDefault = vi.fn();
    onKeyDownHandler({
      key: 'Escape',
      currentTarget: { blur: escapeBlur },
      preventDefault: escapePreventDefault,
    });
    expect(escapePreventDefault).toHaveBeenCalledTimes(1);
    expect(props.onCancelProjectRename).toHaveBeenCalledTimes(1);
    expect(escapeBlur).not.toHaveBeenCalled();

    // Unrelated key does not trigger blur or cancel
    const otherBlur = vi.fn();
    const otherPreventDefault = vi.fn();
    onKeyDownHandler({
      key: 'a',
      currentTarget: { blur: otherBlur },
      preventDefault: otherPreventDefault,
    });
    expect(otherBlur).not.toHaveBeenCalled();
    expect(otherPreventDefault).not.toHaveBeenCalled();
    expect(props.onCancelProjectRename).toHaveBeenCalledTimes(1);
  });

  it('integrates with GlobalToolbar while preserving menus, Phase 3A panel toggles, Utilities, and rename callbacks', () => {
    const props = buildToolbarProps({
      projectName: 'Design System',
      projectNameEditing: false,
      projectNameDraft: 'Design System',
    });

    hookState.beginRender();
    const expandedNormal = expandVNode(GlobalToolbar(props) as VNode);

    // 6 main menus intact
    const menuTriggers = findAll(
      expandedNormal,
      (v) => v.type === 'button' && String(v.props.class).includes('menu-trigger'),
    );
    expect(menuTriggers).toHaveLength(6);

    // Phase 3A panel toggles + Utilities intact
    const panelGroups = findAll(expandedNormal, (v) => v.type === 'div' && v.props.role === 'group');
    expect(panelGroups.map((g) => g.props['aria-label'])).toEqual([
      'Racks',
      'Side panels',
      'Workspace windows',
      'Utilities',
    ]);

    // Project name block works via GlobalToolbar propsRef routing
    const renameBtn = findOne(
      expandedNormal,
      (v) => v.type === 'button' && v.props.class === 'global-project-rename-button',
    );
    expect(renameBtn).not.toBeNull();
    expect(extractText(renameBtn)).toContain('Design System.flop');
    (renameBtn!.props.onClick as () => void)();
    expect(props.onStartProjectRename).toHaveBeenCalledTimes(1);

    // Re-render in editing mode through GlobalToolbar
    const editingProps = buildToolbarProps({
      projectName: 'Design System',
      projectNameEditing: true,
      projectNameDraft: 'Design System 2',
    });
    hookState.beginRender();
    const expandedEditing = expandVNode(GlobalToolbar(editingProps) as VNode);

    const renameInput = findOne(
      expandedEditing,
      (v) => v.type === 'input' && v.props.class === 'global-project-rename-input',
    );
    expect(renameInput).not.toBeNull();
    expect(renameInput?.props.value).toBe('Design System 2');
    const renameOnInput = (renameInput!.props.onInput ?? renameInput!.props.oninput) as (event: {
      currentTarget: { value: string };
    }) => void;
    renameOnInput({ currentTarget: { value: 'Design System 3' } });
    expect(editingProps.onProjectNameDraftChange).toHaveBeenCalledWith('Design System 3');
    const renameOnBlur = (renameInput!.props.onBlur ?? renameInput!.props.onfocusout ?? renameInput!.props.onblur) as () => void;
    renameOnBlur();
    expect(editingProps.onCommitProjectRename).toHaveBeenCalledTimes(1);
  });
});
