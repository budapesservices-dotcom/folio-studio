import { describe, expect, it, vi } from 'vitest';

const hookHarness = vi.hoisted(() => {
  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  const effects: Array<{
    callback: () => void | (() => void);
    deps?: readonly unknown[];
    cleanup?: (() => void) | void;
  }> = [];
  let stateIndex = 0;
  let refIndex = 0;
  let effectIndex = 0;
  let stateWriteCount = 0;

  return {
    reset() {
      for (const effect of effects) {
        if (typeof effect.cleanup === 'function') effect.cleanup();
      }
      states.length = 0;
      refs.length = 0;
      effects.length = 0;
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
      stateWriteCount = 0;
    },
    beginRender() {
      stateIndex = 0;
      refIndex = 0;
      effectIndex = 0;
    },
    getStateWriteCount() {
      return stateWriteCount;
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] {
      const index = stateIndex++;
      if (!(index in states)) {
        states[index] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((previous: T) => T)) => {
        stateWriteCount += 1;
        const previous = states[index] as T;
        states[index] = typeof next === 'function'
          ? (next as (value: T) => T)(previous)
          : next;
      };
      return [states[index] as T, setState];
    },
    useRef<T>(initial: T): { current: T } {
      const index = refIndex++;
      if (!refs[index]) refs[index] = { current: initial };
      return refs[index] as { current: T };
    },
    useMemo<T>(factory: () => T): T {
      return factory();
    },
    useCallback<T>(callback: T): T {
      return callback;
    },
    useEffect(callback: () => void | (() => void), deps?: readonly unknown[]) {
      const index = effectIndex++;
      const previous = effects[index];
      const changed = !previous || !deps || !previous.deps ||
        deps.length !== previous.deps.length ||
        deps.some((value, depIndex) => !Object.is(value, previous.deps![depIndex]));
      if (changed) {
        if (typeof previous?.cleanup === 'function') previous.cleanup();
        effects[index] = { callback, deps, cleanup: callback() };
      }
    },
  };
});

vi.mock('preact/hooks', () => ({
  useState: hookHarness.useState,
  useRef: hookHarness.useRef,
  useMemo: hookHarness.useMemo,
  useCallback: hookHarness.useCallback,
  useEffect: hookHarness.useEffect,
}));

import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
} from '../src/core/document/components';
import {
  createEmptyDocument,
  createRectNode,
} from '../src/core/document/factory';
import { createAnimationClip } from '../src/engines/animation/evaluator';
import {
  getCanvasAnimationFrameScopeKey,
  subscribeCanvasAnimationFrame,
} from '../src/engines/canvas/animationFrameBridge';
import { useAnimatedComponentsClock } from '../src/app/workspace/useAnimatedComponentsClock';

function createProjectWithTrack(property: 'x' | 'radius' | 'layerBlur', unsupportedRadius = false) {
  const baseNode = { ...createRectNode(), id: 'clock-child', x: 10, y: 20 };
  const node = property === 'layerBlur'
    ? {
        ...baseNode,
        effects: [{
          id: 'clock-initial-layer-blur',
          type: 'layer-blur' as const,
          radius: 8,
          visible: true,
        }],
      }
    : unsupportedRadius
      ? {
          ...baseNode,
          style: {
            ...baseNode.style,
            cornerRadii: { topLeft: 4, topRight: 4, bottomRight: 4, bottomLeft: 4 },
          },
        }
      : baseNode;
  const base = buildComponentDefinitionFromNodes(
    [node],
    [node.id],
    'Clock Component',
    { id: 'clock-component' },
  )!;
  const masterNode = base.document.nodes[0];
  const clip = createAnimationClip({
    id: `clock-${property}-clip`,
    name: 'Clock Test',
    pageId: 'component-master',
    durationMs: 1000,
    loop: true,
    autoplay: true,
    tracks: [{
      id: `clock-${property}-track`,
      targetNodeId: masterNode.id,
      property,
      keyframes: [
        {
          id: 'clock-start',
          timeMs: 0,
          value: property === 'x' ? 10 : property === 'radius' ? 0 : 8,
          easing: 'linear',
        },
        {
          id: 'clock-end',
          timeMs: 1000,
          value: property === 'x' ? 110 : 24,
          easing: 'linear',
        },
      ],
    }],
  });
  const component = { ...base, animations: [clip] };
  const instance = createComponentInstance(component, 120, 80, 'clock-instance');
  return {
    document: { ...createEmptyDocument('Clock Page'), nodes: [instance] },
    component,
  };
}

function installRafClock() {
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      requestAnimationFrame: (callback: FrameRequestCallback) => {
        const id = nextId++;
        queue.set(id, callback);
        return id;
      },
      cancelAnimationFrame: (id: number) => queue.delete(id),
    },
  });

  return {
    queue,
    step(timestamp: number) {
      const pending = Array.from(queue.values());
      queue.clear();
      for (const callback of pending) callback(timestamp);
    },
    restore() {
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
      else delete (globalThis as Record<string, unknown>).window;
    },
  };
}

