import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookState = vi.hoisted(() => {
  const buckets = new Map<
    string,
    { slots: unknown[]; refs: Array<{ current: unknown }>; cursor: number; refCursor: number }
  >();
  let activeScope = 'root';

  const getBucket = (scope: string) => {
    let bucket = buckets.get(scope);
    if (!bucket) {
      bucket = { slots: [], refs: [], cursor: 0, refCursor: 0 };
      buckets.set(scope, bucket);
    }
    return bucket;
  };

  return {
    getCurrentBucket() {
      return getBucket(activeScope);
    },
    reset() {
      buckets.clear();
      activeScope = 'root';
    },
    beginRender() {
      for (const bucket of buckets.values()) {
        bucket.cursor = 0;
        bucket.refCursor = 0;
      }
      activeScope = 'root';
    },
    withScope<T>(scopeKey: string, render: () => T): T {
      const prev = activeScope;
      activeScope = scopeKey;
      const bucket = getBucket(scopeKey);
      bucket.cursor = 0;
      bucket.refCursor = 0;
      try {
        return render();
      } finally {
        activeScope = prev;
      }
    },
  };
});

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => {
    const bucket = hookState.getCurrentBucket();
    const idx = bucket.cursor++;
    if (!(idx in bucket.slots)) {
      bucket.slots[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    }
    const setValue = (next: unknown) => {
      bucket.slots[idx] =
        typeof next === 'function'
          ? (next as (prev: unknown) => unknown)(bucket.slots[idx])
          : next;
    };
    return [bucket.slots[idx], setValue];
  }),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => {
    const bucket = hookState.getCurrentBucket();
    const idx = bucket.refCursor++;
    if (!(idx in bucket.refs)) {
      bucket.refs[idx] = { current: initial };
    }
    return bucket.refs[idx];
  }),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import {
  MotionTimelineView,
  type MotionTimelineInspectorState,
  type MotionTimelineViewProps,
} from '../src/app/workspace/MotionTimelineView';
import {
  MotionTimelinePanel,
  type MotionTimelinePanelProps,
} from '../src/app/workspace/MotionTimelinePanel';
import { createInitialProject, createRectNode, createTextNode } from '../src/core/document/factory';
import { extractMorphSnapshotFromNode } from '../src/core/document/pathMorph';
import type {
  AnimationClip,
  AnimationTrack,
  ComponentDefinition,
  DesignNode,
  FolioPage,
  MotionPathBinding,
  MotionPathShapeKeyframe,
} from '../src/core/document/types';
import {
  MOTION_PRESETS,
  createAnimationClip,
  groupClipTracksByNode,
} from '../src/engines/animation';
import timelineViewSource from '../src/app/workspace/MotionTimelineView.tsx?raw';
import timelinePanelSource from '../src/app/workspace/MotionTimelinePanel.tsx?raw';
import {
  expandPreactVNode,
  isPreactPortalVNode,
  type VNodeLike,
} from './helpers/preactPortalHarness';

function expandVNode(node: unknown, skipComponents?: ReadonlySet<unknown>): unknown {
  return expandPreactVNode(node, { skipComponents, hooks: hookState });
}

function findAll(node: unknown, predicate: (vnode: VNodeLike) => boolean, out: VNodeLike[] = []): VNodeLike[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, out);
    return out;
  }
  const vnode = node as VNodeLike;
  if (predicate(vnode)) out.push(vnode);
  if (vnode.props && 'children' in vnode.props) {
    findAll(vnode.props.children, predicate, out);
  }
  return out;
}

function findOne(node: unknown, predicate: (vnode: VNodeLike) => boolean): VNodeLike | null {
  return findAll(node, predicate)[0] ?? null;
}

function findByTestId(node: unknown, testId: string): VNodeLike | null {
  return findOne(node, (vnode) => vnode.props?.['data-testid'] === testId);
}

function hasClass(vnode: VNodeLike | null, cls: string): boolean {
  if (!vnode) return false;
  const raw = String(vnode.props?.class ?? vnode.props?.className ?? '');
  return raw.split(/\s+/).includes(cls);
}

function collectText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(collectText).join('');
  const vnode = node as VNodeLike;
  if (vnode.props && 'children' in vnode.props) {
    return collectText(vnode.props.children);
  }
  return '';
}

function invokeHandler(vnode: VNodeLike | null, propName: string, event?: unknown): void {
  expect(vnode).not.toBeNull();
  const props = vnode?.props ?? {};
  const candidates = [propName, propName.toLowerCase()];
  if (propName === 'onChange') candidates.push('onInput', 'oninput');
  if (propName === 'onFocus') candidates.push('onFocusIn', 'onfocusin');
  const handler = candidates.map((key) => props[key]).find((val) => typeof val === 'function');
  expect(typeof handler).toBe('function');
  (handler as (ev?: unknown) => void)(event);
}

