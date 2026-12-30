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

import { createFrameNode, createRectNode } from '../src/core/document/factory';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import type { BorderLineStyle, DesignNode } from '../src/core/document/types';
import { InspectorAppearanceSection } from '../src/app/workspace/InspectorAppearanceSection';
import { NodeShape } from '../src/engines/canvas/artwork';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown> & { children?: unknown };
}

function collectNativeElements(node: unknown, out: VNodeLike[] = []): VNodeLike[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectNativeElements(item, out);
    return out;
  }
  const vnode = node as VNodeLike;
  if (typeof vnode.type === 'string') out.push(vnode);
  const children = vnode.props?.children;
  if (children !== undefined && children !== null) collectNativeElements(children, out);
  return out;
}

function renderGlobalStroke(node: DesignNode): VNodeLike {
  const elements = collectNativeElements(NodeShape({ node: node as never }));
  const stroke = elements.find((element) =>
    element.props?.['data-folio-anim-stroke-target'] === 'true' &&
    Number(element.props?.['stroke-width'] ?? element.props?.['strokeWidth'] ?? 0) > 0,
  );
  if (!stroke) throw new Error('Rendered SVG stroke element was not found.');
  return stroke;
}

function makeInspectorNode() {
  const node = createRectNode(0);
  return {
    ...node,
    style: {
      ...node.style,
      stroke: '#243247',
      strokeWidth: 2,
      strokeStyle: 'dashed' as const,
      strokeDasharray: '8 5',
    },
  };
}

describe('All-mode Border & Stroke line style', () => {
  it.each([
    ['solid', ''],
    ['dashed', '8 5'],
    ['dotted', '2 4'],
  ] as const)('writes a concrete dash value when %s is selected', (lineStyle, expectedDash) => {
    const onUpdateSelected = vi.fn();
    const onUpdateSelectedStyle = vi.fn();
    const onCommitEdit = vi.fn();
    const selectedNode = makeInspectorNode();
    const tree = InspectorAppearanceSection({
      selectedNode,
      activeState: 'default',
      designTokens: createDefaultDesignTokens(),
      defaultFillColor: '#00E5FF',
      onUpdateSelected,
      onUpdateSelectedStyle,
      onCommitEdit,
    });

    const selector = collectNativeElements(tree).find(
      (element) => element.type === 'select' && element.props?.['aria-label'] === 'Border line style',
    );
    expect(selector).toBeDefined();
    const onChange = selector?.props?.onChange as
      | ((event: { currentTarget: { value: string } }) => void)
      | undefined;
    expect(onChange).toBeTypeOf('function');

    onChange!({ currentTarget: { value: lineStyle } });
    expect(onUpdateSelectedStyle).toHaveBeenCalledWith({
      strokeStyle: lineStyle,
      strokeDasharray: expectedDash,
    });
    expect(onUpdateSelected).not.toHaveBeenCalled();
    expect(onCommitEdit).toHaveBeenCalledTimes(1);
  });

  it('renders explicit Solid without dashing a Section frame or inheriting a stale legacy pattern', () => {
    const frame = createFrameNode(0);
    frame.isSection = true;
    frame.style = {
      ...frame.style,
      stroke: '#243247',
      strokeWidth: 2,
      strokeStyle: 'solid',
      strokeDasharray: '8 5',
    };

    expect(renderGlobalStroke(frame).props?.['stroke-dasharray']).toBeUndefined();
  });

  it.each([
    ['dashed', '8 5'],
    ['dotted', '2 4'],
  ] as const)('preserves explicit %s on a Section frame', (lineStyle, expectedDash) => {
    const frame = createFrameNode(0);
    frame.isSection = true;
    frame.style = {
      ...frame.style,
      stroke: '#243247',
      strokeWidth: 2,
      strokeStyle: lineStyle as BorderLineStyle,
      strokeDasharray: expectedDash,
    };

    expect(renderGlobalStroke(frame).props?.['stroke-dasharray']).toBe(expectedDash);
  });

  it('preserves the legacy Section frame guide when no explicit line style exists', () => {
    const frame = createFrameNode(0);
    frame.isSection = true;
    frame.style = {
      ...frame.style,
      stroke: '#243247',
      strokeWidth: 2,
      strokeStyle: undefined,
      strokeDasharray: undefined,
    };

    expect(renderGlobalStroke(frame).props?.['stroke-dasharray']).toBe('6 4');
  });
});
