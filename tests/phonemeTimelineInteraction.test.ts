import { describe, expect, it, vi } from 'vitest';
import {
  createPhonemeTimelinePointerHandlers,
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
    })).toEqual(token);

    expect(resolvePhonemeTimelineDragTiming({
      token: { startMs: 100, endMs: 240 },
      mode: 'move',
      deltaMs: 20,
      durationMs: 0,
    })).toEqual(token);
  });

  it('previews pointer movement but commits one command only when the pointer is released', () => {
    const tokenData = { id: 'phoneme-aa', phoneme: 'AA' as const, startMs: 100, endMs: 240 };
    const classNames = new Set<string>();
    const element = {
      dataset: { phonemeTokenId: tokenData.id, phonemeSymbol: tokenData.phoneme },
      style: { left: '10%', width: '14%' },
      title: 'AA: 100–240 ms',
      classList: {
        add: (name: string) => classNames.add(name),
        remove: (name: string) => classNames.delete(name),
      },
      setAttribute: vi.fn(),
    };
    const target = {
      closest: (selector: string) => selector === '[data-phoneme-token-id]' ? element : null,
    };
    const track = {
      getBoundingClientRect: () => ({ width: 1000 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => true),
      releasePointerCapture: vi.fn(),
    };
    const onCommit = vi.fn(() => true);
    const handlers = createPhonemeTimelinePointerHandlers({
      tokens: [tokenData],
      durationMs: 1000,
      onCommit,
    });
    const event = (clientX: number) => ({
      currentTarget: track,
      target,
      clientX,
      pointerId: 7,
      button: 0,
      altKey: false,
      preventDefault: vi.fn(),
    });

    handlers.onPointerDown(event(100) as never);
    handlers.onPointerMove(event(116) as never);
    expect(element.style.left).toBe('12%');
    expect(element.style.width).toBe('14%');
    expect(onCommit).not.toHaveBeenCalled();

    // A live-playhead update may replace the component handlers mid-gesture.
    const rerenderedCommit = vi.fn(() => true);
    const rerenderedHandlers = createPhonemeTimelinePointerHandlers({
      tokens: [tokenData],
      durationMs: 1000,
      onCommit: rerenderedCommit,
    });
    rerenderedHandlers.onPointerUp(event(116) as never);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(rerenderedCommit).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledWith(
      tokenData,
      { startMs: 120, endMs: 260 },
      'move',
    );
    expect(track.setPointerCapture).toHaveBeenCalledWith(7);
    expect(track.releasePointerCapture).toHaveBeenCalledWith(7);
    expect(classNames.has('is-dragging')).toBe(false);
  });

  it('uses edge handles for resize and restores the original preview on pointer cancellation', () => {
    const tokenData = { id: 'phoneme-aa', phoneme: 'AA' as const, startMs: 100, endMs: 240 };
    const element = {
      dataset: { phonemeTokenId: tokenData.id, phonemeSymbol: tokenData.phoneme },
      style: { left: '10%', width: '14%' },
      title: 'AA: 100–240 ms',
      classList: { add: vi.fn(), remove: vi.fn() },
      setAttribute: vi.fn(),
    };
    const handle = { dataset: { phonemeResize: 'start' } };
    const target = {
      closest: (selector: string) => {
        if (selector === '[data-phoneme-token-id]') return element;
        if (selector === '[data-phoneme-resize]') return handle;
        return null;
      },
    };
    const track = {
      getBoundingClientRect: () => ({ width: 1000 }),
      setPointerCapture: vi.fn(),
      hasPointerCapture: vi.fn(() => true),
      releasePointerCapture: vi.fn(),
    };
    const onCommit = vi.fn(() => true);
    const handlers = createPhonemeTimelinePointerHandlers({
      tokens: [tokenData],
      durationMs: 1000,
      onCommit,
    });
    const event = (clientX: number) => ({
      currentTarget: track,
      target,
      clientX,
      pointerId: 9,
      button: 0,
      altKey: false,
      preventDefault: vi.fn(),
    });

    handlers.onPointerDown(event(100) as never);
    handlers.onPointerMove(event(124) as never);
    expect(element.style.left).toBe('12%');
    expect(element.style.width).toBe('12%');
    handlers.onPointerCancel(event(124) as never);
    expect(element.style.left).toBe('10%');
    expect(element.style.width).toBe('14%');
    expect(onCommit).not.toHaveBeenCalled();
    expect(track.releasePointerCapture).toHaveBeenCalledWith(9);
  });

  it('converts pointer travel proportionally to milliseconds and guards invalid widths', () => {
    expect(phonemeTimelinePointerDeltaMs(100, 150, 500, 2000)).toBe(200);
    expect(phonemeTimelinePointerDeltaMs(100, 150, 0, 2000)).toBe(0);
  });
});
