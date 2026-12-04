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
  MotionTimelineTrackLanes,
  type MotionTimelineTrackLanesProps,
} from '../src/app/workspace/MotionTimelineTrackLanes';
import {
  MotionTimelinePanel,
  type MotionTimelinePanelProps,
} from '../src/app/workspace/MotionTimelinePanel';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type {
  AnimationClip,
  AnimationKeyframe,
  AnimationTrack,
  DesignNode,
  FolioPage,
  MotionPathBinding,
  MotionPathShapeKeyframe,
} from '../src/core/document/types';
import {
  createAnimationClip,
  groupClipTracksByNode,
  type GroupedAnimationLayer,
} from '../src/engines/animation';
import trackLanesSource from '../src/app/workspace/MotionTimelineTrackLanes.tsx?raw';
import timelinePanelSource from '../src/app/workspace/MotionTimelinePanel.tsx?raw';
import timelineViewSource from '../src/app/workspace/MotionTimelineView.tsx?raw';
import { expandPreactVNode, type VNodeLike } from './helpers/preactPortalHarness';

function expandVNode(node: unknown): unknown {
  return expandPreactVNode(node, { hooks: hookState });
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

function hasClass(vnode: VNodeLike, cls: string): boolean {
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
  const handler = vnode?.props?.[propName] ?? vnode?.props?.[propName.toLowerCase()];
  expect(typeof handler).toBe('function');
  (handler as (ev?: unknown) => void)(event);
}

function makeFixture(): {
  page: FolioPage;
  node: DesignNode;
  clip: AnimationClip;
  rotationTrack: AnimationTrack;
  opacityTrack: AnimationTrack;
  motionPath: MotionPathBinding;
  pathShapeKfs: MotionPathShapeKeyframe[];
  groupedLayers: GroupedAnimationLayer[];
  nodeById: Map<string, DesignNode>;
} {
  const project = createInitialProject('Track Lanes Test');
  const basePage = project.pages[0];
  const node: DesignNode = {
    ...createRectNode(0),
    id: 'node-hero-card',
    name: 'Hero Card',
    x: 100,
    y: 120,
    width: 180,
    height: 110,
    rotation: 0,
    opacity: 1,
  };

  const rotationKfs: AnimationKeyframe[] = [
    { id: 'kf-rot-0', timeMs: 0, value: 0, easing: 'linear' },
    { id: 'kf-rot-1000', timeMs: 1000, value: 90, easing: 'ease-out' },
  ];
  const opacityKfs: AnimationKeyframe[] = [
    { id: 'kf-op-0', timeMs: 0, value: 0.2, easing: 'linear' },
    { id: 'kf-op-500', timeMs: 500, value: 1, easing: 'ease-in-out' },
  ];

  const rotationTrack: AnimationTrack = {
    id: 'track-rot',
    targetNodeId: node.id,
    property: 'rotation',
    keyframes: rotationKfs,
  };
  const opacityTrack: AnimationTrack = {
    id: 'track-op',
    targetNodeId: node.id,
    property: 'opacity',
    keyframes: opacityKfs,
  };

  const pathShapeKfs: MotionPathShapeKeyframe[] = [
    {
      id: 'pkf-0',
      timeMs: 0,
      easing: 'linear',
      points: [
        { id: 'pt-0', x: 0, y: 0, pointType: 'corner' },
        { id: 'pt-1', x: 100, y: 50, pointType: 'corner' },
      ],
    },
    {
      id: 'pkf-800',
      timeMs: 800,
      easing: 'ease-in-out',
      points: [
        { id: 'pt-0', x: 0, y: 20, pointType: 'corner' },
        { id: 'pt-1', x: 140, y: 90, pointType: 'corner' },
      ],
    },
  ];

  const motionPath: MotionPathBinding = {
    id: 'mp-1',
    targetNodeId: node.id,
    points: pathShapeKfs[0].points,
    closed: false,
    autoOrient: true,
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
      id: 'clip-main',
      pageId: basePage.id,
      name: 'Main Clip',
      durationMs: 1000,
    }),
    tracks: [rotationTrack, opacityTrack],
    motionPaths: [motionPath],
  };

  const page: FolioPage = {
    ...basePage,
    document: {
      ...basePage.document,
      nodes: [node],
    },
  };

  const groupedLayers = groupClipTracksByNode(clip);
  const nodeById = new Map<string, DesignNode>([[node.id, node]]);

  return {
    page,
    node,
    clip,
    rotationTrack,
    opacityTrack,
    motionPath,
    pathShapeKfs,
    groupedLayers,
    nodeById,
  };
}

