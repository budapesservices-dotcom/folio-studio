import type {
  AnimationClip,
  ComponentDefinition,
  FolioDocument,
} from '../../../core/document/types';
import type { MotionPoseLayer, MotionPoseMap } from '../runtimeContracts';
import { composeMotionPoseLayers } from '../preparedClip';
import {
  resolveClipSampleTimeMs,
  resolveComponentClipsPlaybackPolicy,
  type ComponentClipPlaybackPolicyOptions,
} from '../clipResolver';
import { evaluateClipAtTime } from './interpolation';
import { applyAnimatedPosesToDocument } from './poseApplication';

export interface EvaluateComponentMotionOptions extends ComponentClipPlaybackPolicyOptions {
  /**
   * Optional explicit subset of clip IDs to evaluate (in canonical `animations` order),
   * overriding `effectiveAutoplay` filtering when explicitly previewing triggered clips.
   */
  readonly clipIds?: ReadonlySet<string>;
}
/**
 * Evaluates all active animation clips owned by a `ComponentDefinition` at `timeMs`
 * using the canonical multi-clip playback policy and `composeMotionPoseLayers`:
 *   - Respects each clip's effective `autoplay` and `loop` flags (`resolveComponentClipsPlaybackPolicy`).
 *   - Evaluates each active clip independently at its own wrapped/clamped local timestamp.
 *   - Composes multiple active clips in canonical `ComponentDefinition.animations` order
 *     (`blendMode: 'override', weight: 1`), so non-conflicting nodes and properties combine
 *     cleanly while later clips deterministically override conflicting properties.
 */
export function evaluateComponentPosesAtTime(
  animations: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateComponentMotionOptions,
): MotionPoseMap {
  const policyEntries = resolveComponentClipsPlaybackPolicy(animations, options);
  if (policyEntries.length === 0) return {};
  const activeEntries = options?.clipIds
    ? policyEntries.filter((entry) => options.clipIds!.has(entry.clip.id))
    : policyEntries.filter((entry) => entry.effectiveAutoplay);
  if (activeEntries.length === 0) return {};
  // Fast path: single active clip avoids intermediate layer array & composition overhead
  if (activeEntries.length === 1) {
    const { clip, effectiveLoop } = activeEntries[0];
    const sampleTime = resolveClipSampleTimeMs(clip.durationMs, timeMs, effectiveLoop);
    return evaluateClipAtTime(clip, sampleTime);
  }
  const layers: MotionPoseLayer[] = [];
  for (let i = 0; i < activeEntries.length; i += 1) {
    const { clip, effectiveLoop } = activeEntries[i];
    const sampleTime = resolveClipSampleTimeMs(clip.durationMs, timeMs, effectiveLoop);
    const poses = evaluateClipAtTime(clip, sampleTime);
    if (Object.keys(poses).length === 0) continue;
    layers.push({
      id: clip.id,
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: 1,
      poses,
    });
  }
  return composeMotionPoseLayers(layers);
}

/**
 * Evaluates ALL active animation clips of a `ComponentDefinition` at `timeMs` and applies
 * the composed `MotionPoseMap` to `document` without mutating the canonical AST.
 */
export function evaluateComponentDocumentAtTime(
  document: FolioDocument,
  animations: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateComponentMotionOptions,
): FolioDocument {
  const poses = evaluateComponentPosesAtTime(animations, timeMs, options);
  if (Object.keys(poses).length === 0) return document;
  return applyAnimatedPosesToDocument(document, poses);
}

export interface EvaluateClipsOptions {
  /** When true, only evaluates clips with `autoplay: true` (default: false). */
  readonly autoplayOnly?: boolean;
  /**
   * When true, samples clips directly at `Math.max(0, timeMs)` without modulo-wrapping
   * looping clips at `timeMs === durationMs` (used by timeline playhead scrubbing).
   */
  readonly exactTime?: boolean;
}

/**
 * Evaluates one or more `AnimationClip`s at `timeMs` using canonical clip order,
 * independent per-clip duration/loop sampling (`resolveClipSampleTimeMs`), and
 * deterministic last-clip-wins composition (`composeMotionPoseLayers`).
 */
export function evaluateClipsAtTime(
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateClipsOptions,
): MotionPoseMap {
  if (!clips || clips.length === 0) return {};
  const activeClips = options?.autoplayOnly
    ? clips.filter(
        (clip) =>
          clip.autoplay &&
          (clip.tracks.length > 0 || (clip.motionPaths !== undefined && clip.motionPaths.length > 0)),
      )
    : clips.filter(
        (clip) =>
          clip.tracks.length > 0 || (clip.motionPaths !== undefined && clip.motionPaths.length > 0),
      );
  if (activeClips.length === 0) return {};
  const exactTime = options?.exactTime === true;
  if (activeClips.length === 1) {
    const clip = activeClips[0];
    const sampleTime = exactTime
      ? Math.max(0, timeMs)
      : resolveClipSampleTimeMs(clip.durationMs, timeMs, clip.loop);
    return evaluateClipAtTime(clip, sampleTime);
  }
  const layers: MotionPoseLayer[] = [];
  for (let i = 0; i < activeClips.length; i += 1) {
    const clip = activeClips[i];
    const sampleTime = exactTime
      ? Math.max(0, timeMs)
      : resolveClipSampleTimeMs(clip.durationMs, timeMs, clip.loop);
    const poses = evaluateClipAtTime(clip, sampleTime);
    if (Object.keys(poses).length === 0) continue;
    layers.push({
      id: clip.id,
      source: 'keyframe-clip',
      blendMode: 'override',
      weight: 1,
      poses,
    });
  }
  return composeMotionPoseLayers(layers);
}

/**
 * Evaluates multiple `AnimationClip`s at `timeMs` and applies the composed `MotionPoseMap`
 * to `document` without mutating canonical AST state.
 */
export function evaluateDocumentClipsAtTime(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  timeMs: number,
  options?: EvaluateClipsOptions,
): FolioDocument {
  const poses = evaluateClipsAtTime(clips, timeMs, options);
  if (Object.keys(poses).length === 0) return document;
  return applyAnimatedPosesToDocument(document, poses);
}
