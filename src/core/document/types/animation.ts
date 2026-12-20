import type { BonePose } from './rig';
import type { TrimPathMode } from './styling';
import type { VectorAnchorPoint } from './vector';
import type { ScrollTriggerConfig } from './scroll';

export type LegacyAnimationEasing =
  | 'linear'
  | 'ease'
  | 'ease-in'
  | 'ease-out'
  | 'ease-in-out'
  | 'spring';

export type AnimationEasingPreset =
  | LegacyAnimationEasing
  // Standard Penner families
  | 'ease-in-sine'
  | 'ease-out-sine'
  | 'ease-in-out-sine'
  | 'ease-in-quad'
  | 'ease-out-quad'
  | 'ease-in-out-quad'
  | 'ease-in-cubic'
  | 'ease-out-cubic'
  | 'ease-in-out-cubic'
  | 'ease-in-quart'
  | 'ease-out-quart'
  | 'ease-in-out-quart'
  // UI & Design System curves
  | 'apple-ease'
  | 'ios-sheet'
  | 'material-standard'
  | 'material-emphasized'
  | 'material-decelerate'
  | 'material-accelerate'
  | 'fluent-standard'
  | 'fluent-decelerate'
  | 'fluent-accelerate'
  | 'framer-smooth'
  | 'snappy-ui'
  | 'swift-out'
  // Dynamic & High-contrast curves
  | 'ease-in-quint'
  | 'ease-out-quint'
  | 'ease-in-out-quint'
  | 'ease-in-expo'
  | 'ease-out-expo'
  | 'ease-in-out-expo'
  | 'ease-in-circ'
  | 'ease-out-circ'
  | 'ease-in-out-circ'
  | 'fast-slow-fast'
  | 'slow-fast-slow'
  | 'whip-in-out'
  // Physics (Springs & Bounces)
  | 'spring-gentle'
  | 'spring-snappy'
  | 'spring-bouncy'
  | 'spring-stiff'
  | 'spring-wobbly'
  | 'spring-heavy'
  | 'bounce-in'
  | 'bounce-out'
  | 'bounce-in-out'
  | 'bounce-soft'
  // Expressive (Overshoot, Anticipation, Elastic)
  | 'overshoot-out'
  | 'overshoot-soft'
  | 'overshoot-bold'
  | 'back-in'
  | 'back-in-out'
  | 'anticipation-snap'
  | 'elastic-in'
  | 'elastic-out'
  | 'elastic-in-out'
  | 'elastic-soft'
  // Stepped & Quantized
  | 'steps-2'
  | 'steps-4'
  | 'steps-6'
  | 'steps-8'
  | 'steps-12'
  | 'step-end';

export interface CubicBezierEasing {
  type: 'cubic-bezier';
  /** First control point [x1, y1] with x1 in [0, 1] and y1 allowing overshoot. */
  p1: [number, number];
  /** Second control point [x2, y2] with x2 in [0, 1] and y2 allowing overshoot. */
  p2: [number, number];
}

export interface MultiPointEasingStop {
  /** Normalized progress time in [0, 1]. */
  x: number;
  /** Normalized output progress (may overshoot outside [0, 1]). */
  y: number;
}

export interface MultiPointEasing {
  type: 'multi-point';
  /** Monotonic stops sorted by x, starting at x=0 and ending at x=1. */
  points: MultiPointEasingStop[];
}

export type AnimationEasing =
  | AnimationEasingPreset
  | CubicBezierEasing
  | MultiPointEasing;

export interface CustomEasingPreset {
  id: string;
  name: string;
  easing: AnimationEasing;
}

export type AnimatableProperty =
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'opacity'
  | 'rotation'
  | 'scale'
  | 'radius'
  | 'fill'
  | 'stroke'
  | 'strokeWidth'
  | 'pathMorph'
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

export type MotionPathLoopMode = 'none' | 'loop' | 'ping-pong';

/**
 * Keyframed snapshot of a Motion Path's world-space cubic Bézier geometry
 * so the trajectory curve itself can animate smoothly over time.
 */
export interface MotionPathShapeKeyframe {
  id: string;
  /** Time offset in milliseconds within [0, clip.durationMs]. */
  timeMs: number;
  /** Cubic Bézier anchors in world/document coordinates (min 2 points). */
  points: VectorAnchorPoint[];
  /** Optional easing curve applied when interpolating into this keyframe. */
  easing?: AnimationEasing;
}

/**
 * Motion Path binding stored inside an `AnimationClip` for a target node.
 * Anchor points and handles are stored in world/document coordinates so the
 * path stays anchored in space while the node travels along it.
 */
