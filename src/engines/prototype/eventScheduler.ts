export type LogicEventScheduleOutcome = 'immediate' | 'debounced' | 'throttled';

export interface LogicEventScheduleConfig {
  readonly debounceMs?: unknown;
  readonly throttleMs?: unknown;
}

export interface LogicEventSchedulerOptions {
  readonly now?: () => number;
  readonly setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

function normalizeScheduleMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(60_000, Math.max(0, Math.floor(value)));
}

/**
 * Per-event scheduler shared by the headless runtime and generated browser runtimes.
 * Debounce is trailing-edge and takes precedence when both values are set.
 * Throttle is leading-edge: the first event runs immediately and events inside
 * the interval are ignored. Event "Once" is applied only when the event executes.
 */
export function createLogicEventScheduler(options: LogicEventSchedulerOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const throttleTimes = new Map<string, number>();

  return {
    schedule(
      key: string,
      config: LogicEventScheduleConfig,
      run: () => void,
    ): LogicEventScheduleOutcome {
      const debounceMs = normalizeScheduleMs(config.debounceMs);
      const throttleMs = normalizeScheduleMs(config.throttleMs);
      if (debounceMs > 0) {
        const pending = debounceTimers.get(key);
        if (pending !== undefined) clearTimer(pending);
        const timer = setTimer(() => {
          debounceTimers.delete(key);
          run();
        }, debounceMs);
        debounceTimers.set(key, timer);
        return 'debounced';
      }
      if (throttleMs > 0) {
        const timestamp = now();
        const previous = throttleTimes.get(key);
        if (previous !== undefined && timestamp - previous < throttleMs) return 'throttled';
        throttleTimes.set(key, timestamp);
      }
      return 'immediate';
    },
    cancelAll(): void {
      for (const timer of debounceTimers.values()) clearTimer(timer);
      debounceTimers.clear();
      throttleTimes.clear();
    },
  };
}
