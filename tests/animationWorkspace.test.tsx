import { describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    vi.fn(),
  ]),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => ({ current: initial })),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);
import {
  createEmptyDocument,
  createInitialProject,
  createRectNode,
} from '../src/core/document/factory';
import { getActiveDocument, getActivePage } from '../src/core/document/project';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import { extractComponentAnimationsFromClips } from '../src/core/document/components';
import { DEFAULT_CANVAS_TOOL_OPTIONS } from '../src/core/tools/operationContract';
import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
} from '../src/core/document/types';
import {
  createAnimationClip,
  evaluateComponentDocumentAtTime,
} from '../src/engines/animation/evaluator';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createEditorState } from '../src/app/editorReducer';
import {
  createComponentCanvasCommandClient,
  createMainCanvasCommandClient,
} from '../src/app/mainCanvasCommandClient';
import {
  createComponentCanvasBufferProject,
  createComponentCanvasSyncAction,
} from '../src/app/componentCanvasSync';
import {
  DEFAULT_ANIMATION_TIMELINE_RATIO,
  MAX_ANIMATION_TIMELINE_RATIO,
  MIN_ANIMATION_TIMELINE_HEIGHT_PX,
  MIN_ANIMATION_TIMELINE_RATIO,
  clampAnimationTimelineRatio,
  computeAnimationSplitHeights,
  formatAnimationWorkspaceBreadcrumb,
  getComponentAnimationSummary,
  isComponentAnimationContextActive,
  resolveAnimationWorkspaceState,
  stepAnimationTimelineRatio,
} from '../src/app/workspace/animationWorkspaceModel';
import {
  AnimationWorkspaceWindow,
  type AnimationWorkspaceWindowProps,
} from '../src/app/workspace/AnimationWorkspace';
import { ComponentCanvasWindow } from '../src/app/workspace/CanvasWindows';
import { ComponentRackPanel } from '../src/app/workspace/ComponentRackPanel';
import {
  GlobalToolbarPanelToggles,
  type GlobalToolbarPanelTogglesProps,
} from '../src/app/workspace/GlobalToolbarPanelToggles';
import type { MotionPlaybackController } from '../src/app/workspace/useMotionPlayback';
import { STUDIO_KEYBOARD_SHORTCUTS } from '../src/app/keyboardShortcuts';
import appSource from '../src/app/App.tsx?raw';
import workspaceOverlaysSource from '../src/app/workspace/WorkspaceStudioOverlays.tsx?raw';
import workspaceShortcutsSource from '../src/app/workspace/useWorkspaceShortcuts.ts?raw';
import workspaceChromeActionsSource from '../src/app/workspace/useWorkspaceChromeActions.ts?raw';
import secondaryWindowsHostSource from '../src/app/workspace/WorkspaceSecondaryWindowsHost.tsx?raw';

function isVNode(value: unknown): value is VNode<Record<string, unknown>> {
  return Boolean(value && typeof value === 'object' && 'type' in value && 'props' in value);
}

function walkVNodes(
  node: unknown,
  visitor: (vnode: VNode<Record<string, unknown>>) => void,
): void {
  if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) walkVNodes(child, visitor);
    return;
  }
  if (!isVNode(node)) return;
  visitor(node);
  const children = node.props?.children;
  if (children !== undefined) {
    walkVNodes(children, visitor);
  }
}

function findByTestId(
  root: unknown,
  testId: string,
): VNode<Record<string, unknown>> | null {
  let match: VNode<Record<string, unknown>> | null = null;
  walkVNodes(root, (vnode) => {
    if (!match && vnode.props?.['data-testid'] === testId) {
      match = vnode;
    }
  });
  return match;
}

function collectText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (isVNode(node)) return collectText(node.props?.children);
  return '';
}

function makeSampleNode(id: string, name: string, x = 40, y = 40): DesignNode {
  const base = createRectNode();
  return {
    ...base,
    id,
    name,
    x,
    y,
    width: 120,
    height: 80,
    style: { ...base.style, fill: '#4c8dff' },
  };
}

function makeSampleComponent(
  id: string,
  name: string,
  nodes: DesignNode[],
  animations?: AnimationClip[],
): ComponentDefinition {
  const now = '2026-11-30T00:00:00.000Z';
  return {
    id,
    name,
    document: {
      ...createEmptyDocument(name, 360, 240),
      id: `doc-${id}`,
      nodes,
    },
    ...(animations && animations.length > 0 ? { animations } : {}),
    createdAt: now,
    updatedAt: now,
  };
}

function makeSampleClip(pageId: string, nodeId: string, name = 'Hover Bounce'): AnimationClip {
  return createAnimationClip({
    name,
    pageId,
    durationMs: 1200,
    tracks: [
      {
        id: `track-${nodeId}-x`,
        targetNodeId: nodeId,
        property: 'x',
        keyframes: [
          { id: `kf-${nodeId}-0`, timeMs: 0, value: 40, easing: 'linear' },
          { id: `kf-${nodeId}-1`, timeMs: 1000, value: 180, easing: 'linear' },
        ],
      },
    ],
  });
}

