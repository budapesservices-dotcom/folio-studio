import type {
  AnimationClip,
  AnimationEasing,
  DesignNode,
  CustomEasingPreset,
  RigDefinition,
  ScrollTriggerConfig,
  ScrollPinConfig,
} from '../types';
import { isValidPathMorphSnapshot } from '../pathMorph';
import { isVectorAnchorPoint } from './nodesAndDocument';
import { TRIM_PATH_MODES, isFiniteNumber, isRecord, isString } from './primitives';

const MOTION_PATH_LOOP_MODES = new Set(['none', 'loop', 'ping-pong']);
const SCROLL_AXES = new Set(['vertical', 'horizontal']);
const SCROLL_EDGES = new Set(['start', 'center', 'end']);

/** Validates that scroll pin targets are root-level Frames/Sections in their owning document. */
export function validateScrollPinTargets(
  clips: readonly AnimationClip[],
  nodes: readonly DesignNode[],
  ownerLabel: string,
): string | null {
  for (const clip of clips) {
    const pin = clip.scrollTrigger?.pin;
    if (!pin?.enabled) continue;
    const target = nodes.find((node) => node.id === pin.targetNodeId);
    if (!target || target.type !== 'frame' || target.parentId != null) {
      return `Animation clip "${clip.name}" pin target must be a root Frame/Section ${ownerLabel}.`;
    }
  }
  return null;
}

export function isScrollPinConfig(value: unknown): value is ScrollPinConfig {
  return (
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    isString(value.targetNodeId) &&
    value.targetNodeId.trim().length > 0 &&
    value.targetNodeId.length <= 128 &&
    (value.topPx === undefined ||
      (isFiniteNumber(value.topPx) && value.topPx >= -2000 && value.topPx <= 4000)) &&
    (value.zIndex === undefined ||
      (isFiniteNumber(value.zIndex) && Number.isInteger(value.zIndex) && value.zIndex >= -1000 && value.zIndex <= 10000)) &&
    (value.releaseSpacing === undefined || typeof value.releaseSpacing === 'boolean')
  );
}

function isScrollTriggerBoundary(value: unknown): boolean {
  return (
    isRecord(value) &&
    SCROLL_EDGES.has(String(value.triggerEdge)) &&
    SCROLL_EDGES.has(String(value.viewportEdge)) &&
    (value.offsetPx === undefined ||
      (isFiniteNumber(value.offsetPx) && value.offsetPx >= -20_000 && value.offsetPx <= 20_000))
  );
}

/** Validates persisted, browser-independent scroll-driver settings. */
export function isScrollTriggerConfig(value: unknown): value is ScrollTriggerConfig {
  return (
    isRecord(value) &&
    typeof value.enabled === 'boolean' &&
    SCROLL_AXES.has(String(value.axis)) &&
    (value.triggerNodeId === undefined ||
      (isString(value.triggerNodeId) && value.triggerNodeId.trim().length > 0 && value.triggerNodeId.length <= 128)) &&
    isScrollTriggerBoundary(value.start) &&
    isScrollTriggerBoundary(value.end) &&
    (value.pin === undefined || isScrollPinConfig(value.pin)) &&
    (!isRecord(value.pin) ||
      value.pin.enabled !== true ||
      (value.axis === 'vertical' && isString(value.triggerNodeId) && value.triggerNodeId.length > 0))
  );
}

