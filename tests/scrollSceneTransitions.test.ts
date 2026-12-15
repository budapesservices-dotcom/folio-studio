import { describe, expect, it } from 'vitest';
import { createFrameNode } from '../src/core/document/factory';
import type { AnimationClip, DesignNode } from '../src/core/document/types';
import { evaluateScrollDrivenClipAtScroll } from '../src/engines/animation/scroll';
import { isScrollTriggerConfig } from '../src/core/document/validation';
import { buildHorizontalSceneTransitionClip } from '../src/engines/animation/scrollSceneTransitions';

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
