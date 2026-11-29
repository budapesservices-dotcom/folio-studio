import { describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';

vi.mock('preact/hooks', () => ({
  useState: <T,>(initial: T | (() => T)) => [
    typeof initial === 'function' ? (initial as () => T)() : initial,
    vi.fn(),
  ],
  useEffect: vi.fn(),
  useMemo: <T,>(fn: () => T) => fn(),
  useCallback: <T extends (...args: never[]) => unknown>(fn: T) => fn,
  useRef: <T,>(initial: T) => ({ current: initial }),
}));

import { InspectorComponentContractSection } from '../src/app/workspace/InspectorComponentContractSection';
import { NodeLogicInspector } from '../src/app/workspace/NodeLogicInspector';
import {
  createComponentInstance,
  createComponentSlot,
  createComponentVariantAxis,
} from '../src/core/document/components';
import {
  createEllipseNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { migrateProjectToV2 } from '../src/core/document/migrations';
import { getActivePage } from '../src/core/document/project';
import type {
  ComponentDefinition,
  DesignNode,
  FolioProject,
  ImageNode,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import {
  parseProjectJsonSafe,
  serializeProjectToFlopJson,
} from '../src/core/persistence/projectFile';
import { DocumentArtworkContent, MaskedNodeArtwork } from '../src/engines/canvas/artwork';
import {
  buildLivePreviewLogicScript,
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createPrototypeRuntime,
  extractLayerOverrideEntries,
  formatOverridePropertiesSummary,
  hasActiveNodeOverrides,
  resolveEffectiveComponentVariantSummary,
  type PrototypeNodeOverride,
} from '../src/engines/prototype';

type AnyVNode = VNode<Record<string, unknown>>;

function isVNode(value: unknown): value is AnyVNode {
  return Boolean(
    value
      && typeof value === 'object'
      && 'type' in (value as Record<string, unknown>)
      && 'props' in (value as Record<string, unknown>),
  );
}

function expandVNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expandVNode);
  if (!isVNode(node)) return node;
  if (typeof node.type === 'function') {
    const rendered = (node.type as (props: Record<string, unknown>) => unknown)(node.props ?? {});
    return expandVNode(rendered);
  }
  const props = node.props ?? {};
  const nextChildren = props.children !== undefined ? expandVNode(props.children) : undefined;
  return {
    ...node,
    props: {
      ...props,
      ...(nextChildren !== undefined ? { children: nextChildren } : {}),
    },
  };
}

function findVNodes(
  root: unknown,
  predicate: (node: AnyVNode) => boolean,
  out: AnyVNode[] = [],
): AnyVNode[] {
  if (!root) return out;
  if (Array.isArray(root)) {
    for (const item of root) findVNodes(item, predicate, out);
    return out;
  }
  if (!isVNode(root)) return out;
  if (predicate(root)) out.push(root);
  const children = root.props?.children;
  if (children !== undefined) findVNodes(children, predicate, out);
  return out;
}

function getVNodeText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(getVNodeText).join('');
  if (isVNode(node)) return getVNodeText(node.props?.children);
  return '';
}

interface FakePreviewElement {
  id: string;
  tagName: string;
  style: Record<string, string>;
  textContent: string;
  src: string;
  disabled: boolean;
  attrs: Record<string, string>;
  listeners: Record<string, Array<(ev: unknown) => void>>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
  removeAttribute: (name: string) => void;
  addEventListener: (event: string, fn: (ev: unknown) => void) => void;
  querySelector: (selector: string) => null;
}

function createPreviewDomHarness(
  script: string,
  nodeIds: readonly string[],
  options?: {
    tagById?: Readonly<Record<string, string>>;
    initialTextById?: Readonly<Record<string, string>>;
    initialAttrsById?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  },
) {
  const elements = new Map<string, FakePreviewElement>();
  const docListeners: Record<string, Array<(ev: unknown) => void>> = {};

  for (const id of nodeIds) {
    const attrs: Record<string, string> = {
      'data-folio-id': id,
      ...(options?.initialAttrsById?.[id] ?? {}),
    };
    elements.set(id, {
      id,
      tagName: options?.tagById?.[id] ?? 'DIV',
      style: { display: 'block' },
      textContent: options?.initialTextById?.[id] ?? '',
      src: '',
      disabled: false,
      attrs,
      listeners: {},
      getAttribute(name: string) {
        return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
      },
      setAttribute(name: string, value: string) {
        attrs[name] = String(value);
      },
      removeAttribute(name: string) {
        delete attrs[name];
      },
      addEventListener(event: string, fn: (ev: unknown) => void) {
        if (!this.listeners[event]) this.listeners[event] = [];
        this.listeners[event].push(fn);
      },
      querySelector() {
        return null;
      },
    });
  }

  const fakeDocument = {
    querySelectorAll(selector: string) {
      if (selector === '[data-folio-id]') {
        return Array.from(elements.values());
      }
      return [];
    },
    addEventListener(event: string, fn: (ev: unknown) => void) {
      if (!docListeners[event]) docListeners[event] = [];
      docListeners[event].push(fn);
    },
    documentElement: {
      setAttribute() {},
      removeAttribute() {},
    },
    body: {
      appendChild() {},
    },
    createElement() {
      return { style: {}, setAttribute() {}, remove() {} };
    },
  };

  const fakeWindow: Record<string, unknown> = {
    document: fakeDocument,
    location: { origin: 'http://localhost:3000', hash: '' },
    addEventListener() {},
    removeEventListener() {},
  };

  const runner = new Function('window', 'document', script);
  runner(fakeWindow, fakeDocument);

  return {
    elements,
    click(id: string) {
      const el = elements.get(id);
      if (!el) throw new Error(`Missing fake preview element: ${id}`);
      const ev = { target: el, currentTarget: el, preventDefault() {}, stopPropagation() {} };
      for (const fn of el.listeners.click ?? []) fn(ev);
    },
  };
}

