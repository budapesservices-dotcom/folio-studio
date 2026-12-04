import type {
  AnimatableProperty,
  AnimationClip,
  AnimationKeyframe,
  AnimationTrack,
  MotionPathBinding,
} from '../../../core/document/types';
import { parseCssColorRgba } from '../../../core/document/styling';
import {
  interpolatePathMorph,
  type EvaluatedMorphGeometry,
} from '../../../core/document/pathMorph';
import {
  evaluateMotionPathAtProgress,
  evaluateMotionPathBindingAtTime,
} from '../../../core/document/pathStudio';
import { evaluateEasing } from '../easing';
import type { AnimatedNodePose } from '../runtimeContracts';
import {
  evaluatePreparedMorphTrackAtSegment,
  findKeyframeSegmentIndex,
  getPreparedAnimationClip,
  getPreparedTrack,
  type PreparedTrack,
} from '../preparedClip';
import { channelToHex, clamp, roundTo2, roundTo3 } from './math';

function isKeywordTransparent(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return !lower || lower === 'transparent' || lower === 'none';
}

/**
 * Smoothly interpolates any CSS color (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`,
 * `rgb()`, `rgba()`, and legacy `'transparent'`/`'none'`).
 * When one endpoint is legacy `'transparent'`/`'none'`, automatically adopts the
 * paired keyframe's RGB channels with alpha 0 so fading stays smooth without
 * binary snapping or muddy mid-transition darkening.
 */
