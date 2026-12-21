import type {
  AnimationClip,
  AnimationKeyframe,
  AnimatableProperty,
  AnimationTrack,
  DesignNode,
  MotionPathBinding,
} from '../../core/document/types';
import {
  evaluateMorphSnapshotsToAnchors,
  evaluatePreparedMorphPairToGeometry,
  getMorphCacheEpoch,
  prepareMorphPair,
  recordMorphPreparedHit,
  type EvaluatedMorphGeometry,
  type PreparedMorphPair,
} from '../../core/document/pathMorph';
import { interpolateColor } from './colorInterpolation';
import { getDefaultNodePropertyValue } from './evaluator/properties';
import {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  type MotionPoseLayer,
  type MotionPoseMap,
} from './runtimeContracts';

/**
 * Immutable-safe prepared animation track and clip caches (`WeakMap`-backed).
 *
 * Eliminates the primary per-frame evaluation bottlenecks:
 *   1. Copying and re-sorting `track.keyframes` on every frame.
 *   2. Linearly scanning all keyframes per track per frame (replaced by binary search).
 *   3. Re-allocating `motionPathNodeIds` Set and filtering tracks on every frame.
 *   4. Re-building string keys and re-parsing endpoint snapshots on Shape Morph frames.
 *
 * Cache Invalidation Contract:
 *   - Primary guarantee is FOLIO's immutable AST invariant: every edit through Native
 *     Command Engine, Undo/Redo, or document switch creates new `AnimationClip`,
 *     `AnimationTrack`, and `keyframes` array references, guaranteeing an instant O(1)
 *     `WeakMap` cache miss with zero cross-project retention.
 *   - `morphCacheEpoch` invalidates cached morph pairs whenever `clearMorphPairCache()` runs.
 *   - Boundary stamps (`length`, first/last element metadata) are a cheap O(1) sanity check
 *     for head/tail mutations only; they do NOT scan or hash middle array elements, so
 *     unsupported in-place mutations of middle keyframes/tracks are intentionally not scanned.
 */
export interface PreparedMorphSegment {
  readonly fromStr: string;
  readonly toStr: string;
  readonly pair: PreparedMorphPair | null;
}

export interface PreparedTrack {
  readonly track: AnimationTrack;
  readonly keyframesRef: readonly AnimationKeyframe[];
  readonly keyframeCount: number;
  readonly firstKfId: string | undefined;
  readonly lastKfId: string | undefined;
  readonly firstKfTimeMs: number;
  readonly lastKfTimeMs: number;
  readonly firstKfValue: number | string | undefined;
  readonly lastKfValue: number | string | undefined;
  readonly sortedKeyframes: readonly AnimationKeyframe[];
  readonly times: Float64Array;
  readonly morphSegments?: readonly (PreparedMorphSegment | null)[];
  readonly morphEndpointCache?: Map<number, EvaluatedMorphGeometry | null>;
  readonly morphCacheEpoch?: number;
}

export interface PreparedAnimationClip {
  readonly clip: AnimationClip;
  readonly tracksRef: readonly AnimationTrack[];
  readonly tracksLength: number;
  readonly firstTrackRef: AnimationTrack | undefined;
  readonly lastTrackRef: AnimationTrack | undefined;
  readonly motionPathsRef: readonly MotionPathBinding[] | undefined;
  readonly motionPathsLength: number;
  readonly updatedAt: string;
  readonly durationMs: number;
  readonly loop: boolean;
  readonly motionPathNodeIds: ReadonlySet<string>;
  readonly activeMotionPaths: readonly MotionPathBinding[];
  /** Tracks filtered to non-empty and excluding X/Y tracks overridden by an active Motion Path. */
  readonly activeTracks: readonly PreparedTrack[];
  readonly morphCacheEpoch?: number;
}

const preparedTrackCache = new WeakMap<AnimationTrack, PreparedTrack>();
const preparedClipCache = new WeakMap<AnimationClip, PreparedAnimationClip>();

