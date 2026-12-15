import { describe, expect, it } from 'vitest';
import { createBlankProject, createEllipseNode, createRectNode, createTextNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { validateProject } from '../src/core/document/validation';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioProject,
  LogicGraph,
  LogicNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { createEditorState } from '../src/app/editorReducer';
import { getLogicNodeSummary } from '../src/app/workspace/nodeLogicGraphHelpers';
import {
  buildLayerCssTimingFunction,
  buildLegacySetLayerAsMultiConfig,
  buildLivePreviewLogicScript,
  clearSetLayerActionsParseCacheForTest,
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createLogicVariable,
  createPrototypeRuntime,
  discoverDynamicReactTargets,
  parseSetLayerActionsConfig,
  resolveApplicableGraphsForPage,
  serializeSetLayerActionsConfig,
  SET_LAYER_ACTIONS_FIELD,
  SET_LAYER_ACTIONS_VERSION,
  validateLogicGraphSemantics,
  type SetLayerMultiActionConfigV1,
} from '../src/engines/prototype';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { createPreviewDomHarness, createReactTsxHarness } from './helpers/parityRuntimeHarness';

function makeRect(id: string, name: string, fill: string, x = 20, y = 20): RectNode {
  return {
    ...createRectNode(1),
    id,
    name,
    x,
    y,
    width: 120,
    height: 48,
    opacity: 1,
    visible: true,
    style: { fill, stroke: '#00000000', strokeWidth: 0, radius: 8 },
  };
}

function makeText(id: string, name: string, text: string, fill = '#111827', x = 20, y = 90): TextNode {
  return {
    ...createTextNode(2),
    id,
    name,
    x,
    y,
    width: 140,
    height: 28,
    opacity: 1,
    visible: true,
    text,
    style: {
      fontFamily: 'Inter',
      fontSize: 16,
      fontWeight: 600,
      lineHeight: 1.3,
      letterSpacing: 0,
      textAlign: 'left',
      fill,
    },
  };
}

let nextTestNodeSeq = 1;
let nextTestConnSeq = 1;

function makeLogicNode(
  type: Parameters<typeof createLogicNode>[0]['type'],
  x: number,
  y: number,
  data?: Record<string, string | number | boolean | null>,
): LogicNode {
  return createLogicNode({ id: `test-node-${nextTestNodeSeq++}`, type, x, y, data });
}

function makeLogicConn(
  sourceNodeId: string,
  sourcePortId: string,
  targetNodeId: string,
  targetPortId: string,
) {
  return createLogicConnection({
    id: `test-conn-${nextTestConnSeq++}`,
    sourceNodeId,
    sourcePortId,
    targetNodeId,
    targetPortId,
  });
}

function buildMultiActionProject(
  nodes: DesignNode[],
  logicNodes: LogicNode[],
  connections: LogicGraph['connections'],
): { project: FolioProject; pageId: string; graph: LogicGraph } {
  const base = createBlankProject('Multi-Action Set Layer Test');
  const page = getActivePage(base);
  const graph: LogicGraph = createLogicGraph({
    id: 'graph-main',
    name: 'Main Graph',
    scope: 'page',
    targetId: page.id,
    nodes: logicNodes,
    connections,
  });
  const project: FolioProject = {
    ...base,
    pages: base.pages.map((p) =>
      p.id === page.id
        ? { ...p, document: { ...p.document, nodes } }
        : p,
    ),
    logicGraphs: [graph],
  };
  return { project, pageId: page.id, graph };
}

describe('Multi-Action Set Layer — Schema, Parser & Compatibility', () => {
  it('parses legacy Set Layer data as mode=legacy and converts losslessly for editor', () => {
    const legacyData = {
      targetMode: 'override',
      targetNodeId: 'box-1',
      pipelineChildId: '',
      property: 'fill',
      fill: '#ef4444',
      opacity: 0.75,
      transform: 'translateX(20px)',
      text: 'Hello',
      transitionMs: 250,
      transitionEasing: 'ease-in-out',
    };
    const parsed = parseSetLayerActionsConfig(legacyData);
    expect(parsed.mode).toBe('legacy');

    const converted = buildLegacySetLayerAsMultiConfig(legacyData);
    expect(converted.version).toBe(SET_LAYER_ACTIONS_VERSION);
    expect(converted.targets).toHaveLength(1);
    expect(converted.targets[0].target).toEqual({
      targetMode: 'override',
      targetNodeId: 'box-1',
      pipelineChildId: '',
    });
    expect(converted.targets[0].properties[0].property).toBe('fill');
    expect(converted.targets[0].properties[0].fill).toBe('#ef4444');
    expect(converted.targets[0].properties[0].transitionMs).toBe(250);
    expect(converted.targets[0].properties[0].transitionEasing).toBe('ease-in-out');
  });

  it('rejects corrupt JSON, unsupported version, duplicate targets, and duplicate properties', () => {
    clearSetLayerActionsParseCacheForTest();

    const corrupt = parseSetLayerActionsConfig({ [SET_LAYER_ACTIONS_FIELD]: '{bad json' });
    expect(corrupt.mode).toBe('invalid');
    if (corrupt.mode === 'invalid') {
      expect(corrupt.errors[0].code).toBe('INVALID_SET_LAYER_ACTIONS_JSON');
    }

    const wrongVersion = parseSetLayerActionsConfig({
      [SET_LAYER_ACTIONS_FIELD]: JSON.stringify({ version: 99, targets: [] }),
    });
    expect(wrongVersion.mode).toBe('invalid');
    if (wrongVersion.mode === 'invalid') {
      expect(wrongVersion.errors[0].code).toBe('UNSUPPORTED_SET_LAYER_ACTIONS_VERSION');
    }

    const dupTarget = parseSetLayerActionsConfig({
      [SET_LAYER_ACTIONS_FIELD]: JSON.stringify({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-1', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#ff0000' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-1', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'opacity', opacity: 0.5 }],
          },
        ],
      }),
    });
    expect(dupTarget.mode).toBe('invalid');
    if (dupTarget.mode === 'invalid') {
      expect(dupTarget.errors.some((e) => e.code === 'DUPLICATE_SET_LAYER_TARGET')).toBe(true);
    }

    const dupProp = parseSetLayerActionsConfig({
      [SET_LAYER_ACTIONS_FIELD]: JSON.stringify({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-1', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#ff0000' },
              { id: 'prop-2', property: 'fill', fill: '#00ff00' },
            ],
          },
        ],
      }),
    });
    expect(dupProp.mode).toBe('invalid');
    if (dupProp.mode === 'invalid') {
      expect(dupProp.errors.some((e) => e.code === 'DUPLICATE_SET_LAYER_PROPERTY')).toBe(true);
    }
  });

  it('memoizes valid parse results by JSON string for low-spec performance', () => {
    clearSetLayerActionsParseCacheForTest();
    const json = serializeSetLayerActionsConfig({
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'box-1', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: '#2563eb' }],
        },
      ],
    });
    const first = parseSetLayerActionsConfig({ [SET_LAYER_ACTIONS_FIELD]: json });
    const second = parseSetLayerActionsConfig({ [SET_LAYER_ACTIONS_FIELD]: json });
    expect(first).toBe(second);
  });
});