function makeFixture() {
  const project = createInitialProject('Motion Timeline View Test');
  const basePage = project.pages[0];
  const heroNode: DesignNode = {
    ...createRectNode(0),
    id: 'node-hero',
    name: 'Hero Card',
    x: 80,
    y: 90,
    width: 180,
    height: 120,
    rotation: 0,
    opacity: 1,
  };
  const labelNode: DesignNode = {
    ...createTextNode(1),
    id: 'node-label',
    name: 'Title Text',
    x: 40,
    y: 20,
  };

  const opacityTrack: AnimationTrack = {
    id: 'track-opacity',
    targetNodeId: heroNode.id,
    property: 'opacity',
    keyframes: [
      { id: 'kf-op-0', timeMs: 0, value: 0.2, easing: 'linear' },
      { id: 'kf-op-600', timeMs: 600, value: 1, easing: 'ease-out' },
    ],
  };

  const fillTrack: AnimationTrack = {
    id: 'track-fill',
    targetNodeId: heroNode.id,
    property: 'fill',
    keyframes: [
      { id: 'kf-fill-0', timeMs: 0, value: '#3366ff', easing: 'linear' },
      { id: 'kf-fill-600', timeMs: 600, value: '#ff5500', easing: 'ease-in-out' },
    ],
  };

  const morphSnap = extractMorphSnapshotFromNode(heroNode) ?? '';
  const morphTrack: AnimationTrack = {
    id: 'track-morph',
    targetNodeId: heroNode.id,
    property: 'pathMorph',
    keyframes: [
      { id: 'kf-morph-0', timeMs: 0, value: morphSnap, easing: 'ease-in-out' },
      { id: 'kf-morph-600', timeMs: 600, value: morphSnap, easing: 'ease-in-out' },
    ],
  };

  const pathShapeKfs: MotionPathShapeKeyframe[] = [
    {
      id: 'pkf-0',
      timeMs: 0,
      easing: 'linear',
      points: [
        { id: 'pt-0', x: 0, y: 0, pointType: 'corner' },
        { id: 'pt-1', x: 100, y: 40, pointType: 'corner' },
      ],
    },
    {
      id: 'pkf-600',
      timeMs: 600,
      easing: 'ease-in-out',
      points: [
        { id: 'pt-0', x: 0, y: 20, pointType: 'corner' },
        { id: 'pt-1', x: 150, y: 90, pointType: 'corner' },
      ],
    },
  ];

  const motionPath: MotionPathBinding = {
    id: 'mp-hero',
    targetNodeId: heroNode.id,
    points: pathShapeKfs[0].points,
    closed: false,
    autoOrient: false,
    reverse: false,
    startPct: 0,
    endPct: 100,
    offsetPx: 0,
    constantSpeed: true,
    loopMode: 'none',
    pathKeyframes: pathShapeKfs,
  };

  const clip: AnimationClip = {
    ...createAnimationClip({
      id: 'clip-1',
      pageId: basePage.id,
      name: 'Hero Entrance',
      durationMs: 1200,
    }),
    loop: true,
    autoplay: true,
    tracks: [opacityTrack, fillTrack, morphTrack],
    motionPaths: [motionPath],
  };

  const page: FolioPage = {
    ...basePage,
    name: 'Home',
    document: {
      ...basePage.document,
      nodes: [heroNode, labelNode],
    },
  };

  const vectorComponent: ComponentDefinition = {
    id: 'comp-badge',
    name: 'Badge Shape',
    scope: 'global',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    document: {
      ...basePage.document,
      id: 'doc-comp-badge',
      name: 'Badge Shape',
      nodes: [{ ...createRectNode(0), id: 'comp-rect', name: 'Badge Rect' }],
    },
  };

  const nodeById = new Map<string, DesignNode>([
    [heroNode.id, heroNode],
    [labelNode.id, labelNode],
  ]);

  return {
    page,
    heroNode,
    labelNode,
    clip,
    opacityTrack,
    fillTrack,
    morphTrack,
    motionPath,
    pathShapeKfs,
    vectorComponent,
    nodeById,
    groupedLayers: groupClipTracksByNode(clip),
  };
}

