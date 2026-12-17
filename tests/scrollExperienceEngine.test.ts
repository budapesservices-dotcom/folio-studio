import { describe, expect, it } from 'vitest';
import type { AnimationClip, ScrollTriggerConfig } from '../src/core/document/types';
import { isAnimationClip, isScrollTriggerConfig } from '../src/core/document/validation';
import { validateScrollPinTargets } from '../src/core/document/validation/scroll';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import {
  evaluateScrollDrivenClipAtScroll,
  evaluateScrollPinAtScroll,
  evaluateScrollTrigger,
  resolveScrollTriggerRange,
} from '../src/engines/animation/scroll';

const elementTrigger: ScrollTriggerConfig = {
  enabled: true,
  axis: 'vertical',
  triggerNodeId: 'section-1',
  start: { triggerEdge: 'start', viewportEdge: 'end' },
  end: { triggerEdge: 'end', viewportEdge: 'start' },
};
const elementGeometry = {
  scrollOffset: 800,
  viewportSize: 600,
  contentSize: 3000,
  triggerBounds: { start: 800, size: 600 },
};

function makeClip(overrides: Partial<AnimationClip> = {}): AnimationClip {
  return {
    id: 'clip-scroll-1',
    name: 'Scroll scene',
    pageId: 'page-1',
    durationMs: 1000,
    loop: false,
    autoplay: false,
    tracks: [{
      id: 'track-1',
      targetNodeId: 'image-1',
      property: 'x',
      keyframes: [
        { id: 'key-1', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'key-2', timeMs: 1000, value: 400, easing: 'linear' },
      ],
    }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('FOLIO Scroll Experience Engine', () => {
  it('derives absolute start/end offsets from trigger and viewport edge alignment', () => {
    expect(resolveScrollTriggerRange(elementTrigger, elementGeometry)).toEqual({
      status: 'ready',
      startScroll: 200,
      endScroll: 1400,
    });
  });

  it('maps scroll position to clamped progress and clip-local timeline time', () => {
    const start = evaluateScrollTrigger(elementTrigger, 1200, { ...elementGeometry, scrollOffset: 200 });
    const middle = evaluateScrollTrigger(elementTrigger, 1200, elementGeometry);
    const end = evaluateScrollTrigger(elementTrigger, 1200, { ...elementGeometry, scrollOffset: 1400 });
    const after = evaluateScrollTrigger(elementTrigger, 1200, { ...elementGeometry, scrollOffset: 1800 });

    expect(start.progress).toBe(0);
    expect(start.timeMs).toBe(0);
    expect(middle.progress).toBeCloseTo(0.5);
    expect(middle.timeMs).toBeCloseTo(600);
    expect(end.progress).toBe(1);
    expect(end.timeMs).toBe(1200);
    expect(after.rawProgress).toBeCloseTo(1.3333333);
    expect(after.progress).toBe(1);
    expect(after.isAfter).toBe(true);
  });

  it('pins between the configured start and end and releases in both directions', () => {
    const pinConfig: ScrollTriggerConfig = {
      ...elementTrigger,
      start: { triggerEdge: 'start', viewportEdge: 'start' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
      pin: { enabled: true, targetNodeId: 'section-1', topPx: 24, releaseSpacing: true },
    };
    const before = evaluateScrollPinAtScroll(pinConfig, { ...elementGeometry, scrollOffset: 799 });
    const active = evaluateScrollPinAtScroll(pinConfig, { ...elementGeometry, scrollOffset: 1000 });
    const after = evaluateScrollPinAtScroll(pinConfig, { ...elementGeometry, scrollOffset: 1401 });

    expect(before.status).toBe('before');
    expect(active.status).toBe('pinned');
    expect(active.isPinned).toBe(true);
    expect(active.topPx).toBe(24);
    expect(active.releaseDistancePx).toBe(600);
    expect(active.releaseSpacing).toBe(true);
    expect(after.status).toBe('after');
  });

  it('keeps ordinary horizontal and reverse scroll ranges valid while rejecting pinning them', () => {
    const horizontal: ScrollTriggerConfig = {
      ...elementTrigger,
      axis: 'horizontal',
      pin: { enabled: true, targetNodeId: 'section-1' },
    };
    const reversed: ScrollTriggerConfig = {
      ...elementTrigger,
      start: { triggerEdge: 'end', viewportEdge: 'start' },
      end: { triggerEdge: 'start', viewportEdge: 'end' },
      pin: { enabled: true, targetNodeId: 'section-1' },
    };
    expect(evaluateScrollPinAtScroll(horizontal, elementGeometry).status).toBe('invalid-axis');
    expect(evaluateScrollPinAtScroll(reversed, elementGeometry).status).toBe('invalid-range');
    expect(evaluateScrollTrigger(reversed, 1000, elementGeometry).status).toBe('ready');
  });

  it('uses the same geometry contract for horizontal scroll containers', () => {
    const horizontal: ScrollTriggerConfig = {
      ...elementTrigger,
      axis: 'horizontal',
    };
    const result = evaluateScrollTrigger(horizontal, 1000, {
      scrollOffset: 500,
      viewportSize: 400,
      contentSize: 2000,
      triggerBounds: { start: 400, size: 600 },
    });
    expect(result.startScroll).toBe(0);
    expect(result.endScroll).toBe(1000);
    expect(result.progress).toBe(0.5);
  });

  it('supports intentionally reversed scroll ranges', () => {
    const reversed: ScrollTriggerConfig = {
      ...elementTrigger,
      start: { triggerEdge: 'end', viewportEdge: 'start' },
      end: { triggerEdge: 'start', viewportEdge: 'end' },
    };
    const result = evaluateScrollTrigger(reversed, 1000, {
      ...elementGeometry,
      scrollOffset: 800,
    });
    expect(result.status).toBe('ready');
    expect(result.startScroll).toBe(1400);
    expect(result.endScroll).toBe(200);
    expect(result.progress).toBeCloseTo(0.5);
    expect(result.isActive).toBe(true);
  });

  it('uses the entire page content when no trigger node is configured', () => {
    const pageTrigger: ScrollTriggerConfig = {
      enabled: true,
      axis: 'vertical',
      start: { triggerEdge: 'start', viewportEdge: 'end' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
    };
    const result = evaluateScrollTrigger(pageTrigger, 1000, {
      scrollOffset: 1000,
      viewportSize: 600,
      contentSize: 2600,
    });
    expect(result.startScroll).toBe(-600);
    expect(result.endScroll).toBe(2600);
    expect(result.progress).toBeCloseTo(0.5);
  });

  it('reports missing trigger measurements instead of guessing', () => {
    const result = evaluateScrollTrigger(elementTrigger, 1000, {
      scrollOffset: 200,
      viewportSize: 600,
      contentSize: 3000,
    });
    expect(result.status).toBe('missing-trigger');
    expect(result.ready).toBe(false);
    expect(result.timeMs).toBe(0);
  });

  it('rejects degenerate ranges and invalid geometry without producing NaN', () => {
    const zeroRange: ScrollTriggerConfig = {
      ...elementTrigger,
      start: { triggerEdge: 'center', viewportEdge: 'center' },
      end: { triggerEdge: 'center', viewportEdge: 'center' },
    };
    const result = evaluateScrollTrigger(zeroRange, 1000, elementGeometry);
    const invalid = evaluateScrollTrigger(elementTrigger, 1000, {
      scrollOffset: Number.NaN,
      viewportSize: 600,
      contentSize: 3000,
      triggerBounds: { start: 800, size: 600 },
    });
    expect(result.status).toBe('invalid-range');
    expect(invalid.status).toBe('invalid-geometry');
    expect(Number.isFinite(invalid.progress)).toBe(true);
    expect(Number.isFinite(invalid.timeMs)).toBe(true);
  });

  it('samples the existing AnimationClip using the native keyframe evaluator', () => {
    const result = evaluateScrollDrivenClipAtScroll(makeClip({ scrollTrigger: elementTrigger }), elementGeometry);
    expect(result.status).toBe('ready');
    expect(result.progress).toBeCloseTo(0.5);
    expect(result.timeMs).toBeCloseTo(500);
    expect(result.poses['image-1']?.x).toBeCloseTo(200);
  });

  it('does not sample disabled or non-scroll-driven clips', () => {
    const disabled = makeClip({ scrollTrigger: { ...elementTrigger, enabled: false } });
    expect(evaluateScrollDrivenClipAtScroll(disabled, elementGeometry).ready).toBe(false);
    expect(evaluateScrollDrivenClipAtScroll(makeClip(), elementGeometry).status).toBe('disabled');
  });

  it('validates persisted scroll triggers and retains compatibility with legacy clips', () => {
    const legacyClip = makeClip();
    const scrollClip = makeClip({ scrollTrigger: elementTrigger });
    const malformed = { ...elementTrigger, axis: 'diagonal' };
    expect(isAnimationClip(legacyClip)).toBe(true);
    expect(isAnimationClip(scrollClip)).toBe(true);
    expect(isScrollTriggerConfig(elementTrigger)).toBe(true);
    expect(isScrollTriggerConfig({ ...elementTrigger, scrollContainerNodeId: 'nested-frame' })).toBe(true);
    expect(isScrollTriggerConfig({ ...elementTrigger, scrollContainerNodeId: '' })).toBe(false);
    expect(isScrollTriggerConfig({
      ...elementTrigger,
      scrollContainerNodeId: 'nested-frame',
      pin: { enabled: true, targetNodeId: 'section-1' },
    })).toBe(false);
    expect(isScrollTriggerConfig({
      ...elementTrigger,
      pin: { enabled: true, targetNodeId: 'section-1' },
    })).toBe(true);
    expect(isScrollTriggerConfig({
      ...elementTrigger,
      pin: { enabled: true, scope: 'element', targetNodeId: 'image-1', releaseSpacing: false },
    })).toBe(true);
    expect(isScrollTriggerConfig({
      ...elementTrigger,
      pin: { enabled: true, scope: 'viewport', targetNodeId: 'image-1' },
    })).toBe(false);
    expect(isScrollTriggerConfig({
      ...elementTrigger,
      axis: 'horizontal',
      pin: { enabled: true, targetNodeId: 'section-1' },
    })).toBe(false);
    expect(isScrollTriggerConfig(malformed)).toBe(false);
    expect(isAnimationClip({ ...scrollClip, scrollTrigger: malformed })).toBe(false);
  });
  it('validates nested Frame scrollers and requires trigger descendants', () => {
    const container = {
      ...createFrameNode(0, 0, 600, 400),
      id: 'nested-scroll-frame',
      layout: {
        mode: 'none' as const,
        direction: 'column' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        overflow: 'scroll-y' as const,
      },
    };
    const section = { ...createFrameNode(0, 500, 600, 240), id: 'nested-scroll-section', parentId: container.id };
    const child = { ...createRectNode(), id: 'nested-scroll-child', parentId: section.id };
    const nestedClip = makeClip({
      scrollTrigger: {
        ...elementTrigger,
        triggerNodeId: child.id,
        scrollContainerNodeId: container.id,
      },
    });
    expect(validateScrollPinTargets([nestedClip], [container, section, child], 'on the active page')).toBeNull();
    expect(validateScrollPinTargets([nestedClip], [container, child], 'on the active page')).toContain('trigger must be inside');
    expect(validateScrollPinTargets([nestedClip], [{ ...container, visible: false }, section, child], 'on the active page'))
      .toContain('visible Frame');
    expect(validateScrollPinTargets(
      [nestedClip],
      [{ ...container, layout: { ...container.layout, overflow: 'scroll-x' } }, section, child],
      'on the active page',
    )).toContain('must enable vertical scrolling');
  });

  it('validates nested visible Canvas objects as individual pin targets', () => {
    const section = { ...createFrameNode(0, 800, 900, 600), id: 'pin-section' };
    const target = { ...createRectNode(), id: 'pin-object', parentId: section.id };
    const clip = makeClip({
      scrollTrigger: {
        ...elementTrigger,
        pin: { enabled: true, scope: 'element', targetNodeId: target.id },
      },
    });
    expect(validateScrollPinTargets([clip], [section, target], 'on the active page')).toBeNull();

    const hiddenTarget = { ...target, visible: false };
    expect(validateScrollPinTargets([clip], [section, hiddenTarget], 'on the active page'))
      .toContain('visible Canvas node');
  });

});
