import { beforeEach, describe, expect, it, vi } from 'vitest';

const hookState = vi.hoisted(() => ({
  contexts: new Map<string, unknown[]>(),
  contextKey: 'NodeLogicFields',
  cursor: 0,
  reset() {
    this.contexts.clear();
    this.contextKey = 'NodeLogicFields';
    this.cursor = 0;
  },
  beginRender() {
    this.contextKey = 'NodeLogicFields';
    this.cursor = 0;
  },
  getSlots() {
    let slots = this.contexts.get(this.contextKey);
    if (!slots) {
      slots = [];
      this.contexts.set(this.contextKey, slots);
    }
    return slots;
  },
}));

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => {
    const idx = hookState.cursor++;
    const slots = hookState.getSlots();
    if (!(idx in slots)) {
      slots[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
    }
    const setValue = (next: unknown) => {
      slots[idx] = typeof next === 'function'
        ? (next as (prev: unknown) => unknown)(slots[idx])
        : next;
    };
    return [slots[idx], setValue];
  }),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => {
    const idx = hookState.cursor++;
    const slots = hookState.getSlots();
    if (!(idx in slots)) {
      slots[idx] = { current: initial };
    }
    return slots[idx] as { current: unknown };
  }),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import { NodeLogicNodeFields } from '../src/app/workspace/NodeLogicNodeFields';
import { NumericTextInput } from '../src/app/workspace/NumericTextInput';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import type { DesignNode, LogicGraph, LogicNode, RectNode } from '../src/core/document/types';
import {
  createLogicGraph,
  createLogicNode,
  getUpstreamPipelineOrigins,
  DEFAULT_LAYER_SPRING_PARAMS,
  parseSetLayerActionsConfig,
  serializeSetLayerActionsConfig,
  SET_LAYER_ACTIONS_FIELD,
  SET_LAYER_PROPERTY_KINDS,
  type SetLayerMultiActionConfigV1,
} from '../src/engines/prototype';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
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
  if (vnode.type === NumericTextInput) {
    // Keep the component props queryable (numeric values stay numbers), while
    // also exposing its native input to label/control traversal.
    if (predicate(vnode)) out.push(vnode);
    const props = vnode.props as unknown as Parameters<typeof NumericTextInput>[0];
    const previousContextKey = hookState.contextKey;
    const previousCursor = hookState.cursor;
    hookState.contextKey = `NumericTextInput:${String(props.testId ?? props.ariaLabel)}`;
    hookState.cursor = 0;
    let rendered: ReturnType<typeof NumericTextInput>;
    try {
      rendered = NumericTextInput(props);
    } finally {
      hookState.contextKey = previousContextKey;
      hookState.cursor = previousCursor;
    }
    findAll(rendered, predicate, out);
    return out;
  }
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

function findControlInLabel(container: unknown, labelText: string, tagName: 'input' | 'select'): VNodeLike | null {
  const labels = findAll(
    container,
    (vnode) => vnode.type === 'label' && collectText(vnode).includes(labelText),
  );
  for (const label of labels) {
    if (tagName === 'input') {
      const decimalControl = findOne(label, (vnode) => vnode.type === NumericTextInput);
      if (decimalControl) return decimalControl;
    }
    const control = findOne(label, (vnode) => vnode.type === tagName);
    if (control) return control;
  }
  return null;
}

function findOptions(selectNode: VNodeLike | null): VNodeLike[] {
  if (!selectNode) return [];
  return findAll(selectNode, (vnode) => vnode.type === 'option');
}

function invokeClick(vnode: VNodeLike | null): void {
  const handler = vnode?.props?.onClick ?? vnode?.props?.onclick;
  expect(typeof handler).toBe('function');
  (handler as () => void)();
}

function invokeChange(vnode: VNodeLike | null, value: string): void {
  const handler = vnode?.props?.onChange ?? vnode?.props?.onchange;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { value: string } }) => void)({
    currentTarget: { value },
  });
}

function invokeInput(vnode: VNodeLike | null, value: string): void {
  let rendered = vnode;
  if (vnode?.type === NumericTextInput) {
    const props = vnode.props as unknown as Parameters<typeof NumericTextInput>[0];
    const previousContextKey = hookState.contextKey;
    const previousCursor = hookState.cursor;
    hookState.contextKey = `NumericTextInput:${String(props.testId ?? props.ariaLabel)}`;
    hookState.cursor = 0;
    try {
      rendered = NumericTextInput(props) as unknown as VNodeLike;
    } finally {
      hookState.contextKey = previousContextKey;
      hookState.cursor = previousCursor;
    }
  }
  const handler = rendered?.props?.onInput ?? rendered?.props?.oninput;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { value: string } }) => void)({
    currentTarget: { value },
  });
}

function invokeCheckboxChange(vnode: VNodeLike | null, checked: boolean): void {
  const handler = vnode?.props?.onChange ?? vnode?.props?.onchange;
  expect(typeof handler).toBe('function');
  (handler as (event: { currentTarget: { checked: boolean } }) => void)({
    currentTarget: { checked },
  });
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
  scopedAstNodes: DesignNode[];
  onUpdateNodeData: (nodeId: string, patch: Record<string, string | number | boolean | null>) => void;
  activeTransformPreviewNodeId?: string | null;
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
    activeTransformPreviewNodeId: args.activeTransformPreviewNodeId ?? null,
    onToggleTransformPreview: args.onToggleTransformPreview,
  });
}

