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

import {
  MotionTimelineMorphInspector,
  type MotionTimelineMorphInspectorProps,
} from '../src/app/workspace/MotionTimelineMorphInspector';
import {
  MotionTimelinePanel,
  type MotionTimelinePanelProps,
} from '../src/app/workspace/MotionTimelinePanel';
import {
  createInitialProject,
  createRectNode,
  createTextNode,
  createVectorPathNode,
} from '../src/core/document/factory';
import {
  MORPH_SHAPE_PRESETS,
  extractMorphSnapshotFromNode,
  parsePathMorphSnapshot,
} from '../src/core/document/pathMorph';
import type {
  AnimationClip,
  ComponentDefinition,
  FolioPage,
  RectNode,
} from '../src/core/document/types';
import { createAnimationClip } from '../src/engines/animation';
import morphInspectorSource from '../src/app/workspace/MotionTimelineMorphInspector.tsx?raw';
import timelinePanelSource from '../src/app/workspace/MotionTimelinePanel.tsx?raw';
import timelineViewSource from '../src/app/workspace/MotionTimelineView.tsx?raw';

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
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onClick ?? vnode?.props?.onclick;
  expect(typeof handler).toBe('function');
  (handler as () => void)();
}

function invokeChange(vnode: VNodeLike | null, value: string): { currentTarget: { value: string } } {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onChange ?? vnode?.props?.onchange;
  expect(typeof handler).toBe('function');
  const event = { currentTarget: { value } };
  (handler as (ev: { currentTarget: { value: string } }) => void)(event);
  return event;
}

function buildInspectorProps(
  overrides: Partial<MotionTimelineMorphInspectorProps> = {},
): MotionTimelineMorphInspectorProps {
  return {
    summaryLabel: 'Star · 10 pts',
    canImportFromComponent: true,
    componentMorphOptions: [
      {
        component: { id: 'comp-static', name: 'Diamond Icon' },
        info: { supported: true, isAnimated: false, keyframeCount: 0 },
      },
      {
        component: { id: 'comp-anim', name: 'Pulse Wave' },
        info: { supported: true, isAnimated: true, keyframeCount: 4 },
      },
      {
        component: { id: 'comp-text', name: 'Label Only' },
        info: { supported: false, isAnimated: false, keyframeCount: 0 },
      },
    ],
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
    ...overrides,
  };
}

function createTimelineFixture(): {
  page: FolioPage;
  rectNode: RectNode;
  clip: AnimationClip;
  vectorComponent: ComponentDefinition;
  textComponent: ComponentDefinition;
} {
  const project = createInitialProject();
  const basePage = project.pages[0];
  const rectNode: RectNode = {
    ...createRectNode(0),
    id: 'rect-morph-1',
    name: 'Morph Card',
    x: 60,
    y: 60,
    width: 140,
    height: 100,
  };
  const starPath = createVectorPathNode(
    [
      { id: 'p1', x: 0, y: 0, pointType: 'corner' },
      { id: 'p2', x: 100, y: 20, pointType: 'smooth' },
      { id: 'p3', x: 80, y: 100, pointType: 'corner' },
    ],
    { id: 'comp-path-1', name: 'Star Vector', closed: true },
  );
  const textNode = { ...createTextNode(0), id: 'comp-text-1', name: 'Text Only', text: 'Title' };

  const vectorComponent: ComponentDefinition = {
    id: 'comp-star',
    name: 'Star Badge',
    scope: 'global',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    document: {
      ...basePage.document,
      id: 'doc-comp-star',
      name: 'Star Badge',
      nodes: [starPath],
    },
  };
  const textComponent: ComponentDefinition = {
    id: 'comp-text',
    name: 'Caption Block',
    scope: 'global',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    document: {
      ...basePage.document,
      id: 'doc-comp-text',
      name: 'Caption Block',
      nodes: [textNode],
    },
  };

  const page: FolioPage = {
    ...basePage,
    document: {
      ...basePage.document,
      nodes: [rectNode],
    },
  };

  const initialSnap = extractMorphSnapshotFromNode(rectNode)!;
  const clip: AnimationClip = {
    ...createAnimationClip({ pageId: page.id, name: 'Morph Clip', durationMs: 1200 }),
    tracks: [
      {
        id: 'track-morph-1',
        targetNodeId: rectNode.id,
        property: 'pathMorph',
        keyframes: [
          { id: 'kf-morph-0', timeMs: 0, value: initialSnap, easing: 'ease-in-out' },
          { id: 'kf-morph-500', timeMs: 500, value: initialSnap, easing: 'ease-in-out' },
        ],
      },
    ],
  };

  return { page, rectNode, clip, vectorComponent, textComponent };
}

