/**
 * Unified Snapping Engine for FOLIO Studio.
 *
 * One shared snapping core serving both Main Canvas and Component Canvas via
 * profile configuration (`'main' | 'component'`). Integrates four snap layers
 * over the existing FlatGridSpatialIndex broad-phase kernel with zoom-adaptive
 * thresholds, anti-jitter hysteresis, world-space rotated/path geometry,
 * mirror padding, equal spacing, axial/diagonal alignment, and deterministic
 * priority arbitration.
 *
 * Pure module — zero Preact/DOM dependencies.
 */

export {
  SNAP_ENTRY_SCREEN_PX,
  SNAP_RELEASE_SCREEN_PX,
  SNAP_CENTER_ENTRY_SCREEN_PX,
  SNAP_CENTER_RELEASE_SCREEN_PX,
  areSnapGuidesEqual,
  type SnapProfile,
  type SnapLayerKind,
  type SnapSpacingSegment,
  type SnapPointMarker,
  type SnapGuide,
  type SnapAxisLock,
  type SnapCoupledLock,
  type SnapLockState,
  type SnapTelemetry,
  type TranslationSnapInput,
  type TranslationSnapOutput,
  type ResizeSnapInput,
  type ResizeSnapOutput,
  type WorldSegment,
  type NodeWorldGeometry,
} from './snapping/snappingTypes';

export { getNodeWorldGeometry, getWorldBounds } from './snapping/snappingGeometry';
export { solveTranslationSnap } from './snapping/translationSnapSolver';
export { solveResizeSnap } from './snapping/resizeSnapSolver';
export { solveAffineResizeSnap, type AffineResizeSnapInput } from './snapping/affineResizeSnapSolver';
