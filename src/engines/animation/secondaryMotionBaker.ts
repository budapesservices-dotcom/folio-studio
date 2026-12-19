import type {
  AnimationClip,
  BoneAnimationKeyframe,
  BoneAnimationTrack,
  RigDefinition,
} from '../../core/document/types';
import type { RigSecondaryMotionState } from '../rig/secondaryMotionKernel';
import { stepRigSecondaryMotion } from './secondaryMotion';
import { evaluateClipBonePosesAtTime } from './boneAnimation';

export interface BakeSecondaryMotionOptions {
  /** Output sample cadence in milliseconds. Defaults to 1000/60. */
  readonly frameStepMs?: number;
  /** Warmup loops reduce spring discontinuity for looping clips. Defaults to 2. */
  readonly warmupLoopCount?: number;
  /** Hard guard for all warmup and output simulation samples. Defaults to 12000. */
  readonly maxFrames?: number;
}

export interface BakeSecondaryMotionResult {
  readonly clip: AnimationClip;
  readonly sampledFrameCount: number;
  readonly bakedTrackCount: number;
  readonly warmupLoopCount: number;
  readonly changed: boolean;
}

interface BakeTarget {
  readonly rigId: string;
  readonly boneId: string;
  readonly existingTrack?: BoneAnimationTrack;
}

const DEFAULT_FRAME_STEP_MS = 1000 / 60;
const DEFAULT_WARMUP_LOOP_COUNT = 2;
const DEFAULT_MAX_FRAMES = 12000;
const MAX_WARMUP_LOOP_COUNT = 8;
const MAX_ABSOLUTE_BAKE_FRAMES = 120000;
// The canonical spring kernel accepts at most eight 120 Hz substeps per call.
const MAX_FRAME_STEP_MS = (1000 / 120) * 8;
const MAX_TIME_EPSILON_MS = 1e-7;

