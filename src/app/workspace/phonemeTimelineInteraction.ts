import type { PhonemeTimelineToken } from '../../core/document/types';

export type PhonemeTimelineDragMode = 'move' | 'start' | 'end';

export interface PhonemeTimelineDragTiming {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * Resolves one pointer gesture into valid phoneme timing.
 * Moving preserves the original interval length; resizing keeps the opposite edge fixed.
 */
export function resolvePhonemeTimelineDragTiming(options: {
  token: Pick<PhonemeTimelineToken, 'startMs' | 'endMs'>;
  mode: PhonemeTimelineDragMode;
  deltaMs: number;
  durationMs: number;
  snapIntervalMs?: number;
  snapEnabled?: boolean;
  minimumIntervalMs?: number;
}): PhonemeTimelineDragTiming {
  const {
    token,
    mode,
    deltaMs,
    durationMs,
    snapIntervalMs = 10,
    snapEnabled = true,
    minimumIntervalMs = 1,
  } = options;
  const unchanged = { startMs: token.startMs, endMs: token.endMs };

  if (
    !Number.isFinite(token.startMs) ||
    !Number.isFinite(token.endMs) ||
    !Number.isFinite(deltaMs) ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0 ||
    token.startMs < 0 ||
    token.endMs <= token.startMs ||
    token.endMs > durationMs
  ) {
    return unchanged;
  }

  const minInterval = Number.isFinite(minimumIntervalMs)
    ? Math.max(0.01, minimumIntervalMs)
    : 1;
  if (durationMs < minInterval) return unchanged;

  const precision = (value: number) => Math.round(value * 100) / 100;
  const snap = (value: number) => {
    if (!snapEnabled || !Number.isFinite(snapIntervalMs) || snapIntervalMs <= 0) {
      return precision(value);
    }
    return Math.round(value / snapIntervalMs) * snapIntervalMs;
  };
  const clamp = (value: number, min: number, max: number) =>
    precision(Math.min(max, Math.max(min, value)));

  if (mode === 'move') {
    const interval = token.endMs - token.startMs;
    if (interval > durationMs) return unchanged;
    const startMs = clamp(snap(token.startMs + deltaMs), 0, durationMs - interval);
    return { startMs, endMs: precision(startMs + interval) };
  }

  if (mode === 'start') {
    return {
      startMs: clamp(snap(token.startMs + deltaMs), 0, token.endMs - minInterval),
      endMs: token.endMs,
    };
  }

  if (mode === 'end') {
    return {
      startMs: token.startMs,
      endMs: clamp(snap(token.endMs + deltaMs), token.startMs + minInterval, durationMs),
    };
  }

  return unchanged;
}

/** Converts horizontal pointer travel into clip-local milliseconds. */
export function phonemeTimelinePointerDeltaMs(
  startClientX: number,
  currentClientX: number,
  trackWidth: number,
  durationMs: number,
): number {
  if (
    !Number.isFinite(startClientX) ||
    !Number.isFinite(currentClientX) ||
    !Number.isFinite(trackWidth) ||
    !Number.isFinite(durationMs) ||
    trackWidth <= 0 ||
    durationMs <= 0
  ) {
    return 0;
  }
  return ((currentClientX - startClientX) / trackWidth) * durationMs;
}
