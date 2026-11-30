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
  PathStudioControls,
  type PathStudioControlsProps,
} from '../src/app/workspace/PathStudioControls';
import {
  PathStudioMorphTab,
  PathStudioTrimTab,
  type PathStudioMorphTabProps,
  type PathStudioTrimTabProps,
} from '../src/app/workspace/PathStudioMorphTrimTabs';
import {
  createInitialProject,
  createRectNode,
  createTextNode,
  createVectorPathNode,
} from '../src/core/document/factory';
import { MORPH_SHAPE_PRESETS, parsePathMorphSnapshot } from '../src/core/document/pathMorph';
import type {
  AnimationClip,
  ComponentDefinition,
  FolioPage,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import pathStudioControlsSource from '../src/app/workspace/PathStudioControls.tsx?raw';
import morphTrimTabsSource from '../src/app/workspace/PathStudioMorphTrimTabs.tsx?raw';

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
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onClick ?? vnode?.props?.onclick;
  expect(typeof handler).toBe('function');
  (handler as () => void)();
}

function invokeInput(vnode: VNodeLike | null, value: string): void {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onInput ?? vnode?.props?.oninput;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { value: string } }) => void)({
    currentTarget: { value },
  });
}

function invokeChange(vnode: VNodeLike | null, value: string): { currentTarget: { value: string } } {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onChange ?? vnode?.props?.onchange;
  expect(typeof handler).toBe('function');
  const event = { currentTarget: { value } };
  (handler as (ev: { currentTarget: { value: string } }) => void)(event);
  return event;
}

function invokePointerDown(vnode: VNodeLike | null): void {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onPointerDown ?? vnode?.props?.onpointerdown;
  expect(typeof handler).toBe('function');
  (handler as (ev: { button: number; clientX: number; preventDefault: () => void; stopPropagation: () => void }) => void)({
    button: 0,
    clientX: 100,
    preventDefault: () => {},
    stopPropagation: () => {},
  });
}

function createFixture(): {
  page: FolioPage;
  rectA: RectNode;
  rectB: RectNode;
  vectorPath: PathNode;
  textLayer: TextNode;
  vectorComponent: ComponentDefinition;
  textComponent: ComponentDefinition;
} {
  const project = createInitialProject();
  const basePage = project.pages[0];
  const rectA: RectNode = {
    ...createRectNode(0),
    id: 'rect-a',
    name: 'Hero Shape',
    x: 80,
    y: 80,
    width: 140,
    height: 100,
  };
  const rectB: RectNode = {
    ...createRectNode(1),
    id: 'rect-b',
    name: 'Badge Shape',
    x: 260,
    y: 80,
    width: 100,
    height: 100,
  };
  const vectorPath: PathNode = createVectorPathNode(
    [
      { id: 'p1', x: 0, y: 0, pointType: 'corner' },
      { id: 'p2', x: 120, y: 20, pointType: 'smooth' },
      { id: 'p3', x: 100, y: 120, pointType: 'corner' },
    ],
    { id: 'path-star', name: 'Star Path', closed: true },
  );
  const textLayer: TextNode = {
    ...createTextNode(0),
    id: 'text-title',
    name: 'Headline',
    text: 'Hello Folio',
  };

  const vectorComponent: ComponentDefinition = {
    id: 'comp-star',
    name: 'Star Icon',
    scope: 'global',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    document: {
      ...basePage.document,
      id: 'comp-doc-star',
      name: 'Star Icon',
      nodes: [vectorPath],
    },
  };
  const textComponent: ComponentDefinition = {
    id: 'comp-text',
    name: 'Text Badge',
    scope: 'global',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    document: {
      ...basePage.document,
      id: 'comp-doc-text',
      name: 'Text Badge',
      nodes: [textLayer],
    },
  };

  const page: FolioPage = {
    ...basePage,
    document: {
      ...basePage.document,
      nodes: [rectA, rectB, vectorPath, textLayer],
    },
  };
  return { page, rectA, rectB, vectorPath, textLayer, vectorComponent, textComponent };
}

