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
import { createLogicGraph } from '../src/engines/prototype';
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

function renderForType(type: string, data: Record<string, string | number | boolean | null> = {}) {
  const updates: Array<{ nodeId: string; patch: Record<string, string | number | boolean | null> }> = [];
  const tree = NodeLogicNodeFields({
    node: makeNode(type, data),
    graph: SAMPLE_GRAPH,
    scopedAstNodes: SAMPLE_AST_NODES,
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

describe('NodeLogicNodeFields modularization parity across all node categories', () => {
  const categorySamples: ReadonlyArray<{ type: string; expectedText: string }> = [
    // Sources + legacy
    { type: 'source.element', expectedText: 'Target layer / form element' },
    { type: 'source.context', expectedText: 'App context' },
    { type: 'source.external', expectedText: 'Data provider' },
    { type: 'source.page', expectedText: 'Project page (Legacy)' },
    { type: 'source.component', expectedText: 'Component (Legacy)' },
    { type: 'source.theme', expectedText: 'Theme (Legacy)' },
    // Events + legacy
    { type: 'event.on-click', expectedText: 'Click mode' },
    { type: 'event.on-hover', expectedText: 'Hover phase' },
    { type: 'event.on-input', expectedText: 'Input event' },
    { type: 'event.on-key-press', expectedText: 'Key / Shortcut combo' },
    { type: 'event.on-drag', expectedText: 'Drag phase' },
    { type: 'event.on-scroll-view', expectedText: 'Scroll trigger' },
    { type: 'event.on-lifecycle', expectedText: 'Lifecycle trigger' },
    { type: 'event.on-state-change', expectedText: 'Event Controls' },
    { type: 'event.on-page-load', expectedText: 'Legacy Page Load trigger' },
    // State + legacy
    { type: 'state.get', expectedText: 'Variable' },
    { type: 'state.toggle', expectedText: 'Private Node Memory (Boolean)' },
    { type: 'state.update', expectedText: 'Operation' },
    { type: 'state.set', expectedText: 'Fallback value' },
    { type: 'state.increment', expectedText: 'Step' },
    // Logic + legacy
    { type: 'logic.branch', expectedText: 'Branch mode' },
    { type: 'logic.condition', expectedText: 'Evaluation mode' },
    { type: 'logic.math', expectedText: 'Operation' },
    { type: 'logic.text', expectedText: 'Text mode' },
    { type: 'logic.list', expectedText: 'List operation' },
    { type: 'logic.compare', expectedText: 'Operator' },
    { type: 'logic.template', expectedText: 'Template' },
    // Actions + legacy
    { type: 'action.set-layer', expectedText: '+ Add Target' },
    { type: 'action.set-variant', expectedText: 'Variant target (Component Instance)' },
    { type: 'action.media-animation', expectedText: 'Playback command' },
    { type: 'action.navigate', expectedText: 'Navigation mode' },
    { type: 'action.overlay-toast', expectedText: 'Overlay / Toast mode' },
    { type: 'action.system-form', expectedText: 'System / Form action' },
    { type: 'action.set-visible', expectedText: 'Mode' },
    { type: 'action.set-text', expectedText: 'Fallback text' },
    { type: 'action.set-fill', expectedText: 'Fill color' },
    { type: 'action.set-theme', expectedText: 'Theme' },
    { type: 'action.play-animation', expectedText: 'Animation clip' },
    // Flow
    { type: 'flow.delay', expectedText: 'Duration' },
    { type: 'flow.loop-timer', expectedText: 'Max iterations safety cap' },
    { type: 'flow.control', expectedText: 'Execution strategy' },
    // Network
    { type: 'network.http', expectedText: 'Test Live Request' },
    { type: 'network.json', expectedText: 'JSON operation' },
    { type: 'network.socket', expectedText: 'Socket action' },
    // Custom fallback
    { type: 'custom.plugin-node', expectedText: 'Custom node type' },
  ];

  it.each(categorySamples)('renders expected controls for $type', ({ type, expectedText }) => {
    const { text } = renderForType(type);
    expect(text).toContain(expectedText);
  });

  it('propagates onUpdateNodeData callbacks across extracted domain modules', () => {
    const flowRes = renderForType('flow.delay', { duration: 300, unit: 'ms' });
    const durationInput = flowRes.elements.find((el) => el.type === 'input' && el.props?.type === 'number');
    expect(typeof durationInput?.props?.onInput).toBe('function');
    (durationInput?.props?.onInput as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: '750' },
    });
    expect(flowRes.updates).toEqual([{ nodeId: 'node-flow-delay', patch: { duration: 750 } }]);

    const eventRes = renderForType('event.on-click', { mode: 'click' });
    const modeSelect = eventRes.elements.find(
      (el) => el.type === 'select' && el.props?.value === 'click',
    );
    expect(typeof modeSelect?.props?.onChange).toBe('function');
    (modeSelect?.props?.onChange as (ev: { currentTarget: { value: string } }) => void)({
      currentTarget: { value: 'double-click' },
    });
    expect(eventRes.updates).toEqual([{ nodeId: 'node-event-on-click', patch: { mode: 'double-click' } }]);
  });
});