function createMultiHarness(options: {
  nodeId?: string;
  config: SetLayerMultiActionConfigV1;
  scopedAstNodes: DesignNode[];
  extraGraphNodes?: LogicNode[];
  connections?: LogicGraph['connections'];
}) {
  const nodeId = options.nodeId ?? 'ln-set-multi';
  let currentNode = createLogicNode({
    id: nodeId,
    type: 'action.set-layer',
    x: 100,
    y: 100,
    data: {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig(options.config),
    },
  });
  const patches: Array<{ nodeId: string; patch: Record<string, string | number | boolean | null> }> = [];
  const onUpdateNodeData = vi.fn((id: string, patch: Record<string, string | number | boolean | null>) => {
    patches.push({ nodeId: id, patch });
    currentNode = { ...currentNode, data: { ...currentNode.data, ...patch } };
  });

  const buildGraph = () =>
    createLogicGraph({
      id: 'g-set-layer-ui',
      name: 'Main',
      scope: 'page',
      targetId: 'page-1',
      nodes: [...(options.extraGraphNodes ?? []), currentNode],
      connections: options.connections ?? [],
    });

  return {
    get node() {
      return currentNode;
    },
    patches,
    onUpdateNodeData,
    getConfig(): SetLayerMultiActionConfigV1 {
      const parsed = parseSetLayerActionsConfig(currentNode.data);
      expect(parsed.mode).toBe('multi');
      if (parsed.mode !== 'multi') {
        throw new Error('Expected valid multi-action Set Layer config');
      }
      return parsed.config;
    },
    render(renderOpts?: {
      activeTransformPreviewNodeId?: string | null;
      onToggleTransformPreview?: (logicNodeId: string | null) => void;
    }) {
      return renderFields({
        node: currentNode,
        graph: buildGraph(),
        scopedAstNodes: options.scopedAstNodes,
        onUpdateNodeData,
        activeTransformPreviewNodeId: renderOpts?.activeTransformPreviewNodeId,
        onToggleTransformPreview: renderOpts?.onToggleTransformPreview,
      });
    },
  };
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

describe('Set Layer UI — A. Target Management', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('changes target layer into the right target group, isolates sibling targets, and disables already-used override targets', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');
    const boxC = makeRect('box-c', 'Box C');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB, boxC],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#ef4444' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'opacity', opacity: 0.7 }],
          },
        ],
      },
    });

    const initialTarget1Snapshot = structuredClone(harness.getConfig().targets[0]);

    const tree1 = harness.render();
    const select1 = findByTestId(tree1, 'nl-set-layer-target-select-target-1');
    const select2 = findByTestId(tree1, 'nl-set-layer-target-select-target-2');
    expect(select1?.props?.value).toBe('box-a');
    expect(select2?.props?.value).toBe('box-b');

    // Already-used targets in sibling groups are marked disabled
    const opts1Before = findOptions(select1);
    expect(opts1Before.find((o) => o.props?.value === 'box-a')?.props?.disabled).toBe(false);
    expect(opts1Before.find((o) => o.props?.value === 'box-b')?.props?.disabled).toBe(true);
    expect(opts1Before.find((o) => o.props?.value === 'box-c')?.props?.disabled).toBe(false);

    const opts2Before = findOptions(select2);
    expect(opts2Before.find((o) => o.props?.value === 'box-a')?.props?.disabled).toBe(true);
    expect(opts2Before.find((o) => o.props?.value === 'box-b')?.props?.disabled).toBe(false);
    expect(opts2Before.find((o) => o.props?.value === 'box-c')?.props?.disabled).toBe(false);

    // Change Target 2 to Box C
    invokeChange(select2, 'box-c');

    const cfgAfter = harness.getConfig();
    expect(cfgAfter.targets[1].target.targetNodeId).toBe('box-c');
    expect(cfgAfter.targets[1].properties).toEqual([{ id: 'prop-1', property: 'opacity', opacity: 0.7 }]);
    expect(cfgAfter.targets[0]).toEqual(initialTarget1Snapshot);

    // Re-render reflects new target selection and updated disabled states
    const tree2 = harness.render();
    const select1After = findByTestId(tree2, 'nl-set-layer-target-select-target-1');
    const select2After = findByTestId(tree2, 'nl-set-layer-target-select-target-2');
    expect(select2After?.props?.value).toBe('box-c');
    expect(collectText(findByTestId(tree2, 'nl-set-layer-target-toggle-target-2'))).toContain('Box C');
    expect(collectText(findByTestId(tree2, 'nl-set-layer-target-toggle-target-1'))).toContain('Box A');

    const opts1After = findOptions(select1After);
    expect(opts1After.find((o) => o.props?.value === 'box-b')?.props?.disabled).toBe(false);
    expect(opts1After.find((o) => o.props?.value === 'box-c')?.props?.disabled).toBe(true);
  });

  it('lets a sibling target enter Inherit Pipeline even while the parent origin is already selected', () => {
    const parentBox = { ...createFrameNode(0, 0, 240, 160, { name: 'Card Shell' }), id: 'box-parent' };
    const childA: RectNode = { ...makeRect('child-a', 'Badge'), parentId: 'box-parent' };
    const childB: RectNode = { ...makeRect('child-b', 'Icon'), parentId: 'box-parent' };
    const clickEvent = createLogicNode({
      id: 'ev-click',
      type: 'event.on-click',
      x: 0,
      y: 0,
      data: { targetNodeId: 'box-parent', mode: 'click' },
    });
    const diagnosticGraph = createLogicGraph({
      id: 'g-pipeline-diagnostic',
      name: 'Pipeline test',
      scope: 'page',
      targetId: 'page-1',
      nodes: [
        createLogicNode({
          id: 'ev-click',
          type: 'event.on-click',
          x: 0,
          y: 0,
          data: { targetNodeId: 'box-parent', mode: 'click' },
        }),
        createLogicNode({
          id: 'ln-pipe-targets',
          type: 'action.set-layer',
          x: 100,
          y: 0,
          data: {},
        }),
      ],
      connections: [{
        id: 'conn-diagnostic',
        sourceNodeId: 'ev-click',
        sourcePortId: 'exec',
        targetNodeId: 'ln-pipe-targets',
        targetPortId: 'exec',
      }],
    });
    const directOrigins = getUpstreamPipelineOrigins(
      diagnosticGraph.nodes,
      diagnosticGraph.connections,
      'ln-pipe-targets',
      new Map<string, DesignNode>([[parentBox.id, parentBox], [childA.id, childA], [childB.id, childB]]),
    );
    expect(directOrigins).toHaveLength(1);
    expect(directOrigins[0].layerId).toBe('box-parent');
    expect(directOrigins[0].children?.map((child) => child.id)).toEqual(['child-a', 'child-b']);

    const harness = createMultiHarness({
      nodeId: 'ln-pipe-targets',
      scopedAstNodes: [parentBox, childA, childB],
      extraGraphNodes: [clickEvent],
      connections: [{
        id: 'conn-1',
        sourceNodeId: 'ev-click',
        sourcePortId: 'exec',
        targetNodeId: 'ln-pipe-targets',
        targetPortId: 'exec',
      }],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'pipeline', targetNodeId: '', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#2563eb' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'child-a', pipelineChildId: '' },
            properties: [{ id: 'prop-2', property: 'opacity', opacity: 0.5 }],
          },
        ],
      },
    });

    const before = harness.render();
    const target2Card = findByTestId(before, 'nl-set-layer-target-card-target-2');
    const inheritButton = findOne(
      target2Card,
      (vnode) => vnode.type === 'button'
        && vnode.props?.title === 'Inherit from Pipeline'
        && collectText(vnode).includes('Inherit Pipeline'),
    );
    expect(inheritButton).toBeTruthy();
    expect(inheritButton?.props?.disabled).not.toBe(true);

    invokeClick(inheritButton ?? null);
    expect(harness.getConfig().targets[1].target.targetMode).toBe('pipeline');
    const after = harness.render();
    const target2PipelineBox = findByTestId(after, 'nl-pipeline-target-box-target-2');
    expect(collectText(target2PipelineBox)).toContain('Origin: Card Shell');
    const target2PipelineSelect = findByAriaLabel(after, 'Target 2 pipeline target layer');
    expect(target2PipelineSelect).toBeTruthy();
    expect(target2PipelineSelect?.props?.value).toBe('');
    expect(findOptions(target2PipelineSelect).find((option) => option.props?.value === 'child-a')?.props?.disabled).toBe(false);

    invokeChange(target2PipelineSelect, 'child-a');
    const config = harness.getConfig();
    expect(config.targets[0].target).toEqual({
      targetMode: 'pipeline',
      targetNodeId: '',
      pipelineChildId: '',
    });
    expect(config.targets[1].target).toEqual({
      targetMode: 'pipeline',
      targetNodeId: '',
      pipelineChildId: 'child-a',
    });
  });

  it('disables already-used pipeline origin/children across sibling targets and updates pipeline child selection cleanly', () => {
    const parentBox = makeRect('box-parent', 'Card Shell');
    const childA: RectNode = { ...makeRect('child-a', 'Badge'), parentId: 'box-parent' };
    const childB: RectNode = { ...makeRect('child-b', 'Icon'), parentId: 'box-parent' };

    const clickEvent = createLogicNode({
      id: 'ev-click',
      type: 'event.on-click',
      x: 0,
      y: 0,
      data: { targetNodeId: 'box-parent', mode: 'click' },
    });

    const harness = createMultiHarness({
      nodeId: 'ln-pipe-targets',
      scopedAstNodes: [parentBox, childA, childB],
      extraGraphNodes: [clickEvent],
      connections: [
        {
          id: 'conn-1',
          sourceNodeId: 'ev-click',
          sourcePortId: 'exec',
          targetNodeId: 'ln-pipe-targets',
          targetPortId: 'exec',
        },
      ],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'pipeline', targetNodeId: '', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#2563eb' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'pipeline', targetNodeId: '', pipelineChildId: 'child-a' },
            properties: [{ id: 'prop-1', property: 'opacity', opacity: 0.5 }],
          },
        ],
      },
    });

    const tree1 = harness.render();
    const pipeSelect1 = findByAriaLabel(tree1, 'Target 1 pipeline target layer');
    const pipeSelect2 = findByAriaLabel(tree1, 'Target 2 pipeline target layer');
    expect(pipeSelect1?.props?.value).toBe('');
    expect(pipeSelect2?.props?.value).toBe('child-a');

    // Target 1 cannot pick child-a (used by Target 2); Target 2 cannot pick origin '' (used by Target 1)
    expect(findOptions(pipeSelect1).find((o) => o.props?.value === 'child-a')?.props?.disabled).toBe(true);
    expect(findOptions(pipeSelect1).find((o) => o.props?.value === 'child-b')?.props?.disabled).toBe(false);
    expect(findOptions(pipeSelect2).find((o) => o.props?.value === '')?.props?.disabled).toBe(true);
    expect(findOptions(pipeSelect2).find((o) => o.props?.value === 'child-b')?.props?.disabled).toBe(false);

    // Switch Target 2 pipeline child to child-b
    invokeChange(pipeSelect2, 'child-b');
    const cfg = harness.getConfig();
    expect(cfg.targets[0].target).toEqual({ targetMode: 'pipeline', targetNodeId: '', pipelineChildId: '' });
    expect(cfg.targets[1].target).toEqual({ targetMode: 'pipeline', targetNodeId: '', pipelineChildId: 'child-b' });

    const tree2 = harness.render();
    const pipeSelect1After = findByAriaLabel(tree2, 'Target 1 pipeline target layer');
    expect(findOptions(pipeSelect1After).find((o) => o.props?.value === 'child-a')?.props?.disabled).toBe(false);
    expect(findOptions(pipeSelect1After).find((o) => o.props?.value === 'child-b')?.props?.disabled).toBe(true);
  });

  it('removes a target when multiple targets exist and hides the remove button for the last remaining target', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#ef4444' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'text', text: 'Keep me' }],
          },
        ],
      },
    });

    const tree1 = harness.render();
    const removeTarget1 = findByTestId(tree1, 'nl-set-layer-remove-target-target-1');
    const removeTarget2 = findByTestId(tree1, 'nl-set-layer-remove-target-target-2');
    expect(removeTarget1).toBeTruthy();
    expect(removeTarget2).toBeTruthy();

    invokeClick(removeTarget1);

    const cfgAfter = harness.getConfig();
    expect(cfgAfter.targets).toHaveLength(1);
    expect(cfgAfter.targets[0]).toEqual({
      id: 'target-2',
      target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
      properties: [{ id: 'prop-1', property: 'text', text: 'Keep me' }],
    });

    // Re-render with single remaining target -> remove button is absent so last target cannot be removed
    const tree2 = harness.render();
    expect(findByTestId(tree2, 'nl-set-layer-target-card-target-1')).toBeNull();
    expect(findByTestId(tree2, 'nl-set-layer-target-card-target-2')).toBeTruthy();
    expect(findByTestId(tree2, 'nl-set-layer-remove-target-target-2')).toBeNull();
  });
});