function buildMorphProps(overrides: Partial<PathStudioMorphTabProps> = {}): PathStudioMorphTabProps {
  return {
    targetNodeId: 'rect-a',
    targetNodeName: 'Hero Shape',
    playheadMs: 400,
    morphTopologyBadge: 'Closed Vector · 4 pts',
    morphSupported: true,
    morphSupportMessage: undefined,
    componentMorphOptions: [],
    showMorphCorrespondence: false,
    hasActiveMorphKeyframe: false,
    activeMorphMatchMode: 'auto',
    activeMorphReverse: false,
    startOffsetVal: 0,
    onKeyframePathMorph: vi.fn(),
    onEditMorphPoints: vi.fn(),
    onApplyMorphPreset: vi.fn(),
    onImportMorphFromComponent: vi.fn(),
    onToggleMorphCorrespondence: vi.fn(),
    onUpdateMorphOptions: vi.fn(),
    ...overrides,
  };
}

function buildTrimProps(overrides: Partial<PathStudioTrimTabProps> = {}): PathStudioTrimTabProps {
  return {
    targetNodeId: 'path-star',
    targetNodeName: 'Star Path',
    trimSupported: true,
    activeTrimMode: 'simultaneous',
    trimStartVal: 0,
    trimEndVal: 100,
    trimOffsetVal: 0,
    hasTrimTracks: true,
    preferredTrimGraphProp: 'trimEnd',
    hasTrimStartKeyframe: false,
    hasTrimEndKeyframe: true,
    hasTrimOffsetKeyframe: false,
    hasStrokeWidthKeyframe: false,
    hasOpacityKeyframe: false,
    trimCapableCount: 2,
    staggerMs: 120,
    staggerOrder: 'selection',
    onStartLabelScrub: vi.fn(),
    onApplyTrimPreset: vi.fn(),
    onChangeTrimMode: vi.fn(),
    onSetTrimValue: vi.fn(),
    onToggleTrimKeyframe: vi.fn(),
    onOpenSpeedCurve: vi.fn(),
    onChangeStaggerMs: vi.fn(),
    onToggleStaggerOrder: vi.fn(),
    onApplyTrimStagger: vi.fn(),
    ...overrides,
  };
}

function renderControls(props: PathStudioControlsProps): unknown {
  hookState.beginRender();
  return expandVNode(PathStudioControls(props));
}