function buildMotionStub(clips: AnimationClip[]): MotionPlaybackController {
  return {
    motionOpen: false,
    isMotionSurfaceActive: true,
    autoKeyEnabled: false,
    pageClips: clips,
    activeClip: clips[0] ?? null,
    playheadMs: 0,
    isPlaying: false,
    previewActive: false,
    animatedMainDocument: createEmptyDocument('Animated', 360, 240),
    toggleMotionOpen: vi.fn(),
    toggleAutoKey: vi.fn(),
    closeMotion: vi.fn(),
    selectClip: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    exitPreview: vi.fn(),
    togglePlay: vi.fn(),
    stop: vi.fn(),
    seek: vi.fn(),
    createNewClip: vi.fn(),
    applyPreset: vi.fn(),
    deleteActiveClip: vi.fn(),
    updateClip: vi.fn(),
    updateCustomEasings: vi.fn(),
    keyframeSelectedLayers: vi.fn(),
    keyframeShapeMorph: vi.fn(),
    importShapeMorphFromComponent: vi.fn(),
    togglePropertyKeyframe: vi.fn(),
    isPropertyKeyedAtPlayhead: vi.fn(() => false),
    recordAutoKeyNodes: vi.fn(() => ({ captured: false, keepCanonicalUnchanged: false })),
  };
}

function buildAnimationWorkspaceProps(
  overrides: Partial<AnimationWorkspaceWindowProps> = {},
): AnimationWorkspaceWindowProps {
  const compProject = createInitialProject('Component Buffer');
  const compPage = getActivePage(compProject);
  const store = createCanonicalEditorStore(createEditorState(compProject));
  const commandClient = createMainCanvasCommandClient(store);

  return {
    visible: true,
    minimized: false,
    closed: false,
    floating: false,
    position: { x: 80, y: 80 },
    size: { width: 960, height: 640 },
    zIndex: 10,
    components: [],
    editingComponent: null,
    componentProject: compProject,
    componentPage: compPage,
    componentCanvasDocument: compPage.document,
    designTokens: createDefaultDesignTokens(),
    assets: [],
    selectedNodeIds: [],
    selectedComponentNodes: [],
    toolId: 'select',
    toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
    zoom: 1,
    pan: { x: 0, y: 0 },
    canUndo: false,
    canRedo: false,
    recoveryStatus: 'none',
    pendingOpenComponentName: null,
    hasPendingDeletion: false,
    showRetryCleanupButton: false,
    motion: buildMotionStub([]),
    componentCommandClient: commandClient,
    onSelectComponent: vi.fn(),
    onCreateNewComponent: vi.fn(),
    onOpenComponentRack: vi.fn(),
    onSwitchToDesign: vi.fn(),
    onSaveMaster: vi.fn(),
    onReloadRecoveredMaster: vi.fn(),
    onKeepCurrentBuffer: vi.fn(),
    onDiscardAndOpenPending: vi.fn(),
    onOpenCleanupDialog: vi.fn(),
    onUndo: vi.fn(),
    onRedo: vi.fn(),
    onZoomChange: vi.fn(),
    onResetView: vi.fn(),
    onSelectTool: vi.fn(),
    onToolOperation: vi.fn(),
    onToolOperationBatch: vi.fn(),
    onLayerDrop: vi.fn(),
    onOpenLivePreview: vi.fn(),
    onPositionChange: vi.fn(),
    onSizeChange: vi.fn(),
    onFocus: vi.fn(),
    onHoverHint: vi.fn(),
    onMinimize: vi.fn(),
    onRestore: vi.fn(),
    onToggleFloating: vi.fn(),
    onClose: vi.fn(),
    onCloseMinimized: vi.fn(),
    onNotice: vi.fn(),
    ...overrides,
  };
}