function isPreparedTrackValid(cached: PreparedTrack, track: AnimationTrack): boolean {
  const kfs = track.keyframes;
  const len = kfs.length;
  if (cached.keyframesRef !== kfs || cached.keyframeCount !== len) return false;
  if (cached.morphCacheEpoch !== undefined && cached.morphCacheEpoch !== getMorphCacheEpoch()) {
    return false;
  }
  if (len === 0) return true;
  const first = kfs[0];
  const last = kfs[len - 1];
  return (
    cached.firstKfId === first.id &&
    cached.lastKfId === last.id &&
    cached.firstKfTimeMs === first.timeMs &&
    cached.lastKfTimeMs === last.timeMs &&
    cached.firstKfValue === first.value &&
    cached.lastKfValue === last.value
  );
}

function buildPreparedTrack(track: AnimationTrack): PreparedTrack {
  const kfs = track.keyframes;
  const len = kfs.length;

  // Check if already sorted (common case) to avoid unnecessary sort allocation when possible,
  // while still matching `[...kfs].sort((a, b) => a.timeMs - b.timeMs)` stable ordering.
  let alreadySorted = true;
  for (let i = 1; i < len; i += 1) {
    if (kfs[i - 1].timeMs > kfs[i].timeMs) {
      alreadySorted = false;
      break;
    }
  }
  const sortedKeyframes: readonly AnimationKeyframe[] = alreadySorted
    ? kfs
    : [...kfs].sort((a, b) => a.timeMs - b.timeMs);

  const times = new Float64Array(len);
  for (let i = 0; i < len; i += 1) {
    times[i] = sortedKeyframes[i].timeMs;
  }

  const first = kfs[0];
  const last = len > 0 ? kfs[len - 1] : undefined;

  let morphSegments: (PreparedMorphSegment | null)[] | undefined;
  let morphEndpointCache: Map<number, EvaluatedMorphGeometry | null> | undefined;
  let morphCacheEpoch: number | undefined;
  if (track.property === 'pathMorph' && len > 0) {
    morphCacheEpoch = getMorphCacheEpoch();
    morphEndpointCache = new Map<number, EvaluatedMorphGeometry | null>();
    if (len >= 2) {
      morphSegments = new Array<PreparedMorphSegment | null>(len - 1);
      for (let i = 0; i < len - 1; i += 1) {
        const fromStr = String(sortedKeyframes[i].value);
        const toStr = String(sortedKeyframes[i + 1].value);
        morphSegments[i] = {
          fromStr,
          toStr,
          pair: fromStr === toStr ? null : prepareMorphPair(fromStr, toStr),
        };
      }
    }
  }

  return {
    track,
    keyframesRef: kfs,
    keyframeCount: len,
    firstKfId: first?.id,
    lastKfId: last?.id,
    firstKfTimeMs: first?.timeMs ?? 0,
    lastKfTimeMs: last?.timeMs ?? 0,
    firstKfValue: first?.value,
    lastKfValue: last?.value,
    sortedKeyframes,
    times,
    ...(morphSegments ? { morphSegments } : {}),
    ...(morphEndpointCache ? { morphEndpointCache } : {}),
    ...(morphCacheEpoch !== undefined ? { morphCacheEpoch } : {}),
  };
}

/**
 * Returns a WeakMap-cached `PreparedTrack` with pre-sorted keyframes, Float64Array
 * timestamps, and pre-prepared Shape Morph segment pairs.
 */
export function getPreparedTrack(track: AnimationTrack): PreparedTrack {
  const cached = preparedTrackCache.get(track);
  if (cached && isPreparedTrackValid(cached, track)) {
    return cached;
  }
  const prepared = buildPreparedTrack(track);
  preparedTrackCache.set(track, prepared);
  return prepared;
}

/**
 * Evaluates a Shape Morph segment using the `PreparedTrack`'s cached `PreparedMorphPair`
 * and endpoint cache, avoiding per-frame keyframe sorting and JSON/string-key lookups.
 */
