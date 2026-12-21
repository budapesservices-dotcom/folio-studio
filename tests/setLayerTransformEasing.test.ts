import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/core/document/factory';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  FolioProject,
  LogicGraph,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { cssTransformToSvgTransform } from '../src/engines/canvas/transformUtils';
import {
  buildLayerCssTimingFunction,
  buildLivePreviewLogicScript,
  composeSamePassTransform,
  createPrototypeRuntime,
  evaluateLayerTransitionProgress,
  evaluatePhysicalSpring,
  interpolateTransformString,
  parseCssTransformForVisual,
  SET_LAYER_EASING_OPTIONS,
  validateAndSanitizeTransform,
  validateLogicGraphSemantics,
} from '../src/engines/prototype';

let nextTestNodeId = 1;

function makeRect(opts: {
  id?: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  opacity?: number;
}): RectNode {
  return {
    id: opts.id ?? `rect-${nextTestNodeId++}`,
    type: 'rect',
    name: opts.name,
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
    rotation: 0,
    opacity: opts.opacity ?? 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fill: opts.fill, stroke: '#00000000', strokeWidth: 0, radius: 8 },
  };
}

function makeText(opts: {
  id?: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  fill: string;
}): TextNode {
  return {
    id: opts.id ?? `text-${nextTestNodeId++}`,
    type: 'text',
    name: opts.name,
    x: opts.x,
    y: opts.y,
    width: opts.width,
    height: opts.height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    text: opts.text,
    style: {
      fill: opts.fill,
      fontSize: 16,
      fontFamily: 'Inter, sans-serif',
      fontWeight: 500,
      letterSpacing: 0,
      lineHeight: 1.4,
    },
  };
}

function makeBaseProject(graphs: LogicGraph[]): {
  project: FolioProject;
  pageId: string;
  triggerId: string;
  boxAId: string;
  boxBId: string;
  labelId: string;
} {
  const project = createBlankProject('Set Layer Transform & Easing Test');
  const page = project.pages[0];
  const trigger = makeRect({ name: 'Trigger', x: 20, y: 20, width: 120, height: 44, fill: '#2563EB' });
  const boxA = makeRect({ name: 'Box A', x: 60, y: 120, width: 100, height: 80, fill: '#3B82F6', opacity: 1 });
  const boxB = makeRect({ name: 'Box B', x: 220, y: 120, width: 100, height: 80, fill: '#64748B', opacity: 1 });
  const label = makeText({ name: 'Status Label', x: 60, y: 240, width: 160, height: 28, text: 'Idle', fill: '#111827' });

  page.document.nodes.push(trigger, boxA, boxB, label);
  project.logicGraphs = graphs;
  return {
    project,
    pageId: page.id,
    triggerId: trigger.id,
    boxAId: boxA.id,
    boxBId: boxB.id,
    labelId: label.id,
  };
}

function makeGraph(
  id: string,
  pageId: string,
  nodes: LogicGraph['nodes'],
  connections: LogicGraph['connections'],
  scope: LogicGraph['scope'] = 'page',
  targetId?: string,
): LogicGraph {
  return {
    id,
    name: id,
    scope,
    targetId: targetId ?? pageId,
    variables: [],
    nodes,
    connections,
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
  };
}

interface MockDomElement {
  id: string;
  tagName: string;
  className: string;
  textContent: string;
  disabled: boolean;
  style: Record<string, string>;
  attrs: Record<string, string>;
  listeners: Record<string, Array<(ev: unknown) => void>>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  click(): void;
  querySelector(): null;
}

function createMockElement(id: string, tagName = 'DIV', className = ''): MockDomElement {
  const attrs: Record<string, string> = { 'data-folio-id': id };
  const listeners: Record<string, Array<(ev: unknown) => void>> = {};
  return {
    id,
    tagName,
    className,
    textContent: '',
    disabled: false,
    style: {},
    attrs,
    listeners,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    setAttribute(name: string, value: string) {
      attrs[name] = String(value);
    },
    removeAttribute(name: string) {
      delete attrs[name];
    },
    addEventListener(type: string, fn: (ev: unknown) => void) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    click() {
      const fns = listeners.click || [];
      for (const fn of fns) fn({ type: 'click', target: this });
    },
    querySelector() {
      return null;
    },
  };
}

