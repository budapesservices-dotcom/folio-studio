import type { DesignNode, DocumentHeightMode } from '../../../core/document/types';

export type PageHeightMode = DocumentHeightMode;

export interface NodeAxisBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface AutoPageHeightOptions {
  /** Optional node list override (e.g. live drag/resize preview nodes). */
  nodesOverride?: readonly DesignNode[];
  /** Alias for `nodesOverride` preserved for public API compatibility. */
  nodes?: readonly DesignNode[];
  /** Optional artboard width override (e.g. responsive breakpoint preview width). */
  docWidthOverride?: number;
  /** Last rendered canvas height used for grow-only stabilization during active drag/resize. */
  previousHeight?: number;
  /** When true, page height may expand smoothly but will not shrink until drag ends. */
  isDragging?: boolean;
  /** Optional bottom breathing room added below the lowest qualifying node in auto mode (default 0). */
  bottomPadding?: number;
  /** Upper safety clamp for auto-grown height (default 32768). */
  maxHeight?: number;
}

export interface AutoPageHeightResult {
  mode: PageHeightMode;
  minHeight: number;
  contentBottom: number;
  effectiveHeight: number;
  isExpanded: boolean;
  /** Alias for `isExpanded` indicating whether effectiveHeight exceeds the minHeight floor. */
  exceedsMinHeight: boolean;
  qualifyingNodeCount: number;
}

export interface PageHeightUpdatePatch {
  width?: number;
  height?: number;
  heightMode?: PageHeightMode;
  minHeight?: number;
}