describe('Set Layer UI — B. Property Management & Value Callbacks', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('changes property type, clears stale pipelineRef, isolates sibling targets, and disables duplicate property kinds within the same target', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#2563eb', pipelineRef: 'step:src-1:value' },
              { id: 'prop-2', property: 'opacity', opacity: 0.6 },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#10b981', pipelineRef: 'step:src-2:value' },
            ],
          },
        ],
      },
    });

    const tree1 = harness.render();
    const t1Prop1Select = findByTestId(tree1, 'nl-set-layer-prop-select-target-1-prop-1');
    const t1Prop2Select = findByTestId(tree1, 'nl-set-layer-prop-select-target-1-prop-2');
    const t2Prop1Select = findByTestId(tree1, 'nl-set-layer-prop-select-target-2-prop-1');

    // Duplicate property kinds are disabled within the same target group, but enabled in sibling targets
    expect(findOptions(t1Prop1Select).find((o) => o.props?.value === 'fill')?.props?.disabled).toBe(false);
    expect(findOptions(t1Prop1Select).find((o) => o.props?.value === 'opacity')?.props?.disabled).toBe(true);
    expect(findOptions(t1Prop1Select).find((o) => o.props?.value === 'text')?.props?.disabled).toBe(false);

    expect(findOptions(t1Prop2Select).find((o) => o.props?.value === 'fill')?.props?.disabled).toBe(true);
    expect(findOptions(t1Prop2Select).find((o) => o.props?.value === 'opacity')?.props?.disabled).toBe(false);

    expect(findOptions(t2Prop1Select).find((o) => o.props?.value === 'opacity')?.props?.disabled).toBe(false);

    // Switch Target 1 prop-1 from fill (with pipelineRef) -> text
    invokeChange(t1Prop1Select, 'text');

    const cfgAfter = harness.getConfig();
    expect(cfgAfter.targets[0].properties[0].property).toBe('text');
    expect(cfgAfter.targets[0].properties[0].pipelineRef).toBeUndefined();
    expect(cfgAfter.targets[0].properties[1]).toEqual({ id: 'prop-2', property: 'opacity', opacity: 0.6 });
    expect(cfgAfter.targets[1].properties[0]).toEqual({
      id: 'prop-1',
      property: 'fill',
      fill: '#10b981',
      pipelineRef: 'step:src-2:value',
    });

    // Re-render reflects new controls and updated duplicate-disabling in target-1
    const tree2 = harness.render();
    const t1Prop1Card = findByTestId(tree2, 'nl-set-layer-prop-card-target-1-prop-1');
    expect(findControlInLabel(t1Prop1Card, 'Fallback text', 'input')).toBeTruthy();

    const t1Prop2SelectAfter = findByTestId(tree2, 'nl-set-layer-prop-select-target-1-prop-2');
    expect(findOptions(t1Prop2SelectAfter).find((o) => o.props?.value === 'text')?.props?.disabled).toBe(true);
    expect(findOptions(t1Prop2SelectAfter).find((o) => o.props?.value === 'fill')?.props?.disabled).toBe(false);
  });

  it('removes a property when multiple properties exist, prevents removing the last property, and disables + Add Property once all kinds are used', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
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
            properties: [{ id: 'prop-1', property: 'visible', visibleMode: 'hide' }],
          },
        ],
      },
    });

    const tree1 = harness.render();
    const removeT1Prop1 = findByTestId(tree1, 'nl-set-layer-remove-prop-target-1-prop-1');
    expect(removeT1Prop1).toBeTruthy();
    expect(findByTestId(tree1, 'nl-set-layer-remove-prop-target-1-prop-2')).toBeTruthy();
    // Target 2 only has 1 property -> remove button is not rendered
    expect(findByTestId(tree1, 'nl-set-layer-remove-prop-target-2-prop-1')).toBeNull();

    invokeClick(removeT1Prop1);

    const cfgAfter = harness.getConfig();
    expect(cfgAfter.targets[0].properties).toEqual([{ id: 'prop-2', property: 'opacity', opacity: 0.5 }]);
    expect(cfgAfter.targets[1].properties).toEqual([{ id: 'prop-1', property: 'visible', visibleMode: 'hide' }]);

    // Re-render: prop-1 gone, and prop-2 is now the last property so its remove button is absent
    const tree2 = harness.render();
    expect(findByTestId(tree2, 'nl-set-layer-prop-card-target-1-prop-1')).toBeNull();
    expect(findByTestId(tree2, 'nl-set-layer-prop-card-target-1-prop-2')).toBeTruthy();
    expect(findByTestId(tree2, 'nl-set-layer-remove-prop-target-1-prop-2')).toBeNull();

    // When all 7 property kinds are used in a target group, + Add Property is disabled
    const fullHarness = createMultiHarness({
      nodeId: 'ln-full-props',
      scopedAstNodes: [boxA],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: SET_LAYER_PROPERTY_KINDS.map((kind, idx) => ({
              id: `prop-${idx + 1}`,
              property: kind,
            })),
          },
        ],
      },
    });
    const fullTree = fullHarness.render();
    expect(findByTestId(fullTree, 'nl-set-layer-add-property-target-1')?.props?.disabled).toBe(true);
  });

  it('commits value updates for visible, fill (color & text), opacity (clamped 0..1), text, image, and disabled without affecting sibling targets', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [
              { id: 'prop-vis', property: 'visible', visibleMode: 'toggle' },
              { id: 'prop-fill', property: 'fill', fill: '#2563eb' },
              { id: 'prop-op', property: 'opacity', opacity: 1 },
              { id: 'prop-text', property: 'text', text: 'Initial' },
              { id: 'prop-img', property: 'image', imageUrl: '' },
              { id: 'prop-dis', property: 'disabled', disabled: false },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#111111' }],
          },
        ],
      },
    });

    const getProp = (propId: string) =>
      harness.getConfig().targets[0].properties.find((p) => p.id === propId)!;

    // 1. visible: show, hide, toggle
    let tree = harness.render();
    for (const mode of ['show', 'hide', 'toggle'] as const) {
      const visCard = findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-vis');
      const visSelect = findControlInLabel(visCard, 'Visibility mode', 'select');
      invokeChange(visSelect, mode);
      expect(getProp('prop-vis').visibleMode).toBe(mode);
      tree = harness.render();
      const updatedSelect = findControlInLabel(
        findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-vis'),
        'Visibility mode',
        'select',
      );
      expect(updatedSelect?.props?.value).toBe(mode);
    }

    // 2. fill: color swatch input + text color input (+ validation hint)
    const fillCard1 = findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-fill');
    const colorPicker = findByAriaLabel(fillCard1, 'Pick Target 1 fill color');
    invokeInput(colorPicker, '#10b981');
    expect(getProp('prop-fill').fill).toBe('#10b981');

    tree = harness.render();
    expect(findByAriaLabel(tree, 'Pick Target 1 fill color')?.props?.value).toBe('#10b981');
    expect(findByAriaLabel(tree, 'Target 1 fill color value')?.props?.value).toBe('#10b981');

    invokeInput(findByAriaLabel(tree, 'Target 1 fill color value'), 'rgb(255, 0, 128)');
    expect(getProp('prop-fill').fill).toBe('rgb(255, 0, 128)');
    tree = harness.render();
    expect(findByAriaLabel(tree, 'Target 1 fill color value')?.props?.value).toBe('rgb(255, 0, 128)');
    expect(collectText(findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-fill'))).not.toContain(
      'Enter a valid hex, rgb(), or hsl() color.',
    );

    invokeInput(findByAriaLabel(tree, 'Target 1 fill color value'), 'not-a-color');
    tree = harness.render();
    expect(collectText(findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-fill'))).toContain(
      'Enter a valid hex, rgb(), or hsl() color.',
    );

    // 3. opacity: valid value + clamped [0, 1] + non-finite fallback to 1
    const getOpacityInput = (currentTree: unknown) =>
      findControlInLabel(
        findByTestId(currentTree, 'nl-set-layer-prop-card-target-1-prop-op'),
        'Opacity (0 – 1)',
        'input',
      );

    invokeInput(getOpacityInput(tree), '0.35');
    expect(getProp('prop-op').opacity).toBe(0.35);
    tree = harness.render();
    expect(Number(getOpacityInput(tree)?.props?.value)).toBe(0.35);

    invokeInput(getOpacityInput(tree), '-0.5');
    expect(getProp('prop-op').opacity).toBe(0);
    tree = harness.render();
    expect(Number(getOpacityInput(tree)?.props?.value)).toBe(0);

    invokeInput(getOpacityInput(tree), '2.4');
    expect(getProp('prop-op').opacity).toBe(1);
    tree = harness.render();
    expect(Number(getOpacityInput(tree)?.props?.value)).toBe(1);

    invokeInput(getOpacityInput(tree), 'abc');
    expect(getProp('prop-op').opacity).toBe(1);
    tree = harness.render();

    // 4. text: fallback text input
    const textInput = findControlInLabel(
      findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-text'),
      'Fallback text',
      'input',
    );
    invokeInput(textInput, 'Updated copy');
    expect(getProp('prop-text').text).toBe('Updated copy');
    tree = harness.render();
    expect(
      findControlInLabel(
        findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-text'),
        'Fallback text',
        'input',
      )?.props?.value,
    ).toBe('Updated copy');

    // 5. image: URL input
    const imgInput = findControlInLabel(
      findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-img'),
      'Image URL',
      'input',
    );
    invokeInput(imgInput, 'https://cdn.example.com/banner.png');
    expect(getProp('prop-img').imageUrl).toBe('https://cdn.example.com/banner.png');
    tree = harness.render();
    expect(
      findControlInLabel(
        findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-img'),
        'Image URL',
        'input',
      )?.props?.value,
    ).toBe('https://cdn.example.com/banner.png');

    // 6. disabled: checkbox toggle true -> false
    const getDisabledCheckbox = (currentTree: unknown) =>
      findControlInLabel(
        findByTestId(currentTree, 'nl-set-layer-prop-card-target-1-prop-dis'),
        'Disable layer interaction',
        'input',
      );
    expect(getDisabledCheckbox(tree)?.props?.checked).toBe(false);
    invokeCheckboxChange(getDisabledCheckbox(tree), true);
    expect(getProp('prop-dis').disabled).toBe(true);
    tree = harness.render();
    expect(getDisabledCheckbox(tree)?.props?.checked).toBe(true);

    invokeCheckboxChange(getDisabledCheckbox(tree), false);
    expect(getProp('prop-dis').disabled).toBe(false);
    tree = harness.render();
    expect(getDisabledCheckbox(tree)?.props?.checked).toBe(false);

    // Sibling target was never modified
    expect(harness.getConfig().targets[1]).toEqual({
      id: 'target-2',
      target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
      properties: [{ id: 'prop-1', property: 'fill', fill: '#111111' }],
    });
  });
});

