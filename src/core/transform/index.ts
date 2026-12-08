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
  invertMatrix,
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
  computePositionPatchForReferenceOrigin,
  computeResizePatchForReferenceOrigin,
  computeRotationPatchForReferenceOrigin,
  getAnchorCoordinatesForOrigin,
  getReferenceOriginFactors,
  getReferenceOriginLabel,
  isReferenceOrigin,
  normalizeReferenceOrigin,
  resolveOriginPointInBox,
  resolveOriginPointLocal,
  toCssTransformOrigin,
  toReferenceOriginCode,
} from './referenceOrigin';

export {
  applyHierarchicalTransformToNodeBounds,
  buildHierarchicalDeltaMatrix,
  computeNodeWorldMatrix,
  computeNodesVisualWorldBounds,
  documentToViewportOffset,
  isWorldPointInsideTransformedBox,
  parseCssTransformToMatrix,
  transformBoxToWorldAABB,
  transformBoxToWorldCorners,
  viewportOffsetToDocument,
  type CssTransformMatrixParams,
  type HierarchicalPoseResult,
  type VisualBoundsOptions,
} from './hierarchy';

export {
  scaleNodeHierarchy,
  type ScaleHierarchyOptions,
} from './scaleHierarchy';
