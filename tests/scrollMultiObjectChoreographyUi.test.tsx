import { beforeEach, describe, expect, it, vi } from 'vitest';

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
    const index = hookState.cursor++;
    if (!(index in hookState.slots)) {
      hookState.slots[index] = typeof initial === 'function'
        ? (initial as () => unknown)()
        : initial;
    }
    const setValue = (next: unknown) => {
      hookState.slots[index] = typeof next === 'function'
        ? (next as (previous: unknown) => unknown)(hookState.slots[index])
        : next;
    };
    return [hookState.slots[index], setValue];
  }),
  useEffect: vi.fn(),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useRef: vi.fn((initial: unknown) => {
    const index = hookState.cursor++;
    if (!(index in hookState.slots)) hookState.slots[index] = { current: initial };
    return hookState.slots[index] as { current: unknown };
  }),
}));

vi.mock('preact/hooks', () => hookMocks);

import { MotionTimelineScrollControls } from '../src/app/workspace/MotionTimelineScrollControls';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import type { AnimationClip, DesignNode } from '../src/core/document/types';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
}

function expandVNode(node: unknown): unknown {
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map(expandVNode);
  const vnode = node as VNodeLike;
  if (typeof vnode.type === 'function') {
    return expandVNode((vnode.type as (props: Record<string, unknown>) => unknown)(vnode.props ?? {}));
  }
  if (vnode.props && 'children' in vnode.props) {
    return {
      ...vnode,
      props: { ...vnode.props, children: expandVNode(vnode.props.children) },
    };
  }
  return vnode;
}

function findAll(
  node: unknown,
  predicate: (vnode: VNodeLike) => boolean,
  output: VNodeLike[] = [],
): VNodeLike[] {
  if (!node || typeof node !== 'object') return output;
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, output);
    return output;
  }
  const vnode = node as VNodeLike;
  if (predicate(vnode)) output.push(vnode);
  if (vnode.props && 'children' in vnode.props) findAll(vnode.props.children, predicate, output);
  return output;
}

function findByTestId(node: unknown, testId: string): VNodeLike | null {
  return findAll(node, (vnode) => vnode.props?.['data-testid'] === testId)[0] ?? null;
}

const activeClipFixture: AnimationClip = {
  id: 'scroll-preview-clip',
  name: 'Scroll preview',
  pageId: 'page-preview',
  durationMs: 1000,
  loop: false,
  autoplay: false,
  tracks: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function renderControls(
  nodes: readonly DesignNode[],
  selectedNodeIds: readonly string[],
  onUpdateClip = vi.fn(),
  activeClip: AnimationClip | null = activeClipFixture,
): { tree: unknown; onUpdateClip: typeof onUpdateClip } {
  hookState.beginRender();
  const tree = expandVNode(MotionTimelineScrollControls({
    activeClip,
    nodes,
    selectedNodeIds,
    onUpdateClip,
    onClose: vi.fn(),
  }));
  return { tree, onUpdateClip };
}

function invokeInput(vnode: VNodeLike | null, value: string): void {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onInput ?? vnode?.props?.oninput;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { value: string } }) => void)({
    currentTarget: { value },
  });
}

function invokeChange(vnode: VNodeLike | null, value: string): void {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onChange ?? vnode?.props?.onchange;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { value: string } }) => void)({
    currentTarget: { value },
  });
}

function invokeClick(vnode: VNodeLike | null): void {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onClick ?? vnode?.props?.onclick;
  expect(typeof handler).toBe('function');
  (handler as () => void)();
}

function invokePointer(vnode: VNodeLike | null, eventName: string, event: Record<string, unknown>): void {
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.[eventName];
  expect(typeof handler).toBe('function');
  (handler as (value: Record<string, unknown>) => void)(event);
}

function fixture(): { nodes: DesignNode[]; ids: string[] } {
  const first = {
    ...createRectNode(0),
    id: 'scroll-preview-hero',
    name: 'Hero Artwork',
  } as DesignNode;
  const second = {
    ...createRectNode(1),
    id: 'scroll-preview-caption',
    name: 'Intro Caption',
  } as DesignNode;
  return { nodes: [first, second], ids: [first.id, second.id] };
}

