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
}));

vi.mock('preact/hooks', () => hookMocks);

import { MotionTimelineScrollControls } from '../src/app/workspace/MotionTimelineScrollControls';
import { createRectNode } from '../src/core/document/factory';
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
): { tree: unknown; onUpdateClip: typeof onUpdateClip } {
  hookState.beginRender();
  const tree = expandVNode(MotionTimelineScrollControls({
    activeClip: activeClipFixture,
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

describe('Multi-object scroll choreography phase preview', () => {
  beforeEach(() => {
    hookState.reset();
    vi.clearAllMocks();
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