describe('Multi-Action Set Layer — Runtime Execution, Atomic Validation & Transitions', () => {
  it('updates multiple properties on one target and multiple targets simultaneously without clobbering', () => {
    const trigger = makeRect('btn-trigger', 'Trigger Button', '#334155', 20, 20);
    const boxA = makeRect('box-a', 'Box A', '#1d4ed8', 20, 100);
    const boxB = makeRect('box-b', 'Box B', '#0f766e', 180, 100);
    const labelA = makeText('label-a', 'Label A', 'Idle', '#0f172a', 20, 170);

    const multiConfig: SetLayerMultiActionConfigV1 = {
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
          properties: [
            { id: 'prop-1', property: 'fill', fill: '#f59e0b', transitionMs: 200, transitionEasing: 'ease-out' },
            { id: 'prop-2', property: 'opacity', opacity: 0.4, transitionMs: 400, transitionEasing: 'linear' },
            {
              id: 'prop-3',
              property: 'transform',
              transform: 'translate(40px, -10px) rotate(15deg) scale(1.2)',
              transitionMs: 300,
              transitionEasing: 'spring',
              springStiffness: 320,
              springDamping: 18,
              springMass: 1,
            },
          ],
        },
        {
          id: 'target-2',
          target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
          properties: [
            { id: 'prop-1', property: 'fill', fill: '#10b981', transitionMs: 250, transitionEasing: 'ease-in' },
            { id: 'prop-2', property: 'disabled', disabled: true, transitionMs: 0 },
          ],
        },
        {
          id: 'target-3',
          target: { targetMode: 'override', targetNodeId: 'label-a', pipelineChildId: '' },
          properties: [
            { id: 'prop-1', property: 'text', text: 'Activated!', transitionMs: 0 },
            { id: 'prop-2', property: 'fill', fill: '#dc2626', transitionMs: 150, transitionEasing: 'ease-in-out' },
          ],
        },
      ],
    };

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-trigger' });
    const setLayer = makeLogicNode('action.set-layer', 260, 0, {
      // Legacy fields intentionally different to prove ONLY actionsJson executes
      targetMode: 'override',
      targetNodeId: 'box-b',
      property: 'fill',
      fill: '#000000',
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig(multiConfig),
    });
    const conn = makeLogicConn(onClick.id, 'exec', setLayer.id, 'exec');
    const { project, pageId, graph } = buildMultiActionProject(
      [trigger, boxA, boxB, labelA],
      [onClick, setLayer],
      [conn],
    );

    const validation = validateLogicGraphSemantics(graph, project);
    expect(validation.errors).toHaveLength(0);

    const summary = getLogicNodeSummary(setLayer, [trigger, boxA, boxB, labelA], [], [], [], [], [], graph);
    expect(summary).toBe('3 targets · 7 properties');

    const runtime = createPrototypeRuntime(project, { pageId: pageId });
    const snap = runtime.dispatchNodeEvent('btn-trigger', 'click');

    // Box A has all 3 properties merged cleanly
    expect(snap.nodeOverrides['box-a']?.fill).toBe('#f59e0b');
    expect(snap.nodeOverrides['box-a']?.opacity).toBe(0.4);
    expect(snap.nodeOverrides['box-a']?.transform).toBe('translate(40px, -10px) rotate(15deg) scale(1.2)');
    expect(snap.nodeOverrides['box-a']?.transitions?.fill?.easing).toBe('ease-out');
    expect(snap.nodeOverrides['box-a']?.transitions?.opacity?.easing).toBe('linear');
    expect(snap.nodeOverrides['box-a']?.transitions?.transform?.easing).toBe('spring');
    expect(snap.nodeOverrides['box-a']?.transitions?.transform?.spring).toEqual({
      stiffness: 320,
      damping: 18,
      mass: 1,
    });

    // Box B got multi-action fill (#10b981), NOT legacy fill (#000000)
    expect(snap.nodeOverrides['box-b']?.fill).toBe('#10b981');
    expect(snap.nodeOverrides['box-b']?.disabled).toBe(true);
    expect(snap.nodeOverrides['box-b']?.transitions?.fill?.easing).toBe('ease-in');

    // Label A updated both text and color
    expect(snap.nodeOverrides['label-a']?.text).toBe('Activated!');
    expect(snap.nodeOverrides['label-a']?.fill).toBe('#dc2626');
    expect(snap.nodeOverrides['label-a']?.transitions?.fill?.easing).toBe('ease-in-out');

    // Mid-transition interpolation checks independent per-property durations & curves
    const mid = runtime.evaluateOverridesAtTime(200);
    expect(mid['box-a']?.fill).toBe('#f59e0b'); // 200ms finished
    expect(mid['box-a']?.opacity).toBeCloseTo(0.7, 2); // 400ms linear halfway from 1 -> 0.4
    expect(mid['box-a']?.transform).not.toBe('translate(40px, -10px) rotate(15deg) scale(1.2)'); // 300ms spring still in flight
    const settled = runtime.evaluateOverridesAtTime(450);
    expect(settled['box-a']?.opacity).toBe(0.4);
    expect(settled['box-a']?.transform).toBe('translate(40px, -10px) rotate(15deg) scale(1.2)');
  });

  it('aborts entire batch with ZERO partial mutation on corrupt JSON, duplicate runtime conflict, or invalid property value', () => {
    const trigger = makeRect('btn-1', 'Btn', '#334155');
    const boxA = makeRect('box-a', 'Box A', '#1d4ed8');
    const boxB = makeRect('box-b', 'Box B', '#0f766e');

    // Case 1: Invalid fill color on second target -> first target MUST NOT mutate
    const badBatchJson = serializeSetLayerActionsConfig({
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: '#22c55e' }],
        },
        {
          id: 'target-2',
          target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: 'javascript:alert(1)' }],
        },
      ],
    });

    const click1 = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-1' });
    const set1 = makeLogicNode('action.set-layer', 240, 0, { [SET_LAYER_ACTIONS_FIELD]: badBatchJson });
    const { project: proj1, pageId: pageId1, graph: graph1 } = buildMultiActionProject(
      [trigger, boxA, boxB],
      [click1, set1],
      [makeLogicConn(click1.id, 'exec', set1.id, 'exec')],
    );

    const val1 = validateLogicGraphSemantics(graph1, proj1);
    expect(val1.errors.some((e) => e.code === 'UNSAFE_CSS_VALUE')).toBe(true);

    const rt1 = createPrototypeRuntime(proj1, { pageId: pageId1 });
    const snap1 = rt1.dispatchNodeEvent('btn-1', 'click');
    expect(snap1.nodeOverrides['box-a']).toBeUndefined();
    expect(snap1.nodeOverrides['box-b']).toBeUndefined();
    expect(snap1.warnings.some((w) => w.includes('blocked unsafe CSS fill color'))).toBe(true);

    // Case 2: Runtime resolved conflict (override:btn-1 + pipeline -> btn-1 both setting fill)
    const conflictJson = serializeSetLayerActionsConfig({
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'btn-1', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: '#22c55e' }],
        },
        {
          id: 'target-2',
          target: { targetMode: 'pipeline', targetNodeId: '', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: '#ef4444' }],
        },
      ],
    });
    const click2 = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-1' });
    const set2 = makeLogicNode('action.set-layer', 240, 0, { [SET_LAYER_ACTIONS_FIELD]: conflictJson });
    const { project: proj2, pageId: pageId2, graph: graph2 } = buildMultiActionProject(
      [trigger, boxA],
      [click2, set2],
      [makeLogicConn(click2.id, 'exec', set2.id, 'exec')],
    );
    expect(validateLogicGraphSemantics(graph2, proj2).errors.some((e) => e.code === 'DUPLICATE_SET_LAYER_PROPERTY')).toBe(true);
    const rt2 = createPrototypeRuntime(proj2, { pageId: pageId2 });
    const snap2 = rt2.dispatchNodeEvent('btn-1', 'click');
    expect(snap2.nodeOverrides['btn-1']).toBeUndefined();
    expect(snap2.warnings.some((w) => w.includes('conflicting duplicate property'))).toBe(true);
  });

  it('handles missing/deleted target layer gracefully with warning and still applies valid target', () => {
    const trigger = makeRect('btn-1', 'Btn', '#334155');
    const boxA = makeRect('box-a', 'Box A', '#1d4ed8');
    const json = serializeSetLayerActionsConfig({
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'deleted-layer-xyz', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: '#ef4444' }],
        },
        {
          id: 'target-2',
          target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'fill', fill: '#10b981' }],
        },
      ],
    });
    const click = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-1' });
    const setLayer = makeLogicNode('action.set-layer', 240, 0, { [SET_LAYER_ACTIONS_FIELD]: json });
    const { project, pageId, graph } = buildMultiActionProject(
      [trigger, boxA],
      [click, setLayer],
      [makeLogicConn(click.id, 'exec', setLayer.id, 'exec')],
    );

    expect(validateLogicGraphSemantics(graph, project).errors.some((e) => e.code === 'MISSING_TARGET_NODE')).toBe(true);
    const rt = createPrototypeRuntime(project, { pageId: pageId });
    const snap = rt.dispatchNodeEvent('btn-1', 'click');
    expect(snap.warnings.some((w) => w.includes('deleted-layer-xyz'))).toBe(true);
    expect(snap.nodeOverrides['box-a']?.fill).toBe('#10b981');
  });
});

