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
  normalizeChildForFlex,
  normalizeChildForGrid,
  normalizeChildForFreeform,
  applySolvedGeometryToNode,
  type NormalizeChildForFlexOptions,
  type NormalizeChildForGridOptions,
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
  type LayerMoveTransactionPlan,
} from './reparentingTransaction';