function buildTrackLanesProps(
  overrides: Partial<MotionTimelineTrackLanesProps> = {},
): {
  props: MotionTimelineTrackLanesProps;
  fixture: ReturnType<typeof makeFixture>;
} {
  const fixture = makeFixture();
  const props: MotionTimelineTrackLanesProps = {
    hasActiveClip: true,
    autoKeyEnabled: false,
    groupedLayers: fixture.groupedLayers,
    nodeById: fixture.nodeById,
    selectedNodeIds: [fixture.node.id],
    durationMs: 1000,
    playheadPct: 50,
    formattedPlayhead: '0.50s',
    isPlaying: false,
    previewActive: false,
    graphEditorOpen: false,
    activeLayerSelection: null,
    activeTrackSelection: null,
    activePathShapeSelection: null,
    isLayerGroupExpanded: () => true,
    hasActiveMotionPath: () => true,
    getTrackDisplayValue: (track) => (track.property === 'rotation' ? '45°' : '1.00'),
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
    ...overrides,
  };
  return { props, fixture };
}

describe('MotionTimelineTrackLanes — Phase 4B extraction', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('is strictly stateless and hook-free while keeping timeline orchestration in MotionTimelinePanel', () => {
    expect(trackLanesSource).not.toContain('preact/hooks');
    expect(trackLanesSource).not.toMatch(
      /\buse(State|Effect|LayoutEffect|Memo|Ref|Callback|Reducer|Context)\b/,
    );
    expect(trackLanesSource).not.toContain('MotionTimelinePanel');
    expect(timelineViewSource).toContain("from './MotionTimelineTrackLanes'");
    expect(timelineViewSource).toContain('<MotionTimelineTrackLanes');
    expect(timelinePanelSource).toContain("from './MotionTimelineView'");
    expect(timelinePanelSource).toContain('<MotionTimelineView');

    const { props } = buildTrackLanesProps();
    MotionTimelineTrackLanes(props);
    MotionTimelineTrackLanes(buildTrackLanesProps({ hasActiveClip: false, groupedLayers: [] }).props);

    expect(hookMocks.useState).not.toHaveBeenCalled();
    expect(hookMocks.useEffect).not.toHaveBeenCalled();
    expect(hookMocks.useLayoutEffect).not.toHaveBeenCalled();
    expect(hookMocks.useRef).not.toHaveBeenCalled();
    expect(hookMocks.useMemo).not.toHaveBeenCalled();
    expect(hookMocks.useCallback).not.toHaveBeenCalled();
  });

  it('renders all empty-state messages accurately and opens stage context menu on right-click', () => {
    const autoKeyEmpty = buildTrackLanesProps({
      hasActiveClip: false,
      autoKeyEnabled: true,
      groupedLayers: [],
    });
    const autoKeyTree = expandVNode(MotionTimelineTrackLanes(autoKeyEmpty.props));
    const autoKeyMsg = findOne(autoKeyTree, (n) => hasClass(n, 'mt-empty-tracks'));
    expect(collectText(autoKeyMsg)).toContain('keyframes record automatically!');

    const clipNoTracks = buildTrackLanesProps({
      hasActiveClip: true,
      autoKeyEnabled: false,
      groupedLayers: [],
    });
    const clipNoTracksTree = expandVNode(MotionTimelineTrackLanes(clipNoTracks.props));
    const clipNoTracksMsg = findOne(clipNoTracksTree, (n) => hasClass(n, 'mt-empty-tracks'));
    expect(collectText(clipNoTracksMsg)).toContain('No tracks yet. Turn on Auto-Key');

    const noClipNoAutoKey = buildTrackLanesProps({
      hasActiveClip: false,
      autoKeyEnabled: false,
      groupedLayers: [],
    });
    const noClipTree = expandVNode(MotionTimelineTrackLanes(noClipNoAutoKey.props));
    const noClipMsg = findOne(noClipTree, (n) => hasClass(n, 'mt-empty-tracks'));
    expect(collectText(noClipMsg)).toContain('or create a clip / preset.');

    const scrollRoot = findOne(noClipTree, (n) => hasClass(n, 'mt-tracks-scroll'));
    const preventDefault = vi.fn();
    invokeHandler(scrollRoot, 'onContextMenu', {
      clientX: 120,
      clientY: 240,
      preventDefault,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(noClipNoAutoKey.props.onOpenContextMenu).toHaveBeenCalledWith({
      x: 120,
      y: 240,
      target: { kind: 'stage' },
    });
  });

  it('renders playhead overlay, master row, property subtracks, keyframes, and path-shape subtrack with expected badges and styles', () => {
    const { props } = buildTrackLanesProps({
      isPlaying: true,
      playheadPct: 42.5,
      activeTrackSelection: {
        track: { id: 'track-rot' },
        keyframe: { id: 'kf-rot-1000' },
      },
      activePathShapeSelection: {
        binding: { targetNodeId: 'node-hero-card' },
        keyframe: { id: 'pkf-800' },
      },
    });
    const tree = expandVNode(MotionTimelineTrackLanes(props));

    const playheadLine = findOne(tree, (n) => hasClass(n, 'mt-playhead-line'));
    expect(playheadLine).not.toBeNull();
    expect(hasClass(playheadLine!, 'active')).toBe(true);
    expect((playheadLine?.props?.style as { left?: string })?.left).toBe('42.5%');

    const masterRow = findOne(tree, (n) => hasClass(n, 'mt-layer-master-row'));
    expect(masterRow).not.toBeNull();
    expect(hasClass(masterRow!, 'selected')).toBe(true);
    expect(collectText(findOne(masterRow, (n) => hasClass(n, 'mt-track-node-name')))).toBe('Hero Card');
    expect(collectText(findByTestId(masterRow, 'mt-layer-path-badge'))).toBe('PATH');
    expect(collectText(findOne(masterRow, (n) => hasClass(n, 'mt-layer-prop-count')))).toBe('3 props');

    const subRows = findAll(tree, (n) => hasClass(n, 'mt-subtrack-row'));
    expect(subRows).toHaveLength(3); // rotation + opacity + Path Shape

    const rotAutoBadge = findByTestId(tree, 'mt-rot-auto-orient-badge');
    expect(collectText(rotAutoBadge)).toBe('+Auto');

    const trackValues = findAll(tree, (n) => hasClass(n, 'mt-track-value')).map((n) => collectText(n));
    expect(trackValues).toEqual(['45°', '1.00', '2 keys']);

    const pathShapeRow = findByTestId(tree, 'mt-path-shape-subtrack');
    expect(pathShapeRow).not.toBeNull();
    expect(hasClass(pathShapeRow!, 'selected')).toBe(true);

    const pathShapeKeyframes = findAll(tree, (n) => n.props?.['data-testid'] === 'mt-path-shape-keyframe');
    expect(pathShapeKeyframes).toHaveLength(2);
    expect((pathShapeKeyframes[1].props?.style as { left?: string })?.left).toBe('80%');
    expect(hasClass(pathShapeKeyframes[1], 'selected')).toBe(true);

    const collapsed = buildTrackLanesProps({ isLayerGroupExpanded: () => false });
    const collapsedTree = expandVNode(MotionTimelineTrackLanes(collapsed.props));
    expect(findAll(collapsedTree, (n) => hasClass(n, 'mt-subtrack-row'))).toHaveLength(0);
    expect(findOne(collapsedTree, (n) => hasClass(n, 'mt-layer-expand-btn'))?.props?.['aria-expanded']).toBe(false);
  });

  it('routes expand/collapse, select layer, quick keyframe, remove, and double-click callbacks for master, property, and path-shape lanes', () => {
    const { props, fixture } = buildTrackLanesProps();
    const tree = expandVNode(MotionTimelineTrackLanes(props));

    const expandBtn = findOne(tree, (n) => hasClass(n, 'mt-layer-expand-btn'));
    invokeHandler(expandBtn, 'onClick');
    expect(props.onToggleExpandLayer).toHaveBeenCalledWith(fixture.node.id, 3);

    const targetBtns = findAll(tree, (n) => hasClass(n, 'mt-track-target'));
    invokeHandler(targetBtns[0], 'onClick');
    expect(props.onSelectCanvasNode).toHaveBeenCalledWith(fixture.node.id);

    const masterQuickBtn = findOne(
      tree,
      (n) => n.props?.['aria-label'] === 'Insert full keyframe for Hero Card',
    );
    invokeHandler(masterQuickBtn, 'onClick');
    expect(props.onQuickKeyframeLayer).toHaveBeenCalledWith(fixture.node.id);

    const masterRemoveBtn = findOne(
      tree,
      (n) => n.props?.['aria-label'] === 'Remove all tracks for Hero Card',
    );
    invokeHandler(masterRemoveBtn, 'onClick');
    expect(props.onRemoveLayerTracks).toHaveBeenCalledWith(fixture.node.id);

    const rotQuickBtn = findOne(
      tree,
      (n) => n.props?.['aria-label'] === 'Insert keyframe on Hero Card rotation',
    );
    invokeHandler(rotQuickBtn, 'onClick');
    expect(props.onQuickKeyframeTrack).toHaveBeenCalledWith(fixture.rotationTrack);

    const rotRemoveBtn = findOne(tree, (n) => n.props?.['aria-label'] === 'Remove rotation track');
    invokeHandler(rotRemoveBtn, 'onClick');
    expect(props.onRemoveTrack).toHaveBeenCalledWith(fixture.rotationTrack);

    const pathQuickBtn = findOne(
      tree,
      (n) => n.props?.['aria-label'] === 'Insert Motion Path shape keyframe for Hero Card',
    );
    invokeHandler(pathQuickBtn, 'onClick');
    expect(props.onQuickKeyframePathShape).toHaveBeenCalledWith(fixture.motionPath);

    const pathClearBtn = findOne(
      tree,
      (n) => n.props?.['aria-label'] === 'Clear Motion Path shape keyframes for Hero Card',
    );
    invokeHandler(pathClearBtn, 'onClick');
    expect(props.onClearPathShapeKeyframes).toHaveBeenCalledWith(fixture.motionPath);

    const lanes = findAll(tree, (n) => hasClass(n, 'mt-lane'));
    expect(lanes).toHaveLength(4); // master + rotation + opacity + path-shape
    const masterDblEvent = { clientX: 250 };
    const trackDblEvent = { clientX: 300 };
    const pathDblEvent = { clientX: 350 };
    invokeHandler(lanes[0], 'onDblClick', masterDblEvent);
    invokeHandler(lanes[1], 'onDblClick', trackDblEvent);
    invokeHandler(lanes[3], 'onDblClick', pathDblEvent);

    expect(props.onMasterLaneDoubleClick).toHaveBeenCalledWith(masterDblEvent, fixture.node.id);
    expect(props.onLaneDoubleClick).toHaveBeenCalledWith(trackDblEvent, fixture.rotationTrack);
    expect(props.onPathShapeLaneDoubleClick).toHaveBeenCalledWith(pathDblEvent, fixture.motionPath);
  });

  it('opens Graph Editor with the exact target when master, property, or path-shape easing segments are clicked', () => {
    const { props, fixture } = buildTrackLanesProps({
      graphEditorOpen: true,
      activeLayerSelection: { targetNodeId: 'node-hero-card', timeMs: 500 },
      activeTrackSelection: { track: { id: 'track-rot' }, keyframe: { id: 'kf-rot-1000' } },
      activePathShapeSelection: { binding: { targetNodeId: 'node-hero-card' }, keyframe: { id: 'pkf-800' } },
    });
    const tree = expandVNode(MotionTimelineTrackLanes(props));

    const masterSegments = findAll(tree, (n) => hasClass(n, 'mt-lane-segment-master'));
    expect(masterSegments.length).toBeGreaterThanOrEqual(2);
    expect(hasClass(masterSegments[0], 'is-active')).toBe(true);
    const stopMaster = vi.fn();
    invokeHandler(masterSegments[0], 'onClick', { stopPropagation: stopMaster });
    expect(stopMaster).toHaveBeenCalledTimes(1);
    expect(props.onOpenGraphEditor).toHaveBeenCalledWith({
      kind: 'layer',
      targetNodeId: fixture.node.id,
      timeMs: 500,
    });

    const rotSegment = findOne(
      tree,
      (n) =>
        hasClass(n, 'mt-lane-segment') &&
        !hasClass(n, 'mt-lane-segment-master') &&
        !hasClass(n, 'mt-lane-segment-path-shape'),
    );
    expect(hasClass(rotSegment!, 'is-active')).toBe(true);
    const stopTrack = vi.fn();
    invokeHandler(rotSegment, 'onClick', { stopPropagation: stopTrack });
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(props.onOpenGraphEditor).toHaveBeenCalledWith({
      kind: 'track',
      trackId: fixture.rotationTrack.id,
      keyframeId: 'kf-rot-1000',
    });

    const pathSegment = findOne(tree, (n) => hasClass(n, 'mt-lane-segment-path-shape'));
    expect(hasClass(pathSegment!, 'is-active')).toBe(true);
    const stopPath = vi.fn();
    invokeHandler(pathSegment, 'onClick', { stopPropagation: stopPath });
    expect(stopPath).toHaveBeenCalledTimes(1);
    expect(props.onOpenGraphEditor).toHaveBeenCalledWith({
      kind: 'path-shape',
      targetNodeId: fixture.node.id,
      keyframeId: 'pkf-800',
    });
  });

  it('preserves exact context-menu target kinds/identities and forwards drag pointerDown callbacks for all keyframe types', () => {
    const { props, fixture } = buildTrackLanesProps();
    const tree = expandVNode(MotionTimelineTrackLanes(props));

    const makeCtxEvent = (x: number, y: number) => ({
      clientX: x,
      clientY: y,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });

    // 1. Layer context menu
    const masterRow = findOne(tree, (n) => hasClass(n, 'mt-layer-master-row'));
    const layerEvt = makeCtxEvent(10, 20);
    invokeHandler(masterRow, 'onContextMenu', layerEvt);
    expect(layerEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(layerEvt.stopPropagation).toHaveBeenCalledTimes(1);
    expect(props.onOpenContextMenu).toHaveBeenCalledWith({
      x: 10,
      y: 20,
      target: { kind: 'layer', targetNodeId: fixture.node.id },
    });

    // 2. Track context menu
    const subtrackRows = findAll(
      tree,
      (n) => hasClass(n, 'mt-subtrack-row') && !hasClass(n, 'mt-path-shape-subtrack'),
    );
    const trackEvt = makeCtxEvent(30, 40);
    invokeHandler(subtrackRows[0], 'onContextMenu', trackEvt);
    expect(props.onOpenContextMenu).toHaveBeenCalledWith({
      x: 30,
      y: 40,
      target: { kind: 'track', track: fixture.rotationTrack },
    });

    // 3. Master keyframe context menu + drag pointerDown
    const masterKfs = findAll(tree, (n) => hasClass(n, 'mt-keyframe-master'));
    const masterKfEvt = makeCtxEvent(50, 60);
    invokeHandler(masterKfs[1], 'onContextMenu', masterKfEvt);
    expect(props.onOpenContextMenu).toHaveBeenCalledWith({
      x: 50,
      y: 60,
      target: { kind: 'master-keyframe', targetNodeId: fixture.node.id, timeMs: 500 },
    });
    const masterDragEvt = { clientX: 200 };
    invokeHandler(masterKfs[1], 'onPointerDown', masterDragEvt);
    expect(props.onMasterKeyframePointerDown).toHaveBeenCalledWith(masterDragEvt, fixture.node.id, 500);

    // 4. Property keyframe context menu + drag pointerDown
    const propKfs = findAll(
      tree,
      (n) =>
        hasClass(n, 'mt-keyframe') &&
        !hasClass(n, 'mt-keyframe-master') &&
        !hasClass(n, 'mt-keyframe-path-shape'),
    );
    const propKfEvt = makeCtxEvent(70, 80);
    invokeHandler(propKfs[1], 'onContextMenu', propKfEvt);
    expect(props.onOpenContextMenu).toHaveBeenCalledWith({
      x: 70,
      y: 80,
      target: {
        kind: 'keyframe',
        track: fixture.rotationTrack,
        keyframe: fixture.rotationTrack.keyframes[1],
      },
    });
    const propDragEvt = { clientX: 260 };
    invokeHandler(propKfs[1], 'onPointerDown', propDragEvt);
    expect(props.onKeyframePointerDown).toHaveBeenCalledWith(
      propDragEvt,
      fixture.rotationTrack,
      fixture.rotationTrack.keyframes[1],
    );

    // 5. Path-shape keyframe context menu + drag pointerDown
    const pathKfs = findAll(tree, (n) => n.props?.['data-testid'] === 'mt-path-shape-keyframe');
    const pathKfEvt = makeCtxEvent(90, 100);
    invokeHandler(pathKfs[1], 'onContextMenu', pathKfEvt);
    expect(props.onOpenContextMenu).toHaveBeenCalledWith({
      x: 90,
      y: 100,
      target: {
        kind: 'path-shape-keyframe',
        binding: fixture.motionPath,
        keyframe: fixture.pathShapeKfs[1],
      },
    });
    const pathDragEvt = { clientX: 310 };
    invokeHandler(pathKfs[1], 'onPointerDown', pathDragEvt);
    expect(props.onPathShapeKeyframePointerDown).toHaveBeenCalledWith(
      pathDragEvt,
      fixture.motionPath,
      fixture.pathShapeKfs[1],
    );
  });

  it('integrates cleanly with MotionTimelinePanel for expand/collapse, Graph Editor opening, context menu selection, and track updates', () => {
    const fixture = makeFixture();
    let currentClip = fixture.clip;
    const onUpdateClip = vi.fn((nextClip: AnimationClip) => {
      currentClip = nextClip;
    });
    const onSelectCanvasNode = vi.fn();
    const onSeek = vi.fn();

    const buildPanelProps = (): MotionTimelinePanelProps => ({
      activePage: fixture.page,
      pageClips: [currentClip],
      activeClip: currentClip,
      selectedNodeIds: [fixture.node.id],
      playheadMs: 500,
      isPlaying: false,
      previewActive: false,
      autoKeyEnabled: false,
      onToggleAutoKey: vi.fn(),
      onSelectClip: vi.fn(),
      onCreateClip: vi.fn(),
      onApplyPreset: vi.fn(),
      onDeleteClip: vi.fn(),
      onUpdateClip,
      onTogglePlay: vi.fn(),
      onStop: vi.fn(),
      onSeek,
      onKeyframeSelected: vi.fn(),
      onOpenLivePreview: vi.fn(),
      onSelectCanvasNode,
      onClose: vi.fn(),
    });

    const renderPanel = () => {
      hookState.beginRender();
      return expandVNode(MotionTimelinePanel(buildPanelProps()));
    };

    // Initial render: 3 subrows (<= 4) expand by default
    let tree = renderPanel();
    expect(findByTestId(tree, 'mt-layer-path-badge')).not.toBeNull();
    expect(findByTestId(tree, 'mt-path-shape-subtrack')).not.toBeNull();
    expect(findAll(tree, (n) => hasClass(n, 'mt-subtrack-row'))).toHaveLength(3);

    // Toggle collapse and re-render
    invokeHandler(findOne(tree, (n) => hasClass(n, 'mt-layer-expand-btn')), 'onClick');
    tree = renderPanel();
    expect(findAll(tree, (n) => hasClass(n, 'mt-subtrack-row'))).toHaveLength(0);

    // Expand again
    invokeHandler(findOne(tree, (n) => hasClass(n, 'mt-layer-expand-btn')), 'onClick');
    tree = renderPanel();
    expect(findAll(tree, (n) => hasClass(n, 'mt-subtrack-row'))).toHaveLength(3);

    // Click property easing segment -> selects keyframe & opens MotionGraphEditor
    const propSegment = findOne(
      tree,
      (n) =>
        hasClass(n, 'mt-lane-segment') &&
        !hasClass(n, 'mt-lane-segment-master') &&
        !hasClass(n, 'mt-lane-segment-path-shape'),
    );
    invokeHandler(propSegment, 'onClick', { stopPropagation: vi.fn() });
    tree = renderPanel();
    expect(findByTestId(tree, 'motion-graph-editor')).not.toBeNull();
    expect(findOne(tree, (n) => n.props?.['aria-label'] === 'Keyframe time (ms)')?.props?.value).toBe(1000);

    // Right-click a path-shape keyframe -> syncs selection and opens StudioContextMenu for path-shape-keyframe
    const pathKf = findAll(tree, (n) => n.props?.['data-testid'] === 'mt-path-shape-keyframe')[1];
    invokeHandler(pathKf, 'onContextMenu', {
      clientX: 160,
      clientY: 220,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    tree = renderPanel();
    const ctxMenu = findByTestId(tree, 'motion-context-menu');
    expect(ctxMenu).not.toBeNull();
    expect(collectText(ctxMenu)).toContain('Path Shape');
    expect(collectText(ctxMenu)).toContain('Delete Path Shape Key');

    // Quick-keyframe on rotation track updates clip via parent handler
    const rotQuickBtn = findOne(
      tree,
      (n) => n.props?.['aria-label'] === 'Insert keyframe on Hero Card rotation',
    );
    invokeHandler(rotQuickBtn, 'onClick');
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const updatedRotTrack = currentClip.tracks.find((t) => t.id === 'track-rot');
    expect(updatedRotTrack?.keyframes.some((kf) => kf.timeMs === 500)).toBe(true);

    // Layer target click routes to onSelectCanvasNode
    const layerTargetBtn = findOne(tree, (n) => hasClass(n, 'mt-track-target'));
    invokeHandler(layerTargetBtn, 'onClick');
    expect(onSelectCanvasNode).toHaveBeenCalledWith(fixture.node.id);
  });
});