const ANIMATION_EASINGS_SET = new Set([
  'linear',
  'ease',
  'ease-in',
  'ease-out',
  'ease-in-out',
  'spring',
  // Standard Penner families
  'ease-in-sine',
  'ease-out-sine',
  'ease-in-out-sine',
  'ease-in-quad',
  'ease-out-quad',
  'ease-in-out-quad',
  'ease-in-cubic',
  'ease-out-cubic',
  'ease-in-out-cubic',
  'ease-in-quart',
  'ease-out-quart',
  'ease-in-out-quart',
  // UI & Design System curves
  'apple-ease',
  'ios-sheet',
  'material-standard',
  'material-emphasized',
  'material-decelerate',
  'material-accelerate',
  'fluent-standard',
  'fluent-decelerate',
  'fluent-accelerate',
  'framer-smooth',
  'snappy-ui',
  'swift-out',
  // Dynamic & High-contrast curves
  'ease-in-quint',
  'ease-out-quint',
  'ease-in-out-quint',
  'ease-in-expo',
  'ease-out-expo',
  'ease-in-out-expo',
  'ease-in-circ',
  'ease-out-circ',
  'ease-in-out-circ',
  'fast-slow-fast',
  'slow-fast-slow',
  'whip-in-out',
  // Physics (Springs & Bounces)
  'spring-gentle',
  'spring-snappy',
  'spring-bouncy',
  'spring-stiff',
  'spring-wobbly',
  'spring-heavy',
  'bounce-in',
  'bounce-out',
  'bounce-in-out',
  'bounce-soft',
  // Expressive (Overshoot, Anticipation, Elastic)
  'overshoot-out',
  'overshoot-soft',
  'overshoot-bold',
  'back-in',
  'back-in-out',
  'anticipation-snap',
  'elastic-in',
  'elastic-out',
  'elastic-in-out',
  'elastic-soft',
  // Stepped & Quantized
  'steps-2',
  'steps-4',
  'steps-6',
  'steps-8',
  'steps-12',
  'step-end',
]);

const ANIMATABLE_PROPERTIES_SET = new Set([
  'x',
  'y',
  'width',
  'height',
  'opacity',
  'rotation',
  'scale',
  'radius',
  'fill',
  'stroke',
  'strokeWidth',
  'pathMorph',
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
]);

const SAFE_HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_FUNC_COLOR_PATTERN = /^(?:rgba?|hsla?)\(\s*[0-9.%\s,/+-]+\s*\)$/i;

export function isAnimationEasing(value: unknown): value is AnimationEasing {
  if (isString(value)) {
    return ANIMATION_EASINGS_SET.has(value);
  }
  if (!isRecord(value)) return false;
  if (value.type === 'cubic-bezier') {
    const p1 = value.p1;
    const p2 = value.p2;
    if (!Array.isArray(p1) || p1.length !== 2 || !Array.isArray(p2) || p2.length !== 2) {
      return false;
    }
    const [x1, y1] = p1;
    const [x2, y2] = p2;
    return (
      isFiniteNumber(x1) && x1 >= 0 && x1 <= 1 &&
      isFiniteNumber(x2) && x2 >= 0 && x2 <= 1 &&
      isFiniteNumber(y1) && y1 >= -2 && y1 <= 3 &&
      isFiniteNumber(y2) && y2 >= -2 && y2 <= 3
    );
  }
  if (value.type === 'multi-point') {
    const points = value.points;
    if (!Array.isArray(points) || points.length < 2 || points.length > 16) return false;
    let prevX = -1;
    for (const pt of points) {
      if (
        !isRecord(pt) ||
        !isFiniteNumber(pt.x) || pt.x < 0 || pt.x > 1 ||
        !isFiniteNumber(pt.y) || pt.y < -2 || pt.y > 3 ||
        pt.x < prevX
      ) {
        return false;
      }
      prevX = pt.x;
    }
    return true;
  }
  return false;
}

