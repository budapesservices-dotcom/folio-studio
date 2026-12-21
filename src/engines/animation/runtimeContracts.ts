import type {
  AnimationClip,
  BoneBehaviorCapabilities,
  FolioDocument,
  TrimPathMode,
} from '../../core/document/types';
import type { EvaluatedMorphGeometry } from '../../core/document/pathMorph';

export type { BoneBehaviorCapabilities };

/**
 * FOLIO Unified Motion Runtime — Core Data Contracts (Phase 1 + Phase 2A)
 *
 * Explicitly separates:
 *   1. AST Source (`AnimationClip`, `RigDefinition` on `FolioDocument`)
 *   2. Scope & Ownership (`MotionClipScope`, `MotionClipOwnerContext`, `ResolvedMotionClip`)
 *   3. Motion Pose & Composable Layers (`AnimatedNodePose`, `MotionPoseMap`, `MotionPoseLayer`)
 *   4. Evaluation Pipeline (`MotionEvaluationContext`, `MotionEvaluationResult`)
 *   5. Rendering Adapter Boundary (`MotionRenderingAdapter`)
 *   6. Composable Bone Behavior Capabilities (canonical AST contract in `core/document/types.ts`)
 */

export interface AnimatedNodePose {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  opacity?: number;
  rotation?: number;
  scale?: number;
  scaleX?: number;
  scaleY?: number;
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
 * Phase 1 evaluates `keyframe-clip` and `component-instance`; Phase 2A activates `rig-fk`;
 * future phases plug in `rig-ik`, `spring-physics`, and `state-machine`.
 */
export type MotionSourceKind =
  | 'keyframe-clip'
  | 'component-instance'
  | 'rig-fk'
  | 'rig-ik'
  | 'spring-physics'
  | 'state-machine';

export type MotionBlendMode = 'override' | 'additive';

/**
 * Explicit coordinate space of numeric transform values in a `MotionPoseLayer`:
 * - `'absolute'`: document-space absolute values (e.g. `x: 240`, `rotation: 45`).
 * - `'delta'`: additive offsets relative to the prior composed pose or base node AST
 *   (e.g. `x: +20`, `rotation: +15`, `scale: 1.2` adding `+0.2`).
 */
export type MotionPoseCoordinateSpace = 'absolute' | 'delta' | 'base-relative';

/**
 * Canonical default evaluation priority per motion source (lower applies first,
 * higher layers apply later and win conflicting override properties). Every layer
 * uses its explicit priority when supplied, otherwise this source default.
 */
export const MOTION_SOURCE_DEFAULT_PRIORITY: Readonly<Record<MotionSourceKind, number>> = Object.freeze({
  'keyframe-clip': 100,
  'component-instance': 150,
  'rig-fk': 200,
  'rig-ik': 300,
  'spring-physics': 400,
  'state-machine': 500,
});

/**
 * Deterministic property conflict contract across editor runtimes:
 * 1. Responsive Layout resolves first and supplies base document geometry.
 * 2. Motion Timeline pose layers use source priority 100 by default.
 * 3. State Machine pose layers use source priority 500 by default and therefore
 *    override Timeline values for colliding properties.
 * 4. Node Logic Set Layer overrides are applied after the composed motion document
 *    (priority 600); they are an imperative override stage, not a pose layer.
 *
 * Explicit per-layer priorities replace the relevant defaults. Equal priorities
 * preserve source array order, so the later layer wins an override collision.
 */
export const PROPERTY_RESOLUTION_ORDER = Object.freeze({
  responsiveLayout: 0,
  motionTimeline: MOTION_SOURCE_DEFAULT_PRIORITY['keyframe-clip'],
  stateMachine: MOTION_SOURCE_DEFAULT_PRIORITY['state-machine'],
  nodeLogic: MOTION_SOURCE_DEFAULT_PRIORITY['state-machine'] + 100,
});

export interface MotionPoseLayer {
  readonly id: string;
  readonly source: MotionSourceKind;
  readonly blendMode: MotionBlendMode;
  /** Normalized layer influence in `[0, 1]`. */
  readonly weight: number;
  /**
   * Explicit coordinate space of pose values. Defaults to `'delta'` when `blendMode === 'additive'`
   * and `'absolute'` when `blendMode === 'override'`.
   */
  readonly coordinateSpace?: MotionPoseCoordinateSpace;
  /**
   * Optional explicit composition priority (lower applies first, higher wins on override).
   * When omitted, the canonical source default priority is used. Equal priorities preserve input array order.
   */
  readonly priority?: number;
  readonly poses: Readonly<MotionPoseMap>;
}

/**
 * Ordered stages of the Unified Motion Evaluation Pipeline:
 *   1. `clip-sample`     — timeline tracks, motion paths, shape morph, rig FK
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
