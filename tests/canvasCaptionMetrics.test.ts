import { describe, expect, it } from 'vitest';
import {
  getCanvasArtboardCaptionStyle,
  getCanvasContainerCaptionMetrics,
} from '../src/engines/canvas/canvasCaptionMetrics';

describe('Canvas caption sizing and anchoring', () => {
  it('scales frame, section, and component captions down with smaller owner bounds', () => {
    const baseline = getCanvasContainerCaptionMetrics(320, 180, 12);
    const halfSize = getCanvasContainerCaptionMetrics(160, 90, 12);
    const small = getCanvasContainerCaptionMetrics(64, 48, 10);

    expect(baseline.fontSize).toBe(11);
    expect(halfSize.scale).toBeCloseTo(0.5);
    expect(halfSize.fontSize).toBeCloseTo(5.5);
    expect(small.fontSize).toBeLessThan(halfSize.fontSize);
    expect(small.fontSize).toBeGreaterThan(0);
  });

  it('reduces long captions to fit the available width before applying the minimum scale', () => {
    const short = getCanvasContainerCaptionMetrics(80, 180, 5);
    const long = getCanvasContainerCaptionMetrics(80, 180, 30);
    expect(long.scale).toBeLessThan(short.scale);
    expect(long.fontSize).toBeLessThan(short.fontSize);
  });

  it('scales artboard caption typography and pasteboard offset with the rendered SVG', () => {
    const full = getCanvasArtboardCaptionStyle(1, 0);
    const half = getCanvasArtboardCaptionStyle(2, 40);
    expect(full).toEqual({
      transform: 'translateX(0px)', fontSize: '11px', lineHeight: '12px',
      letterSpacing: '0.3px', marginBottom: '9px',
    });
    expect(half).toEqual({
      transform: 'translateX(20px)', fontSize: '5.5px', lineHeight: '6px',
      letterSpacing: '0.15px', marginBottom: '4.5px',
    });
  });

  it('falls back safely for non-finite document and viewport metrics', () => {
    expect(getCanvasContainerCaptionMetrics(Number.NaN, Infinity, 4).fontSize).toBeGreaterThan(0);
    expect(getCanvasArtboardCaptionStyle(Number.NaN, Number.NaN).transform).toBe('translateX(0px)');
  });
});
