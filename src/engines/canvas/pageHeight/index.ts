export {
  DEFAULT_MAX_AUTO_PAGE_HEIGHT,
  DEFAULT_PAGE_MIN_HEIGHT,
  MIN_PAGE_HEIGHT_FLOOR,
  computeAutoPageHeight,
  computeContentFitHeight,
  computeNodeRotatedAabb,
  computePageHeightMetrics,
  isQualifyingAutoHeightNode,
  resolveDocumentHeightMode,
  resolveDocumentMinHeight,
} from './computePageHeight';

export { ViewportFoldGuide, type ViewportFoldGuideProps } from './ViewportFoldGuide';
export { CanvasBottomHeightBar, type CanvasBottomHeightBarProps } from './CanvasBottomHeightBar';

export type {
  ComputeAutoPageHeightOptions,
  NodeAabb,
  PageHeightMetrics,
  PageHeightMode,
  PageHeightUpdatePatch,
} from './types';