export function interpolateColor(from: string, to: string, t: number): string {
  let a = parseCssColorRgba(from);
  let b = parseCssColorRgba(to);

  if (!a && !b) {
    if (isKeywordTransparent(from) && isKeywordTransparent(to)) {
      return 'rgba(0, 0, 0, 0)';
    }
    return t < 0.5 ? from : to;
  }

  if (!a && b && isKeywordTransparent(from)) {
    a = { r: b.r, g: b.g, b: b.b, a: 0 };
  } else if (!b && a && isKeywordTransparent(to)) {
    b = { r: a.r, g: a.g, b: a.b, a: 0 };
  }

  if (!a || !b) return t < 0.5 ? from : to;

  const clampedT = clamp(t, 0, 1);
  const r = clamp(Math.round(a.r + (b.r - a.r) * clampedT), 0, 255);
  const g = clamp(Math.round(a.g + (b.g - a.g) * clampedT), 0, 255);
  const bl = clamp(Math.round(a.b + (b.b - a.b) * clampedT), 0, 255);
  const alpha = roundTo3(clamp(a.a + (b.a - a.a) * clampedT, 0, 1));
  if (alpha < 0.999) {
    return `rgba(${r}, ${g}, ${bl}, ${alpha <= 0 ? 0 : alpha})`;
  }
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(bl)}`;
}

/** Backward-compatible alias for `interpolateColor`. */
export function interpolateHexColor(from: string, to: string, t: number): string {
  return interpolateColor(from, to, t);
}

export function sortKeyframes(keyframes: readonly AnimationKeyframe[]): AnimationKeyframe[] {
  return [...keyframes].sort((a, b) => a.timeMs - b.timeMs);
}

function clampEndpointPropertyValue(
  property: AnimatableProperty,
  val: number | string,
): number | string {
  if (property === 'opacity' || property === 'shadowOpacity') {
    return roundTo3(clamp(Number(val), 0, 1));
  }
  if (
    property === 'trimStart' ||
    property === 'trimEnd' ||
    property === 'motionPathStart' ||
    property === 'motionPathEnd'
  ) {
    return roundTo2(clamp(Number(val), 0, 100));
  }
  if (property === 'trimOffset' || property === 'motionPathProgress') {
    return roundTo2(clamp(Number(val), -1000, 1000));
  }
  if (property === 'motionPathOffset') {
    return roundTo2(clamp(Number(val), -4000, 4000));
  }
  return val;
}

function evaluatePreparedTrackAtTime(
  prepared: PreparedTrack,
  timeMs: number,
): number | string | undefined {
  const sorted = prepared.sortedKeyframes;
  const len = sorted.length;
  if (len === 0) return undefined;
  const property = prepared.track.property;
  const times = prepared.times;

  if (len === 1 || timeMs <= times[0]) {
    return clampEndpointPropertyValue(property, sorted[0].value);
  }
  const lastIdx = len - 1;
  if (timeMs >= times[lastIdx]) {
    return clampEndpointPropertyValue(property, sorted[lastIdx].value);
  }

  const segIdx = findKeyframeSegmentIndex(times, timeMs);
  const start = sorted[segIdx];
  const end = sorted[segIdx + 1];
  const span = end.timeMs - start.timeMs;
  if (span <= 0) return end.value;
  const rawT = (timeMs - start.timeMs) / span;
  const easedT = evaluateEasing(end.easing, rawT);

  if (property === 'fill' || property === 'stroke') {
    return interpolateColor(String(start.value), String(end.value), easedT);
  }
  if (property === 'pathMorph') {
    return interpolatePathMorph(String(start.value), String(end.value), easedT);
  }

  const startNum = Number(start.value);
  const endNum = Number(end.value);
  const interpolated = startNum + (endNum - startNum) * easedT;
  if (property === 'opacity' || property === 'shadowOpacity') {
    return roundTo3(clamp(interpolated, 0, 1));
  }
  if (property === 'scale') return roundTo3(clamp(interpolated, 0.05, 10));
  if (property === 'width' || property === 'height') return roundTo2(clamp(interpolated, 1, 20000));
  if (property === 'radius' || property === 'strokeWidth') return roundTo2(clamp(interpolated, 0, 2000));
  if (
    property === 'trimStart' ||
    property === 'trimEnd' ||
    property === 'motionPathStart' ||
    property === 'motionPathEnd'
  ) {
    return roundTo2(clamp(interpolated, 0, 100));
  }
  if (property === 'trimOffset' || property === 'motionPathProgress') {
    return roundTo2(clamp(interpolated, -1000, 1000));
  }
  if (property === 'motionPathOffset') {
    return roundTo2(clamp(interpolated, -4000, 4000));
  }
  if (property === 'layerBlur' || property === 'backdropBlur' || property === 'shadowBlur') {
    return roundTo2(clamp(interpolated, 0, 200));
  }
  if (property === 'shadowOffsetX' || property === 'shadowOffsetY') {
    return roundTo2(clamp(interpolated, -500, 500));
  }
  if (property === 'shadowSpread') {
    return roundTo2(clamp(interpolated, -100, 100));
  }
  if (property === 'brightness' || property === 'contrast' || property === 'saturate') {
    return roundTo2(clamp(interpolated, 0, 300));
  }
  if (property === 'grayscale') {
    return roundTo2(clamp(interpolated, 0, 100));
  }
  return roundTo2(interpolated);
}

/**
 * Evaluates a single animation track at `timeMs`.
 * Returns `undefined` if the track has no keyframes.
 */
export function evaluateTrackAtTime(
  track: AnimationTrack,
  timeMs: number,
): number | string | undefined {
  if (track.keyframes.length === 0) return undefined;
  return evaluatePreparedTrackAtTime(getPreparedTrack(track), timeMs);
}

/**
 * Hot-path evaluator for `pathMorph` tracks that reads directly from cached
 * `PreparedTrack` morph segments (`PreparedMorphPair` Float64Array buffers)
 * without per-frame keyframe sorting or JSON.stringify/parse.
 */
function evaluatePreparedMorphTrackToGeometry(
  prepared: PreparedTrack,
  timeMs: number,
): EvaluatedMorphGeometry | null {
  const sorted = prepared.sortedKeyframes;
  const len = sorted.length;
  if (len === 0) return null;
  const idPrefix = `${prepared.track.targetNodeId}-pt`;
  const times = prepared.times;

  if (len === 1 || timeMs <= times[0]) {
    return evaluatePreparedMorphTrackAtSegment(prepared, -1, 0, idPrefix);
  }
  if (timeMs >= times[len - 1]) {
    return evaluatePreparedMorphTrackAtSegment(prepared, len - 1, 1, idPrefix);
  }
  const segIdx = findKeyframeSegmentIndex(times, timeMs);
  const start = sorted[segIdx];
  const end = sorted[segIdx + 1];
  const span = end.timeMs - start.timeMs;
  if (span <= 0) {
    return evaluatePreparedMorphTrackAtSegment(prepared, segIdx, 1, idPrefix);
  }
  const rawT = (timeMs - start.timeMs) / span;
  const easedT = evaluateEasing(end.easing, rawT);
  return evaluatePreparedMorphTrackAtSegment(prepared, segIdx, easedT, idPrefix);
}

/**
 * Returns `true` when `nodeId` is driven by an active Motion Path binding in `clip`.
 * While active, Motion Path owns the layer's position (`x`, `y`) so independent X/Y
 * keyframes are excluded to prevent transform conflicts — rotation, size, scale,
 * opacity, color, stroke, morph, trim, and effects remain freely keyframeable.
 */
export function hasActiveMotionPathForNode(
  clip: AnimationClip | null | undefined,
  nodeId: string,
): boolean {
  if (!clip?.motionPaths || clip.motionPaths.length === 0) return false;
  return getPreparedAnimationClip(clip).motionPathNodeIds.has(nodeId);
}

/**
 * Returns `true` when `property` (`x` or `y`) is locked because `nodeId` is driven
 * by an active Motion Path binding in `clip`.
 */
export function isPropertyLockedByMotionPath(
  clip: AnimationClip | null | undefined,
  nodeId: string,
  property: AnimatableProperty,
): boolean {
  return (property === 'x' || property === 'y') && hasActiveMotionPathForNode(clip, nodeId);
}

/**
 * Evaluates all tracks in an AnimationClip at `timeMs` (automatically wrapping if `clip.loop` is true).
 */
export function evaluateClipAtTime(
  clip: AnimationClip,
  timeMs: number,
): Record<string, AnimatedNodePose> {
  const preparedClip = getPreparedAnimationClip(clip);
  const effectiveTime = preparedClip.durationMs <= 0
    ? 0
    : preparedClip.loop && timeMs > preparedClip.durationMs
      ? timeMs % preparedClip.durationMs
      : clamp(timeMs, 0, preparedClip.durationMs);

  const poses: Record<string, AnimatedNodePose> = {};
  const activeTracks = preparedClip.activeTracks;
  for (let i = 0; i < activeTracks.length; i += 1) {
    const preparedTrack = activeTracks[i];
    const track = preparedTrack.track;
    if (track.property === 'pathMorph') {
      const morphGeom = evaluatePreparedMorphTrackToGeometry(preparedTrack, effectiveTime);
      if (morphGeom) {
        const pose = poses[track.targetNodeId] ?? (poses[track.targetNodeId] = {});
        pose.pathMorphGeometry = morphGeom;
      }
      continue;
    }
    const value = evaluatePreparedTrackAtTime(preparedTrack, effectiveTime);
    if (value === undefined) continue;
    const pose = poses[track.targetNodeId] ?? (poses[track.targetNodeId] = {});
    if (track.property === 'fill') {
      pose.fill = String(value);
    } else if (track.property === 'stroke') {
      pose.stroke = String(value);
    } else {
      pose[track.property] = Number(value);
    }
    if (
      (track.property === 'trimStart' || track.property === 'trimEnd' || track.property === 'trimOffset') &&
      track.trimMode
    ) {
      pose.trimMode = track.trimMode;
    }
  }

  // Evaluate Motion Path bindings (with keyframed path geometry + independent Start/End/Offset channels)
  const activeMotionPaths = preparedClip.activeMotionPaths;
  if (activeMotionPaths.length > 0) {
    const defaultProgressPct =
      preparedClip.durationMs > 0 ? (effectiveTime / preparedClip.durationMs) * 100 : 0;
    for (let i = 0; i < activeMotionPaths.length; i += 1) {
      const binding = activeMotionPaths[i];
      const pose = poses[binding.targetNodeId] ?? (poses[binding.targetNodeId] = {});
      const progressPct = pose.motionPathProgress !== undefined
        ? pose.motionPathProgress
        : defaultProgressPct;
      const timedBinding = evaluateMotionPathBindingAtTime(binding, effectiveTime, evaluateEasing);
      const effectiveBinding: MotionPathBinding =
        pose.motionPathStart !== undefined ||
        pose.motionPathEnd !== undefined ||
        pose.motionPathOffset !== undefined
          ? {
              ...timedBinding,
              startPct: pose.motionPathStart !== undefined ? clamp(pose.motionPathStart, 0, 100) : timedBinding.startPct,
              endPct: pose.motionPathEnd !== undefined ? clamp(pose.motionPathEnd, 0, 100) : timedBinding.endPct,
              offsetPx: pose.motionPathOffset !== undefined ? clamp(pose.motionPathOffset, -4000, 4000) : timedBinding.offsetPx,
            }
          : timedBinding;
      const sample = evaluateMotionPathAtProgress(effectiveBinding, progressPct);
      if (!sample) continue;
      pose.motionPathCenterX = roundTo2(sample.x);
      pose.motionPathCenterY = roundTo2(sample.y);
      if (effectiveBinding.autoOrient) {
        pose.motionPathAutoOrient = true;
        pose.motionPathRotationDeg = roundTo2(sample.tangentAngleDeg + (effectiveBinding.orientOffsetDeg ?? 0));
      }
    }
  }

  return poses;
}
