import type {
  AnimationClip,
  AnimationStateMachine,
  AnimationStateNode,
  BonePose,
  RigDefinition,
} from '../../core/document/types';
import { evaluateBoneTrackAtTime } from './boneAnimation';
import { evaluateEasing } from './easing';
import { resolveBlend2DWeights } from './blendSpace2D';
import {
  resolveStateEffectiveLoop,
  type StateMachineInterruptedBlendDescriptor,
  type StateMachineRuntimeState,
} from './stateMachine';

export interface CharacterRootMotionDelta {
  readonly x: number;
  readonly y: number;
}

interface WeightedRootClip {
  readonly clip: AnimationClip;
  readonly weight: number;
}

const ZERO_POINT: CharacterRootMotionDelta = Object.freeze({ x: 0, y: 0 });

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
}

function readClipRootPoint(
  clip: AnimationClip | undefined,
  rigId: string,
  rootBoneId: string,
  timeMs: number,
): CharacterRootMotionDelta {
  const track = clip?.boneTracks?.find((entry) =>
    entry.rigId === rigId && entry.boneId === rootBoneId,
  );
  const pose = track ? evaluateBoneTrackAtTime(track, timeMs) : null;
  return {
    x: Number.isFinite(pose?.translateX) ? pose?.translateX ?? 0 : 0,
    y: Number.isFinite(pose?.translateY) ? pose?.translateY ?? 0 : 0,
  };
}

function resolveStateRootClips(
  state: AnimationStateNode,
  machine: AnimationStateMachine,
  clipsById: ReadonlyMap<string, AnimationClip>,
  parameters: Readonly<Record<string, boolean | number>>,
): WeightedRootClip[] {
  if (state.blend2D) {
    return resolveBlend2DWeights(
      state.blend2D,
      machine.parameters,
      parameters,
    ).flatMap(({ entry, weight }) => {
      const clip = clipsById.get(entry.clipId);
      return clip && weight > 0 ? [{ clip, weight }] : [];
    });
  }

  if (state.blend1D) {
    const parameter = machine.parameters.find((entry) =>
      entry.id === state.blend1D?.parameterId && entry.type === 'number',
    );
    const raw = parameters[state.blend1D.parameterId];
    const value = typeof raw === 'number' && Number.isFinite(raw)
      ? raw
      : parameter?.type === 'number' ? parameter.defaultValue : state.blend1D.entries[0]?.threshold ?? 0;
    const entries = [...state.blend1D.entries].sort((a, b) => a.threshold - b.threshold);
    if (entries.length === 0) return [];
    if (entries.length === 1 || value <= entries[0].threshold) {
      const clip = clipsById.get(entries[0].clipId);
      return clip ? [{ clip, weight: 1 }] : [];
    }
    const last = entries[entries.length - 1];
    if (value >= last.threshold) {
      const clip = clipsById.get(last.clipId);
      return clip ? [{ clip, weight: 1 }] : [];
    }
    for (let i = 0; i < entries.length - 1; i += 1) {
      const left = entries[i];
      const right = entries[i + 1];
      if (value < left.threshold || value > right.threshold) continue;
      const span = right.threshold - left.threshold;
      const alpha = span > 0 ? clamp((value - left.threshold) / span, 0, 1) : 0;
      const leftClip = clipsById.get(left.clipId);
      const rightClip = clipsById.get(right.clipId);
      const result: WeightedRootClip[] = [];
      if (leftClip && alpha < 1) result.push({ clip: leftClip, weight: 1 - alpha });
      if (rightClip && alpha > 0) result.push({ clip: rightClip, weight: alpha });
      return result;
    }
    return [];
  }

  const clip = state.clipId ? clipsById.get(state.clipId) : undefined;
  return clip ? [{ clip, weight: 1 }] : [];
}

function stateLoops(
  state: AnimationStateNode,
  clips: readonly WeightedRootClip[],
  machine: AnimationStateMachine,
): boolean {
  if (state.playbackMode === 'loop') return true;
  if (state.playbackMode === 'once' || state.playbackMode === 'hold') return false;
  if (state.blend1D || state.blend2D) {
    return clips.length > 0 && clips.every(({ clip }) => resolveStateEffectiveLoop(state, clip));
  }
  return clips.length > 0 && resolveStateEffectiveLoop(state, clips[0].clip);
}

