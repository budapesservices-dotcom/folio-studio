import type {
  AnimationClip,
  AnimationTrack,
  DesignNode,
  TrimPathMode,
} from '../../../core/document/types';
import { clamp, createMotionId } from './math';
import { sortKeyframes } from './interpolation';

/**
 * Multi-object Trim Path authoring with sequential staggering across multiple shapes.
 */
export function applyStaggeredTrimPathInClip(
  clip: AnimationClip,
  nodes: readonly DesignNode[],
  preset: 'draw-in' | 'draw-out' | 'traveling-dash' = 'draw-in',
  trimMode: TrimPathMode = 'simultaneous',
  options: {
    staggerMs: number;
    order?: 'selection' | 'reverse';
    strokeDurationMs?: number;
  },
): AnimationClip {
  const validNodes = nodes.filter(
    (n) => n.type === 'path' || n.type === 'rect' || n.type === 'frame' || n.type === 'ellipse',
  );
  if (validNodes.length === 0) return clip;
  const ordered = options.order === 'reverse' ? [...validNodes].reverse() : [...validNodes];
  const staggerMs = clamp(Math.round(options.staggerMs), 0, 10_000);
  const totalStagger = Math.max(0, (ordered.length - 1) * staggerMs);
  const spanMs = clamp(
    Math.round(options.strokeDurationMs ?? Math.max(350, clip.durationMs - totalStagger)),
    150,
    60_000,
  );
  const requiredDuration = clamp(totalStagger + spanMs, clip.durationMs, 60_000);

  const targetIds = new Set(ordered.map((n) => n.id));
  const keptTracks = clip.tracks.filter(
    (t) =>
      !(
        targetIds.has(t.targetNodeId) &&
        (t.property === 'trimStart' || t.property === 'trimEnd' || t.property === 'trimOffset')
      ),
  );
  const created: AnimationTrack[] = [];

  ordered.forEach((node, idx) => {
    const startTime = Math.min(requiredDuration, idx * staggerMs);
    const endTime = Math.min(requiredDuration, startTime + spanMs);
    if (preset === 'draw-in') {
      created.push({
        id: createMotionId('track'),
        targetNodeId: node.id,
        property: 'trimEnd',
        trimMode,
        keyframes: sortKeyframes([
          ...(startTime > 0
            ? [{ id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' as const }]
            : []),
          { id: createMotionId('kf'), timeMs: startTime, value: 0, easing: 'linear' },
          { id: createMotionId('kf'), timeMs: Math.max(startTime + 50, endTime), value: 100, easing: 'ease-in-out' },
        ]),
      });
    } else if (preset === 'draw-out') {
      created.push({
        id: createMotionId('track'),
        targetNodeId: node.id,
        property: 'trimStart',
        trimMode,
        keyframes: sortKeyframes([
          ...(startTime > 0
            ? [{ id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' as const }]
            : []),
          { id: createMotionId('kf'), timeMs: startTime, value: 0, easing: 'linear' },
          { id: createMotionId('kf'), timeMs: Math.max(startTime + 50, endTime), value: 100, easing: 'ease-in-out' },
        ]),
      });
    } else {
      created.push(
        {
          id: createMotionId('track'),
          targetNodeId: node.id,
          property: 'trimStart',
          trimMode,
          keyframes: [{ id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' }],
        },
        {
          id: createMotionId('track'),
          targetNodeId: node.id,
          property: 'trimEnd',
          trimMode,
          keyframes: [{ id: createMotionId('kf'), timeMs: 0, value: 28, easing: 'linear' }],
        },
        {
          id: createMotionId('track'),
          targetNodeId: node.id,
          property: 'trimOffset',
          trimMode,
          keyframes: sortKeyframes([
            ...(startTime > 0
              ? [{ id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' as const }]
              : []),
            { id: createMotionId('kf'), timeMs: startTime, value: 0, easing: 'linear' },
            { id: createMotionId('kf'), timeMs: Math.max(startTime + 50, endTime), value: 100, easing: 'linear' },
          ]),
        },
      );
    }
  });

  return {
    ...clip,
    durationMs: requiredDuration,
    tracks: [...keptTracks, ...created],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Applies a ready-to-play Trim Path animation preset (`draw-in`, `draw-out`,
 * or `traveling-dash`) to `node` inside `clip`.
 */
export function enableTrimPathInClip(
  clip: AnimationClip,
  node: DesignNode,
  preset: 'draw-in' | 'draw-out' | 'traveling-dash' = 'draw-in',
  trimMode: TrimPathMode = 'simultaneous',
): AnimationClip {
  const withoutOldTrim = clip.tracks.filter(
    (t) =>
      !(
        t.targetNodeId === node.id &&
        (t.property === 'trimStart' || t.property === 'trimEnd' || t.property === 'trimOffset')
      ),
  );
  const dur = clip.durationMs;
  const created: AnimationTrack[] = [];

  if (preset === 'draw-in') {
    created.push({
      id: createMotionId('track'),
      targetNodeId: node.id,
      property: 'trimEnd',
      trimMode,
      keyframes: [
        { id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' },
        { id: createMotionId('kf'), timeMs: dur, value: 100, easing: 'ease-in-out' },
      ],
    });
  } else if (preset === 'draw-out') {
    created.push({
      id: createMotionId('track'),
      targetNodeId: node.id,
      property: 'trimStart',
      trimMode,
      keyframes: [
        { id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' },
        { id: createMotionId('kf'), timeMs: dur, value: 100, easing: 'ease-in-out' },
      ],
    });
  } else {
    // Traveling dash: fixed 28% stroke window gliding continuously around the path
    created.push(
      {
        id: createMotionId('track'),
        targetNodeId: node.id,
        property: 'trimStart',
        trimMode,
        keyframes: [{ id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' }],
      },
      {
        id: createMotionId('track'),
        targetNodeId: node.id,
        property: 'trimEnd',
        trimMode,
        keyframes: [{ id: createMotionId('kf'), timeMs: 0, value: 28, easing: 'linear' }],
      },
      {
        id: createMotionId('track'),
        targetNodeId: node.id,
        property: 'trimOffset',
        trimMode,
        keyframes: [
          { id: createMotionId('kf'), timeMs: 0, value: 0, easing: 'linear' },
          { id: createMotionId('kf'), timeMs: dur, value: 100, easing: 'linear' },
        ],
      },
    );
  }

  return {
    ...clip,
    tracks: [...withoutOldTrim, ...created],
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Sets `trimMode` (`simultaneous` | `sequential`) across all Trim Path tracks
 * targeting `targetNodeId` in `clip`.
 */
export function setNodeTrimModeInClip(
  clip: AnimationClip,
  targetNodeId: string,
  trimMode: TrimPathMode,
): AnimationClip {
  return {
    ...clip,
    tracks: clip.tracks.map((track) => {
      if (
        track.targetNodeId === targetNodeId &&
        (track.property === 'trimStart' ||
          track.property === 'trimEnd' ||
          track.property === 'trimOffset')
      ) {
        return { ...track, trimMode };
      }
      return track;
    }),
    updatedAt: new Date().toISOString(),
  };
}
