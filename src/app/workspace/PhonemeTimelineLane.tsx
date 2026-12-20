import type { PhonemeTimelineToken } from '../../core/document/types';
import { createPhonemeTimelinePointerHandlers } from './phonemeTimelineInteraction';

interface PhonemeLaneItem {
  readonly token: PhonemeTimelineToken;
  readonly lane: number;
}

/** Places overlapping phoneme intervals on separate compact visual lanes. */
function layoutPhonemeLane(tokens: readonly PhonemeTimelineToken[]): PhonemeLaneItem[] {
  const laneEndTimes: number[] = [];
  return [...tokens]
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id))
    .map((token) => {
      let lane = laneEndTimes.findIndex((endMs) => endMs <= token.startMs);
      if (lane < 0) lane = laneEndTimes.length;
      laneEndTimes[lane] = token.endMs;
      return { token, lane };
    });
}

export interface PhonemeTimelineLaneProps {
  readonly rigId: string;
  readonly rigName: string;
  readonly durationMs: number;
  readonly currentTimeMs: number;
  readonly tokens: readonly PhonemeTimelineToken[];
  readonly onCommit?: (token: PhonemeTimelineToken, timing: { startMs: number; endMs: number }, mode: 'move' | 'start' | 'end') => boolean;
}

export function PhonemeTimelineLane({
  rigId,
  rigName,
  durationMs,
  currentTimeMs,
  tokens,
  onCommit,
}: PhonemeTimelineLaneProps) {
  const duration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 1;
  const layout = layoutPhonemeLane(tokens);
  const laneCount = Math.max(1, Math.min(4, layout.reduce((count, item) => Math.max(count, item.lane + 1), 0)));
  const safeCurrentTime = Number.isFinite(currentTimeMs) ? currentTimeMs : 0;
  const playheadPercent = Math.max(0, Math.min(100, (safeCurrentTime / duration) * 100));
  const playheadTime = Math.max(0, Math.min(duration, safeCurrentTime));
  const crowdedCount = layout.filter((item) => item.lane >= laneCount).length;
  const pointerHandlers = onCommit ? createPhonemeTimelinePointerHandlers({ tokens, durationMs: duration, onCommit }) : null;

  return (
    <div class="sm-phoneme-lane" role="group" aria-label={`Phoneme timing overview for ${rigName}`} data-testid={`sm-phoneme-lane-${rigId}`}>
      <div class="sm-phoneme-lane-ruler">
        <span>0 ms</span>
        <span data-testid={`sm-phoneme-lane-playhead-label-${rigId}`}>Playhead {Math.round(playheadTime)} ms</span>
        <span>{Math.round(duration)} ms</span>
      </div>
      <div
        class="sm-phoneme-lane-track"
        data-testid={`sm-phoneme-lane-track-${rigId}`}
        style={{ height: `${laneCount * 18 + 8}px` }}
        onPointerDown={pointerHandlers?.onPointerDown}
        onPointerMove={pointerHandlers?.onPointerMove}
        onPointerUp={pointerHandlers?.onPointerUp}
        onPointerCancel={pointerHandlers?.onPointerCancel}
        onLostPointerCapture={pointerHandlers?.onPointerCancel}
      >
        <div
          class="sm-phoneme-lane-playhead"
          data-testid={`sm-phoneme-lane-playhead-${rigId}`}
          style={{ left: `${playheadPercent}%` }}
        />
        {layout.map(({ token, lane }) => {
          const left = Math.max(0, Math.min(100, (token.startMs / duration) * 100));
          const end = Math.max(left, Math.min(100, (token.endMs / duration) * 100));
          const width = Math.max(0.75, end - left);
          const visualLane = Math.min(lane, laneCount - 1);
          return (
            <span
              key={token.id}
              class="sm-phoneme-lane-token"
              data-testid={`sm-phoneme-lane-token-${token.id}`}
              data-phoneme-token-id={token.id}
              data-phoneme-symbol={token.phoneme}
              aria-label={`${token.phoneme}, ${Math.round(token.startMs)} to ${Math.round(token.endMs)} milliseconds`}
              title={`${token.phoneme}: ${Math.round(token.startMs)}–${Math.round(token.endMs)} ms`}
              style={{
                left: `${left}%`,
                width: `${width}%`,
                top: `${visualLane * 18 + 4}px`,
              }}
            >
              <span class="sm-phoneme-lane-token-handle is-start" data-phoneme-resize="start" aria-hidden="true" />
              <span class="sm-phoneme-lane-token-label">{token.phoneme}</span>
              <span class="sm-phoneme-lane-token-handle is-end" data-phoneme-resize="end" aria-hidden="true" />
            </span>
          );
        })}
      </div>
      {crowdedCount > 0 && (
        <span class="sm-field-hint">{crowdedCount} densely overlapping intervals share the compact overview; exact times remain editable below.</span>
      )}
    </div>
  );
}

