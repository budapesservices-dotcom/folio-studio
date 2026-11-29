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
    const idx = hookState.cursor++;
    if (!(idx in hookState.slots)) {
      hookState.slots[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    }
    const setValue = (next: unknown) => {
      hookState.slots[idx] = typeof next === 'function'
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

import { NodeLogicNodeFields } from '../src/app/workspace/NodeLogicNodeFields';
import { createRectNode } from '../src/core/document/factory';
import type { LogicGraph, LogicNode, RectNode } from '../src/core/document/types';
import {
  createLogicGraph,
  createLogicNode,
  parseSetLayerActionsConfig,
  serializeSetLayerActionsConfig,
  SET_LAYER_ACTIONS_FIELD,
} from '../src/engines/prototype';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
}

function findByTestId(node: unknown, testId: string): VNodeLike | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  const vnode = node as VNodeLike;
  if (vnode.props && vnode.props['data-testid'] === testId) {
    return vnode;
  }
  if (vnode.props && 'children' in vnode.props) {
    return findByTestId(vnode.props.children, testId);
  }
  return null;
}

function collectText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join('');
  if (typeof node === 'object') {
    const vnode = node as VNodeLike;
    if (vnode.props && 'children' in vnode.props) {
      return collectText(vnode.props.children);
    }
  }
  return '';
}

function makeRect(id: string, name: string): RectNode {
  return { ...createRectNode(1), id, name };
}

function renderFields(args: {
  node: LogicNode;
  graph: LogicGraph;
  scopedAstNodes: RectNode[];
  onUpdateNodeData: (nodeId: string, patch: Record<string, string | number | boolean | null>) => void;
  onToggleTransformPreview?: (logicNodeId: string | null) => void;
}) {
  hookState.beginRender();
  return NodeLogicNodeFields({
    node: args.node,
    graph: args.graph,
    scopedAstNodes: args.scopedAstNodes,
    availableVariables: [],
    components: [],
    pages: [],
    themes: [],
    animations: [],
    onChangeTab: vi.fn(),
    onUpdateNodeData: args.onUpdateNodeData,
    activeTransformPreviewNodeId: null,
    onToggleTransformPreview: args.onToggleTransformPreview,
  });
}

