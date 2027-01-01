export {
  bboxesOverlap,
  compileEllipseRegion,
  computeBBoxSpan,
  computeContoursBBox,
  computePointsBBox,
  createLassoClipCache,
  flattenPathContoursLocal,
  flattenPathContoursWorld,
  flattenRoundedRectWorld,
  invertMatrixConditionAware,
  resolveNodeClipChain,
  type BBox2D,
  type CompiledAncestorClip,
  type CompiledEllipseRegion,
  type CompiledPolygonRegion,
  type CompiledRegion,
  type CornerRadiiLike,
  type FillRule,
  type LassoClipCache,
  type Point2D,
} from './clipChain';
export {
  computeLassoNodeCoverage,
  computePolygonArea2,
  doesLassoIntersectVisibleNode,
  isCollinearPolygon,
  pointInRegion,
  type LassoCoverageResult,
  type LassoIntersectOptions,
  type LassoSelectionMode,
} from './scanKernel';
export {
  compileNodeInkAtoms,
  hasVisibleNodeFill,
  hasVisibleNodeStroke,
  type InkAtom,
} from './inkGeometry';
export {
  appendLassoPoint,
  createBoundedWindowLassoDecimator,
  createLassoBuffer,
  extractLassoPoints,
  extractLassoPreviewPoints,
  formatLassoPreviewSvgPoints,
  resolveCoalescedPointerEvents,
  shouldSkipShapeAwareHitTest,
  type BoundedWindowLassoDecimator,
  type LassoBuffer,
  type LassoDecimatorPushResult,
} from './lassoBuffer';
export {
  compileLassoRegion,
  type CompiledLassoRegion,
  type Interval1D,
} from './lassoRegion';
export {
  computeLassoQueryPad,
  queryLassoCandidateNodes,
} from './spatialQuery';
export {
  selectAnchorsInLasso,
  selectAnchorsInWorldRect,
  type AnchorSelectionMergeOptions,
} from './anchorSelection';