/**
 * Builds the exact reproduction component & project:
 * - Toggle Switch component with Rectangle (`track`), Ellipse (`knob`), Text (`label`), and Image (`badge`).
 * - Variant Axis `State` with 2 options (`Off`, `On`).
 *   - `Off` overrides `track.fill = '#334155'`, `track.stroke = '#475569'`, `label.text = 'OFF'`.
 *   - `On` overrides `track.visible = true`, `track.stroke = '#86EFAC'`, `label.text = 'ON'`.
 * - Logic Graph with Toggle State -> Branch (True / False) -> 4 Set Layer nodes + 2 Set Variant nodes.
 */
function buildToggleSwitchScenario(order: 'set-layer-first' | 'set-variant-first') {
  const now = '2026-11-28T00:00:00.000Z';
  const trackBase = createRectNode(0);
  const track: DesignNode = {
    ...trackBase,
    id: 'layer-track',
    name: 'Track Rect',
    x: 0,
    y: 0,
    width: 88,
    height: 44,
    opacity: 1,
    visible: true,
    style: {
      ...trackBase.style,
      fill: '#334155',
      stroke: '#475569',
      strokeWidth: 2,
      radius: 22,
    },
  };
  const knobBase = createEllipseNode(1);
  const knob: DesignNode = {
    ...knobBase,
    id: 'layer-knob',
    name: 'Knob Circle',
    x: 6,
    y: 6,
    width: 32,
    height: 32,
    opacity: 1,
    visible: true,
    style: {
      ...knobBase.style,
      fill: '#F8FAFC',
      stroke: '#CBD5E1',
      strokeWidth: 1,
    },
  };
  const labelBase = createTextNode(2);
  const label: DesignNode = {
    ...labelBase,
    id: 'layer-label',
    name: 'Status Text',
    x: 96,
    y: 12,
    width: 64,
    height: 20,
    text: 'OFF',
    opacity: 1,
    visible: true,
    style: {
      ...labelBase.style,
      fill: '#CBD5E1',
      fontSize: 13,
    },
  };
  const badge: ImageNode = {
    id: 'layer-badge',
    type: 'image',
    name: 'Badge Icon',
    x: 164,
    y: 10,
    width: 24,
    height: 24,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    assetId: 'asset-badge-default',
    naturalWidth: 24,
    naturalHeight: 24,
    style: { fit: 'cover', radius: 4, stroke: '#475569', strokeWidth: 1 },
  };

  const stateAxis = createComponentVariantAxis('State', {
    id: 'axis-state',
    optionLabels: ['Off', 'On'],
  });
  const optOffId = stateAxis.options[0].id;
  const optOnId = stateAxis.options[1].id;

  // Off defines fill + stroke + text; On defines visible + stroke + text (NOT fill!).
  // Previously, running Set Layer(track.fill = '#22C55E') BEFORE Set Variant(On) caused
  // Set Variant to wipe track.fill back to base '#334155' while knob.transform survived!
  stateAxis.options[0].overrides[track.id] = {
    fill: '#334155',
    stroke: '#475569',
  };
  stateAxis.options[0].overrides[label.id] = {
    text: 'OFF',
  };
  stateAxis.options[1].overrides[track.id] = {
    visible: true,
    stroke: '#86EFAC',
  };
  stateAxis.options[1].overrides[label.id] = {
    text: 'ON',
  };

  const slotLabel = createComponentSlot('Label', label.id, {
    id: 'slot-label',
    defaultText: 'OFF',
  });

  const component: ComponentDefinition = {
    id: 'comp-toggle-switch',
    name: 'ToggleSwitch',
    nodeLogicEnabled: true,
    variants: [stateAxis],
    slots: [slotLabel],
    document: {
      id: 'doc-toggle-switch',
      name: 'ToggleSwitch',
      width: 200,
      height: 44,
      background: '#00000000',
      nodes: [track, knob, label, badge],
    },
    createdAt: now,
    updatedAt: now,
  };

  // Component-scoped Node Logic:
  // On Click (track) -> Toggle State -> Branch (True / False)
  //   True:  2 Set Layer nodes (track.fill = '#22C55E', knob.transform = 'translateX(44px)') + 1 Set Variant (On)
  //   False: 2 Set Layer nodes (track.fill = '#EF4444', knob.transform = 'translateX(0px)')  + 1 Set Variant (Off)
  // Total: 4 Set Layer nodes + 2 Set Variant nodes from the same Branch!
  const evClick = createLogicNode({
    id: 'ev-click',
    type: 'event.on-click',
    data: { targetNodeId: track.id },
  });
  const toggleState = createLogicNode({
    id: 'state-toggle',
    type: 'state.toggle',
    data: { initialValue: false },
  });
  const branch = createLogicNode({
    id: 'logic-branch',
    type: 'logic.branch',
    data: { mode: 'if-else' },
  });

  const slTrueFill = createLogicNode({
    id: 'sl-true-fill',
    type: 'action.set-layer',
    data: { targetMode: 'override', targetNodeId: track.id, property: 'fill', fill: '#22C55E' },
  });
  const slTrueTransform = createLogicNode({
    id: 'sl-true-transform',
    type: 'action.set-layer',
    data: {
      targetMode: 'override',
      targetNodeId: knob.id,
      property: 'transform',
      transform: 'translateX(44px)',
    },
  });
  const svTrueOn = createLogicNode({
    id: 'sv-true-on',
    type: 'action.set-variant',
    data: {
      targetMode: 'override',
      targetNodeId: component.id,
      axisId: stateAxis.id,
      optionId: optOnId,
    },
  });

  const slFalseFill = createLogicNode({
    id: 'sl-false-fill',
    type: 'action.set-layer',
    data: { targetMode: 'override', targetNodeId: track.id, property: 'fill', fill: '#EF4444' },
  });
  const slFalseTransform = createLogicNode({
    id: 'sl-false-transform',
    type: 'action.set-layer',
    data: {
      targetMode: 'override',
      targetNodeId: knob.id,
      property: 'transform',
      transform: 'translateX(0px)',
    },
  });
  const svFalseOff = createLogicNode({
    id: 'sv-false-off',
    type: 'action.set-variant',
    data: {
      targetMode: 'override',
      targetNodeId: component.id,
      axisId: stateAxis.id,
      optionId: optOffId,
    },
  });

  const baseConns = [
    createLogicConnection({
      id: 'c-click-toggle',
      sourceNodeId: evClick.id,
      sourcePortId: 'exec',
      targetNodeId: toggleState.id,
      targetPortId: 'exec',
    }),
    createLogicConnection({
      id: 'c-toggle-branch-exec',
      sourceNodeId: toggleState.id,
      sourcePortId: 'next',
      targetNodeId: branch.id,
      targetPortId: 'exec',
    }),
    createLogicConnection({
      id: 'c-toggle-branch-cond',
      sourceNodeId: toggleState.id,
      sourcePortId: 'value',
      targetNodeId: branch.id,
      targetPortId: 'condition',
    }),
  ];

  const branchConns =
    order === 'set-layer-first'
      ? [
          createLogicConnection({ id: 'c-t-1', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: slTrueFill.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-t-2', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: slTrueTransform.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-t-3', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: svTrueOn.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-f-1', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: slFalseFill.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-f-2', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: slFalseTransform.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-f-3', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: svFalseOff.id, targetPortId: 'exec' }),
        ]
      : [
          createLogicConnection({ id: 'c-t-1', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: svTrueOn.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-t-2', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: slTrueFill.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-t-3', sourceNodeId: branch.id, sourcePortId: 'true', targetNodeId: slTrueTransform.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-f-1', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: svFalseOff.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-f-2', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: slFalseFill.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-f-3', sourceNodeId: branch.id, sourcePortId: 'false', targetNodeId: slFalseTransform.id, targetPortId: 'exec' }),
        ];

  const compGraph = createLogicGraph({
    id: 'graph-toggle-switch',
    name: 'Toggle Switch Logic',
    scope: 'component',
    targetId: component.id,
    nodes: [
      evClick,
      toggleState,
      branch,
      slTrueFill,
      slTrueTransform,
      svTrueOn,
      slFalseFill,
      slFalseTransform,
      svFalseOff,
    ],
    connections: [...baseConns, ...branchConns],
  });

  const baseProject = createInitialProject('Toggle Switch Consistency');
  const page = getActivePage(baseProject);
  const instA = { ...createComponentInstance(component, 24, 24, 'inst-switch-a'), name: 'Switch A' };
  const instB = { ...createComponentInstance(component, 260, 24, 'inst-switch-b'), name: 'Switch B' };

  const project: FolioProject = {
    ...baseProject,
    assets: [
      {
        id: 'asset-badge-default',
        name: 'badge.png',
        kind: 'image',
        mimeType: 'image/png',
        source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        byteLength: 68,
        width: 24,
        height: 24,
        createdAt: now,
      },
    ],
    components: [component],
    pages: baseProject.pages.map((p) =>
      p.id === page.id
        ? { ...p, document: { ...p.document, nodes: [instA, instB] } }
        : p,
    ),
    logicGraphs: [compGraph],
  };

  return {
    project,
    component,
    compGraph,
    pageId: page.id,
    instA,
    instB,
    ids: {
      track: track.id,
      knob: knob.id,
      label: label.id,
      badge: badge.id,
      axis: stateAxis.id,
      optOff: optOffId,
      optOn: optOnId,
      slotLabel: slotLabel.id,
    },
  };
}

describe('Layer Override & Variant Information Consistency Audit & Regression Suite', () => {
  for (const wireOrder of ['set-layer-first', 'set-variant-first'] as const) {
    it(`preserves ALL 4 Set Layer + 2 Set Variant changes across both Branch states regardless of wire order (${wireOrder})`, () => {
      const { project, component, compGraph, instA, ids } = buildToggleSwitchScenario(wireOrder);
      expect(validateProject(project).ok).toBe(true);

      // ── 1. Component Master Simulator Mode ───────────────────────────────────
      const masterRt = createPrototypeRuntime(project, { componentId: component.id });

      // Click 1 -> True Branch: track.fill = #22C55E, knob.transform = translateX(44px), Variant = On (stroke #86EFAC, label ON)
      const masterOn = masterRt.dispatchNodeEvent(ids.track, 'click');
      expect(masterOn.nodeOverrides[component.id]?.variantSelection?.[ids.axis]).toBe(ids.optOn);
      expect(masterOn.nodeOverrides[ids.track]?.fill).toBe('#22C55E');
      expect(masterOn.nodeOverrides[ids.track]?.stroke).toBe('#86EFAC');
      expect(masterOn.nodeOverrides[ids.track]?.visible).toBe(true);
      expect(masterOn.nodeOverrides[ids.knob]?.transform).toBe('translateX(44px)');
      expect(masterOn.nodeOverrides[ids.label]?.text).toBe('ON');

      const masterOnSummary = resolveEffectiveComponentVariantSummary({
        component,
        nodeOverrides: masterOn.nodeOverrides,
        explicitNodeOverrides: masterOn.explicitNodeOverrides,
      });
      expect(masterOnSummary.activeVariants).toEqual([
        { axisId: ids.axis, axisName: 'State', optionId: ids.optOn, optionLabel: 'On' },
      ]);
      const masterOnTrackChanges = masterOnSummary.layerChanges.find((l) => l.nodeId === ids.track)?.changes ?? [];
      expect(masterOnTrackChanges.find((c) => c.property === 'fill')?.effectiveValue).toBe('#22C55E');
      expect(masterOnTrackChanges.find((c) => c.property === 'stroke')?.effectiveValue).toBe('#86EFAC');
      expect(masterOnSummary.layerChanges.find((l) => l.nodeId === ids.knob)?.changes.find((c) => c.property === 'transform')?.effectiveValue).toBe('translateX(44px)');
      expect(masterOnSummary.layerChanges.find((l) => l.nodeId === ids.label)?.changes.find((c) => c.property === 'text')?.effectiveValue).toBe('ON');

      // Click 2 -> False Branch: track.fill = #EF4444, knob.transform = translateX(0px), Variant = Off (stroke #475569, label OFF)
      const masterOff = masterRt.dispatchNodeEvent(ids.track, 'click');
      expect(masterOff.nodeOverrides[component.id]?.variantSelection?.[ids.axis]).toBe(ids.optOff);
      expect(masterOff.nodeOverrides[ids.track]?.fill).toBe('#EF4444');
      expect(masterOff.nodeOverrides[ids.track]?.stroke).toBe('#475569');
      expect(masterOff.nodeOverrides[ids.knob]?.transform).toBe('translateX(0px)');
      expect(masterOff.nodeOverrides[ids.label]?.text).toBe('OFF');

      const masterOffSummary = resolveEffectiveComponentVariantSummary({
        component,
        nodeOverrides: masterOff.nodeOverrides,
        explicitNodeOverrides: masterOff.explicitNodeOverrides,
      });
      expect(masterOffSummary.activeVariants).toEqual([
        { axisId: ids.axis, axisName: 'State', optionId: ids.optOff, optionLabel: 'Off' },
      ]);
      expect(masterOffSummary.layerChanges.find((l) => l.nodeId === ids.track)?.changes.find((c) => c.property === 'fill')?.effectiveValue).toBe('#EF4444');
      expect(masterOffSummary.layerChanges.find((l) => l.nodeId === ids.knob)?.changes.find((c) => c.property === 'transform')?.effectiveValue).toBe('translateX(0px)');
      expect(masterOffSummary.layerChanges.find((l) => l.nodeId === ids.label)?.changes.find((c) => c.property === 'text')?.effectiveValue).toBe('OFF');

      // Verify NodeLogicInspector renders human-readable Variant info + ALL changed properties (never missing Rectangle fill!)
      const nlInspectorTree = expandVNode(
        NodeLogicInspector({
          activeTab: 'simulate',
          graph: compGraph,
          selectedNode: null,
          selectedFrame: null,
          selectedConnection: null,
          frameBakeErrors: [],
          scopedAstNodes: component.document.nodes,
          availableVariables: [],
          components: [component],
          pages: project.pages,
          themes: [],
          animations: [],
          diagnostics: [],
          runtimeSnapshot: masterOn,
          onChangeTab: vi.fn(),
          onUpdateNodeData: vi.fn(),
          onUpdateFrame: vi.fn(),
          onBakeFrame: vi.fn(),
          onUnbakeFrame: vi.fn(),
          onSaveFramePreset: vi.fn(),
          onDeleteFrame: vi.fn(),
          onDeleteNode: vi.fn(),
          onDeleteConnection: vi.fn(),
          onFocusNode: vi.fn(),
          onAddVariable: vi.fn(),
          onUpdateVariable: vi.fn(),
          onDeleteVariable: vi.fn(),
          onUpdateNetworkSettings: vi.fn(),
          onRunMount: vi.fn(),
          onTriggerNodeEvent: vi.fn(),
          onResetRuntime: vi.fn(),
        }),
      );
      const compOverrideRow = findVNodes(
        nlInspectorTree,
        (n) => n.props['data-override-target-id'] === component.id,
      );
      expect(compOverrideRow.length).toBe(1);
      const compRowText = getVNodeText(compOverrideRow[0]);
      expect(compRowText).toContain('ToggleSwitch');
      expect(compRowText).toContain('State: On');
      expect(compRowText).toContain('fill: #22C55E');
      expect(compRowText).toContain('stroke: #86EFAC');
      expect(compRowText).toContain('transform: translateX(44px)');
      expect(compRowText).toContain('text: "ON"');

      // Verify Master InspectorComponentContractSection displays ALL active changes on the active option card
      const masterInspectorTree = expandVNode(
        InspectorComponentContractSection({
          instanceNode: null,
          instanceComponent: null,
          editingMasterComponent: component,
          onUpdateInstanceVariant: vi.fn(),
          onUpdateInstanceSlot: vi.fn(),
          onUpdateMasterContract: vi.fn(),
          runtimeNodeOverrides: masterOn.nodeOverrides,
          runtimeExplicitNodeOverrides: masterOn.explicitNodeOverrides,
        }),
      );
      const activeOptionCard = findVNodes(
        masterInspectorTree,
        (n) => n.props['data-variant-option-id'] === ids.optOn && n.props['data-runtime-active'] === 'true',
      );
      expect(activeOptionCard.length).toBe(1);
      const activeOptionText = getVNodeText(activeOptionCard[0]);
      expect(activeOptionText).toContain('Track Rect');
      expect(activeOptionText).toContain('fill: #22C55E');
      expect(activeOptionText).toContain('Knob Circle');
      expect(activeOptionText).toContain('transform: translateX(44px)');
      expect(activeOptionText).toContain('Status Text');
      expect(activeOptionText).toContain('text: "ON"');

      // ── 2. Page / Component Instance Mode + Live Preview + Studio Canvas ─────
      const pageRt = createPrototypeRuntime(project);
      const instTrackId = `${instA.id}__${ids.track}`;
      const instKnobId = `${instA.id}__${ids.knob}`;

      const pageOn = pageRt.dispatchNodeEvent(instTrackId, 'click');
      expect(pageOn.nodeOverrides[instA.id]?.variantSelection?.[ids.axis]).toBe(ids.optOn);
      expect(pageOn.nodeOverrides[instTrackId]?.fill).toBe('#22C55E');
      expect(pageOn.nodeOverrides[instKnobId]?.transform).toBe('translateX(44px)');

      // Verify Instance InspectorComponentContractSection shows active variant & ALL effective changes
      const instInspectorOn = expandVNode(
        InspectorComponentContractSection({
          instanceNode: instA,
          instanceComponent: component,
          editingMasterComponent: null,
          onUpdateInstanceVariant: vi.fn(),
          onUpdateInstanceSlot: vi.fn(),
          onUpdateMasterContract: vi.fn(),
          runtimeNodeOverrides: pageOn.nodeOverrides,
          runtimeExplicitNodeOverrides: pageOn.explicitNodeOverrides,
        }),
      );
      const variantSelect = findVNodes(instInspectorOn, (n) => n.type === 'select')[0];
      expect(variantSelect?.props.value).toBe(ids.optOn);
      const effectiveCard = findVNodes(
        instInspectorOn,
        (n) => n.props['data-testid'] === 'variant-effective-changes',
      );
      expect(effectiveCard.length).toBe(1);
      const effectiveCardText = getVNodeText(effectiveCard[0]);
      expect(effectiveCardText).toContain('State: On');
      expect(effectiveCardText).toContain('fill: #22C55E');
      expect(effectiveCardText).toContain('stroke: #86EFAC');
      expect(effectiveCardText).toContain('transform: translateX(44px)');
      expect(effectiveCardText).toContain('text: "ON"');

      // Verify Studio Canvas SVG renders the overridden fill (#22C55E), stroke (#86EFAC), transform, and text ("ON")
      const canvasOn = expandVNode(
        MaskedNodeArtwork({
          node: instA,
          nodes: [instA],
          components: [component],
          assets: project.assets,
          maskPrefix: 'test-canvas-on',
          nodeOverrides: pageOn.nodeOverrides,
        }),
      );
      expect(
        findVNodes(canvasOn, (n) => n.type === 'rect' && n.props.fill === '#22C55E' && n.props.stroke === '#86EFAC').length,
      ).toBeGreaterThanOrEqual(1);
      expect(
        findVNodes(canvasOn, (n) => n.type === 'g' && n.props.transform === 'translate(44 0)').length,
      ).toBeGreaterThanOrEqual(1);
      expect(getVNodeText(canvasOn)).toContain('ON');

      // Verify Live Preview Micro-Runtime keeps ALL 4 Set Layer + 2 Set Variant changes across toggles
      const activePage = getActivePage(project);
      const previewScript = buildLivePreviewLogicScript(project, activePage)!;
      const preview = createPreviewDomHarness(previewScript, [
        instA.id,
        `${instA.id}__${ids.track}`,
        `${instA.id}__${ids.knob}`,
        `${instA.id}__${ids.label}`,
        `${instA.id}__${ids.badge}`,
      ]);

      preview.click(`${instA.id}__${ids.track}`);
      expect(preview.elements.get(instA.id)?.getAttribute('data-variant-state')).toBe('On');
      expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.background).toBe('#22C55E');
      expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.borderColor).toBe('#86EFAC');
      expect(preview.elements.get(`${instA.id}__${ids.knob}`)?.style.transform).toBe('translateX(44px)');
      expect(preview.elements.get(`${instA.id}__${ids.label}`)?.textContent).toBe('ON');

      preview.click(`${instA.id}__${ids.track}`);
      expect(preview.elements.get(instA.id)?.getAttribute('data-variant-state')).toBe('Off');
      expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.background).toBe('#EF4444');
      expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.borderColor).toBe('#475569');
      expect(preview.elements.get(`${instA.id}__${ids.knob}`)?.style.transform).toBe('translateX(0px)');
      expect(preview.elements.get(`${instA.id}__${ids.label}`)?.textContent).toBe('OFF');
    });
  }

  it('audits ALL supported Set Layer & Variant property categories consistently (fill, stroke, opacity, transform, visible, text, image, disabled + future keys)', () => {
    const { project: baseProject, component, instA, ids } = buildToggleSwitchScenario('set-layer-first');
    const triggerBtn = {
      ...createRectNode(10),
      id: 'btn-apply-all',
      name: 'Apply All Props',
      x: 24,
      y: 120,
      width: 120,
      height: 36,
    };
    const triggerEnableBtn = {
      ...createRectNode(11),
      id: 'btn-clear-disabled',
      name: 'Clear Disabled',
      x: 160,
      y: 120,
      width: 120,
      height: 36,
    };

    const page = getActivePage(baseProject);
    const evApply = createLogicNode({ id: 'ev-all', type: 'event.on-click', data: { targetNodeId: triggerBtn.id } });
    const slFill = createLogicNode({
      id: 'sl-fill',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.track}`, property: 'fill', fill: '#0EA5E9' },
    });
    const slOpacity = createLogicNode({
      id: 'sl-opacity',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.track}`, property: 'opacity', opacity: 0.72 },
    });
    const slDisabledTrue = createLogicNode({
      id: 'sl-dis-true',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.track}`, property: 'disabled', disabled: true },
    });
    const slTransform = createLogicNode({
      id: 'sl-transform',
      type: 'action.set-layer',
      data: {
        targetMode: 'override',
        targetNodeId: `${instA.id}__${ids.knob}`,
        property: 'transform',
        transform: 'translateX(36px) rotate(18deg) scale(1.1)',
      },
    });
    const slVisible = createLogicNode({
      id: 'sl-visible',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.knob}`, property: 'visible', visibleMode: 'hide' },
    });
    const slText = createLogicNode({
      id: 'sl-text',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.label}`, property: 'text', text: 'CUSTOM ACTIVE' },
    });
    const slImage = createLogicNode({
      id: 'sl-image',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.badge}`, property: 'image', imageUrl: 'https://cdn.example.com/on.png' },
    });
    const svOn = createLogicNode({
      id: 'sv-all-on',
      type: 'action.set-variant',
      data: { targetMode: 'override', targetNodeId: instA.id, axisId: ids.axis, optionId: ids.optOn },
    });

    const evEnable = createLogicNode({ id: 'ev-enable', type: 'event.on-click', data: { targetNodeId: triggerEnableBtn.id } });
    const slDisabledFalse = createLogicNode({
      id: 'sl-dis-false',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: `${instA.id}__${ids.track}`, property: 'disabled', disabled: false },
    });

    const pageGraph = createLogicGraph({
      id: 'graph-all-props',
      name: 'All Properties Test',
      scope: 'page',
      targetId: page.id,
      nodes: [
        evApply,
        slFill,
        slOpacity,
        slDisabledTrue,
        slTransform,
        slVisible,
        slText,
        slImage,
        svOn,
        evEnable,
        slDisabledFalse,
      ],
      connections: [
        createLogicConnection({ id: 'ca1', sourceNodeId: evApply.id, sourcePortId: 'exec', targetNodeId: slFill.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca2', sourceNodeId: slFill.id, sourcePortId: 'next', targetNodeId: slOpacity.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca3', sourceNodeId: slOpacity.id, sourcePortId: 'next', targetNodeId: slDisabledTrue.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca4', sourceNodeId: slDisabledTrue.id, sourcePortId: 'next', targetNodeId: slTransform.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca5', sourceNodeId: slTransform.id, sourcePortId: 'next', targetNodeId: slVisible.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca6', sourceNodeId: slVisible.id, sourcePortId: 'next', targetNodeId: slText.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca7', sourceNodeId: slText.id, sourcePortId: 'next', targetNodeId: slImage.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ca8', sourceNodeId: slImage.id, sourcePortId: 'next', targetNodeId: svOn.id, targetPortId: 'exec' }),
        createLogicConnection({ id: 'ce1', sourceNodeId: evEnable.id, sourcePortId: 'exec', targetNodeId: slDisabledFalse.id, targetPortId: 'exec' }),
      ],
    });

    const project: FolioProject = {
      ...baseProject,
      pages: baseProject.pages.map((p) =>
        p.id === page.id
          ? { ...p, document: { ...p.document, nodes: [instA, triggerBtn, triggerEnableBtn] } }
          : p,
      ),
      logicGraphs: [pageGraph],
    };

    // 1. Runtime & Canonical Variant Summary check across ALL 8 property categories
    const rt = createPrototypeRuntime(project);
    const snap = rt.dispatchNodeEvent(triggerBtn.id, 'click');
    expect(hasActiveNodeOverrides(snap.nodeOverrides)).toBe(true);

    const summary = resolveEffectiveComponentVariantSummary({
      component,
      instanceNode: instA,
      nodeOverrides: snap.nodeOverrides,
      explicitNodeOverrides: snap.explicitNodeOverrides,
    });

    const byLayer = new Map(summary.layerChanges.map((lc) => [lc.nodeId, new Map(lc.changes.map((c) => [c.property, c]))]));
    expect(byLayer.get(ids.track)?.get('fill')?.effectiveValue).toBe('#0EA5E9');
    expect(byLayer.get(ids.track)?.get('stroke')?.effectiveValue).toBe('#86EFAC');
    expect(byLayer.get(ids.track)?.get('opacity')?.effectiveValue).toBe(0.72);
    expect(byLayer.get(ids.track)?.get('disabled')?.effectiveValue).toBe(true);
    expect(byLayer.get(ids.knob)?.get('transform')?.effectiveValue).toBe('translateX(36px) rotate(18deg) scale(1.1)');
    expect(byLayer.get(ids.knob)?.get('visible')?.effectiveValue).toBe(false);
    expect(byLayer.get(ids.label)?.get('text')?.effectiveValue).toBe('CUSTOM ACTIVE');
    expect(byLayer.get(ids.badge)?.get('imageUrl')?.effectiveValue).toBe('https://cdn.example.com/on.png');

    // 2. Studio Canvas SVG reflects ALL properties (fill, stroke, opacity, visible=false hides ellipse, text, image href, disabled)
    const canvasDoc = expandVNode(
      DocumentArtworkContent({
        document: getActivePage(project).document,
        components: project.components,
        assets: project.assets,
        maskPrefix: 'all-props',
        nodeOverrides: snap.nodeOverrides,
      }),
    );
    expect(findVNodes(canvasDoc, (n) => n.type === 'rect' && n.props.fill === '#0EA5E9' && n.props.stroke === '#86EFAC').length).toBeGreaterThanOrEqual(1);
    expect(findVNodes(canvasDoc, (n) => n.type === 'g' && n.props.opacity === 0.72 && n.props['data-disabled'] === 'true').length).toBeGreaterThanOrEqual(1);
    expect(findVNodes(canvasDoc, (n) => n.type === 'ellipse').length).toBe(0); // hidden via visible: false!
    const svgTextLines = findVNodes(canvasDoc, (n) => n.type === 'tspan').map((n) => getVNodeText(n)).join(' ');
    expect(svgTextLines).toContain('CUSTOM ACTIVE');
    expect(findVNodes(canvasDoc, (n) => n.type === 'image' && n.props.href === 'https://cdn.example.com/on.png').length).toBe(1);

    // 3. Live Preview DOM reflects ALL properties AND clearing disabled preserves explicit opacity (0.72)!
    const previewScript = buildLivePreviewLogicScript(project, getActivePage(project))!;
    const preview = createPreviewDomHarness(
      previewScript,
      [
        instA.id,
        triggerBtn.id,
        triggerEnableBtn.id,
        `${instA.id}__${ids.track}`,
        `${instA.id}__${ids.knob}`,
        `${instA.id}__${ids.label}`,
        `${instA.id}__${ids.badge}`,
      ],
      { tagById: { [`${instA.id}__${ids.badge}`]: 'IMG' } },
    );

    preview.click(triggerBtn.id);
    expect(preview.elements.get(instA.id)?.getAttribute('data-variant-state')).toBe('On');
    expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.background).toBe('#0EA5E9');
    expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.borderColor).toBe('#86EFAC');
    expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.opacity).toBe('0.72');
    expect(preview.elements.get(`${instA.id}__${ids.track}`)?.disabled).toBe(true);
    expect(preview.elements.get(`${instA.id}__${ids.knob}`)?.style.transform).toBe('translateX(36px) rotate(18deg) scale(1.1)');
    expect(preview.elements.get(`${instA.id}__${ids.knob}`)?.style.display).toBe('none');
    expect(preview.elements.get(`${instA.id}__${ids.label}`)?.textContent).toBe('CUSTOM ACTIVE');
    expect(preview.elements.get(`${instA.id}__${ids.badge}`)?.src).toBe('https://cdn.example.com/on.png');

    // Clearing disabled must NOT wipe out explicit opacity 0.72!
    preview.click(triggerEnableBtn.id);
    expect(preview.elements.get(`${instA.id}__${ids.track}`)?.disabled).toBe(false);
    expect(preview.elements.get(`${instA.id}__${ids.track}`)?.style.opacity).toBe('0.72');

    // 4. Generic future-property extensibility (no brittle manual property whitelist!)
    const extensibleOverride = {
      fill: '#10B981',
      borderRadius: 16,
      shadow: '0 4px 12px rgba(0,0,0,0.2)',
    } as unknown as PrototypeNodeOverride;
    expect(extractLayerOverrideEntries(extensibleOverride)).toEqual([
      ['fill', '#10B981'],
      ['borderRadius', 16],
      ['shadow', '0 4px 12px rgba(0,0,0,0.2)'],
    ]);
    expect(formatOverridePropertiesSummary(extensibleOverride)).toBe(
      'fill: #10B981 · borderRadius: 16 · shadow: 0 4px 12px rgba(0,0,0,0.2)',
    );
  });

  it('maintains deterministic state across 12 repeated toggles with zero cross-state or cross-instance leakage', () => {
    const { project, component, instA, instB, ids } = buildToggleSwitchScenario('set-layer-first');
    const rt = createPrototypeRuntime(project);
    const trackA = `${instA.id}__${ids.track}`;
    const knobA = `${instA.id}__${ids.knob}`;
    const trackB = `${instB.id}__${ids.track}`;
    const knobB = `${instB.id}__${ids.knob}`;

    // 12 repeated toggles on Instance A (6 complete On/Off cycles)
    for (let click = 1; click <= 12; click += 1) {
      const expectOn = click % 2 === 1;
      const snap = rt.dispatchNodeEvent(trackA, 'click');

      const summaryA = resolveEffectiveComponentVariantSummary({
        component,
        instanceNode: instA,
        nodeOverrides: snap.nodeOverrides,
        explicitNodeOverrides: snap.explicitNodeOverrides,
      });
      const summaryB = resolveEffectiveComponentVariantSummary({
        component,
        instanceNode: instB,
        nodeOverrides: snap.nodeOverrides,
        explicitNodeOverrides: snap.explicitNodeOverrides,
      });

      // Instance A matches exact expected state on every single cycle
      expect(summaryA.effectiveSelection[ids.axis]).toBe(expectOn ? ids.optOn : ids.optOff);
      expect(snap.nodeOverrides[trackA]?.fill).toBe(expectOn ? '#22C55E' : '#EF4444');
      expect(snap.nodeOverrides[knobA]?.transform).toBe(expectOn ? 'translateX(44px)' : 'translateX(0px)');
      expect(summaryA.layerChanges.find((l) => l.nodeId === ids.track)?.changes.find((c) => c.property === 'fill')?.effectiveValue).toBe(
        expectOn ? '#22C55E' : '#EF4444',
      );
      expect(summaryA.layerChanges.find((l) => l.nodeId === ids.label)?.changes.find((c) => c.property === 'text')?.effectiveValue).toBe(
        expectOn ? 'ON' : 'OFF',
      );

      // Instance B has ZERO leakage from Instance A!
      expect(snap.nodeOverrides[instB.id]).toBeUndefined();
      expect(snap.nodeOverrides[trackB]).toBeUndefined();
      expect(snap.nodeOverrides[knobB]).toBeUndefined();
      expect(summaryB.effectiveSelection[ids.axis]).toBe(ids.optOff);
    }

    // Now click Instance B ONCE -> Instance B goes On while Instance A stays Off (from click 12)!
    const snapAfterB = rt.dispatchNodeEvent(trackB, 'click');
    expect(snapAfterB.nodeOverrides[instA.id]?.variantSelection?.[ids.axis]).toBe(ids.optOff);
    expect(snapAfterB.nodeOverrides[trackA]?.fill).toBe('#EF4444');
    expect(snapAfterB.nodeOverrides[instB.id]?.variantSelection?.[ids.axis]).toBe(ids.optOn);
    expect(snapAfterB.nodeOverrides[trackB]?.fill).toBe('#22C55E');
    expect(snapAfterB.nodeOverrides[knobB]?.transform).toBe('translateX(44px)');
  });

  it('respects canonical precedence across Variant, Slot, Local Override, and Runtime Set Layer', () => {
    const { component, instA, ids } = buildToggleSwitchScenario('set-layer-first');
    const customizedInstance = {
      ...instA,
      variantSelection: { [ids.axis]: ids.optOn },
      slotAssignments: { [ids.slotLabel]: { text: 'SLOT TEXT' } },
      overrides: {
        [ids.track]: { fill: '#F59E0B' },
      },
    };

    // Without runtime overrides: Local Override wins on track.fill, Slot wins on label.text, Variant wins on track.stroke
    const staticSummary = resolveEffectiveComponentVariantSummary({
      component,
      instanceNode: customizedInstance,
    });
    const staticTrack = staticSummary.layerChanges.find((l) => l.nodeId === ids.track)?.changes ?? [];
    const staticLabel = staticSummary.layerChanges.find((l) => l.nodeId === ids.label)?.changes ?? [];
    expect(staticTrack.find((c) => c.property === 'fill')).toMatchObject({
      effectiveValue: '#F59E0B',
      source: 'local',
    });
    expect(staticTrack.find((c) => c.property === 'stroke')).toMatchObject({
      effectiveValue: '#86EFAC',
      source: 'variant',
    });
    expect(staticLabel.find((c) => c.property === 'text')).toMatchObject({
      effectiveValue: 'SLOT TEXT',
      source: 'slot',
    });

    // With runtime Set Layer overrides: Runtime wins on track.fill and knob.opacity while preserving stroke & slot text
    const runtimeOverrides: Record<string, PrototypeNodeOverride> = {
      [`${instA.id}__${ids.track}`]: { fill: '#10B981' },
      [`${instA.id}__${ids.knob}`]: { opacity: 0.4 },
    };
    const runtimeSummary = resolveEffectiveComponentVariantSummary({
      component,
      instanceNode: customizedInstance,
      nodeOverrides: runtimeOverrides,
      explicitNodeOverrides: runtimeOverrides,
    });
    const rtTrack = runtimeSummary.layerChanges.find((l) => l.nodeId === ids.track)?.changes ?? [];
    const rtKnob = runtimeSummary.layerChanges.find((l) => l.nodeId === ids.knob)?.changes ?? [];
    const rtLabel = runtimeSummary.layerChanges.find((l) => l.nodeId === ids.label)?.changes ?? [];
    expect(rtTrack.find((c) => c.property === 'fill')).toMatchObject({
      effectiveValue: '#10B981',
      source: 'runtime',
    });
    expect(rtTrack.find((c) => c.property === 'stroke')).toMatchObject({
      effectiveValue: '#86EFAC',
      source: 'variant',
    });
    expect(rtKnob.find((c) => c.property === 'opacity')).toMatchObject({
      effectiveValue: 0.4,
      source: 'runtime',
    });
    expect(rtLabel.find((c) => c.property === 'text')).toMatchObject({
      effectiveValue: 'SLOT TEXT',
      source: 'slot',
    });
  });

  it('preserves full Layer Override & Variant consistency after .flop save and reload roundtrip', () => {
    const { project, instA, ids } = buildToggleSwitchScenario('set-layer-first');
    const serialized = serializeProjectToFlopJson(project);
    const parsed = parseProjectJsonSafe(serialized);
    const reloaded = migrateProjectToV2(parsed);
    expect(validateProject(reloaded).ok).toBe(true);

    const reloadedComponent = reloaded.components.find((c) => c.id === 'comp-toggle-switch')!;
    const reloadedPage = getActivePage(reloaded);
    const reloadedInst = reloadedPage.document.nodes.find((n) => n.id === instA.id)!;
    expect(reloadedInst.type).toBe('component-instance');

    // Run Toggle State after reload (both Master simulator and Page runtime)
    const masterRt = createPrototypeRuntime(reloaded, { componentId: reloadedComponent.id });
    const masterSnapOn = masterRt.dispatchNodeEvent(ids.track, 'click');
    const masterSummaryOn = resolveEffectiveComponentVariantSummary({
      component: reloadedComponent,
      nodeOverrides: masterSnapOn.nodeOverrides,
      explicitNodeOverrides: masterSnapOn.explicitNodeOverrides,
    });
    expect(masterSummaryOn.activeVariants[0]?.optionLabel).toBe('On');
    expect(masterSummaryOn.layerChanges.find((l) => l.nodeId === ids.track)?.changes.find((c) => c.property === 'fill')?.effectiveValue).toBe('#22C55E');
    expect(masterSummaryOn.layerChanges.find((l) => l.nodeId === ids.knob)?.changes.find((c) => c.property === 'transform')?.effectiveValue).toBe('translateX(44px)');

    const pageRt = createPrototypeRuntime(reloaded);
    const pageSnapOn = pageRt.dispatchNodeEvent(`${instA.id}__${ids.track}`, 'click');
    const pageSummaryOn = resolveEffectiveComponentVariantSummary({
      component: reloadedComponent,
      instanceNode: reloadedInst.type === 'component-instance' ? reloadedInst : null,
      nodeOverrides: pageSnapOn.nodeOverrides,
      explicitNodeOverrides: pageSnapOn.explicitNodeOverrides,
    });
    expect(pageSummaryOn.activeVariants[0]?.optionLabel).toBe('On');
    expect(pageSummaryOn.layerChanges.find((l) => l.nodeId === ids.track)?.changes.find((c) => c.property === 'fill')?.effectiveValue).toBe('#22C55E');
    expect(pageSummaryOn.layerChanges.find((l) => l.nodeId === ids.track)?.changes.find((c) => c.property === 'stroke')?.effectiveValue).toBe('#86EFAC');
    expect(pageSummaryOn.layerChanges.find((l) => l.nodeId === ids.knob)?.changes.find((c) => c.property === 'transform')?.effectiveValue).toBe('translateX(44px)');
    expect(pageSummaryOn.layerChanges.find((l) => l.nodeId === ids.label)?.changes.find((c) => c.property === 'text')?.effectiveValue).toBe('ON');
  });
});