function buildViewProps(overrides: {
  dock?: Partial<MotionTimelineViewProps['dock']>;
  header?: Partial<MotionTimelineViewProps['header']>;
  pathStudio?: Partial<MotionTimelineViewProps['pathStudio']>;
  addTrack?: Partial<MotionTimelineViewProps['addTrack']>;
  ruler?: Partial<MotionTimelineViewProps['ruler']>;
  trackLanes?: Partial<MotionTimelineViewProps['trackLanes']>;
  inspector?: Partial<MotionTimelineViewProps['inspector']>;
  graphEditor?: MotionTimelineViewProps['graphEditor'];
  contextMenu?: Partial<MotionTimelineViewProps['contextMenu']>;
} = {}): {
  props: MotionTimelineViewProps;
  fixture: ReturnType<typeof makeFixture>;
} {
  const fixture = makeFixture();
  const props: MotionTimelineViewProps = {
    dock: {
      pathStudioOpen: false,
      onKeyDown: vi.fn(),
      onFocusStudio: vi.fn(),
      onContextMenu: vi.fn(),
      ...overrides.dock,
    },
    header: {
      workspaceScope: 'main',
      activePageName: fixture.page.name,
      pageClips: [fixture.clip],
      activeClip: fixture.clip,
      presetsOpen: false,
      presetsCoords: null,
      autoKeyEnabled: false,
      isPlaying: false,
      formattedPlayhead: '0.60s',
      formattedDuration: '1.20s',
      pathStudioOpen: false,
      hasPathStudioContent: true,
      canKeyframePathMorph: true,
      selectedMorphInfo: { supported: true, message: 'Morph supported' },
      canImportMorphFromComponent: true,
      componentMorphOptions: [
        {
          component: { id: 'comp-static', name: 'Star Icon' },
          info: { supported: true, isAnimated: false, keyframeCount: 1, reason: 'Static vector' },
        },
        {
          component: { id: 'comp-anim', name: 'Wave SVG' },
          info: { supported: true, isAnimated: true, keyframeCount: 3, reason: 'Animated SVG' },
        },
        {
          component: { id: 'comp-text', name: 'Text Only' },
          info: { supported: false, isAnimated: false, keyframeCount: 0, reason: 'No vector shape' },
        },
      ],
      hasSelectedNodes: true,
      canOpenMotionExport: true,
      moreOpen: false,
      moreCoords: null,
      onSelectClip: vi.fn(),
      onCreateClip: vi.fn(),
      onTogglePresets: vi.fn(),
      onApplyPreset: vi.fn(),
      onToggleAutoKey: vi.fn(),
      onTogglePlay: vi.fn(),
      onStop: vi.fn(),
      onToggleLoop: vi.fn(),
      onDurationChange: vi.fn(),
      onTogglePathStudio: vi.fn(),
      onKeyframePathMorph: vi.fn(),
      onImportMorphFromComponentById: vi.fn(),
      onKeyframeSelected: vi.fn(),
      onOpenMotionExport: vi.fn(),
      onToggleMore: vi.fn(),
      onToggleAutoplay: vi.fn(),
      onOpenLivePreview: vi.fn(),
      onDeleteClip: vi.fn(),
      onClose: vi.fn(),
      ...overrides.header,
    },
    pathStudio: {
      open: false,
      props: {
        workspaceScope: 'main',
        activePage: fixture.page,
        activeClip: fixture.clip,
        pageClipsCount: 1,
        selectedNodeIds: [fixture.heroNode.id],
        playheadMs: 600,
        components: [fixture.vectorComponent],
        selectedMotionPathPoint: null,
        onUpdateClip: vi.fn(),
        onSeek: vi.fn(),
      },
      ...overrides.pathStudio,
    },
    addTrack: {
      nodes: fixture.page.document.nodes,
      hasActiveClip: true,
      selectedNodeId: fixture.heroNode.id,
      selectedProperty: 'y',
      nodeHasMotionPath: false,
      onSelectNodeId: vi.fn(),
      onSelectProperty: vi.fn(),
      onAddTrack: vi.fn(),
      ...overrides.addTrack,
    },
    ruler: {
      durationMs: 1200,
      playheadMs: 600,
      playheadPct: 50,
      tickMarks: [
        { ms: 0, pct: 0, label: '0.0s' },
        { ms: 600, pct: 50, label: '0.6s' },
        { ms: 1200, pct: 100, label: '1.2s' },
      ],
      onPointerDown: vi.fn(),
      onContextMenu: vi.fn(),
      onKeyDown: vi.fn(),
      ...overrides.ruler,
    },
    trackLanes: {
      hasActiveClip: true,
      autoKeyEnabled: false,
      groupedLayers: fixture.groupedLayers,
      nodeById: fixture.nodeById,
      selectedNodeIds: [fixture.heroNode.id],
      durationMs: 1200,
      playheadPct: 50,
      formattedPlayhead: '0.60s',
      isPlaying: false,
      previewActive: false,
      graphEditorOpen: false,
      activeLayerSelection: null,
      activeTrackSelection: null,
      activePathShapeSelection: null,
      isLayerGroupExpanded: () => true,
      hasActiveMotionPath: () => true,
      getTrackDisplayValue: () => '1.00',
      onToggleExpandLayer: vi.fn(),
      onSelectCanvasNode: vi.fn(),
      onQuickKeyframeLayer: vi.fn(),
      onRemoveLayerTracks: vi.fn(),
      onMasterLaneDoubleClick: vi.fn(),
      onMasterKeyframePointerDown: vi.fn(),
      onQuickKeyframeTrack: vi.fn(),
      onRemoveTrack: vi.fn(),
      onLaneDoubleClick: vi.fn(),
      onKeyframePointerDown: vi.fn(),
      onQuickKeyframePathShape: vi.fn(),
      onClearPathShapeKeyframes: vi.fn(),
      onPathShapeLaneDoubleClick: vi.fn(),
      onPathShapeKeyframePointerDown: vi.fn(),
      onOpenGraphEditor: vi.fn(),
      onOpenContextMenu: vi.fn(),
      ...overrides.trackLanes,
    },
    inspector: {
      state: { kind: 'empty' },
      durationMs: 1200,
      autoKeyEnabled: false,
      graphEditorOpen: false,
      onToggleGraphEditor: vi.fn(),
      onDeleteSelectedKeyframe: vi.fn(),
      ...overrides.inspector,
    },
    graphEditor: overrides.graphEditor ?? null,
    contextMenu: {
      position: null,
      entries: [],
      onClose: vi.fn(),
      ...overrides.contextMenu,
    },
  };
  return { props, fixture };
}