export function evaluatePreparedMorphTrackAtSegment(
  prepared: PreparedTrack,
  segmentIndex: number,
  easedT: number,
  idPrefix: string,
): EvaluatedMorphGeometry | null {
  const sorted = prepared.sortedKeyframes;
  if (sorted.length === 0) return null;

  if (segmentIndex < 0) {
    return getCachedMorphEndpoint(prepared, 0, idPrefix);
  }
  if (segmentIndex >= sorted.length - 1) {
    const finalSegment = prepared.morphSegments?.[sorted.length - 2];
    if (finalSegment?.pair) {
      recordMorphPreparedHit();
      return evaluatePreparedMorphPairToGeometry(finalSegment.pair, 1, undefined, idPrefix);
    }
    return getCachedMorphEndpoint(prepared, sorted.length - 1, idPrefix);
  }

  const seg = prepared.morphSegments?.[segmentIndex];
  if (easedT <= 0) {
    if (seg?.pair) {
      recordMorphPreparedHit();
      return evaluatePreparedMorphPairToGeometry(seg.pair, 0, undefined, idPrefix);
    }
    return getCachedMorphEndpoint(prepared, segmentIndex, idPrefix);
  }
  if (easedT >= 1) {
    if (seg?.pair) {
      recordMorphPreparedHit();
      return evaluatePreparedMorphPairToGeometry(seg.pair, 1, undefined, idPrefix);
    }
    return getCachedMorphEndpoint(prepared, segmentIndex + 1, idPrefix);
  }

  if (seg) {
    if (seg.fromStr === seg.toStr) {
      return getCachedMorphEndpoint(prepared, segmentIndex, idPrefix);
    }
    if (seg.pair) {
      recordMorphPreparedHit();
      return evaluatePreparedMorphPairToGeometry(seg.pair, easedT, undefined, idPrefix);
    }
  }

  return evaluateMorphSnapshotsToAnchors(
    String(sorted[segmentIndex].value),
    String(sorted[segmentIndex + 1].value),
    easedT,
    undefined,
    idPrefix,
  );
}

function getCachedMorphEndpoint(
  prepared: PreparedTrack,
  index: number,
  idPrefix: string,
): EvaluatedMorphGeometry | null {
  const cache = prepared.morphEndpointCache;
  if (cache && cache.has(index)) {
    return cache.get(index) ?? null;
  }
  const snapStr = String(prepared.sortedKeyframes[index].value);
  const geom = evaluateMorphSnapshotsToAnchors(snapStr, snapStr, 0, undefined, idPrefix);
  if (cache) {
    cache.set(index, geom);
  }
  return geom;
}

/**
 * Finds the segment index `i` such that `times[i] <= timeMs <= times[i + 1]`, matching
 * the exact first-match semantics of a forward linear scan (including duplicate timestamps).
 * Assumes `times.length >= 2` and `times[0] < timeMs < times[times.length - 1]`.
 */
export function findKeyframeSegmentIndex(times: Float64Array, timeMs: number): number {
  const n = times.length;
  // For tiny keyframe counts (<= 6), direct scan avoids branch overhead; for larger tracks, binary search.
  if (n <= 6) {
    for (let i = 0; i < n - 1; i += 1) {
      if (timeMs >= times[i] && timeMs <= times[i + 1]) {
        return i;
      }
    }
    return n - 2;
  }

  // Binary search for the smallest index `lo` where `times[lo + 1] >= timeMs`
  let lo = 0;
  let hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid + 1] < timeMs) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
}