export function isCustomEasingPresetList(value: unknown): value is CustomEasingPreset[] {
  if (!Array.isArray(value) || value.length > 64) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (
      !isRecord(item) ||
      !isString(item.id) || item.id.trim().length === 0 || item.id.length > 128 ||
      !isString(item.name) || item.name.trim().length === 0 || item.name.length > 64 ||
      !isAnimationEasing(item.easing)
    ) {
      return false;
    }
    if (ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}

export function isSafeAnimationColorValue(value: unknown): value is string {
  if (!isString(value)) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return false;
  if (trimmed === 'transparent') return true;
  return SAFE_HEX_COLOR_PATTERN.test(trimmed) || SAFE_FUNC_COLOR_PATTERN.test(trimmed);
}

export function isAnimationClip(value: unknown): value is AnimationClip {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.trim().length === 0 || value.id.length > 128 ||
    !isString(value.name) || value.name.trim().length === 0 || value.name.length > 128 ||
    !isString(value.pageId) || value.pageId.trim().length === 0 || value.pageId.length > 128 ||
    !isFiniteNumber(value.durationMs) ||
    Math.round(value.durationMs) !== value.durationMs ||
    value.durationMs < 100 ||
    value.durationMs > 60_000 ||
    typeof value.loop !== 'boolean' ||
    typeof value.autoplay !== 'boolean' ||
    !Array.isArray(value.tracks) || value.tracks.length > 256 ||
    !isString(value.createdAt) || value.createdAt.trim().length === 0 ||
    !isString(value.updatedAt) || value.updatedAt.trim().length === 0
  ) {
    return false;
  }

  if (value.scrollTrigger !== undefined && !isScrollTriggerConfig(value.scrollTrigger)) {
    return false;
  }

  const trackIds = new Set<string>();
  const trackKeys = new Set<string>();
  for (const track of value.tracks) {
    if (
      !isRecord(track) ||
      !isString(track.id) || track.id.trim().length === 0 || track.id.length > 128 ||
      !isString(track.targetNodeId) || track.targetNodeId.trim().length === 0 || track.targetNodeId.length > 128 ||
      !isString(track.property) || !ANIMATABLE_PROPERTIES_SET.has(track.property) ||
      (track.trimMode !== undefined && !TRIM_PATH_MODES.has(String(track.trimMode))) ||
      !Array.isArray(track.keyframes) || track.keyframes.length > 256
    ) {
      return false;
    }
    const pairKey = `${track.targetNodeId}:${track.property}`;
    if (trackIds.has(track.id) || trackKeys.has(pairKey)) return false;
    trackIds.add(track.id);
    trackKeys.add(pairKey);

    const keyframeIds = new Set<string>();
    for (const kf of track.keyframes) {
      if (
        !isRecord(kf) ||
        !isString(kf.id) || kf.id.trim().length === 0 || kf.id.length > 128 ||
        !isFiniteNumber(kf.timeMs) || kf.timeMs < 0 || kf.timeMs > value.durationMs ||
        !isAnimationEasing(kf.easing)
      ) {
        return false;
      }
      if (keyframeIds.has(kf.id)) return false;
      keyframeIds.add(kf.id);

      if (track.property === 'fill' || track.property === 'stroke') {
        if (!isSafeAnimationColorValue(kf.value)) return false;
      } else if (track.property === 'pathMorph') {
        if (!isValidPathMorphSnapshot(kf.value)) return false;
      } else {
        if (!isFiniteNumber(kf.value)) return false;
        if ((track.property === 'opacity' || track.property === 'shadowOpacity') && (kf.value < 0 || kf.value > 1)) return false;
        if (track.property === 'scale' && (kf.value < 0.05 || kf.value > 10)) return false;
        if ((track.property === 'width' || track.property === 'height') && (kf.value < 1 || kf.value > 20000)) return false;
        if ((track.property === 'radius' || track.property === 'strokeWidth') && (kf.value < 0 || kf.value > 2000)) return false;
        if ((track.property === 'trimStart' || track.property === 'trimEnd') && (kf.value < 0 || kf.value > 100)) return false;
        if (track.property === 'trimOffset' && (kf.value < -1000 || kf.value > 1000)) return false;
        if (track.property === 'motionPathProgress' && (kf.value < -1000 || kf.value > 1000)) return false;
        if ((track.property === 'motionPathStart' || track.property === 'motionPathEnd') && (kf.value < 0 || kf.value > 100)) return false;
        if (track.property === 'motionPathOffset' && (kf.value < -4000 || kf.value > 4000)) return false;
        if ((track.property === 'layerBlur' || track.property === 'backdropBlur' || track.property === 'shadowBlur') && (kf.value < 0 || kf.value > 200)) return false;
        if ((track.property === 'shadowOffsetX' || track.property === 'shadowOffsetY') && (kf.value < -500 || kf.value > 500)) return false;
        if (track.property === 'shadowSpread' && (kf.value < -100 || kf.value > 100)) return false;
        if ((track.property === 'brightness' || track.property === 'contrast' || track.property === 'saturate') && (kf.value < 0 || kf.value > 300)) return false;
        if (track.property === 'grayscale' && (kf.value < 0 || kf.value > 100)) return false;
      }
    }
  }

  if (value.motionPaths !== undefined) {
    if (!Array.isArray(value.motionPaths) || value.motionPaths.length > 64) return false;
    const mpIds = new Set<string>();
    const mpTargets = new Set<string>();
    for (const mp of value.motionPaths) {
      if (
        !isRecord(mp) ||
        !isString(mp.id) || mp.id.trim().length === 0 || mp.id.length > 128 ||
        !isString(mp.targetNodeId) || mp.targetNodeId.trim().length === 0 || mp.targetNodeId.length > 128 ||
        !Array.isArray(mp.points) || mp.points.length < 2 || mp.points.length > 500 ||
        !mp.points.every(isVectorAnchorPoint) ||
        typeof mp.closed !== 'boolean' ||
        (mp.sourcePathNodeId !== undefined && (!isString(mp.sourcePathNodeId) || mp.sourcePathNodeId.trim().length === 0 || mp.sourcePathNodeId.length > 128)) ||
        typeof mp.autoOrient !== 'boolean' ||
        (mp.orientOffsetDeg !== undefined && (!isFiniteNumber(mp.orientOffsetDeg) || mp.orientOffsetDeg < -3600 || mp.orientOffsetDeg > 3600)) ||
        typeof mp.reverse !== 'boolean' ||
        !isFiniteNumber(mp.startPct) || mp.startPct < 0 || mp.startPct > 100 ||
        !isFiniteNumber(mp.endPct) || mp.endPct < 0 || mp.endPct > 100 ||
        !isFiniteNumber(mp.offsetPx) || mp.offsetPx < -2000 || mp.offsetPx > 2000 ||
        typeof mp.constantSpeed !== 'boolean' ||
        !MOTION_PATH_LOOP_MODES.has(String(mp.loopMode)) ||
        (mp.visible !== undefined && typeof mp.visible !== 'boolean')
      ) {
        return false;
      }
      if (mp.pathKeyframes !== undefined) {
        if (!Array.isArray(mp.pathKeyframes) || mp.pathKeyframes.length > 128) return false;
        const pkfIds = new Set<string>();
        for (const pkf of mp.pathKeyframes) {
          if (
            !isRecord(pkf) ||
            !isString(pkf.id) || pkf.id.trim().length === 0 || pkf.id.length > 128 ||
            !isFiniteNumber(pkf.timeMs) || pkf.timeMs < 0 || pkf.timeMs > value.durationMs ||
            !Array.isArray(pkf.points) || pkf.points.length < 2 || pkf.points.length > 500 ||
            !pkf.points.every(isVectorAnchorPoint) ||
            (pkf.easing !== undefined && !isAnimationEasing(pkf.easing))
          ) {
            return false;
          }
          if (pkfIds.has(pkf.id)) return false;
          pkfIds.add(pkf.id);
        }
      }
      if (mpIds.has(mp.id) || mpTargets.has(mp.targetNodeId)) return false;
      mpIds.add(mp.id);
      mpTargets.add(mp.targetNodeId);
    }
  }

  if (value.boneTracks !== undefined) {
    if (!Array.isArray(value.boneTracks) || value.boneTracks.length > 256) return false;
    const boneTrackIds = new Set<string>();
    const boneIdsByRig = new Map<string, Set<string>>();
    for (const bt of value.boneTracks) {
      if (
        !isRecord(bt) ||
        !isString(bt.id) || bt.id.trim().length === 0 || bt.id.length > 128 ||
        !isString(bt.rigId) || bt.rigId.trim().length === 0 || bt.rigId.length > 128 ||
        !isString(bt.boneId) || bt.boneId.trim().length === 0 || bt.boneId.length > 128 ||
        !Array.isArray(bt.keyframes) || bt.keyframes.length > 256
      ) {
        return false;
      }
      let seenBonesForRig = boneIdsByRig.get(bt.rigId);
      if (!seenBonesForRig) {
        seenBonesForRig = new Set<string>();
        boneIdsByRig.set(bt.rigId, seenBonesForRig);
      }
      if (boneTrackIds.has(bt.id) || seenBonesForRig.has(bt.boneId)) return false;
      boneTrackIds.add(bt.id);
      seenBonesForRig.add(bt.boneId);

      const boneKfIds = new Set<string>();
      const boneKfTimes = new Set<number>();
      for (const bkf of bt.keyframes) {
        if (
          !isRecord(bkf) ||
          !isString(bkf.id) || bkf.id.trim().length === 0 || bkf.id.length > 128 ||
          !isFiniteNumber(bkf.timeMs) ||
          Math.round(bkf.timeMs) !== bkf.timeMs ||
          bkf.timeMs < 0 || bkf.timeMs > value.durationMs ||
          !isAnimationEasing(bkf.easing) ||
          !isRecord(bkf.pose)
        ) {
          return false;
        }
        if (boneKfIds.has(bkf.id)) return false;
        if (boneKfTimes.has(bkf.timeMs)) return false;
        boneKfIds.add(bkf.id);
        boneKfTimes.add(bkf.timeMs);

        const pose = bkf.pose;
        for (const poseKey of Object.keys(pose)) {
          if (
            poseKey !== 'translateX' &&
            poseKey !== 'translateY' &&
            poseKey !== 'slide' &&
            poseKey !== 'rotationDeg' &&
            poseKey !== 'stretch' &&
            poseKey !== 'squashStrength'
          ) {
            return false;
          }
        }
        if (pose.translateX !== undefined && (!isFiniteNumber(pose.translateX) || pose.translateX < -20000 || pose.translateX > 20000)) return false;
        if (pose.translateY !== undefined && (!isFiniteNumber(pose.translateY) || pose.translateY < -20000 || pose.translateY > 20000)) return false;
        if (pose.slide !== undefined && (!isFiniteNumber(pose.slide) || pose.slide < -20000 || pose.slide > 20000)) return false;
        if (pose.rotationDeg !== undefined && (!isFiniteNumber(pose.rotationDeg) || pose.rotationDeg < -36000 || pose.rotationDeg > 36000)) return false;
        if (pose.stretch !== undefined && (!isFiniteNumber(pose.stretch) || pose.stretch <= 0 || pose.stretch > 20)) return false;
        if (pose.squashStrength !== undefined && (!isFiniteNumber(pose.squashStrength) || pose.squashStrength < 0 || pose.squashStrength > 2)) return false;
      }
    }
  }
  return true;
}

