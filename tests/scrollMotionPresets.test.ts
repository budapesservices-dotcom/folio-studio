import { describe, expect, it } from 'vitest';
import type { AnimationClip, ScrollTriggerConfig } from '../src/core/document/types';
import { createRectNode } from '../src/core/document/factory';
import { buildScrollMotionPreset } from '../src/engines/animation/scrollMotionPresets';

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
});
