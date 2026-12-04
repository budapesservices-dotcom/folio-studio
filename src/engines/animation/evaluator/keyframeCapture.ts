import type {
  AnimatableProperty,
  AnimationClip,
  AnimationEasing,
  AnimationKeyframe,
  AnimationTrack,
  DesignNode,
} from '../../../core/document/types';
import {
  createMorphPresetSnapshot,
  extractMorphSnapshotFromNode,
  type MorphShapePresetId,
} from '../../../core/document/pathMorph';
import { clamp, createMotionId } from './math';
import {
  getAnimatablePropertiesForNode,
  getCoreAnimatablePropertiesForNode,
  getDefaultNodePropertyValue,
} from './properties';
import {
  hasActiveMotionPathForNode,
  isPropertyLockedByMotionPath,
  sortKeyframes,
} from './interpolation';
import { upsertKeyframeInClip } from './clipCrud';

function areAnimatableValuesEqual(a: number | string, b: number | string): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-4;
  }
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/**
 * Captures a unified full-object keyframe snapshot at `timeMs` covering all
 * supported animatable properties for `node` (position, size, rotation, opacity,
 * radius, fill, stroke, strokeWidth). When creating a brand-new track at
 * `timeMs > 0` with a `baselineNode`, automatically seeds a `0ms` baseline
 * keyframe so motion interpolates immediately without manual setup.
 */