describe('animationWorkspaceModel pure logic', () => {
  it('resolves all four required Component Animation Workspace states accurately', () => {
    const nodeA = makeSampleNode('node-a', 'Card');
    const compNoAnim = makeSampleComponent('comp-1', 'Hero Card', [nodeA]);
    const clip = makeSampleClip('page-comp-1', nodeA.id, 'Slide In');
    const compWithAnim = makeSampleComponent('comp-2', 'Pulse Button', [nodeA], [clip]);

    // State A: project has no components
    const stateA = resolveAnimationWorkspaceState([], null, []);
    expect(stateA.stateKind).toBe('no-components');
    expect(stateA.canAnimate).toBe(false);

    // State B: components exist, none selected
    const stateB = resolveAnimationWorkspaceState([compNoAnim, compWithAnim], null, []);
    expect(stateB.stateKind).toBe('no-active-component');
    expect(stateB.canAnimate).toBe(false);
    expect(stateB.componentCount).toBe(2);

    // State C: active component has no animations yet
    const stateC = resolveAnimationWorkspaceState([compNoAnim], compNoAnim, []);
    expect(stateC.stateKind).toBe('active-no-animations');
    expect(stateC.canAnimate).toBe(true);
    expect(stateC.hasLayers).toBe(true);
    expect(stateC.clipCount).toBe(0);

    // State D: active component has animations
    const stateD = resolveAnimationWorkspaceState([compWithAnim], compWithAnim, [clip]);
    expect(stateD.stateKind).toBe('active-with-animations');
    expect(stateD.canAnimate).toBe(true);
    expect(stateD.clipCount).toBe(1);
  });

  it('formats breadcrumbs, clip summaries, and active animation context flags', () => {
    const node = makeSampleNode('n1', 'Icon');
    const clip = makeSampleClip('p1', node.id, 'Spin');
    const comp = makeSampleComponent('c1', 'Nav Badge', [node], [clip]);

    expect(formatAnimationWorkspaceBreadcrumb(null)).toEqual({
      scopeLabel: 'Component',
      ownerName: 'Select Component',
      workspaceLabel: 'Animation',
    });
    expect(formatAnimationWorkspaceBreadcrumb(comp)).toEqual({
      scopeLabel: 'Component',
      ownerName: 'Nav Badge',
      workspaceLabel: 'Animation',
    });

    expect(getComponentAnimationSummary(makeSampleComponent('c0', 'Empty', []))).toEqual({
      clipCount: 0,
      trackCount: 0,
      maxDurationMs: 0,
      label: 'No animations yet',
    });
    expect(getComponentAnimationSummary(comp)).toEqual({
      clipCount: 1,
      trackCount: 1,
      maxDurationMs: 1200,
      label: '1 clip · 1.2s',
    });

    expect(isComponentAnimationContextActive(false, 'c1')).toBe(false);
    expect(isComponentAnimationContextActive(true, null)).toBe(false);
    expect(isComponentAnimationContextActive(true, '')).toBe(false);
    expect(isComponentAnimationContextActive(true, 'c1')).toBe(true);
  });

  it('enforces 90:10 default Stage:Timeline split ratio, clamps resize range, and guarantees usable minimum height', () => {
    expect(DEFAULT_ANIMATION_TIMELINE_RATIO).toBe(0.1);
    expect(clampAnimationTimelineRatio(0.01)).toBe(MIN_ANIMATION_TIMELINE_RATIO);
    expect(clampAnimationTimelineRatio(0.95)).toBe(MAX_ANIMATION_TIMELINE_RATIO);
    expect(clampAnimationTimelineRatio(Number.NaN)).toBe(DEFAULT_ANIMATION_TIMELINE_RATIO);

    const expanded = stepAnimationTimelineRatio(DEFAULT_ANIMATION_TIMELINE_RATIO, 'expand');
    expect(expanded).toBeGreaterThan(DEFAULT_ANIMATION_TIMELINE_RATIO);
    const shrunk = stepAnimationTimelineRatio(expanded, 'shrink');
    expect(shrunk).toBeCloseTo(DEFAULT_ANIMATION_TIMELINE_RATIO, 4);
    expect(stepAnimationTimelineRatio(0.45, 'reset')).toBe(DEFAULT_ANIMATION_TIMELINE_RATIO);

    // Desktop workspace height (780px minus 6px splitter = 774px): 90% Stage (~697px), 10% Timeline (~77px)
    const desktopSplit = computeAnimationSplitHeights(780, DEFAULT_ANIMATION_TIMELINE_RATIO);
    expect(desktopSplit.timelineHeightPx).toBe(77);
    expect(desktopSplit.stageHeightPx).toBe(697);
    expect(desktopSplit.effectiveTimelineRatio).toBeCloseTo(0.1, 2);

    // Compact height still honors usable Timeline floor without collapsing Stage
    const compactSplit = computeAnimationSplitHeights(420, DEFAULT_ANIMATION_TIMELINE_RATIO);
    expect(compactSplit.timelineHeightPx).toBeGreaterThanOrEqual(MIN_ANIMATION_TIMELINE_HEIGHT_PX);
    expect(compactSplit.stageHeightPx).toBeGreaterThanOrEqual(160);
  });
});

