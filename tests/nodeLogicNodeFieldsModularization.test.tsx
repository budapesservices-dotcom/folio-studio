import { describe, expect, it, vi } from 'vitest';

vi.mock('preact/hooks', () => ({
  useState: <T,>(initial: T | (() => T)) => [
    typeof initial === 'function' ? (initial as () => T)() : initial,
    () => undefined,
  ],
}));

import { createEmptyDocument, createRectNode, createTextNode } from '../src/core/document/factory';
import type {
  AnimationClip,
  DesignNode,
  DesignThemeDefinition,
  FolioPage,
  LogicGraph,
  LogicNode,
  LogicVariableDefinition,
} from '../src/core/document/types';
import {
  BUILT_IN_LOGIC_NODE_TYPES,
  LOGIC_NODE_CATALOG,
  createLogicGraph,
  type BuiltInLogicNodeType,
} from '../src/engines/prototype';
import { NodeLogicInspector } from '../src/app/workspace/NodeLogicInspector';
import { getLogicNodeSummary } from '../src/app/workspace/nodeLogic/summaries';
import { NodeLogicNodeFields } from '../src/app/workspace/NodeLogicNodeFields';

interface MockVNode {
  type?: unknown;
  props?: Record<string, unknown>;
}

function collectText(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  const v = node as MockVNode;
  return v.props ? collectText(v.props.children) : '';
}

function collectElements(node: unknown, out: MockVNode[] = []): MockVNode[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectElements(child, out);
    return out;
  }
  const v = node as MockVNode;
  if (typeof v.type === 'function' && v.type.name === 'NumericInput') {
    collectElements((v.type as (props: Record<string, unknown>) => unknown)(v.props ?? {}), out);
    return out;
  }
  out.push(v);
  if (v.props?.children) collectElements(v.props.children, out);
  return out;
}

const SAMPLE_AST_NODES: DesignNode[] = [
  { ...createRectNode(1), id: 'layer-rect', name: 'Hero Card' },
  { ...createTextNode(2), id: 'layer-text', name: 'Title' },
];

const SAMPLE_VARS: LogicVariableDefinition[] = [
  { id: 'var-count', name: 'count', valueType: 'number', initialValue: 0 },
  { id: 'var-open', name: 'isOpen', valueType: 'boolean', initialValue: false },
];

const SAMPLE_GRAPH: LogicGraph = createLogicGraph({
  id: 'graph-1',
  name: 'Main Graph',
  scope: 'page',
  targetId: 'page-home',
});

const SAMPLE_PAGES: FolioPage[] = [
  { id: 'page-home', name: 'Home', route: '/', document: createEmptyDocument() },
];

const SAMPLE_THEMES: DesignThemeDefinition[] = [
  { id: 'theme-dark', name: 'Dark' },
];

