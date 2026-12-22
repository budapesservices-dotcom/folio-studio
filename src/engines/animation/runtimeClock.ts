/**
 * FOLIO Unified Motion Runtime Clock (Phase 1 Foundation)
 *
 * Provides a single, leak-free animation frame clock abstraction for both:
 *   - Timeline / Animation Workspace playback (`useMotionPlayback`)
 *   - Live Main Canvas animated component instances (`useAnimatedComponentsClock`)
 *
 * Guarantees:
 *   - Delta clamping (`maxDeltaMs`, default 100ms) so tab-switches never cause huge jumps.
 *   - Automatic pause when `document.visibilityState === 'hidden'` (optional, on by default).
 *   - Clean `prefers-reduced-motion` detection helper.
 *   - Deterministic `stop()` and `dispose()` cleanup with zero dangling `requestAnimationFrame`
 *     callbacks or event listeners when a workspace/component context closes.
 *   - Fully injectable `requestFrame` / `cancelFrame` / `now` hooks for deterministic unit tests.
 */

export interface MotionClockHost {
  requestFrame?: (cb: (timestampMs: number) => void) => number;
  cancelFrame?: (id: number) => void;
  now?: () => number;
  getVisibilityState?: () => DocumentVisibilityState | 'visible';
  subscribeVisibilityChange?: (listener: () => void) => () => void;
}

export interface MotionRuntimeClockOptions {
  /** Maximum frame delta in milliseconds (default 100ms). */
  maxDeltaMs?: number;
  /** Pause ticks automatically when the browser tab is hidden (default true). */
  pauseWhenHidden?: boolean;
  /** Optional injectable host for headless unit testing. */
  host?: MotionClockHost;
  /**
   * Called once per animation frame while running.
   * Return `false` to stop the clock cleanly (e.g. non-looping clip reached its end).
   */
  onTick: (deltaMs: number, timestampMs: number) => boolean | void;
}

export interface MotionRuntimeClock {
  start(): void;
  pause(): void;
  stop(): void;
  dispose(): void;
  isRunning(): boolean;
  isDisposed(): boolean;
}

/**
 * Returns `true` when the active environment prefers reduced motion.
 * Safe in headless/Node environments (returns `false` when `window.matchMedia` is unavailable).
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/**
 * Subscribes to live operating-system/browser reduced-motion preference changes.
 * The current value is emitted once after subscription so consumers cannot miss
 * a preference change between their initial render and effect registration.
 */
export function subscribePrefersReducedMotionChange(
  listener: (prefersReducedMotion: boolean) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => undefined;
  }

  let mediaQuery: MediaQueryList;
  try {
    mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  } catch {
    return () => undefined;
  }

  const handleChange = (event: MediaQueryListEvent) => {
    listener(Boolean(event.matches));
  };

  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', handleChange);
    listener(Boolean(mediaQuery.matches));
    return () => mediaQuery.removeEventListener('change', handleChange);
  }

  if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(handleChange);
    listener(Boolean(mediaQuery.matches));
    return () => mediaQuery.removeListener(handleChange);
  }

  listener(Boolean(mediaQuery.matches));
  return () => undefined;
}

export function createMotionRuntimeClock(
  options: MotionRuntimeClockOptions,
): MotionRuntimeClock {
  const maxDeltaMs = Math.max(1, options.maxDeltaMs ?? 100);
  const pauseWhenHidden = options.pauseWhenHidden ?? true;
  const host = options.host;

  const requestFrame: ((cb: (ts: number) => void) => number) | null =
    host?.requestFrame ??
    (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function'
      ? (cb) => window.requestAnimationFrame(cb)
      : typeof requestAnimationFrame === 'function'
        ? (cb) => requestAnimationFrame(cb)
        : null);

  const cancelFrame: ((id: number) => void) | null =
    host?.cancelFrame ??
    (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function'
      ? (id) => window.cancelAnimationFrame(id)
      : typeof cancelAnimationFrame === 'function'
        ? (id) => cancelAnimationFrame(id)
        : null);

  const getVisibilityState = (): DocumentVisibilityState | 'visible' => {
    if (host?.getVisibilityState) return host.getVisibilityState();
    if (typeof document !== 'undefined' && typeof document.visibilityState === 'string') {
      return document.visibilityState;
    }
    return 'visible';
  };

  let running = false;
  let disposed = false;
  let rafId: number | null = null;
  let lastTimestamp: number | null = null;
  let unsubscribeVisibility: (() => void) | null = null;

  const cancelScheduled = () => {
    if (rafId !== null) {
      cancelFrame?.(rafId);
      rafId = null;
    }
  };

  const scheduleNext = () => {
    if (!running || disposed || !requestFrame) return;
    if (pauseWhenHidden && getVisibilityState() === 'hidden') return;
    if (rafId !== null) return;
    rafId = requestFrame(handleFrame);
  };

  const handleFrame = (timestampMs: number) => {
    rafId = null;
    if (!running || disposed) return;
    if (pauseWhenHidden && getVisibilityState() === 'hidden') {
      lastTimestamp = null;
      return;
    }

    if (lastTimestamp === null) {
      lastTimestamp = timestampMs;
      scheduleNext();
      return;
    }

    const rawDelta = timestampMs - lastTimestamp;
    lastTimestamp = timestampMs;
    const clampedDelta = Math.max(0, Math.min(maxDeltaMs, Number.isFinite(rawDelta) ? rawDelta : 0));

    const keepRunning = options.onTick(clampedDelta, timestampMs);
    if (keepRunning === false) {
      running = false;
      lastTimestamp = null;
      cancelScheduled();
      return;
    }

    scheduleNext();
  };

  const handleVisibilityChange = () => {
    if (!running || disposed || !pauseWhenHidden) return;
    if (getVisibilityState() === 'hidden') {
      lastTimestamp = null;
      cancelScheduled();
    } else {
      lastTimestamp = null;
      scheduleNext();
    }
  };

  if (pauseWhenHidden) {
    if (host?.subscribeVisibilityChange) {
      unsubscribeVisibility = host.subscribeVisibilityChange(handleVisibilityChange);
    } else if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
      unsubscribeVisibility = () => {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      };
    }
  }

  return {
    start() {
      if (disposed || running) return;
      running = true;
      lastTimestamp = null;
      scheduleNext();
    },
    pause() {
      if (!running) return;
      running = false;
      lastTimestamp = null;
      cancelScheduled();
    },
    stop() {
      running = false;
      lastTimestamp = null;
      cancelScheduled();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      running = false;
      lastTimestamp = null;
      cancelScheduled();
      if (unsubscribeVisibility) {
        unsubscribeVisibility();
        unsubscribeVisibility = null;
      }
    },
    isRunning() {
      return running && !disposed;
    },
    isDisposed() {
      return disposed;
    },
  };
}
