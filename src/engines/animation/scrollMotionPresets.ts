import type {
  AnimationClip,
  AnimationEasing,
  AnimationTrack,
  DesignNode,
  ScrollTriggerConfig,
} from '../../core/document/types';
import { isAnimationEasing } from '../../core/document/validation/animation';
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


export type MultiObjectScrollChoreographyPhase = 'move' | 'hold' | 'zoom' | 'fade';

export interface MultiObjectScrollChoreographyObjectOptions {
  /** Absolute start delay for this object, overriding selection-order stagger. */
  delayPercent?: number;
  /** Absolute phase start positions. Missing phases continue from the previous phase end. */
  phaseStartPercent?: Partial<Record<MultiObjectScrollChoreographyPhase, number>>;
  moveDurationPercent?: number;
  holdDurationPercent?: number;
  zoomDurationPercent?: number;
  fadeDurationPercent?: number;
  moveEasing?: AnimationEasing;
  zoomEasing?: AnimationEasing;
  fadeEasing?: AnimationEasing;
}

export interface MultiObjectScrollChoreographyOptions {
  direction: ScrollMotionDirection;
  distancePx: number;
  /** Scroll-progress delay between each selected object, in percent. */
  staggerPercent: number;
  /** Duration of each object's travel phase, in percent of the full clip. */
  moveDurationPercent: number;
  /** Time each object holds at its destination before zooming. */
  holdDurationPercent: number;
  /** Duration of the scale-up phase. */
  zoomDurationPercent: number;
  /** Duration of the final fade phase. */
  fadeDurationPercent: number;
  finalScale: number;
  finalOpacity: number;
  /** Optional per-object overrides. Missing values inherit the global defaults. */
  perObject?: Readonly<Record<string, MultiObjectScrollChoreographyObjectOptions>>;
}

export type MultiObjectScrollChoreographyResult =
  | {
      ok: true;
      clip: AnimationClip;
      targetNodeIds: string[];
      trackCount: number;
      lastEndPercent: number;
    }
  | {
      ok: false;
      reason: string;
    };

function uniqueKeyframes(
  frames: Array<{ timeMs: number; value: number; easing?: AnimationEasing }>,
): Array<{ timeMs: number; value: number; easing: AnimationEasing }> {
  const byTime = new Map<number, { value: number; easing: AnimationEasing }>();
  for (const frame of frames) {
    byTime.set(frame.timeMs, {
      value: round2(frame.value),
      easing: frame.easing ?? 'linear',
    });
  }
  return [...byTime.entries()]
    .sort(([a], [b]) => a - b)
    .map(([timeMs, frame]) => ({ timeMs, ...frame }));
}

/**
 * Creates one scroll-driven choreography for multiple selected Canvas nodes.
 * Selection order determines the stagger order. Every target receives native
 * X/Y, scale and opacity tracks with independent phase timestamps.
 *
 * All targets are validated before any tracks are created. The builder refuses
 * ancestor/descendant selections and conflicting properties so it never
 * silently double-transforms a nested hierarchy or overwrites designer tracks.
 */
