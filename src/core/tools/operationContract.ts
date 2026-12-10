/**
 * Public barrel for the FOLIO Tool Operation Contract.
 *
 * Framework-independent submodules live under `src/core/tools/operationContract/`:
 * - `types.ts`              — tool IDs, tool options, payload/envelope types, limits
 * - `primitives.ts`         — key allowlists, enum sets, plain-record/dense-array guards
 * - `styleValidation.ts`    — vector handle, anchor, corner-radii, shape/path/text/image style guards
 * - `nodeValidation.ts`     — `validateDesignNodePayload` and node-array validation
 * - `factory.ts`            — operation builders, category classifiers, transition extraction
 * - `envelopeValidation.ts` — `validateToolOperationPayload`, `validateToolOperationEnvelope`, `isToolOperation`
 */

export {
  type ShapeColorBlendMode,
  TOOL_OPERATION_PROTOCOL,
  TOOL_OPERATION_VERSION,
  type ToolOperationProtocol,
  type ToolOperationVersion,
  type ToolWorkspaceScope,
  type WorkspaceToolMode,
  type Wave1CanvasToolId,
  type AnimationCanvasToolId,
  type StudioCanvasToolId,
  type CanvasToolId,
  type CanvasToolGroupId,
  DESIGN_CANVAS_TOOL_IDS,
  ANIMATION_CANVAS_TOOL_IDS,
  CANVAS_TOOL_IDS,
  isCanvasToolId,
  isAnimationCanvasToolId,
  type VectorBrushPreset,
  type VectorBrushCap,
  type VectorEraserMode,
  type VectorEraserTarget,
  type PaintBucketTarget,
  type PaintBucketGapTolerance,
  type CanvasToolOptions,
  DEFAULT_CANVAS_TOOL_OPTIONS,
  type ToolOperationCategory,
  type CreateNodesOperationPayload,
  type TransformNodesOperationPayload,
  type ReplaceNodeWithNodesOperationPayload,
  type ReplaceNodesOperationPayload,
  type SampleColorOperationPayload,
  type CommitInlineTextOperationPayload,
  type MoveLayerOperationPayload,
  type SelectNodesOperationPayload,
  type ViewportUpdateOperationPayload,
  type SwitchToolOperationPayload,
  type NotifyOperationPayload,
  type DocumentMutationOperationPayload,
  type ToolOperationPayload,
  type ToolOperationMetadata,
  type ToolOperationEnvelope,
  type DocumentMutationToolOperation,
  type ToolOperation,
  type ToolTransitionCommitOutput,
  type ToolOperationValidationErrorCode,
  type ToolOperationEnvelopeValidationResult,
  TOOL_OPERATION_LIMITS,
} from './operationContract/types';

export { validateDesignNodePayload } from './operationContract/nodeValidation';

export {
  getToolOperationCategory,
  getExpectedCategoryForKind,
  isDocumentMutationOperation,
  createToolOperation,
  extractToolOperationsFromTransition,
} from './operationContract/factory';

export {
  validateToolOperationPayload,
  validateToolOperationEnvelope,
  isToolOperation,
} from './operationContract/envelopeValidation';
