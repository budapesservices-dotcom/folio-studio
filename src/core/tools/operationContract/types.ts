import type { ShapeColorBlendMode } from '../../document/colorBlend';
import type { DesignNode } from '../../document/types';

export type { ShapeColorBlendMode };

export const TOOL_OPERATION_PROTOCOL = 'folio.tool-operation' as const;
export const TOOL_OPERATION_VERSION = 1 as const;

export type ToolOperationProtocol = typeof TOOL_OPERATION_PROTOCOL;
export type ToolOperationVersion = typeof TOOL_OPERATION_VERSION;

export type ToolWorkspaceScope = 'main' | 'component';

/** Active studio authoring mode controlling which Contextual Tool Rack is presented. */
export type WorkspaceToolMode = 'design' | 'animation';

export type Wave1CanvasToolId =
  | 'select'
  | 'direct-selection'
  | 'lasso-selection'
  | 'magic-wand'
  | 'hand'
  | 'scrubby-zoom';

export type AnimationCanvasToolId =
  | 'bone-select'
  | 'bone-create'
  | 'bone-edit'
  | 'bone-joint'
  | 'bone-reparent'
  | 'bone-bind'
  | 'bone-unbind'
  | 'bone-pose'
  | 'bone-ik'
  | 'bone-anchor';

export type StudioCanvasToolId =
  | Wave1CanvasToolId
  | 'scale'
  | 'frame'
  | 'section'
  | 'draw-rect'
  | 'draw-ellipse'
  | 'draw-triangle'
  | 'draw-line'
  | 'draw-arrow'
  | 'draw-polygon'
  | 'draw-star'
  | 'pen'
  | 'curvature'
  | 'anchor-point'
  | 'pencil'
  | 'brush'
  | 'eraser'
  | 'paint-bucket'
  | 'smooth'
  | 'scissors'
  | 'shape-builder'
  | 'draw-text'
  | 'rotate'
  | 'eyedropper'
  | 'measure'
  | AnimationCanvasToolId;

export type CanvasToolId = StudioCanvasToolId;

export type CanvasToolGroupId =
  | 'selection'
  | 'layout'
  | 'shapes'
  | 'vector'
  | 'type'
  | 'transform'
  | 'inspect'
  | 'navigation'
  | 'rig-select'
  | 'rig-create'
  | 'rig-edit'
  | 'rig-joint'
  | 'rig-reparent'
  | 'rig-bind'
  | 'rig-unbind'
  | 'rig-pose'
  | 'rig-ik'
  | 'rig-anchor';

export const DESIGN_CANVAS_TOOL_IDS: readonly CanvasToolId[] = Object.freeze([
  'select',
  'direct-selection',
  'lasso-selection',
  'magic-wand',
  'hand',
  'scrubby-zoom',
  'scale',
  'frame',
  'section',
  'draw-rect',
  'draw-ellipse',
  'draw-triangle',
  'draw-line',
  'draw-arrow',
  'draw-polygon',
  'draw-star',
  'pen',
  'curvature',
  'anchor-point',
  'pencil',
  'brush',
  'eraser',
  'paint-bucket',
  'smooth',
  'scissors',
  'shape-builder',
  'draw-text',
  'rotate',
  'eyedropper',
  'measure',
]);

export const ANIMATION_CANVAS_TOOL_IDS: readonly AnimationCanvasToolId[] = Object.freeze([
  'bone-select',
  'bone-create',
  'bone-edit',
  'bone-joint',
  'bone-reparent',
  'bone-bind',
  'bone-unbind',
  'bone-pose',
  'bone-ik',
  'bone-anchor',
]);

export const CANVAS_TOOL_IDS: readonly CanvasToolId[] = Object.freeze([
  ...DESIGN_CANVAS_TOOL_IDS,
  ...ANIMATION_CANVAS_TOOL_IDS,
]);

const CANVAS_TOOL_ID_SET: ReadonlySet<string> = new Set(CANVAS_TOOL_IDS);
const ANIMATION_TOOL_ID_SET: ReadonlySet<string> = new Set(ANIMATION_CANVAS_TOOL_IDS);

export function isCanvasToolId(value: unknown): value is CanvasToolId {
  return typeof value === 'string' && CANVAS_TOOL_ID_SET.has(value);
}

export function isAnimationCanvasToolId(value: unknown): value is AnimationCanvasToolId {
  return typeof value === 'string' && ANIMATION_TOOL_ID_SET.has(value);
}