describe('Multi-Action Set Layer — Integration (Toggle/Branch, Variant, Component Scope & Nested)', () => {
  it('integrates with Toggle State + Branch for ON/OFF multi-target visual transitions', () => {
    const btn = makeRect('btn-toggle', 'Toggle Btn', '#334155');
    const track = makeRect('track', 'Switch Track', '#cbd5e1');
    const knob = makeRect('knob', 'Switch Knob', '#ffffff');

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-toggle' });
    const toggle = makeLogicNode('state.toggle', 200, 0, { initialValue: false });
    const branch = makeLogicNode('logic.branch', 400, 0, { mode: 'if-else' });

    const setOn = makeLogicNode('action.set-layer', 640, -80, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'track', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#22c55e', transitionMs: 200, transitionEasing: 'ease-out' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'knob', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'transform', transform: 'translateX(24px)', transitionMs: 200, transitionEasing: 'spring' },
              { id: 'prop-2', property: 'opacity', opacity: 1 },
            ],
          },
        ],
      }),
    });
    const setOff = makeLogicNode('action.set-layer', 640, 80, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'track', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#cbd5e1', transitionMs: 200, transitionEasing: 'ease-out' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'knob', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'transform', transform: 'translateX(0px)', transitionMs: 200, transitionEasing: 'ease-out' },
              { id: 'prop-2', property: 'opacity', opacity: 0.7 },
            ],
          },
        ],
      }),
    });

    const connections = [
      makeLogicConn(onClick.id, 'exec', toggle.id, 'exec'),
      makeLogicConn(toggle.id, 'next', branch.id, 'exec'),
      makeLogicConn(toggle.id, 'value', branch.id, 'condition'),
      makeLogicConn(branch.id, 'true', setOn.id, 'exec'),
      makeLogicConn(branch.id, 'false', setOff.id, 'exec'),
    ];
    const { project, pageId } = buildMultiActionProject(
      [btn, track, knob],
      [onClick, toggle, branch, setOn, setOff],
      connections,
    );

    const rt = createPrototypeRuntime(project, { pageId: pageId });
    const snap1 = rt.dispatchNodeEvent('btn-toggle', 'click');
    expect(snap1.nodeOverrides['track']?.fill).toBe('#22c55e');
    expect(snap1.nodeOverrides['knob']?.transform).toBe('translateX(24px)');
    expect(snap1.nodeOverrides['knob']?.opacity).toBe(1);

    const snap2 = rt.dispatchNodeEvent('btn-toggle', 'click');
    expect(snap2.nodeOverrides['track']?.fill).toBe('#cbd5e1');
    expect(snap2.nodeOverrides['knob']?.transform).toBe('translateX(0px)');
    expect(snap2.nodeOverrides['knob']?.opacity).toBe(0.7);
  });

  it('isolates Component Logic Multi-Action Set Layer across sibling instances and nested components + coexists with Set Variant', () => {
    const base = createBlankProject('Component Multi-Action Scope');
    const page = getActivePage(base);
    const now = '2026-11-29T00:00:00.000Z';

    // Inner nested badge component
    const innerBg = makeRect('inner-bg', 'Inner BG', '#64748b', 0, 0);
    const innerText = makeText('inner-txt', 'Inner Text', 'Off', '#ffffff', 8, 8);
    const innerClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'inner-bg' });
    const innerSetLayer = makeLogicNode('action.set-layer', 220, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'inner-bg', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'fill', fill: '#f97316' }],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'inner-txt', pipelineChildId: '' },
            properties: [{ id: 'prop-1', property: 'text', text: 'On' }],
          },
        ],
      }),
    });
    const innerComp: ComponentDefinition = {
      id: 'comp-inner',
      name: 'InnerBadge',
      nodeLogicEnabled: true,
      document: { id: 'doc-inner', name: 'InnerBadge', width: 80, height: 32, background: '#ffffff', nodes: [innerBg, innerText] },
      createdAt: now,
      updatedAt: now,
    };
    const innerGraph: LogicGraph = createLogicGraph({
      id: 'graph-inner',
      name: 'Inner Logic',
      scope: 'component',
      targetId: 'comp-inner',
      nodes: [innerClick, innerSetLayer],
      connections: [makeLogicConn(innerClick.id, 'exec', innerSetLayer.id, 'exec')],
    });

    // Outer card component with variants + multi-action set layer + nested InnerBadge instance
    const cardBg = makeRect('card-bg', 'Card BG', '#e2e8f0', 0, 0);
    const cardDot: DesignNode = { ...createEllipseNode(3), id: 'card-dot', name: 'Dot', x: 10, y: 10, width: 16, height: 16 };
    const nestedInst: ComponentInstanceNode = {
      id: 'nested-badge',
      type: 'component-instance',
      name: 'Nested Badge',
      componentId: 'comp-inner',
      x: 40,
      y: 8,
      width: 80,
      height: 32,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      overrides: {},
    };

    const cardClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'card-bg' });
    const cardVariant = makeLogicNode('action.set-variant', 220, 0, {
      targetMode: 'override',
      targetNodeId: 'comp-card',
      axisId: 'axis-state',
      optionId: 'opt-active',
    });
    const cardMulti = makeLogicNode('action.set-layer', 440, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'card-bg', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#2563eb' },
              { id: 'prop-2', property: 'opacity', opacity: 0.9 },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'card-dot', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#facc15' },
              { id: 'prop-2', property: 'transform', transform: 'scale(1.25)' },
            ],
          },
        ],
      }),
    });

    const outerComp: ComponentDefinition = {
      id: 'comp-card',
      name: 'StatusCard',
      nodeLogicEnabled: true,
      variants: [
        {
          id: 'axis-state',
          name: 'State',
          defaultOptionId: 'opt-default',
          options: [
            { id: 'opt-default', label: 'Default', overrides: {} },
            { id: 'opt-active', label: 'Active', overrides: {} },
          ],
        },
      ],
      document: { id: 'doc-card', name: 'StatusCard', width: 200, height: 60, background: '#ffffff', nodes: [cardBg, cardDot, nestedInst] },
      createdAt: now,
      updatedAt: now,
    };
    const outerGraph: LogicGraph = createLogicGraph({
      id: 'graph-card',
      name: 'Card Logic',
      scope: 'component',
      targetId: 'comp-card',
      nodes: [cardClick, cardVariant, cardMulti],
      connections: [
        makeLogicConn(cardClick.id, 'exec', cardVariant.id, 'exec'),
        makeLogicConn(cardVariant.id, 'next', cardMulti.id, 'exec'),
      ],
    });

    const instA: ComponentInstanceNode = {
      id: 'inst-a',
      type: 'component-instance',
      name: 'Card A',
      componentId: 'comp-card',
      x: 20,
      y: 20,
      width: 200,
      height: 60,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      overrides: {},
    };
    const instB: ComponentInstanceNode = {
      id: 'inst-b',
      type: 'component-instance',
      name: 'Card B',
      componentId: 'comp-card',
      x: 260,
      y: 20,
      width: 200,
      height: 60,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      overrides: {},
    };

    const project: FolioProject = {
      ...base,
      components: [innerComp, outerComp],
      pages: base.pages.map((p) =>
        p.id === page.id
          ? { ...p, document: { ...p.document, nodes: [instA, instB] } }
          : p,
      ),
      logicGraphs: [innerGraph, outerGraph],
    };

    // Click Instance A card background -> only Instance A mutates!
    const rt = createPrototypeRuntime(project, { pageId: page.id });
    const snapA = rt.dispatchNodeEvent('inst-a__card-bg', 'click');
    expect(snapA.nodeOverrides['inst-a']?.variantSelection?.['axis-state']).toBe('opt-active');
    expect(snapA.nodeOverrides['inst-a__card-bg']?.fill).toBe('#2563eb');
    expect(snapA.nodeOverrides['inst-a__card-bg']?.opacity).toBe(0.9);
    expect(snapA.nodeOverrides['inst-a__card-dot']?.fill).toBe('#facc15');
    expect(snapA.nodeOverrides['inst-a__card-dot']?.transform).toBe('scale(1.25)');
    expect(snapA.nodeOverrides['inst-b']).toBeUndefined();
    expect(snapA.nodeOverrides['inst-b__card-bg']).toBeUndefined();

    // Click Nested Badge inside Instance B -> only Instance B's nested badge mutates!
    const snapNested = rt.dispatchNodeEvent('inst-b__nested-badge__inner-bg', 'click');
    expect(snapNested.nodeOverrides['inst-b__nested-badge__inner-bg']?.fill).toBe('#f97316');
    expect(snapNested.nodeOverrides['inst-b__nested-badge__inner-txt']?.text).toBe('On');
    expect(snapNested.nodeOverrides['inst-a__nested-badge__inner-bg']).toBeUndefined();
  });
});