describe('AnimationWorkspaceWindow states and navigation UI', () => {
  it('State A (no-components): directs user to create a Component and blocks standalone animation creation', () => {
    const onCreateNewComponent = vi.fn();
    const onOpenComponentRack = vi.fn();
    const tree = AnimationWorkspaceWindow(
      buildAnimationWorkspaceProps({
        components: [],
        editingComponent: null,
        onCreateNewComponent,
        onOpenComponentRack,
      }),
    );

    expect(findByTestId(tree, 'animation-empty-no-components')).not.toBeNull();
    expect(findByTestId(tree, 'animation-workspace-timeline')).toBeNull();
    expect(findByTestId(tree, 'animation-empty-create-clip-btn')).toBeNull();

    const createBtn = findByTestId(tree, 'animation-create-component-btn');
    expect(createBtn).not.toBeNull();
    (createBtn!.props.onClick as () => void)();
    expect(onCreateNewComponent).toHaveBeenCalledTimes(1);

    const rackBtn = findByTestId(tree, 'animation-open-rack-empty-btn');
    expect(rackBtn).not.toBeNull();
    (rackBtn!.props.onClick as () => void)();
    expect(onOpenComponentRack).toHaveBeenCalledTimes(1);
  });

  it('State B (no-active-component): renders Component picker list and opens selected Component into Animation', () => {
    const compA = makeSampleComponent('comp-a', 'Button Primary', [makeSampleNode('na', 'Bg')]);
    const compB = makeSampleComponent(
      'comp-b',
      'Toast Banner',
      [makeSampleNode('nb', 'Surface')],
      [makeSampleClip('p-b', 'nb', 'Slide Up')],
    );
    const onSelectComponent = vi.fn();

    const tree = AnimationWorkspaceWindow(
      buildAnimationWorkspaceProps({
        components: [compA, compB],
        editingComponent: null,
        onSelectComponent,
      }),
    );

    expect(findByTestId(tree, 'animation-empty-select-component')).not.toBeNull();
    expect(findByTestId(tree, 'animation-workspace-timeline')).toBeNull();

    const cardB = findByTestId(tree, 'animation-pick-component-comp-b');
    expect(cardB).not.toBeNull();
    expect(collectText(cardB)).toContain('Toast Banner');
    expect(collectText(cardB)).toContain('1 clip');

    (cardB!.props.onClick as () => void)();
    expect(onSelectComponent).toHaveBeenCalledWith(compB);
  });

  it('State C (active-no-animations): shows stage, non-blocking callout banner, create/preset actions, and timeline', () => {
    const node = makeSampleNode('node-1', 'Pill');
    const comp = makeSampleComponent('comp-1', 'CTA Pill', [node]);
    const bufferProject = createComponentCanvasBufferProject(comp);
    const motion = buildMotionStub([]);

    const tree = AnimationWorkspaceWindow(
      buildAnimationWorkspaceProps({
        components: [comp],
        editingComponent: comp,
        componentProject: bufferProject,
        componentPage: getActivePage(bufferProject),
        componentCanvasDocument: getActiveDocument(bufferProject),
        motion,
      }),
    );

    const body = findByTestId(tree, 'animation-workspace-body');
    expect(body?.props['data-animation-state']).toBe('active-no-animations');
    expect(findByTestId(tree, 'animation-no-clips-banner')).not.toBeNull();
    expect(findByTestId(tree, 'animation-workspace-timeline')).not.toBeNull();

    const createClipBtn = findByTestId(tree, 'animation-empty-create-clip-btn');
    expect(createClipBtn).not.toBeNull();
    (createClipBtn!.props.onClick as () => void)();
    expect(motion.createNewClip).toHaveBeenCalledTimes(1);

    const presetBtn = findByTestId(tree, 'animation-empty-preset-btn');
    expect(presetBtn).not.toBeNull();
    (presetBtn!.props.onClick as () => void)();
    expect(motion.applyPreset).toHaveBeenCalledWith('hero-entrance');
  });

  it('State D (active-with-animations): hides empty banner, shows Design <-> Animation switch & Component Switcher', () => {
    const nodeA = makeSampleNode('node-a', 'Badge');
    const clipA = makeSampleClip('page-a', nodeA.id, 'Pop In');
    const compA = makeSampleComponent('comp-a', 'Badge', [nodeA], [clipA]);
    const compB = makeSampleComponent('comp-b', 'Avatar', [makeSampleNode('node-b', 'Ring')]);
    const bufferProject = createComponentCanvasBufferProject(compA);
    const motion = buildMotionStub(bufferProject.animations ?? []);
    const onSwitchToDesign = vi.fn();
    const onSelectComponent = vi.fn();

    const tree = AnimationWorkspaceWindow(
      buildAnimationWorkspaceProps({
        components: [compA, compB],
        editingComponent: compA,
        componentProject: bufferProject,
        componentPage: getActivePage(bufferProject),
        componentCanvasDocument: getActiveDocument(bufferProject),
        motion,
        onSwitchToDesign,
        onSelectComponent,
      }),
    );

    const body = findByTestId(tree, 'animation-workspace-body');
    expect(body?.props['data-animation-state']).toBe('active-with-animations');
    expect(findByTestId(tree, 'animation-no-clips-banner')).toBeNull();
    expect(findByTestId(tree, 'animation-workspace-timeline')).not.toBeNull();

    const breadcrumb = findByTestId(tree, 'animation-workspace-breadcrumb');
    const breadcrumbText = collectText(breadcrumb);
    expect(breadcrumbText).toContain('Component');
    expect(breadcrumbText).toContain('Badge');
    expect(breadcrumbText).toContain('Animation');

    const designBtn = findByTestId(tree, 'switch-to-component-design-btn');
    expect(designBtn).not.toBeNull();
    (designBtn!.props.onClick as () => void)();
    expect(onSwitchToDesign).toHaveBeenCalledTimes(1);

    const switcher = findByTestId(tree, 'animation-component-switcher');
    expect(switcher).not.toBeNull();
    (switcher!.props.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'comp-b' },
    });
    expect(onSelectComponent).toHaveBeenCalledWith(compB);

    // Unified 90:10 split + resizable splitter handle
    const split = findByTestId(tree, 'animation-workspace-active');
    expect(split?.props['data-timeline-ratio']).toBe('0.10');
    const timelineSection = findByTestId(tree, 'animation-workspace-timeline');
    expect((timelineSection?.props.style as { flex?: string } | undefined)?.flex).toBe('0 0 10%');

    const resizer = findByTestId(tree, 'animation-split-resizer');
    expect(resizer).not.toBeNull();
    expect(resizer?.props.role).toBe('separator');
    expect(resizer?.props['aria-orientation']).toBe('horizontal');
    expect(resizer?.props['aria-valuenow']).toBe(10);
  });

  it('exposes Design <-> Animation switch in ComponentCanvasWindow, Animate button in ComponentRackPanel, and Animation button in GlobalToolbarPanelToggles', () => {
    const node = makeSampleNode('n1', 'Box');
    const clip = makeSampleClip('p1', node.id, 'Fade');
    const comp = makeSampleComponent('comp-nav', 'Card Master', [node], [clip]);
    const onOpenAnimationWorkspace = vi.fn();

    const canvasTree = ComponentCanvasWindow({
      visible: true,
      minimized: false,
      closed: false,
      floating: false,
      locked: false,
      position: { x: 0, y: 0 },
      size: { width: 800, height: 600 },
      zIndex: 10,
      document: comp.document,
      components: [comp],
      designTokens: createDefaultDesignTokens(),
      editingComponent: comp,
      animationClipCount: 1,
      onOpenAnimationWorkspace,
      selectedNodeIds: [],
      selectedComponentNodes: [],
      toolId: 'select',
      toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
      zoom: 1,
      pan: { x: 0, y: 0 },
      canUndo: false,
      canRedo: false,
      recoveryStatus: 'none',
      pendingOpenComponentName: null,
      hasPendingDeletion: false,
      showRetryCleanupButton: false,
      onPositionChange: vi.fn(),
      onSizeChange: vi.fn(),
      onFocus: vi.fn(),
      onFocusMinimized: vi.fn(),
      onHoverHint: vi.fn(),
      onReloadRecoveredMaster: vi.fn(),
      onKeepCurrentBuffer: vi.fn(),
      onDiscardAndOpenPending: vi.fn(),
      onOpenCleanupDialog: vi.fn(),
      onSaveMaster: vi.fn(),
      onSaveSelectionAsNew: vi.fn(),
      onAlign: vi.fn(),
      onDistribute: vi.fn(),
      onUndo: vi.fn(),
      onRedo: vi.fn(),
      onZoomChange: vi.fn(),
      onMinimize: vi.fn(),
      onRestore: vi.fn(),
      onToggleFloating: vi.fn(),
      onToggleLocked: vi.fn(),
      onClose: vi.fn(),
      onCloseMinimized: vi.fn(),
      onChangeToolOptions: vi.fn(),
      onPathfinder: vi.fn(),
      onConvertToPath: vi.fn(),
      onFlip: vi.fn(),
      onRotate90: vi.fn(),
      onSimplifyPath: vi.fn(),
      onTogglePathClosed: vi.fn(),
      onSelectTool: vi.fn(),
      onToolOperation: vi.fn(),
      onToolOperationBatch: vi.fn(),
      onLayerDrop: vi.fn(),
    });

    const toAnimBtn = findByTestId(canvasTree, 'component-switch-animation-btn');
    expect(toAnimBtn).not.toBeNull();
    expect(collectText(toAnimBtn)).toContain('Animation');
    expect(collectText(toAnimBtn)).toContain('1');
    (toAnimBtn!.props.onClick as () => void)();
    expect(onOpenAnimationWorkspace).toHaveBeenCalledTimes(1);

    const onAnimateComponent = vi.fn();
    const rackTree = ComponentRackPanel({
      panelRef: { current: null },
      open: true,
      components: [comp],
      designTokens: createDefaultDesignTokens(),
      searchQuery: '',
      canSaveSelection: false,
      renamingComponentId: null,
      componentNameDraft: '',
      onSearchChange: vi.fn(),
      onCreateNewMaster: vi.fn(),
      onSaveSelection: vi.fn(),
      onClose: vi.fn(),
      onInsertComponent: vi.fn(),
      onEditMaster: vi.fn(),
      onAnimateComponent,
      onStartRename: vi.fn(),
      onRenameDraftChange: vi.fn(),
      onCommitRename: vi.fn(),
      onCancelRename: vi.fn(),
      onDuplicateComponent: vi.fn(),
      onDeleteComponent: vi.fn(),
    });

    const rackAnimBtn = findByTestId(rackTree, 'component-rack-animate-comp-nav');
    expect(rackAnimBtn).not.toBeNull();
    (rackAnimBtn!.props.onClick as () => void)();
    expect(onAnimateComponent).toHaveBeenCalledWith(comp);

    const onToggleAnimationWorkspace = vi.fn();
    const toggleProps: GlobalToolbarPanelTogglesProps = {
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
      animationWorkspaceOpen: true,
      codeWorkspaceOpen: false,
      pagesRackToggleRef: { current: null },
      componentRackToggleRef: { current: null },
      tokensRackToggleRef: { current: null },
      onTogglePagesRack: vi.fn(),
      onToggleComponentRack: vi.fn(),
      onToggleTokensRack: vi.fn(),
      onToggleLayersVisible: vi.fn(),
      onToggleInspectorVisible: vi.fn(),
      onToggleMainCanvas: vi.fn(),
      onToggleComponentCanvas: vi.fn(),
      onToggleNodeLogic: vi.fn(),
      onToggleAnimationWorkspace,
      onToggleCodeWorkspace: vi.fn(),
      onUpdateToolbarHint: vi.fn(),
    };
    const togglesTree = GlobalToolbarPanelToggles(toggleProps);
    const animToggleBtn = findByTestId(togglesTree, 'animation-workspace-header-toggle');
    expect(animToggleBtn).not.toBeNull();
    expect(animToggleBtn!.props['aria-pressed']).toBe(true);
    (animToggleBtn!.props.onClick as () => void)();
    expect(onToggleAnimationWorkspace).toHaveBeenCalledTimes(1);

    // Legacy global Motion Timeline toggle button must no longer exist
    let foundLegacyMotionBtn = false;
    walkVNodes(togglesTree, (vnode) => {
      if (String(vnode.props?.class ?? '').includes('motion-timeline-header-toggle')) {
        foundLegacyMotionBtn = true;
      }
    });
    expect(foundLegacyMotionBtn).toBe(false);
  });

  it('removes legacy global Motion Timeline dock and .has-motion-timeline layout across App, Overlays, and CSS', async () => {
    const fsSpec = 'node:fs/promises';
    const { readFile } = (await import(/* @vite-ignore */ fsSpec)) as {
      readFile: (path: URL, encoding: 'utf8') => Promise<string>;
    };
    const readCssWithImports = async (entryUrl: URL): Promise<string> => {
      const entrySource = await readFile(entryUrl, 'utf8');
      const importMatches = [...entrySource.matchAll(/^@import\s+['"](\.[^'"]+)['"]\s*;/gm)];
      const partialSources = await Promise.all(
        importMatches.map((match) => readFile(new URL(match[1]!, entryUrl), 'utf8')),
      );
      return [entrySource, ...partialSources].join('\n');
    };
    const [studioThemeSource, globalCssSource] = await Promise.all([
      readCssWithImports(new URL('../src/styles/studioTheme.css', import.meta.url)),
      readCssWithImports(new URL('../src/styles/global.css', import.meta.url)),
    ]);

    expect(workspaceOverlaysSource).not.toContain('LazyMotionTimelinePanel');
    expect(workspaceOverlaysSource).not.toContain('MotionTimelinePanel');
    expect(appSource).not.toContain('has-motion-timeline');
    expect(appSource).not.toContain('onToggleMotionTimeline');
    expect(globalCssSource).not.toContain('.has-motion-timeline');
    expect(studioThemeSource).not.toContain('min-height: 260px');
    expect(studioThemeSource).toContain('.animation-split-resizer');
  });
});