function finite(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function pairKey(rigId: string, boneId: string): string {
  return rigId + '\u0000' + boneId;
}

function buildSampleTimes(durationMs: number, frameStepMs: number): number[] {
  const times = [0];
  for (let timeMs = frameStepMs; timeMs < durationMs - MAX_TIME_EPSILON_MS; timeMs += frameStepMs) {
    times.push(timeMs);
  }
  times.push(durationMs);
  return times;
}

function collectBakeTargets(
  clip: AnimationClip,
  rigs: readonly RigDefinition[],
): BakeTarget[] {
  const animatedRigIds = new Set((clip.boneTracks ?? []).map((track) => track.rigId));
  if (animatedRigIds.size === 0) return [];

  const existingTracksByKey = new Map(
    (clip.boneTracks ?? []).map((track) => [pairKey(track.rigId, track.boneId), track] as const),
  );
  const targets: BakeTarget[] = [];

  for (const rig of rigs) {
    if (!animatedRigIds.has(rig.id)) continue;
    for (const bone of rig.bones) {
      if (
        bone.capabilities?.elasticSpring !== true ||
        (bone.joint.type !== 'hinge' && bone.joint.type !== 'free')
      ) continue;
      targets.push({
        rigId: rig.id,
        boneId: bone.id,
        existingTrack: existingTracksByKey.get(pairKey(rig.id, bone.id)),
      });
    }
  }
  return targets;
}

function createGeneratedTrackId(
  clipId: string,
  targetIndex: number,
  usedIds: Set<string>,
): string {
  const base = clipId.slice(0, 88) + '-spring-' + targetIndex;
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = base.slice(0, 120 - String(suffix).length) + '-' + suffix;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Bakes the canonical secondary-motion kernel into ordinary bone-track keyframes.
 * The result can use existing static SVG, HTML, and video export paths without
 * requiring a live spring simulation at export time.
 *
 * Every spring-capable hinge/free bone in an animated rig is included, even when
 * that bone has no authored track of its own. Non-spring tracks and source objects
 * are preserved. The function uses the same kernel as live playback and CSP-safe
 * runtimes; it does not introduce a second spring implementation or schema.
 */
export function bakeSecondaryMotionIntoClip(
  clip: AnimationClip,
  rigs: readonly RigDefinition[],
  options: BakeSecondaryMotionOptions = {},
): BakeSecondaryMotionResult {
  if (!Number.isFinite(clip.durationMs) || clip.durationMs <= 0) {
    throw new RangeError('Secondary motion bake requires a finite positive clip duration.');
  }

  const frameStepMs = Math.max(1, finite(options.frameStepMs, DEFAULT_FRAME_STEP_MS));
  if (frameStepMs > MAX_FRAME_STEP_MS) {
    throw new RangeError(
      'Secondary motion frameStepMs exceeds the canonical spring kernel substep limit.',
    );
  }

  const requestedWarmup = Math.floor(finite(options.warmupLoopCount, DEFAULT_WARMUP_LOOP_COUNT));
  const warmupLoopCount = clip.loop
    ? Math.min(MAX_WARMUP_LOOP_COUNT, Math.max(0, requestedWarmup))
    : 0;
  const maxFrames = Math.floor(finite(options.maxFrames, DEFAULT_MAX_FRAMES));
  if (maxFrames < 2) {
    throw new RangeError('Secondary motion bake maxFrames must be at least 2.');
  }
  if (maxFrames > MAX_ABSOLUTE_BAKE_FRAMES) {
    throw new RangeError(
      'Secondary motion bake maxFrames cannot exceed ' + MAX_ABSOLUTE_BAKE_FRAMES + '.',
    );
  }

  const targets = collectBakeTargets(clip, rigs);
  if (targets.length === 0) {
    return {
      clip,
      sampledFrameCount: 0,
      bakedTrackCount: 0,
      warmupLoopCount: 0,
      changed: false,
    };
  }

  const totalPasses = warmupLoopCount + 1;
  const estimatedInteriorSamples = Math.max(
    0,
    Math.ceil(Math.max(0, clip.durationMs - MAX_TIME_EPSILON_MS) / frameStepMs) - 1,
  );
  const estimatedFrameCount = estimatedInteriorSamples + 2;
  if (
    !Number.isFinite(estimatedFrameCount) ||
    estimatedFrameCount * totalPasses > maxFrames
  ) {
    throw new RangeError(
      'Secondary motion bake exceeds maxFrames (' + maxFrames +
      '). Increase frameStepMs or maxFrames.',
    );
  }

  const sampleTimes = buildSampleTimes(clip.durationMs, frameStepMs);
  if (sampleTimes.length * totalPasses > maxFrames) {
    throw new RangeError(
      'Secondary motion bake exceeds maxFrames (' + maxFrames +
      '). Increase frameStepMs or maxFrames.',
    );
  }

  const framesByKey = new Map<string, BoneAnimationKeyframe[]>(
    targets.map((target) => [pairKey(target.rigId, target.boneId), []] as const),
  );
  const usedTrackIds = new Set((clip.boneTracks ?? []).map((track) => track.id));
  let runtimeState: RigSecondaryMotionState | undefined;
  let sampledFrameCount = 0;

  for (let cycle = 0; cycle < totalPasses; cycle += 1) {
    let previousTimeMs = 0;
    for (let frameIndex = 0; frameIndex < sampleTimes.length; frameIndex += 1) {
      const timeMs = sampleTimes[frameIndex];
      const deltaMs = cycle === 0 && frameIndex === 0
        ? 0
        : frameIndex === 0
          ? sampleTimes[1] - sampleTimes[0]
          : timeMs - previousTimeMs;
      const sourcePoses = evaluateClipBonePosesAtTime(clip, timeMs, { exactTime: true });
      const evaluated = stepRigSecondaryMotion(rigs, sourcePoses, runtimeState, deltaMs);
      runtimeState = evaluated.state;
      sampledFrameCount += 1;
      previousTimeMs = timeMs;

      if (cycle !== totalPasses - 1) continue;
      for (let targetIndex = 0; targetIndex < targets.length; targetIndex += 1) {
        const target = targets[targetIndex];
        const pose = evaluated.posesByRigId[target.rigId]?.[target.boneId];
        if (!pose) continue;
        const frames = framesByKey.get(pairKey(target.rigId, target.boneId));
        if (!frames) continue;
        frames.push({
          id: 'spring-' + targetIndex + '-' + frameIndex,
          timeMs,
          pose: { ...pose },
          easing: 'linear',
        });
      }
    }
  }

  const bakedByKey = new Map<string, BoneAnimationTrack>();
  const generatedTracks: BoneAnimationTrack[] = [];
  for (let targetIndex = 0; targetIndex < targets.length; targetIndex += 1) {
    const target = targets[targetIndex];
    const key = pairKey(target.rigId, target.boneId);
    const keyframes = framesByKey.get(key) ?? [];
    if (keyframes.length < 2) continue;

    const track: BoneAnimationTrack = {
      ...(target.existingTrack ?? {
        id: createGeneratedTrackId(clip.id, targetIndex, usedTrackIds),
        rigId: target.rigId,
        boneId: target.boneId,
      }),
      keyframes,
    };
    bakedByKey.set(key, track);
    if (!target.existingTrack) generatedTracks.push(track);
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

  const originalTracks = clip.boneTracks ?? [];
  const boneTracks = originalTracks.map((track) =>
    bakedByKey.get(pairKey(track.rigId, track.boneId)) ?? track,
  );
  boneTracks.push(...generatedTracks);

  return {
    clip: { ...clip, boneTracks },
    sampledFrameCount,
    bakedTrackCount: bakedByKey.size,
    warmupLoopCount,
    changed: true,
  };
}
