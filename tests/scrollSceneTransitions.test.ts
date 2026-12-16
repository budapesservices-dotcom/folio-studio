import { describe, expect, it } from 'vitest';
import { createFrameNode } from '../src/core/document/factory';
import type { AnimationClip, DesignNode } from '../src/core/document/types';
import { evaluateScrollDrivenClipAtScroll } from '../src/engines/animation/scroll';
import { isScrollTriggerConfig } from '../src/core/document/validation';
import {
  buildHorizontalSceneTransitionClip,
  readHorizontalSceneTransitionOptions,
  resolveHorizontalSceneSchedule,
} from '../src/engines/animation/scrollSceneTransitions';

function fixture(): { clip: AnimationClip; nodes: DesignNode[] } {
  const viewport = { ...createFrameNode(0, 0, 800, 600), id: 'viewport' };
  const rail = { ...createFrameNode(0, 0, 2400, 600), id: 'rail', parentId: viewport.id };
  const sceneA = { ...createFrameNode(0, 0, 800, 600), id: 'scene-a', parentId: rail.id };
  const sceneB = { ...createFrameNode(800, 0, 800, 600), id: 'scene-b', parentId: rail.id };
  const sceneC = { ...createFrameNode(1600, 0, 800, 600), id: 'scene-c', parentId: rail.id };
  const clip: AnimationClip = {
    id: 'scene-transition-clip',
    name: 'Scene Transition',
    pageId: 'page-1',
    durationMs: 1200,
    loop: true,
    autoplay: true,
    tracks: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  return { clip, nodes: [viewport, rail, sceneA, sceneB, sceneC] };
}

describe('Scroll Scene Transition builder', () => {
  it('builds a linear horizontal rail track driven by pinned vertical scrolling', () => {
    const { clip, nodes } = fixture();
    const result = buildHorizontalSceneTransitionClip(clip, nodes, 'rail');

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.viewportNodeId).toBe('viewport');
    expect(result.sceneCount).toBe(3);
    expect(result.travelDistancePx).toBe(1600);
    expect(isScrollTriggerConfig(result.clip.scrollTrigger)).toBe(true);
    expect(result.clip.autoplay).toBe(false);
    expect(result.clip.loop).toBe(false);
    expect(result.clip.scrollTrigger).toMatchObject({
      enabled: true,
      axis: 'vertical',
      triggerNodeId: 'viewport',
      start: { triggerEdge: 'start', viewportEdge: 'start' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
      pin: { enabled: true, targetNodeId: 'viewport', releaseSpacing: true },
      sceneTransition: { type: 'horizontal-rail', railNodeId: 'rail' },
    });

    const railTrack = result.clip.tracks.find((track) => track.targetNodeId === 'rail' && track.property === 'x');
    expect(railTrack?.keyframes.map((keyframe) => [keyframe.timeMs, keyframe.value])).toEqual([
      [0, 0],
      [1200, -1600],
    ]);

    const middle = evaluateScrollDrivenClipAtScroll(result.clip, {
      scrollOffset: 900,
      viewportSize: 600,
      contentSize: 4000,
      triggerBounds: { start: 100, size: 600 },
      sceneTransitionTravelPx: 1600,
    });
    expect(middle.progress).toBeCloseTo(0.5);
    expect(middle.poses.rail?.x).toBeCloseTo(-800);
  });

  it('resolves scene dwell automatically and keeps each incoming transition independently eased', () => {
    const result = resolveHorizontalSceneSchedule(
      ['scene-a', 'scene-b', 'scene-c'],
      {
        travelPercent: 20,
        perScene: {
          'scene-a': { dwellPercent: 15 },
          'scene-c': { dwellPercent: 25, enterEasing: 'ease-out' },
        },
      },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.totalTravelPercent).toBe(40);
    expect(result.totalDwellPercent).toBe(60);
    expect(result.scenes.map((scene) => [
      scene.enterStartPercent,
      scene.enterEndPercent,
      scene.dwellStartPercent,
      scene.dwellEndPercent,
      scene.dwellPercent,
    ])).toEqual([
      [0, 0, 0, 15, 15],
      [15, 35, 35, 55, 20],
      [55, 75, 75, 100, 25],
    ]);
    expect(result.scenes[2].enterEasing).toBe('ease-out');
  });

  it('builds native rail keyframes for scene dwell, travel and per-scene incoming easing', () => {
    const { clip, nodes } = fixture();
    const result = buildHorizontalSceneTransitionClip(clip, nodes, 'rail', {
      travelPercent: 20,
      perScene: {
        'scene-a': { dwellPercent: 15 },
        'scene-c': { dwellPercent: 25, enterEasing: 'ease-out' },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scheduled).toBe(true);
    expect(result.transitionCount).toBe(2);
    const railTrack = result.clip.tracks.find((track) => track.targetNodeId === 'rail' && track.property === 'x');
    expect(railTrack?.keyframes.map((keyframe) => [keyframe.timeMs, keyframe.value])).toEqual([
      [0, 0],
      [180, 0],
      [420, -800],
      [660, -800],
      [900, -1600],
      [1200, -1600],
    ]);
    expect(railTrack?.keyframes.find((keyframe) => keyframe.timeMs === 900)?.easing).toBe('ease-out');
    expect(result.clip.scrollTrigger?.pin).toMatchObject({ enabled: true, scope: 'section', releaseSpacing: true });
  });

  it('supports different Enter durations for each incoming scene transition', () => {
    const options = {
      travelPercent: 20,
      perScene: {
        'scene-a': { dwellPercent: 15 },
        'scene-b': { enterDurationPercent: 10, dwellPercent: 25 },
        'scene-c': { enterDurationPercent: 30, dwellPercent: 20, enterEasing: 'ease-out' as const },
      },
    };
    const schedule = resolveHorizontalSceneSchedule(['scene-a', 'scene-b', 'scene-c'], options);
    expect(schedule.ok).toBe(true);
    if (!schedule.ok) return;
    expect(schedule.totalTravelPercent).toBe(40);
    expect(schedule.totalDwellPercent).toBe(60);
    expect(schedule.scenes.map((scene) => [scene.enterDurationPercent, scene.enterStartPercent, scene.enterEndPercent, scene.dwellEndPercent])).toEqual([
      [0, 0, 0, 15],
      [10, 15, 25, 50],
      [30, 50, 80, 100],
    ]);

    const { clip, nodes } = fixture();
    const built = buildHorizontalSceneTransitionClip(clip, nodes, 'rail', options);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const track = built.clip.tracks.find((item) => item.targetNodeId === 'rail' && item.property === 'x');
    expect(track?.keyframes.map((frame) => [frame.timeMs, frame.value])).toEqual([
      [0, 0], [180, 0], [300, -800], [600, -800], [960, -1600], [1200, -1600],
    ]);
    expect(track?.keyframes.find((frame) => frame.timeMs === 960)?.easing).toBe('ease-out');
  });

  it('restores editable timing from the generated native rail keyframes', () => {
    const { clip, nodes } = fixture();
    const built = buildHorizontalSceneTransitionClip(clip, nodes, 'rail', {
      travelPercent: 20,
      perScene: {
        'scene-a': { dwellPercent: 15 },
        'scene-b': { enterDurationPercent: 10, dwellPercent: 25 },
        'scene-c': { enterDurationPercent: 30, dwellPercent: 20, enterEasing: 'ease-out' },
      },
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(readHorizontalSceneTransitionOptions(built.clip, nodes, 'rail')).toEqual({
      travelPercent: 10,
      perScene: {
        'scene-a': { dwellPercent: 15 },
        'scene-b': { dwellPercent: 25, enterDurationPercent: 10, enterEasing: 'linear' },
        'scene-c': { dwellPercent: 20, enterDurationPercent: 30, enterEasing: 'ease-out' },
      },
    });
  });

  it('updates its own rail track in place instead of duplicating it on rebuild', () => {
    const { clip, nodes } = fixture();
    const first = buildHorizontalSceneTransitionClip(clip, nodes, 'rail', {
      travelPercent: 20,
      perScene: { 'scene-a': { dwellPercent: 15 } },
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const existingTrack = first.clip.tracks.find((track) => track.targetNodeId === 'rail' && track.property === 'x');
    expect(existingTrack).toBeDefined();

    const updated = buildHorizontalSceneTransitionClip(first.clip, nodes, 'rail', {
      travelPercent: 15,
      perScene: { 'scene-a': { dwellPercent: 10 }, 'scene-c': { dwellPercent: 25 } },
    });
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(updated.updatedExisting).toBe(true);
    expect(updated.clip.tracks.filter((track) => track.targetNodeId === 'rail' && track.property === 'x')).toHaveLength(1);
    expect(updated.clip.tracks.find((track) => track.targetNodeId === 'rail' && track.property === 'x')?.id).toBe(existingTrack?.id);
  });

  it('rejects over-allocated schedules and invalid incoming easing without throwing', () => {
    const overAllocated = resolveHorizontalSceneSchedule(
      ['scene-a', 'scene-b', 'scene-c'],
      {
        travelPercent: 20,
        perScene: {
          'scene-a': { dwellPercent: 40 },
          'scene-b': { dwellPercent: 40 },
          'scene-c': { dwellPercent: 10 },
        },
      },
    );
    expect(overAllocated.ok).toBe(false);
    if (!overAllocated.ok) expect(overAllocated.reason).toContain('melebihi sisa timeline');

    const invalidEasing = resolveHorizontalSceneSchedule(
      ['scene-a', 'scene-b'],
      { travelPercent: 20, perScene: { 'scene-b': { enterEasing: 'not-an-easing' as never } } },
    );
    expect(invalidEasing.ok).toBe(false);
    if (!invalidEasing.ok) expect(invalidEasing.reason).toContain('Easing scene');
  });

  it('rejects overlapping scenes and a final scene that cannot align to the measured rail end', () => {
    const { clip, nodes } = fixture();
    const overlapping = nodes.map((node) => node.id === 'scene-b' ? { ...node, x: 400 } : node);
    const overlapResult = buildHorizontalSceneTransitionClip(clip, overlapping, 'rail');
    expect(overlapResult.ok).toBe(false);
    if (!overlapResult.ok) expect(overlapResult.reason).toContain('bertumpuk');

    const mismatchedLast = nodes.map((node) => node.id === 'scene-c' ? { ...node, width: 700 } : node);
    const alignmentResult = buildHorizontalSceneTransitionClip(clip, mismatchedLast, 'rail');
    expect(alignmentResult.ok).toBe(false);
    if (!alignmentResult.ok) expect(alignmentResult.reason).toContain('Scene terakhir');
  });

  it('requires measured rendered rail travel before evaluating a scene transition', () => {
    const { clip, nodes } = fixture();
    const result = buildHorizontalSceneTransitionClip(clip, nodes, 'rail');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const sample = evaluateScrollDrivenClipAtScroll(result.clip, {
      scrollOffset: 900,
      viewportSize: 600,
      contentSize: 4000,
      triggerBounds: { start: 100, size: 600 },
    });
    expect(sample.status).toBe('missing-scene-rail');
    expect(sample.ready).toBe(false);
    expect(sample.progress).toBe(0);
  });

  it('rejects a non-root viewport and a rail without multiple child scenes', () => {
    const { clip, nodes } = fixture();
    nodes[0] = { ...nodes[0], parentId: 'another-parent' };
    const invalidViewport = buildHorizontalSceneTransitionClip(clip, nodes, 'rail');
    expect(invalidViewport.ok).toBe(false);

    const singleScene = fixture();
    const invalidRail = buildHorizontalSceneTransitionClip(
      singleScene.clip,
      singleScene.nodes.filter((node) => node.id !== 'scene-b' && node.id !== 'scene-c'),
      'rail',
    );
    expect(invalidRail.ok).toBe(false);
  });

  it('rejects an existing X track instead of silently replacing the designer animation', () => {
    const { clip, nodes } = fixture();
    clip.tracks.push({
      id: 'existing-x',
      targetNodeId: 'rail',
      property: 'x',
      keyframes: [
        { id: 'x-0', timeMs: 0, value: 0, easing: 'linear' },
        { id: 'x-1', timeMs: 1200, value: -100, easing: 'linear' },
      ],
    });
    const result = buildHorizontalSceneTransitionClip(clip, nodes, 'rail');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('X track');
  });

  it('refuses to rebuild when a custom X track conflicts with the generated journey track', () => {
    const { clip, nodes } = fixture();
    const built = buildHorizontalSceneTransitionClip(clip, nodes, 'rail', {
      travelPercent: 20,
      perScene: { 'scene-a': { dwellPercent: 20 } },
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const conflicted: AnimationClip = {
      ...built.clip,
      tracks: [
        ...built.clip.tracks,
        {
          id: 'custom-rail-x',
          targetNodeId: 'rail',
          property: 'x',
          keyframes: [
            { id: 'custom-x-0', timeMs: 0, value: 0, easing: 'linear' },
            { id: 'custom-x-1', timeMs: 1200, value: -200, easing: 'linear' },
          ],
        },
      ],
    };
    const result = buildHorizontalSceneTransitionClip(conflicted, nodes, 'rail');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('Track custom tidak akan ditimpa');
  });

  it('rejects rails that do not overflow the viewport', () => {
    const { clip, nodes } = fixture();
    const narrow = nodes.map((node) =>
      node.id === 'scene-c' ? { ...node, x: 0 } :
      node.id === 'scene-b' ? { ...node, x: 0 } :
      node
    );
    const result = buildHorizontalSceneTransitionClip(clip, narrow, 'rail');
    expect(result.ok).toBe(false);
  });
});