describe('Component Animation single-source-of-truth persistence & isolation', () => {
  it('saves, restores, and isolates animations per Component without affecting other Components or Main Page', () => {
    const project = createInitialProject('Animation Workspace Persistence');
    const mainPage = getActivePage(project);
    const mainDocBefore = structuredClone(mainPage.document);

    // Add a legacy page-level animation to ensure full backward compatibility
    const mainNode = mainPage.document.nodes[0]!;
    const legacyPageClip = makeSampleClip(mainPage.id, mainNode.id, 'Main Page Intro');
    project.animations = [legacyPageClip];

    const compANode = makeSampleNode('comp-a-rect', 'Card A', 20, 20);
    const compBNode = makeSampleNode('comp-b-rect', 'Card B', 30, 30);
    const compA = makeSampleComponent('comp-a', 'Component A', [compANode]);
    const compB = makeSampleComponent('comp-b', 'Component B', [compBNode]);

    const mainStore = createCanonicalEditorStore(createEditorState(project));
    const mainClient = createMainCanvasCommandClient(mainStore);

    expect(mainClient.createComponent(compA).status).toBe('applied');
    expect(mainClient.createComponent(compB).status).toBe('applied');

    // Open Component A in Animation buffer and add an animation clip
    const masterA0 = mainStore.getSnapshot().editorState.project.components.find(
      (c) => c.id === compA.id,
    )!;
    const bufferA = createComponentCanvasBufferProject(masterA0);
    const bufferAPage = getActivePage(bufferA);
    const compAClip = makeSampleClip(bufferAPage.id, compANode.id, 'Component A Slide');
    const updatedBufferA = {
      ...bufferA,
      animations: [compAClip],
    };

    // Sync via Native Command Engine (component.sync-document)
    const syncActionA = createComponentCanvasSyncAction(
      masterA0,
      getActiveDocument(updatedBufferA),
      undefined,
      updatedBufferA.animations,
    );
    expect(syncActionA).not.toBeNull();
    expect(
      mainClient.syncComponentDocument(syncActionA!, 'Sync Component A animations').status,
    ).toBe('applied');

    // Verify persistence on Component A and zero leakage to Component B or Main Page
    const persistedProject = mainStore.getSnapshot().editorState.project;
    const persistedA = persistedProject.components.find((c) => c.id === compA.id)!;
    const persistedB = persistedProject.components.find((c) => c.id === compB.id)!;

    expect(persistedA.animations).toHaveLength(1);
    expect(persistedA.animations![0]!.name).toBe('Component A Slide');
    expect(persistedA.document.nodes).toHaveLength(1);
    expect(persistedA.document.nodes[0]!.id).toBe(compANode.id);

    expect(persistedB.animations ?? []).toHaveLength(0);
    expect(persistedProject.animations).toHaveLength(1);
    expect(persistedProject.animations![0]!.name).toBe('Main Page Intro');
    expect(getActiveDocument(persistedProject)).toEqual(mainDocBefore);

    // Reopen Component A: restores persisted animations cleanly
    const reopenedBufferA = createComponentCanvasBufferProject(persistedA);
    expect(reopenedBufferA.animations).toHaveLength(1);
    expect(reopenedBufferA.animations![0]!.name).toBe('Component A Slide');

    // Evaluate animated pose on Component A at t = 500ms: transforms only Component A's stage document
    const animatedDocA = evaluateComponentDocumentAtTime(
      persistedA.document,
      persistedA.animations,
      500,
    );
    const movedNodeA = animatedDocA.nodes.find((n) => n.id === compANode.id)!;
    expect(movedNodeA.x).toBeGreaterThan(40);
    expect(movedNodeA.x).toBeLessThan(180);

    // Main page document remains completely untouched
    expect(getActiveDocument(mainStore.getSnapshot().editorState.project)).toEqual(mainDocBefore);

    // Switching to Component B loads an empty animation buffer (strict isolation)
    const bufferB = createComponentCanvasBufferProject(persistedB);
    expect(bufferB.animations ?? []).toHaveLength(0);
  });

  it('preserves extractComponentAnimationsFromClips when saving selected animated layers as a Component', () => {
    const project = createInitialProject('Extract Component Animations');
    const page = getActivePage(project);
    const node = page.document.nodes[0]!;
    const pageClip = makeSampleClip(page.id, node.id, 'Hero Entrance');

    const extracted = extractComponentAnimationsFromClips(
      [pageClip],
      page.id,
      page.document.nodes,
      new Set([node.id]),
    );
    expect(extracted).toHaveLength(1);
    expect(extracted[0]!.tracks).toHaveLength(1);
    expect(extracted[0]!.tracks[0]!.targetNodeId).toBe(node.id);
  });

  it('shares the exact same live Component buffer across Design and Animation without losing unsaved edits', () => {
    const node = makeSampleNode('shared-rect', 'Shared Card', 24, 24);
    const comp = makeSampleComponent('comp-shared', 'Shared Card', [node]);
    const sharedBufferProject = createComponentCanvasBufferProject(comp);
    const sharedStore = createCanonicalEditorStore(createEditorState(sharedBufferProject), {
      workspace: 'component',
    });
    const sharedClient = createComponentCanvasCommandClient(sharedStore);

    // Unsaved visual edit performed while in Component Design
    expect(
      sharedClient.transformNodes([{ ...node, x: 96, y: 64, width: 150, height: 90 }], 'Move Shared Card').status,
    ).toBe('applied');

    // Switching to Animation reads the exact same sharedStore document — unsaved edit is immediately visible
    const docInAnimation = getActiveDocument(sharedStore.getSnapshot().editorState.project);
    const editedNodeInAnimation = docInAnimation.nodes.find((n) => n.id === node.id)!;
    expect(editedNodeInAnimation.x).toBe(96);
    expect(editedNodeInAnimation.y).toBe(64);
    expect(editedNodeInAnimation.width).toBe(150);

    // Adding an animation clip on the shared buffer and switching back to Design preserves both edits
    const pageInAnimation = getActivePage(sharedStore.getSnapshot().editorState.project);
    const clip = makeSampleClip(pageInAnimation.id, node.id, 'Shared Hover');
    expect(sharedClient.createAnimationClip(clip, 'Create Shared Hover clip').status).toBe('applied');

    const snapshotBackInDesign = sharedStore.getSnapshot().editorState.project;
    expect(getActiveDocument(snapshotBackInDesign).nodes.find((n) => n.id === node.id)!.x).toBe(96);
    expect(snapshotBackInDesign.animations).toHaveLength(1);
    expect(snapshotBackInDesign.animations![0]!.name).toBe('Shared Hover');

    // Syncing back to ComponentDefinition persists both the Design edit and Animation clip together
    const syncAction = createComponentCanvasSyncAction(
      comp,
      getActiveDocument(snapshotBackInDesign),
      undefined,
      snapshotBackInDesign.animations,
    );
    expect(syncAction).not.toBeNull();
    expect(syncAction!.document.nodes.find((n) => n.id === node.id)!.x).toBe(96);
    expect(syncAction!.animations).toHaveLength(1);
    expect(syncAction!.animations![0]!.name).toBe('Shared Hover');
  });

  it('reflects unsaved live buffer layers and clips immediately in Animation Workspace and Design switch badge', () => {
    // Master starts saved with 0 layers and 0 animations
    const emptyMaster = makeSampleComponent('comp-live-sync', 'Live Badge', []);
    const liveNode = makeSampleNode('unsaved-pill', 'Unsaved Shape', 40, 30);
    const liveDoc = { ...emptyMaster.document, nodes: [liveNode] };

    // resolveAnimationWorkspaceState uses liveLayerCount when supplied
    const vmWithUnsaved = resolveAnimationWorkspaceState([emptyMaster], emptyMaster, [], liveDoc.nodes.length);
    expect(vmWithUnsaved.layerCount).toBe(1);
    expect(vmWithUnsaved.hasLayers).toBe(true);
    expect(vmWithUnsaved.stateKind).toBe('active-no-animations');

    // AnimationWorkspaceWindow renders live unsaved layer count & enables Entrance Preset
    const baseProps = buildAnimationWorkspaceProps({
      components: [emptyMaster],
      editingComponent: emptyMaster,
      componentCanvasDocument: liveDoc,
      motion: buildMotionStub([]),
    });
    const tree = AnimationWorkspaceWindow(baseProps);
    const stage = findByTestId(tree, 'animation-workspace-stage');
    expect(collectText(stage)).toContain('1 layer');
    expect(findByTestId(tree, 'animation-empty-preset-btn')).not.toBeNull();
    expect(findByTestId(tree, 'animation-stage-go-design-btn')).toBeNull();

    // When an unsaved clip is added in Animation, switcher dropdown reflects live clip count
    const unsavedClip = makeSampleClip(baseProps.componentPage.id, liveNode.id, 'Unsaved Pulse');
    const treeWithClip = AnimationWorkspaceWindow(
      buildAnimationWorkspaceProps({
        components: [emptyMaster],
        editingComponent: emptyMaster,
        componentCanvasDocument: liveDoc,
        motion: buildMotionStub([unsavedClip]),
      }),
    );
    const switcher = findByTestId(treeWithClip, 'animation-component-switcher');
    expect(collectText(switcher)).toContain('Live Badge (1 clip)');

    // ComponentCanvasWindow receives live buffer clip count via WorkspaceSecondaryWindowsHost
    expect(secondaryWindowsHostSource).toContain('componentProject.animations?.length ?? 0');
  });

  it('routes Alt+5 shortcut to Animation Workspace across key/code handlers and shortcut catalog', () => {
    expect(workspaceShortcutsSource).toContain("'5': 'motion'");
    expect(workspaceShortcutsSource).toContain("Digit5: 'motion'");
    expect(workspaceChromeActionsSource).toContain("} else if (panel === 'motion') {");
    expect(workspaceChromeActionsSource).toContain('toggleAnimationWorkspace();');
    expect(workspaceChromeActionsSource).not.toContain('toggleMotionTimeline');

    const panelToggleShortcut = STUDIO_KEYBOARD_SHORTCUTS.find((entry) => entry.id === 'global-panel-toggles');
    expect(panelToggleShortcut).toBeDefined();
    expect(panelToggleShortcut!.action).toContain('Animation');
    expect(panelToggleShortcut!.description).toContain('Alt+5 toggles Animation Workspace');
  });
});