function sampleWeightedStatePoint(
  state: AnimationStateNode,
  stateTimeMs: number,
  machine: AnimationStateMachine,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rig: RigDefinition,
  parameters: Readonly<Record<string, boolean | number>>,
  loopOverride?: boolean,
): CharacterRootMotionDelta {
  const weightedClips = resolveStateRootClips(state, machine, clipsById, parameters);
  if (weightedClips.length === 0) return ZERO_POINT;
  const durationMs = Math.max(1, ...weightedClips.map(({ clip }) => clip.durationMs));
  const safeTime = Number.isFinite(stateTimeMs) ? stateTimeMs : 0;
  const shouldLoop = loopOverride ?? stateLoops(state, weightedClips, machine);
  const cycle = shouldLoop ? Math.floor(safeTime / durationMs) : 0;
  const normalizedTime = shouldLoop
    ? ((safeTime % durationMs) + durationMs) % durationMs
    : clamp(safeTime, 0, durationMs);
  let x = 0;
  let y = 0;
  let totalWeight = 0;

  for (const { clip, weight } of weightedClips) {
    if (!(weight > 0) || !Number.isFinite(weight)) continue;
    const clipTime = durationMs > 0
      ? normalizedTime / durationMs * clip.durationMs
      : 0;
    const local = readClipRootPoint(clip, rig.id, rig.rootBoneId, clipTime);
    let sampleX = local.x;
    let sampleY = local.y;
    if (shouldLoop && cycle !== 0) {
      const start = readClipRootPoint(clip, rig.id, rig.rootBoneId, 0);
      const end = readClipRootPoint(clip, rig.id, rig.rootBoneId, clip.durationMs);
      sampleX += cycle * (end.x - start.x);
      sampleY += cycle * (end.y - start.y);
    }
    x += sampleX * weight;
    y += sampleY * weight;
    totalWeight += weight;
  }

  if (totalWeight <= 0) return ZERO_POINT;
  return { x: x / totalWeight, y: y / totalWeight };
}

function sampleDirectClipPoint(
  clipId: string | null,
  timeMs: number,
  shouldLoop: boolean,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rig: RigDefinition,
): CharacterRootMotionDelta {
  const clip = clipId ? clipsById.get(clipId) : undefined;
  if (!clip) return ZERO_POINT;
  const duration = Math.max(1, clip.durationMs);
  const safeTime = Number.isFinite(timeMs) ? timeMs : 0;
  const cycle = shouldLoop ? Math.floor(safeTime / duration) : 0;
  const localTime = shouldLoop
    ? ((safeTime % duration) + duration) % duration
    : clamp(safeTime, 0, duration);
  const point = readClipRootPoint(clip, rig.id, rig.rootBoneId, localTime);
  if (cycle === 0) return point;
  const start = readClipRootPoint(clip, rig.id, rig.rootBoneId, 0);
  const end = readClipRootPoint(clip, rig.id, rig.rootBoneId, clip.durationMs);
  return {
    x: point.x + cycle * (end.x - start.x),
    y: point.y + cycle * (end.y - start.y),
  };
}

function resolveState(
  machine: AnimationStateMachine,
  stateId: string | null | undefined,
): AnimationStateNode | undefined {
  return stateId ? machine.states.find((state) => state.id === stateId) : undefined;
}

function sampleStateReference(
  machine: AnimationStateMachine,
  stateId: string | null | undefined,
  clipId: string | null,
  timeMs: number,
  shouldLoop: boolean,
  parameters: Readonly<Record<string, boolean | number>>,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rig: RigDefinition,
): CharacterRootMotionDelta {
  const state = resolveState(machine, stateId);
  if (state) {
    return sampleWeightedStatePoint(
      state,
      timeMs * (state.speed ?? 1),
      machine,
      clipsById,
      rig,
      parameters,
      shouldLoop,
    );
  }
  return sampleDirectClipPoint(clipId, timeMs, shouldLoop, clipsById, rig);
}

function blendPoints(
  from: CharacterRootMotionDelta,
  to: CharacterRootMotionDelta,
  alpha: number,
): CharacterRootMotionDelta {
  const t = clamp(alpha, 0, 1);
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  };
}

function sampleInterruptedBlendPoint(
  descriptor: StateMachineInterruptedBlendDescriptor,
  offsetMs: number,
  machine: AnimationStateMachine,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rig: RigDefinition,
): CharacterRootMotionDelta {
  const from = sampleStateReference(
    machine,
    descriptor.fromStateId,
    descriptor.fromClipId,
    descriptor.fromTimeMs + offsetMs,
    descriptor.fromLoop,
    descriptor.fromParameters ?? {},
    clipsById,
    rig,
  );
  const to = sampleStateReference(
    machine,
    descriptor.toStateId,
    descriptor.toClipId,
    descriptor.toTimeMs + offsetMs,
    descriptor.toLoop,
    descriptor.toParameters ?? {},
    clipsById,
    rig,
  );
  return blendPoints(from, to, descriptor.alpha);
}

