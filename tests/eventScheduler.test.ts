import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogicEventScheduler } from '../src/engines/prototype/eventScheduler';
import { createInitialProject } from '../src/core/document/factory';
import {
  createLogicGraph,
  createLogicNode,
  createPrototypeRuntime,
} from '../src/engines/prototype';
import { buildLivePreviewLogicScript } from '../src/engines/prototype/livePreviewCodegen';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';

afterEach(() => {
  vi.useRealTimers();
});

describe('Node Logic event scheduler', () => {
  it('uses trailing-edge debounce and only runs the most recent event payload', () => {
    vi.useFakeTimers();
    const scheduler = createLogicEventScheduler();
    const run = vi.fn();

    expect(scheduler.schedule('graph:node', { debounceMs: 80 }, run)).toBe('debounced');
    vi.advanceTimersByTime(40);
    expect(scheduler.schedule('graph:node', { debounceMs: 80 }, run)).toBe('debounced');
    expect(run).not.toHaveBeenCalled();

    vi.advanceTimersByTime(79);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('uses leading-edge throttle and keeps independent timers per event node', () => {
    vi.useFakeTimers();
    const scheduler = createLogicEventScheduler();
    const first = vi.fn();
    const second = vi.fn();
    const dispatch = (key: string, run: () => void) => {
      const outcome = scheduler.schedule(key, { throttleMs: 100 }, run);
      if (outcome === 'immediate') run();
      return outcome;
    };

    expect(dispatch('graph:one', first)).toBe('immediate');
    expect(dispatch('graph:one', first)).toBe('throttled');
    expect(dispatch('graph:two', second)).toBe('immediate');
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100);
    expect(dispatch('graph:one', first)).toBe('immediate');
    expect(first).toHaveBeenCalledTimes(2);
  });

  it('gives debounce precedence when both controls are configured', () => {
    vi.useFakeTimers();
    const scheduler = createLogicEventScheduler();
    const run = vi.fn();

    expect(scheduler.schedule('graph:node', { debounceMs: 40, throttleMs: 1 }, run)).toBe('debounced');
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('cancels pending debounced callbacks when the runtime is reset or cleaned up', () => {
    vi.useFakeTimers();
    const scheduler = createLogicEventScheduler();
    const run = vi.fn();

    scheduler.schedule('graph:node', { debounceMs: 40 }, run);
    scheduler.cancelAll();
    vi.advanceTimersByTime(100);
    expect(run).not.toHaveBeenCalled();
  });


  it('routes configured pointer events through millisecond scheduling while keeping default events frame-coalesced in both exports', () => {
    const base = createInitialProject('Pointer Scheduler Export Parity');
    const page = base.pages[0];
    const scheduledPointer = createLogicNode({
      id: 'pointer-debounce',
      type: 'event.on-pointer-move',
      data: { debounceMs: 24, throttleMs: 0 },
    });
    const framePointer = createLogicNode({
      id: 'pointer-frame',
      type: 'event.on-pointer-move',
      data: { debounceMs: 0, throttleMs: 0 },
    });
    const graph = createLogicGraph({
      id: 'pointer-scheduler-parity-graph',
      name: 'Pointer Scheduler Parity',
      scope: 'page',
      targetId: page.id,
      nodes: [scheduledPointer, framePointer],
    });
    const project = { ...base, logicGraphs: [graph] };

    const livePreview = buildLivePreviewLogicScript(project, page);
    expect(livePreview).not.toBeNull();
    expect(livePreview).toContain('scheduleLogicEvent(logicEventSchedulerState');
    expect(livePreview).toContain('collectPointerMoveStarters(ev, true)');
    expect(livePreview).toContain('runQueue(scheduledPointerStarters)');
    expect(livePreview).toContain('collectPointerMoveStarters(pe, false)');
    expect(livePreview).toContain('runQueue(framePointerStarters)');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const reactSource = reactFiles.map((file) => file.content).join('\\n');
    expect(reactSource).toContain('scheduledPointerNodeKeys');
    expect(reactSource).toContain('framePointerNodeKeys');
    expect(reactSource).toContain('onlyNodeKeys.indexOf(ig.graph.id');
    expect(reactSource).toContain('scheduleLogicEvent(logicEventSchedulerRef.current');
    expect(reactSource).toContain('requestAnimationFrame(flushPointer)');
  });

  it('publishes a runtime snapshot after a debounced global event executes', async () => {
    vi.useFakeTimers();
    const base = createInitialProject('Debounced Runtime Snapshot');
    const page = base.pages[0];
    const pointerEvent = createLogicNode({
      id: 'pointer-event',
      type: 'event.on-pointer-move',
      data: { debounceMs: 25 },
    });
    const graph = createLogicGraph({
      id: 'debounced-pointer-graph',
      name: 'Debounced Pointer',
      scope: 'page',
      targetId: page.id,
      nodes: [pointerEvent],
    });
    const runtime = createPrototypeRuntime({
      ...base,
      logicGraphs: [graph],
    }, { pageId: page.id });
    runtime.mount();
    const emittedSnapshots: ReturnType<typeof runtime.getSnapshot>[] = [];
    const unsubscribe = runtime.subscribe((snapshot) => emittedSnapshots.push(snapshot));

    runtime.dispatchGlobalEvent('pointer-move', { pageX: 120, pageY: 80 });
    expect(runtime.getSnapshot().stepCount).toBe(0);

    await vi.advanceTimersByTimeAsync(24);
    expect(emittedSnapshots).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(emittedSnapshots).toHaveLength(1);
    expect(emittedSnapshots[0].stepCount).toBe(1);
    expect(emittedSnapshots[0].trace.some((entry) => entry.nodeId === 'pointer-event')).toBe(true);

    unsubscribe();
    runtime.dispose();
  });
});
