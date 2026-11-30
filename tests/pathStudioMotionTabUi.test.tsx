import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookState = vi.hoisted(() => ({
  slots: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  cursor: 0,
  refCursor: 0,
  reset() {
    this.slots = [];
    this.refs = [];
    this.cursor = 0;
    this.refCursor = 0;
  },
  beginRender() {
    this.cursor = 0;
    this.refCursor = 0;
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
  useRef: vi.fn((initial: unknown) => {
    const idx = hookState.refCursor++;
    if (!(idx in hookState.refs)) {
      hookState.refs[idx] = { current: initial };
    }
    return hookState.refs[idx];
  }),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import { PathStudioControls, type PathStudioControlsProps } from '../src/app/workspace/PathStudioControls';
import { PathStudioMotionTab } from '../src/app/workspace/PathStudioMotionTab';
import { createInitialProject, createRectNode, createVectorPathNode } from '../src/core/document/factory';
import { createDefaultMotionPathForNode } from '../src/core/document/pathStudio';
import type { AnimationClip, FolioPage, PathNode, RectNode } from '../src/core/document/types';
import { createAnimationClip, upsertKeyframeInClip, upsertMotionPathInClip } from '../src/engines/animation';

import pathStudioControlsSource from '../src/app/workspace/PathStudioControls.tsx?raw';
import pathStudioMotionTabSource from '../src/app/workspace/PathStudioMotionTab.tsx?raw';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
}

function expandVNode(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expandVNode);
  const vnode = node as VNodeLike;
  if (typeof vnode.type === 'function') {
    const rendered = (vnode.type as (props: Record<string, unknown>) => unknown)(vnode.props ?? {});
    return expandVNode(rendered);
  }
  if (vnode.props && 'children' in vnode.props) {
    return {
      ...vnode,
      props: {
        ...vnode.props,
        children: expandVNode(vnode.props.children),
      },
    };
  }
  return vnode;
}

function findAll(node: unknown, predicate: (vnode: VNodeLike) => boolean, out: VNodeLike[] = []): VNodeLike[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) {
      findAll(child, predicate, out);
    }
    return out;
  }
  const vnode = node as VNodeLike;
  if (predicate(vnode)) {
    out.push(vnode);
  }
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

function findByAriaLabel(node: unknown, ariaLabel: string): VNodeLike | null {
  return findOne(node, (vnode) => vnode.props?.['aria-label'] === ariaLabel);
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

function invokeClick(vnode: VNodeLike | null): void {
  const handler = vnode?.props?.onClick ?? vnode?.props?.onclick;
  expect(typeof handler).toBe('function');
  (handler as () => void)();
}

function invokeInput(vnode: VNodeLike | null, value: string): void {
  const handler = vnode?.props?.onInput ?? vnode?.props?.oninput;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { value: string } }) => void)({
    currentTarget: { value },
  });
}

function invokeChange(vnode: VNodeLike | null, value: string): { currentTarget: { value: string } } {
  const handler = vnode?.props?.onChange ?? vnode?.props?.onchange;
  expect(typeof handler).toBe('function');
  const event = { currentTarget: { value } };
  (handler as (ev: { currentTarget: { value: string } }) => void)(event);
  return event;
}

function createFixturePage(): { page: FolioPage; boxA: RectNode; boxB: RectNode; guidePath: PathNode } {
  const project = createInitialProject();
  const basePage = project.pages[0];
  const boxA: RectNode = {
    ...createRectNode(0),
    id: 'rect-a',
    name: 'Hero Card',
    x: 100,
    y: 120,
    width: 120,
    height: 80,
  };
  const boxB: RectNode = {
    ...createRectNode(1),
    id: 'rect-b',
    name: 'Secondary Card',
    x: 260,
    y: 120,
    width: 120,
    height: 80,
  };
  const guidePath: PathNode = createVectorPathNode(
    [
      { id: 'pt-1', x: 40, y: 40, pointType: 'corner' },
      { id: 'pt-2', x: 240, y: 120, pointType: 'smooth' },
      { id: 'pt-3', x: 420, y: 60, pointType: 'corner' },
    ],
    {
      id: 'path-guide',
      name: 'Flight Curve',
      closed: false,
    },
  );
  const page: FolioPage = {
    ...basePage,
    document: {
      ...basePage.document,
      nodes: [boxA, boxB, guidePath],
    },
  };
  return { page, boxA, boxB, guidePath };
}

function renderControls(props: PathStudioControlsProps): unknown {
  hookState.beginRender();
  return expandVNode(PathStudioControls(props));
}

