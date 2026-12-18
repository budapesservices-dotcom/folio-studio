import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogicEventScheduler } from '../src/engines/prototype/eventScheduler';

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
});
