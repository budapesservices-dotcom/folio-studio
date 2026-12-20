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


interface PhonemeLanePointerEvent {
  currentTarget: HTMLDivElement;
  target: EventTarget | null;
  clientX: number;
  pointerId: number;
  button: number;
  altKey: boolean;
  preventDefault: () => void;
}

interface PhonemeLaneDragSession {
  readonly pointerId: number;
  readonly durationMs: number;
  readonly onCommit: (
    token: PhonemeTimelineToken,
    timing: PhonemeTimelineDragTiming,
    mode: PhonemeTimelineDragMode,
  ) => boolean;
  readonly mode: PhonemeTimelineDragMode;
  readonly token: PhonemeTimelineToken;
  readonly startClientX: number;
  readonly trackWidth: number;
  readonly element: HTMLElement;
  timing: PhonemeTimelineDragTiming;
}

const activePhonemeLaneDrags = new WeakMap<HTMLDivElement, PhonemeLaneDragSession>();

export interface PhonemeTimelinePointerHandlers {
  readonly onPointerDown: (event: PhonemeLanePointerEvent) => void;
  readonly onPointerMove: (event: PhonemeLanePointerEvent) => void;
  readonly onPointerUp: (event: PhonemeLanePointerEvent) => void;
  readonly onPointerCancel: (event: PhonemeLanePointerEvent) => void;
}

/**
 * Builds a pointer controller that previews directly on the token element and
 * commits exactly once on pointer-up. Pointer cancellation always restores the
 * original interval and never creates an undo entry.
 */
export function createPhonemeTimelinePointerHandlers(options: {
  tokens: readonly PhonemeTimelineToken[];
  durationMs: number;
  onCommit: (
    token: PhonemeTimelineToken,
    timing: PhonemeTimelineDragTiming,
    mode: PhonemeTimelineDragMode,
  ) => boolean;
}): PhonemeTimelinePointerHandlers {
  const formatPercent = (value: number) => `${Number(value.toFixed(6))}%`;

  const restorePreview = (active: PhonemeLaneDragSession) => {
    const { token, element } = active;
    element.style.left = formatPercent((token.startMs / active.durationMs) * 100);
    element.style.width = formatPercent(((token.endMs - token.startMs) / active.durationMs) * 100);
    element.title = `${token.phoneme}: ${Math.round(token.startMs)}–${Math.round(token.endMs)} ms`;
    element.setAttribute(
      'aria-label',
      `${token.phoneme}, ${Math.round(token.startMs)} to ${Math.round(token.endMs)} milliseconds`,
    );
    element.classList.remove('is-dragging');
  };

  const previewAt = (active: PhonemeLaneDragSession, clientX: number, snapEnabled: boolean) => {
    const deltaMs = phonemeTimelinePointerDeltaMs(
      active.startClientX,
      clientX,
      active.trackWidth,
      active.durationMs,
    );
    active.timing = resolvePhonemeTimelineDragTiming({
      token: active.token,
      mode: active.mode,
      deltaMs,
      durationMs: active.durationMs,
      snapEnabled,
    });
    const { startMs, endMs } = active.timing;
    active.element.style.left = formatPercent((startMs / active.durationMs) * 100);
    active.element.style.width = formatPercent(((endMs - startMs) / active.durationMs) * 100);
    active.element.title = `${active.token.phoneme}: ${Math.round(startMs)}–${Math.round(endMs)} ms`;
    active.element.setAttribute(
      'aria-label',
      `${active.token.phoneme}, ${Math.round(startMs)} to ${Math.round(endMs)} milliseconds`,
    );
  };

  const releaseCapture = (event: PhonemeLanePointerEvent) => {
    try {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
    } catch {
      // The browser may already have released capture after cancellation.
    }
  };

  const onPointerDown = (event: PhonemeLanePointerEvent) => {
    if (activePhonemeLaneDrags.has(event.currentTarget) || event.button !== 0 || options.durationMs <= 0) return;
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const element = target.closest<HTMLElement>('[data-phoneme-token-id]');
    if (!element) return;

    const tokenId = element.dataset.phonemeTokenId;
    const token = options.tokens.find((candidate) => candidate.id === tokenId);
    if (!token) return;
    const trackRect = event.currentTarget.getBoundingClientRect();
    if (!Number.isFinite(trackRect.width) || trackRect.width <= 0) return;

    const resizeHandle = target.closest<HTMLElement>('[data-phoneme-resize]');
    const resizeEdge = resizeHandle?.dataset.phonemeResize;
    const mode: PhonemeTimelineDragMode =
      resizeEdge === 'start' || resizeEdge === 'end' ? resizeEdge : 'move';

    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Keep the interaction usable in browsers that do not expose pointer capture.
    }
    element.classList.add('is-dragging');
    activePhonemeLaneDrags.set(event.currentTarget, {
      pointerId: event.pointerId,
      durationMs: options.durationMs,
      onCommit: options.onCommit,
      mode,
      token,
      startClientX: event.clientX,
      trackWidth: trackRect.width,
      element,
      timing: { startMs: token.startMs, endMs: token.endMs },
    });
  };

  const onPointerMove = (event: PhonemeLanePointerEvent) => {
    const active = activePhonemeLaneDrags.get(event.currentTarget) ?? null;
    if (!active || active.pointerId !== event.pointerId) return;
    previewAt(active, event.clientX, !event.altKey);
  };

  const onPointerUp = (event: PhonemeLanePointerEvent) => {
    const active = activePhonemeLaneDrags.get(event.currentTarget) ?? null;
    if (!active || active.pointerId !== event.pointerId) return;
    previewAt(active, event.clientX, !event.altKey);
    activePhonemeLaneDrags.delete(event.currentTarget);
    active.element.classList.remove('is-dragging');
    const changed =
      active.timing.startMs !== active.token.startMs ||
      active.timing.endMs !== active.token.endMs;
    if (changed) {
      const committed = active.onCommit(active.token, active.timing, active.mode);
      if (!committed) restorePreview(active);
    } else {
      restorePreview(active);
    }
    releaseCapture(event);
  };

  const onPointerCancel = (event: PhonemeLanePointerEvent) => {
    const active = activePhonemeLaneDrags.get(event.currentTarget) ?? null;
    if (!active || active.pointerId !== event.pointerId) return;
    activePhonemeLaneDrags.delete(event.currentTarget);
    restorePreview(active);
    releaseCapture(event);
  };

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}