export type VectorBrushPreset = 'round' | 'calligraphy' | 'tapered' | 'marker';
export type VectorBrushCap = 'round' | 'square' | 'butt';
export type VectorEraserMode = 'slice' | 'object';
export type VectorEraserTarget = 'selected' | 'all';
export type PaintBucketTarget = 'fill' | 'stroke' | 'smart-region';
export type PaintBucketGapTolerance = 'tight' | 'medium' | 'loose';

export interface CanvasToolOptions {
  polygonSides: number;
  starPoints: number;
  starInnerRatio: number;
  strokeWidth: number;
  strokeColor: string;
  fillColor: string;
  keepToolActive: boolean;
  smoothRadius: number;
  /** Color blending mode when merging different-colored shapes (Shape Builder, Pathfinder Unite, Combine) */
  colorBlendMode: ShapeColorBlendMode;
  /** Vector Brush settings (Zero-Typing) */
  brushPreset: VectorBrushPreset;
  brushSize: number;
  brushStabilizer: number;
  brushColor: string;
  brushTokenId?: string;
  brushCap: VectorBrushCap;
  /** Vector Eraser settings (Zero-Typing) */
  eraserSize: number;
  eraserMode: VectorEraserMode;
  eraserTarget: VectorEraserTarget;
  /** Paint Bucket settings (Zero-Typing) */
  paintBucketColor: string;
  paintBucketTokenId?: string;
  paintBucketTarget: PaintBucketTarget;
  /** Runtime-only Lasso Selection target, mode & coverage threshold (never serialized to .flop) */
  lassoTarget?: 'objects' | 'anchors';
  lassoMode?: 'crossing' | 'enclosed' | 'coverage';
  lassoCoverageThreshold?: number;
  paintBucketGapTolerance: PaintBucketGapTolerance;
}

export const DEFAULT_CANVAS_TOOL_OPTIONS: CanvasToolOptions = {
  polygonSides: 6,
  starPoints: 5,
  starInnerRatio: 0.44,
  strokeWidth: 0,
  strokeColor: '#000000',
  fillColor: '#000000',
  keepToolActive: false,
  smoothRadius: 34,
  colorBlendMode: 'linear',
  brushPreset: 'round',
  brushSize: 10,
  brushStabilizer: 45,
  brushColor: '#000000',
  brushCap: 'round',
  eraserSize: 24,
  eraserMode: 'slice',
  eraserTarget: 'all',
  paintBucketColor: '#000000',
  paintBucketTarget: 'fill',
  paintBucketGapTolerance: 'medium',
};

export type ToolOperationCategory =
  | 'document-mutation'
  | 'selection'
  | 'viewport'
  | 'tool-state';

export interface CreateNodesOperationPayload {
  readonly kind: 'create-nodes';
  readonly nodes: readonly DesignNode[];
  readonly openInlineTextForNodeId?: string;
}

export interface TransformNodesOperationPayload {
  readonly kind: 'transform-nodes';
  readonly nodes: readonly DesignNode[];
  readonly coalesceKey?: string;
}

export interface ReplaceNodeWithNodesOperationPayload {
  readonly kind: 'replace-node-with-nodes';
  readonly nodeId: string;
  readonly nodes: readonly DesignNode[];
}

export interface ReplaceNodesOperationPayload {
  readonly kind: 'replace-nodes';
  readonly removeIds: readonly string[];
  readonly insertNodes: readonly DesignNode[];
  readonly selectIds?: readonly string[];
}

export interface SampleColorOperationPayload {
  readonly kind: 'sample-color';
  readonly color: string;
  readonly sourceName: string;
  readonly target: 'fill' | 'stroke';
}

export interface CommitInlineTextOperationPayload {
  readonly kind: 'commit-inline-text';
  readonly nodeId: string;
  readonly text: string;
}

export interface MoveLayerOperationPayload {
  readonly kind: 'move-layer';
  readonly nodeId: string;
  readonly targetId: string;
  readonly position: 'before' | 'after' | 'inside';
}

export interface SelectNodesOperationPayload {
  readonly kind: 'select-nodes';
  readonly nodeIds: readonly string[];
}

export interface ViewportUpdateOperationPayload {
  readonly kind: 'viewport-update';
  readonly pan?: { readonly x: number; readonly y: number };
  readonly zoom?: number;
}

export interface SwitchToolOperationPayload {
  readonly kind: 'switch-tool';
  readonly nextToolId: CanvasToolId;
}

export interface NotifyOperationPayload {
  readonly kind: 'notify';
  readonly message: string;
}

