import type {
  AnimationClip,
  AnimationTrack,
  DesignNode,
  FrameNode,
} from '../../core/document/types';
import { createMotionId } from './evaluator/math';

export type HorizontalSceneTransitionResult =
  | {
      ok: true;
      clip: AnimationClip;
      viewportNodeId: string;
      railNodeId: string;
      sceneCount: number;
      travelDistancePx: number;
    }
  | {
      ok: false;
      reason: string;
    };

function failed(reason: string): HorizontalSceneTransitionResult {
  return { ok: false, reason };
}

/**
 * Converts a nested Frame rail into a vertical-scroll-driven horizontal scene transition.
 * The root Frame is pinned as the viewport; the rail's X track travels far enough to
 * expose its final child Frame. Scroll distance and horizontal travel remain 1:1.
 */
export function buildHorizontalSceneTransitionClip(
  clip: AnimationClip,
  nodes: readonly DesignNode[],
  railNodeId: string,
): HorizontalSceneTransitionResult {
  const rail = nodes.find((node) => node.id === railNodeId);
  if (!rail || (rail.type !== 'frame' && rail.type !== 'group')) {
    return failed('Pilih Frame atau Group yang menjadi rail scene.');
  }
  if (rail.onCanvas === false || !rail.visible) {
    return failed('Rail scene harus terlihat dan berada di Canvas.');
  }

  const viewport = nodes.find((node) => node.id === rail.parentId);
  if (!viewport || viewport.type !== 'frame' || viewport.parentId != null) {
    return failed('Rail harus menjadi anak langsung dari root Frame viewport.');
  }
  if (viewport.onCanvas === false || !viewport.visible || viewport.width <= 0 || viewport.height <= 0) {
    return failed('Root Frame viewport harus terlihat dan memiliki ukuran valid.');
  }

  const scenes = nodes
    .filter((node): node is FrameNode =>
      node.parentId === rail.id &&
      node.type === 'frame' &&
      node.onCanvas !== false &&
      node.visible,
    )
    .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));

  if (scenes.length < 2) {
    return failed('Rail harus berisi minimal dua child Frame/Section.');
  }
  if (scenes[0].x < -0.5 || scenes[0].x > 0.5) {
    return failed('Frame scene pertama harus dimulai dari X = 0 pada rail.');
  }

  const contentRight = Math.max(0, ...scenes.map((scene) => scene.x + scene.width));
  const travelDistancePx = Math.round((contentRight - viewport.width) * 100) / 100;
  if (!Number.isFinite(travelDistancePx) || travelDistancePx <= 0) {
    return failed('Lebar seluruh scene belum melebihi lebar viewport.');
  }

  if (clip.tracks.some((track) => track.targetNodeId === rail.id && track.property === 'x')) {
    return failed('Rail sudah memiliki X track. Hapus atau gabungkan track itu sebelum membuat transisi otomatis.');
  }

  const durationMs = Math.max(1, clip.durationMs);
  const track: AnimationTrack = {
    id: createMotionId('track'),
    targetNodeId: rail.id,
    property: 'x',
    keyframes: [
      { id: createMotionId('kf'), timeMs: 0, value: rail.x, easing: 'linear' },
      {
        id: createMotionId('kf'),
        timeMs: durationMs,
        value: Math.round((rail.x - travelDistancePx) * 100) / 100,
        easing: 'linear',
      },
    ],
  };

  const currentPin = clip.scrollTrigger?.pin;
  const endOffsetPx = Math.round((travelDistancePx - viewport.height) * 100) / 100;
  const now = new Date().toISOString();
  const nextClip: AnimationClip = {
    ...clip,
    autoplay: false,
    loop: false,
    tracks: [...clip.tracks, track],
    scrollTrigger: {
      enabled: true,
      axis: 'vertical',
      triggerNodeId: viewport.id,
      start: { triggerEdge: 'start', viewportEdge: 'start' },
      end: { triggerEdge: 'end', viewportEdge: 'start', offsetPx: endOffsetPx },
      pin: {
        enabled: true,
        targetNodeId: viewport.id,
        topPx: currentPin?.topPx ?? 0,
        zIndex: currentPin?.zIndex ?? 1000,
        releaseSpacing: true,
      },
    },
    updatedAt: now,
  };

  return {
    ok: true,
    clip: nextClip,
    viewportNodeId: viewport.id,
    railNodeId: rail.id,
    sceneCount: scenes.length,
    travelDistancePx,
  };
}
