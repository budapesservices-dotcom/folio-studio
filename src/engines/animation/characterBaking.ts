/**
 * Bake the native interactive character runtime into standard FOLIO animation.
 *
 * Physics root motion, facial controls, secondary springs, and authored bone
 * animation become ordinary AnimationClip node/bone tracks. The result therefore
 * reuses the existing Live Preview, Video/GIF/PNG, React/HTML and Motion JSON
 * evaluators rather than introducing a second export-only playback engine.
 */
import type {
  AnimationClip,
  AnimationKeyframe,
  AnimationTrack,
  RigDefinition,
} from '../../core/document/types';
import type { NativeCharacterRuntimeResult } from '../rig/nativeCharacterRuntime';
import { recordRigPoseSnapshotInClip } from './boneAnimation';

export interface CharacterRuntimeBakeFrame {
  readonly timeMs: number;
  readonly result: NativeCharacterRuntimeResult;
}

export interface BakeNativeCharacterFramesOptions {
  /** Optional DesignNode ID whose x/y channels represent the character body root. */
  readonly rootNodeId?: string;
  /** Keep root movement out of the clip when the character is driven by a separate host. */
  readonly includeRootMotion?: boolean;
  readonly easing?: AnimationKeyframe['easing'];
}

function createTrackId(clipId: string, nodeId: string, property: 'x' | 'y'): string {
  return ('character-bake-' + clipId + '-' + nodeId + '-' + property).slice(0, 128);
}

function createKeyframeId(trackId: string, timeMs: number): string {
  return (trackId + '-kf-' + timeMs).slice(0, 128);
}

function upsertRootMotionTrack(
  clip: AnimationClip,
  nodeId: string,
  property: 'x' | 'y',
  values: readonly { timeMs: number; value: number }[],
  easing: AnimationKeyframe['easing'],
): AnimationClip {
  const existing = clip.tracks.find((track) =>
    track.targetNodeId === nodeId && track.property === property,
  );
  const trackId = existing?.id ?? createTrackId(clip.id, nodeId, property);
  const byTime = new Map<number, AnimationKeyframe>();
  for (const keyframe of existing?.keyframes ?? []) byTime.set(keyframe.timeMs, keyframe);

  for (const entry of values) {
    const timeMs = Math.max(0, Math.min(clip.durationMs, Math.round(entry.timeMs)));
    if (!Number.isFinite(entry.value)) continue;
    byTime.set(timeMs, {
      id: createKeyframeId(trackId, timeMs),
      timeMs,
      value: entry.value,
      easing,
    });
  }

  const nextTrack: AnimationTrack = {
    id: trackId,
    targetNodeId: nodeId,
    property,
    keyframes: [...byTime.values()].sort((a, b) => a.timeMs - b.timeMs),
  };
  return {
    ...clip,
    tracks: existing
      ? clip.tracks.map((track) => track.id === existing.id ? nextTrack : track)
      : [...clip.tracks, nextTrack],
  };
}

/**
 * Records chronological runtime snapshots into an existing clip. At least one
 * sample is required. Times are clamped to the clip duration; duplicate times
 * resolve deterministically to the last supplied frame.
 */
export function bakeNativeCharacterFramesIntoClip(
  clip: AnimationClip,
  rig: RigDefinition,
  frames: readonly CharacterRuntimeBakeFrame[],
  options: BakeNativeCharacterFramesOptions = {},
): AnimationClip {
  if (frames.length === 0) return clip;

  const byTime = new Map<number, CharacterRuntimeBakeFrame>();
  for (const frame of frames) {
    if (!Number.isFinite(frame.timeMs)) continue;
    const timeMs = Math.max(0, Math.min(clip.durationMs, Math.round(frame.timeMs)));
    byTime.set(timeMs, frame);
  }
  const ordered = [...byTime.entries()].sort((a, b) => a[0] - b[0]);
  let nextClip = clip;

  for (const [timeMs, frame] of ordered) {
    nextClip = recordRigPoseSnapshotInClip(
      nextClip,
      rig,
      timeMs,
      { [rig.id]: frame.result.rigPoses },
      { easing: options.easing ?? 'linear' },
    );
  }

  if (options.rootNodeId && options.includeRootMotion !== false) {
    const rootValuesX = ordered.map(([timeMs, frame]) => ({
      timeMs,
      value: frame.result.state.physics.x,
    }));
    const rootValuesY = ordered.map(([timeMs, frame]) => ({
      timeMs,
      value: frame.result.state.physics.y,
    }));
    nextClip = upsertRootMotionTrack(
      nextClip,
      options.rootNodeId,
      'x',
      rootValuesX,
      options.easing ?? 'linear',
    );
    nextClip = upsertRootMotionTrack(
      nextClip,
      options.rootNodeId,
      'y',
      rootValuesY,
      options.easing ?? 'linear',
    );
  }

  return {
    ...nextClip,
    updatedAt: new Date().toISOString(),
  };
}
