import type {
  AnimationClip,
  BoneAnimationKeyframe,
  BoneAnimationTrack,
  RigDefinition,
} from '../../core/document/types';
import { createSecondaryMotionRuntime } from '../rig/secondaryMotion';
import { evaluateClipBonePosesAtTime } from './boneAnimation';

export interface BakeSecondaryMotionOptions {
  /** Sample cadence in milliseconds. Defaults to 1000/60. */
  readonly frameStepMs?: number;
  /** Warmup loops reduce spring discontinuity for looping clips. Defaults to 2. */
  readonly warmupLoopCount?: number;
  /** Hard guard against accidentally generating enormous clips. Defaults to 12000. */
  readonly maxFrames?: number;
  /** Fixed simulation step in milliseconds. Defaults to 1000/120. */
  readonly fixedStepMs?: number;
}

export interface BakeSecondaryMotionResult {
  readonly clip: AnimationClip;
  readonly sampledFrameCount: number;
  readonly bakedTrackCount: number;
  readonly warmupLoopCount: number;
  readonly changed: boolean;
}

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pairKey(rigId: string, boneId: string): string {
  return rigId + '\u0000' + boneId;
}

function buildSampleTimes(durationMs: number, stepMs: number, maxFrames: number): number[] {
  const times: number[] = [];
  for (let time = 0; time < durationMs; time += stepMs) {
    times.push(time);
    if (times.length >= maxFrames) {
      throw new RangeError(`Secondary motion bake exceeds maxFrames (${maxFrames}). Increase frameStepMs or maxFrames.`);
    }
  }
  if (times.length === 0 || times[times.length - 1] !== durationMs) {
    times.push(durationMs);
  }
  if (times.length > maxFrames) {
    throw new RangeError(`Secondary motion bake exceeds maxFrames (${maxFrames}). Increase frameStepMs or maxFrames.`);
  }
  return times;
}

/**
 * Bakes stateful per-bone spring motion into ordinary BoneAnimationTrack keyframes.
 * The resulting clip can use the existing SVG/HTML/video export paths without
 * requiring an active spring runtime at export time.
 *
 * The source clip and rigs are immutable. Only spring-capable bones that already
 * have an authored bone track are baked; non-spring tracks are preserved verbatim.
 */
export function bakeSecondaryMotionIntoClip(
  clip: AnimationClip,
  rigs: readonly RigDefinition[],
  options: BakeSecondaryMotionOptions = {},
): BakeSecondaryMotionResult {
  if (!Number.isFinite(clip.durationMs) || clip.durationMs <= 0) {
    throw new RangeError('Secondary motion bake requires a finite positive clip duration.');
  }

  const frameStepMs = Math.max(1, finite(options.frameStepMs, 1000 / 60));
  const maxFrames = Math.max(2, Math.floor(finite(options.maxFrames, 12000)));
  const warmupLoopCount = clip.loop
    ? Math.max(0, Math.min(8, Math.floor(finite(options.warmupLoopCount, 2))))
    : 0;
  const fixedStepMs = Math.max(1, finite(options.fixedStepMs, 1000 / 120));

  const rigsById = new Map(rigs.map((rig) => [rig.id, rig]));
  const springTracks = (clip.boneTracks ?? []).filter((track) => {
    const rig = rigsById.get(track.rigId);
    const bone = rig?.bones.find((entry) => entry.id === track.boneId);
    return Boolean(bone?.capabilities?.elasticSpring && track.keyframes.length > 0);
  });
  if (springTracks.length === 0) {
    return {
      clip,
      sampledFrameCount: 0,
      bakedTrackCount: 0,
      warmupLoopCount: 0,
      changed: false,
    };
  }

  const sampleTimes = buildSampleTimes(clip.durationMs, frameStepMs, maxFrames);
  const runtime = createSecondaryMotionRuntime({
    fixedStepMs,
    maxSubSteps: 16,
    maxFrameDeltaMs: Math.max(frameStepMs * 2, fixedStepMs),
  });
  const framesByTrack = new Map<string, BoneAnimationKeyframe[]>(
    springTracks.map((track) => [pairKey(track.rigId, track.boneId), []]),
  );
  const totalCycles = warmupLoopCount + 1;
  let sampledFrameCount = 0;

  for (let cycle = 0; cycle < totalCycles; cycle += 1) {
    let previousTime = 0;
    for (let frameIndex = 0; frameIndex < sampleTimes.length; frameIndex += 1) {
      const timeMs = sampleTimes[frameIndex];
      const sourcePoses = evaluateClipBonePosesAtTime(clip, timeMs, { exactTime: true });
      const dtMs = cycle === 0 && frameIndex === 0
        ? 0
        : frameIndex === 0
          ? Math.max(1, sampleTimes[1] - sampleTimes[0])
          : Math.max(0, timeMs - previousTime);
      const evaluatedPoses = runtime.step(rigs, sourcePoses, dtMs);
      sampledFrameCount += 1;
      previousTime = timeMs;

      if (cycle !== totalCycles - 1) continue;
      for (const track of springTracks) {
        const pose = evaluatedPoses[track.rigId]?.[track.boneId];
        if (!pose) continue;
        const frames = framesByTrack.get(pairKey(track.rigId, track.boneId));
        if (!frames) continue;
        frames.push({
          id: `${track.id}-spring-${frameIndex}`,
          timeMs,
          pose: { ...pose },
          easing: 'linear',
        });
      }
    }
  }

  const bakedByKey = new Map<string, BoneAnimationTrack>();
  for (const track of springTracks) {
    const frames = framesByTrack.get(pairKey(track.rigId, track.boneId)) ?? [];
    if (frames.length < 2) continue;
    bakedByKey.set(pairKey(track.rigId, track.boneId), {
      ...track,
      keyframes: frames,
    });
  }
  if (bakedByKey.size === 0) {
    return {
      clip,
      sampledFrameCount,
      bakedTrackCount: 0,
      warmupLoopCount,
      changed: false,
    };
  }

  const boneTracks = (clip.boneTracks ?? []).map((track) =>
    bakedByKey.get(pairKey(track.rigId, track.boneId)) ?? track,
  );
  return {
    clip: { ...clip, boneTracks },
    sampledFrameCount,
    bakedTrackCount: bakedByKey.size,
    warmupLoopCount,
    changed: true,
  };
}
