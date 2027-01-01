/**
 * FOLIO Studio — Unified Transform Kernel Public API.
 *
 * Single source of truth for 2D affine transforms, 9-point Reference Origin,
 * parent -> child transform inheritance, hierarchy scaling, visual world bounds,
 * and viewport coordinate mapping.
 */

export type {
  Bounds2D,
  DecomposedMatrix2D,
  LayoutGeometry,
  LocalTransform,
  Matrix2D,
  OriginFactors,
  Point2D,
  ReferenceOrigin,
  ReferenceOriginCode,
  ReferenceOriginInput,
  ViewportTransform,
} from './types';

export {
  IDENTITY_MATRIX,
  applyMatrixToPoint,
  applyMatrixToVector,
  composeTransformAroundPivot,
  createRotationMatrix,
  createScaleMatrix,
  createSkewMatrix,
  createTranslationMatrix,
  decomposeMatrix2D,
  getMatrixMaxScale,
  invertMatrix,
  invertMatrixConditionAware,
  isIdentityMatrix,
  matrixToCssValue,
  matrixToSvgAttribute,
  multiplyMatrices,
  multiplyMatrixChain,
  roundTransformNum,
} from './matrix2d';

export {
  DEFAULT_INSPECTOR_ORIGIN,
  DEFAULT_TRANSFORM_ORIGIN,
  REFERENCE_ORIGIN_LIST,
  compensateLocalTransformForOriginSwitch,
  compensateStaticNodeForOriginSwitch,
  computePositionPatchForReferenceOrigin,
  computeResizePatchForReferenceOrigin,
  computeRotationPatchForReferenceOrigin,
  formatNodeCssTransformOrigin,
  getAnchorCoordinatesForOrigin,
  getReferenceOriginFactors,
  getReferenceOriginLabel,
  isReferenceOrigin,
  normalizeReferenceOrigin,
  resolveCssOrReferenceOriginPoint,
  resolveOriginPointInBox,
  resolveOriginPointLocal,
  toCssTransformOrigin,
  toReferenceOriginCode,
} from './referenceOrigin';

export {
  applyHierarchicalTransformToNodeBounds,
  buildHierarchicalDeltaMatrix,
  composeNodePersistentAndRuntimeMatrix,
  computeChildCssRelativePlacement,
  computeAncestorChainMatrix,
  computeNodeStaticMatrix,
  computeNodeWorldMatrix,
  computeNodesVisualWorldBounds,
  documentToViewportOffset,
  isWorldPointInsideTransformedBox,
  parseCssTransformToMatrix,
  resolveNodeStaticTransformPivot,
  transformBoxToWorldAABB,
  transformBoxToWorldCorners,
  viewportOffsetToDocument,
  type CssTransformMatrixParams,
  type HierarchicalPoseResult,
  type VisualBoundsOptions,
} from './hierarchy';

export {
  applyCompositionScaleToNodes,
  scaleNodeHierarchy,
  type CompositionScaleOptions,
  type ScaleHierarchyOptions,
} from './scaleHierarchy';

export {
  getNodeVisualTransform,
  hasNodeVisualTransform,
  setNodeVisualTransform,
  type VisualAffineTransform,
} from './visualTransform';

export {
  computeNodeLocalVisualMatrix,
  computePivotSwitchPatch,
  hasPersistentTransformInChain,
  hasPersistentVisualTransform,
  invertWorldMatrix,
  isNodeVisualTransformFieldsValid,
  resolveNodePivot,
  resolveSelectionPivot,
  worldDeltaToParentLocal,
  worldPointToLocal,
  type NodeVisualTransformFields,
  type PivotSwitchPatch,
  type PivotSwitchTarget,
} from './nodeVisualTransform';
