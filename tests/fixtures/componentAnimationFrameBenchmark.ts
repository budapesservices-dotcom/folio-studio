import { h, render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { createAnimationClip } from '../../src/engines/animation/evaluator';
import {
  createComponentInstance,
} from '../../src/core/document/components';
import {
  createEmptyDocument,
  createRectNode,
} from '../../src/core/document/factory';
import {
  getCanvasAnimationFrameScopeKey,
  subscribeCanvasAnimationFrame,
} from '../../src/engines/canvas/animationFrameBridge';
import { applyCanvasAnimationFrameToSvg } from '../../src/engines/canvas/animationFrameDom';
import { useAnimatedComponentsClock } from '../../src/app/workspace/useAnimatedComponentsClock';

const ROOT = document.getElementById('root');
if (!ROOT) throw new Error('Benchmark root element is missing.');

interface BenchmarkState {
  frameCount: number;
  warmupFrameCount: number;
  renderCount: number;
  patchSamplesMs: number[];
  intervalSamplesMs: number[];
  changedTargetSamples: number[];
  lastFrameAt: number;
  lastAnimationTimeMs: number;
  scopeKey: string;
  documentId: string;
  instanceCount: number;
  lastTransformByInstance: Map<string, string | null>;
}

let activeState: BenchmarkState | null = null;

function percentile(values: readonly number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1))];
}

function buildScenario(instanceCount: number) {
  const child = {
    ...createRectNode(0),
    id: 'benchmark-child',
    name: 'Animated Benchmark Child',
    x: 10,
    y: 10,
    width: 48,
    height: 32,
    opacity: 1,
  };
  const componentId = 'benchmark-component';
  const componentDocument = {
    ...createEmptyDocument('Benchmark Component Master', 160, 100),
    id: 'benchmark-component-document',
    nodes: [child],
  };
  const clip = createAnimationClip({
    id: 'benchmark-autoplay-clip',
    name: 'Benchmark Transform',
    pageId: 'benchmark-component-document',
    durationMs: 2400,
    loop: true,
    autoplay: true,
    tracks: [{
      id: 'benchmark-x-track',
      targetNodeId: child.id,
      property: 'x',
      keyframes: [
        { id: 'benchmark-x-start', timeMs: 0, value: 10, easing: 'linear' },
        { id: 'benchmark-x-end', timeMs: 2400, value: 110, easing: 'linear' },
      ],
    }],
  });
  const component = {
    id: componentId,
    name: 'Animated Benchmark Component',
    document: componentDocument,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    animations: [clip],
  };
  const instances = Array.from({ length: instanceCount }, (_, index) => {
    const x = 24 + (index % 8) * 172;
    const y = 24 + Math.floor(index / 8) * 112;
    return createComponentInstance(component, x, y, 'benchmark-instance-' + index);
  });
  const mainDocument = {
    ...createEmptyDocument('Animation Runtime Benchmark', 1600, Math.max(700, Math.ceil(instanceCount / 8) * 112 + 64)),
    id: 'benchmark-main-document-' + instanceCount,
    nodes: instances,
  };
  const components = [component];
  return { component, components, child, instances, mainDocument };
}