describe('Multi-Action Set Layer UI — Add, Expand, Collapse & Legacy Preservation', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('keeps legacy Set Layer edits in legacy mode, and upgrades cleanly on + Add Property and + Add Target', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');
    let currentNode = createLogicNode({
      id: 'ln-set-1',
      type: 'action.set-layer',
      x: 100,
      y: 100,
      data: {
        targetMode: 'override',
        targetNodeId: 'box-a',
        property: 'fill',
        fill: '#2563eb',
        transitionMs: 150,
        transitionEasing: 'ease-out',
      },
    });
    const graph = createLogicGraph({
      id: 'g-1',
      name: 'Main',
      scope: 'page',
      targetId: 'page-1',
      nodes: [currentNode],
      connections: [],
    });

    const patches: Array<Record<string, string | number | boolean | null>> = [];
    const onUpdateNodeData = vi.fn((_id: string, patch: Record<string, string | number | boolean | null>) => {
      patches.push(patch);
      currentNode = { ...currentNode, data: { ...currentNode.data, ...patch } };
    });

    // 1. Initial legacy render shows Target 1 + Property 1 + Add Property + Add Target
    const tree1 = renderFields({ node: currentNode, graph, scopedAstNodes: [boxA, boxB], onUpdateNodeData });
    expect(findByTestId(tree1, 'nl-set-layer-multi-editor')).toBeTruthy();
    expect(findByTestId(tree1, 'nl-set-layer-target-card-target-1')).toBeTruthy();
    expect(findByTestId(tree1, 'nl-set-layer-prop-card-target-1-prop-1')).toBeTruthy();
    expect(findByTestId(tree1, 'nl-set-layer-expand-all')).toBeNull(); // hidden for single target + single prop

    // 2. Clicking + Add Property upgrades cleanly to actionsJson v1 with 2 non-duplicate properties
    const addPropBtn = findByTestId(tree1, 'nl-set-layer-add-property-target-1');
    expect(addPropBtn).toBeTruthy();
    (addPropBtn?.props?.onClick as () => void)();

    expect(patches).toHaveLength(1);
    const parsedAfterProp = parseSetLayerActionsConfig(currentNode.data);
    expect(parsedAfterProp.mode).toBe('multi');
    if (parsedAfterProp.mode === 'multi') {
      expect(parsedAfterProp.config.targets).toHaveLength(1);
      expect(parsedAfterProp.config.targets[0].properties).toHaveLength(2);
      expect(parsedAfterProp.config.targets[0].properties[0].property).toBe('fill');
      expect(parsedAfterProp.config.targets[0].properties[0].fill).toBe('#2563eb');
      expect(parsedAfterProp.config.targets[0].properties[1].property).not.toBe('fill');
    }

    // 3. Re-render shows Expand All / Collapse All toolbar and allows + Add Target
    const tree2 = renderFields({ node: currentNode, graph, scopedAstNodes: [boxA, boxB], onUpdateNodeData });
    expect(findByTestId(tree2, 'nl-set-layer-expand-all')).toBeTruthy();
    expect(findByTestId(tree2, 'nl-set-layer-collapse-all')).toBeTruthy();

    const addTargetBtn = findByTestId(tree2, 'nl-set-layer-add-target');
    expect(addTargetBtn).toBeTruthy();
    (addTargetBtn?.props?.onClick as () => void)();

    const parsedAfterTarget = parseSetLayerActionsConfig(currentNode.data);
    expect(parsedAfterTarget.mode).toBe('multi');
    if (parsedAfterTarget.mode === 'multi') {
      expect(parsedAfterTarget.config.targets).toHaveLength(2);
      expect(parsedAfterTarget.config.targets[0].target.targetNodeId).toBe('box-a');
      expect(parsedAfterTarget.config.targets[1].target.targetNodeId).toBe('box-b');
      expect(parsedAfterTarget.config.targets[1].id).toBe('target-2');
    }
  });

  it('toggles Collapse/Expand on Target and Property cards using local UI state without mutating node data', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');
    const actionsJson = serializeSetLayerActionsConfig({
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
          properties: [
            { id: 'prop-1', property: 'fill', fill: '#ef4444' },
            { id: 'prop-2', property: 'opacity', opacity: 0.5 },
          ],
        },
        {
          id: 'target-2',
          target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'text', text: 'Done' }],
        },
      ],
    });
    const node = createLogicNode({
      id: 'ln-collapse',
      type: 'action.set-layer',
      x: 0,
      y: 0,
      data: { [SET_LAYER_ACTIONS_FIELD]: actionsJson },
    });
    const graph = createLogicGraph({
      id: 'g-1',
      name: 'Main',
      scope: 'page',
      targetId: 'page-1',
      nodes: [node],
      connections: [],
    });
    const onUpdateNodeData = vi.fn();

    // Initially expanded
    const t1 = renderFields({ node, graph, scopedAstNodes: [boxA, boxB], onUpdateNodeData });
    const targetToggle1 = findByTestId(t1, 'nl-set-layer-target-toggle-target-1');
    expect(targetToggle1?.props?.['aria-expanded']).toBe(true);
    expect(findByTestId(t1, 'nl-set-layer-target-summary-target-1')).toBeNull();

    // Collapse Target 1 -> shows compact summary and does NOT mutate project data
    (targetToggle1?.props?.onClick as () => void)();
    expect(onUpdateNodeData).not.toHaveBeenCalled();

    const t2 = renderFields({ node, graph, scopedAstNodes: [boxA, boxB], onUpdateNodeData });
    expect(findByTestId(t2, 'nl-set-layer-target-toggle-target-1')?.props?.['aria-expanded']).toBe(false);
    const summaryEl = findByTestId(t2, 'nl-set-layer-target-summary-target-1');
    expect(summaryEl).toBeTruthy();
    expect(collectText(summaryEl)).toContain('#ef4444');
    expect(collectText(summaryEl)).toContain('0.5');

    // Collapse All collapses Target 2 too; Expand All restores both
    const collapseAllBtn = findByTestId(t2, 'nl-set-layer-collapse-all');
    (collapseAllBtn?.props?.onClick as () => void)();
    const t3 = renderFields({ node, graph, scopedAstNodes: [boxA, boxB], onUpdateNodeData });
    expect(findByTestId(t3, 'nl-set-layer-target-toggle-target-2')?.props?.['aria-expanded']).toBe(false);

    const expandAllBtn = findByTestId(t3, 'nl-set-layer-expand-all');
    (expandAllBtn?.props?.onClick as () => void)();
    const t4 = renderFields({ node, graph, scopedAstNodes: [boxA, boxB], onUpdateNodeData });
    expect(findByTestId(t4, 'nl-set-layer-target-toggle-target-1')?.props?.['aria-expanded']).toBe(true);
    expect(findByTestId(t4, 'nl-set-layer-target-toggle-target-2')?.props?.['aria-expanded']).toBe(true);
    expect(onUpdateNodeData).not.toHaveBeenCalled();
  });

  it('renders an inline error alert banner without crashing when actionsJson is corrupt', () => {
    const boxA = makeRect('box-a', 'Box A');
    const node = createLogicNode({
      id: 'ln-corrupt',
      type: 'action.set-layer',
      x: 0,
      y: 0,
      data: { [SET_LAYER_ACTIONS_FIELD]: '{corrupt-json' },
    });
    const graph = createLogicGraph({
      id: 'g-1',
      name: 'Main',
      scope: 'page',
      targetId: 'page-1',
      nodes: [node],
      connections: [],
    });
    const onUpdateNodeData = vi.fn();
    const tree = renderFields({ node, graph, scopedAstNodes: [boxA], onUpdateNodeData });

    const banner = findByTestId(tree, 'nl-set-layer-invalid-banner');
    expect(banner).toBeTruthy();
    expect(banner?.props?.role).toBe('alert');
    expect(findByTestId(tree, 'nl-set-layer-reset-invalid')).toBeTruthy();
  });
});