function isPreparedClipValid(cached: PreparedAnimationClip, clip: AnimationClip): boolean {
  const len = clip.tracks.length;
  if (cached.morphCacheEpoch !== undefined && cached.morphCacheEpoch !== getMorphCacheEpoch()) {
    return false;
  }
  return (
    cached.tracksRef === clip.tracks &&
    cached.tracksLength === len &&
    cached.firstTrackRef === (len > 0 ? clip.tracks[0] : undefined) &&
    cached.lastTrackRef === (len > 0 ? clip.tracks[len - 1] : undefined) &&
    cached.motionPathsRef === clip.motionPaths &&
    cached.motionPathsLength === (clip.motionPaths?.length ?? 0) &&
    cached.updatedAt === clip.updatedAt &&
    cached.durationMs === clip.durationMs &&
    cached.loop === clip.loop
  );
}

function buildPreparedAnimationClip(clip: AnimationClip): PreparedAnimationClip {
  const motionPathNodeIds = new Set<string>();
  const activeMotionPaths: MotionPathBinding[] = [];
  if (clip.motionPaths && clip.motionPaths.length > 0) {
    for (let i = 0; i < clip.motionPaths.length; i += 1) {
      const mp = clip.motionPaths[i];
      if (mp.points.length >= 2) {
        motionPathNodeIds.add(mp.targetNodeId);
        activeMotionPaths.push(mp);
      }
    }
  }

  const activeTracks: PreparedTrack[] = [];
  let morphCacheEpoch: number | undefined;
  for (let i = 0; i < clip.tracks.length; i += 1) {
    const track = clip.tracks[i];
    if (track.keyframes.length === 0) continue;
    if (
      (track.property === 'x' || track.property === 'y') &&
      motionPathNodeIds.has(track.targetNodeId)
    ) {
      continue;
    }
    const preparedTrack = getPreparedTrack(track);
    if (preparedTrack.morphCacheEpoch !== undefined) {
      morphCacheEpoch = preparedTrack.morphCacheEpoch;
    }
    activeTracks.push(preparedTrack);
  }

  const len = clip.tracks.length;
  return {
    clip,
    tracksRef: clip.tracks,
    tracksLength: len,
    firstTrackRef: len > 0 ? clip.tracks[0] : undefined,
    lastTrackRef: len > 0 ? clip.tracks[len - 1] : undefined,
    motionPathsRef: clip.motionPaths,
    motionPathsLength: clip.motionPaths?.length ?? 0,
    updatedAt: clip.updatedAt,
    durationMs: clip.durationMs,
    loop: clip.loop,
    motionPathNodeIds,
    activeMotionPaths,
    activeTracks,
    ...(morphCacheEpoch !== undefined ? { morphCacheEpoch } : {}),
  };
}

/**
 * Returns a WeakMap-cached `PreparedAnimationClip` ready for fast per-frame evaluation.
 */
export function getPreparedAnimationClip(clip: AnimationClip): PreparedAnimationClip {
  const cached = preparedClipCache.get(clip);
  if (cached && isPreparedClipValid(cached, clip)) {
    return cached;
  }
  const prepared = buildPreparedAnimationClip(clip);
  preparedClipCache.set(clip, prepared);
  return prepared;
}

type NumericPoseKey =
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'rotation'
  | 'opacity'
  | 'scale'
  | 'radius'
  | 'strokeWidth'
  | 'motionPathProgress'
  | 'motionPathStart'
  | 'motionPathEnd'
  | 'motionPathOffset'
  | 'trimStart'
  | 'trimEnd'
  | 'trimOffset'
  | 'layerBlur'
  | 'backdropBlur'
  | 'shadowOffsetX'
  | 'shadowOffsetY'
  | 'shadowBlur'
  | 'shadowSpread'
  | 'shadowOpacity'
  | 'brightness'
  | 'contrast'
  | 'saturate'
  | 'grayscale';

const NUMERIC_POSE_KEYS: readonly NumericPoseKey[] = [
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'scale',
  'radius',
  'strokeWidth',
  'motionPathProgress',
  'motionPathStart',
  'motionPathEnd',
  'motionPathOffset',
  'trimStart',
  'trimEnd',
  'trimOffset',
  'layerBlur',
  'backdropBlur',
  'shadowOffsetX',
  'shadowOffsetY',
  'shadowBlur',
  'shadowSpread',
  'shadowOpacity',
  'brightness',
  'contrast',
  'saturate',
  'grayscale',
];