export type DocumentMutationOperationPayload =
  | CreateNodesOperationPayload
  | TransformNodesOperationPayload
  | ReplaceNodeWithNodesOperationPayload
  | ReplaceNodesOperationPayload
  | SampleColorOperationPayload
  | CommitInlineTextOperationPayload
  | MoveLayerOperationPayload;

export type ToolOperationPayload =
  | DocumentMutationOperationPayload
  | SelectNodesOperationPayload
  | ViewportUpdateOperationPayload
  | SwitchToolOperationPayload
  | NotifyOperationPayload;

export interface ToolOperationMetadata {
  readonly atomicHistoryStep: boolean;
  readonly description?: string;
}

export interface ToolOperationEnvelope<TPayload extends ToolOperationPayload = ToolOperationPayload> {
  readonly protocol: ToolOperationProtocol;
  readonly version: ToolOperationVersion;
  readonly operationId: string;
  readonly toolId: CanvasToolId;
  readonly workspace: ToolWorkspaceScope;
  readonly category: ToolOperationCategory;
  readonly payload: TPayload;
  readonly metadata: ToolOperationMetadata;
}

export type DocumentMutationToolOperation =
  | ToolOperationEnvelope<CreateNodesOperationPayload>
  | ToolOperationEnvelope<TransformNodesOperationPayload>
  | ToolOperationEnvelope<ReplaceNodeWithNodesOperationPayload>
  | ToolOperationEnvelope<ReplaceNodesOperationPayload>
  | ToolOperationEnvelope<SampleColorOperationPayload>
  | ToolOperationEnvelope<CommitInlineTextOperationPayload>
  | ToolOperationEnvelope<MoveLayerOperationPayload>;

export type ToolOperation =
  | DocumentMutationToolOperation
  | ToolOperationEnvelope<SelectNodesOperationPayload>
  | ToolOperationEnvelope<ViewportUpdateOperationPayload>
  | ToolOperationEnvelope<SwitchToolOperationPayload>
  | ToolOperationEnvelope<NotifyOperationPayload>;

/**
 * Structural subset of Studio Tool transition outputs relevant to the
 * Tool Operation Contract. Keeps this core contract independent of
 * `src/engines/canvas/*` internals.
 */
export interface ToolTransitionCommitOutput {
  readonly commitNodes?: readonly DesignNode[];
  readonly coalesceKey?: string | null;
  readonly createNodes?: readonly DesignNode[];
  readonly replaceNodeWithNodes?: {
    readonly nodeId: string;
    readonly nodes: readonly DesignNode[];
  };
  readonly replaceNodes?: {
    readonly removeIds: readonly string[];
    readonly insertNodes: readonly DesignNode[];
  };
  readonly moveLayer?: {
    readonly nodeId: string;
    readonly targetId: string;
    readonly position: 'before' | 'after' | 'inside';
  };
  readonly selection?: readonly string[];
  readonly sampledColor?: {
    readonly color: string;
    readonly sourceName: string;
    readonly target?: 'fill' | 'stroke';
  };
  readonly editTextNodeId?: string;
  readonly nextToolId?: CanvasToolId;
  readonly notice?: string;
  readonly pan?: { readonly x: number; readonly y: number };
  readonly zoom?: number;
  readonly operations?: readonly ToolOperation[];
}

export type ToolOperationValidationErrorCode =
  | 'INVALID_ENVELOPE'
  | 'UNSUPPORTED_PROTOCOL'
  | 'UNSUPPORTED_VERSION'
  | 'INVALID_TOOL'
  | 'INVALID_CATEGORY'
  | 'INVALID_METADATA'
  | 'INVALID_PAYLOAD'
  | 'EMPTY_OPERATION'
  | 'INVALID_NODE'
  | 'INVALID_GEOMETRY'
  | 'DUPLICATE_NODE_ID'
  | 'INVALID_COLOR'
  | 'INVALID_VIEWPORT';

export interface ToolOperationEnvelopeValidationResult {
  readonly ok: boolean;
  readonly code?: ToolOperationValidationErrorCode;
  readonly path?: string;
  readonly error?: string;
}

export const TOOL_OPERATION_LIMITS = Object.freeze({
  maxNodesPerOperation: 500,
  maxSelectionIds: 1000,
  maxPathPoints: 5000,
  maxSubpaths: 256,
  maxIdLength: 256,
  maxNameLength: 512,
  maxColorLength: 128,
  maxTextLength: 10000,
  maxMessageLength: 1024,
});