describe('useAnimatedComponentsClock DOM fast path', () => {
  it('publishes each simple transform frame without writing Preact state', () => {
    hookHarness.reset();
    const raf = installRafClock();
    const { document, component } = createProjectWithTrack('x');
    const scope = getCanvasAnimationFrameScopeKey('main', document.id);
    const received: Array<number | undefined> = [];
    const stop = subscribeCanvasAnimationFrame(scope, (frame) => {
      if (frame?.animationTimeMs !== undefined) received.push(frame.animationTimeMs);
    });

    try {
      const render = () => {
        hookHarness.beginRender();
        return useAnimatedComponentsClock({
          document,
          nodes: document.nodes,
          components: [component],
          activeEditorId: 'main',
          motionOpen: false,
          motionPlaying: false,
          motionPreviewActive: false,
          motionPlayheadMs: 0,
        });
      };

      const controller = render();
      expect(controller.effectiveMainAnimationTimeMs).toBe(0);
      const writesBeforeFrames = hookHarness.getStateWriteCount();
      raf.step(0);
      raf.step(16);
      raf.step(32);

      expect(received).toContain(16);
      expect(received).toContain(32);
      expect(hookHarness.getStateWriteCount()).toBe(writesBeforeFrames);
    } finally {
      stop();
      hookHarness.reset();
      raf.restore();
    }
  });

  it('publishes simple rect radius frames without writing Preact state', () => {
    hookHarness.reset();
    const raf = installRafClock();
    const { document, component } = createProjectWithTrack('radius');
    const scope = getCanvasAnimationFrameScopeKey('main', document.id);
    const received: number[] = [];
    const stop = subscribeCanvasAnimationFrame(scope, (frame) => {
      if (frame?.animationTimeMs !== undefined) received.push(frame.animationTimeMs);
    });

    try {
      const render = () => {
        hookHarness.beginRender();
        return useAnimatedComponentsClock({
          document,
          nodes: document.nodes,
          components: [component],
          activeEditorId: 'main',
          motionOpen: false,
          motionPlaying: false,
          motionPreviewActive: false,
          motionPlayheadMs: 0,
        });
      };

      const controller = render();
      expect(controller.effectiveMainAnimationTimeMs).toBe(0);
      const writesBeforeFrames = hookHarness.getStateWriteCount();
      raf.step(0);
      raf.step(16);
      raf.step(32);

      expect(received).toContain(16);
      expect(received).toContain(32);
      expect(hookHarness.getStateWriteCount()).toBe(writesBeforeFrames);
    } finally {
      stop();
      hookHarness.reset();
      raf.restore();
    }
  });

  it('publishes simple layer-blur frames without writing Preact state', () => {
    hookHarness.reset();
    const raf = installRafClock();
    const { document, component } = createProjectWithTrack('layerBlur');
    const scope = getCanvasAnimationFrameScopeKey('main', document.id);
    const received: number[] = [];
    const stop = subscribeCanvasAnimationFrame(scope, (frame) => {
      if (frame?.animationTimeMs !== undefined) received.push(frame.animationTimeMs);
    });

    try {
      const render = () => {
        hookHarness.beginRender();
        return useAnimatedComponentsClock({
          document,
          nodes: document.nodes,
          components: [component],
          activeEditorId: 'main',
          motionOpen: false,
          motionPlaying: false,
          motionPreviewActive: false,
          motionPlayheadMs: 0,
        });
      };

      const controller = render();
      expect(controller.effectiveMainAnimationTimeMs).toBe(0);
      const writesBeforeFrames = hookHarness.getStateWriteCount();
      raf.step(0);
      raf.step(16);
      raf.step(32);

      expect(received).toContain(16);
      expect(received).toContain(32);
      expect(hookHarness.getStateWriteCount()).toBe(writesBeforeFrames);
    } finally {
      stop();
      hookHarness.reset();
      raf.restore();
    }
  });

  it('keeps custom-corner radius animation on the Preact fallback', () => {
    hookHarness.reset();
    const raf = installRafClock();
    const { document, component } = createProjectWithTrack('radius', true);

    try {
      const render = () => {
        hookHarness.beginRender();
        return useAnimatedComponentsClock({
          document,
          nodes: document.nodes,
          components: [component],
          activeEditorId: 'main',
          motionOpen: false,
          motionPlaying: false,
          motionPreviewActive: false,
          motionPlayheadMs: 0,
        });
      };

      render();
      const writesBeforeFrames = hookHarness.getStateWriteCount();
      raf.step(0);
      raf.step(16);

      expect(hookHarness.getStateWriteCount()).toBeGreaterThan(writesBeforeFrames);
      expect(render().effectiveMainAnimationTimeMs).toBe(16);
    } finally {
      hookHarness.reset();
      raf.restore();
    }
  });
});
