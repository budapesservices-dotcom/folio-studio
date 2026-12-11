import { describe, expect, it } from 'vitest';
import {
  createViewportPanFrameQueue,
  type ViewportPanFrameScheduler,
  type ViewportPanPoint,
  type ViewportPanUpdate,
} from '../src/engines/canvas/viewportPanFrameQueue';

function createFakeFrameScheduler() {
  let nextId = 0;
  const pending = new Map<number, () => void>();
  const callbacks = new Map<number, () => void>();
  const scheduler: ViewportPanFrameScheduler = {
    requestFrame(callback) {
      const id = ++nextId;
      pending.set(id, callback);
      callbacks.set(id, callback);
      return id;
    },
    cancelFrame(id) {
      pending.delete(id);
    },
  };
  return {
    scheduler,
    pending,
    run(id: number) {
      const callback = callbacks.get(id);
      pending.delete(id);
      callback?.();
    },
    runPending() {
      const ids = [...pending.keys()];
      for (const id of ids) this.run(id);
    },
    latestId() {
      return nextId;
    },
  };
}

describe('Viewport pan RAF queue cancellation', () => {
  it('coalesces pointer movement to the latest pan and flushes exactly once on pointer-up', () => {
    const frames = createFakeFrameScheduler();
    const updates: ViewportPanUpdate[] = [];
    const queue = createViewportPanFrameQueue(
      (update) => updates.push(update),
      () => ({ x: 10, y: 20 }),
      frames.scheduler,
    );

    queue.schedulePan({ x: 30, y: 40 });
    queue.schedulePan({ x: 50, y: 60 });
    expect(frames.pending.size).toBe(1);

    queue.flushPan();
    expect(updates).toEqual([{ pan: { x: 50, y: 60 } }]);
    expect(frames.pending.size).toBe(0);

    frames.runPending();
    expect(updates).toHaveLength(1);
  });

  it('cancels pointer-pan updates before restoring the starting position', () => {
    const frames = createFakeFrameScheduler();
    const updates: ViewportPanUpdate[] = [];
    const queue = createViewportPanFrameQueue(
      (update) => updates.push(update),
      () => ({ x: 0, y: 0 }),
      frames.scheduler,
    );

    queue.schedulePan({ x: 92, y: -24 });
    const staleFrame = frames.latestId();
    queue.cancelAll();
    updates.push({ pan: { x: 12, y: 18 } });

    // Simulate a host that invokes an already queued callback after cancellation.
    frames.run(staleFrame);
    expect(updates).toEqual([{ pan: { x: 12, y: 18 } }]);
    expect(frames.pending.size).toBe(0);
  });

  it('cancels pending wheel deltas so an old wheel frame cannot move a reset viewport', () => {
    const frames = createFakeFrameScheduler();
    const updates: ViewportPanUpdate[] = [];
    let latestPan: ViewportPanPoint = { x: 80, y: 50 };
    const queue = createViewportPanFrameQueue(
      (update) => updates.push(update),
      () => latestPan,
      frames.scheduler,
    );

    queue.scheduleWheelPanDelta(14, 8);
    queue.scheduleWheelPanDelta(6, 2);
    const staleFrame = frames.latestId();
    queue.cancelAll();
    latestPan = { x: 0, y: 0 };
    updates.push({ pan: { x: 0, y: 0 } });

    frames.run(staleFrame);
    expect(updates).toEqual([{ pan: { x: 0, y: 0 } }]);
  });

  it('invalidates stale callbacks without letting them consume a newer scheduled pan', () => {
    const frames = createFakeFrameScheduler();
    const updates: ViewportPanUpdate[] = [];
    const queue = createViewportPanFrameQueue(
      (update) => updates.push(update),
      () => ({ x: 0, y: 0 }),
      frames.scheduler,
    );

    queue.schedulePan({ x: 10, y: 10 });
    const staleFrame = frames.latestId();
    queue.cancelPan();
    queue.schedulePan({ x: 25, y: 35 });
    const currentFrame = frames.latestId();

    frames.run(staleFrame);
    expect(updates).toEqual([]);
    expect(frames.pending.has(currentFrame)).toBe(true);

    frames.run(currentFrame);
    expect(updates).toEqual([{ pan: { x: 25, y: 35 } }]);
  });

  it('cancels pointer and wheel queues together when a session is reset', () => {
    const frames = createFakeFrameScheduler();
    const updates: ViewportPanUpdate[] = [];
    const queue = createViewportPanFrameQueue(
      (update) => updates.push(update),
      () => ({ x: 100, y: 100 }),
      frames.scheduler,
    );

    queue.schedulePan({ x: 130, y: 130 });
    queue.scheduleWheelPanDelta(20, 10);
    const oldFrames = [...frames.pending.keys()];
    queue.cancelAll();

    for (const id of oldFrames) frames.run(id);
    expect(updates).toEqual([]);
    expect(frames.pending.size).toBe(0);
  });
});
