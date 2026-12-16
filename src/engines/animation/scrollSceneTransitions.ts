import type {
  AnimationClip,
  AnimationEasing,
  AnimationTrack,
  DesignNode,
  FrameNode,
} from '../../core/document/types';
import { isAnimationEasing } from '../../core/document/validation/animation';
import { createMotionId } from './evaluator/math';

export interface HorizontalSceneTimingOverride {
  /** Time spent displaying this scene after it becomes the active scene, as clip percent. */
  dwellPercent?: number;
  /** Time spent entering this scene from the previous scene, as clip percent. */
  enterDurationPercent?: number;
  /** Easing applied while entering this scene from the previous scene. */
  enterEasing?: AnimationEasing;
}

export interface HorizontalSceneTransitionOptions {
  /** Scroll-progress time used to travel between each adjacent scene, in percent. */
  travelPercent: number;
  /** Scene-specific dwell/easing overrides. Unspecified dwell is shared by auto scenes. */
  perScene?: Readonly<Record<string, HorizontalSceneTimingOverride>>;
}

export interface ResolvedHorizontalSceneTiming {
  sceneId: string;
  index: number;
  enterStartPercent: number;
  enterEndPercent: number;
  enterDurationPercent: number;
  enterEasing: AnimationEasing;
  dwellStartPercent: number;
  dwellEndPercent: number;
  dwellPercent: number;
}

export type HorizontalSceneScheduleResult =
  | {
      ok: true;
      scenes: ResolvedHorizontalSceneTiming[];
      travelPercent: number;
      totalTravelPercent: number;
      totalDwellPercent: number;
    }
  | {
      ok: false;
      reason: string;
    };

export type HorizontalSceneTransitionResult =
  | {
      ok: true;
      clip: AnimationClip;
      viewportNodeId: string;
      railNodeId: string;
      sceneCount: number;
      travelDistancePx: number;
      scheduled: boolean;
      transitionCount: number;
      updatedExisting: boolean;
    }
  | {
      ok: false;
      reason: string;
    };

const MAX_HORIZONTAL_SCENES = 24;
const SCHEDULE_EPSILON = 0.01;