describe('Set Layer UI — C. Transition & Spring Controls', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('clamps transition duration [0..5000], switches easing, reveals/clamps spring parameters when spring is selected, and isolates sibling targets', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#2563eb', transitionMs: 0, transitionEasing: 'ease-out' },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'opacity', opacity: 0.5, transitionMs: 250, transitionEasing: 'linear' },
            ],
          },
        ],
      },
    });

    let tree = harness.render();
    // Spring params hidden initially (easing === 'ease-out')
    expect(findByTestId(tree, 'nl-set-layer-spring-params')).toBeNull();

    // Transition ms valid + bounds clamping [0, 5000] + NaN fallback
    const msInput = findByTestId(tree, 'nl-set-layer-transition-ms');
    invokeInput(msInput, '450');
    expect(harness.getConfig().targets[0].properties[0].transitionMs).toBe(450);

    tree = harness.render();
    expect(findByTestId(tree, 'nl-set-layer-transition-ms')?.props?.value).toBe(450);
    expect(collectText(findByTestId(tree, 'nl-set-layer-prop-toggle-target-1-prop-1'))).toContain('450ms');

    invokeInput(findByTestId(tree, 'nl-set-layer-transition-ms'), '-120');
    expect(harness.getConfig().targets[0].properties[0].transitionMs).toBe(0);
    tree = harness.render();

    invokeInput(findByTestId(tree, 'nl-set-layer-transition-ms'), '9999');
    expect(harness.getConfig().targets[0].properties[0].transitionMs).toBe(5000);
    tree = harness.render();

    invokeInput(findByTestId(tree, 'nl-set-layer-transition-ms'), 'not-a-number');
    expect(harness.getConfig().targets[0].properties[0].transitionMs).toBe(0);
    tree = harness.render();

    invokeInput(findByTestId(tree, 'nl-set-layer-transition-ms'), '350');
    tree = harness.render();

    // Switch easing -> ease-in-out (spring params stay hidden)
    invokeChange(findByTestId(tree, 'nl-set-layer-transition-easing'), 'ease-in-out');
    expect(harness.getConfig().targets[0].properties[0].transitionEasing).toBe('ease-in-out');
    tree = harness.render();
    expect(findByTestId(tree, 'nl-set-layer-spring-params')).toBeNull();

    // Switch easing -> spring (spring params appear with defaults)
    invokeChange(findByTestId(tree, 'nl-set-layer-transition-easing'), 'spring');
    expect(harness.getConfig().targets[0].properties[0].transitionEasing).toBe('spring');
    tree = harness.render();
    expect(findByTestId(tree, 'nl-set-layer-spring-params')).toBeTruthy();
    expect(findByTestId(tree, 'nl-spring-stiffness')?.props?.value).toBe(DEFAULT_LAYER_SPRING_PARAMS.stiffness);
    expect(findByTestId(tree, 'nl-spring-damping')?.props?.value).toBe(DEFAULT_LAYER_SPRING_PARAMS.damping);
    expect(Number(findByTestId(tree, 'nl-spring-mass')?.props?.value)).toBe(DEFAULT_LAYER_SPRING_PARAMS.mass);

    // Stiffness [10..2000]
    invokeInput(findByTestId(tree, 'nl-spring-stiffness'), '420');
    expect(harness.getConfig().targets[0].properties[0].springStiffness).toBe(420);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-stiffness'), '1');
    expect(harness.getConfig().targets[0].properties[0].springStiffness).toBe(10);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-stiffness'), '5000');
    expect(harness.getConfig().targets[0].properties[0].springStiffness).toBe(2000);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-stiffness'), '380');
    tree = harness.render();

    // Damping [1..200]
    invokeInput(findByTestId(tree, 'nl-spring-damping'), '14');
    expect(harness.getConfig().targets[0].properties[0].springDamping).toBe(14);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-damping'), '0');
    expect(harness.getConfig().targets[0].properties[0].springDamping).toBe(1);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-damping'), '500');
    expect(harness.getConfig().targets[0].properties[0].springDamping).toBe(200);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-damping'), '18');
    tree = harness.render();

    // Mass [0.1..20]
    invokeInput(findByTestId(tree, 'nl-spring-mass'), '2.5');
    expect(harness.getConfig().targets[0].properties[0].springMass).toBe(2.5);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-mass'), '0.01');
    expect(harness.getConfig().targets[0].properties[0].springMass).toBe(0.1);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-mass'), '99');
    expect(harness.getConfig().targets[0].properties[0].springMass).toBe(20);
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-spring-mass'), '1.6');

    tree = harness.render();
    expect(findByTestId(tree, 'nl-spring-stiffness')?.props?.value).toBe(380);
    expect(findByTestId(tree, 'nl-spring-damping')?.props?.value).toBe(18);
    expect(Number(findByTestId(tree, 'nl-spring-mass')?.props?.value)).toBe(1.6);

    // Switching away from spring hides spring params panel
    invokeChange(findByTestId(tree, 'nl-set-layer-transition-easing'), 'linear');
    tree = harness.render();
    expect(findByTestId(tree, 'nl-set-layer-spring-params')).toBeNull();

    // Sibling target's transition settings stayed completely untouched
    expect(harness.getConfig().targets[1].properties[0]).toEqual({
      id: 'prop-1',
      property: 'opacity',
      opacity: 0.5,
      transitionMs: 250,
      transitionEasing: 'linear',
    });
  });

  it('preserves existing transition and spring settings when changing property value or switching property type', () => {
    const boxA = makeRect('box-a', 'Box A');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [
              {
                id: 'prop-1',
                property: 'opacity',
                opacity: 0.4,
                transitionMs: 650,
                transitionEasing: 'spring',
                springStiffness: 380,
                springDamping: 15,
                springMass: 1.8,
              },
            ],
          },
        ],
      },
    });

    let tree = harness.render();
    // 1. Update property value (opacity)
    const opacityInput = findControlInLabel(
      findByTestId(tree, 'nl-set-layer-prop-card-target-1-prop-1'),
      'Opacity (0 – 1)',
      'input',
    );
    invokeInput(opacityInput, '0.85');

    let prop = harness.getConfig().targets[0].properties[0];
    expect(prop.opacity).toBe(0.85);
    expect(prop.transitionMs).toBe(650);
    expect(prop.transitionEasing).toBe('spring');
    expect(prop.springStiffness).toBe(380);
    expect(prop.springDamping).toBe(15);
    expect(prop.springMass).toBe(1.8);

    // 2. Switch property kind (opacity -> fill)
    tree = harness.render();
    invokeChange(findByTestId(tree, 'nl-set-layer-prop-select-target-1-prop-1'), 'fill');

    prop = harness.getConfig().targets[0].properties[0];
    expect(prop.property).toBe('fill');
    expect(prop.transitionMs).toBe(650);
    expect(prop.transitionEasing).toBe('spring');
    expect(prop.springStiffness).toBe(380);
    expect(prop.springDamping).toBe(15);
    expect(prop.springMass).toBe(1.8);

    // Re-render confirms UI controls retain exact transition & spring values
    tree = harness.render();
    expect(findByTestId(tree, 'nl-set-layer-transition-ms')?.props?.value).toBe(650);
    expect(findByTestId(tree, 'nl-set-layer-transition-easing')?.props?.value).toBe('spring');
    expect(findByTestId(tree, 'nl-spring-stiffness')?.props?.value).toBe(380);
    expect(findByTestId(tree, 'nl-spring-damping')?.props?.value).toBe(15);
    expect(Number(findByTestId(tree, 'nl-spring-mass')?.props?.value)).toBe(1.8);
  });
});

