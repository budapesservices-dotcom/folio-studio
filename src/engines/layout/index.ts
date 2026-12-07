export {
  BREAKPOINT_PRESETS,
  DEFAULT_NODE_PADDING,
  createDefaultAutoLayout,
  getBreakpointCanvasWidth,
  resolveEffectiveNodeForBreakpoint,
  computeAutoLayoutNodes,
  applyAutoLayoutToNodes,
  computeFrameModeConversion,
  isUnconfiguredDefaultTextNode,
  type AutoLayoutComputeOptions,
  type FrameModeConversionResult,
} from './autoLayout';

export {
  isOutOfFlowPosition,
  hasExplicitChildSizing,
  doesContainerClipOverflow,
  detectManualTextContentOverflow,
  applySafeManualTextOverflowHandling,
  classifyChildrenFlowRoles,
  normalizeChildForFlex,
  normalizeChildForGrid,
  normalizeChildForFreeform,
  applySolvedGeometryToNode,
  type ChildFlowClassification,
  type ManualTextContentOverflow,
  type NormalizeChildForFlexOptions,
  type NormalizeChildForGridOptions,
  type OutOfFlowClassificationRole,
} from './childNormalization';

export {
  DEFAULT_CONVERSION_PADDING,
  estimateFlowGap,
  inferFreeformFlexPaddingAndAlignment,
  computeFrameModeConversionWithSolver,
  type AutoLayoutNodesSolver,
  type InferredPaddingAndAlignment,
} from './frameConversion';

export {
  planLayerMoveTransaction,
  formatManualTextOverflowNotice,
  type LayerMoveTransactionPlan,
} from './reparentingTransaction';

export {
  analyzeContainerSpatialStructure,
  buildAutoLayoutConstructionReplacementPayload,
  computeAutoLayoutSourceSignature,
  computeNodeListBounds,
  inferClusterCrossAlign,
  inspectAutoLayoutConstruction,
  planAutoLayoutConstruction,
  previewAutoLayoutConstruction,
  validateAutoLayoutConstructionCommit,
  type AutoLayoutBounds,
  type AutoLayoutCommitRejectionCode,
  type AutoLayoutConstructedGroup,
  type AutoLayoutConstructionCommitValidationResult,
  type AutoLayoutConstructionOptions,
  type AutoLayoutConstructionPlan,
  type AutoLayoutConstructionReplacementPayload,
  type AutoLayoutNodeDisplacement,
  type AutoLayoutOutOfFlowPin,
  type AutoLayoutVisualInspectionReport,
  type AutoLayoutVisualInspectionStatus,
  type SpatialSliceCluster,
  type SpatialStructureAnalysis,
} from './autoConstruct';