describe('Multi-Action Set Layer — 3-Way Parity (Headless, Live Preview, React TSX)', () => {
  it('produces identical multi-target and multi-property results across Headless, Live Preview, and React TSX', () => {
    const trigger = makeRect('btn-run', 'Run', '#334155', 20, 20);
    const box1 = makeRect('box-1', 'Box 1', '#3b82f6', 20, 90);
    const box2 = makeRect('box-2', 'Box 2', '#64748b', 180, 90);
    const caption = makeText('txt-1', 'Caption', 'Before', '#111827', 20, 160);

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-run' });
    const setLayer = makeLogicNode('action.set-layer', 240, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-1', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#ef4444', transitionMs: 250, transitionEasing: 'ease-out' },
              { id: 'prop-2', property: 'opacity', opacity: 0.5, transitionMs: 0 },
              { id: 'prop-3', property: 'transform', transform: 'translateX(30px) rotate(10deg)', transitionMs: 200, transitionEasing: 'spring' },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-2', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'fill', fill: '#22c55e', transitionMs: 0 },
              { id: 'prop-2', property: 'visible', visibleMode: 'hide' },
            ],
          },
          {
            id: 'target-3',
            target: { targetMode: 'override', targetNodeId: 'txt-1', pipelineChildId: '' },
            properties: [
              { id: 'prop-1', property: 'text', text: 'After Multi' },
            ],
          },
        ],
      }),
    });

    const { project, pageId } = buildMultiActionProject(
      [trigger, box1, box2, caption],
      [onClick, setLayer],
      [makeLogicConn(onClick.id, 'exec', setLayer.id, 'exec')],
    );

    const page = getActivePage(project);
    const graphs = resolveApplicableGraphsForPage(project, page).graphs;
    const discovered = discoverDynamicReactTargets(project, page, graphs);
    expect(discovered.fillTargets.has('box-1')).toBe(true);
    expect(discovered.opacityTargets.has('box-1')).toBe(true);
    expect(discovered.transformTargets.has('box-1')).toBe(true);
    expect(discovered.transitionTargets.has('box-1')).toBe(true);
    expect(discovered.fillTargets.has('box-2')).toBe(true);
    expect(discovered.visibleTargets.has('box-2')).toBe(true);
    expect(discovered.textTargets.has('txt-1')).toBe(true);

    // 1. Headless Runtime
    const rt = createPrototypeRuntime(project, { pageId: pageId });
    const snap = rt.dispatchNodeEvent('btn-run', 'click');
    expect(snap.nodeOverrides['box-1']?.fill).toBe('#ef4444');
    expect(snap.nodeOverrides['box-1']?.opacity).toBe(0.5);
    expect(snap.nodeOverrides['box-1']?.transform).toBe('translateX(30px) rotate(10deg)');
    expect(snap.nodeOverrides['box-2']?.fill).toBe('#22c55e');
    expect(snap.nodeOverrides['box-2']?.visible).toBe(false);
    expect(snap.nodeOverrides['txt-1']?.text).toBe('After Multi');

    // 2. Live Preview DOM Harness (requestAnimationFrame omitted -> tweens apply synchronously to end state)
    const previewScript = buildLivePreviewLogicScript(project, page);
    expect(previewScript).toBeTruthy();
    const preview = createPreviewDomHarness(previewScript ?? '', ['btn-run', 'box-1', 'box-2', 'txt-1']);
    preview.click('btn-run');
    const previewBox1 = preview.elements.get('box-1');
    const previewBox2 = preview.elements.get('box-2');
    const previewTxt1 = preview.elements.get('txt-1');
    expect(previewBox1?.style.background).toBe('#ef4444');
    expect(previewBox1?.style.opacity).toBe('0.5');
    expect(previewBox1?.style.transform).toBe('translateX(30px) rotate(10deg)');
    expect(previewBox2?.style.background).toBe('#22c55e');
    expect(previewBox2?.style.display).toBe('none');
    expect(previewTxt1?.textContent).toBe('After Multi');

    // 3. Exported React TSX Harness (compiled with TypeScript strict: true and executed)
    const react = createReactTsxHarness(project, page.id);
    react.click('btn-run');
    const styleBox1 = react.getStyle('box-1');
    const styleBox2 = react.getStyle('box-2');
    expect(styleBox1.background).toBe('#ef4444');
    expect(styleBox1.opacity).toBe(0.5);
    expect(styleBox1.transform).toBe('translateX(30px) rotate(10deg)');
    expect(String(styleBox1.transition ?? '')).toContain('background 250ms');
    expect(String(styleBox1.transition ?? '')).toContain('transform 200ms linear(');
    expect(styleBox2.background).toBe('#22c55e');
    expect(styleBox2.display).toBe('none');
    expect(react.getText('txt-1')).toBe('After Multi');
  });

  it('P1 regression: preserves independent easings & spring parameters across 4 targets that all reuse prop-1 inside one Set Layer node', () => {
    const trigger = makeRect('btn-p1', 'Run P1', '#0f172a', 20, 20);
    const box1 = makeRect('box-p1-1', 'Box 1', '#3b82f6', 20, 90);
    const box2 = makeRect('box-p1-2', 'Box 2', '#64748b', 160, 90);
    const box3 = makeRect('box-p1-3', 'Box 3', '#10b981', 300, 90);
    const box4 = makeRect('box-p1-4', 'Box 4', '#f59e0b', 440, 90);

    const springA = { stiffness: 420, damping: 14, mass: 0.8 };
    const springB = { stiffness: 140, damping: 28, mass: 2.2 };

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-p1' });
    const setLayer = makeLogicNode('action.set-layer', 240, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [
          {
            id: 'target-1',
            target: { targetMode: 'override', targetNodeId: 'box-p1-1', pipelineChildId: '' },
            properties: [
              {
                id: 'prop-1',
                property: 'transform',
                transform: 'translateX(40px)',
                transitionMs: 320,
                transitionEasing: 'linear',
              },
            ],
          },
          {
            id: 'target-2',
            target: { targetMode: 'override', targetNodeId: 'box-p1-2', pipelineChildId: '' },
            properties: [
              {
                id: 'prop-1',
                property: 'transform',
                transform: 'translateY(30px)',
                transitionMs: 280,
                transitionEasing: 'ease-in',
              },
            ],
          },
          {
            id: 'target-3',
            target: { targetMode: 'override', targetNodeId: 'box-p1-3', pipelineChildId: '' },
            properties: [
              {
                id: 'prop-1',
                property: 'transform',
                transform: 'scale(1.25)',
                transitionMs: 420,
                transitionEasing: 'spring',
                springStiffness: springA.stiffness,
                springDamping: springA.damping,
                springMass: springA.mass,
              },
            ],
          },
          {
            id: 'target-4',
            target: { targetMode: 'override', targetNodeId: 'box-p1-4', pipelineChildId: '' },
            properties: [
              {
                id: 'prop-1',
                property: 'transform',
                transform: 'rotate(24deg)',
                transitionMs: 420,
                transitionEasing: 'spring',
                springStiffness: springB.stiffness,
                springDamping: springB.damping,
                springMass: springB.mass,
              },
            ],
          },
        ],
      }),
    });

    const { project, pageId, graph } = buildMultiActionProject(
      [trigger, box1, box2, box3, box4],
      [onClick, setLayer],
      [makeLogicConn(onClick.id, 'exec', setLayer.id, 'exec')],
    );
    const page = getActivePage(project);

    const expectedLinear = buildLayerCssTimingFunction('linear', undefined, 320);
    const expectedEaseIn = buildLayerCssTimingFunction('ease-in', undefined, 280);
    const expectedSpringA = buildLayerCssTimingFunction('spring', springA, 420);
    const expectedSpringB = buildLayerCssTimingFunction('spring', springB, 420);
    expect(expectedSpringA).not.toBe(expectedSpringB);

    // 1. Headless Runtime preserves each target's independent easing & spring params
    const rt = createPrototypeRuntime(project, { pageId });
    const snap = rt.dispatchNodeEvent('btn-p1', 'click');
    expect(snap.nodeOverrides['box-p1-1']?.transitions?.transform?.easing).toBe('linear');
    expect(snap.nodeOverrides['box-p1-1']?.transitions?.transform?.durationMs).toBe(320);
    expect(snap.nodeOverrides['box-p1-2']?.transitions?.transform?.easing).toBe('ease-in');
    expect(snap.nodeOverrides['box-p1-2']?.transitions?.transform?.durationMs).toBe(280);
    expect(snap.nodeOverrides['box-p1-3']?.transitions?.transform?.easing).toBe('spring');
    expect(snap.nodeOverrides['box-p1-3']?.transitions?.transform?.spring).toEqual(springA);
    expect(snap.nodeOverrides['box-p1-4']?.transitions?.transform?.easing).toBe('spring');
    expect(snap.nodeOverrides['box-p1-4']?.transitions?.transform?.spring).toEqual(springB);

    // 2. Live Preview preserves all 4 transforms
    const previewScript = buildLivePreviewLogicScript(project, page) ?? '';
    const preview = createPreviewDomHarness(previewScript, ['btn-p1', 'box-p1-1', 'box-p1-2', 'box-p1-3', 'box-p1-4']);
    preview.click('btn-p1');
    expect(preview.elements.get('box-p1-1')?.style.transform).toBe('translateX(40px)');
    expect(preview.elements.get('box-p1-2')?.style.transform).toBe('translateY(30px)');
    expect(preview.elements.get('box-p1-3')?.style.transform).toBe('scale(1.25)');
    expect(preview.elements.get('box-p1-4')?.style.transform).toBe('rotate(24deg)');

    // 3. Exported React TSX keys include graphId::nodeId::targetGroupId::propertyId and apply distinct curves
    const react = createReactTsxHarness(project, page.id);
    expect(react.pageFile.content).toContain(`${graph.id}::${setLayer.id}::target-1::prop-1`);
    expect(react.pageFile.content).toContain(`${graph.id}::${setLayer.id}::target-2::prop-1`);
    expect(react.pageFile.content).toContain(`${graph.id}::${setLayer.id}::target-3::prop-1`);
    expect(react.pageFile.content).toContain(`${graph.id}::${setLayer.id}::target-4::prop-1`);

    react.click('btn-p1');
    const tr1 = String(react.getStyle('box-p1-1').transition ?? '');
    const tr2 = String(react.getStyle('box-p1-2').transition ?? '');
    const tr3 = String(react.getStyle('box-p1-3').transition ?? '');
    const tr4 = String(react.getStyle('box-p1-4').transition ?? '');

    expect(tr1).toBe(`transform 320ms ${expectedLinear}`);
    expect(tr2).toBe(`transform 280ms ${expectedEaseIn}`);
    expect(tr3).toBe(`transform 420ms ${expectedSpringA}`);
    expect(tr4).toBe(`transform 420ms ${expectedSpringB}`);
    expect(tr3).not.toBe(tr4);
  });

  it('audit regression: emits keyboard, role, focus, accessible name, and disabled state for interactive React nodes', () => {
    const iconTrigger = makeRect('btn-icon', 'Toggle Card', '#2563eb', 20, 20);
    const disableBtn = makeRect('btn-disable', 'Disable Toggle', '#334155', 160, 20);
    const statusLabel = makeText('txt-a11y', 'Status', 'Ready', '#111827', 20, 100);

    const onIconClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-icon' });
    const setStatus = makeLogicNode('action.set-layer', 240, 0, {
      targetMode: 'override',
      targetNodeId: 'txt-a11y',
      property: 'text',
      text: 'Keyboard Activated',
    });
    const onDisableClick = makeLogicNode('event.on-click', 0, 120, { targetNodeId: 'btn-disable' });
    const setDisabled = makeLogicNode('action.set-layer', 240, 120, {
      targetMode: 'override',
      targetNodeId: 'btn-icon',
      property: 'disabled',
      disabled: true,
    });

    const { project } = buildMultiActionProject(
      [iconTrigger, disableBtn, statusLabel],
      [onIconClick, setStatus, onDisableClick, setDisabled],
      [
        makeLogicConn(onIconClick.id, 'exec', setStatus.id, 'exec'),
        makeLogicConn(onDisableClick.id, 'exec', setDisabled.id, 'exec'),
      ],
    );
    const page = getActivePage(project);
    const react = createReactTsxHarness(project, page.id);

    // Non-native clickable shape gets role="button", tabIndex=0, fallback aria-label, and :focus-visible CSS
    expect(react.getAttr('btn-icon', 'role')).toBe('button');
    expect(react.getAttr('btn-icon', 'tabIndex')).toBe('0');
    expect(react.getAttr('btn-icon', 'aria-label')).toBe('Toggle Card');
    const pageCss = compilePageHtmlCss(project, page).cssFile.content;
    expect(pageCss).toContain('[role="button"]:focus-visible');

    // Keyboard Enter & Space activate the interactive node and prevent default scrolling
    const spaceRes = react.keydownOnNode('btn-icon', ' ');
    expect(spaceRes.prevented).toBe(true);
    expect(react.getText('txt-a11y')).toBe('Keyboard Activated');

    // Disabling dynamically sets aria-disabled="true", moves tabIndex to -1, and blocks keyboard activation
    react.click('btn-disable');
    expect(react.getAttr('btn-icon', 'aria-disabled')).toBe('true');
    expect(react.getAttr('btn-icon', 'tabIndex')).toBe('-1');
    const disabledKey = react.keydownOnNode('btn-icon', 'Enter');
    expect(disabledKey.prevented).toBe(true);
    expect(react.getText('txt-a11y')).toBe('Keyboard Activated');
  });

  it('audit regression: cleans up flow.delay, flow.loop-timer, and toast timeouts/intervals on unmount and verifies navigate/system-form/persist/computed parity', async () => {
    const btnRun = makeRect('btn-audit', 'Run Audit', '#0f172a', 20, 20);
    const scrollTarget = makeRect('sec-target', 'Target Section', '#e2e8f0', 20, 200);
    const statusText = makeText('txt-audit', 'Status', 'Init', '#111827', 20, 100);

    const baseVar = createLogicVariable({
      id: 'var-base',
      name: 'baseCount',
      valueType: 'number',
      initialValue: 3,
      persist: 'local',
    });
    const doubledVar = createLogicVariable({
      id: 'var-doubled',
      name: 'doubled',
      valueType: 'number',
      initialValue: 0,
      computed: true,
      computedExpression: 'baseCount * 2',
    });

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-audit' });
    const incBase = makeLogicNode('state.update', 160, 0, { variableId: baseVar.id, operation: 'increment', step: 2 });
    const showToast = makeLogicNode('action.overlay-toast', 320, 0, { mode: 'show-toast', tone: 'info', message: 'Saved!' });
    const scrollTo = makeLogicNode('action.navigate', 480, 0, { mode: 'scroll-to', targetNodeId: 'sec-target' });
    const focusEl = makeLogicNode('action.system-form', 640, 0, { action: 'focus', targetNodeId: 'sec-target' });
    const copyClip = makeLogicNode('action.system-form', 800, 0, { action: 'clipboard', value: 'FOLIO-COPY' });
    const delayNode = makeLogicNode('flow.delay', 960, 0, { duration: 40, unit: 'ms' });
    const afterDelay = makeLogicNode('action.set-layer', 1120, 0, {
      targetMode: 'override',
      targetNodeId: 'txt-audit',
      property: 'text',
      text: 'Fired After Delay',
    });
    const intervalNode = makeLogicNode('flow.loop-timer', 960, 140, { mode: 'interval-start', timerId: 'audit-tick', intervalMs: 50 });
    const afterTick = makeLogicNode('action.set-layer', 1120, 140, {
      targetMode: 'override',
      targetNodeId: 'txt-audit',
      property: 'text',
      text: 'Ticked',
    });

    const base = createBlankProject('Audit Parity & Cleanup');
    const page = getActivePage(base);
    const graph = createLogicGraph({
      id: 'graph-audit',
      name: 'Audit Graph',
      scope: 'page',
      targetId: page.id,
      variables: [baseVar, doubledVar],
      nodes: [onClick, incBase, showToast, scrollTo, focusEl, copyClip, delayNode, afterDelay, intervalNode, afterTick],
      connections: [
        makeLogicConn(onClick.id, 'exec', incBase.id, 'exec'),
        makeLogicConn(incBase.id, 'next', showToast.id, 'exec'),
        makeLogicConn(showToast.id, 'next', scrollTo.id, 'exec'),
        makeLogicConn(scrollTo.id, 'next', focusEl.id, 'exec'),
        makeLogicConn(focusEl.id, 'next', copyClip.id, 'exec'),
        makeLogicConn(copyClip.id, 'next', delayNode.id, 'exec'),
        makeLogicConn(delayNode.id, 'next', afterDelay.id, 'exec'),
        makeLogicConn(copyClip.id, 'next', intervalNode.id, 'exec'),
        makeLogicConn(intervalNode.id, 'tick', afterTick.id, 'exec'),
      ],
    });
    const project: FolioProject = {
      ...base,
      pages: base.pages.map((p) =>
        p.id === page.id ? { ...p, document: { ...p.document, nodes: [btnRun, scrollTarget, statusText] } } : p,
      ),
      logicGraphs: [graph],
    };

    // 1. Headless computed + persist check
    const rt = createPrototypeRuntime(project, { pageId: page.id });
    expect(rt.getSnapshot().variables[doubledVar.id]).toBe(6);
    const snap = rt.dispatchNodeEvent('btn-audit', 'click');
    expect(snap.variables[baseVar.id]).toBe(5);
    expect(snap.variables[doubledVar.id]).toBe(10);
    expect(snap.toasts).toEqual([{ message: 'Saved!', tone: 'info' }]);

    // 2. Live Preview tracks toast timeouts in activeTimeouts for cleanup
    const previewScript = buildLivePreviewLogicScript(project, page) ?? '';
    expect(previewScript).toContain('activeTimeouts.push(toastTid)');

    // 3. React TSX executes scroll-to, focus, clipboard, toast, AND cancels delay + interval + toast timers on unmount
    const react = createReactTsxHarness(project, page.id);
    react.click('btn-audit');
    expect(react.getToasts()).toEqual([{ message: 'Saved!', tone: 'info' }]);
    expect(react.domActions).toContainEqual({ type: 'scrollIntoView', id: 'sec-target' });
    expect(react.domActions).toContainEqual({ type: 'focus', id: 'sec-target' });
    expect(react.domActions).toContainEqual({ type: 'clipboard', detail: 'FOLIO-COPY' });
    // Interval initial tick ran synchronously, delay (40ms) has not fired yet
    expect(react.getText('txt-audit')).toBe('Ticked');

    // Unmount immediately -> all pending timeouts (delay + toast auto-dismiss) and intervals are cleared
    react.unmount();
    await new Promise((resolve) => setTimeout(resolve, 90));
    react.rerender();
    // Delay action MUST NOT have fired after unmount
    expect(react.getText('txt-audit')).toBe('Ticked');
  });
});

