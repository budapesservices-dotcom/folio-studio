import type {
  AnimationClip,
  FolioDocument,
  TrimPathMode,
} from '../../core/document/types';
import type { EvaluatedMorphGeometry } from '../../core/document/pathMorph';

/**
 * FOLIO Unified Motion Runtime — Core Data Contracts (Phase 1 Foundation)
 *
 * Explicitly separates:
 *   1. AST Source (`AnimationClip` in `project.animations` or `ComponentDefinition.animations`)
 *   2. Scope & Ownership (`MotionClipScope`, `MotionClipOwnerContext`, `ResolvedMotionClip`)
 *   3. Motion Pose & Composable Layers (`AnimatedNodePose`, `MotionPoseMap`, `MotionPoseLayer`)
 *   4. Evaluation Pipeline (`MotionEvaluationContext`, `MotionEvaluationResult`)
 *   5. Rendering Adapter Boundary (`MotionRenderingAdapter`)
 *   6. Phase 2+ Composable Rig/Bone Capability Descriptors (pure runtime contracts;
 *      NOT persisted in `.flop` AST until Phase 2 evaluators exist)
 */

export interface AnimatedNodePose {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  opacity?: number;
  rotation?: number;
  scale?: number;
  radius?: number;
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  pathMorph?: string;
  /** Pre-evaluated morph geometry produced directly from cached PreparedMorphPair (zero JSON overhead). */
  pathMorphGeometry?: EvaluatedMorphGeometry;
  motionPathProgress?: number;
  motionPathStart?: number;
  motionPathEnd?: number;
  motionPathOffset?: number;
  motionPathCenterX?: number;
  motionPathCenterY?: number;
  motionPathAutoOrient?: boolean;
  motionPathRotationDeg?: number;
  trimStart?: number;
  trimEnd?: number;
  trimOffset?: number;
  trimMode?: TrimPathMode;
  layerBlur?: number;
  backdropBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  shadowBlur?: number;
  shadowSpread?: number;
  shadowOpacity?: number;
  brightness?: number;
  contrast?: number;
  saturate?: number;
  grayscale?: number;
}

/** Evaluated map of canonical or instance-scoped `nodeId` -> transient visual pose. */
export type MotionPoseMap = Record<string, AnimatedNodePose>;

/** Ownership scope of an animation clip inside the Unified Project Model. */
export type MotionClipScope = 'page' | 'component-master' | 'component-instance';

/**
 * Describes where a resolved clip lives without duplicating component clips into
 * `project.animations`.
 */
export interface MotionClipOwnerContext {
  readonly scope: MotionClipScope;
  readonly pageId?: string;
  readonly componentId?: string;
  /** Full instance path ID when instantiated on a page or inside a parent component (e.g. `inst-1` or `outer__inner`). */
  readonly instanceId?: string;
  /** Original clip ID as authored in `project.animations` or `ComponentDefinition.animations`. */
  readonly sourceClipId: string;
}

/**
 * Scope-resolved animation clip consumed uniformly by Headless Prototype Runtime,
 * Logic Validator, Live Preview, CSS/SVG/Video Export, and React TSX Export.
 */
export interface ResolvedMotionClip {
  /** Globally unambiguous runtime ID (`clip-1` for page clips, `${instanceId}__${clipId}` for component instances). */
  readonly scopedClipId: string;
  /** Deterministic CSS playback trigger class (`.folio-anim-play-...`). */
  readonly cssClassName: string;
  /** Ready-to-evaluate clip whose track/motionPath targetNodeIds match the target document/DOM scope. */
  readonly clip: AnimationClip;
  readonly owner: MotionClipOwnerContext;
  readonly targetNodeIds: readonly string[];
}

/**
 * Identifies the motion producer contributing a pose layer into the Unified Motion Pipeline.
 * Phase 1 evaluates `keyframe-clip`; future phases plug in `rig-fk`, `rig-ik`, `spring-physics`,
 * and `state-machine` into the exact same pose composition stage.
 */
export type MotionSourceKind =
  | 'keyframe-clip'
  | 'component-instance'
  | 'rig-fk'
  | 'rig-ik'
  | 'spring-physics'
  | 'state-machine';

export type MotionBlendMode = 'override' | 'additive';

export interface MotionPoseLayer {
  readonly id: string;
  readonly source: MotionSourceKind;
  readonly blendMode: MotionBlendMode;
  /** Normalized layer influence in `[0, 1]`. */
  readonly weight: number;
  readonly poses: Readonly<MotionPoseMap>;
}

/**
 * Ordered stages of the Unified Motion Evaluation Pipeline:
 *   1. `clip-sample`     — timeline tracks, motion paths, shape morph
 *   2. `pose-blend`      — weighted override/additive pose layer composition
 *   3. `hierarchy-apply` — parent-child transform & opacity inheritance
 *   4. `render-adapter`  — projection to Canvas DOM/SVG, CSS, SVG SMIL, Video, or React TSX
 */
export type MotionEvaluationStage =
  | 'clip-sample'
  | 'pose-blend'
  | 'hierarchy-apply'
  | 'render-adapter';

export interface MotionEvaluationContext {
  readonly timeMs: number;
  readonly reducedMotion?: boolean;
  readonly scope: MotionClipScope;
  readonly scopeOwnerId?: string;
}

export interface MotionEvaluationResult {
  readonly timeMs: number;
  readonly poses: MotionPoseMap;
  readonly document: FolioDocument;
}

/**
 * Adapter boundary allowing Canvas, Live Preview, Export (HTML/CSS/SVG/Video/React),
 * and future WebGL/Rig renderers to consume the exact same evaluated pose output.
 */
export interface MotionRenderingAdapter<TTarget, TOutput> {
  readonly id: string;
  apply(target: TTarget, poses: Readonly<MotionPoseMap>, context: MotionEvaluationContext): TOutput;
}

/**
 * Phase 2+ Forward-Compatible Composable Bone Behavior Contract.
 *
 * Architectural invariant: Bone behaviors are COMPOSABLE CAPABILITIES, NOT mutually exclusive
 * bone types. A single bone can combine e.g. `stretch` + `squashStretch` + `elasticSpring`
 * without duplicating AST types or breaking kinematics solvers.
 *
 * NOTE: Intentionally NOT added to `.flop` AST (`src/core/document/types.ts`) in Phase 1
 * because Phase 1 does not yet implement Rig/Bone editors or solvers.
 */
export interface BoneBehaviorCapabilities {
  /** Pinned root or target anchor constraint. */
  readonly anchor?: boolean;
  /** Rigid length-preserving bone segment (default FK/IK behavior). */
  readonly rigid?: boolean;
  /** Longitudinal length stretching along bone axis. */
  readonly stretch?: boolean;
  /** Volume-preserving squash & stretch coupling perpendicular scale to stretch factor. */
  readonly squashStretch?: boolean;
  /** Secondary spring/damping overshoot driven by parent velocity. */
  readonly elasticSpring?: boolean;
  /** Subdivided bendable / segmented spline chain. */
  readonly segmentedChain?: boolean;
}
