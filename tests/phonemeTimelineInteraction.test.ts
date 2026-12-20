import { describe, expect, it } from 'vitest';
import {
  phonemeTimelinePointerDeltaMs,
  resolvePhonemeTimelineDragTiming,
} from '../src/app/workspace/phonemeTimelineInteraction';

const token = { startMs: 100, endMs: 240 };

describe('phoneme timeline pointer interaction', () => {
  it('moves an interval as one unit and snaps its start to the timeline grid', () => {
    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'move',
      deltaMs: 16,
      durationMs: 1000,
    })).toEqual({ startMs: 120, endMs: 260 });
  });

  it('preserves interval length and clamps moves to both clip boundaries', () => {
    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'move',
      deltaMs: -500,
      durationMs: 1000,
    })).toEqual({ startMs: 0, endMs: 140 });

    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'move',
      deltaMs: 900,
      durationMs: 1000,
    })).toEqual({ startMs: 860, endMs: 1000 });
  });

  it('resizes the start edge without moving the end edge or crossing it', () => {
    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'start',
      deltaMs: 24,
      durationMs: 1000,
    })).toEqual({ startMs: 120, endMs: 240 });

    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'start',
      deltaMs: 500,
      durationMs: 1000,
    })).toEqual({ startMs: 239, endMs: 240 });
  });

  it('resizes the end edge without moving the start edge or exceeding the clip', () => {
    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'end',
      deltaMs: 36,
      durationMs: 1000,
    })).toEqual({ startMs: 100, endMs: 280 });

    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'end',
      deltaMs: 900,
      durationMs: 1000,
    })).toEqual({ startMs: 100, endMs: 1000 });
  });

  it('allows precision mode when snapping is disabled', () => {
    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'move',
      deltaMs: 16.25,
      durationMs: 1000,
      snapEnabled: false,
    })).toEqual({ startMs: 116.25, endMs: 256.25 });
  });

  it('rejects invalid timing inputs without corrupting the original interval', () => {
    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'move',
      deltaMs: Number.NaN,
      durationMs: 1000,
    })).toEqual(token);

    expect(resolvePhonemeTimelineDragTiming({
      token,
      mode: 'move',
      deltaMs: 20,
      durationMs: 200,
    })).toEqual({ startMs: 120, endMs: 260 });

    expect(resolvePhonemeTimelineDragTiming({
      token: { startMs: 100, endMs: 240 },
      mode: 'move',
      deltaMs: 20,
      durationMs: 0,
    })).toEqual(token);
  });

  it('converts pointer travel proportionally to milliseconds and guards invalid widths', () => {
    expect(phonemeTimelinePointerDeltaMs(100, 150, 500, 2000)).toBe(200);
    expect(phonemeTimelinePointerDeltaMs(100, 150, 0, 2000)).toBe(0);
  });
});