function BenchmarkHarness(props: { instanceCount: number; scenario: ReturnType<typeof buildScenario> }) {
  const { components, child, instances, mainDocument } = props.scenario;
  const svgRef = useRef<SVGSVGElement | null>(null);
  if (activeState) activeState.renderCount += 1;

  const controller = useAnimatedComponentsClock({
    document: mainDocument,
    nodes: mainDocument.nodes,
    components,
    activeEditorId: 'main',
    motionOpen: false,
    motionPlaying: false,
    motionPreviewActive: false,
    motionPlayheadMs: 0,
  });

  useLayoutEffect(() => {
    const scopeKey = getCanvasAnimationFrameScopeKey('main', mainDocument.id);
    const initialSvg = svgRef.current;
    initialSvg?.querySelectorAll<SVGGElement>('[data-folio-instance-path][data-folio-instance-node-id]').forEach((wrapper) => {
      const instancePath = wrapper.getAttribute('data-folio-instance-path');
      const visual = wrapper.querySelector<SVGGElement>('.canvas-node');
      if (instancePath && visual) {
        activeState?.lastTransformByInstance.set(instancePath, visual.getAttribute('transform'));
      }
    });
    return subscribeCanvasAnimationFrame(scopeKey, (frame) => {
      if (!frame || frame.animationTimeMs === undefined || !svgRef.current || !activeState) return;
      const startedAt = performance.now();
      applyCanvasAnimationFrameToSvg(
        svgRef.current,
        mainDocument,
        frame,
        undefined,
        components,
      );
      const finishedAt = performance.now();
      const state = activeState;

      let changedTargets = 0;
      for (const wrapper of svgRef.current.querySelectorAll<SVGGElement>('[data-folio-instance-path][data-folio-instance-node-id]')) {
        const instancePath = wrapper.getAttribute('data-folio-instance-path');
        const visual = wrapper.querySelector<SVGGElement>('.canvas-node');
        if (!instancePath || !visual) continue;
        const nextTransform = visual.getAttribute('transform');
        const previousTransform = state.lastTransformByInstance.get(instancePath);
        if (previousTransform !== undefined && previousTransform !== nextTransform) {
          changedTargets += 1;
        }
        state.lastTransformByInstance.set(instancePath, nextTransform);
      }
      state.lastAnimationTimeMs = frame.animationTimeMs;
      // Ignore the clock's first two/three bootstrap ticks, which may advance by
      // less than one rendered transform quantum. Every measured tick after warmup
      // must move every active instance; this keeps the exact coverage assertion.
      if (frame.animationTimeMs < 50) {
        state.warmupFrameCount += 1;
        return;
      }
      state.frameCount += 1;
      state.patchSamplesMs.push(finishedAt - startedAt);
      if (state.lastFrameAt > 0) {
        state.intervalSamplesMs.push(finishedAt - state.lastFrameAt);
      }
      state.lastFrameAt = finishedAt;
      state.changedTargetSamples.push(changedTargets);
    });
  }, []);

  const artwork = instances.map((instance) =>
    h(
      'g',
      {
        key: instance.id,
        transform: 'translate(' + instance.x + ' ' + instance.y + ')',
      },
      h(
        'g',
        {
          'data-folio-instance-path': instance.id,
          'data-folio-instance-node-id': child.id,
        },
        h(
          'g',
          { class: 'canvas-node', transform: 'translate(0 0)' },
          h('rect', {
            x: child.x,
            y: child.y,
            width: child.width,
            height: child.height,
            fill: child.style.fill,
            'data-folio-anim-fill-target': 'true',
          }),
        ),
      ),
    ),
  );

  (window as Window & { __folioBenchController?: unknown }).__folioBenchController = controller;
  return h(
    'svg',
    {
      ref: svgRef,
      id: 'benchmark-canvas',
      width: 1600,
      height: mainDocument.height,
      viewBox: '0 0 1600 ' + mainDocument.height,
      xmlns: 'http://www.w3.org/2000/svg',
    },
    artwork,
  );
}

function renderScenario(instanceCount: number): void {
  const scenario = buildScenario(instanceCount);
  const scopeKey = getCanvasAnimationFrameScopeKey('main', scenario.mainDocument.id);
  activeState = {
    frameCount: 0,
    warmupFrameCount: 0,
    renderCount: 0,
    patchSamplesMs: [],
    intervalSamplesMs: [],
    changedTargetSamples: [],
    lastFrameAt: 0,
    lastAnimationTimeMs: 0,
    scopeKey,
    documentId: scenario.mainDocument.id,
    instanceCount,
    lastTransformByInstance: new Map(),
  };
  render(h(BenchmarkHarness, { instanceCount, scenario }), ROOT!);
}

function getReport() {
  if (!activeState) return null;
  const state = activeState;
  const elapsedMs = state.intervalSamplesMs.reduce((sum, value) => sum + value, 0);
  const average = (values: readonly number[]) =>
    values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  return {
    instanceCount: state.instanceCount,
    frameCount: state.frameCount,
    warmupFrameCount: state.warmupFrameCount,
    renderCount: state.renderCount,
    elapsedMs,
    effectiveFps: elapsedMs > 0 ? (state.intervalSamplesMs.length * 1000) / elapsedMs : 0,
    patchAvgMs: average(state.patchSamplesMs),
    patchP50Ms: percentile(state.patchSamplesMs, 0.5),
    patchP95Ms: percentile(state.patchSamplesMs, 0.95),
    patchMaxMs: Math.max(0, ...state.patchSamplesMs),
    frameIntervalAvgMs: average(state.intervalSamplesMs),
    frameIntervalP95Ms: percentile(state.intervalSamplesMs, 0.95),
    changedTargetAvg: average(state.changedTargetSamples),
    expectedTargetCount: state.instanceCount,
    lastAnimationTimeMs: state.lastAnimationTimeMs,
  };
}

(window as Window & { __FOLIO_COMPONENT_ANIMATION_BENCH__?: unknown }).__FOLIO_COMPONENT_ANIMATION_BENCH__ = {
  startScenario(instanceCount: number) {
    render(null, ROOT!);
    renderScenario(Math.max(1, Math.floor(instanceCount)));
    return { started: true, instanceCount };
  },
  getReport,
  stopScenario() {
    render(null, ROOT!);
    return getReport();
  },
  isReady() {
    return Boolean(ROOT);
  },
};