export function validateClipBoneTracksReferences(
  clips: readonly AnimationClip[],
  rigs: readonly RigDefinition[] | undefined,
  scopeLabel: string,
): string | null {
  let bonesByRigId: Map<string, Set<string>> | null = null;
  for (const clip of clips) {
    if (!clip.boneTracks || clip.boneTracks.length === 0) continue;
    if (!bonesByRigId) {
      bonesByRigId = new Map<string, Set<string>>();
      if (rigs) {
        for (const rig of rigs) {
          bonesByRigId.set(rig.id, new Set(rig.bones.map((bone) => bone.id)));
        }
      }
    }
    for (const bt of clip.boneTracks) {
      const boneIds = bonesByRigId.get(bt.rigId);
      if (!boneIds) {
        return `Animation clip "${clip.name}" in ${scopeLabel} references missing or out-of-scope rig "${bt.rigId}".`;
      }
      if (!boneIds.has(bt.boneId)) {
        return `Animation clip "${clip.name}" in ${scopeLabel} references missing bone "${bt.boneId}" in rig "${bt.rigId}".`;
      }
    }
  }
  return null;
}

export function isAnimationClipList(value: unknown): value is AnimationClip[] {
  if (!Array.isArray(value) || value.length > 128) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!isAnimationClip(item)) return false;
    if (ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}