const SAMPLE_ANIMATIONS: AnimationClip[] = [
  {
    id: 'clip-1',
    name: 'Fade In',
    pageId: 'page-home',
    durationMs: 400,
    loop: false,
    autoplay: false,
    tracks: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

function makeNode(type: string, data: Record<string, string | number | boolean | null> = {}): LogicNode {
  return {
    id: `node-${type.replace(/[^a-z0-9]/gi, '-')}`,
    type,
    x: 0,
    y: 0,
    data,
  };
}

function renderForType(
  type: string,
  data: Record<string, string | number | boolean | null> = {},
  scopedAstNodes: readonly DesignNode[] = SAMPLE_AST_NODES,
) {
  const updates: Array<{ nodeId: string; patch: Record<string, string | number | boolean | null> }> = [];
  const tree = NodeLogicNodeFields({
    node: makeNode(type, data),
    graph: SAMPLE_GRAPH,
    scopedAstNodes,
    availableVariables: SAMPLE_VARS,
    components: [],
    pages: SAMPLE_PAGES,
    themes: SAMPLE_THEMES,
    animations: SAMPLE_ANIMATIONS,
    onChangeTab: () => undefined,
    onUpdateNodeData: (nodeId, patch) => {
      updates.push({ nodeId, patch });
    },
  });
  return { tree, text: collectText(tree), elements: collectElements(tree), updates };
}

const BUILT_IN_FIELD_EXPECTATIONS: Record<BuiltInLogicNodeType, string> = {
  // Sources + legacy
  'source.element': 'Target layer / form element',
  'source.context': 'App context',
  'source.external': 'Data provider',
  'source.page': 'Project page (Legacy)',
  'source.component': 'Component (Legacy)',
  'source.theme': 'Theme (Legacy)',
  // Events + legacy
  'event.on-click': 'Click mode',
  'event.on-hover': 'restored automatically',
  'event.on-input': 'Input event',
  'event.on-key-press': 'Key / Shortcut combo',
  'event.on-drag': 'Drag phase',
  'event.on-pointer-move': 'Tracks the global mouse',
  'event.on-scroll-view': 'Scroll trigger',
  'event.on-lifecycle': 'Lifecycle trigger',
  'event.on-state-change': 'Event Controls',
  'event.on-page-load': 'Legacy Page Load trigger',
  // State + legacy
  'state.get': 'Variable',
  'state.toggle': 'Private Node Memory (Boolean)',
  'state.update': 'Operation',
  'state.set': 'Fallback value',
  'state.increment': 'Step',
  // Logic + legacy
  'logic.branch': 'Branch mode',
  'logic.condition': 'Evaluation mode',
  'logic.math': 'Operation',
  'logic.text': 'Text mode',
  'logic.list': 'List operation',
  'logic.compare': 'Operator',
  'logic.template': 'Template',
  // Actions + legacy
  'action.set-layer': '+ Add Target',
  'action.set-variant': 'Variant target (Component Instance)',
  'action.media-animation': 'Playback command',
  'action.navigate': 'Navigation mode',
  'action.overlay-toast': 'Overlay / Toast mode',
  'action.system-form': 'System / Form action',
  'action.set-visible': 'Mode',
  'action.set-text': 'Fallback text',
  'action.set-fill': 'Fill color',
  'action.set-theme': 'Theme',
  'action.play-animation': 'Animation clip',
  // Flow
  'flow.delay': 'Duration',
  'flow.loop-timer': 'Max iterations safety cap',
  'flow.control': 'Execution strategy',
  // Network
  'network.http': 'Test Live Request',
  'network.json': 'JSON operation',
  'network.socket': 'Socket action',
};

describe('NodeLogicNodeFields modularization parity across all node categories', () => {
  it('stays strictly synchronized with BUILT_IN_LOGIC_NODE_TYPES from the Node Catalog', () => {
    const testedTypes = Object.keys(BUILT_IN_FIELD_EXPECTATIONS).sort();
    const catalogTypes = [...BUILT_IN_LOGIC_NODE_TYPES].sort();
    expect(testedTypes).toEqual(catalogTypes);
  });

  it('labels both-phase On Hover as Auto Restore in the compact node summary', () => {
    const hover = makeNode('event.on-hover', {
      targetNodeId: 'layer-rect',
      phase: 'both',
    });
    const summary = getLogicNodeSummary(
      hover,
      SAMPLE_AST_NODES,
      SAMPLE_VARS,
      SAMPLE_THEMES,
    );
    expect(summary).toBe('Hero Card · Auto Restore');

    const enter = getLogicNodeSummary(
      { ...hover, data: { ...hover.data, phase: 'enter' } },
      SAMPLE_AST_NODES,
      SAMPLE_VARS,
      SAMPLE_THEMES,
    );
    const leave = getLogicNodeSummary(
      { ...hover, data: { ...hover.data, phase: 'leave' } },
      SAMPLE_AST_NODES,
      SAMPLE_VARS,
      SAMPLE_THEMES,
    );
    expect(enter).toBe('Hero Card · Enter');
    expect(leave).toBe('Hero Card · Leave');
  });

  it('offers Enter and Leave simulator triggers for one reversible On Hover node', () => {
    const hover = makeNode('event.on-hover', {
      targetNodeId: 'layer-rect',
      phase: 'both',
    });
    const graph: LogicGraph = { ...SAMPLE_GRAPH, nodes: [hover], connections: [] };
    const triggered: Array<{ targetId: string; eventKind: string }> = [];
    const tree = NodeLogicInspector({
      activeTab: 'simulate',
      graph,
      selectedNode: hover,
      selectedFrame: null,
      selectedConnection: null,
      frameBakeErrors: [],
      scopedAstNodes: SAMPLE_AST_NODES,
      availableVariables: SAMPLE_VARS,
      components: [],
      pages: SAMPLE_PAGES,
      themes: SAMPLE_THEMES,
      animations: SAMPLE_ANIMATIONS,
      diagnostics: [],
      runtimeSnapshot: null,
      onChangeTab: () => undefined,
      onUpdateNodeData: () => undefined,
      onUpdateFrame: () => undefined,
      onBakeFrame: () => undefined,
      onUnbakeFrame: () => undefined,
      onSaveFramePreset: () => undefined,
      onDeleteFrame: () => undefined,
      onDeleteNode: () => undefined,
      onDeleteConnection: () => undefined,
      onFocusNode: () => undefined,
      onAddVariable: () => undefined,
      onUpdateVariable: () => undefined,
      onDeleteVariable: () => undefined,
      onUpdateNetworkSettings: () => undefined,
      onRunMount: () => undefined,
      onTriggerNodeEvent: (targetId, eventKind) => triggered.push({ targetId, eventKind }),
      onResetRuntime: () => undefined,
    });
    const triggerButtons = collectElements(tree).filter(
      (element) => element.props?.class === 'nl-trigger-btn',
    );
    const triggerLabels = triggerButtons.map((element) => collectText(element.props?.children).trim());

    expect(triggerLabels).toEqual([
      'Hover Enter “Hero Card”',
      'Hover Leave “Hero Card” · auto restore',
    ]);
    for (const button of triggerButtons) {
      (button.props?.onClick as (() => void) | undefined)?.();
    }
    expect(triggered).toEqual([
      { targetId: 'layer-rect', eventKind: 'hover-enter' },
      { targetId: 'layer-rect', eventKind: 'hover-leave' },
    ]);
  });

  it('uses one reversible hover action and ignores legacy phase metadata', () => {
    const hover = renderForType('event.on-hover', {
      targetNodeId: 'layer-rect',
      phase: 'legacy-invalid',
    });
    expect(hover.text).toContain('visual changes are restored automatically on pointer leave');
    expect(hover.text).not.toContain('Hover phase');
    expect(hover.updates).toEqual([]);
  });

  it('uses the target layer Origin as the initial value until the action stores its own', () => {
    const targetNodes: readonly DesignNode[] = [
      { ...SAMPLE_AST_NODES[0], transformOrigin: 'top-left' },
      SAMPLE_AST_NODES[1],
    ];
    const rendered = renderForType('action.set-layer', {
      targetMode: 'override',
      targetNodeId: 'layer-rect',
      property: 'transform',
      transform: 'scale(1)',
    }, targetNodes);
    const topLeftButton = rendered.elements.find(
      (element) => element.props?.['data-testid'] === 'nl-transform-origin-top-left',
    );
    const centerButton = rendered.elements.find(
      (element) => element.props?.['data-testid'] === 'nl-transform-origin-center',
    );

    expect(topLeftButton?.props?.['aria-pressed']).toBe(true);
    expect(centerButton?.props?.['aria-pressed']).toBe(false);
    (centerButton?.props?.onClick as (() => void) | undefined)?.();
    expect(rendered.updates).toContainEqual({
      nodeId: 'node-action-set-layer',
      patch: { transformOrigin: 'center' },
    });
  });

  it('persists reference-origin changes from the legacy Set Layer editor', () => {
    const rendered = renderForType('action.set-layer', {
      targetMode: 'override',
      targetNodeId: 'layer-rect',
      property: 'transform',
      transform: 'scale(1)',
      transformOrigin: 'center',
    });
    const originButton = rendered.elements.find(
      (element) => element.props?.['data-testid'] === 'nl-transform-origin-top-left',
    );
    expect(originButton).toBeDefined();
    expect(typeof originButton?.props?.onClick).toBe('function');
    (originButton?.props?.onClick as (() => void) | undefined)?.();
    expect(rendered.updates).toEqual([
      {
        nodeId: 'node-action-set-layer',
        patch: { transformOrigin: 'top-left' },
      },
    ]);
  });

  it('publishes the complete target-scoped event output contract for Element / Layer', () => {
    const ports = LOGIC_NODE_CATALOG['source.element'].ports;
    expect(ports.filter((port) => port.direction === 'out' && port.dataType === 'exec')
      .map((port) => port.id)).toEqual([
        'onClick',
        'onDoubleClick',
        'onClickOutside',
        'onHover',
        'onHoverLeave',
        'onHoverBoth',
        'onChange',
        'onFocus',
        'onBlur',
        'onSubmit',
        'onKeyDown',
        'onKeyUp',
        'onDragStart',
        'onDragMove',
        'onDrop',
        'onEnterView',
        'onLeaveView',
        'onScroll',
      ]);
    expect(ports.filter((port) => port.direction === 'out' && port.dataType !== 'exec')
      .map((port) => port.id)).toEqual(['value', 'target']);
    expect(ports.find((port) => port.id === 'onHover')?.label).toBe('On Hover Enter');
  });

  it.each(
    BUILT_IN_LOGIC_NODE_TYPES.map((type) => ({
      type,
      expectedText: BUILT_IN_FIELD_EXPECTATIONS[type],
    })),
  )('renders expected controls for built-in $type', ({ type, expectedText }) => {
    const { text } = renderForType(type);
    expect(text).toContain(expectedText);
  });

  it('renders safe fallback hint for unknown custom node types', () => {
    const { text } = renderForType('custom.plugin-node');
    expect(text).toContain('Custom node type');
    expect(text).toContain('custom.plugin-node');
  });

  it('propagates onUpdateNodeData callbacks across Source, Event, State, Logic, Action, Flow, and Network modules', () => {
    // 1. Source: change target layer
    const sourceRes = renderForType('source.element', { targetNodeId: '' });
    const sourceSelect = sourceRes.elements.find(
      (el) => el.type === 'select' && el.props?.['aria-label'] === 'Source canvas layer',
    );
    expect(typeof sourceSelect?.props?.onChange).toBe('function');
    (sourceSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'layer-rect' },
    });
    expect(sourceRes.updates).toEqual([
      { nodeId: 'node-source-element', patch: { targetNodeId: 'layer-rect' } },
    ]);

    // 2. Event: change click mode
    const eventRes = renderForType('event.on-click', { mode: 'click' });
    const modeSelect = eventRes.elements.find(
      (el) => el.type === 'select' && el.props?.value === 'click',
    );
    expect(typeof modeSelect?.props?.onChange).toBe('function');
    (modeSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'double-click' },
    });
    expect(eventRes.updates).toEqual([
      { nodeId: 'node-event-on-click', patch: { mode: 'double-click' } },
    ]);

    // 3. State: change state.update operation
    const stateRes = renderForType('state.update', { variableId: 'var-count', operation: 'set' });
    const stateOpSelect = stateRes.elements.find(
      (el) => el.type === 'select' && el.props?.['aria-label'] === 'Update operation',
    );
    expect(typeof stateOpSelect?.props?.onChange).toBe('function');
    (stateOpSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'increment' },
    });
    expect(stateRes.updates).toEqual([
      { nodeId: 'node-state-update', patch: { operation: 'increment' } },
    ]);

    // 4. Logic: change math operation and numeric fallback value
    const logicRes = renderForType('logic.math', { operation: '+', a: 10, b: 2 });
    const mathOpSelect = logicRes.elements.find(
      (el) => el.type === 'select' && el.props?.value === '+',
    );
    expect(typeof mathOpSelect?.props?.onChange).toBe('function');
    (mathOpSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'clamp' },
    });
    const mathAInput = logicRes.elements.find(
      (el) => el.type === 'input' && el.props?.type === 'number' && el.props?.value === 10,
    );
    expect(typeof mathAInput?.props?.onInput).toBe('function');
    (mathAInput?.props?.onInput as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: '42' },
    });
    expect(logicRes.updates).toEqual([
      { nodeId: 'node-logic-math', patch: { operation: 'clamp' } },
      { nodeId: 'node-logic-math', patch: { a: 42 } },
    ]);

    // 5. Action: change navigation mode
    const actionRes = renderForType('action.navigate', { mode: 'internal', route: '/' });
    const navModeSelect = actionRes.elements.find(
      (el) => el.type === 'select' && el.props?.value === 'internal',
    );
    expect(typeof navModeSelect?.props?.onChange).toBe('function');
    (navModeSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'external' },
    });
    expect(actionRes.updates).toEqual([
      { nodeId: 'node-action-navigate', patch: { mode: 'external' } },
    ]);

    // 6. Flow: change delay duration
    const flowRes = renderForType('flow.delay', { duration: 300, unit: 'ms' });
    const durationInput = flowRes.elements.find((el) => el.type === 'input' && el.props?.type === 'number');
    expect(typeof durationInput?.props?.onInput).toBe('function');
    (durationInput?.props?.onInput as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: '750' },
    });
    expect(flowRes.updates).toEqual([
      { nodeId: 'node-flow-delay', patch: { duration: 750 } },
    ]);

    // 7. Network: change HTTP method and endpoint
    const networkRes = renderForType('network.http', { method: 'GET', url: '/api/items' });
    const methodSelect = networkRes.elements.find(
      (el) => el.type === 'select' && el.props?.value === 'GET',
    );
    expect(typeof methodSelect?.props?.onChange).toBe('function');
    (methodSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'POST' },
    });
    const endpointInput = networkRes.elements.find(
      (el) => el.type === 'input' && el.props?.value === '/api/items',
    );
    expect(typeof endpointInput?.props?.onInput).toBe('function');
    (endpointInput?.props?.onInput as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: '/api/orders' },
    });
    expect(networkRes.updates).toEqual([
      { nodeId: 'node-network-http', patch: { method: 'POST' } },
      { nodeId: 'node-network-http', patch: { url: '/api/orders' } },
    ]);
  });
});
