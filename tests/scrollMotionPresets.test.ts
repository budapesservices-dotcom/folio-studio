import { describe, expect, it } from 'vitest';
import type { AnimationClip, ScrollTriggerConfig } from '../src/core/document/types';
import { createRectNode } from '../src/core/document/factory';
import {
  buildMultiObjectScrollChoreography,
  buildScrollMotionPreset,
} from '../src/engines/animation/scrollMotionPresets';

const trigger: ScrollTriggerConfig = {
  enabled: false,
  axis: 'vertical',
  triggerNodeId: 'image-1',
  start: { triggerEdge: 'start', viewportEdge: 'end' },
  end: { triggerEdge: 'end', viewportEdge: 'start' },
};

function fixture(): { clip: AnimationClip; target: ReturnType<typeof createRectNode> } {
  const target = { ...createRectNode(), id: 'image-1', x: 120, y: 240, scaleX: 1.5, scaleY: 0.8 };
  const clip: AnimationClip = {
    id: 'scroll-choreo',
    name: 'Scroll choreography',
    pageId: 'page-1',
    durationMs: 1000,
    loop: true,
    autoplay: true,
    tracks: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  return { clip, target };
}

describe('Scroll motion presets', () => {
  it('creates a vertical parallax track and enables the existing scroll trigger', () => {
    const { clip, target } = fixture();
    const result = buildScrollMotionPreset(clip, target, trigger, {
      preset: 'parallax',
      direction: 'up',
      distancePx: 180,
      finalScale: 1.25,
      holdPercent: 55,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.movementProperty).toBe('y');
    expect(result.destination).toBe(60);
    expect(result.holdAtMs).toBeNull();
    expect(result.clip.scrollTrigger?.enabled).toBe(true);
    expect(result.clip.autoplay).toBe(false);
    expect(result.clip.loop).toBe(false);
    expect(result.clip.tracks).toHaveLength(1);
    expect(result.clip.tracks[0].keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 240],
      [1000, 60],
    ]);
  });

  it('moves, holds position, then scales during the final segment of the same scroll clip', () => {
    const { clip, target } = fixture();
    const result = buildScrollMotionPreset(clip, target, trigger, {
      preset: 'move-hold-zoom',
      direction: 'left',
      distancePx: 220,
      finalScale: 1.4,
      holdPercent: 60,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.movementProperty).toBe('x');
    expect(result.destination).toBe(-100);
    expect(result.holdAtMs).toBe(600);
    expect(result.clip.tracks).toHaveLength(2);
    expect(result.clip.tracks[0].keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 120],
      [600, -100],
      [1000, -100],
    ]);
    expect(result.clip.tracks[1].property).toBe('scale');
    expect(result.clip.tracks[1].keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 1],
      [600, 1],
      [1000, 1.4],
    ]);
  });

  it('preserves other target tracks and refuses to overwrite a conflicting property track', () => {
    const { clip, target } = fixture();
    clip.tracks.push({
      id: 'existing-opacity',
      targetNodeId: target.id,
      property: 'opacity',
      keyframes: [
        { id: 'opacity-0', timeMs: 0, value: 1, easing: 'linear' },
        { id: 'opacity-1', timeMs: 1000, value: 0.5, easing: 'linear' },
      ],
    });
    const result = buildScrollMotionPreset(clip, target, trigger, {
      preset: 'move-hold-zoom',
      direction: 'down',
      distancePx: 100,
      finalScale: 1.2,
      holdPercent: 55,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.clip.tracks).toHaveLength(3);

    clip.tracks.push({
      id: 'existing-y',
      targetNodeId: target.id,
      property: 'y',
      keyframes: [
        { id: 'y-0', timeMs: 0, value: 240, easing: 'linear' },
        { id: 'y-1', timeMs: 1000, value: 300, easing: 'linear' },
      ],
    });
    const conflict = buildScrollMotionPreset(clip, target, trigger, {
      preset: 'parallax',
      direction: 'down',
      distancePx: 100,
      finalScale: 1.2,
      holdPercent: 55,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.reason).toContain('track y');
  });

  it('rejects invalid ranges and hidden/off-canvas targets', () => {
    const { clip, target } = fixture();
    const invalidDistance = buildScrollMotionPreset(clip, target, trigger, {
      preset: 'parallax',
      direction: 'up',
      distancePx: 0,
      finalScale: 1.25,
      holdPercent: 55,
    });
    expect(invalidDistance.ok).toBe(false);

    const hidden = { ...target, visible: false };
    const hiddenResult = buildScrollMotionPreset(clip, hidden, trigger, {
      preset: 'parallax',
      direction: 'up',
      distancePx: 100,
      finalScale: 1.25,
      holdPercent: 55,
    });
    expect(hiddenResult.ok).toBe(false);
  });
  it('creates ordered native move, hold, zoom and fade tracks for multiple selected objects', () => {
    const { clip } = fixture();
    const first = { ...createRectNode(), id: 'first', x: 10, y: 20, opacity: 0.8 };
    const second = { ...createRectNode(), id: 'second', x: 40, y: 60, opacity: 1 };
    const third = { ...createRectNode(), id: 'third', x: 80, y: 100, opacity: 0.6 };
    const result = buildMultiObjectScrollChoreography(
      clip,
      [first, second, third],
      ['first', 'second', 'third'],
      trigger,
      {
        direction: 'up',
        distancePx: 120,
        staggerPercent: 5,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.4,
        finalOpacity: 0,
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.targetNodeIds).toEqual(['first', 'second', 'third']);
    expect(result.trackCount).toBe(9);
    expect(result.lastEndPercent).toBe(75);
    expect(result.clip.scrollTrigger?.enabled).toBe(true);
    expect(result.clip.autoplay).toBe(false);
    expect(result.clip.loop).toBe(false);

    const trackFor = (nodeId: string, property: string) =>
      result.clip.tracks.find((track) => track.targetNodeId === nodeId && track.property === property);
    expect(trackFor('first', 'y')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 20], [200, -100], [650, -100], [1000, -100],
    ]);
    expect(trackFor('second', 'y')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 60], [50, 60], [250, -60], [700, -60], [1000, -60],
    ]);
    expect(trackFor('first', 'scale')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 1], [300, 1], [500, 1.4], [1000, 1.4],
    ]);
    expect(trackFor('first', 'opacity')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 0.8], [500, 0.8], [650, 0], [1000, 0],
    ]);
  });

  it('applies per-object delay, phase durations and native easing independently', () => {
    const { clip } = fixture();
    const first = { ...createRectNode(), id: 'first', y: 20, opacity: 0.8 };
    const second = { ...createRectNode(), id: 'second', y: 60, opacity: 1 };
    const result = buildMultiObjectScrollChoreography(
      clip,
      [first, second],
      ['first', 'second'],
      trigger,
      {
        direction: 'up',
        distancePx: 120,
        staggerPercent: 5,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.4,
        finalOpacity: 0,
        perObject: {
          second: {
            delayPercent: 10,
            moveDurationPercent: 30,
            holdDurationPercent: 5,
            zoomDurationPercent: 10,
            fadeDurationPercent: 10,
            moveEasing: 'ease-out',
            zoomEasing: 'spring-gentle',
            fadeEasing: 'bounce-out',
          },
        },
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lastEndPercent).toBe(65);

    const trackFor = (nodeId: string, property: string) =>
      result.clip.tracks.find((track) => track.targetNodeId === nodeId && track.property === property);
    const secondMove = trackFor('second', 'y');
    const secondScale = trackFor('second', 'scale');
    const secondOpacity = trackFor('second', 'opacity');
    expect(secondMove?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 60], [100, 60], [400, -60], [650, -60], [1000, -60],
    ]);
    expect(secondMove?.keyframes.find((frame) => frame.timeMs === 400)?.easing).toBe('ease-out');
    expect(secondScale?.keyframes.find((frame) => frame.timeMs === 550)?.easing).toBe('spring-gentle');
    expect(secondOpacity?.keyframes.find((frame) => frame.timeMs === 650)?.easing).toBe('bounce-out');
    expect(trackFor('first', 'y')?.keyframes.find((frame) => frame.timeMs === 200)?.easing).toBe('linear');
  });

  it('supports independently placed phase starts while preserving each native phase duration', () => {
    const { clip } = fixture();
    const first = { ...createRectNode(), id: 'first', y: 20, opacity: 0.8 };
    const second = { ...createRectNode(), id: 'second', y: 60, opacity: 1 };
    const result = buildMultiObjectScrollChoreography(
      clip,
      [first, second],
      ['first', 'second'],
      trigger,
      {
        direction: 'up',
        distancePx: 120,
        staggerPercent: 0,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.4,
        finalOpacity: 0,
        perObject: {
          first: {
            phaseStartPercent: { move: 5, hold: 35, zoom: 55, fade: 80 },
          },
        },
      },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.lastEndPercent).toBe(95);
    const trackFor = (nodeId: string, property: string) =>
      result.clip.tracks.find((track) => track.targetNodeId === nodeId && track.property === property);
    expect(trackFor('first', 'y')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 20], [50, 20], [250, -100], [950, -100], [1000, -100],
    ]);
    expect(trackFor('first', 'scale')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 1], [550, 1], [750, 1.4], [1000, 1.4],
    ]);
    expect(trackFor('first', 'opacity')?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 0.8], [800, 0.8], [950, 0], [1000, 0],
    ]);
  });

  it('rejects explicit phase starts that overlap the previous phase', () => {
    const { clip } = fixture();
    const first = { ...createRectNode(), id: 'first' };
    const second = { ...createRectNode(), id: 'second' };
    const result = buildMultiObjectScrollChoreography(
      clip,
      [first, second],
      ['first', 'second'],
      trigger,
      {
        direction: 'right',
        distancePx: 100,
        staggerPercent: 0,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.2,
        finalOpacity: 0,
        perObject: {
          first: { phaseStartPercent: { hold: 15 } },
        },
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('bertumpuk dengan Move');
    expect(clip.tracks).toHaveLength(0);
  });

  it('rejects an individual object schedule that exceeds the clip range', () => {
    const { clip } = fixture();
    const first = { ...createRectNode(), id: 'first' };
    const second = { ...createRectNode(), id: 'second' };
    const result = buildMultiObjectScrollChoreography(
      clip,
      [first, second],
      ['first', 'second'],
      trigger,
      {
        direction: 'right',
        distancePx: 100,
        staggerPercent: 0,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.2,
        finalOpacity: 0,
        perObject: {
          second: {
            delayPercent: 70,
            moveDurationPercent: 30,
          },
        },
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('second');
    expect(clip.tracks).toHaveLength(0);
  });

  it('rejects overflowing phase schedules and preserves the input clip', () => {
    const { clip } = fixture();
    const first = { ...createRectNode(), id: 'first' };
    const second = { ...createRectNode(), id: 'second' };
    const result = buildMultiObjectScrollChoreography(
      clip,
      [first, second],
      ['first', 'second'],
      trigger,
      {
        direction: 'right',
        distancePx: 100,
        staggerPercent: 20,
        moveDurationPercent: 40,
        holdDurationPercent: 20,
        zoomDurationPercent: 20,
        fadeDurationPercent: 20,
        finalScale: 1.2,
        finalOpacity: 0,
      },
    );
    expect(result.ok).toBe(false);
    expect(clip.tracks).toHaveLength(0);
  });

  it('rejects parent-child selections and any existing conflicting target property', () => {
    const { clip } = fixture();
    const parent = { ...createRectNode(), id: 'parent' };
    const child = { ...createRectNode(), id: 'child', parentId: 'parent' };
    const sibling = { ...createRectNode(), id: 'sibling' };
    const nested = buildMultiObjectScrollChoreography(
      clip,
      [parent, child, sibling],
      ['parent', 'child'],
      trigger,
      {
        direction: 'down',
        distancePx: 100,
        staggerPercent: 0,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.3,
        finalOpacity: 0,
      },
    );
    expect(nested.ok).toBe(false);
    if (!nested.ok) expect(nested.reason).toContain('parent dan child');

    clip.tracks.push({
      id: 'existing-opacity',
      targetNodeId: sibling.id,
      property: 'opacity',
      keyframes: [
        { id: 'opacity-0', timeMs: 0, value: 1, easing: 'linear' },
        { id: 'opacity-1', timeMs: 1000, value: 0, easing: 'linear' },
      ],
    });
    const conflict = buildMultiObjectScrollChoreography(
      clip,
      [parent, sibling],
      ['parent', 'sibling'],
      trigger,
      {
        direction: 'down',
        distancePx: 100,
        staggerPercent: 0,
        moveDurationPercent: 20,
        holdDurationPercent: 10,
        zoomDurationPercent: 20,
        fadeDurationPercent: 15,
        finalScale: 1.3,
        finalOpacity: 0,
      },
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.reason).toContain('track opacity');
  });

});