function executeLivePreviewScriptWithFakeRaf(
  script: string,
  elements: MockDomElement[],
): {
  elementsById: Map<string, MockDomElement>;
  stepRaf(timestampMs: number): number;
  pendingRafCount(): number;
} {
  const elementsById = new Map(elements.map((el) => [el.id, el]));
  let nextRafId = 1;
  let rafQueue = new Map<number, (ts: number) => void>();

  const fakeRequestAnimationFrame = (cb: (ts: number) => void): number => {
    const id = nextRafId++;
    rafQueue.set(id, cb);
    return id;
  };
  const fakeCancelAnimationFrame = (id: number): void => {
    rafQueue.delete(id);
  };

  const mockDocument = {
    documentElement: createMockElement('__doc__'),
    body: {
      appendChild() {},
    },
    createElement(tag: string) {
      return createMockElement(`__created_${tag}`, tag.toUpperCase());
    },
    querySelectorAll(selector: string) {
      if (selector === '[data-folio-id]') return elements;
      return [];
    },
    addEventListener() {},
  };

  const mockWindow = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { search: '' },
    addEventListener() {},
    getComputedStyle(el: MockDomElement) {
      return {
        animationName: el.className.includes('folio-anim-') ? 'folioAnimClip' : 'none',
      };
    },
  };

  let currentNow = 0;
  const mockPerformance = {
    now: () => currentNow,
  };

  const runner = new Function(
    'window',
    'document',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'performance',
    script,
  );
  runner(mockWindow, mockDocument, fakeRequestAnimationFrame, fakeCancelAnimationFrame, mockPerformance);

  return {
    elementsById,
    stepRaf(timestampMs: number) {
      currentNow = timestampMs;
      const batch = Array.from(rafQueue.entries());
      rafQueue = new Map();
      for (const [, cb] of batch) {
        cb(timestampMs);
      }
      return batch.length;
    },
    pendingRafCount() {
      return rafQueue.size;
    },
  };
}

