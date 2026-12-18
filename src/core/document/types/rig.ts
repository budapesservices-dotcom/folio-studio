/**
 * Native Bone Joint types (Phase 2A Foundation).
 * Root anchor behavior is configured separately via `RigDefinition.rootAnchor`,
 * never mixed into `BoneJointType`.
 */
export type BoneJointType = 'fixed' | 'hinge' | 'slider' | 'free';

/**
 * Composable Bone behavior capabilities (NOT mutually exclusive bone types).
 *
 * Phase 2A active capabilities: `anchor`, `rigid`, `stretch`, `squashStretch`.
 * Roadmap (stored safely in AST, NOT active in Phase 2A FK evaluator):
 * `elasticSpring`, `segmentedChain`.
 */
export interface BoneSpringSettings {
  /** Spring stiffness in [0.1, 2000]. Higher values follow targets more tightly. */
  readonly stiffness?: number;
  /** Velocity damping in [0, 100]. Higher values reduce oscillation faster. */
  readonly damping?: number;
  /** Effective spring mass in [0.05, 100]. */
  readonly mass?: number;
  /** Maximum rotational overshoot from the target, in degrees. */
  readonly maxRotationDeg?: number;
  /** Maximum translational overshoot from the target, in document pixels. */
  readonly maxTranslationPx?: number;
  /** Optional constant acceleration in document pixels per second squared. */
  readonly gravityX?: number;
  /** Optional constant acceleration in document pixels per second squared. */
  readonly gravityY?: number;
}

/**
 * Composable Bone behavior capabilities (NOT mutually exclusive bone types).
 * elasticSpring is evaluated by the stateful secondary-motion stage, never by stateless FK.
 */
export interface BoneBehaviorCapabilities {
  /** Pins local bone translation delta to zero while preserving parent inheritance and allowed rotation. */
  readonly anchor?: boolean;
  /** Enforces rigid length preservation (locks effective stretch to 1). */
  readonly rigid?: boolean;
  /** Enables longitudinal stretching along the bone's local +X length axis. */
  readonly stretch?: boolean;
  /** Enables area-preserving squash & stretch coupling perpendicular +Y scale to stretch. */
  readonly squashStretch?: boolean;
  /** Enables the stateful secondary-motion spring stage for this bone. */
  readonly elasticSpring?: boolean;
  /** Optional per-bone spring tuning. Used only when elasticSpring is true. */
  readonly spring?: BoneSpringSettings;
  /** Roadmap (inactive in Phase 2A): subdivided bendable spline chain. */
  readonly segmentedChain?: boolean;
}

export interface BoneJointLimits {
  /** Minimum local rotation delta in degrees (used by `hinge` and `free`). */
  minRotationDeg?: number;
  /** Maximum local rotation delta in degrees (used by `hinge` and `free`). */
  maxRotationDeg?: number;
  /** Minimum translation in px (slider axis for `slider`, fallback X/Y for `free`). */
  minTranslate?: number;
  /** Maximum translation in px (slider axis for `slider`, fallback X/Y for `free`). */
  maxTranslate?: number;
  /** Optional X-axis minimum translation delta in px for `free` joints. */
  minTranslateX?: number;
  /** Optional X-axis maximum translation delta in px for `free` joints. */
  maxTranslateX?: number;
  /** Optional Y-axis minimum translation delta in px for `free` joints. */
  minTranslateY?: number;
  /** Optional Y-axis maximum translation delta in px for `free` joints. */
  maxTranslateY?: number;
  /** Minimum stretch multiplier (> 0) when `stretch` or `squashStretch` is active. */
  minStretch?: number;
  /** Maximum stretch multiplier (> 0) when `stretch` or `squashStretch` is active. */
  maxStretch?: number;
}

export interface BoneJointConfig {
  type: BoneJointType;
  /** Local direction vector for `slider` joints (defaults to `{ x: 1, y: 0 }`). */
  sliderAxis?: { x: number; y: number };
  limits?: BoneJointLimits;
}

