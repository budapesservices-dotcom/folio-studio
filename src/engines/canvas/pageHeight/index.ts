export {
  DEFAULT_MIN_PAGE_HEIGHT,
  MAX_AUTO_PAGE_HEIGHT,
  MAX_DOCUMENT_HEIGHT,
  MIN_PAGE_HEIGHT,
  MIN_PAGE_HEIGHT_FLOOR,
  computeAutoPageHeight,
  computeAutoPageHeightDetails,
  computeContentFitHeight,
  computeFitPageHeight,
  computeNodeRotatedAabb,
  computePageHeightMetrics,
  isNodeExcludedFromAutoHeight,
  resolveDocumentHeightMode,
  resolveDocumentMinHeight,
} from './computePageHeight';
export { ViewportFoldGuide, type ViewportFoldGuideProps } from './ViewportFoldGuide';
export { CanvasBottomHeightBar, type CanvasBottomHeightBarProps } from './CanvasBottomHeightBar';
export type {
  AutoPageHeightOptions,
  AutoPageHeightResult,
  NodeAxisBounds,
  PageHeightMode,
  PageHeightUpdatePatch,
} from './types';