describe('PathStudioControls — Phase 2 PathStudioMotionTab extraction', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('keeps PathStudioMotionTab strictly presentational (zero hooks) while preserving Shape Morph & Trim Path in PathStudioControls', () => {
    expect(pathStudioControlsSource).toContain("from './PathStudioMotionTab'");
    expect(pathStudioControlsSource).toContain('<PathStudioMotionTab');
    expect(pathStudioControlsSource).toContain("from './PathStudioMorphTrimTabs'");
    expect(pathStudioControlsSource).toContain('<PathStudioMorphTab');
    expect(pathStudioControlsSource).toContain('<PathStudioTrimTab');

    expect(pathStudioMotionTabSource).not.toMatch(/from\s+['"]preact\/hooks['"]/);
    expect(pathStudioMotionTabSource).not.toMatch(/\buse(State|Effect|Memo|Ref|Callback|LayoutEffect)\s*\(/);

    // Direct presentational render invokes zero hooks
    const callsBefore =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    const vnode = PathStudioMotionTab({
      targetNodeName: 'Hero Card',
      motionBinding: null,
      evaluatedMotionBinding: null,
      canConvertFromXY: false,
      pathLayerSources: [],
      hasShapeKeyAtPlayhead: false,
      motionPathShapeKeyCount: 0,
      liveMpStartVal: 0,
      liveMpEndVal: 100,
      liveMpOffsetVal: 0,
      hasStartKeyframe: false,
      hasEndKeyframe: false,
      hasOffsetKeyframe: false,
      activePointIndex: 0,
      activePoint: null,
      selectedLayerCount: 1,
      staggerMs: 120,
      staggerOrder: 'selection',
      onStartLabelScrub: vi.fn(),
      onAddMotionPath: vi.fn(),
      onUsePathLayer: vi.fn(),
      onRemoveMotionPath: vi.fn(),
      onAddOrUpdatePathShapeKey: vi.fn(),
      onRemovePathShapeKey: vi.fn(),
      onCommitMotionBinding: vi.fn(),
      onSetMotionPathChannelValue: vi.fn(),
      onToggleMotionPathChannelKey: vi.fn(),
      onSetPointType: vi.fn(),
      onInsertPoint: vi.fn(),
      onRemovePoint: vi.fn(),
      onChangeStaggerMs: vi.fn(),
      onToggleStaggerOrder: vi.fn(),
      onApplyMotionPathStagger: vi.fn(),
    });

    const callsAfter =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    expect(callsAfter).toBe(callsBefore);
    expect(findByTestId(vnode, 'path-studio-motion-content')).not.toBeNull();
  });

  it('supports adding a Motion Path, converting X/Y keyframes to Motion Path, and choosing a Path layer source', () => {
    const { page, boxA, guidePath } = createFixturePage();
    const onUpdateClip = vi.fn();
    const onSelectMotionPathPoint = vi.fn();

    // 1. Default state (no X/Y tracks): shows + Add Motion Path & Use Path Layer select
    const treeDefault = renderControls({
      workspaceScope: 'main',
      activePage: page,
      activeClip: null,
      pageClipsCount: 0,
      selectedNodeIds: [boxA.id],
      playheadMs: 0,
      selectedMotionPathPoint: null,
      onSelectMotionPathPoint,
      onUpdateClip,
    });

    const addBtn = findByTestId(treeDefault, 'ps-add-motion-path-btn');
    expect(addBtn).not.toBeNull();
    expect(collectText(addBtn)).toBe('+ Add Motion Path');
    expect(addBtn?.props?.['data-convert-xy']).toBeUndefined();

    invokeClick(addBtn);
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const createdClip = onUpdateClip.mock.calls[0][0] as AnimationClip;
    expect(createdClip.motionPaths?.some((mp) => mp.targetNodeId === boxA.id)).toBe(true);
    expect(onSelectMotionPathPoint).toHaveBeenCalledWith({ nodeId: boxA.id, pointIndex: 0 });

    // Select an existing Path Layer
    const pathSelect = findByTestId(treeDefault, 'ps-use-path-layer-select');
    expect(pathSelect).not.toBeNull();
    expect(collectText(pathSelect)).toContain(`${guidePath.name} (3 pts)`);
    const changeEvent = invokeChange(pathSelect, guidePath.id);
    expect(changeEvent.currentTarget.value).toBe('');
    expect(onUpdateClip).toHaveBeenCalledTimes(2);
    expect(onUpdateClip.mock.calls[1][1]).toBe(`Set Motion Path from ${guidePath.name}`);

    // 2. X/Y keyframes present -> shows Convert X/Y → Path
    let xyClip = createAnimationClip({ pageId: page.id, name: 'XY Clip', durationMs: 1200 });
    xyClip = {
      ...xyClip,
      tracks: [
        { id: 'tx', targetNodeId: boxA.id, property: 'x', keyframes: [] },
        { id: 'ty', targetNodeId: boxA.id, property: 'y', keyframes: [] },
      ],
    };
    xyClip = upsertKeyframeInClip(xyClip, 'tx', 0, 100, 'ease-in-out').clip;
    xyClip = upsertKeyframeInClip(xyClip, 'tx', 600, 320, 'ease-in-out').clip;
    xyClip = upsertKeyframeInClip(xyClip, 'ty', 0, 120, 'ease-in-out').clip;
    xyClip = upsertKeyframeInClip(xyClip, 'ty', 600, 260, 'ease-in-out').clip;

    const treeConvert = renderControls({
      workspaceScope: 'main',
      activePage: page,
      activeClip: xyClip,
      pageClipsCount: 1,
      selectedNodeIds: [boxA.id],
      playheadMs: 0,
      selectedMotionPathPoint: null,
      onSelectMotionPathPoint,
      onUpdateClip,
    });

    const convertBtn = findByTestId(treeConvert, 'ps-add-motion-path-btn');
    expect(convertBtn?.props?.['data-convert-xy']).toBe('true');
    expect(collectText(convertBtn)).toBe('✦ Convert X/Y → Path');
    invokeClick(convertBtn);
    expect(onUpdateClip).toHaveBeenCalledTimes(3);
    expect(onUpdateClip.mock.calls[2][1]).toBe(`Convert X/Y keyframes to Motion Path on ${boxA.name}`);
  });

  it('wires all active Motion Path controls: shape keys, toggles, loop mode, graphs, channels, anchor points, and pointer scrub', () => {
    const { page, boxA } = createFixturePage();
    const binding = {
      ...createDefaultMotionPathForNode(boxA),
      autoOrient: true,
      orientOffsetDeg: 15,
    };
    let clip = createAnimationClip({ pageId: page.id, name: 'MP Clip', durationMs: 1600 });
    clip = upsertMotionPathInClip(clip, binding, { ensureProgressTrack: true });

    const onUpdateClip = vi.fn((next: AnimationClip) => {
      clip = next;
    });
    const onSelectMotionPathPoint = vi.fn();
    const onOpenSpeedCurve = vi.fn();
    const onPathShapeKeyAdded = vi.fn();

    const tree = renderControls({
      workspaceScope: 'main',
      activePage: page,
      activeClip: clip,
      pageClipsCount: 1,
      selectedNodeIds: [boxA.id],
      playheadMs: 400,
      selectedMotionPathPoint: { nodeId: boxA.id, pointIndex: 0 },
      onSelectMotionPathPoint,
      onUpdateClip,
      onOpenSpeedCurve,
      onPathShapeKeyAdded,
    });

    // Trajectory controls
    invokeClick(findByTestId(tree, 'ps-mp-path-key-btn'));
    expect(onPathShapeKeyAdded).toHaveBeenCalledWith(boxA.id);

    invokeClick(findByTestId(tree, 'ps-mp-closed-btn'));
    expect(clip.motionPaths?.[0].closed).toBe(true);

    invokeClick(findByTestId(tree, 'ps-mp-guide-btn'));
    expect(clip.motionPaths?.[0].visible).toBe(false);

    // Motion & Speed controls
    const orientInput = findByTestId(tree, 'ps-orient-offset-input');
    expect(orientInput?.props?.value).toBe(15);
    invokeInput(orientInput, '45');
    expect(clip.motionPaths?.[0].orientOffsetDeg).toBe(45);

    invokeClick(findByTestId(tree, 'ps-reverse-path-btn'));
    expect(clip.motionPaths?.[0].reverse).toBe(true);

    invokeClick(findByTestId(tree, 'ps-constant-speed-btn'));
    invokeClick(findByTestId(tree, 'ps-loop-ping-pong'));
    expect(clip.motionPaths?.[0].loopMode).toBe('ping-pong');

    invokeClick(findByTestId(tree, 'ps-mp-speed-curve-btn'));
    expect(onOpenSpeedCurve).toHaveBeenCalledWith(boxA.id, 'motionPathProgress', 'speed');
    invokeClick(findByTestId(tree, 'ps-mp-value-graph-btn'));
    expect(onOpenSpeedCurve).toHaveBeenCalledWith(boxA.id, 'motionPathProgress', 'value');

    // Range & Offset channels + keyframe buttons + scrub label pointer handler
    invokeInput(findByTestId(tree, 'ps-mp-start-input'), '20');
    expect(clip.motionPaths?.[0].startPct).toBe(20);
    invokeInput(findByTestId(tree, 'ps-mp-end-input'), '85');
    expect(clip.motionPaths?.[0].endPct).toBe(85);
    invokeInput(findByTestId(tree, 'ps-mp-offset-input'), '16');
    expect(clip.motionPaths?.[0].offsetPx).toBe(16);

    invokeClick(findByTestId(tree, 'ps-mp-start-kf-btn'));
    expect(clip.tracks.some((t) => t.targetNodeId === boxA.id && t.property === 'motionPathStart')).toBe(true);

    const scrubStart = findByTestId(tree, 'ps-scrub-mp-start');
    expect(typeof (scrubStart?.props?.onPointerDown ?? scrubStart?.props?.onpointerdown)).toBe('function');

    // Anchor Point editing
    const pointLabel = findByTestId(tree, 'ps-mp-point-label');
    expect(collectText(pointLabel)).toBe(`Pt 1/${binding.points.length}`);

    invokeClick(findByAriaLabel(tree, 'Next anchor point'));
    expect(onSelectMotionPathPoint).toHaveBeenCalledWith({
      nodeId: boxA.id,
      pointIndex: 1 % binding.points.length,
    });

    invokeClick(findByTestId(tree, 'ps-point-type-symmetric'));
    expect(clip.motionPaths?.[0].points[0].pointType).toBe('symmetric');

    const countBeforeAdd = clip.motionPaths?.[0].points.length ?? 0;
    invokeClick(findByTestId(tree, 'ps-mp-add-point-btn'));
    expect(clip.motionPaths?.[0].points.length).toBe(countBeforeAdd + 1);

    // Re-render with updated clip & verify remove point button enabled and works
    const treeAfterAdd = renderControls({
      workspaceScope: 'main',
      activePage: page,
      activeClip: clip,
      pageClipsCount: 1,
      selectedNodeIds: [boxA.id],
      playheadMs: 400,
      selectedMotionPathPoint: { nodeId: boxA.id, pointIndex: 1 },
      onSelectMotionPathPoint,
      onUpdateClip,
    });
    const delPtBtn = findByTestId(treeAfterAdd, 'ps-mp-del-point-btn');
    expect(delPtBtn?.props?.disabled).toBe(false);
    invokeClick(delPtBtn);
    expect(clip.motionPaths?.[0].points.length).toBe(countBeforeAdd);

    // Remove Motion Path
    invokeClick(findByTestId(treeAfterAdd, 'ps-mp-remove-btn'));
    expect(Boolean(clip.motionPaths?.some((mp) => mp.targetNodeId === boxA.id))).toBe(false);
    expect(onSelectMotionPathPoint).toHaveBeenLastCalledWith(null);
  });

  it('handles Multi-Object Stagger controls and keeps Shape Morph and Trim Path tabs intact', () => {
    const { page, boxA, boxB } = createFixturePage();
    const state: { clip: AnimationClip | null } = { clip: null };
    const onUpdateClip = vi.fn((next: AnimationClip, _description?: string, _coalesceKey?: string) => {
      state.clip = next;
    });

    const props: PathStudioControlsProps = {
      workspaceScope: 'main',
      activePage: page,
      activeClip: state.clip,
      pageClipsCount: 0,
      selectedNodeIds: [boxA.id, boxB.id],
      playheadMs: 0,
      selectedMotionPathPoint: null,
      onUpdateClip,
    };

    const tree1 = renderControls(props);
    expect(findByTestId(tree1, 'ps-mp-stagger-group')).not.toBeNull();
    expect(collectText(findByTestId(tree1, 'ps-mp-stagger-count'))).toBe('2 layers');

    // Update stagger step ms & toggle order -> re-render -> apply stagger
    invokeInput(findByTestId(tree1, 'ps-mp-stagger-ms-input'), '200');
    invokeClick(findByTestId(tree1, 'ps-mp-stagger-order-btn'));

    const tree2 = renderControls({ ...props, activeClip: state.clip });
    expect(findByTestId(tree2, 'ps-mp-stagger-ms-input')?.props?.value).toBe(200);
    expect(collectText(findByTestId(tree2, 'ps-mp-stagger-order-btn'))).toBe('Reverse');
    expect(findByTestId(tree2, 'ps-mp-stagger-order-btn')?.props?.['aria-pressed']).toBe(true);

    invokeClick(findByTestId(tree2, 'ps-mp-apply-stagger-btn'));
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    expect(onUpdateClip.mock.calls[0][1]).toBe('Apply Staggered Motion Path (2 layers, 200ms)');
    expect(state.clip?.motionPaths?.length).toBe(2);

    // Switch to Shape Morph tab -> untouched
    invokeClick(findByTestId(tree2, 'path-studio-tab-morph'));
    const morphTree = renderControls({ ...props, activeClip: state.clip });
    expect(findByTestId(morphTree, 'path-studio-morph-content')).not.toBeNull();
    expect(findByTestId(morphTree, 'path-studio-motion-content')).toBeNull();

    // Switch to Trim Path tab -> untouched
    invokeClick(findByTestId(morphTree, 'path-studio-tab-trim'));
    const trimTree = renderControls({ ...props, activeClip: state.clip });
    expect(findByTestId(trimTree, 'path-studio-trim-content')).not.toBeNull();
    expect(findByTestId(trimTree, 'path-studio-motion-content')).toBeNull();
  });
});