/**
 * Rest pose in canonical FOLIO 2D coordinates:
 * - `+X` right, `+Y` down; angles in degrees clockwise.
 * - Bone pivot is at head `(0, 0)` and bone length extends along local `+X`.
 */
export interface BoneRestPose {
  x: number;
  y: number;
  rotationDeg: number;
  /** Rest bone length in px along local +X (must be strictly > 0). */
  length: number;
  scaleX?: number;
  scaleY?: number;
}

/** Transient runtime/input pose delta applied to a bone during FK evaluation. */
export interface BonePose {
  translateX?: number;
  translateY?: number;
  slide?: number;
  rotationDeg?: number;
  /** Longitudinal stretch multiplier (1 = rest length). */
  stretch?: number;
  /** Volume-preservation exponent for `squashStretch` in `[0, 2]` (default 1). */
  squashStrength?: number;
}

/** Dedicated root anchor configuration for a rig (separate from joint types). */
export interface RigRootAnchorConfig {
  x: number;
  y: number;
  rotationDeg?: number;
  pinned?: boolean;
}

export interface RigBone {
  /** Permanent stable bone ID independent of display name or array position. */
  id: string;
  name: string;
  parentBoneId: string | null;
  /** Normalized attachment ratio along parent bone length in `[0, 1]` (default `1` = parent tail). */
  attachRatio?: number;
  restPose: BoneRestPose;
  joint: BoneJointConfig;
  capabilities: BoneBehaviorCapabilities;
}

/** Extensible binding kind: Phase 2A implements `'rigid'`; future phases may add `'skinned-mesh'`. */
export type BoneBindingKind = 'rigid';

export interface BoneBinding {
  /** Permanent stable binding ID. */
  id: string;
  kind: BoneBindingKind;
  boneId: string;
  targetNodeId: string;
  /** Bound node center offset in bone rest-pose local coordinates (px). */
  offsetX: number;
  offsetY: number;
  /** Bound node rotation offset relative to bone rest-pose world rotation (degrees). */
  rotationOffsetDeg: number;
  /** Whether bound node dimensions inherit bone stretch/squash scale (default true). */
  inheritScale?: boolean;
  /** Optional bind-time node base dimensions for deterministic scale application. */
  bindWidth?: number;
  bindHeight?: number;
}

/** A single bone influence for a stable PathNode anchor point. */
export interface BonePathSkinInfluence {
  boneId: string;
  /** Normalized influence weight; all influences for one point sum to 1. */
  weight: number;
}

/** Normalized bone influences keyed by a permanent VectorAnchorPoint.id. */
export interface BonePathPointWeights {
  pointId: string;
  influences: BonePathSkinInfluence[];
}

/**
 * Separate vector-path skin binding. Rigid BoneBinding remains an object transform
 * and is intentionally not overloaded with per-point geometry deformation.
 */
export interface BonePathSkinBinding {
  id: string;
  targetNodeId: string;
  /** Versioned PathNode topology signature captured when the binding was authored. */
  topologySignature: string;
  /** A partial list is allowed; unweighted points remain at their authored positions. */
  pointWeights: BonePathPointWeights[];
}

export interface RigDefinition {
  /** Permanent stable rig ID. */
  id: string;
  name: string;
  schemaVersion: 1;
  rootBoneId: string;
  rootAnchor: RigRootAnchorConfig;
  bones: RigBone[];
  bindings: BoneBinding[];
  /** Optional stable PathNode anchor skin bindings; absent on existing .flop files. */
  pathSkinBindings?: BonePathSkinBinding[];
  createdAt?: string;
  updatedAt?: string;
}

/** Map of permanent `boneId` -> transient `BonePose` input for one rig. */
export type RigPoseMap = Record<string, BonePose>;

/** Map of permanent `rigId` -> `RigPoseMap` for document-level rig evaluation. */
export type DocumentRigPoseInput = Record<string, RigPoseMap>;