function round3(value: number): number {
  const r = Math.round(value * 1000) / 1000;
  return Object.is(r, -0) ? 0 : r;
}

export interface ComposeMotionPoseLayersOptions {
  /**
   * Optional lookup of base AST `DesignNode`s by ID (or instance-scoped ID).
   * When provided:
   * - Weighted `'override'` (`coordinateSpace: 'absolute'`, `0 < weight < 1`) layers with no prior
   *   layer interpolate smoothly from the node's base AST transform instead of snapping.
   * - `'additive'` (`coordinateSpace: 'delta'`) layers add onto the node's base AST transform
   *   instead of assuming `0`.
   */
  readonly baseNodesById?: ReadonlyMap<string, DesignNode>;
}

function getBaseNumericPoseValue(node: DesignNode | undefined, key: NumericPoseKey): number | undefined {
  if (!node) return undefined;
  const value = getDefaultNodePropertyValue(node, key as AnimatableProperty);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function getBaseColorPoseValue(
  node: DesignNode | undefined,
  key: 'fill' | 'stroke',
): string | undefined {
  if (!node || !('style' in node) || !node.style) return undefined;
  const value = (node.style as unknown as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Composes multiple ordered `MotionPoseLayer`s into a single `MotionPoseMap`
 * with explicit priority ordering and explicit coordinate-space handling:
 * - `'override'` (`coordinateSpace: 'absolute'`) replaces or blends absolute values.
 * - `'additive'` (`coordinateSpace: 'delta'`) accumulates relative deltas on top of
 *   the prior composed absolute pose or base node AST transform.
 *
 * When `priority` and `options.baseNodesById` are omitted, preserves 100% Phase 1 behavior.
 */
export function composeMotionPoseLayers(
  layers: readonly MotionPoseLayer[],
  options?: ComposeMotionPoseLayersOptions,
): MotionPoseMap {
  if (layers.length === 0) return {};
  const baseNodesById = options?.baseNodesById;

  if (
    layers.length === 1 &&
    layers[0].weight >= 1 &&
    layers[0].blendMode === 'override' &&
    layers[0].coordinateSpace !== 'delta'
  ) {
    const out: MotionPoseMap = {};
    const src = layers[0].poses;
    for (const nodeId in src) {
      out[nodeId] = { ...src[nodeId] };
    }
    return out;
  }

  // Only sort when at least one layer declares an explicit `priority`, keeping Phase 1 array order intact.
  let orderedLayers: readonly MotionPoseLayer[] = layers;
  let hasExplicitPriority = false;
  for (let i = 0; i < layers.length; i += 1) {
    if (layers[i].priority !== undefined) {
      hasExplicitPriority = true;
      break;
    }
  }
  if (hasExplicitPriority && layers.length > 1) {
    orderedLayers = layers
      .map((layer, index) => ({
        layer,
        index,
        prio: layer.priority ?? MOTION_SOURCE_DEFAULT_PRIORITY[layer.source] ?? 100,
      }))
      .sort((a, b) => (a.prio !== b.prio ? a.prio - b.prio : a.index - b.index))
      .map((entry) => entry.layer);
  }

  const result: MotionPoseMap = {};
  for (let l = 0; l < orderedLayers.length; l += 1) {
    const layer = orderedLayers[l];
    const weight = Math.max(0, Math.min(1, layer.weight));
    if (weight <= 0) continue;
    const isBaseRelativeLayer = layer.coordinateSpace === 'base-relative';
    const isDeltaLayer =
      isBaseRelativeLayer ||
      layer.coordinateSpace === 'delta' ||
      (layer.coordinateSpace === undefined && layer.blendMode === 'additive');

    for (const nodeId in layer.poses) {
      const incoming = layer.poses[nodeId];
      if (!incoming) continue;
      const target = result[nodeId] ?? (result[nodeId] = {});
      const baseNode = baseNodesById?.get(nodeId);

      for (let k = 0; k < NUMERIC_POSE_KEYS.length; k += 1) {
        const key = NUMERIC_POSE_KEYS[k];
        const nextVal: number | undefined = incoming[key];
        if (nextVal === undefined) continue;
        const prevVal: number | undefined = target[key];

        if (isDeltaLayer) {
          const base =
            prevVal ??
            getBaseNumericPoseValue(baseNode, key) ??
            (key === 'scale' ? 1 : 0);
          let delta = key === 'scale' ? nextVal - 1 : nextVal;
          if (isBaseRelativeLayer && key !== 'scale') {
            const baseValue = getBaseNumericPoseValue(baseNode, key);
            if (baseValue === undefined) continue;
            delta = nextVal - baseValue;
          }
          target[key] = round3(base + delta * weight);
        } else if (weight >= 1) {
          target[key] = nextVal;
        } else {
          const anchorVal = prevVal ?? getBaseNumericPoseValue(baseNode, key);
          if (anchorVal === undefined) {
            target[key] = nextVal;
          } else {
            target[key] = round3(anchorVal + (nextVal - anchorVal) * weight);
          }
        }
      }

      // Colors are continuous channels: blend from the prior composed color or AST base.
      // Additive layers remain numeric-only and never replace discrete visual channels.
      if (!isDeltaLayer) {
        const previousFill = target.fill ?? getBaseColorPoseValue(baseNode, 'fill');
        if (incoming.fill !== undefined) {
          target.fill = previousFill !== undefined
            ? interpolateColor(previousFill, incoming.fill, weight)
            : incoming.fill;
        }
        const previousStroke = target.stroke ?? getBaseColorPoseValue(baseNode, 'stroke');
        if (incoming.stroke !== undefined) {
          target.stroke = previousStroke !== undefined
            ? interpolateColor(previousStroke, incoming.stroke, weight)
            : incoming.stroke;
        }
        if (weight >= 0.5 || target.pathMorph === undefined) {
          if (incoming.pathMorph !== undefined) target.pathMorph = incoming.pathMorph;
        }
        if (weight >= 0.5 || target.pathMorphGeometry === undefined) {
          if (incoming.pathMorphGeometry !== undefined) {
            target.pathMorphGeometry = incoming.pathMorphGeometry;
          }
        }
        if (weight >= 0.5 || target.trimMode === undefined) {
          if (incoming.trimMode !== undefined) target.trimMode = incoming.trimMode;
        }
      }
      if (incoming.motionPathCenterX !== undefined) {
        target.motionPathCenterX =
          target.motionPathCenterX !== undefined && weight < 1
            ? round3(target.motionPathCenterX + (incoming.motionPathCenterX - target.motionPathCenterX) * weight)
            : incoming.motionPathCenterX;
      }
      if (incoming.motionPathCenterY !== undefined) {
        target.motionPathCenterY =
          target.motionPathCenterY !== undefined && weight < 1
            ? round3(target.motionPathCenterY + (incoming.motionPathCenterY - target.motionPathCenterY) * weight)
            : incoming.motionPathCenterY;
      }
      if (!isDeltaLayer && incoming.motionPathAutoOrient !== undefined && (weight >= 0.5 || target.motionPathAutoOrient === undefined)) {
        target.motionPathAutoOrient = incoming.motionPathAutoOrient;
      }
      if (incoming.motionPathRotationDeg !== undefined) {
        target.motionPathRotationDeg =
          target.motionPathRotationDeg !== undefined && weight < 1
            ? round3(target.motionPathRotationDeg + (incoming.motionPathRotationDeg - target.motionPathRotationDeg) * weight)
            : incoming.motionPathRotationDeg;
      }
    }
  }

  return result;
}