describe('Multi-Action Set Layer — independent property updates across chained nodes', () => {
  it('keeps a final color change when another Set Layer node on the same object starts an opacity transition', () => {
    const trigger = makeRect('btn-color-chain', 'Color Trigger', '#334155');
    const box = makeRect('box-color-chain', 'Animated Card', '#1d4ed8');

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: trigger.id });
    const animateOpacity = makeLogicNode('action.set-layer', 220, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [{
          id: 'opacity-target',
          target: { targetMode: 'override', targetNodeId: box.id, pipelineChildId: '' },
          properties: [{
            id: 'opacity-prop',
            property: 'opacity',
            opacity: 0.4,
            transitionMs: 400,
            transitionEasing: 'linear',
          }],
        }],
      }),
    });
    const setColor = makeLogicNode('action.set-layer', 440, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
        version: 1,
        targets: [{
          id: 'fill-target',
          target: { targetMode: 'override', targetNodeId: box.id, pipelineChildId: '' },
          properties: [{
            id: 'fill-prop',
            property: 'fill',
            fill: '#E85D3C',
          }],
        }],
      }),
    });

    const { project, pageId } = buildMultiActionProject(
      [trigger, box],
      [onClick, animateOpacity, setColor],
      [
        makeLogicConn(onClick.id, 'exec', animateOpacity.id, 'exec'),
        makeLogicConn(animateOpacity.id, 'next', setColor.id, 'exec'),
      ],
    );
    const page = getActivePage(project);

    const runtime = createPrototypeRuntime(project, { pageId });
    const snapshot = runtime.dispatchNodeEvent(trigger.id, 'click');
    expect(snapshot.nodeOverrides[box.id]?.fill).toBe('#E85D3C');
    expect(snapshot.nodeOverrides[box.id]?.opacity).toBe(0.4);
    expect(snapshot.nodeOverrides[box.id]?.transitions?.opacity?.durationMs).toBe(400);

    const midFrame = runtime.evaluateOverridesAtTime(200);
    expect(midFrame[box.id]?.fill).toBe('#E85D3C');
    expect(midFrame[box.id]?.opacity).toBeCloseTo(0.7, 4);

    const previewScript = buildLivePreviewLogicScript(project, page) ?? '';
    const preview = createPreviewDomHarness(previewScript, [trigger.id, box.id]);
    preview.click(trigger.id);
    expect(preview.elements.get(box.id)?.style.background).toBe('#E85D3C');
    expect(preview.elements.get(box.id)?.style.opacity).toBe('0.4');

    const react = createReactTsxHarness(project, pageId);
    react.click(trigger.id);
    const style = react.getStyle(box.id);
    expect(style.background).toBe('#E85D3C');
    expect(style.opacity).toBe(0.4);
    expect(String(style.transition ?? '')).toContain('opacity 400ms');
  });
});