describe('MotionTimelineMorphInspector — Phase 4A extraction', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('is strictly stateless and hook-free while keeping morph orchestration in MotionTimelinePanel', () => {
    expect(morphInspectorSource).not.toMatch(/from\s+['"]preact\/hooks['"]/);
    expect(morphInspectorSource).not.toMatch(/\buse(State|Effect|Memo|Ref|Callback|LayoutEffect)\s*\(/);
    expect(morphInspectorSource).not.toContain('parsePathMorphSnapshot');
    expect(morphInspectorSource).not.toContain('createMorphPresetSnapshot');
    expect(morphInspectorSource).not.toContain('extractMorphSnapshotFromNode');
    expect(morphInspectorSource).not.toContain('updateMorphSnapshotOptions');

    expect(timelineViewSource).toContain("MotionTimelineMorphInspector");
    expect(timelineViewSource).toContain("from './MotionTimelineMorphInspector'");
    expect(timelineViewSource).toContain('<MotionTimelineMorphInspector');
    expect(timelinePanelSource).toContain("from './MotionTimelineView'");
    expect(timelinePanelSource).toContain('<MotionTimelineView');

    const callsBefore =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useLayoutEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    MotionTimelineMorphInspector(buildInspectorProps());
    MotionTimelineMorphInspector(buildInspectorProps({ matchMode: 'index', isReversed: true, startOffset: -2 }));

    const callsAfter =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useLayoutEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    expect(callsAfter).toBe(callsBefore);
  });

  it('renders presets, component morph options (static, animated SVG, unsupported), resets select, and forwards choices', () => {
    const props = buildInspectorProps();
    const tree = expandVNode(MotionTimelineMorphInspector(props));

    expect(findByTestId(tree, 'morph-keyframe-inspector')).not.toBeNull();
    expect(collectText(findByTestId(tree, 'morph-shape-summary'))).toBe('Star · 10 pts');

    const select = findByTestId(tree, 'morph-preset-select');
    expect(select).not.toBeNull();
    expect(select?.props?.['aria-label']).toBe('Morph shape preset or component');
    expect(select?.props?.value).toBe('');

    const optgroups = findAll(select, (v) => v.type === 'optgroup');
    expect(optgroups.map((g) => g.props?.label)).toEqual([
      'Built-in Shapes',
      'From Component (Shape / Animated SVG)',
    ]);

    const builtInOptions = findAll(optgroups[0], (v) => v.type === 'option');
    expect(builtInOptions).toHaveLength(MORPH_SHAPE_PRESETS.length);
    expect(builtInOptions.map((o) => o.props?.value)).toEqual(MORPH_SHAPE_PRESETS.map((p) => p.id));

    const compOptions = findAll(optgroups[1], (v) => v.type === 'option');
    expect(compOptions).toHaveLength(3);
    expect(collectText(compOptions[0])).toBe('◇ Diamond Icon');
    expect(compOptions[0].props?.disabled).toBe(false);
    expect(collectText(compOptions[1])).toBe('✦ Pulse Wave (Anim SVG · 4 kf)');
    expect(compOptions[1].props?.disabled).toBe(false);
    expect(collectText(compOptions[2])).toBe('Label Only (unsupported)');
    expect(compOptions[2].props?.disabled).toBe(true);

    // Selecting empty option does not call callback
    const emptyEv = invokeChange(select, '');
    expect(emptyEv.currentTarget.value).toBe('');
    expect(props.onSelectMorphChoice).not.toHaveBeenCalled();

    // Selecting built-in preset resets select value to '' and forwards preset id
    const presetId = MORPH_SHAPE_PRESETS[0].id;
    const presetEv = invokeChange(select, presetId);
    expect(presetEv.currentTarget.value).toBe('');
    expect(props.onSelectMorphChoice).toHaveBeenLastCalledWith(presetId);

    // Selecting component resets select value to '' and forwards component:<id>
    const compEv = invokeChange(select, 'component:comp-anim');
    expect(compEv.currentTarget.value).toBe('');
    expect(props.onSelectMorphChoice).toHaveBeenLastCalledWith('component:comp-anim');

    // Component optgroup hidden when canImportFromComponent is false
    const noCompTree = expandVNode(
      MotionTimelineMorphInspector(buildInspectorProps({ canImportFromComponent: false })),
    );
    expect(findAll(noCompTree, (v) => v.type === 'optgroup')).toHaveLength(1);
  });

  it('renders Edit Points, Recapture, Auto/Index Match, Reverse, and Start Offset controls with accurate states and callbacks', () => {
    const props = buildInspectorProps({
      matchMode: 'auto',
      isReversed: false,
      startOffset: 0,
    });
    const tree = expandVNode(MotionTimelineMorphInspector(props));

    const editBtn = findByTestId(tree, 'morph-edit-points-btn');
    const recaptureBtn = findOne(tree, (v) => v.type === 'button' && collectText(v) === 'Recapture');
    const matchBtn = findByTestId(tree, 'morph-match-mode-btn');
    const reverseBtn = findByTestId(tree, 'morph-reverse-btn');
    const prevBtn = findByTestId(tree, 'morph-shift-prev-btn');
    const nextBtn = findByTestId(tree, 'morph-shift-next-btn');

    expect(collectText(editBtn)).toBe('Edit Points');
    expect(recaptureBtn).not.toBeNull();
    expect(collectText(matchBtn)).toBe('Auto Match');
    expect(String(matchBtn?.props?.class)).toBe('mt-btn');
    expect(String(reverseBtn?.props?.class)).toBe('mt-btn');
    expect(collectText(prevBtn)).toBe('Start −');
    expect(collectText(nextBtn)).toBe('Start +');

    invokeClick(editBtn);
    expect(props.onEditPoints).toHaveBeenCalledTimes(1);
    invokeClick(recaptureBtn);
    expect(props.onRecapture).toHaveBeenCalledTimes(1);
    invokeClick(matchBtn);
    expect(props.onToggleMatchMode).toHaveBeenCalledTimes(1);
    invokeClick(reverseBtn);
    expect(props.onToggleReverse).toHaveBeenCalledTimes(1);
    invokeClick(prevBtn);
    expect(props.onShiftStartPrev).toHaveBeenCalledTimes(1);
    invokeClick(nextBtn);
    expect(props.onShiftStartNext).toHaveBeenCalledTimes(1);

    // Index Match, active Reverse, positive/negative startOffset, hidden Edit Points & Recapture
    const activeTree = expandVNode(
      MotionTimelineMorphInspector(
        buildInspectorProps({
          canEditPoints: false,
          canRecapture: false,
          matchMode: 'index',
          isReversed: true,
          startOffset: 2,
        }),
      ),
    );
    expect(findByTestId(activeTree, 'morph-edit-points-btn')).toBeNull();
    expect(findOne(activeTree, (v) => v.type === 'button' && collectText(v) === 'Recapture')).toBeNull();
    expect(collectText(findByTestId(activeTree, 'morph-match-mode-btn'))).toBe('Index Match');
    expect(String(findByTestId(activeTree, 'morph-match-mode-btn')?.props?.class)).toBe('mt-btn active');
    expect(String(findByTestId(activeTree, 'morph-reverse-btn')?.props?.class)).toBe('mt-btn active');
    expect(collectText(findByTestId(activeTree, 'morph-shift-next-btn'))).toBe('Start + (+2)');

    const negTree = expandVNode(MotionTimelineMorphInspector(buildInspectorProps({ startOffset: -3 })));
    expect(collectText(findByTestId(negTree, 'morph-shift-next-btn'))).toBe('Start + (-3)');
  });

  it('integrates with MotionTimelinePanel when a morph keyframe is selected and updates the clip correctly', () => {
    const { page, rectNode, clip: initialClip, vectorComponent, textComponent } = createTimelineFixture();
    let clip = initialClip;
    const onUpdateClip = vi.fn((next: AnimationClip) => {
      clip = next;
    });
    const onEditMorphPoints = vi.fn();
    const onImportMorphFromComponent = vi.fn();

    const buildPanelProps = (): MotionTimelinePanelProps => ({
      workspaceScope: 'main',
      activePage: page,
      pageClips: [clip],
      activeClip: clip,
      components: [vectorComponent, textComponent],
      selectedNodeIds: [rectNode.id],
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
      onSeek: vi.fn(),
      onKeyframeSelected: vi.fn(),
      onKeyframePathMorph: vi.fn(),
      onImportMorphFromComponent,
      onEditMorphPoints,
      onOpenLivePreview: vi.fn(),
      onSelectCanvasNode: vi.fn(),
      onClose: vi.fn(),
    });

    // Pre-select the morph keyframe in slot 0 (selection state) before rendering MotionTimelinePanel
    hookState.slots[0] = {
      kind: 'track',
      trackId: 'track-morph-1',
      keyframeId: 'kf-morph-500',
    };

    const renderPanel = () => {
      hookState.beginRender();
      return expandVNode(MotionTimelinePanel(buildPanelProps()));
    };

    const tree1 = renderPanel();
    const inspector = findByTestId(tree1, 'morph-keyframe-inspector');
    expect(inspector).not.toBeNull();
    expect(collectText(findByTestId(tree1, 'morph-shape-summary'))).toContain('pts');

    // Edit Points forwards target node ID
    invokeClick(findByTestId(tree1, 'morph-edit-points-btn'));
    expect(onEditMorphPoints).toHaveBeenCalledWith(rectNode.id);

    // Selecting a component imports morph at keyframe time
    const select1 = findByTestId(tree1, 'morph-preset-select');
    invokeChange(select1, `component:${vectorComponent.id}`);
    expect(onImportMorphFromComponent).toHaveBeenCalledWith(vectorComponent, {
      targetNodeId: rectNode.id,
      atTimeMs: 500,
    });

    // Selecting a built-in preset patches the keyframe snapshot in clip
    const targetPreset = MORPH_SHAPE_PRESETS[0];
    invokeChange(select1, targetPreset.id);
    expect(onUpdateClip).toHaveBeenCalledTimes(1);

    // Toggle Match Mode, Reverse, and Start + through parent handlers
    invokeClick(findByTestId(renderPanel(), 'morph-match-mode-btn'));
    invokeClick(findByTestId(renderPanel(), 'morph-reverse-btn'));
    invokeClick(findByTestId(renderPanel(), 'morph-shift-next-btn'));

    const treeAfter = renderPanel();
    expect(collectText(findByTestId(treeAfter, 'morph-match-mode-btn'))).toBe('Index Match');
    expect(String(findByTestId(treeAfter, 'morph-reverse-btn')?.props?.class)).toBe('mt-btn active');
    expect(collectText(findByTestId(treeAfter, 'morph-shift-next-btn'))).toBe('Start + (+1)');

    const kf = clip.tracks[0].keyframes.find((k) => k.id === 'kf-morph-500')!;
    const parsed = parsePathMorphSnapshot(String(kf.value))!;
    expect(parsed.morph?.matchMode).toBe('index');
    expect(parsed.morph?.reverse).toBe(true);
    expect(parsed.morph?.startOffset).toBe(1);

    // Recapture replaces keyframe value with fresh geometry from the target node
    const recaptureBtn = findOne(treeAfter, (v) => v.type === 'button' && collectText(v) === 'Recapture');
    expect(recaptureBtn).not.toBeNull();
    const callsBeforeRecapture = onUpdateClip.mock.calls.length;
    invokeClick(recaptureBtn);
    expect(onUpdateClip).toHaveBeenCalledTimes(callsBeforeRecapture + 1);
  });
});