export function captureNodeKeyframeSnapshot(
  clip: AnimationClip,
  node: DesignNode,
  timeMs: number,
  options?: {
    baselineNode?: DesignNode;
    properties?: readonly AnimatableProperty[];
    easing?: AnimationEasing;
  },
): { clip: AnimationClip; capturedProperties: readonly AnimatableProperty[] } {
  const rawProperties = options?.properties && options.properties.length > 0
    ? [...options.properties]
    : getCoreAnimatablePropertiesForNode(node);
  const lockPosition = hasActiveMotionPathForNode(clip, node.id);
  const properties = lockPosition
    ? rawProperties.filter((prop) => prop !== 'x' && prop !== 'y')
    : rawProperties;
  if (properties.length === 0) {
    return { clip, capturedProperties: [] };
  }
  const clampedTime = clamp(Math.round(timeMs), 0, clip.durationMs);
  const easing = options?.easing ?? 'ease-out';
  const baselineNode = options?.baselineNode;

  let nextTracks = [...clip.tracks];
  for (const property of properties) {
    const value = getDefaultNodePropertyValue(node, property);
    const existingIndex = nextTracks.findIndex(
      (track) => track.targetNodeId === node.id && track.property === property,
    );

    if (existingIndex === -1) {
      const keyframes: AnimationKeyframe[] = [];
      if (clampedTime > 0 && baselineNode) {
        keyframes.push({
          id: createMotionId('kf'),
          timeMs: 0,
          value: getDefaultNodePropertyValue(baselineNode, property),
          easing: 'linear',
        });
      }
      keyframes.push({
        id: createMotionId('kf'),
        timeMs: clampedTime,
        value,
        easing: clampedTime === 0 ? 'linear' : easing,
      });
      nextTracks.push({
        id: createMotionId('track'),
        targetNodeId: node.id,
        property,
        keyframes: sortKeyframes(keyframes),
      });
    } else {
      const track = nextTracks[existingIndex];
      const near = track.keyframes.find((kf) => Math.abs(kf.timeMs - clampedTime) <= 15);
      const nextKeyframes = near
        ? track.keyframes.map((kf) => (kf.id === near.id ? { ...kf, timeMs: clampedTime, value } : kf))
        : [
            ...track.keyframes,
            {
              id: createMotionId('kf'),
              timeMs: clampedTime,
              value,
              easing: clampedTime === 0 ? 'linear' : easing,
            },
          ];
      nextTracks[existingIndex] = {
        ...track,
        keyframes: sortKeyframes(nextKeyframes),
      };
    }
  }

  return {
    capturedProperties: properties,
    clip: {
      ...clip,
      tracks: nextTracks,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Checks whether a specific node property has a keyframe within 15ms of `timeMs`.
 */
export function hasKeyframeAtTime(
  clip: AnimationClip | null | undefined,
  nodeId: string,
  property: AnimatableProperty,
  timeMs: number,
): boolean {
  if (!clip) return false;
  const track = clip.tracks.find((t) => t.targetNodeId === nodeId && t.property === property);
  if (!track) return false;
  const clampedTime = clamp(Math.round(timeMs), 0, clip.durationMs);
  return track.keyframes.some((kf) => Math.abs(kf.timeMs - clampedTime) <= 15);
}

/**
 * Toggles a single property keyframe at `timeMs` (used by Inspector & Path Studio diamond icons).
 * - If a keyframe already exists within 15ms of `timeMs`, removes it (and prunes the track if empty).
 * - If the property is locked by an active Motion Path (`x` or `y`), returns `action: 'blocked'`
 *   without modifying the clip.
 * - Otherwise inserts/upserts a keyframe using `valueOverride` (when provided, e.g. for live
 *   track-only Path Studio channels) or the node's current property value, auto-seeding a `0ms`
 *   baseline only when creating a brand-new track at `timeMs > 0` (never planting a phantom 75% keyframe).
 */
export function togglePropertyKeyframeInClip(
  clip: AnimationClip,
  node: DesignNode,
  property: AnimatableProperty,
  timeMs: number,
  options?: {
    baselineNode?: DesignNode;
    easing?: AnimationEasing;
    valueOverride?: number | string;
    baselineValueOverride?: number | string;
  },
): { clip: AnimationClip; action: 'added' | 'removed' | 'blocked' } {
  const clampedTime = clamp(Math.round(timeMs), 0, clip.durationMs);
  const existingTrack = clip.tracks.find((t) => t.targetNodeId === node.id && t.property === property);
  const nearKf = existingTrack?.keyframes.find((kf) => Math.abs(kf.timeMs - clampedTime) <= 15);

  if (existingTrack && nearKf) {
    const remaining = existingTrack.keyframes.filter((kf) => kf.id !== nearKf.id);
    const nextTracks = remaining.length > 0
      ? clip.tracks.map((t) => (t.id === existingTrack.id ? { ...t, keyframes: remaining } : t))
      : clip.tracks.filter((t) => t.id !== existingTrack.id);
    return {
      action: 'removed',
      clip: {
        ...clip,
        tracks: nextTracks,
        updatedAt: new Date().toISOString(),
      },
    };
  }

  if (isPropertyLockedByMotionPath(clip, node.id, property)) {
    return {
      action: 'blocked',
      clip,
    };
  }

  if (options?.valueOverride !== undefined) {
    const nextClip = setSingleChannelKeyframeInClip(
      clip,
      node,
      property,
      clampedTime,
      options.valueOverride,
      {
        baselineValue: options.baselineValueOverride,
        easing: options.easing ?? 'ease-out',
      },
    ).clip;
    return {
      action: 'added',
      clip: nextClip,
    };
  }

  const { clip: nextClip } = captureNodeKeyframeSnapshot(clip, node, clampedTime, {
    baselineNode: options?.baselineNode,
    properties: [property],
    easing: options?.easing ?? 'ease-out',
  });
  return {
    action: 'added',
    clip: nextClip,
  };
}

/**
 * Sets or inserts a single channel keyframe at `timeMs` with an explicit `value`.
 * Unlike `addTrackToClip`, this never fabricates a phantom 75%-duration keyframe;
 * when creating a brand-new track at `timeMs > 0`, it optionally seeds `0ms` with
 * `baselineValue` so interpolation starts cleanly from the baseline.
 */
export function setSingleChannelKeyframeInClip(
  clip: AnimationClip,
  node: DesignNode,
  property: AnimatableProperty,
  timeMs: number,
  value: number | string,
  options?: {
    baselineValue?: number | string;
    easing?: AnimationEasing;
  },
): { clip: AnimationClip; trackId: string; keyframeId: string } {
  if (isPropertyLockedByMotionPath(clip, node.id, property)) {
    return { clip, trackId: '', keyframeId: '' };
  }
  const clampedTime = clamp(Math.round(timeMs), 0, clip.durationMs);
  const easing = options?.easing ?? 'ease-in-out';
  const existingTrack = clip.tracks.find((t) => t.targetNodeId === node.id && t.property === property);

  if (existingTrack) {
    const upserted = upsertKeyframeInClip(clip, existingTrack.id, clampedTime, value, easing);
    return {
      clip: upserted.clip,
      trackId: existingTrack.id,
      keyframeId: upserted.keyframeId,
    };
  }

  const trackId = createMotionId('track');
  const keyframes: AnimationKeyframe[] = [];
  if (clampedTime > 25 && options?.baselineValue !== undefined) {
    keyframes.push({
      id: createMotionId('kf'),
      timeMs: 0,
      value: options.baselineValue,
      easing: 'linear',
    });
  }
  const createdKfId = createMotionId('kf');
  keyframes.push({
    id: createdKfId,
    timeMs: clampedTime,
    value,
    easing: clampedTime === 0 ? 'linear' : easing,
  });

  const newTrack: AnimationTrack = {
    id: trackId,
    targetNodeId: node.id,
    property,
    keyframes: sortKeyframes(keyframes),
  };

  return {
    trackId,
    keyframeId: createdKfId,
    clip: {
      ...clip,
      tracks: [...clip.tracks, newTrack],
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Applies a built-in Shape Morph preset cleanly without seeding a dead 0%-75%
 * freeze keyframe: creates `[0ms: baseShape, targetTime: presetShape]` on a new
 * `pathMorph` track, or upserts `presetShape` at `targetTime` on an existing track.
 */
export function applyMorphPresetInClip(
  clip: AnimationClip,
  node: DesignNode,
  presetId: MorphShapePresetId,
  playheadMs: number,
  easing: AnimationEasing = 'ease-in-out',
): { clip: AnimationClip; trackId: string; keyframeId: string } {
  const targetTime = playheadMs > 0 ? clamp(Math.round(playheadMs), 0, clip.durationMs) : clip.durationMs;
  const presetSnap = createMorphPresetSnapshot(presetId, node.width, node.height);
  const existingTrack = clip.tracks.find((t) => t.targetNodeId === node.id && t.property === 'pathMorph');

  if (existingTrack) {
    const upserted = upsertKeyframeInClip(clip, existingTrack.id, targetTime, presetSnap, easing);
    return {
      clip: upserted.clip,
      trackId: existingTrack.id,
      keyframeId: upserted.keyframeId,
    };
  }

  const baseSnap = extractMorphSnapshotFromNode(node);
  return setSingleChannelKeyframeInClip(clip, node, 'pathMorph', targetTime, presetSnap, {
    baselineValue: baseSnap ?? undefined,
    easing,
  });
}

/**
 * Inspects an edit from `beforeNode` -> `afterNode` during Motion Auto-Key mode.
 * Supports both core properties AND all 11 Modern Effects properties.
 * Captures changed properties plus existing tracked properties (and core properties
 * when core attributes changed) without polluting the timeline with untouched effects.
 */
export function applyAutoKeyFromNodeChange(
  clip: AnimationClip,
  beforeNode: DesignNode,
  afterNode: DesignNode,
  timeMs: number,
  options?: {
    baselineNode?: DesignNode;
    easing?: AnimationEasing;
  },
): {
  clip: AnimationClip;
  recorded: boolean;
  changedProperties: AnimatableProperty[];
} {
  const lockPosition = hasActiveMotionPathForNode(clip, afterNode.id);
  const hasExistingMorphTrack = clip.tracks.some(
    (t) => t.targetNodeId === afterNode.id && t.property === 'pathMorph',
  );
  const allProperties = getAnimatablePropertiesForNode(afterNode).filter(
    (prop) => !(lockPosition && (prop === 'x' || prop === 'y')),
  );
  if (hasExistingMorphTrack && !allProperties.includes('pathMorph')) {
    allProperties.push('pathMorph');
  }
  const corePropertySet = new Set(
    getCoreAnimatablePropertiesForNode(afterNode).filter(
      (prop) => !(lockPosition && (prop === 'x' || prop === 'y')),
    ),
  );
  const changedProperties: AnimatableProperty[] = [];
  for (const property of allProperties) {
    if (property === 'pathMorph' && !hasExistingMorphTrack && afterNode.type !== 'path') {
      continue;
    }
    const beforeValue = getDefaultNodePropertyValue(beforeNode, property);
    const afterValue = getDefaultNodePropertyValue(afterNode, property);
    if (!areAnimatableValuesEqual(beforeValue, afterValue)) {
      changedProperties.push(property);
    }
  }

  if (changedProperties.length === 0) {
    return { clip, recorded: false, changedProperties: [] };
  }

  const targetPropertySet = new Set<AnimatableProperty>(changedProperties);
  const hasCoreChange = changedProperties.some((p) => corePropertySet.has(p));
  if (hasCoreChange) {
    for (const coreProp of corePropertySet) {
      // Do not attach pathMorph automatically when editing non-path core properties unless already tracked
      if (coreProp === 'pathMorph' && !hasExistingMorphTrack && !changedProperties.includes('pathMorph')) {
        continue;
      }
      targetPropertySet.add(coreProp);
    }
  }
  const trackOnlyPathStudioProps = new Set<AnimatableProperty>([
    'motionPathProgress',
    'motionPathStart',
    'motionPathEnd',
    'motionPathOffset',
    'trimStart',
    'trimEnd',
    'trimOffset',
  ]);
  for (const track of clip.tracks) {
    if (track.targetNodeId === afterNode.id) {
      if (lockPosition && (track.property === 'x' || track.property === 'y')) continue;
      if (trackOnlyPathStudioProps.has(track.property)) continue;
      targetPropertySet.add(track.property);
    }
  }

  const { clip: nextClip } = captureNodeKeyframeSnapshot(clip, afterNode, timeMs, {
    baselineNode: options?.baselineNode ?? beforeNode,
    properties: [...targetPropertySet],
    easing: options?.easing ?? 'ease-out',
  });

  return {
    clip: nextClip,
    recorded: true,
    changedProperties,
  };
}
