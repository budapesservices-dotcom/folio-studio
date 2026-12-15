import type {
  AnimationClip,
  AnimationTrack,
  DesignNode,
  ScrollTriggerConfig,
} from '../../core/document/types';
import { createMotionId } from './evaluator/math';

export type ScrollMotionPreset = 'parallax' | 'move-hold-zoom';
export type ScrollMotionDirection = 'up' | 'down' | 'left' | 'right';

export interface ScrollMotionPresetOptions {
  preset: ScrollMotionPreset;
  direction: ScrollMotionDirection;
  distancePx: number;
  /** Final multiplicative scale used by the move-hold-zoom preset. */
  finalScale: number;
  /** Scroll progress percentage at which movement stops and zoom begins. */
  holdPercent: number;
}

export type ScrollMotionPresetResult =
  | {
      ok: true;
      clip: AnimationClip;
      targetNodeId: string;
      movementProperty: 'x' | 'y';
      destination: number;
      holdAtMs: number | null;
    }
  | {
      ok: false;
      reason: string;
    };

function failed(reason: string): ScrollMotionPresetResult {
  return { ok: false, reason };
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function keyframe(timeMs: number, value: number) {
  return {
    id: createMotionId('kf'),
    timeMs,
    value,
    easing: 'linear' as const,
  };
}

/**
 * Adds a native scroll choreography to one visible Canvas object.
 *
 * The move-hold-zoom preset moves the object during the first part of the
 * scroll range, keeps its position constant, then scales it during the final
 * part. Existing clip tracks are preserved; conflicting target/property tracks
 * are rejected rather than silently overwritten.
 */
export function buildScrollMotionPreset(
  clip: AnimationClip,
  target: DesignNode,
  scrollTrigger: ScrollTriggerConfig,
  options: ScrollMotionPresetOptions,
): ScrollMotionPresetResult {
  if (target.onCanvas === false || !target.visible) {
    return failed('Pilih objek yang terlihat dan berada di Canvas.');
  }
  if (!Number.isFinite(clip.durationMs) || clip.durationMs < 2) {
    return failed('Durasi clip harus minimal 2 ms.');
  }
  if (!Number.isFinite(target.x) || !Number.isFinite(target.y)) {
    return failed('Posisi objek tidak valid untuk membuat scroll motion.');
  }
  if (
    !Number.isFinite(options.distancePx) ||
    options.distancePx <= 0 ||
    options.distancePx > 10000
  ) {
    return failed('Jarak gerak harus lebih besar dari 0 dan maksimal 10000 px.');
  }
  if (
    options.preset === 'move-hold-zoom' &&
    (!Number.isFinite(options.finalScale) || options.finalScale < 0.1 || options.finalScale > 10)
  ) {
    return failed('Skala akhir harus berada di antara 0.1 dan 10.');
  }
  if (
    options.preset === 'move-hold-zoom' &&
    (!Number.isFinite(options.holdPercent) || options.holdPercent < 5 || options.holdPercent > 95)
  ) {
    return failed('Titik berhenti harus berada di antara 5% dan 95%.');
  }

  const horizontal = options.direction === 'left' || options.direction === 'right';
  const movementProperty = horizontal ? 'x' : 'y';
  const sign = options.direction === 'up' || options.direction === 'left' ? -1 : 1;
  const initial = horizontal ? target.x : target.y;
  const destination = round2(initial + sign * options.distancePx);
  const holdAtMs = options.preset === 'move-hold-zoom'
    ? Math.max(1, Math.min(clip.durationMs - 1, Math.round(clip.durationMs * options.holdPercent / 100)))
    : null;

  const requiredProperties: AnimationTrack['property'][] = options.preset === 'move-hold-zoom'
    ? [movementProperty, 'scale']
    : [movementProperty];
  const conflict = clip.tracks.find((track) =>
    track.targetNodeId === target.id && requiredProperties.includes(track.property),
  );
  if (conflict) {
    return failed(
      `Objek sudah memiliki track ${conflict.property}. Gabungkan keyframe pada track yang ada atau pilih objek/properti lain.`,
    );
  }

  const moveKeyframes = options.preset === 'move-hold-zoom'
    ? [
        keyframe(0, round2(initial)),
        keyframe(holdAtMs!, destination),
        keyframe(clip.durationMs, destination),
      ]
    : [
        keyframe(0, round2(initial)),
        keyframe(clip.durationMs, destination),
      ];

  const tracks: AnimationTrack[] = [{
    id: createMotionId('track'),
    targetNodeId: target.id,
    property: movementProperty,
    keyframes: moveKeyframes,
  }];

  if (options.preset === 'move-hold-zoom') {
    tracks.push({
      id: createMotionId('track'),
      targetNodeId: target.id,
      property: 'scale',
      keyframes: [
        keyframe(0, 1),
        keyframe(holdAtMs!, 1),
        keyframe(clip.durationMs, round2(options.finalScale)),
      ],
    });
  }

  const nextClip: AnimationClip = {
    ...clip,
    autoplay: false,
    loop: false,
    tracks: [...clip.tracks, ...tracks],
    scrollTrigger: {
      ...scrollTrigger,
      enabled: true,
    },
    updatedAt: new Date().toISOString(),
  };

  return {
    ok: true,
    clip: nextClip,
    targetNodeId: target.id,
    movementProperty,
    destination,
    holdAtMs,
  };
}