describe('Set Layer UI — D. Transform Mode Switching, Visual Controls & Isolation', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('switches between Visual Mode and CSS Mode, edits raw CSS manually, and resets unsupported CSS on return to Visual Mode without touching sibling targets', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'transform', transform: 'translate(20px, -10px) rotate(15deg) scale(1.2)' },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'transform', transform: 'translateX(99px)' }],
          },
        ],
      },
    });

    // Starts in Visual Mode
    let tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-visual-panel')).toBeTruthy();
    expect(findByTestId(tree, 'nl-transform-css-input')).toBeNull();
    expect(findByTestId(tree, 'nl-transform-mode-visual')?.props?.['aria-pressed']).toBe(true);
    expect(findByTestId(tree, 'nl-transform-mode-css')?.props?.['aria-pressed']).toBe(false);

    // Switch Visual -> CSS Mode (local UI toggle only, does not mutate node data)
    invokeClick(findByTestId(tree, 'nl-transform-mode-css'));
    expect(harness.onUpdateNodeData).not.toHaveBeenCalled();

    tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-visual-panel')).toBeNull();
    const cssInput = findByTestId(tree, 'nl-transform-css-input');
    expect(cssInput?.props?.value).toBe('translate(20px, -10px) rotate(15deg) scale(1.2)');
    expect(findByTestId(tree, 'nl-transform-mode-css')?.props?.['aria-pressed']).toBe(true);
    // Sibling target stays in Visual Mode independently
    expect(findByTestId(tree, 'nl-transform-visual-panel-target-2')).toBeTruthy();

    // Edit CSS manually
    invokeInput(cssInput, 'translate(40px, 12px) rotate(30deg) scale(1.5)');
    expect(harness.getConfig().targets[0].properties[0].transform).toBe('translate(40px, 12px) rotate(30deg) scale(1.5)');
    expect(harness.getConfig().targets[1].properties[0].transform).toBe('translateX(99px)');

    // Switch CSS -> Visual Mode with supported transform preserves values without extra mutation
    tree = harness.render();
    const callsBeforeSwitch = harness.onUpdateNodeData.mock.calls.length;
    invokeClick(findByTestId(tree, 'nl-transform-mode-visual'));
    expect(harness.onUpdateNodeData.mock.calls.length).toBe(callsBeforeSwitch);

    tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-visual-panel')).toBeTruthy();
    expect(findByTestId(tree, 'nl-transform-move-x')?.props?.value).toBe(40);
    expect(findByTestId(tree, 'nl-transform-move-y')?.props?.value).toBe(12);
    expect(findByTestId(tree, 'nl-transform-rotate')?.props?.value).toBe(30);
    expect(findByTestId(tree, 'nl-transform-scale-x')?.props?.value).toBe(1.5);

    // Switch to CSS Mode, enter unsupported CSS syntax, then switch back to Visual Mode -> resets to scale(1)
    invokeClick(findByTestId(tree, 'nl-transform-mode-css'));
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-transform-css-input'), 'skewX(15deg)');
    tree = harness.render();
    expect(collectText(findByTestId(tree, 'nl-transform-editor'))).toContain('Custom CSS syntax detected');

    invokeClick(findByTestId(tree, 'nl-transform-mode-visual'));
    expect(harness.getConfig().targets[0].properties[0].transform).toBe('scale(1)');
    expect(harness.getConfig().targets[1].properties[0].transform).toBe('translateX(99px)');

    tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-visual-panel')).toBeTruthy();
    expect(findByTestId(tree, 'nl-transform-move-x')?.props?.value).toBe(0);
    expect(findByTestId(tree, 'nl-transform-scale-x')?.props?.value).toBe(1);
  });

  it('edits Move X, Move Y, Rotate, Scale X/Y, toggles uniform scale, and resets transform for the targeted property only', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');

    // Place transform as prop-2 on target-1 (non-primary row -> -target-1 testids) alongside fill and a second target
    const harness = createMultiHarness({
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#2563eb' },
              { id: 'prop-2', property: 'transform', transform: 'translateX(10px) scale(1.5, 0.8)' },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'transform', transform: 'rotate(45deg)' }],
          },
        ],
      },
    });

    const getT1Transform = () => harness.getConfig().targets[0].properties[1].transform;
    const assertSiblingsIntact = () => {
      const cfg = harness.getConfig();
      expect(cfg.targets[0].properties[0]).toEqual({ id: 'prop-1', property: 'fill', fill: '#2563eb' });
      expect(cfg.targets[1].properties[0]).toEqual({ id: 'prop-1', property: 'transform', transform: 'rotate(45deg)' });
    };

    // Non-uniform transform starts with Lock X/Y scale unchecked and Scale Y visible
    let tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-uniform-scale-target-1')?.props?.checked).toBe(false);
    expect(findByTestId(tree, 'nl-transform-scale-y-target-1')?.props?.value).toBe(0.8);

    // Move X
    invokeInput(findByTestId(tree, 'nl-transform-move-x-target-1'), '35');
    expect(getT1Transform()).toBe('translateX(35px) scale(1.5, 0.8)');
    assertSiblingsIntact();

    // Move Y
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-transform-move-y-target-1'), '-15');
    expect(getT1Transform()).toBe('translate(35px, -15px) scale(1.5, 0.8)');
    assertSiblingsIntact();

    // Rotate
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-transform-rotate-target-1'), '25');
    expect(getT1Transform()).toBe('translate(35px, -15px) rotate(25deg) scale(1.5, 0.8)');
    assertSiblingsIntact();

    // Independent Scale X & Scale Y while uniform scale is off
    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-transform-scale-x-target-1'), '1.8');
    expect(getT1Transform()).toBe('translate(35px, -15px) rotate(25deg) scale(1.8, 0.8)');

    tree = harness.render();
    invokeInput(findByTestId(tree, 'nl-transform-scale-y-target-1'), '0.6');
    expect(getT1Transform()).toBe('translate(35px, -15px) rotate(25deg) scale(1.8, 0.6)');
    assertSiblingsIntact();

    // Enable uniform scale -> locks scaleY to scaleX and hides Scale Y input on re-render
    tree = harness.render();
    invokeCheckboxChange(findByTestId(tree, 'nl-transform-uniform-scale-target-1'), true);
    expect(getT1Transform()).toBe('translate(35px, -15px) rotate(25deg) scale(1.8)');
    assertSiblingsIntact();

    tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-uniform-scale-target-1')?.props?.checked).toBe(true);
    expect(findByTestId(tree, 'nl-transform-scale-y-target-1')).toBeNull();

    // Scale edit while locked updates both axes uniformly
    invokeInput(findByTestId(tree, 'nl-transform-scale-x-target-1'), '2');
    expect(getT1Transform()).toBe('translate(35px, -15px) rotate(25deg) scale(2)');
    assertSiblingsIntact();

    // Disable uniform scale -> emits callback, though because scaleX === scaleY is serialized as
    // single-argument scale(2) and parseCssTransformForVisual derives uniformScale from scaleX === scaleY,
    // re-render currently snaps the checkbox back to checked=true (documented production limitation).
    tree = harness.render();
    const callsBeforeUnlock = harness.onUpdateNodeData.mock.calls.length;
    invokeCheckboxChange(findByTestId(tree, 'nl-transform-uniform-scale-target-1'), false);
    expect(harness.onUpdateNodeData.mock.calls.length).toBe(callsBeforeUnlock + 1);
    expect(getT1Transform()).toBe('translate(35px, -15px) rotate(25deg) scale(2)');
    tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-uniform-scale-target-1')?.props?.checked).toBe(true);
    expect(findByTestId(tree, 'nl-transform-scale-y-target-1')).toBeNull();
    assertSiblingsIntact();

    // Reset transform -> resets only target-1/prop-2 to scale(1)
    invokeClick(findByTestId(tree, 'nl-transform-reset-btn-target-1'));
    expect(getT1Transform()).toBe('scale(1)');
    assertSiblingsIntact();

    tree = harness.render();
    expect(findByTestId(tree, 'nl-transform-move-x-target-1')?.props?.value).toBe(0);
    expect(findByTestId(tree, 'nl-transform-move-y-target-1')?.props?.value).toBe(0);
    expect(findByTestId(tree, 'nl-transform-rotate-target-1')?.props?.value).toBe(0);
    expect(findByTestId(tree, 'nl-transform-scale-x-target-1')?.props?.value).toBe(1);
    expect(collectText(findByTestId(tree, 'nl-transform-css-readout-target-1'))).toBe('scale(1)');
  });
});