export function buildMultiObjectScrollChoreography(
  clip: AnimationClip,
  nodes: readonly DesignNode[],
  targetNodeIds: readonly string[],
  scrollTrigger: ScrollTriggerConfig,
  options: MultiObjectScrollChoreographyOptions,
): MultiObjectScrollChoreographyResult {
  if (!Number.isFinite(clip.durationMs) || clip.durationMs < 100) {
    return { ok: false, reason: 'Durasi clip minimal 100 ms untuk menjaga jarak antar fase.' };
  }
  if (targetNodeIds.length < 2) {
    return { ok: false, reason: 'Pilih minimal dua objek pada Canvas untuk membuat choreography.' };
  }
  if (targetNodeIds.length > 12) {
    return { ok: false, reason: 'Choreography dibatasi maksimal 12 objek per clip agar tetap ringan dan mudah diedit.' };
  }
  if (new Set(targetNodeIds).size !== targetNodeIds.length) {
    return { ok: false, reason: 'Daftar objek berisi ID duplikat. Pilih setiap objek satu kali.' };
  }

  const values = [
    options.distancePx,
    options.staggerPercent,
    options.moveDurationPercent,
    options.holdDurationPercent,
    options.zoomDurationPercent,
    options.fadeDurationPercent,
    options.finalScale,
    options.finalOpacity,
  ];
  if (!values.every(Number.isFinite)) {
    return { ok: false, reason: 'Semua nilai choreography harus berupa angka yang valid.' };
  }
  if (options.distancePx <= 0 || options.distancePx > 10000) {
    return { ok: false, reason: 'Jarak gerak harus lebih besar dari 0 dan maksimal 10000 px.' };
  }
  if (options.staggerPercent < 0 || options.staggerPercent > 30) {
    return { ok: false, reason: 'Stagger harus berada di antara 0% dan 30% per objek.' };
  }
  if (options.moveDurationPercent < 5 || options.moveDurationPercent > 70) {
    return { ok: false, reason: 'Durasi gerak harus berada di antara 5% dan 70%.' };
  }
  if (options.holdDurationPercent < 0 || options.holdDurationPercent > 50) {
    return { ok: false, reason: 'Durasi hold harus berada di antara 0% dan 50%.' };
  }
  if (options.zoomDurationPercent < 1 || options.zoomDurationPercent > 60) {
    return { ok: false, reason: 'Durasi zoom harus berada di antara 1% dan 60%.' };
  }
  if (options.fadeDurationPercent < 1 || options.fadeDurationPercent > 60) {
    return { ok: false, reason: 'Durasi fade harus berada di antara 1% dan 60%.' };
  }
  if (options.finalScale < 0.1 || options.finalScale > 10) {
    return { ok: false, reason: 'Skala akhir harus berada di antara 0.1 dan 10.' };
  }
  if (options.finalOpacity < 0 || options.finalOpacity > 1) {
    return { ok: false, reason: 'Opacity akhir harus berada di antara 0 dan 1.' };
  }

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const targets: DesignNode[] = [];
  for (const id of targetNodeIds) {
    const target = nodesById.get(id);
    if (!target) return { ok: false, reason: `Objek "${id}" tidak ditemukan pada dokumen aktif.` };
    if (target.onCanvas === false || !target.visible) {
      return { ok: false, reason: `Objek "${target.name}" harus terlihat dan berada di Canvas.` };
    }
    if (!Number.isFinite(target.x) || !Number.isFinite(target.y) || !Number.isFinite(target.opacity)) {
      return { ok: false, reason: `Geometri atau opacity objek "${target.name}" tidak valid.` };
    }
    targets.push(target);
  }

  const isAncestorOf = (ancestorId: string, nodeId: string): boolean => {
    let parentId = nodesById.get(nodeId)?.parentId ?? null;
    const visited = new Set<string>();
    while (parentId && !visited.has(parentId)) {
      if (parentId === ancestorId) return true;
      visited.add(parentId);
      parentId = nodesById.get(parentId)?.parentId ?? null;
    }
    return false;
  };
  for (let i = 0; i < targets.length; i += 1) {
    for (let j = i + 1; j < targets.length; j += 1) {
      if (
        isAncestorOf(targets[i].id, targets[j].id) ||
        isAncestorOf(targets[j].id, targets[i].id)
      ) {
        return {
          ok: false,
          reason: `Jangan pilih parent dan child "${targets[i].name}" / "${targets[j].name}" bersamaan. Pilih objek pada level hierarki yang sama agar transform tidak terhitung dua kali.`,
        };
      }
    }
  }

  const schedules = targets.map((target, index) => {
    const override = options.perObject?.[target.id] ?? {};
    const delayPercent = override.delayPercent ?? index * options.staggerPercent;
    const moveDurationPercent = override.moveDurationPercent ?? options.moveDurationPercent;
    const holdDurationPercent = override.holdDurationPercent ?? options.holdDurationPercent;
    const zoomDurationPercent = override.zoomDurationPercent ?? options.zoomDurationPercent;
    const fadeDurationPercent = override.fadeDurationPercent ?? options.fadeDurationPercent;
    const phaseStarts = override.phaseStartPercent ?? {};
    const schedule = {
      delayPercent,
      moveDurationPercent,
      holdDurationPercent,
      zoomDurationPercent,
      fadeDurationPercent,
      moveStartPercent: phaseStarts.move ?? delayPercent,
      holdStartPercent: phaseStarts.hold ?? (phaseStarts.move ?? delayPercent) + moveDurationPercent,
      zoomStartPercent: phaseStarts.zoom ?? (phaseStarts.hold ?? (phaseStarts.move ?? delayPercent) + moveDurationPercent) + holdDurationPercent,
      fadeStartPercent: phaseStarts.fade ?? (phaseStarts.zoom ?? (phaseStarts.hold ?? (phaseStarts.move ?? delayPercent) + moveDurationPercent) + holdDurationPercent) + zoomDurationPercent,
      moveEasing: override.moveEasing ?? 'linear',
      zoomEasing: override.zoomEasing ?? 'linear',
      fadeEasing: override.fadeEasing ?? 'linear',
    };
    const moveEndPercent = schedule.moveStartPercent + schedule.moveDurationPercent;
    const holdEndPercent = schedule.holdStartPercent + schedule.holdDurationPercent;
    const zoomEndPercent = schedule.zoomStartPercent + schedule.zoomDurationPercent;
    const fadeEndPercent = schedule.fadeStartPercent + schedule.fadeDurationPercent;
    const timingValues = [
      schedule.delayPercent,
      schedule.moveStartPercent,
      schedule.holdStartPercent,
      schedule.zoomStartPercent,
      schedule.fadeStartPercent,
      schedule.moveDurationPercent,
      schedule.holdDurationPercent,
      schedule.zoomDurationPercent,
      schedule.fadeDurationPercent,
    ];
    if (!timingValues.every(Number.isFinite)) {
      return { ok: false as const, reason: `Timing objek "${target.name}" harus berisi angka yang valid.` };
    }
    if (schedule.delayPercent < 0 || schedule.delayPercent > 100 ||
      schedule.moveStartPercent < 0 || schedule.moveStartPercent > 100 ||
      schedule.holdStartPercent < 0 || schedule.holdStartPercent > 100 ||
      schedule.zoomStartPercent < 0 || schedule.zoomStartPercent > 100 ||
      schedule.fadeStartPercent < 0 || schedule.fadeStartPercent > 100) {
      return { ok: false as const, reason: `Posisi fase objek "${target.name}" harus berada di antara 0% dan 100%.` };
    }
    if (schedule.moveDurationPercent < 5 || schedule.moveDurationPercent > 70) {
      return { ok: false as const, reason: `Durasi Move objek "${target.name}" harus berada di antara 5% dan 70%.` };
    }
    if (schedule.holdDurationPercent < 0 || schedule.holdDurationPercent > 50) {
      return { ok: false as const, reason: `Durasi Hold objek "${target.name}" harus berada di antara 0% dan 50%.` };
    }
    if (schedule.zoomDurationPercent < 1 || schedule.zoomDurationPercent > 60) {
      return { ok: false as const, reason: `Durasi Zoom objek "${target.name}" harus berada di antara 1% dan 60%.` };
    }
    if (schedule.fadeDurationPercent < 1 || schedule.fadeDurationPercent > 60) {
      return { ok: false as const, reason: `Durasi Fade objek "${target.name}" harus berada di antara 1% dan 60%.` };
    }
    if (
      !isAnimationEasing(schedule.moveEasing) ||
      !isAnimationEasing(schedule.zoomEasing) ||
      !isAnimationEasing(schedule.fadeEasing)
    ) {
      return { ok: false as const, reason: `Easing objek "${target.name}" tidak valid.` };
    }
    if (schedule.holdStartPercent < moveEndPercent) {
      return { ok: false as const, reason: `Fase Hold objek "${target.name}" bertumpuk dengan Move. Geser Hold ke ${round2(moveEndPercent)}% atau sesudahnya.` };
    }
    if (schedule.zoomStartPercent < holdEndPercent) {
      return { ok: false as const, reason: `Fase Zoom objek "${target.name}" bertumpuk dengan Hold. Geser Zoom ke ${round2(holdEndPercent)}% atau sesudahnya.` };
    }
    if (schedule.fadeStartPercent < zoomEndPercent) {
      return { ok: false as const, reason: `Fase Fade objek "${target.name}" bertumpuk dengan Zoom. Geser Fade ke ${round2(zoomEndPercent)}% atau sesudahnya.` };
    }
    const endPercent = fadeEndPercent;
    if (endPercent > 100) {
      return {
        ok: false as const,
        reason: `Jadwal objek "${target.name}" (${target.id}) berakhir di ${round2(endPercent)}%. Kurangi delay atau durasi fase agar maksimal 100%.`,
      };
    }
    return { ok: true as const, target, ...schedule, endPercent };
  });
  const invalidSchedule = schedules.find((schedule) => !schedule.ok);
  if (invalidSchedule && !invalidSchedule.ok) {
    return { ok: false, reason: invalidSchedule.reason };
  }
  const validSchedules = schedules.filter((schedule) => schedule.ok);
  const lastEndPercent = round2(Math.max(0, ...validSchedules.map((schedule) => schedule.endPercent)));

  const horizontal = options.direction === 'left' || options.direction === 'right';
  const movementProperty: AnimationTrack['property'] = horizontal ? 'x' : 'y';
  const sign = options.direction === 'up' || options.direction === 'left' ? -1 : 1;
  const requiredProperties: AnimationTrack['property'][] = [movementProperty, 'scale', 'opacity'];
  for (const target of targets) {
    const conflict = clip.tracks.find((track) =>
      track.targetNodeId === target.id && requiredProperties.includes(track.property),
    );
    if (conflict) {
      return {
        ok: false,
        reason: `Objek "${target.name}" sudah memiliki track ${conflict.property}. Hapus atau gabungkan track itu sebelum membuat multi-object choreography.`,
      };
    }
  }

  const tracks: AnimationTrack[] = [];
  for (const schedule of validSchedules) {
    const target = schedule.target;
    const moveStartPercent = schedule.moveStartPercent;
    const moveEndPercent = moveStartPercent + schedule.moveDurationPercent;
    const zoomStartPercent = schedule.zoomStartPercent;
    const zoomEndPercent = zoomStartPercent + schedule.zoomDurationPercent;
    const fadeStartPercent = schedule.fadeStartPercent;
    const fadeEndPercent = fadeStartPercent + schedule.fadeDurationPercent;
    const at = (percent: number) => Math.max(0, Math.min(clip.durationMs, Math.round(clip.durationMs * percent / 100)));
    const xOrY = horizontal ? target.x : target.y;
    const destination = round2(xOrY + sign * options.distancePx);
    const moveTrack: AnimationTrack = {
      id: createMotionId('track'),
      targetNodeId: target.id,
      property: movementProperty,
      keyframes: uniqueKeyframes([
        { timeMs: 0, value: xOrY },
        { timeMs: at(moveStartPercent), value: xOrY },
        { timeMs: at(moveEndPercent), value: destination, easing: schedule.moveEasing },
        { timeMs: at(fadeEndPercent), value: destination },
        { timeMs: clip.durationMs, value: destination },
      ]).map((frame) => ({ id: createMotionId('kf'), ...frame })),
    };
    const scaleTrack: AnimationTrack = {
      id: createMotionId('track'),
      targetNodeId: target.id,
      property: 'scale',
      keyframes: uniqueKeyframes([
        { timeMs: 0, value: 1 },
        { timeMs: at(zoomStartPercent), value: 1 },
        { timeMs: at(zoomEndPercent), value: options.finalScale, easing: schedule.zoomEasing },
        { timeMs: clip.durationMs, value: options.finalScale },
      ]).map((frame) => ({ id: createMotionId('kf'), ...frame })),
    };
    const opacityTrack: AnimationTrack = {
      id: createMotionId('track'),
      targetNodeId: target.id,
      property: 'opacity',
      keyframes: uniqueKeyframes([
        { timeMs: 0, value: target.opacity },
        { timeMs: at(fadeStartPercent), value: target.opacity },
        { timeMs: at(fadeEndPercent), value: options.finalOpacity, easing: schedule.fadeEasing },
        { timeMs: clip.durationMs, value: options.finalOpacity },
      ]).map((frame) => ({ id: createMotionId('kf'), ...frame })),
    };
    tracks.push(moveTrack, scaleTrack, opacityTrack);
  }

  return {
    ok: true,
    clip: {
      ...clip,
      autoplay: false,
      loop: false,
      tracks: [...clip.tracks, ...tracks],
      scrollTrigger: { ...scrollTrigger, enabled: true },
      updatedAt: new Date().toISOString(),
    },
    targetNodeIds: targets.map((target) => target.id),
    trackCount: tracks.length,
    lastEndPercent: round2(lastEndPercent),
  };
}