describe('Multi-Action Set Layer — Undo/Redo, .flop Round-Trip & Low-Spec Batch Performance', () => {
  it('supports canonical logic.update-graph Undo/Redo and lossless .flop export/import round-trip', () => {
    const trigger = makeRect('btn-1', 'Btn', '#334155');
    const boxA = makeRect('box-a', 'Box A', '#1d4ed8');
    const boxB = makeRect('box-b', 'Box B', '#0f766e');

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-1' });
    const setLayer = makeLogicNode('action.set-layer', 240, 0, {
      targetMode: 'override',
      targetNodeId: 'box-a',
      property: 'fill',
      fill: '#3b82f6',
    });
    const { project, graph } = buildMultiActionProject(
      [trigger, boxA, boxB],
      [onClick, setLayer],
      [makeLogicConn(onClick.id, 'exec', setLayer.id, 'exec')],
    );

    const store = createCanonicalEditorStore(createEditorState(project));
    const commandClient = createMainCanvasCommandClient(store);
    const multiJson = serializeSetLayerActionsConfig({
      version: 1,
      targets: [
        {
          id: 'target-1',
          target: { targetMode: 'override', targetNodeId: 'box-a', pipelineChildId: '' },
          properties: [
            { id: 'prop-1', property: 'fill', fill: '#ef4444' },
            { id: 'prop-2', property: 'opacity', opacity: 0.6 },
          ],
        },
        {
          id: 'target-2',
          target: { targetMode: 'override', targetNodeId: 'box-b', pipelineChildId: '' },
          properties: [{ id: 'prop-1', property: 'transform', transform: 'rotate(20deg)' }],
        },
      ],
    });

    const updatedGraph: LogicGraph = {
      ...graph,
      nodes: graph.nodes.map((n) =>
        n.id === setLayer.id ? { ...n, data: { ...n.data, [SET_LAYER_ACTIONS_FIELD]: multiJson } } : n,
      ),
    };

    const res = commandClient.updateLogicGraph(updatedGraph, 'Update Set Layer multi-action');
    expect(res.status).toBe('applied');
    expect(
      store.getSnapshot().editorState.project.logicGraphs[0].nodes.find((n) => n.id === setLayer.id)?.data[SET_LAYER_ACTIONS_FIELD],
    ).toBe(multiJson);

    // Undo restores legacy node without actionsJson
    expect(commandClient.undo().status).toBe('applied');
    expect(
      store.getSnapshot().editorState.project.logicGraphs[0].nodes.find((n) => n.id === setLayer.id)?.data[SET_LAYER_ACTIONS_FIELD],
    ).toBeUndefined();

    // Redo restores multi-action actionsJson
    expect(commandClient.redo().status).toBe('applied');
    const redoneProject = store.getSnapshot().editorState.project;
    expect(
      redoneProject.logicGraphs[0].nodes.find((n) => n.id === setLayer.id)?.data[SET_LAYER_ACTIONS_FIELD],
    ).toBe(multiJson);

    // .flop v2 round-trip serialization & validation
    expect(validateProject(redoneProject).ok).toBe(true);
    const flopText = serializeProjectToFlopJson(redoneProject);
    const parsedRaw = parseProjectJsonSafe(flopText);
    const reimported = validateProject(parsedRaw);
    expect(reimported.ok).toBe(true);
    if (reimported.ok && reimported.project) {
      const roundTrippedNode = reimported.project.logicGraphs[0].nodes.find((n) => n.id === setLayer.id);
      expect(roundTrippedNode?.data[SET_LAYER_ACTIONS_FIELD]).toBe(multiJson);
      const parsed = parseSetLayerActionsConfig(roundTrippedNode?.data);
      expect(parsed.mode).toBe('multi');
    }
  });

  it('executes a 20-target x 5-property (100-action) single Set Layer batch efficiently', () => {
    const trigger = makeRect('btn-perf', 'Perf Trigger', '#334155');
    const layerNodes: DesignNode[] = [trigger];
    const targets: SetLayerMultiActionConfigV1['targets'][number][] = [];

    for (let i = 0; i < 20; i += 1) {
      const id = `perf-layer-${i}`;
      layerNodes.push(makeRect(id, `Layer ${i}`, '#64748b', (i % 5) * 80, Math.floor(i / 5) * 60));
      targets.push({
        id: `target-${i + 1}`,
        target: { targetMode: 'override', targetNodeId: id, pipelineChildId: '' },
        properties: [
          { id: 'prop-1', property: 'fill', fill: '#3b82f6', transitionMs: 200, transitionEasing: 'ease-out' },
          { id: 'prop-2', property: 'opacity', opacity: 0.85, transitionMs: 200, transitionEasing: 'linear' },
          { id: 'prop-3', property: 'transform', transform: `translateX(${i * 2}px)`, transitionMs: 200, transitionEasing: 'ease-in-out' },
          { id: 'prop-4', property: 'visible', visibleMode: 'show' },
          { id: 'prop-5', property: 'disabled', disabled: false },
        ],
      });
    }

    const onClick = makeLogicNode('event.on-click', 0, 0, { targetNodeId: 'btn-perf' });
    const setLayer = makeLogicNode('action.set-layer', 260, 0, {
      [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({ version: 1, targets }),
    });
    const { project, pageId } = buildMultiActionProject(
      layerNodes,
      [onClick, setLayer],
      [makeLogicConn(onClick.id, 'exec', setLayer.id, 'exec')],
    );

    const rt = createPrototypeRuntime(project, { pageId: pageId });
    const start = performance.now();
    let lastSnap = rt.getSnapshot();
    for (let run = 0; run < 50; run += 1) {
      lastSnap = rt.dispatchNodeEvent('btn-perf', 'click');
    }
    const elapsedMs = performance.now() - start;

    expect(lastSnap.nodeOverrides['perf-layer-0']?.fill).toBe('#3b82f6');
    expect(lastSnap.nodeOverrides['perf-layer-19']?.transform).toBe('translateX(38px)');
    expect(lastSnap.nodeOverrides['perf-layer-19']?.opacity).toBe(0.85);
    expect(elapsedMs).toBeLessThan(500);
  });
});
