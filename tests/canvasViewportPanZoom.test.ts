import { describe, expect, it } from 'vitest';
import {
  computePanForViewportZoom,
  normalizeCanvasWheelDelta,
  shouldStartCanvasViewportPan,
} from '../src/engines/canvas/useCanvasViewportPanZoom';

function pointerIntent(
  button: number,
  options: { ctrlKey?: boolean; shiftKey?: boolean; target?: EventTarget | null } = {},
): Pick<PointerEvent, 'button' | 'ctrlKey' | 'shiftKey' | 'target'> {
  return {
    button,
    ctrlKey: options.ctrlKey ?? false,
    shiftKey: options.shiftKey ?? false,
    target: options.target ?? null,
  };
}

describe('Shared Canvas viewport navigation', () => {
  it('keeps the world point under the zoom anchor stationary', () => {
    const oldZoom = 0.8;
    const ratio = 1.5;
    const pan = { x: 24, y: -12 };
    const anchor = { x: 450, y: 260 };
    const nextPan = computePanForViewportZoom(pan, anchor, ratio);

    expect((anchor.x - pan.x) / oldZoom).toBeCloseTo((anchor.x - nextPan.x) / (oldZoom * ratio));
    expect((anchor.y - pan.y) / oldZoom).toBeCloseTo((anchor.y - nextPan.y) / (oldZoom * ratio));
  });

  it('normalizes pixel, line, and page wheel deltas like the Main Canvas', () => {
    expect(normalizeCanvasWheelDelta(4, -8, 0, 700)).toEqual({ x: 2.2, y: -4.4 });
    expect(normalizeCanvasWheelDelta(1, 2, 1, 700)).toEqual({ x: 8.8, y: 17.6 });
    const pageDelta = normalizeCanvasWheelDelta(1, 1, 2, 700);
    expect(pageDelta.x).toBeCloseTo(385);
    expect(pageDelta.y).toBeCloseTo(385);
  });

  it('starts pan with Space+left or middle mouse, but not Alt+left or right mouse', () => {
    expect(shouldStartCanvasViewportPan(pointerIntent(0), true, false)).toBe(true);
    expect(shouldStartCanvasViewportPan(pointerIntent(1), false, false)).toBe(true);
    expect(shouldStartCanvasViewportPan(pointerIntent(0), false, false)).toBe(false);
    expect(shouldStartCanvasViewportPan(pointerIntent(2), true, false)).toBe(false);
    expect(shouldStartCanvasViewportPan(pointerIntent(0), true, true)).toBe(false);
  });

  it('leaves controls interactive and supports the Main Canvas reset gesture', () => {
    const button = {
      closest: (selector: string) => selector.includes('button') ? {} as Element : null,
    } as unknown as Element;
    expect(shouldStartCanvasViewportPan(pointerIntent(0, { target: button }), true, false)).toBe(false);
    expect(shouldStartCanvasViewportPan(pointerIntent(1, { ctrlKey: true, shiftKey: true }), false, false)).toBe(true);
  });
});