function failed(reason: string): HorizontalSceneTransitionResult {
  return { ok: false, reason };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Resolves each scene's dwell and incoming transition into a deterministic 0–100%
 * schedule. Explicit dwell values are kept; unspecified scenes share the remaining
 * time equally so the whole journey always ends exactly at 100%.
 */
export function resolveHorizontalSceneSchedule(
  sceneIds: readonly string[],
  options: HorizontalSceneTransitionOptions,
): HorizontalSceneScheduleResult {
  if (sceneIds.length < 2) {
    return { ok: false, reason: 'Pilih minimal dua Frame scene dalam satu rail.' };
  }
  if (sceneIds.length > MAX_HORIZONTAL_SCENES) {
    return { ok: false, reason: `Satu rail dibatasi maksimal ${MAX_HORIZONTAL_SCENES} scene agar timeline tetap ringan dan mudah dikendalikan.` };
  }
  if (new Set(sceneIds).size !== sceneIds.length || sceneIds.some((id) => !id.trim())) {
    return { ok: false, reason: 'Daftar scene harus memiliki ID unik dan valid.' };
  }
  if (!Number.isFinite(options.travelPercent) || options.travelPercent < 1 || options.travelPercent > 60) {
    return { ok: false, reason: 'Durasi perpindahan antar-scene harus berada di antara 1% dan 60%.' };
  }

  const sceneIdSet = new Set(sceneIds);
  for (const sceneId of Object.keys(options.perScene ?? {})) {
    if (!sceneIdSet.has(sceneId)) {
      return { ok: false, reason: `Timing scene "${sceneId}" tidak termasuk dalam rail yang dipilih.` };
    }
  }

  for (const [index, sceneId] of sceneIds.entries()) {
    const override = options.perScene?.[sceneId];
    const enterEasing = override?.enterEasing ?? 'linear';
    if (!isAnimationEasing(enterEasing)) {
      return { ok: false, reason: `Easing scene "${sceneId}" tidak valid.` };
    }
    if (index === 0 && override?.enterDurationPercent !== undefined) {
      return { ok: false, reason: 'Scene pertama tidak memiliki durasi Enter karena perjalanan dimulai langsung dari scene tersebut.' };
    }
    const enterDuration = override?.enterDurationPercent;
    if (index > 0 && enterDuration !== undefined &&
      (!Number.isFinite(enterDuration) || enterDuration < 1 || enterDuration > 60)) {
      return { ok: false, reason: `Durasi Enter scene "${sceneId}" harus berada di antara 1% dan 60%.` };
    }
  }

  const totalTravelPercent = sceneIds.reduce(
    (total, sceneId, index) => total + (index === 0 ? 0 : options.perScene?.[sceneId]?.enterDurationPercent ?? options.travelPercent),
    0,
  );
  const remainingAfterTravel = 100 - totalTravelPercent;
  if (remainingAfterTravel < -SCHEDULE_EPSILON) {
    return {
      ok: false,
      reason: `Durasi perpindahan menghabiskan ${round2(totalTravelPercent)}% dari timeline. Kurangi Travel per transition agar tersedia waktu untuk setiap scene.`,
    };
  }

  const explicitDwell = new Map<string, number>();
  let explicitDwellTotal = 0;
  const autoSceneIds: string[] = [];
  for (const sceneId of sceneIds) {
    const dwell = options.perScene?.[sceneId]?.dwellPercent;
    if (dwell === undefined) {
      autoSceneIds.push(sceneId);
      continue;
    }
    if (!Number.isFinite(dwell) || dwell < 0 || dwell > 70) {
      return { ok: false, reason: `Dwell scene "${sceneId}" harus berada di antara 0% dan 70%.` };
    }
    explicitDwell.set(sceneId, dwell);
    explicitDwellTotal += dwell;
  }

  const remainingDwell = remainingAfterTravel - explicitDwellTotal;
  if (remainingDwell < -SCHEDULE_EPSILON) {
    return {
      ok: false,
      reason: `Dwell yang diatur berjumlah ${round2(explicitDwellTotal)}%, melebihi sisa timeline ${round2(remainingAfterTravel)}%. Kurangi beberapa Dwell atau Travel.`,
    };
  }
  if (autoSceneIds.length === 0 && Math.abs(remainingDwell) > SCHEDULE_EPSILON) {
    return {
      ok: false,
      reason: `Jadwal menyisakan ${round2(remainingDwell)}%. Sisakan satu atau lebih scene pada mode Auto agar sisa waktu dibagikan otomatis.`,
    };
  }

  const automaticDwellByScene = new Map<string, number>();
  if (autoSceneIds.length > 0) {
    const usableRemainder = Math.max(0, remainingDwell);
    const baseAutoDwell = round2(usableRemainder / autoSceneIds.length);
    let allocatedAutoDwell = 0;
    autoSceneIds.forEach((sceneId, index) => {
      const dwell = index === autoSceneIds.length - 1
        ? round2(usableRemainder - allocatedAutoDwell)
        : baseAutoDwell;
      automaticDwellByScene.set(sceneId, dwell);
      allocatedAutoDwell += dwell;
    });
  }
  const automaticDwell = autoSceneIds.length > 0
    ? Math.max(0, ...automaticDwellByScene.values())
    : 0;
  if (automaticDwell > 70 + SCHEDULE_EPSILON) {
    return {
      ok: false,
      reason: `Dwell otomatis menjadi ${round2(automaticDwell)}% per scene. Kurangi jumlah waktu yang dialokasikan atau atur Dwell secara manual.`,
    };
  }

  let cursor = 0;
  const scenes: ResolvedHorizontalSceneTiming[] = sceneIds.map((sceneId, index) => {
    const enterDurationPercent = index === 0
      ? 0
      : options.perScene?.[sceneId]?.enterDurationPercent ?? options.travelPercent;
    const enterStartPercent = cursor;
    const enterEndPercent = cursor + enterDurationPercent;
    cursor = enterEndPercent;
    const dwellPercent = explicitDwell.get(sceneId) ?? automaticDwellByScene.get(sceneId) ?? 0;
    const dwellStartPercent = cursor;
    const dwellEndPercent = cursor + dwellPercent;
    cursor = dwellEndPercent;
    const enterEasing = options.perScene?.[sceneId]?.enterEasing ?? 'linear';
    return {
      sceneId,
      index,
      enterStartPercent: round2(enterStartPercent),
      enterEndPercent: round2(enterEndPercent),
      enterDurationPercent: round2(enterDurationPercent),
      enterEasing,
      dwellStartPercent: round2(dwellStartPercent),
      dwellEndPercent: round2(dwellEndPercent),
      dwellPercent: round2(dwellPercent),
    };
  });

  // Keep the resolver total deterministic despite harmless floating-point distribution.
  if (Math.abs(cursor - 100) > SCHEDULE_EPSILON) {
    return { ok: false, reason: `Jadwal scene berakhir di ${round2(cursor)}%, bukan 100%. Periksa kembali pembagian Dwell dan Travel.` };
  }

  return {
    ok: true,
    scenes,
    travelPercent: round2(options.travelPercent),
    totalTravelPercent: round2(totalTravelPercent),
    totalDwellPercent: round2(scenes.reduce((total, scene) => total + scene.dwellPercent, 0)),
  };
}

function sortVisibleScenes(nodes: readonly DesignNode[], railId: string): FrameNode[] {
  return nodes
    .filter((node): node is FrameNode =>
      node.parentId === railId &&
      node.type === 'frame' &&
      node.onCanvas !== false &&
      node.visible,
    )
    .sort((a, b) => a.x - b.x || a.id.localeCompare(b.id));
}

/**
 * Reads a previously generated native rail track back into authoring options.
 * Returning null means the track is custom, incomplete, or cannot be represented
 * safely by the scene schedule editor.
 */
export function readHorizontalSceneTransitionOptions(
  clip: AnimationClip,
  nodes: readonly DesignNode[],
  railNodeId: string,
): HorizontalSceneTransitionOptions | null {
  const marker = clip.scrollTrigger?.sceneTransition;
  if (marker?.type !== 'horizontal-rail' || marker.railNodeId !== railNodeId ||
    !Number.isFinite(clip.durationMs) || clip.durationMs <= 0) {
    return null;
  }
  const rail = nodes.find((node) => node.id === railNodeId);
  if (!rail || (rail.type !== 'frame' && rail.type !== 'group')) return null;
  const scenes = sortVisibleScenes(nodes, rail.id);
  if (scenes.length < 2) return null;
  const railTracks = clip.tracks.filter((track) => track.targetNodeId === rail.id && track.property === 'x');
  if (railTracks.length !== 1) return null;
  const keyframes = [...railTracks[0].keyframes].sort((a, b) => a.timeMs - b.timeMs);
  if (keyframes.length < scenes.length + 1) return null;

  const matchesByScene = scenes.map((scene) =>
    keyframes.filter((frame) => Math.abs(Number(frame.value) - round2(rail.x - scene.x)) <= 0.05),
  );
  if (matchesByScene.some((matches) => matches.length === 0)) return null;
  if (Math.abs(matchesByScene[0][0].timeMs) > 1) return null;
  const finalSceneFrames = matchesByScene[matchesByScene.length - 1];
  if (Math.abs(finalSceneFrames[finalSceneFrames.length - 1].timeMs - clip.durationMs) > 1) return null;

  const perScene: Record<string, HorizontalSceneTimingOverride> = {};
  let firstTravelPercent = optionsTravelFallback(clip.durationMs, matchesByScene[1][0].timeMs - matchesByScene[0][matchesByScene[0].length - 1].timeMs);
  for (let index = 0; index < scenes.length; index += 1) {
    const matches = matchesByScene[index];
    const arrival = matches[0];
    const dwellEnd = matches[matches.length - 1];
    const dwellPercent = round2(((dwellEnd.timeMs - arrival.timeMs) / clip.durationMs) * 100);
    if (!Number.isFinite(dwellPercent) || dwellPercent < 0 || dwellPercent > 70) return null;
    const override: HorizontalSceneTimingOverride = { dwellPercent };
    if (index > 0) {
      const previousMatches = matchesByScene[index - 1];
      const previousDwellEnd = previousMatches[previousMatches.length - 1];
      const enterDurationPercent = round2(((arrival.timeMs - previousDwellEnd.timeMs) / clip.durationMs) * 100);
      if (!Number.isFinite(enterDurationPercent) || enterDurationPercent < 1 || enterDurationPercent > 60) return null;
      override.enterDurationPercent = enterDurationPercent;
      override.enterEasing = arrival.easing;
      if (index === 1) firstTravelPercent = enterDurationPercent;
    }
    perScene[scenes[index].id] = override;
  }

  return { travelPercent: firstTravelPercent, perScene };
}

function optionsTravelFallback(durationMs: number, travelMs: number): number {
  if (!Number.isFinite(travelMs) || travelMs <= 0) return 16;
  return round2((travelMs / durationMs) * 100);
}

function toUniqueKeyframes(
  frames: Array<{ timeMs: number; value: number; easing: AnimationEasing }>,
): Array<{ timeMs: number; value: number; easing: AnimationEasing }> {
  const byTime = new Map<number, { value: number; easing: AnimationEasing }>();
  for (const frame of frames) {
    byTime.set(frame.timeMs, {
      value: round2(frame.value),
      easing: frame.easing,
    });
  }
  return [...byTime.entries()]
    .sort(([a], [b]) => a - b)
    .map(([timeMs, frame]) => ({ timeMs, ...frame }));
}

/**
 * Converts a nested Frame rail into a vertical-scroll-driven horizontal scene journey.
 * Without options it preserves the original linear transition. With options it creates
 * native X keyframes for scene dwell, per-scene incoming easing and transitions.
 *
 * The final scene must align with the rail's measured overflow so the runtime's
 * browser-measured scroll distance and the generated native track finish together.
 */
export function buildHorizontalSceneTransitionClip(
  clip: AnimationClip,
  nodes: readonly DesignNode[],
  railNodeId: string,
  options?: HorizontalSceneTransitionOptions,
): HorizontalSceneTransitionResult {
  if (!Number.isFinite(clip.durationMs) || clip.durationMs < 100) {
    return failed('Durasi clip minimal 100 ms untuk membuat scene journey yang stabil.');
  }

  const rail = nodes.find((node) => node.id === railNodeId);
  if (!rail || (rail.type !== 'frame' && rail.type !== 'group')) {
    return failed('Pilih Frame atau Group yang menjadi rail scene.');
  }
  if (rail.onCanvas === false || !rail.visible) {
    return failed('Rail scene harus terlihat dan berada di Canvas.');
  }
  if (![rail.x, rail.width, rail.height].every(Number.isFinite) || rail.width <= 0 || rail.height <= 0) {
    return failed('Ukuran dan posisi rail harus berupa angka valid yang lebih besar dari nol.');
  }

  const viewport = nodes.find((node) => node.id === rail.parentId);
  if (!viewport || viewport.type !== 'frame' || viewport.parentId != null) {
    return failed('Rail harus menjadi anak langsung dari root Frame viewport.');
  }
  if (
    viewport.onCanvas === false ||
    !viewport.visible ||
    ![viewport.x, viewport.y, viewport.width, viewport.height].every(Number.isFinite) ||
    viewport.width <= 0 ||
    viewport.height <= 0
  ) {
    return failed('Root Frame viewport harus terlihat dan memiliki ukuran valid.');
  }

  const scenes = sortVisibleScenes(nodes, rail.id);
  if (scenes.length < 2) {
    return failed('Rail harus berisi minimal dua child Frame/Section.');
  }
  if (scenes.length > MAX_HORIZONTAL_SCENES) {
    return failed(`Rail memiliki ${scenes.length} scene. Batas aman adalah ${MAX_HORIZONTAL_SCENES} scene per journey.`);
  }
  if (
    scenes.some((scene) =>
      ![scene.x, scene.y, scene.width, scene.height].every(Number.isFinite) ||
      scene.width <= 0 ||
      scene.height <= 0
    )
  ) {
    return failed('Setiap Frame scene harus memiliki geometri valid dan ukuran lebih besar dari nol.');
  }
  if (scenes[0].x < -0.5 || scenes[0].x > 0.5) {
    return failed('Frame scene pertama harus dimulai dari X = 0 pada rail.');
  }
  for (let index = 1; index < scenes.length; index += 1) {
    const previous = scenes[index - 1];
    const current = scenes[index];
    if (current.x < previous.x + previous.width - 0.5) {
      return failed(`Frame scene "${current.name}" bertumpuk dengan "${previous.name}". Atur ulang urutan dan posisi horizontal scene.`);
    }
  }

  const contentRight = Math.max(0, ...scenes.map((scene) => scene.x + scene.width));
  const travelDistancePx = round2(contentRight - viewport.width);
  if (!Number.isFinite(travelDistancePx) || travelDistancePx <= 0) {
    return failed('Lebar seluruh scene belum melebihi lebar viewport.');
  }
  const lastScene = scenes[scenes.length - 1];
  if (Math.abs(lastScene.x - travelDistancePx) > 0.5) {
    return failed(
      `Scene terakhir "${lastScene.name}" tidak sejajar dengan akhir rail. Pastikan lebar Frame terakhir sama dengan viewport agar scene terakhir tampil utuh saat perjalanan selesai.`,
    );
  }
  if (Math.abs(rail.width - contentRight) > Math.max(1, contentRight * 0.001)) {
    return failed('Lebar Frame rail harus sama dengan ujung kanan scene terakhir agar jarak scroll dan jarak animasi tetap sinkron.');
  }

  const existingRailXTracks = clip.tracks.filter(
    (track) => track.targetNodeId === rail.id && track.property === 'x',
  );
  const ownsExistingJourney =
    clip.scrollTrigger?.sceneTransition?.type === 'horizontal-rail' &&
    clip.scrollTrigger.sceneTransition.railNodeId === rail.id;
  if (existingRailXTracks.length > 0 && (!ownsExistingJourney || existingRailXTracks.length !== 1)) {
    return failed('Rail memiliki X track yang bukan satu-satunya track milik journey ini. Track custom tidak akan ditimpa.');
  }
  const existingJourneyTrack = ownsExistingJourney ? existingRailXTracks[0] : undefined;

  let schedule: HorizontalSceneScheduleResult | null = null;
  if (options) {
    schedule = resolveHorizontalSceneSchedule(
      scenes.map((scene) => scene.id),
      options,
    );
    if (!schedule.ok) return failed(schedule.reason);
  }

  const durationMs = clip.durationMs;
  const at = (percent: number) => Math.max(0, Math.min(durationMs, Math.round(durationMs * percent / 100)));
  const keyframes: Array<{ timeMs: number; value: number; easing: AnimationEasing }> = [
    { timeMs: 0, value: rail.x, easing: 'linear' },
  ];

  if (!schedule) {
    keyframes.push({
      timeMs: durationMs,
      value: round2(rail.x - travelDistancePx),
      easing: 'linear',
    });
  } else {
    for (const sceneTiming of schedule.scenes) {
      const scene = scenes[sceneTiming.index];
      const alignedRailX = round2(rail.x - scene.x);
      if (sceneTiming.index > 0) {
        keyframes.push({
          timeMs: at(sceneTiming.enterEndPercent),
          value: alignedRailX,
          easing: sceneTiming.enterEasing,
        });
      }
      if (sceneTiming.dwellEndPercent > sceneTiming.dwellStartPercent) {
        keyframes.push({
          timeMs: at(sceneTiming.dwellEndPercent),
          value: alignedRailX,
          easing: 'linear',
        });
      }
    }
    if (schedule.scenes[schedule.scenes.length - 1].dwellEndPercent < 100) {
      return failed('Jadwal scene harus berakhir tepat di 100% agar rail berhenti pada scene terakhir.');
    }
  }

  const track: AnimationTrack = {
    id: existingJourneyTrack?.id ?? createMotionId('track'),
    targetNodeId: rail.id,
    property: 'x',
    keyframes: toUniqueKeyframes(keyframes).map((frame) => ({
      id: createMotionId('kf'),
      ...frame,
    })),
  };
  const nextTracks = existingJourneyTrack
    ? clip.tracks.map((currentTrack) => currentTrack.id === existingJourneyTrack.id ? track : currentTrack)
    : [...clip.tracks, track];

  const currentPin = clip.scrollTrigger?.pin;
  const now = new Date().toISOString();
  const nextClip: AnimationClip = {
    ...clip,
    autoplay: false,
    loop: false,
    tracks: nextTracks,
    scrollTrigger: {
      enabled: true,
      axis: 'vertical',
      triggerNodeId: viewport.id,
      start: { triggerEdge: 'start', viewportEdge: 'start' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
      pin: {
        enabled: true,
        scope: 'section',
        targetNodeId: viewport.id,
        topPx: currentPin?.topPx ?? 0,
        zIndex: currentPin?.zIndex ?? 1000,
        releaseSpacing: true,
      },
      sceneTransition: { type: 'horizontal-rail', railNodeId: rail.id },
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
    scheduled: Boolean(schedule),
    transitionCount: Math.max(0, scenes.length - 1),
    updatedExisting: Boolean(existingJourneyTrack),
  };
}