function sampleRuntimeRootPoint(
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rig: RigDefinition,
  offsetMs: number,
): CharacterRootMotionDelta {
  if (runtimeState.exited) return ZERO_POINT;
  const transition = runtimeState.activeTransition;
  if (transition) {
    let fromPoint = ZERO_POINT;
    if (transition.fromFrozenPose) {
      const pose = transition.fromFrozenPose.bonePoses[rig.id]?.[rig.rootBoneId];
      fromPoint = {
        x: Number.isFinite(pose?.translateX) ? pose?.translateX ?? 0 : 0,
        y: Number.isFinite(pose?.translateY) ? pose?.translateY ?? 0 : 0,
      };
    } else if (transition.fromInterruptedBlend) {
      fromPoint = sampleInterruptedBlendPoint(
        transition.fromInterruptedBlend,
        offsetMs,
        machine,
        clipsById,
        rig,
      );
    } else {
      const fromState = resolveState(machine, transition.fromStateId);
      fromPoint = fromState
        ? sampleWeightedStatePoint(
            fromState,
            (transition.fromStateTimeMs + offsetMs) * (fromState.speed ?? 1),
            machine,
            clipsById,
            rig,
            runtimeState.parameters,
            transition.fromStateLoop,
          )
        : sampleDirectClipPoint(
            transition.fromClipId,
            transition.fromStateTimeMs + offsetMs,
            transition.fromStateLoop,
            clipsById,
            rig,
          );
    }

    const toState = resolveState(machine, transition.toStateId);
    const toPoint = toState
      ? sampleWeightedStatePoint(
          toState,
          (transition.toStateTimeMs + offsetMs) * (toState.speed ?? 1),
          machine,
          clipsById,
          rig,
          runtimeState.parameters,
          transition.toStateLoop,
        )
      : sampleDirectClipPoint(
          transition.toClipId,
          transition.toStateTimeMs + offsetMs,
          transition.toStateLoop,
          clipsById,
          rig,
        );
    const progress = transition.durationMs > 0
      ? clamp(
          evaluateEasing(transition.easing, (transition.elapsedMs + offsetMs) / transition.durationMs),
          0,
          1,
        )
      : 1;
    return blendPoints(fromPoint, toPoint, progress);
  }

  const state = resolveState(machine, runtimeState.activeStateId);
  if (!state) return ZERO_POINT;
  return sampleWeightedStatePoint(
    state,
    (runtimeState.activeStateTimeMs + offsetMs) * (state.speed ?? 1),
    machine,
    clipsById,
    rig,
    runtimeState.parameters,
    resolveStateEffectiveLoop(state, clipsById.get(state.clipId ?? '') ?? {
      id: '__root-motion-empty__',
      durationMs: Math.max(1, ...Array.from(clipsById.values(), (clip) => clip.durationMs)),
      loop: false,
    } as AnimationClip),
  );
}

/**
 * Samples the active root-bone translation at the start and end of a playback tick.
 * Blend States, 2D Blend Spaces, active cross-fades, and looping clips all contribute.
 * Returns world-space displacement in document units; the canonical Character Physics
 * kernel consumes this once and reports applied/blocked portions separately.
 */
export function sampleCharacterRootMotionDelta(
  rig: RigDefinition,
  clips: readonly AnimationClip[],
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  deltaMs: number,
): CharacterRootMotionDelta {
  if (!(deltaMs > 0) || !Number.isFinite(deltaMs) || runtimeState.exited) return ZERO_POINT;
  const clipsById = new Map(clips.map((clip) => [clip.id, clip]));
  const start = sampleRuntimeRootPoint(machine, runtimeState, clipsById, rig, 0);
  const end = sampleRuntimeRootPoint(machine, runtimeState, clipsById, rig, deltaMs);
  const radians = ((rig.rootAnchor.rotationDeg ?? 0) * Math.PI) / 180;
  const localX = end.x - start.x;
  const localY = end.y - start.y;
  return {
    x: localX * Math.cos(radians) - localY * Math.sin(radians),
    y: localX * Math.sin(radians) + localY * Math.cos(radians),
  };
}