describe('FOLIO Set Layer — Transform, Easing, Spring Physics & Multi-Node Reliability', () => {
  it('1. Single Set Layer with Transform X preserves px units, start/mid/end progression, and duration', () => {
    const { project, triggerId, boxAId } = makeBaseProject([]);
    const pageId = project.pages[0].id;
    project.logicGraphs = [
      makeGraph(
        'g-tx',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl',
            type: 'action.set-layer',
            x: 200,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'translateX(120px)',
              transitionMs: 400,
              transitionEasing: 'linear',
            },
          },
        ],
        [{ id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl', targetPortId: 'exec' }],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    const snap = rt.dispatchNodeEvent(triggerId, 'click');

    expect(snap.nodeOverrides[boxAId]?.transform).toBe('translateX(120px)');
    expect(rt.getMaxTransitionDurationMs()).toBe(400);
    expect(rt.getActiveTransitions()).toHaveLength(1);
    expect(rt.getActiveTransitions()[0]?.easing).toBe('linear');

    const at0 = rt.evaluateOverridesAtTime(0)[boxAId]?.transform;
    const at200 = rt.evaluateOverridesAtTime(200)[boxAId]?.transform;
    const at400 = rt.evaluateOverridesAtTime(400)[boxAId]?.transform;
    expect(at0).toBe('');
    expect(at200).toBe('translateX(60px)');
    expect(at400).toBe('translateX(120px)');
  });

  it('2. Single Set Layer with Transform Y interpolates negative px smoothly and matches SVG Canvas transform', () => {
    const { project, triggerId, boxAId } = makeBaseProject([]);
    const pageId = project.pages[0].id;
    project.logicGraphs = [
      makeGraph(
        'g-ty',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl',
            type: 'action.set-layer',
            x: 200,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'translateY(-80px)',
              transitionMs: 400,
              transitionEasing: 'ease-out',
            },
          },
        ],
        [{ id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl', targetPortId: 'exec' }],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    rt.dispatchNodeEvent(triggerId, 'click');
    const mid = rt.evaluateOverridesAtTime(200)[boxAId]?.transform;
    const parsedMid = parseCssTransformForVisual(mid);
    // ease-out at t=0.5 is faster than linear (progress > 0.5 -> translateY < -40px)
    expect(parsedMid.values.translateY).toBeLessThan(-45);
    expect(parsedMid.values.translateY).toBeGreaterThan(-80);

    const settled = rt.evaluateOverridesAtTime(400)[boxAId]?.transform;
    expect(settled).toBe('translateY(-80px)');
    expect(cssTransformToSvgTransform(settled, 110, 160, 100, 80)).toBe('translate(0 -80)');
  });

  it('3. Rotation (deg) and Scale (uniform & non-uniform) interpolate accurately with canonical units', () => {
    const { project, triggerId, boxAId } = makeBaseProject([]);
    const pageId = project.pages[0].id;
    project.logicGraphs = [
      makeGraph(
        'g-rot-scale',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl',
            type: 'action.set-layer',
            x: 200,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'rotate(90deg) scale(1.5, 0.5)',
              transitionMs: 200,
              transitionEasing: 'linear',
            },
          },
        ],
        [{ id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl', targetPortId: 'exec' }],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    rt.dispatchNodeEvent(triggerId, 'click');

    const mid = rt.evaluateOverridesAtTime(100)[boxAId]?.transform;
    expect(mid).toBe('rotate(45deg) scale(1.25, 0.75)');

    const end = rt.evaluateOverridesAtTime(200)[boxAId]?.transform;
    expect(end).toBe('rotate(90deg) scale(1.5, 0.5)');
    const svg = cssTransformToSvgTransform(end, 110, 160, 100, 80);
    expect(svg).toContain('rotate(90)');
    expect(svg).toContain('scale(1.5 0.5)');
  });

  it('4. Transform + Opacity simultaneously animate independently and invalid Transform NEVER leaks into Opacity', () => {
    const { project, triggerId, boxAId } = makeBaseProject([]);
    const pageId = project.pages[0].id;
    project.logicGraphs = [
      makeGraph(
        'g-tr-op',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl-tr',
            type: 'action.set-layer',
            x: 200,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'translateX(100px)',
              transitionMs: 400,
              transitionEasing: 'linear',
            },
          },
          {
            id: 'sl-op',
            type: 'action.set-layer',
            x: 400,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'opacity',
              opacity: 0.2,
              transitionMs: 200,
              transitionEasing: 'linear',
            },
          },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl-tr', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'sl-tr', sourcePortId: 'next', targetNodeId: 'sl-op', targetPortId: 'exec' },
        ],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    const snap = rt.dispatchNodeEvent(triggerId, 'click');
    expect(snap.nodeOverrides[boxAId]?.transform).toBe('translateX(100px)');
    expect(snap.nodeOverrides[boxAId]?.opacity).toBe(0.2);

    // The RAF path reuses one caller-owned map and per-target transition record.
    const frameBuffer: Record<string, import('../src/engines/prototype').PrototypeNodeOverride> = {};
    const frameAt100 = rt.evaluateOverridesAtTime(100, frameBuffer);
    const at100 = frameAt100[boxAId];
    expect(frameAt100).toBe(frameBuffer);
    expect(at100?.transform).toBe('translateX(25px)');
    expect(at100?.opacity).toBeCloseTo(0.6, 3);

    // At t=200ms: opacity has finished (0.2), while transform is still 50% (50px) — zero clobbering!
    const frameRecordAt100 = at100;
    const frameAt200 = rt.evaluateOverridesAtTime(200, frameBuffer);
    const at200 = frameAt200[boxAId];
    expect(frameAt200).toBe(frameBuffer);
    expect(at200).toBe(frameRecordAt100);
    expect(at200?.transform).toBe('translateX(50px)');
    expect(at200?.opacity).toBeCloseTo(0.2, 3);

    const nativeFrameBuffer: Record<string, import('../src/engines/prototype').PrototypeNodeOverride> = {};
    const nativeFrame = rt.evaluateOverridesAtTime(100, nativeFrameBuffer, {
      serializeTransformChannels: false,
    });
    expect(nativeFrame[boxAId]?.transform).toBeUndefined();
    expect(nativeFrame[boxAId]?.transformChannels?.translateX).toBe(25);

    // Verify invalid Transform value (e.g. boolean "true" or bare number "0.5" from pipelineRef) is rejected cleanly
    expect(validateAndSanitizeTransform('true').valid).toBe(false);
    expect(validateAndSanitizeTransform('false').valid).toBe(false);
    expect(validateAndSanitizeTransform('0.5').valid).toBe(false);
    expect(validateAndSanitizeTransform('opacity(0.5)').valid).toBe(false);
    expect(validateAndSanitizeTransform('translateX(40px) rotate(12deg)').valid).toBe(true);

    // Runtime with miswired Toggle State -> pipelineRef on Set Layer(transform) must NOT mutate opacity or corrupt transform
    const badProject = makeBaseProject([]);
    badProject.project.logicGraphs = [
      makeGraph(
        'g-bad-ref',
        badProject.pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: badProject.triggerId, mode: 'click' } },
          { id: 'tog', type: 'state.toggle', x: 160, y: 0, data: { initialValue: false } },
          {
            id: 'sl-bad',
            type: 'action.set-layer',
            x: 340,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: badProject.boxAId,
              property: 'transform',
              pipelineRef: 'step:tog:value',
              transform: 'translateX(50px)',
              transitionMs: 200,
              transitionEasing: 'ease-out',
            },
          },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'tog', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'tog', sourcePortId: 'next', targetNodeId: 'sl-bad', targetPortId: 'exec' },
        ],
      ),
    ];
    const badRt = createPrototypeRuntime(badProject.project);
    const badSnap = badRt.dispatchNodeEvent(badProject.triggerId, 'click');
    expect(badSnap.nodeOverrides[badProject.boxAId]?.transform).toBeUndefined();
    expect(badSnap.nodeOverrides[badProject.boxAId]?.opacity).toBeUndefined();
    expect(badSnap.warnings.some((w) => w.includes('ignored invalid CSS transform value'))).toBe(true);

    const validationReport = validateLogicGraphSemantics(
      makeGraph(
        'g-val',
        badProject.pageId,
        [
          {
            id: 'sl-invalid',
            type: 'action.set-layer',
            x: 0,
            y: 0,
            data: { targetMode: 'override', targetNodeId: badProject.boxAId, property: 'transform', transform: '0.5' },
          },
        ],
        [],
      ),
      badProject.project,
    );
    expect(validationReport.diagnostics.some((d) => d.code === 'INVALID_NODE_CONFIG')).toBe(true);
  });

  it('5. Two Set Layer on two different layers update each target cleanly without cross-layer clobbering', () => {
    const { project, pageId, triggerId, boxAId, boxBId } = makeBaseProject([]);
    project.logicGraphs = [
      makeGraph(
        'g-two-layers',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl-a',
            type: 'action.set-layer',
            x: 200,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'translateX(90px)',
              transitionMs: 300,
              transitionEasing: 'ease-out',
            },
          },
          {
            id: 'sl-b',
            type: 'action.set-layer',
            x: 400,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxBId,
              property: 'transform',
              transform: 'translateY(60px) scale(1.1)',
              transitionMs: 300,
              transitionEasing: 'spring',
            },
          },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl-a', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'sl-a', sourcePortId: 'next', targetNodeId: 'sl-b', targetPortId: 'exec' },
        ],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    const snap = rt.dispatchNodeEvent(triggerId, 'click');
    expect(snap.nodeOverrides[boxAId]?.transform).toBe('translateX(90px)');
    expect(snap.nodeOverrides[boxBId]?.transform).toBe('translateY(60px) scale(1.1)');
    expect(snap.nodeOverrides[boxAId]?.opacity).toBeUndefined();
    expect(snap.nodeOverrides[boxBId]?.opacity).toBeUndefined();
  });

  it('6. Multiple Set Layer on ONE layer compose same-pass Transform axes and preserve Fill + Opacity', () => {
    expect(composeSamePassTransform('translateX(60px)', 'translateY(30px)')).toBe('translate(60px, 30px)');
    expect(composeSamePassTransform('translate(60px, 30px)', 'rotate(20deg)')).toBe('translate(60px, 30px) rotate(20deg)');
    expect(composeSamePassTransform('translateX(60px) rotate(20deg)', 'scale(1.2)')).toBe('translateX(60px) rotate(20deg) scale(1.2)');

    const { project, pageId, triggerId, boxAId } = makeBaseProject([]);
    project.logicGraphs = [
      makeGraph(
        'g-multi-same-layer',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl-1',
            type: 'action.set-layer',
            x: 160,
            y: 0,
            data: { targetMode: 'override', targetNodeId: boxAId, property: 'transform', transform: 'translateX(60px)', transitionMs: 300, transitionEasing: 'linear' },
          },
          {
            id: 'sl-2',
            type: 'action.set-layer',
            x: 320,
            y: 0,
            data: { targetMode: 'override', targetNodeId: boxAId, property: 'transform', transform: 'rotate(30deg)', transitionMs: 300, transitionEasing: 'linear' },
          },
          {
            id: 'sl-3',
            type: 'action.set-layer',
            x: 480,
            y: 0,
            data: { targetMode: 'override', targetNodeId: boxAId, property: 'fill', fill: '#10B981', transitionMs: 300, transitionEasing: 'linear' },
          },
          {
            id: 'sl-4',
            type: 'action.set-layer',
            x: 640,
            y: 0,
            data: { targetMode: 'override', targetNodeId: boxAId, property: 'opacity', opacity: 0.75, transitionMs: 300, transitionEasing: 'linear' },
          },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl-1', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'sl-1', sourcePortId: 'next', targetNodeId: 'sl-2', targetPortId: 'exec' },
          { id: 'c3', sourceNodeId: 'sl-2', sourcePortId: 'next', targetNodeId: 'sl-3', targetPortId: 'exec' },
          { id: 'c4', sourceNodeId: 'sl-3', sourcePortId: 'next', targetNodeId: 'sl-4', targetPortId: 'exec' },
        ],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    const snap = rt.dispatchNodeEvent(triggerId, 'click');
    expect(snap.nodeOverrides[boxAId]?.transform).toBe('translateX(60px) rotate(30deg)');
    expect(snap.nodeOverrides[boxAId]?.fill).toBe('#10B981');
    expect(snap.nodeOverrides[boxAId]?.opacity).toBe(0.75);

    const mid = rt.evaluateOverridesAtTime(150)[boxAId];
    expect(mid?.transform).toBe('translateX(30px) rotate(15deg)');
    expect(mid?.opacity).toBeCloseTo(0.875, 3);
  });

  it('7. Four Set Layer in a Branch chain + Flow Control Sequence vs Parallel execution order', () => {
    const { project, pageId, triggerId, boxAId, boxBId, labelId } = makeBaseProject([]);
    project.logicGraphs = [
      makeGraph(
        'g-branch-4',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          { id: 'tog', type: 'state.toggle', x: 140, y: 0, data: { initialValue: false } },
          { id: 'br', type: 'logic.branch', x: 280, y: 0, data: { mode: 'if-else' } },
          // True branch: 4 Set Layer nodes
          { id: 't1', type: 'action.set-layer', x: 460, y: -80, data: { targetMode: 'override', targetNodeId: boxAId, property: 'transform', transform: 'translateX(44px)', transitionMs: 250, transitionEasing: 'spring' } },
          { id: 't2', type: 'action.set-layer', x: 640, y: -80, data: { targetMode: 'override', targetNodeId: boxAId, property: 'fill', fill: '#22C55E', transitionMs: 250, transitionEasing: 'ease-out' } },
          { id: 't3', type: 'action.set-layer', x: 820, y: -80, data: { targetMode: 'override', targetNodeId: boxBId, property: 'opacity', opacity: 0.4, transitionMs: 200, transitionEasing: 'ease-in-out' } },
          { id: 't4', type: 'action.set-layer', x: 1000, y: -80, data: { targetMode: 'override', targetNodeId: labelId, property: 'text', text: 'ON', transitionMs: 0 } },
          // False branch: 4 Set Layer nodes
          { id: 'f1', type: 'action.set-layer', x: 460, y: 80, data: { targetMode: 'override', targetNodeId: boxAId, property: 'transform', transform: 'scale(1)', transitionMs: 250, transitionEasing: 'ease-out' } },
          { id: 'f2', type: 'action.set-layer', x: 640, y: 80, data: { targetMode: 'override', targetNodeId: boxAId, property: 'fill', fill: '#3B82F6', transitionMs: 250, transitionEasing: 'ease-out' } },
          { id: 'f3', type: 'action.set-layer', x: 820, y: 80, data: { targetMode: 'override', targetNodeId: boxBId, property: 'opacity', opacity: 1, transitionMs: 200, transitionEasing: 'ease-in-out' } },
          { id: 'f4', type: 'action.set-layer', x: 1000, y: 80, data: { targetMode: 'override', targetNodeId: labelId, property: 'text', text: 'OFF', transitionMs: 0 } },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'tog', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'tog', sourcePortId: 'next', targetNodeId: 'br', targetPortId: 'exec' },
          { id: 'c3', sourceNodeId: 'tog', sourcePortId: 'value', targetNodeId: 'br', targetPortId: 'condition' },
          { id: 'ct1', sourceNodeId: 'br', sourcePortId: 'true', targetNodeId: 't1', targetPortId: 'exec' },
          { id: 'ct2', sourceNodeId: 't1', sourcePortId: 'next', targetNodeId: 't2', targetPortId: 'exec' },
          { id: 'ct3', sourceNodeId: 't2', sourcePortId: 'next', targetNodeId: 't3', targetPortId: 'exec' },
          { id: 'ct4', sourceNodeId: 't3', sourcePortId: 'next', targetNodeId: 't4', targetPortId: 'exec' },
          { id: 'cf1', sourceNodeId: 'br', sourcePortId: 'false', targetNodeId: 'f1', targetPortId: 'exec' },
          { id: 'cf2', sourceNodeId: 'f1', sourcePortId: 'next', targetNodeId: 'f2', targetPortId: 'exec' },
          { id: 'cf3', sourceNodeId: 'f2', sourcePortId: 'next', targetNodeId: 'f3', targetPortId: 'exec' },
          { id: 'cf4', sourceNodeId: 'f3', sourcePortId: 'next', targetNodeId: 'f4', targetPortId: 'exec' },
        ],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    const onSnap = rt.dispatchNodeEvent(triggerId, 'click');
    expect(onSnap.nodeOverrides[boxAId]?.transform).toBe('translateX(44px)');
    expect(onSnap.nodeOverrides[boxAId]?.fill).toBe('#22C55E');
    expect(onSnap.nodeOverrides[boxBId]?.opacity).toBe(0.4);
    expect(onSnap.nodeOverrides[labelId]?.text).toBe('ON');

    // Verify flow.control Sequence finishes step1 chain (A1 -> A2) completely before step2 (B1 -> B2) before done
    const seqBase = makeBaseProject([]);
    seqBase.project.logicGraphs = [
      makeGraph(
        'g-seq',
        seqBase.pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: seqBase.triggerId, mode: 'click' } },
          { id: 'fc', type: 'flow.control', x: 140, y: 0, data: { mode: 'sequence' } },
          { id: 'a1', type: 'action.set-layer', x: 320, y: -60, data: { targetMode: 'override', targetNodeId: seqBase.labelId, property: 'text', text: 'A1' } },
          { id: 'a2', type: 'action.set-layer', x: 480, y: -60, data: { targetMode: 'override', targetNodeId: seqBase.labelId, property: 'text', text: 'A2' } },
          { id: 'b1', type: 'action.set-layer', x: 320, y: 40, data: { targetMode: 'override', targetNodeId: seqBase.labelId, property: 'text', text: 'B1' } },
          { id: 'b2', type: 'action.set-layer', x: 480, y: 40, data: { targetMode: 'override', targetNodeId: seqBase.labelId, property: 'text', text: 'B2' } },
          { id: 'dn', type: 'action.set-layer', x: 320, y: 140, data: { targetMode: 'override', targetNodeId: seqBase.labelId, property: 'text', text: 'DONE' } },
        ],
        [
          { id: 'c0', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'fc', targetPortId: 'exec' },
          { id: 'cs1', sourceNodeId: 'fc', sourcePortId: 'step1', targetNodeId: 'a1', targetPortId: 'exec' },
          { id: 'ca', sourceNodeId: 'a1', sourcePortId: 'next', targetNodeId: 'a2', targetPortId: 'exec' },
          { id: 'cs2', sourceNodeId: 'fc', sourcePortId: 'step2', targetNodeId: 'b1', targetPortId: 'exec' },
          { id: 'cb', sourceNodeId: 'b1', sourcePortId: 'next', targetNodeId: 'b2', targetPortId: 'exec' },
          { id: 'cd', sourceNodeId: 'fc', sourcePortId: 'done', targetNodeId: 'dn', targetPortId: 'exec' },
        ],
      ),
    ];
    const seqRt = createPrototypeRuntime(seqBase.project);
    const seqSnap = seqRt.dispatchNodeEvent(seqBase.triggerId, 'click');
    const executedIds = seqSnap.trace.filter((t) => t.nodeType === 'action.set-layer').map((t) => t.nodeId);
    expect(executedIds).toEqual(['a1', 'a2', 'b1', 'b2', 'dn']);
    expect(seqSnap.nodeOverrides[seqBase.labelId]?.text).toBe('DONE');
  });

  it('8. All supported Easing presets evaluate exact bounds, distinct curves, overshoot, and valid CSS timing functions', () => {
    expect(SET_LAYER_EASING_OPTIONS.length).toBeGreaterThanOrEqual(19);

    for (const opt of SET_LAYER_EASING_OPTIONS) {
      expect(evaluateLayerTransitionProgress(0, opt.id)).toBe(0);
      expect(evaluateLayerTransitionProgress(1, opt.id)).toBe(1);
      const mid = evaluateLayerTransitionProgress(0.5, opt.id);
      expect(Number.isFinite(mid)).toBe(true);
      const cssTiming = buildLayerCssTimingFunction(opt.id);
      expect(cssTiming.length).toBeGreaterThan(0);
    }

    // Standard easing ordering at t=0.25: ease-out > linear > ease-in
    const eo = evaluateLayerTransitionProgress(0.25, 'ease-out');
    const lin = evaluateLayerTransitionProgress(0.25, 'linear');
    const ei = evaluateLayerTransitionProgress(0.25, 'ease-in');
    expect(eo).toBeGreaterThan(lin);
    expect(lin).toBeGreaterThan(ei);

    // Overshoot verification for expressive & bouncy springs
    const overshootPresets = ['ease-out-back', 'elastic-out', 'spring', 'spring-bouncy', 'spring-wobbly'];
    for (const preset of overshootPresets) {
      let maxVal = 0;
      for (let i = 1; i < 40; i += 1) {
        maxVal = Math.max(maxVal, evaluateLayerTransitionProgress(i / 40, preset, undefined, 500));
      }
      expect(maxVal, `${preset} should exhibit authentic overshoot > 1`).toBeGreaterThan(1.01);
    }

    // Anticipation verification for ease-in-back
    let minVal = 1;
    for (let i = 1; i < 20; i += 1) {
      minVal = Math.min(minVal, evaluateLayerTransitionProgress(i / 40, 'ease-in-back'));
    }
    expect(minVal).toBeLessThan(0);
  });

  it('9. Physical Spring responds measurably to stiffness, damping, and mass variations', () => {
    const samplePeak = (params: { stiffness: number; damping: number; mass: number }) => {
      let maxVal = 0;
      for (let i = 1; i <= 100; i += 1) {
        maxVal = Math.max(maxVal, evaluatePhysicalSpring(i / 100, params, 600));
      }
      return maxVal;
    };

    // Low damping (bouncy) vs high damping (overdamped, zero overshoot)
    const bouncyPeak = samplePeak({ stiffness: 260, damping: 8, mass: 1 });
    const overdampedPeak = samplePeak({ stiffness: 260, damping: 60, mass: 1 });
    expect(bouncyPeak).toBeGreaterThan(1.2);
    expect(overdampedPeak).toBeLessThanOrEqual(1.001);

    // High stiffness rises faster early (at t=0.15) than low stiffness
    const stiffEarly = evaluatePhysicalSpring(0.15, { stiffness: 600, damping: 22, mass: 1 }, 600);
    const softEarly = evaluatePhysicalSpring(0.15, { stiffness: 100, damping: 22, mass: 1 }, 600);
    expect(stiffEarly).toBeGreaterThan(softEarly + 0.15);

    // Heavy mass has higher inertia (slower early rise at t=0.15 than light mass)
    const lightEarly = evaluatePhysicalSpring(0.15, { stiffness: 260, damping: 22, mass: 0.5 }, 600);
    const heavyEarly = evaluatePhysicalSpring(0.15, { stiffness: 260, damping: 22, mass: 4 }, 600);
    expect(lightEarly).toBeGreaterThan(heavyEarly + 0.15);

    // Interpolated transform reflects spring overshoot cleanly
    const overshootTr = interpolateTransformString('', 'translateX(100px)', bouncyPeak, 0.4);
    expect(parseCssTransformForVisual(overshootTr).values.translateX).toBeGreaterThan(120);
  });

  it('10. Repeated Toggle State switching (6 cycles) reverses cleanly without drift or stale transitions', () => {
    const { project, pageId, triggerId, boxAId } = makeBaseProject([]);
    project.logicGraphs = [
      makeGraph(
        'g-toggle-repeat',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          { id: 'tog', type: 'state.toggle', x: 140, y: 0, data: { initialValue: false } },
          { id: 'br', type: 'logic.branch', x: 280, y: 0, data: { mode: 'if-else' } },
          { id: 'on-tr', type: 'action.set-layer', x: 460, y: -40, data: { targetMode: 'override', targetNodeId: boxAId, property: 'transform', transform: 'translateX(48px) rotate(12deg)', transitionMs: 300, transitionEasing: 'spring' } },
          { id: 'off-tr', type: 'action.set-layer', x: 460, y: 40, data: { targetMode: 'override', targetNodeId: boxAId, property: 'transform', transform: 'scale(1)', transitionMs: 0, transitionEasing: 'linear' } },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'tog', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'tog', sourcePortId: 'next', targetNodeId: 'br', targetPortId: 'exec' },
          { id: 'c3', sourceNodeId: 'tog', sourcePortId: 'value', targetNodeId: 'br', targetPortId: 'condition' },
          { id: 'c4', sourceNodeId: 'br', sourcePortId: 'true', targetNodeId: 'on-tr', targetPortId: 'exec' },
          { id: 'c5', sourceNodeId: 'br', sourcePortId: 'false', targetNodeId: 'off-tr', targetPortId: 'exec' },
        ],
      ),
    ];

    const rt = createPrototypeRuntime(project);
    for (let cycle = 0; cycle < 3; cycle += 1) {
      const onSnap = rt.dispatchNodeEvent(triggerId, 'click');
      expect(onSnap.nodeOverrides[boxAId]?.transform).toBe('translateX(48px) rotate(12deg)');
      expect(rt.getMaxTransitionDurationMs()).toBe(300);

      const offSnap = rt.dispatchNodeEvent(triggerId, 'click');
      expect(offSnap.nodeOverrides[boxAId]?.transform).toBe('scale(1)');
      // transitionMs === 0 must clear stale transition metadata!
      expect(rt.getMaxTransitionDurationMs()).toBe(0);
      expect(offSnap.nodeOverrides[boxAId]?.transitions).toBeUndefined();
    }
  });

  it('11. Different Component Instances remain completely isolated during Transform + Fill + Opacity Set Layer execution', () => {
    const project = createBlankProject('Component Multi-Instance Transform Test');
    const page = project.pages[0];
    const track = makeRect({ id: 'track', name: 'Track', x: 0, y: 0, width: 64, height: 32, fill: '#CBD5E1' });
    const knob = makeRect({ id: 'knob', name: 'Knob', x: 4, y: 4, width: 24, height: 24, fill: '#FFFFFF' });

    const comp: ComponentDefinition = {
      id: 'comp-switch',
      name: 'Toggle Switch',
      scope: 'global',
      nodeLogicEnabled: true,
      document: { id: 'doc-switch', name: 'Toggle Switch', width: 64, height: 32, background: 'transparent', nodes: [track, knob] },
      slots: [],
      variants: [],
      createdAt: '2026-11-28T00:00:00.000Z',
      updatedAt: '2026-11-28T00:00:00.000Z',
    };
    project.components = [comp];

    const inst1: ComponentInstanceNode = {
      id: 'inst-1',
      type: 'component-instance',
      name: 'Switch 1',
      componentId: comp.id,
      x: 40,
      y: 40,
      width: 64,
      height: 32,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      overrides: {},
      variantSelection: {},
    };
    const inst2: ComponentInstanceNode = { ...inst1, id: 'inst-2', name: 'Switch 2', x: 160 };
    page.document.nodes.push(inst1, inst2);

    project.logicGraphs = [
      makeGraph(
        'g-comp-switch',
        page.id,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: track.id, mode: 'click' } },
          { id: 'tog', type: 'state.toggle', x: 140, y: 0, data: { initialValue: false } },
          { id: 'br', type: 'logic.branch', x: 280, y: 0, data: { mode: 'if-else' } },
          { id: 'on-knob', type: 'action.set-layer', x: 460, y: -40, data: { targetMode: 'override', targetNodeId: knob.id, property: 'transform', transform: 'translateX(32px)', transitionMs: 240, transitionEasing: 'spring' } },
          { id: 'on-track', type: 'action.set-layer', x: 640, y: -40, data: { targetMode: 'override', targetNodeId: track.id, property: 'fill', fill: '#22C55E', transitionMs: 240, transitionEasing: 'ease-out' } },
          { id: 'off-knob', type: 'action.set-layer', x: 460, y: 40, data: { targetMode: 'override', targetNodeId: knob.id, property: 'transform', transform: 'scale(1)', transitionMs: 240, transitionEasing: 'spring' } },
          { id: 'off-track', type: 'action.set-layer', x: 640, y: 40, data: { targetMode: 'override', targetNodeId: track.id, property: 'fill', fill: '#CBD5E1', transitionMs: 240, transitionEasing: 'ease-out' } },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'tog', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'tog', sourcePortId: 'next', targetNodeId: 'br', targetPortId: 'exec' },
          { id: 'c3', sourceNodeId: 'tog', sourcePortId: 'value', targetNodeId: 'br', targetPortId: 'condition' },
          { id: 'c4', sourceNodeId: 'br', sourcePortId: 'true', targetNodeId: 'on-knob', targetPortId: 'exec' },
          { id: 'c5', sourceNodeId: 'on-knob', sourcePortId: 'next', targetNodeId: 'on-track', targetPortId: 'exec' },
          { id: 'c6', sourceNodeId: 'br', sourcePortId: 'false', targetNodeId: 'off-knob', targetPortId: 'exec' },
          { id: 'c7', sourceNodeId: 'off-knob', sourcePortId: 'next', targetNodeId: 'off-track', targetPortId: 'exec' },
        ],
        'component',
        comp.id,
      ),
    ];

    const rt = createPrototypeRuntime(project);
    const snap1 = rt.dispatchNodeEvent('inst-1__track', 'click');
    expect(snap1.nodeOverrides['inst-1__knob']?.transform).toBe('translateX(32px)');
    expect(snap1.nodeOverrides['inst-1__track']?.fill).toBe('#22C55E');
    expect(snap1.nodeOverrides['inst-2__knob']).toBeUndefined();
    expect(snap1.nodeOverrides['inst-2__track']).toBeUndefined();

    const snap2 = rt.dispatchNodeEvent('inst-2__track', 'click');
    expect(snap2.nodeOverrides['inst-1__knob']?.transform).toBe('translateX(32px)');
    expect(snap2.nodeOverrides['inst-2__knob']?.transform).toBe('translateX(32px)');
    expect(snap2.nodeOverrides['inst-2__track']?.fill).toBe('#22C55E');
  });

  it('12. Runtime, Live Preview (RAF), and React TSX stay mathematically identical + resolve Animation Engine CSS conflicts', () => {
    const { project, pageId, triggerId, boxAId, boxBId } = makeBaseProject([]);
    project.logicGraphs = [
      makeGraph(
        'g-parity',
        pageId,
        [
          { id: 'ev', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: triggerId, mode: 'click' } },
          {
            id: 'sl-tr-x',
            type: 'action.set-layer',
            x: 180,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'translateX(100px)',
              transitionMs: 400,
              transitionEasing: 'spring',
              springStiffness: 320,
              springDamping: 14,
              springMass: 1,
            },
          },
          {
            id: 'sl-tr-rot',
            type: 'action.set-layer',
            x: 360,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'transform',
              transform: 'rotate(40deg)',
              transitionMs: 400,
              transitionEasing: 'spring',
              springStiffness: 320,
              springDamping: 14,
              springMass: 1,
            },
          },
          {
            id: 'sl-op',
            type: 'action.set-layer',
            x: 540,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxAId,
              property: 'opacity',
              opacity: 0.3,
              transitionMs: 200,
              transitionEasing: 'ease-out',
            },
          },
          {
            id: 'sl-dis',
            type: 'action.set-layer',
            x: 720,
            y: 0,
            data: {
              targetMode: 'override',
              targetNodeId: boxBId,
              property: 'disabled',
              disabled: true,
              transitionMs: 0,
            },
          },
        ],
        [
          { id: 'c1', sourceNodeId: 'ev', sourcePortId: 'exec', targetNodeId: 'sl-tr-x', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'sl-tr-x', sourcePortId: 'next', targetNodeId: 'sl-tr-rot', targetPortId: 'exec' },
          { id: 'c3', sourceNodeId: 'sl-tr-rot', sourcePortId: 'next', targetNodeId: 'sl-op', targetPortId: 'exec' },
          { id: 'c4', sourceNodeId: 'sl-op', sourcePortId: 'next', targetNodeId: 'sl-dis', targetPortId: 'exec' },
        ],
      ),
    ];

    // 1. Headless Runtime
    const rt = createPrototypeRuntime(project);
    rt.dispatchNodeEvent(triggerId, 'click');

    // 2. Live Preview Micro-Runtime executed against fake DOM + deterministic RAF clock
    const script = buildLivePreviewLogicScript(project, project.pages[0]);
    expect(script).not.toBeNull();
    const elTrigger = createMockElement(triggerId);
    // Simulate an element with an active Animation Engine CSS @keyframes class!
    const elBoxA = createMockElement(boxAId, 'DIV', 'folio-node folio-anim-clip1');
    const elBoxB = createMockElement(boxBId);
    const preview = executeLivePreviewScriptWithFakeRaf(script!, [elTrigger, elBoxA, elBoxB]);

    elTrigger.click();
    // Conflicting CSS animation from Animation Engine must be neutralized immediately
    expect(elBoxA.style.animation).toBe('none');

    // Frame 0 (startTs = 1000)
    preview.stepRaf(1000);
    // Frame at +100ms (t = 0.25 for transform, t = 0.5 for opacity)
    preview.stepRaf(1100);
    const rtAt100 = rt.evaluateOverridesAtTime(100)[boxAId];
    expect(elBoxA.style.transform).toBe(rtAt100?.transform);
    expect(Number(elBoxA.style.opacity)).toBeCloseTo(rtAt100?.opacity ?? 1, 3);

    // Frame at +200ms (opacity settled at 0.3; transform continues spring overshoot!)
    preview.stepRaf(1200);
    const rtAt200 = rt.evaluateOverridesAtTime(200)[boxAId];
    expect(elBoxA.style.transform).toBe(rtAt200?.transform);
    expect(Number(elBoxA.style.opacity)).toBeCloseTo(0.3, 3);

    // Frame at +400ms (transform settled exactly at composed target)
    preview.stepRaf(1400);
    expect(elBoxA.style.transform).toBe('translateX(100px) rotate(40deg)');
    expect(preview.pendingRafCount()).toBe(0);

    // 3. React TSX Compiler output verification
    const compiled = compileReactProjectFiles(project);
    const pageTsx = compiled.find((f) => f.pageId === pageId)?.content ?? '';
    expect(pageTsx).toContain('logicLayerTimingFns');
    expect(pageTsx).toContain('linear('); // sampled physical spring curve
    expect(pageTsx).toContain('transitionCss');
    expect(pageTsx).toContain('clearAnimation');
    // Disabled must NOT overwrite explicit opacity
    expect(pageTsx).not.toContain('disabled ? { pointerEvents: "none" as const, opacity: 0.5 }');
    expect(pageTsx).toContain('opacity === undefined ? { opacity: 0.5 }');
  });
});