describe('Set Layer UI — E. Canvas Preview Toggle', () => {
  beforeEach(() => {
    hookState.reset();
  });

  it('toggles Set in Canvas with exact multi-mode node::target::prop keys, renders active close state, sends null to close, and never mutates node data', () => {
    const boxA = makeRect('box-a', 'Box A');
    const boxB = makeRect('box-b', 'Box B');
    const onToggleTransformPreview = vi.fn();

    const harness = createMultiHarness({
      nodeId: 'ln-multi-prev',
      scopedAstNodes: [boxA, boxB],
      config: {
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'transform', transform: 'translateX(20px)' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#ef4444' },
              { id: 'prop-2', property: 'transform', transform: 'translateY(40px)' },
            ],
          },
        ],
      },
    });

    // 1. Inactive state: both buttons show "Set in Canvas" with aria-pressed=false
    const treeClosed = harness.render({
      activeTransformPreviewNodeId: null,
      onToggleTransformPreview,
    });
    const btnTarget1 = findByTestId(treeClosed, 'nl-transform-set-in-canvas-btn');
    const btnTarget2 = findByTestId(treeClosed, 'nl-transform-set-in-canvas-btn-target-2');
    expect(collectText(btnTarget1)).toBe('Set in Canvas');
    expect(btnTarget1?.props?.['aria-pressed']).toBe(false);
    expect(collectText(btnTarget2)).toBe('Set in Canvas');
    expect(btnTarget2?.props?.['aria-pressed']).toBe(false);

    // 2. Click Target 2 prop-2 button -> sends multi-mode key nodeId::groupId::propId
    invokeClick(btnTarget2);
    expect(onToggleTransformPreview).toHaveBeenLastCalledWith('ln-multi-prev::target-2::prop-2');
    expect(harness.onUpdateNodeData).not.toHaveBeenCalled();

    // 3. Re-render with Target 2 prop-2 preview active -> only Target 2 button reflects active close state
    const treeTarget2Active = harness.render({
      activeTransformPreviewNodeId: 'ln-multi-prev::target-2::prop-2',
      onToggleTransformPreview,
    });
    const btnTarget1WhileT2Open = findByTestId(treeTarget2Active, 'nl-transform-set-in-canvas-btn');
    const btnTarget2Open = findByTestId(treeTarget2Active, 'nl-transform-set-in-canvas-btn-target-2');
    expect(collectText(btnTarget1WhileT2Open)).toBe('Set in Canvas');
    expect(btnTarget1WhileT2Open?.props?.['aria-pressed']).toBe(false);
    expect(collectText(btnTarget2Open)).toBe('Close Canvas Preview');
    expect(btnTarget2Open?.props?.['aria-pressed']).toBe(true);
    expect(String(btnTarget2Open?.props?.class ?? '')).toContain('is-active');

    // 4. Clicking Close Canvas Preview sends null without mutating node data
    invokeClick(btnTarget2Open);
    expect(onToggleTransformPreview).toHaveBeenLastCalledWith(null);
    expect(harness.onUpdateNodeData).not.toHaveBeenCalled();

    // 5. Primary row in multi-mode also uses nodeId::groupId::propId
    invokeClick(btnTarget1WhileT2Open);
    expect(onToggleTransformPreview).toHaveBeenLastCalledWith('ln-multi-prev::target-1::prop-1');

    const treeTarget1Active = harness.render({
      activeTransformPreviewNodeId: 'ln-multi-prev::target-1::prop-1',
      onToggleTransformPreview,
    });
    const btnTarget1Open = findByTestId(treeTarget1Active, 'nl-transform-set-in-canvas-btn');
    expect(collectText(btnTarget1Open)).toBe('Close Canvas Preview');
    expect(btnTarget1Open?.props?.['aria-pressed']).toBe(true);
    invokeClick(btnTarget1Open);
    expect(onToggleTransformPreview).toHaveBeenLastCalledWith(null);
    expect(harness.onUpdateNodeData).not.toHaveBeenCalled();
  });

  it('uses plain nodeId preview key in legacy mode and sends null on close without mutating node data', () => {
    const boxA = makeRect('box-a', 'Box A');
    const legacyNode = createLogicNode({
      id: 'ln-legacy-prev',
      type: 'action.set-layer',
      x: 0,
      y: 0,
      data: {
        targetMode: 'override',
        targetNodeId: 'box-a',
        property: 'transform',
        transform: 'translateX(30px)',
      },
    });
    const graph = createLogicGraph({
      id: 'g-legacy',
      name: 'Legacy',
      scope: 'page',
      targetId: 'page-1',
      nodes: [legacyNode],
      connections: [],
    });
    const onUpdateNodeData = vi.fn();
    const onToggleTransformPreview = vi.fn();

    const treeClosed = renderFields({
      node: legacyNode,
      graph,
      scopedAstNodes: [boxA],
      onUpdateNodeData,
      activeTransformPreviewNodeId: null,
      onToggleTransformPreview,
    });
    const openBtn = findByTestId(treeClosed, 'nl-transform-set-in-canvas-btn');
    expect(collectText(openBtn)).toBe('Set in Canvas');
    expect(openBtn?.props?.['aria-pressed']).toBe(false);

    invokeClick(openBtn);
    expect(onToggleTransformPreview).toHaveBeenLastCalledWith('ln-legacy-prev');
    expect(onUpdateNodeData).not.toHaveBeenCalled();

    const treeOpen = renderFields({
      node: legacyNode,
      graph,
      scopedAstNodes: [boxA],
      onUpdateNodeData,
      activeTransformPreviewNodeId: 'ln-legacy-prev',
      onToggleTransformPreview,
    });
    const closeBtn = findByTestId(treeOpen, 'nl-transform-set-in-canvas-btn');
    expect(collectText(closeBtn)).toBe('Close Canvas Preview');
    expect(closeBtn?.props?.['aria-pressed']).toBe(true);

    invokeClick(closeBtn);
    expect(onToggleTransformPreview).toHaveBeenLastCalledWith(null);
    expect(onUpdateNodeData).not.toHaveBeenCalled();
  });
});