function sceneFixture(): { nodes: DesignNode[]; ids: string[]; railId: string } {
  const viewport = { ...createFrameNode(0, 0, 800, 600), id: 'scene-viewport', name: 'Viewport' };
  const rail = { ...createFrameNode(0, 0, 2400, 600), id: 'scene-rail', parentId: viewport.id, name: 'Scene rail' };
  const first = { ...createFrameNode(0, 0, 800, 600), id: 'scene-a', parentId: rail.id, name: 'Hero' };
  const second = { ...createFrameNode(800, 0, 800, 600), id: 'scene-b', parentId: rail.id, name: 'Story' };
  const third = { ...createFrameNode(1600, 0, 800, 600), id: 'scene-c', parentId: rail.id, name: 'Final CTA' };
  return { nodes: [viewport, rail, first, second, third], ids: [first.id, second.id, third.id], railId: rail.id };
}

describe('Multi-object scroll choreography phase preview', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
  });

  it('authors a multi-scene journey with auto-balanced dwell and independent incoming easing', () => {
    const { nodes, ids } = sceneFixture();
    const onUpdateClip = vi.fn();
    const initial = renderControls(nodes, [], onUpdateClip);
    const preview = findByTestId(initial.tree, 'scroll-scene-schedule');
    expect(preview).not.toBeNull();
    const dwellInputs = ids.map((id) => findByTestId(initial.tree, `scroll-scene-dwell-${id}`));
    expect(dwellInputs).toHaveLength(3);
    expect(dwellInputs[0]?.props?.placeholder).toBe('22.67');

    invokeInput(findByTestId(initial.tree, 'scroll-scene-dwell-scene-a'), '15');
    invokeInput(findByTestId(initial.tree, 'scroll-scene-dwell-scene-c'), '25');
    invokeChange(findByTestId(initial.tree, 'scroll-scene-easing-scene-c'), 'ease-out');
    const edited = renderControls(nodes, [], onUpdateClip);
    expect(onUpdateClip).not.toHaveBeenCalled();

    invokeClick(findByTestId(edited.tree, 'scroll-scene-transition-build'));
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const createdClip = onUpdateClip.mock.calls[0][0] as AnimationClip;
    const railTrack = createdClip.tracks.find((track) => track.targetNodeId === 'scene-rail' && track.property === 'x');
    expect(railTrack?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 0], [150, 0], [310, -800], [590, -800], [750, -1600], [1000, -1600],
    ]);
    expect(railTrack?.keyframes.find((frame) => frame.timeMs === 750)?.easing).toBe('ease-out');
  });

  it('authors independent Enter durations and rebuilds the native journey without duplicating its rail track', () => {
    const { nodes } = sceneFixture();
    const onUpdateClip = vi.fn();
    const initial = renderControls(nodes, [], onUpdateClip);
    invokeInput(findByTestId(initial.tree, 'scroll-scene-dwell-scene-a'), '15');
    invokeInput(findByTestId(initial.tree, 'scroll-scene-dwell-scene-c'), '20');
    invokeInput(findByTestId(initial.tree, 'scroll-scene-enter-scene-b'), '10');
    invokeInput(findByTestId(initial.tree, 'scroll-scene-enter-scene-c'), '30');
    invokeChange(findByTestId(initial.tree, 'scroll-scene-easing-scene-c'), 'ease-out');
    const edited = renderControls(nodes, [], onUpdateClip);
    invokeClick(findByTestId(edited.tree, 'scroll-scene-transition-build'));
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const created = onUpdateClip.mock.calls[0][0] as AnimationClip;
    const firstTrack = created.tracks.find((track) => track.targetNodeId === 'scene-rail' && track.property === 'x');
    expect(firstTrack?.keyframes.map((frame) => frame.timeMs)).toEqual([0, 150, 250, 500, 800, 1000]);

    hookState.reset();
    const updateCallback = vi.fn();
    const updateView = renderControls(nodes, [], updateCallback, created);
    expect(findByTestId(updateView.tree, 'scroll-scene-transition-build')?.props?.children).toContain('Update');
    invokeClick(findByTestId(updateView.tree, 'scroll-scene-transition-build'));
    expect(updateCallback).toHaveBeenCalledTimes(1);
    const rebuilt = updateCallback.mock.calls[0][0] as AnimationClip;
    expect(rebuilt.tracks.filter((track) => track.targetNodeId === 'scene-rail' && track.property === 'x')).toHaveLength(1);
  });

  it('drags a scene boundary to resize only the two adjacent phases', () => {
    const { nodes } = sceneFixture();
    const { tree } = renderControls(nodes, []);
    const track = findByTestId(tree, 'scroll-scene-schedule-track');
    expect(findByTestId(tree, 'scroll-scene-boundary-dwell-enter-scene-a')).not.toBeNull();
    const capture = vi.fn();
    const currentTarget = {
      getBoundingClientRect: () => ({ width: 100, left: 0 }),
      setPointerCapture: capture,
    };
    invokePointer(track, 'onPointerDown', {
      target: { closest: () => ({ dataset: { sceneBoundaryType: 'dwell-enter', sceneBoundaryIndex: '0' } }) },
      currentTarget,
      pointerId: 7,
      clientX: 22.67,
      preventDefault: vi.fn(),
    });
    invokePointer(track, 'onPointerMove', {
      currentTarget,
      pointerId: 7,
      clientX: 27.67,
    });
    const moved = renderControls(nodes, []);
    expect(findByTestId(moved.tree, 'scroll-scene-dwell-scene-a')?.props?.value).toBe('27.67');
    expect(findByTestId(moved.tree, 'scroll-scene-enter-scene-b')?.props?.value).toBe('11');
    expect(capture).toHaveBeenCalledWith(7);
    invokePointer(findByTestId(moved.tree, 'scroll-scene-schedule-track'), 'onPointerUp', {
      currentTarget: { hasPointerCapture: () => true, releasePointerCapture: vi.fn() },
      pointerId: 7,
    });
  });

  it('blocks building a scene journey when explicit dwell exceeds the available timeline', () => {
    const { nodes, ids } = sceneFixture();
    const initial = renderControls(nodes, []);
    invokeInput(findByTestId(initial.tree, `scroll-scene-dwell-${ids[0]}`), '80');
    const edited = renderControls(nodes, []);
    const buildButton = findByTestId(edited.tree, 'scroll-scene-transition-build');
    expect(buildButton?.props?.disabled).toBe(true);
    const schedule = findByTestId(edited.tree, 'scroll-scene-schedule');
    const errors = findAll(schedule, (vnode) => vnode.props?.role === 'status');
    expect(errors[0]?.props?.children).toBeDefined();
  });

  it('renders Move, Hold, Zoom and Fade rows in Canvas selection order', () => {
    const { nodes, ids } = fixture();
    const { tree } = renderControls(nodes, ids);
    const preview = findByTestId(tree, 'scroll-multi-preview');
    expect(preview).not.toBeNull();

    const rows = findAll(tree, (vnode) => typeof vnode.props?.['data-preview-object'] === 'string');
    expect(rows.map((row) => row.props?.['data-preview-object'])).toEqual(ids);

    const phases = findAll(tree, (vnode) => typeof vnode.props?.['data-preview-phase'] === 'string');
    expect(phases.map((phase) => phase.props?.['data-preview-phase'])).toEqual([
      'move', 'hold', 'zoom', 'fade',
      'move', 'hold', 'zoom', 'fade',
    ]);
    expect(phases[4].props?.style).toMatchObject({ left: '6%' });
  });

  it('edits an individual object timeline and writes phase-specific easing to native tracks', () => {
    const { nodes, ids } = fixture();
    const onUpdateClip = vi.fn();
    const initial = renderControls(nodes, ids, onUpdateClip);
    invokeInput(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-delay`), '3');
    invokeInput(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-move`), '10');
    invokeInput(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-hold`), '5');
    invokeInput(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-zoom`), '15');
    invokeInput(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-fade`), '20');
    invokeChange(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-moveEasing`), 'ease-out');
    invokeChange(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-zoomEasing`), 'spring-gentle');
    invokeChange(findByTestId(initial.tree, `scroll-multi-object-${ids[0]}-fadeEasing`), 'bounce-out');

    const edited = renderControls(nodes, ids, onUpdateClip);
    const firstRowPhases = findAll(edited.tree, (vnode) =>
      typeof vnode.props?.['data-preview-phase'] === 'string',
    ).slice(0, 4);
    expect(firstRowPhases[0].props?.style).toMatchObject({ left: '3%', width: '10%' });
    expect(firstRowPhases[2].props?.style).toMatchObject({ left: '18%', width: '15%' });
    expect(firstRowPhases[0].props?.['data-preview-easing']).toBe('ease-out');
    expect(firstRowPhases[2].props?.['data-preview-easing']).toBe('spring-gentle');
    expect(firstRowPhases[3].props?.['data-preview-easing']).toBe('bounce-out');
    expect(onUpdateClip).not.toHaveBeenCalled();

    invokeClick(findByTestId(edited.tree, 'scroll-multi-build'));
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const createdClip = onUpdateClip.mock.calls[0][0] as AnimationClip;
    const trackFor = (nodeId: string, property: string) =>
      createdClip.tracks.find((track) => track.targetNodeId === nodeId && track.property === property);
    expect(trackFor(ids[0], 'y')?.keyframes.find((frame) => frame.timeMs === 130)?.easing).toBe('ease-out');
    expect(trackFor(ids[0], 'scale')?.keyframes.find((frame) => frame.timeMs === 330)?.easing).toBe('spring-gentle');
    expect(trackFor(ids[0], 'opacity')?.keyframes.find((frame) => frame.timeMs === 530)?.easing).toBe('bounce-out');
  });

  it('drags phase ends and object delays directly on the timeline without writing native tracks', () => {
    const { nodes, ids } = fixture();
    const onUpdateClip = vi.fn();
    const initial = renderControls(nodes, ids, onUpdateClip);
    const track = findByTestId(initial.tree, `scroll-multi-track-${ids[0]}`);
    const captureTarget = {
      dataset: { scrollObjectTrack: ids[0] },
      getBoundingClientRect: () => ({ width: 200 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
    };
    const moveHandle = { dataset: { scrollDragEdge: 'end', scrollDragPhase: 'move' } };
    invokePointer(track, 'onPointerDown', {
      target: { closest: () => moveHandle },
      currentTarget: captureTarget,
      pointerId: 41,
      clientX: 100,
      preventDefault: vi.fn(),
    });
    expect(captureTarget.setPointerCapture).toHaveBeenCalledWith(41);

    const draggingMove = renderControls(nodes, ids, onUpdateClip);
    invokePointer(findByTestId(draggingMove.tree, `scroll-multi-track-${ids[0]}`), 'onPointerMove', {
      target: moveHandle,
      currentTarget: captureTarget,
      pointerId: 41,
      clientX: 120,
    });
    const moved = renderControls(nodes, ids, onUpdateClip);
    const movedPhases = findAll(moved.tree, (vnode) =>
      typeof vnode.props?.['data-preview-phase'] === 'string',
    ).slice(0, 4);
    expect(movedPhases[0].props?.style).toMatchObject({ width: '32%' });
    expect(movedPhases[1].props?.style).toMatchObject({ left: '32%' });
    expect(onUpdateClip).not.toHaveBeenCalled();

    const delayTrack = findByTestId(moved.tree, `scroll-multi-track-${ids[0]}`);
    const delayHandle = { dataset: { scrollDragEdge: 'start', scrollDragPhase: 'move' } };
    invokePointer(delayTrack, 'onPointerDown', {
      target: { closest: () => delayHandle },
      currentTarget: captureTarget,
      pointerId: 42,
      clientX: 100,
      preventDefault: vi.fn(),
    });
    const draggingDelay = renderControls(nodes, ids, onUpdateClip);
    invokePointer(findByTestId(draggingDelay.tree, `scroll-multi-track-${ids[0]}`), 'onPointerMove', {
      target: delayHandle,
      currentTarget: captureTarget,
      pointerId: 42,
      clientX: 120,
    });
    const delayed = renderControls(nodes, ids, onUpdateClip);
    const delayedMove = findAll(delayed.tree, (vnode) => vnode.props?.['data-preview-phase'] === 'move')[0];
    expect(delayedMove.props?.style).toMatchObject({ left: '10%' });
    expect(onUpdateClip).not.toHaveBeenCalled();
  });

  it('moves a phase block with its downstream phases while preserving durations until Create', () => {
    const { nodes, ids } = fixture();
    const onUpdateClip = vi.fn();
    const initial = renderControls(nodes, ids, onUpdateClip);
    const zoomBody = { dataset: { scrollPhaseBody: 'zoom' } };
    const track = findByTestId(initial.tree, `scroll-multi-track-${ids[0]}`);
    const captureTarget = {
      dataset: { scrollObjectTrack: ids[0] },
      getBoundingClientRect: () => ({ width: 200 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: () => true,
      releasePointerCapture: vi.fn(),
    };
    invokePointer(track, 'onPointerDown', {
      target: { closest: (selector: string) => selector === '[data-scroll-phase-body]' ? zoomBody : null },
      currentTarget: captureTarget,
      pointerId: 51,
      clientX: 100,
      preventDefault: vi.fn(),
    });
    expect(captureTarget.setPointerCapture).toHaveBeenCalledWith(51);

    const dragging = renderControls(nodes, ids, onUpdateClip);
    invokePointer(findByTestId(dragging.tree, `scroll-multi-track-${ids[0]}`), 'onPointerMove', {
      target: zoomBody,
      currentTarget: captureTarget,
      pointerId: 51,
      clientX: 110,
    });
    const moved = renderControls(nodes, ids, onUpdateClip);
    const phases = findAll(moved.tree, (vnode) =>
      typeof vnode.props?.['data-preview-phase'] === 'string',
    ).slice(0, 4);
    expect(phases[0].props?.style).toMatchObject({ left: '0%', width: '22%' });
    expect(phases[1].props?.style).toMatchObject({ left: '22%', width: '12%' });
    expect(phases[2].props?.style).toMatchObject({ left: '39%', width: '24%' });
    expect(phases[3].props?.style).toMatchObject({ left: '63%', width: '20%' });
    expect(onUpdateClip).not.toHaveBeenCalled();

    invokeClick(findByTestId(moved.tree, 'scroll-multi-build'));
    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const createdClip = onUpdateClip.mock.calls[0][0] as AnimationClip;
    const trackFor = (nodeId: string, property: string) =>
      createdClip.tracks.find((track) => track.targetNodeId === nodeId && track.property === property);
    expect(trackFor(ids[0], 'scale')?.keyframes.find((frame) => frame.timeMs === 390)?.value).toBe(1);
    expect(trackFor(ids[0], 'scale')?.keyframes.find((frame) => frame.timeMs === 630)?.value).toBe(1.25);
    expect(trackFor(ids[0], 'opacity')?.keyframes.find((frame) => frame.timeMs === 630)?.value).toBe(1);
    expect(trackFor(ids[0], 'opacity')?.keyframes.find((frame) => frame.timeMs === 830)?.value).toBe(0);
  });

  it('updates the stagger visualization immediately without creating native tracks', () => {
    const { nodes, ids } = fixture();
    const onUpdateClip = vi.fn();
    const first = renderControls(nodes, ids, onUpdateClip);
    invokeInput(findByTestId(first.tree, 'scroll-multi-stagger'), '12');
    const second = renderControls(nodes, ids, onUpdateClip);

    const phases = findAll(second.tree, (vnode) => vnode.props?.['data-preview-phase'] === 'move');
    expect(phases).toHaveLength(2);
    expect(phases[1].props?.style).toMatchObject({ left: '12%' });
    expect(onUpdateClip).not.toHaveBeenCalled();
  });

  it('extends the preview beyond the clip end when the schedule exceeds 100 percent', () => {
    const { nodes, ids } = fixture();
    const { tree } = renderControls(nodes, ids);
    invokeInput(findByTestId(tree, 'scroll-multi-move'), '50');
    invokeInput(findByTestId(tree, 'scroll-multi-hold'), '30');
    invokeInput(findByTestId(tree, 'scroll-multi-zoom'), '30');
    invokeInput(findByTestId(tree, 'scroll-multi-fade'), '20');
    const rerendered = renderControls(nodes, ids);

    expect(findAll(rerendered.tree, (vnode) =>
      typeof vnode.props?.['data-preview-phase'] === 'string',
    ).length).toBe(8);
    const previewContent = findByTestId(rerendered.tree, 'scroll-multi-preview-content');
    expect(previewContent?.props?.style).toMatchObject({ width: '150%' });
    const clipEndMarker = findAll(rerendered.tree, (vnode) =>
      vnode.props?.['aria-label'] === 'Clip end at 100 percent',
    );
    expect(clipEndMarker[0]?.props?.style).toMatchObject({ left: '66.66666666666666%' });
  });
});