export interface MotionPathBinding {
  id: string;
  targetNodeId: string;
  /** Cubic Bézier anchors in world/document coordinates (min 2 points). */
  points: VectorAnchorPoint[];
  /** Optional time-keyframed trajectory snapshots allowing the motion path curve itself to morph over time. */
  pathKeyframes?: MotionPathShapeKeyframe[];
  /** Whether the last anchor connects back to the first anchor. */
  closed: boolean;
  /** Optional source `PathNode.id` if created from an existing vector layer. */
  sourcePathNodeId?: string;
  /** Automatically rotate the object to align with the curve tangent. */
  autoOrient: boolean;
  /** Additional rotation offset in degrees applied when `autoOrient` is true. */
  orientOffsetDeg?: number;
  /** Traverse the path from end to start. */
  reverse: boolean;
  /** Start window along the path (0..100%). */
  startPct: number;
  /** End window along the path (0..100%). */
  endPct: number;
  /** Perpendicular offset from the path in px (along the curve normal). */
  offsetPx: number;
  /** Reparameterize by arc length for uniform constant speed along curves. */
  constantSpeed: boolean;
  /** Repetition mode along the path (`none`, `loop`, or `ping-pong`). */
  loopMode: MotionPathLoopMode;
  /** Whether the motion path guide curve is shown on Canvas (default: true). */
  visible?: boolean;
}

export interface AnimationKeyframe {
  id: string;
  /** Time offset in milliseconds within [0, clip.durationMs]. */
  timeMs: number;
  /** Numeric value for geometry/opacity/scale/rotation/radius/strokeWidth/effects/path studio, CSS color string for fill/stroke, or serialized PathMorphSnapshot JSON for pathMorph. */
  value: number | string;
  easing: AnimationEasing;
}

export interface AnimationTrack {
  id: string;
  targetNodeId: string;
  property: AnimatableProperty;
  /** Optional Trim Path distribution mode for Trim Path tracks (`simultaneous` or `sequential`). */
  trimMode?: TrimPathMode;
  keyframes: AnimationKeyframe[];
}

/**
 * Keyframed BonePose snapshot at a specific timestamp inside an `AnimationClip`.
 * Stores transient pose deltas relative to `RigBone.restPose` — never mutates Rest Pose.
 */
export interface BoneAnimationKeyframe {
  id: string;
  /** Time offset in milliseconds within [0, clip.durationMs]. */
  timeMs: number;
  /** Recorded bone pose delta (rotation, translation, slide, stretch, squash). */
  pose: BonePose;
  /** Easing curve applied when interpolating into this keyframe. */
  easing: AnimationEasing;
}

/**
 * Native Bone Animation track bound to permanent `rigId` and `boneId` identifiers.
 */
export interface BoneAnimationTrack {
  id: string;
  /** Permanent `RigDefinition.id` inside the owning Page or Component document. */
  rigId: string;
  /** Permanent `RigBone.id` inside the referenced rig. */
  boneId: string;
  keyframes: BoneAnimationKeyframe[];
}

/** Supported ARPAbet-style symbols accepted by the native facial phoneme timeline. */
export const ANIMATION_PHONEME_SYMBOLS = [
  'AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'EH', 'ER', 'EY', 'IH', 'IY',
  'OW', 'OY', 'UH', 'UW', 'F', 'V', 'L', 'M', 'B', 'P', 'W', 'Q',
  'TH', 'DH', 'CH', 'JH', 'SH', 'ZH', 'S', 'Z', 'SIL', 'SP', 'PAUSE',
] as const;
export type AnimationPhonemeSymbol = (typeof ANIMATION_PHONEME_SYMBOLS)[number];

/** One authored phoneme interval. Adjacent and overlapping intervals are allowed for co-articulation. */
export interface PhonemeTimelineToken {
  id: string;
  phoneme: AnimationPhonemeSymbol;
  /** Start time in milliseconds within the owning clip. */
  startMs: number;
  /** Exclusive end time in milliseconds within the owning clip. */
  endMs: number;
}

/** Per-rig phoneme source track, converted to viseme weights by the canonical facial evaluator. */
export interface FacialPhonemeTrack {
  id: string;
  rigId: string;
  tokens: PhonemeTimelineToken[];
  /** Co-articulation fade window in milliseconds; defaults to 55 and is bounded to [0, 250]. */
  coarticulationMs?: number;
}

export interface AnimationClip {
  id: string;
  name: string;
  pageId: string;
  durationMs: number;
  loop: boolean;
  autoplay: boolean;
  tracks: AnimationTrack[];
  /** Optional FOLIO Path Studio Motion Path bindings scoped to this clip. */
  motionPaths?: MotionPathBinding[];
  /** Optional native Bone Rig animation tracks (Phase 2C) scoped to this clip. */
  boneTracks?: BoneAnimationTrack[];
  /** Optional authored phoneme-to-viseme timelines, scoped by rig and clip time. */
  facialPhonemeTracks?: FacialPhonemeTrack[];
  /** Optional scroll-progress driver; enabled clips are not ambient-autoplayed. */
  scrollTrigger?: ScrollTriggerConfig;
  createdAt: string;
  updatedAt: string;
}