describe('MotionTimelineView — One-Shot Refactoring', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('is strictly stateless and hook-free while MotionTimelinePanel acts as controller delegating to MotionTimelineView', () => {
    expect(timelineViewSource).not.toContain('preact/hooks');
    expect(timelineViewSource).not.toMatch(
      /\buse(State|Effect|LayoutEffect|Memo|Ref|Callback|Reducer|Context)\b/,
    );
    expect(timelineViewSource).not.toContain('MotionTimelinePanel');
    expect(timelineViewSource).toContain("from './MotionTimelineTrackLanes'");
    expect(timelineViewSource).toContain("from './MotionTimelineMorphInspector'");
    expect(timelineViewSource).toContain("from './MotionGraphEditor'");
    expect(timelineViewSource).toContain("from './PathStudioControls'");
    expect(timelineViewSource).toContain("from './StudioContextMenu'");

    expect(timelinePanelSource).toContain("from './MotionTimelineView'");
    expect(timelinePanelSource).toContain('<MotionTimelineView');
    expect(timelinePanelSource).not.toContain('createPortal');
    expect(timelinePanelSource).not.toContain('<header');
    expect(timelinePanelSource).not.toContain('<footer');
    expect(timelinePanelSource).not.toContain('<MotionTimelineTrackLanes');
    expect(timelinePanelSource).not.toContain('<MotionTimelineMorphInspector');

    const { props } = buildViewProps();
    MotionTimelineView(props);

    expect(hookMocks.useState).not.toHaveBeenCalled();
    expect(hookMocks.useEffect).not.toHaveBeenCalled();
    expect(hookMocks.useLayoutEffect).not.toHaveBeenCalled();
    expect(hookMocks.useRef).not.toHaveBeenCalled();
    expect(hookMocks.useMemo).not.toHaveBeenCalled();
    expect(hookMocks.useCallback).not.toHaveBeenCalled();

    // When controller supplies a fullscreen/body portalHost prop, menus mount via Preact Portal without invoking hooks
    const fakePortalHost = { tagName: 'DIV' } as unknown as HTMLElement;
    const { props: portalProps } = buildViewProps({
      header: {
        presetsOpen: true,
        presetsCoords: { x: 40, y: 80 },
        moreOpen: true,
        moreCoords: { x: 420, y: 80 },
      },
    });
    const rawPortalTree = MotionTimelineView({ ...portalProps, portalHost: fakePortalHost });
    const portalNodes = findAll(rawPortalTree, (node) => isPreactPortalVNode(node));
    expect(portalNodes).toHaveLength(2);
    expect(portalNodes.every((node) => node.containerInfo === fakePortalHost)).toBe(true);
    const expandedPortalTree = expandVNode(rawPortalTree);
    expect(findByTestId(expandedPortalTree, 'motion-presets-menu')).not.toBeNull();
    expect(findByTestId(expandedPortalTree, 'motion-more-menu')).not.toBeNull();
  });

  it('renders header controls, scope badge, presets/more menus, playback transport, Auto-Key, Morph, Export, and Close', () => {
    const { props } = buildViewProps({
      header: {
        workspaceScope: 'component',
        presetsOpen: true,
        presetsCoords: { x: 40, y: 80 },
        moreOpen: true,
        moreCoords: { x: 420, y: 80 },
        autoKeyEnabled: true,
        isPlaying: true,
        pathStudioOpen: true,
      },
      dock: { pathStudioOpen: true },
    });

    const tree = expandVNode(MotionTimelineView(props));

    const dock = findByTestId(tree, 'motion-timeline');
    expect(hasClass(dock, 'has-path-studio')).toBe(true);
    invokeHandler(dock, 'onPointerDown');
    invokeHandler(dock, 'onFocus');
    expect(props.dock.onFocusStudio).toHaveBeenCalledTimes(2);

    expect(collectText(findByTestId(tree, 'motion-component-badge'))).toBe('COMP');
    expect(collectText(findByTestId(tree, 'motion-timecode'))).toBe('0.60s / 1.20s');

    // Clip selector & Create Clip
    const clipSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Active animation clip');
    invokeHandler(clipSelect, 'onChange', { currentTarget: { value: 'clip-1' } });
    expect(props.header.onSelectClip).toHaveBeenCalledWith('clip-1');

    const createClipBtn = findOne(tree, (n) => collectText(n) === '+ Clip');
    invokeHandler(createClipBtn, 'onClick');
    expect(props.header.onCreateClip).toHaveBeenCalledTimes(1);

    // Presets menu + apply
    const presetsMenu = findByTestId(tree, 'motion-presets-menu');
    expect(presetsMenu).not.toBeNull();
    expect((presetsMenu?.props?.style as { left?: string })?.left).toBe('40px');
    const firstPresetBtn = findOne(presetsMenu, (n) => hasClass(n, 'mt-preset-item'));
    invokeHandler(firstPresetBtn, 'onClick');
    expect(props.header.onApplyPreset).toHaveBeenCalledWith(MOTION_PRESETS[0].id);

    // Transport + Auto-Key + Duration
    const autoKeyBtn = findByTestId(tree, 'motion-autokey-toggle');
    expect(hasClass(autoKeyBtn, 'is-recording')).toBe(true);
    invokeHandler(autoKeyBtn, 'onClick');
    expect(props.header.onToggleAutoKey).toHaveBeenCalledTimes(1);

    const playBtn = findOne(tree, (n) => n.props?.['aria-label'] === 'Pause animation');
    invokeHandler(playBtn, 'onClick');
    expect(props.header.onTogglePlay).toHaveBeenCalledTimes(1);

    const stopBtn = findOne(tree, (n) => n.props?.['aria-label'] === 'Stop and rewind');
    invokeHandler(stopBtn, 'onClick');
    expect(props.header.onStop).toHaveBeenCalledTimes(1);

    const loopBtn = findOne(tree, (n) => n.props?.['aria-label'] === 'Toggle loop playback');
    expect(loopBtn?.props?.['aria-pressed']).toBe(true);
    invokeHandler(loopBtn, 'onClick');
    expect(props.header.onToggleLoop).toHaveBeenCalledTimes(1);

    const durInput = findOne(tree, (n) => n.props?.['aria-label'] === 'Clip duration (ms)');
    invokeHandler(durInput, 'onChange', { currentTarget: { value: '2400' } });
    expect(props.header.onDurationChange).toHaveBeenCalledWith('2400');

    // Path Studio + Morph + Component Morph import + Key + Export + More + Close
    const psBtn = findByTestId(tree, 'timeline-path-studio-btn');
    expect(findOne(psBtn, (n) => hasClass(n, 'ps-header-dot'))).not.toBeNull();
    invokeHandler(psBtn, 'onClick');
    expect(props.header.onTogglePathStudio).toHaveBeenCalledTimes(1);

    invokeHandler(findByTestId(tree, 'timeline-keyframe-morph-btn'), 'onClick');
    expect(props.header.onKeyframePathMorph).toHaveBeenCalledTimes(1);

    const compMorphSelect = findByTestId(tree, 'timeline-morph-from-component-select');
    const compChangeEvt = { currentTarget: { value: 'comp-anim' } };
    invokeHandler(compMorphSelect, 'onChange', compChangeEvt);
    expect(compChangeEvt.currentTarget.value).toBe('');
    expect(props.header.onImportMorphFromComponentById).toHaveBeenCalledWith('comp-anim');

    const keyBtn = findOne(tree, (n) => collectText(n) === '+ Key');
    invokeHandler(keyBtn, 'onClick');
    expect(props.header.onKeyframeSelected).toHaveBeenCalledTimes(1);

    invokeHandler(findByTestId(tree, 'motion-export-btn'), 'onClick');
    expect(props.header.onOpenMotionExport).toHaveBeenCalledTimes(1);

    const moreMenu = findByTestId(tree, 'motion-more-menu');
    expect(moreMenu).not.toBeNull();
    const moreItems = findAll(moreMenu, (n) => n.type === 'button');
    expect(moreItems).toHaveLength(3);
    invokeHandler(moreItems[0], 'onClick');
    invokeHandler(moreItems[1], 'onClick');
    invokeHandler(moreItems[2], 'onClick');
    expect(props.header.onToggleAutoplay).toHaveBeenCalledTimes(1);
    expect(props.header.onOpenLivePreview).toHaveBeenCalledTimes(1);
    expect(props.header.onDeleteClip).toHaveBeenCalledTimes(1);

    const closeBtn = findOne(tree, (n) => n.props?.['aria-label'] === 'Close Motion Timeline');
    invokeHandler(closeBtn, 'onClick');
    expect(props.header.onClose).toHaveBeenCalledTimes(1);
  });

  it('enforces empty and disabled states cleanly when no clip or selection is active', () => {
    const { props } = buildViewProps({
      header: {
        pageClips: [],
        activeClip: null,
        hasPathStudioContent: false,
        hasSelectedNodes: false,
        selectedMorphInfo: { supported: false, message: 'Select a vector shape' },
        moreOpen: true,
      },
      addTrack: {
        nodes: [],
        hasActiveClip: false,
        selectedNodeId: '',
        selectedProperty: 'x',
        nodeHasMotionPath: true,
      },
      trackLanes: {
        hasActiveClip: false,
        groupedLayers: [],
      },
    });
    const tree = expandVNode(MotionTimelineView(props));

    const clipSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Active animation clip');
    expect(clipSelect?.props?.disabled).toBe(true);
    expect(collectText(clipSelect)).toContain('No clips on Home');

    expect(findOne(tree, (n) => n.props?.['aria-label'] === 'Play animation')?.props?.disabled).toBe(true);
    expect(findOne(tree, (n) => n.props?.['aria-label'] === 'Stop and rewind')?.props?.disabled).toBe(true);
    expect(findOne(tree, (n) => n.props?.['aria-label'] === 'Toggle loop playback')?.props?.disabled).toBe(true);
    expect(findOne(tree, (n) => n.props?.['aria-label'] === 'Clip duration (ms)')).toBeNull();
    expect(findByTestId(tree, 'timeline-keyframe-morph-btn')?.props?.disabled).toBe(true);
    expect(findByTestId(tree, 'timeline-morph-from-component-select')?.props?.disabled).toBe(true);
    expect(findOne(tree, (n) => collectText(n) === '+ Key')?.props?.disabled).toBe(true);

    // More menu hides Delete Active Clip and disables Autoplay when no active clip
    const moreMenu = findByTestId(tree, 'motion-more-menu');
    const moreItems = findAll(moreMenu, (n) => n.type === 'button');
    expect(moreItems).toHaveLength(2);
    expect(moreItems[0].props?.disabled).toBe(true);

    // Add Track disabled + Motion Path X/Y lock label
    const propSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Animatable property');
    expect(propSelect?.props?.disabled).toBe(true);
    expect(collectText(propSelect)).toContain('(Motion Path)');
    expect(findOne(tree, (n) => hasClass(n, 'mt-add-track-btn'))?.props?.disabled).toBe(true);

    // Empty track lanes & empty inspector hint
    expect(findOne(tree, (n) => hasClass(n, 'mt-empty-tracks'))).not.toBeNull();
    expect(collectText(findOne(tree, (n) => hasClass(n, 'mt-inspector-hint')))).toContain(
      'Scrub the ruler to preview',
    );
  });

  it('forwards Add Track, Ruler scrub/keyboard/contextMenu, Track Lanes drag callbacks, Graph Editor, Path Studio, and Context Menu', () => {
    const onGraphClose = vi.fn();
    const seedFixture = makeFixture();
    const { props, fixture } = buildViewProps({
      addTrack: {
        nodeHasMotionPath: true,
        selectedProperty: 'rotation',
      },
      pathStudio: {
        open: true,
      },
      graphEditor: {
        value: 'ease-out',
        title: 'Hero Card · Opacity',
        customEasings: [],
        track: seedFixture.opacityTrack,
        selectedKeyframeId: 'kf-op-600',
        clipDurationMs: 1200,
        playheadMs: 600,
        onChange: vi.fn(),
        onUpdateCustomEasings: vi.fn(),
        onClose: onGraphClose,
      },
      contextMenu: {
        position: { x: 100, y: 120 },
        entries: [{ kind: 'item', id: 'ctx-1', label: 'Play Animation', onSelect: vi.fn() }],
      },
    });
    const tree = expandVNode(MotionTimelineView(props));

    // Add Track controls
    const nodeSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Target layer for new track');
    invokeHandler(nodeSelect, 'onChange', { currentTarget: { value: fixture.labelNode.id } });
    expect(props.addTrack.onSelectNodeId).toHaveBeenCalledWith(fixture.labelNode.id);

    const propSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Animatable property');
    invokeHandler(propSelect, 'onChange', { currentTarget: { value: 'opacity' } });
    expect(props.addTrack.onSelectProperty).toHaveBeenCalledWith('opacity');

    const addTrackBtn = findOne(tree, (n) => hasClass(n, 'mt-add-track-btn'));
    expect(addTrackBtn?.props?.disabled).toBe(false);
    invokeHandler(addTrackBtn, 'onClick');
    expect(props.addTrack.onAddTrack).toHaveBeenCalledTimes(1);

    // Ruler scrub, contextMenu, keyboard, tick marks, playhead cap
    const ruler = findOne(tree, (n) => hasClass(n, 'mt-ruler'));
    expect(ruler?.props?.['aria-valuemax']).toBe(1200);
    expect(ruler?.props?.['aria-valuenow']).toBe(600);
    const ticks = findAll(ruler, (n) => hasClass(n, 'mt-ruler-tick'));
    expect(ticks).toHaveLength(3);
    expect(hasClass(ticks[2], 'is-end')).toBe(true);
    expect((findOne(ruler, (n) => hasClass(n, 'mt-playhead-cap'))?.props?.style as { left?: string })?.left).toBe(
      '50%',
    );

    const rulerPtrEvt = { clientX: 250 };
    const rulerKeyEvt = { key: 'ArrowRight' };
    const rulerCtxEvt = { clientX: 250, clientY: 50 };
    invokeHandler(ruler, 'onPointerDown', rulerPtrEvt);
    invokeHandler(ruler, 'onKeyDown', rulerKeyEvt);
    invokeHandler(ruler, 'onContextMenu', rulerCtxEvt);
    expect(props.ruler.onPointerDown).toHaveBeenCalledWith(rulerPtrEvt);
    expect(props.ruler.onKeyDown).toHaveBeenCalledWith(rulerKeyEvt);
    expect(props.ruler.onContextMenu).toHaveBeenCalledWith(rulerCtxEvt);

    // Track Lanes keyframe drag forwarding
    const masterKf = findOne(tree, (n) => hasClass(n, 'mt-keyframe-master'));
    const dragEvt = { clientX: 180 };
    invokeHandler(masterKf, 'onPointerDown', dragEvt);
    expect(props.trackLanes.onMasterKeyframePointerDown).toHaveBeenCalledWith(dragEvt, fixture.heroNode.id, 0);

    // Path Studio, Graph Editor, and Context Menu mounted
    expect(findByTestId(tree, 'path-studio-panel')).not.toBeNull();
    expect(findByTestId(tree, 'motion-graph-editor')).not.toBeNull();
    const ctxMenu = findByTestId(tree, 'motion-context-menu');
    expect(ctxMenu).not.toBeNull();
    expect(collectText(ctxMenu)).toContain('Play Animation');
  });

  it('renders all Selected Keyframe Inspector modes (number, color, morph, full pose, path shape, empty)', () => {
    const renderInspector = (state: MotionTimelineInspectorState, autoKeyEnabled = false) => {
      const { props } = buildViewProps({
        inspector: {
          state,
          autoKeyEnabled,
          graphEditorOpen: true,
        },
      });
      return { props, tree: expandVNode(MotionTimelineView(props)) };
    };

    // 1. Numeric property inspector
    const onTimeChange = vi.fn();
    const onNumberValueChange = vi.fn();
    const numRes = renderInspector({
      kind: 'track',
      targetName: 'Hero Card',
      propertyLabel: 'Opacity',
      propertyKind: 'number',
      propertyMeta: { step: 0.05, min: 0, max: 1, unit: '' },
      keyframeTimeMs: 600,
      keyframeValue: 0.85,
      keyframeEasing: 'ease-out',
      morphInspectorProps: null,
      onTimeChange,
      onColorInput: vi.fn(),
      onColorTextChange: vi.fn(),
      onNumberValueChange,
    });
    invokeHandler(findOne(numRes.tree, (n) => n.props?.['aria-label'] === 'Keyframe time (ms)'), 'onChange', {
      currentTarget: { value: '750' },
    });
    invokeHandler(findOne(numRes.tree, (n) => n.props?.['aria-label'] === 'Keyframe value'), 'onChange', {
      currentTarget: { value: '0.5' },
    });
    invokeHandler(findByTestId(numRes.tree, 'motion-easing-curve-btn'), 'onClick');
    invokeHandler(findOne(numRes.tree, (n) => hasClass(n, 'mt-inspector-delete')), 'onClick');
    expect(onTimeChange).toHaveBeenCalledWith(750);
    expect(onNumberValueChange).toHaveBeenCalledWith(0.5);
    expect(numRes.props.inspector.onToggleGraphEditor).toHaveBeenCalledTimes(1);
    expect(numRes.props.inspector.onDeleteSelectedKeyframe).toHaveBeenCalledTimes(1);

    // 2. Color property inspector
    const onColorInput = vi.fn();
    const onColorTextChange = vi.fn();
    const colorRes = renderInspector({
      kind: 'track',
      targetName: 'Hero Card',
      propertyLabel: 'Fill',
      propertyKind: 'color',
      propertyMeta: {},
      keyframeTimeMs: 300,
      keyframeValue: 'rgb(10, 20, 30)',
      keyframeEasing: 'linear',
      morphInspectorProps: null,
      onTimeChange: vi.fn(),
      onColorInput,
      onColorTextChange,
      onNumberValueChange: vi.fn(),
    });
    const colorPicker = findOne(colorRes.tree, (n) => n.props?.['aria-label'] === 'Keyframe color');
    expect(colorPicker?.props?.value).toBe('#7c6ff7');
    invokeHandler(colorPicker, 'onInput', { currentTarget: { value: '#123456' } });
    invokeHandler(findOne(colorRes.tree, (n) => n.props?.['aria-label'] === 'Keyframe hex color'), 'onChange', {
      currentTarget: { value: '  #abcdef  ' },
    });
    expect(onColorInput).toHaveBeenCalledWith('#123456');
    expect(onColorTextChange).toHaveBeenCalledWith('#abcdef');

    // 3. Shape Morph inspector
    const morphRes = renderInspector({
      kind: 'track',
      targetName: 'Hero Card',
      propertyLabel: 'Shape Morph',
      propertyKind: 'morph',
      propertyMeta: {},
      keyframeTimeMs: 400,
      keyframeValue: '{}',
      keyframeEasing: 'ease-in-out',
      morphInspectorProps: {
        summaryLabel: 'Star · 10 pts',
        canImportFromComponent: false,
        componentMorphOptions: [],
        canEditPoints: true,
        canRecapture: true,
        matchMode: 'auto',
        isReversed: false,
        startOffset: 0,
        onSelectMorphChoice: vi.fn(),
        onEditPoints: vi.fn(),
        onRecapture: vi.fn(),
        onToggleMatchMode: vi.fn(),
        onToggleReverse: vi.fn(),
        onShiftStartPrev: vi.fn(),
        onShiftStartNext: vi.fn(),
      },
      onTimeChange: vi.fn(),
      onColorInput: vi.fn(),
      onColorTextChange: vi.fn(),
      onNumberValueChange: vi.fn(),
    });
    expect(findByTestId(morphRes.tree, 'morph-keyframe-inspector')).not.toBeNull();
    expect(collectText(findByTestId(morphRes.tree, 'morph-shape-summary'))).toBe('Star · 10 pts');

    // 4. Full Pose (layer) inspector
    const onLayerTime = vi.fn();
    const layerRes = renderInspector({
      kind: 'layer',
      targetName: 'Hero Card',
      trackCount: 3,
      timeMs: 600,
      easing: 'ease-out',
      onTimeChange: onLayerTime,
    });
    expect(collectText(findOne(layerRes.tree, (n) => hasClass(n, 'mt-inspector-target')))).toContain('Full Pose (3 props)');
    invokeHandler(findOne(layerRes.tree, (n) => n.props?.['aria-label'] === 'Layer keyframe time (ms)'), 'onChange', {
      currentTarget: { value: '800' },
    });
    expect(onLayerTime).toHaveBeenCalledWith(800);
    expect(collectText(findOne(layerRes.tree, (n) => hasClass(n, 'mt-inspector-delete')))).toBe('Delete Pose');

    // 5. Path Shape inspector
    const onPathTime = vi.fn();
    const pathRes = renderInspector({
      kind: 'path-shape',
      targetName: 'Hero Card',
      pointCount: 4,
      timeMs: 600,
      easing: 'ease-in-out',
      onTimeChange: onPathTime,
    });
    expect(collectText(findOne(pathRes.tree, (n) => hasClass(n, 'mt-inspector-target')))).toContain('Path Shape (4 pts)');
    invokeHandler(
      findOne(pathRes.tree, (n) => n.props?.['aria-label'] === 'Path Shape keyframe time (ms)'),
      'onChange',
      { currentTarget: { value: '900' } },
    );
    expect(onPathTime).toHaveBeenCalledWith(900);
    expect(collectText(findOne(pathRes.tree, (n) => hasClass(n, 'mt-inspector-delete')))).toBe('Delete Path Key');

    // 6. Auto-Key ON empty inspector hint
    const emptyAutoKeyRes = renderInspector({ kind: 'empty' }, true);
    expect(collectText(findOne(emptyAutoKeyRes.tree, (n) => hasClass(n, 'mt-inspector-hint')))).toContain(
      'Auto-Key ON',
    );
  });

  it('integrates end-to-end through MotionTimelinePanel for menus, Path Studio, ruler keys, Add Track, Inspector edits, Graph Editor, and Context Menu', () => {
    const fixture = makeFixture();
    let currentClip = fixture.clip;
    const onUpdateClip = vi.fn((nextClip: AnimationClip) => {
      currentClip = nextClip;
    });
    const onSeek = vi.fn();
    const onTogglePlay = vi.fn();
    const onApplyPreset = vi.fn();
    const onOpenLivePreview = vi.fn();
    const onOpenMotionExport = vi.fn();
    const onDeleteClip = vi.fn();
    const onClose = vi.fn();

    const buildPanelProps = (): MotionTimelinePanelProps => ({
      activePage: fixture.page,
      pageClips: [currentClip],
      activeClip: currentClip,
      components: [fixture.vectorComponent],
      selectedNodeIds: [fixture.heroNode.id],
      playheadMs: 600,
      isPlaying: false,
      previewActive: false,
      autoKeyEnabled: false,
      onToggleAutoKey: vi.fn(),
      onSelectClip: vi.fn(),
      onCreateClip: vi.fn(),
      onApplyPreset,
      onDeleteClip,
      onUpdateClip,
      onTogglePlay,
      onStop: vi.fn(),
      onSeek,
      onKeyframeSelected: vi.fn(),
      onKeyframePathMorph: vi.fn(),
      onImportMorphFromComponent: vi.fn(),
      onOpenLivePreview,
      onOpenMotionExport,
      onSelectCanvasNode: vi.fn(),
      onClose,
    });

    const renderPanel = () => {
      hookState.beginRender();
      return expandVNode(MotionTimelinePanel(buildPanelProps()));
    };

    // 1. Presets menu opens & applies preset
    let tree = renderPanel();
    invokeHandler(findByTestId(tree, 'motion-presets-btn'), 'onClick');
    tree = renderPanel();
    const presetsMenu = findByTestId(tree, 'motion-presets-menu');
    expect(presetsMenu).not.toBeNull();
    invokeHandler(findOne(presetsMenu, (n) => hasClass(n, 'mt-preset-item')), 'onClick');
    expect(onApplyPreset).toHaveBeenCalledWith(MOTION_PRESETS[0].id);

    // 2. More menu opens -> Live Preview & Delete Clip work
    tree = renderPanel();
    invokeHandler(findByTestId(tree, 'motion-more-btn'), 'onClick');
    tree = renderPanel();
    const moreMenu = findByTestId(tree, 'motion-more-menu');
    expect(moreMenu).not.toBeNull();
    const moreButtons = findAll(moreMenu, (n) => n.type === 'button');
    invokeHandler(moreButtons[1], 'onClick');
    expect(onOpenLivePreview).toHaveBeenCalledWith(fixture.page.id);

    // 3. Export & Close
    invokeHandler(findByTestId(tree, 'motion-export-btn'), 'onClick');
    expect(onOpenMotionExport).toHaveBeenCalledTimes(1);
    invokeHandler(findOne(tree, (n) => n.props?.['aria-label'] === 'Close Motion Timeline'), 'onClick');
    expect(onClose).toHaveBeenCalledTimes(1);

    // 4. Ruler keyboard navigation
    const ruler = findOne(tree, (n) => hasClass(n, 'mt-ruler'));
    invokeHandler(ruler, 'onKeyDown', {
      key: 'ArrowRight',
      shiftKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(onSeek).toHaveBeenCalledWith(700);
    invokeHandler(ruler, 'onKeyDown', {
      key: ' ',
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    expect(onTogglePlay).toHaveBeenCalledTimes(1);

    // 5. Add Track adds a new track via MotionTimelinePanel
    const propSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Animatable property');
    invokeHandler(propSelect, 'onChange', { currentTarget: { value: 'rotation' } });
    tree = renderPanel();
    const nodeSelect = findOne(tree, (n) => n.props?.['aria-label'] === 'Target layer for new track');
    invokeHandler(nodeSelect, 'onChange', { currentTarget: { value: fixture.heroNode.id } });
    tree = renderPanel();
    invokeHandler(findOne(tree, (n) => hasClass(n, 'mt-add-track-btn')), 'onClick');
    expect(currentClip.tracks.some((t) => t.property === 'rotation')).toBe(true);

    // 6. Toggle Path Studio mounts PathStudioControls
    invokeHandler(findByTestId(tree, 'timeline-path-studio-btn'), 'onClick');
    tree = renderPanel();
    expect(hasClass(findByTestId(tree, 'motion-timeline'), 'has-path-studio')).toBe(true);
    expect(findByTestId(tree, 'path-studio-panel')).not.toBeNull();

    // 7. Click easing segment -> selects track keyframe, populates Inspector, opens Graph Editor
    const trackSegment = findOne(
      tree,
      (n) =>
        hasClass(n, 'mt-lane-segment') &&
        !hasClass(n, 'mt-lane-segment-master') &&
        !hasClass(n, 'mt-lane-segment-path-shape'),
    );
    invokeHandler(trackSegment, 'onClick', { stopPropagation: vi.fn() });
    tree = renderPanel();
    expect(findByTestId(tree, 'motion-graph-editor')).not.toBeNull();
    invokeHandler(findOne(tree, (n) => n.props?.['aria-label'] === 'Keyframe value'), 'onChange', {
      currentTarget: { value: '0.75' },
    });
    const updatedOpacity = currentClip.tracks.find((t) => t.id === 'track-opacity');
    expect(updatedOpacity?.keyframes.find((k) => k.id === 'kf-op-600')?.value).toBe(0.75);

    // 8. Ruler right-click opens stage StudioContextMenu
    invokeHandler(findOne(tree, (n) => hasClass(n, 'mt-ruler')), 'onContextMenu', {
      clientX: 300,
      clientY: 40,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    tree = renderPanel();
    const ctxMenu = findByTestId(tree, 'motion-context-menu');
    expect(ctxMenu).not.toBeNull();
    expect(collectText(ctxMenu)).toContain('Motion Timeline');
    expect(collectText(ctxMenu)).toContain('Create New Clip');
  });
});