describe('PathStudioMorphTrimTabs — Shape Morph & Trim Path extraction', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('keeps PathStudioMorphTab and PathStudioTrimTab strictly stateless and hook-free', () => {
    expect(morphTrimTabsSource).not.toMatch(/from\s+['"]preact\/hooks['"]/);
    expect(morphTrimTabsSource).not.toMatch(/\buse(State|Effect|Memo|Ref|Callback|LayoutEffect)\s*\(/);

    expect(pathStudioControlsSource).toContain("from './PathStudioMorphTrimTabs'");
    expect(pathStudioControlsSource).toContain('<PathStudioMorphTab');
    expect(pathStudioControlsSource).toContain('<PathStudioTrimTab');
    expect(pathStudioControlsSource).toContain('<PathStudioMotionTab');

    const callsBefore =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    PathStudioMorphTab(buildMorphProps({ morphSupported: false, morphSupportMessage: 'Unsupported layer.' }));
    PathStudioMorphTab(buildMorphProps({ morphSupported: true, hasActiveMorphKeyframe: true, startOffsetVal: 2 }));
    PathStudioTrimTab(buildTrimProps({ trimSupported: false, trimCapableCount: 0 }));
    PathStudioTrimTab(buildTrimProps({ trimSupported: true, trimCapableCount: 3, staggerOrder: 'reverse' }));

    const callsAfter =
      hookMocks.useState.mock.calls.length +
      hookMocks.useEffect.mock.calls.length +
      hookMocks.useMemo.mock.calls.length +
      hookMocks.useRef.mock.calls.length;

    expect(callsAfter).toBe(callsBefore);
  });

  it('renders PathStudioMorphTab in unsupported and supported states with presets, component import, and correspondence', () => {
    const { vectorComponent, textComponent } = createFixture();

    // Unsupported state
    const unsupportedTree = expandVNode(
      PathStudioMorphTab(
        buildMorphProps({
          targetNodeName: 'Headline',
          morphTopologyBadge: 'Unsupported',
          morphSupported: false,
          morphSupportMessage: 'Text layers cannot morph directly.',
        }),
      ),
    );
    expect(findByTestId(unsupportedTree, 'path-studio-morph-content')).not.toBeNull();
    expect(collectText(findByTestId(unsupportedTree, 'ps-morph-topology'))).toBe('Unsupported');
    expect(collectText(unsupportedTree)).toContain('Text layers cannot morph directly.');
    expect(findByTestId(unsupportedTree, 'ps-morph-add-key-btn')).toBeNull();
    expect(findByTestId(unsupportedTree, 'ps-morph-edit-points-btn')).toBeNull();
    expect(findByTestId(unsupportedTree, 'ps-morph-correspondence-toggle')).toBeNull();

    // Supported state without active morph keyframe
    const props = buildMorphProps({
      componentMorphOptions: [
        { component: vectorComponent, info: { supported: true } },
        { component: textComponent, info: { supported: false } },
      ],
      showMorphCorrespondence: true,
      hasActiveMorphKeyframe: false,
    });
    const supportedTree = expandVNode(PathStudioMorphTab(props));

    invokeClick(findByTestId(supportedTree, 'ps-morph-add-key-btn'));
    expect(props.onKeyframePathMorph).toHaveBeenCalledTimes(1);

    invokeClick(findByTestId(supportedTree, 'ps-morph-edit-points-btn'));
    expect(props.onEditMorphPoints).toHaveBeenCalledWith('rect-a');

    // All MORPH_SHAPE_PRESETS render & forward preset id
    for (const preset of MORPH_SHAPE_PRESETS) {
      const btn = findByTestId(supportedTree, `ps-morph-preset-${preset.id}`);
      expect(btn).not.toBeNull();
      expect(collectText(btn)).toBe(preset.label);
      invokeClick(btn);
      expect(props.onApplyMorphPreset).toHaveBeenLastCalledWith(preset.id);
    }

    // Component import dropdown enables supported components, disables unsupported ones
    const compSelect = findByAriaLabel(supportedTree, 'Morph from saved component');
    expect(compSelect).not.toBeNull();
    const options = findAll(compSelect, (v) => v.type === 'option');
    expect(options).toHaveLength(3);
    expect(options[1].props?.disabled).toBe(false);
    expect(options[2].props?.disabled).toBe(true);

    // Selecting unsupported component does not invoke import callback
    invokeChange(compSelect, textComponent.id);
    expect(props.onImportMorphFromComponent).not.toHaveBeenCalled();

    // Selecting supported component resets select and invokes callback with targetNodeId + atTimeMs
    const compEv = invokeChange(compSelect, vectorComponent.id);
    expect(compEv.currentTarget.value).toBe('');
    expect(props.onImportMorphFromComponent).toHaveBeenCalledWith(vectorComponent, {
      targetNodeId: 'rect-a',
      atTimeMs: 400,
    });

    // Correspondence toggle active state & hint when no active morph keyframe
    const corrToggle = findByTestId(supportedTree, 'ps-morph-correspondence-toggle');
    expect(corrToggle?.props?.['aria-pressed']).toBe(true);
    expect(String(corrToggle?.props?.class)).toContain('is-active');
    invokeClick(corrToggle);
    expect(props.onToggleMorphCorrespondence).toHaveBeenCalledTimes(1);
    expect(collectText(supportedTree)).toContain('Add a morph preset or keyframe to align start vertex & winding.');
    expect(findByTestId(supportedTree, 'ps-morph-match-auto')).toBeNull();
  });

  it('renders active morph keyframe alignment controls (match mode, reverse, start vertex offset, shift badge)', () => {
    const props = buildMorphProps({
      hasActiveMorphKeyframe: true,
      activeMorphMatchMode: 'index',
      activeMorphReverse: true,
      startOffsetVal: 3,
    });
    const tree = expandVNode(PathStudioMorphTab(props));

    const autoBtn = findByTestId(tree, 'ps-morph-match-auto');
    const indexBtn = findByTestId(tree, 'ps-morph-match-index');
    const reverseBtn = findByTestId(tree, 'ps-morph-reverse-btn');
    const prevBtn = findByTestId(tree, 'ps-morph-start-prev');
    const nextBtn = findByTestId(tree, 'ps-morph-start-next');
    const offsetBadge = findByTestId(tree, 'ps-morph-offset-badge');

    expect(String(autoBtn?.props?.class)).not.toContain('is-active');
    expect(String(indexBtn?.props?.class)).toContain('is-active');
    expect(reverseBtn?.props?.['aria-pressed']).toBe(true);
    expect(String(reverseBtn?.props?.class)).toContain('is-active');
    expect(collectText(offsetBadge)).toBe('Shift +3');

    invokeClick(autoBtn);
    expect(props.onUpdateMorphOptions).toHaveBeenLastCalledWith({ matchMode: 'auto' });

    invokeClick(indexBtn);
    expect(props.onUpdateMorphOptions).toHaveBeenLastCalledWith({ matchMode: 'index' });

    invokeClick(reverseBtn);
    expect(props.onUpdateMorphOptions).toHaveBeenLastCalledWith({ reverse: false });

    invokeClick(prevBtn);
    expect(props.onUpdateMorphOptions).toHaveBeenLastCalledWith({ startOffsetDelta: -1 });

    invokeClick(nextBtn);
    expect(props.onUpdateMorphOptions).toHaveBeenLastCalledWith({ startOffsetDelta: 1 });

    // Negative offset formatting and zero-offset hiding
    const negTree = expandVNode(
      PathStudioMorphTab(buildMorphProps({ hasActiveMorphKeyframe: true, startOffsetVal: -2 })),
    );
    expect(collectText(findByTestId(negTree, 'ps-morph-offset-badge'))).toBe('Shift -2');

    const zeroTree = expandVNode(
      PathStudioMorphTab(buildMorphProps({ hasActiveMorphKeyframe: true, startOffsetVal: 0 })),
    );
    expect(findByTestId(zeroTree, 'ps-morph-offset-badge')).toBeNull();
  });

  it('renders PathStudioTrimTab in unsupported and supported states with presets, modes, channels, graphs, stroke style, and stagger', () => {
    // Unsupported state (single non-trim layer)
    const unsupportedTree = expandVNode(
      PathStudioTrimTab(
        buildTrimProps({
          targetNodeName: 'Headline',
          trimSupported: false,
          trimCapableCount: 0,
        }),
      ),
    );
    expect(findByTestId(unsupportedTree, 'path-studio-trim-content')).not.toBeNull();
    expect(collectText(unsupportedTree)).toContain(
      'Select a Path, Rectangle, Frame, or Ellipse layer to animate Trim Path strokes.',
    );
    expect(findByTestId(unsupportedTree, 'ps-trim-preset-draw-in')).toBeNull();
    expect(findByTestId(unsupportedTree, 'ps-trim-start-input')).toBeNull();
    expect(findByTestId(unsupportedTree, 'ps-trim-stagger-group')).toBeNull();

    // Supported state with all features
    const props = buildTrimProps({
      activeTrimMode: 'sequential',
      trimStartVal: 15,
      trimEndVal: 85,
      trimOffsetVal: 45,
      hasTrimTracks: true,
      preferredTrimGraphProp: 'trimStart',
      hasTrimStartKeyframe: true,
      hasTrimEndKeyframe: false,
      hasTrimOffsetKeyframe: true,
      hasStrokeWidthKeyframe: true,
      hasOpacityKeyframe: false,
      trimCapableCount: 3,
      staggerMs: 160,
      staggerOrder: 'reverse',
    });
    const tree = expandVNode(PathStudioTrimTab(props));

    // Presets
    invokeClick(findByTestId(tree, 'ps-trim-preset-draw-in'));
    expect(props.onApplyTrimPreset).toHaveBeenLastCalledWith('draw-in');
    invokeClick(findByTestId(tree, 'ps-trim-preset-draw-out'));
    expect(props.onApplyTrimPreset).toHaveBeenLastCalledWith('draw-out');
    invokeClick(findByTestId(tree, 'ps-trim-preset-traveling-dash'));
    expect(props.onApplyTrimPreset).toHaveBeenLastCalledWith('traveling-dash');

    // Modes
    const simBtn = findByTestId(tree, 'ps-trim-mode-simultaneous');
    const seqBtn = findByTestId(tree, 'ps-trim-mode-sequential');
    expect(simBtn?.props?.['aria-pressed']).toBe(false);
    expect(seqBtn?.props?.['aria-pressed']).toBe(true);
    expect(String(seqBtn?.props?.class)).toContain('is-active');
    invokeClick(simBtn);
    expect(props.onChangeTrimMode).toHaveBeenLastCalledWith('simultaneous');
    invokeClick(seqBtn);
    expect(props.onChangeTrimMode).toHaveBeenLastCalledWith('sequential');

    // Channels (Start, End, Offset inputs, scrub labels, keyframe buttons)
    expect(findByTestId(tree, 'ps-trim-start-input')?.props?.value).toBe(15);
    expect(findByTestId(tree, 'ps-trim-end-input')?.props?.value).toBe(85);
    expect(findByTestId(tree, 'ps-trim-offset-input')?.props?.value).toBe(45);

    invokeInput(findByTestId(tree, 'ps-trim-start-input'), '25');
    expect(props.onSetTrimValue).toHaveBeenLastCalledWith('trimStart', 25, 'trim-start:path-star');
    invokeInput(findByTestId(tree, 'ps-trim-end-input'), '90');
    expect(props.onSetTrimValue).toHaveBeenLastCalledWith('trimEnd', 90, 'trim-end:path-star');
    invokeInput(findByTestId(tree, 'ps-trim-offset-input'), '-60');
    expect(props.onSetTrimValue).toHaveBeenLastCalledWith('trimOffset', -60, 'trim-offset:path-star');

    invokePointerDown(findByTestId(tree, 'ps-scrub-trim-start'));
    invokePointerDown(findByTestId(tree, 'ps-scrub-trim-end'));
    invokePointerDown(findByTestId(tree, 'ps-scrub-trim-offset'));
    expect(props.onStartLabelScrub).toHaveBeenCalledTimes(3);

    const startKfBtn = findByAriaLabel(tree, 'Toggle Trim Start keyframe');
    const endKfBtn = findByAriaLabel(tree, 'Toggle Trim End keyframe');
    const offsetKfBtn = findByAriaLabel(tree, 'Toggle Trim Offset keyframe');
    expect(String(startKfBtn?.props?.class)).toContain('is-keyed');
    expect(String(endKfBtn?.props?.class)).not.toContain('is-keyed');
    expect(String(offsetKfBtn?.props?.class)).toContain('is-keyed');

    invokeClick(startKfBtn);
    expect(props.onToggleTrimKeyframe).toHaveBeenLastCalledWith('trimStart');
    invokeClick(endKfBtn);
    expect(props.onToggleTrimKeyframe).toHaveBeenLastCalledWith('trimEnd');
    invokeClick(offsetKfBtn);
    expect(props.onToggleTrimKeyframe).toHaveBeenLastCalledWith('trimOffset');

    // Graph controls
    invokeClick(findByTestId(tree, 'ps-trim-speed-graph-btn'));
    expect(props.onOpenSpeedCurve).toHaveBeenLastCalledWith('path-star', 'trimStart', 'speed');
    invokeClick(findByTestId(tree, 'ps-trim-value-graph-btn'));
    expect(props.onOpenSpeedCurve).toHaveBeenLastCalledWith('path-star', 'trimStart', 'value');

    // Graph buttons hidden when hasTrimTracks is false
    const noTracksTree = expandVNode(PathStudioTrimTab(buildTrimProps({ hasTrimTracks: false })));
    expect(findByTestId(noTracksTree, 'ps-trim-speed-graph-btn')).toBeNull();
    expect(findByTestId(noTracksTree, 'ps-trim-value-graph-btn')).toBeNull();

    // Stroke style keys
    const strokeBtn = findByTestId(tree, 'ps-trim-stroke-width-kf-btn');
    const opacityBtn = findByTestId(tree, 'ps-trim-opacity-kf-btn');
    expect(String(strokeBtn?.props?.class)).toContain('is-active');
    expect(String(opacityBtn?.props?.class)).not.toContain('is-active');
    invokeClick(strokeBtn);
    expect(props.onToggleTrimKeyframe).toHaveBeenLastCalledWith('strokeWidth');
    invokeClick(opacityBtn);
    expect(props.onToggleTrimKeyframe).toHaveBeenLastCalledWith('opacity');

    // Multi-Object Trim Stagger
    expect(collectText(findByTestId(tree, 'ps-trim-stagger-count'))).toBe('3 shapes');
    expect(findByTestId(tree, 'ps-trim-stagger-ms-input')?.props?.value).toBe(160);
    invokeInput(findByTestId(tree, 'ps-trim-stagger-ms-input'), '240');
    expect(props.onChangeStaggerMs).toHaveBeenLastCalledWith(240);
    invokePointerDown(findByTestId(tree, 'ps-scrub-trim-stagger'));
    expect(props.onStartLabelScrub).toHaveBeenCalledTimes(4);

    const orderBtn = findByTestId(tree, 'ps-trim-stagger-order-btn');
    expect(collectText(orderBtn)).toBe('Reverse');
    expect(orderBtn?.props?.['aria-pressed']).toBe(true);
    invokeClick(orderBtn);
    expect(props.onToggleStaggerOrder).toHaveBeenCalledTimes(1);

    invokeClick(findByTestId(tree, 'ps-trim-stagger-draw-in-btn'));
    expect(props.onApplyTrimStagger).toHaveBeenLastCalledWith('draw-in');
    invokeClick(findByTestId(tree, 'ps-trim-stagger-dash-btn'));
    expect(props.onApplyTrimStagger).toHaveBeenLastCalledWith('traveling-dash');
  });

  it('integrates Shape Morph tab end-to-end through PathStudioControls', () => {
    const { page, rectA, textLayer, vectorComponent, textComponent } = createFixture();
    let clip: AnimationClip | null = null;
    const onUpdateClip = vi.fn((next: AnimationClip) => {
      clip = next;
    });
    const onKeyframePathMorph = vi.fn();
    const onImportMorphFromComponent = vi.fn();
    const onEditMorphPoints = vi.fn();
    const onToggleMorphCorrespondence = vi.fn();

    const baseProps = (): PathStudioControlsProps => ({
      workspaceScope: 'main',
      activePage: page,
      activeClip: clip,
      pageClipsCount: clip ? 1 : 0,
      selectedNodeIds: [rectA.id],
      playheadMs: 300,
      components: [vectorComponent, textComponent],
      selectedMotionPathPoint: null,
      onUpdateClip,
      onKeyframePathMorph,
      onImportMorphFromComponent,
      onEditMorphPoints,
      showMorphCorrespondence: false,
      onToggleMorphCorrespondence,
    });

    // Switch to Shape Morph tab
    const initialTree = renderControls(baseProps());
    invokeClick(findByTestId(initialTree, 'path-studio-tab-morph'));

    const morphTree = renderControls(baseProps());
    expect(findByTestId(morphTree, 'path-studio-morph-content')).not.toBeNull();
    expect(collectText(findByTestId(morphTree, 'path-studio-guide'))).toContain('+ Morph Key');

    // Apply a morph preset -> creates pathMorph track with active keyframe
    const firstPreset = MORPH_SHAPE_PRESETS[0];
    invokeClick(findByTestId(morphTree, `ps-morph-preset-${firstPreset.id}`));
    expect(clip).not.toBeNull();
    expect(clip!.tracks.some((t) => t.targetNodeId === rectA.id && t.property === 'pathMorph')).toBe(true);

    // Re-render with active morph keyframe -> alignment controls now active
    const activeMorphTree = renderControls(baseProps());
    expect(findByTestId(activeMorphTree, 'ps-morph-match-auto')).not.toBeNull();

    invokeClick(findByTestId(activeMorphTree, 'ps-morph-match-index'));
    invokeClick(findByTestId(renderControls(baseProps()), 'ps-morph-reverse-btn'));
    invokeClick(findByTestId(renderControls(baseProps()), 'ps-morph-start-next'));

    const updatedMorphTree = renderControls(baseProps());
    expect(collectText(findByTestId(updatedMorphTree, 'ps-morph-offset-badge'))).toBe('Shift +1');

    const morphTrack = clip!.tracks.find((t) => t.targetNodeId === rectA.id && t.property === 'pathMorph')!;
    const activeKf = morphTrack.keyframes.find((kf) => Math.abs(kf.timeMs - 300) <= 25)!;
    const parsedSnap = parsePathMorphSnapshot(String(activeKf.value))!;
    expect(parsedSnap.morph?.matchMode).toBe('index');
    expect(parsedSnap.morph?.reverse).toBe(true);
    expect(parsedSnap.morph?.startOffset).toBe(1);

    // Component import forwards component & playheadMs through PathStudioControls
    const compSelect = findByAriaLabel(updatedMorphTree, 'Morph from saved component');
    invokeChange(compSelect, vectorComponent.id);
    expect(onImportMorphFromComponent).toHaveBeenCalledWith(vectorComponent, {
      targetNodeId: rectA.id,
      atTimeMs: 300,
    });

    // Unsupported layer (text) displays unsupported morph state cleanly
    const unsupportedTree = renderControls({
      ...baseProps(),
      selectedNodeIds: [textLayer.id],
    });
    expect(findByTestId(unsupportedTree, 'ps-morph-add-key-btn')).toBeNull();
    expect(collectText(findByTestId(unsupportedTree, 'ps-morph-topology'))).toBe('Unsupported');
  });

  it('integrates Trim Path tab end-to-end through PathStudioControls (presets, modes, channels, graphs, stagger)', () => {
    const { page, rectA, rectB, textLayer } = createFixture();
    let clip: AnimationClip | null = null;
    const onUpdateClip = vi.fn((next: AnimationClip, _description?: string, _coalesceKey?: string) => {
      clip = next;
    });
    const onOpenSpeedCurve = vi.fn();

    const baseProps = (selectedNodeIds: string[] = [rectA.id, rectB.id]): PathStudioControlsProps => ({
      workspaceScope: 'main',
      activePage: page,
      activeClip: clip,
      pageClipsCount: clip ? 1 : 0,
      selectedNodeIds,
      playheadMs: 250,
      selectedMotionPathPoint: null,
      onUpdateClip,
      onOpenSpeedCurve,
    });

    // Empty state check when nothing selected
    const emptyTree = renderControls(baseProps([]));
    expect(collectText(emptyTree)).toContain(
      'Select any layer on the canvas to author Motion Path, Shape Morph, or Trim Path animations.',
    );

    // Switch to Trim Path tab
    const startTree = renderControls(baseProps());
    invokeClick(findByTestId(startTree, 'path-studio-tab-trim'));

    const trimTree = renderControls(baseProps());
    expect(findByTestId(trimTree, 'path-studio-trim-content')).not.toBeNull();
    expect(collectText(findByTestId(trimTree, 'path-studio-guide'))).toContain('Choose a Trim preset');

    // Apply Draw In preset & verify track + graph buttons appear on re-render
    invokeClick(findByTestId(trimTree, 'ps-trim-preset-draw-in'));
    expect(clip!.tracks.some((t) => t.targetNodeId === rectA.id && t.property === 'trimEnd')).toBe(true);

    const afterDrawIn = renderControls(baseProps());
    invokeClick(findByTestId(afterDrawIn, 'ps-trim-mode-sequential'));
    expect(
      clip!.tracks.find((t) => t.targetNodeId === rectA.id && t.property === 'trimEnd')?.trimMode,
    ).toBe('sequential');

    // Edit Trim Start, End, Offset & toggle Stroke W / Opacity keyframes
    invokeInput(findByTestId(afterDrawIn, 'ps-trim-start-input'), '10');
    invokeInput(findByTestId(renderControls(baseProps()), 'ps-trim-end-input'), '75');
    invokeInput(findByTestId(renderControls(baseProps()), 'ps-trim-offset-input'), '30');
    invokeClick(findByTestId(renderControls(baseProps()), 'ps-trim-stroke-width-kf-btn'));
    invokeClick(findByTestId(renderControls(baseProps()), 'ps-trim-opacity-kf-btn'));

    expect(clip!.tracks.some((t) => t.targetNodeId === rectA.id && t.property === 'trimStart')).toBe(true);
    expect(clip!.tracks.some((t) => t.targetNodeId === rectA.id && t.property === 'trimOffset')).toBe(true);
    expect(clip!.tracks.some((t) => t.targetNodeId === rectA.id && t.property === 'strokeWidth')).toBe(true);
    expect(clip!.tracks.some((t) => t.targetNodeId === rectA.id && t.property === 'opacity')).toBe(true);

    // Open Speed Graph and Value Graph
    const withTracks = renderControls(baseProps());
    invokeClick(findByTestId(withTracks, 'ps-trim-speed-graph-btn'));
    expect(onOpenSpeedCurve).toHaveBeenLastCalledWith(rectA.id, 'trimEnd', 'speed');
    invokeClick(findByTestId(withTracks, 'ps-trim-value-graph-btn'));
    expect(onOpenSpeedCurve).toHaveBeenLastCalledWith(rectA.id, 'trimEnd', 'value');

    // Multi-Object Trim Stagger (Forward -> Reverse)
    expect(collectText(findByTestId(withTracks, 'ps-trim-stagger-order-btn'))).toBe('Forward');
    invokeInput(findByTestId(withTracks, 'ps-trim-stagger-ms-input'), '180');
    invokeClick(findByTestId(withTracks, 'ps-trim-stagger-order-btn'));

    const reversedStaggerTree = renderControls(baseProps());
    expect(collectText(findByTestId(reversedStaggerTree, 'ps-trim-stagger-order-btn'))).toBe('Reverse');
    expect(findByTestId(reversedStaggerTree, 'ps-trim-stagger-ms-input')?.props?.value).toBe(180);

    invokeClick(findByTestId(reversedStaggerTree, 'ps-trim-stagger-draw-in-btn'));
    const lastDesc = onUpdateClip.mock.calls[onUpdateClip.mock.calls.length - 1][1];
    expect(lastDesc).toBe('Apply Staggered Trim Path "draw-in" (2 shapes, 180ms)');
    expect(clip!.tracks.some((t) => t.targetNodeId === rectB.id && t.property === 'trimEnd')).toBe(true);

    // Unsupported text layer displays Trim Path hint
    const unsupportedTrim = renderControls(baseProps([textLayer.id]));
    expect(findByTestId(unsupportedTrim, 'ps-trim-preset-draw-in')).toBeNull();
    expect(collectText(unsupportedTrim)).toContain(
      'Select a Path, Rectangle, Frame, or Ellipse layer to animate Trim Path strokes.',
    );
  });
});
