import type { DesignNode, DocumentHeightMode } from '../../../core/document/types';

export type PageHeightMode = DocumentHeightMode;

export interface NodeAabb {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface ComputeAutoPageHeightOptions {
  /** Override minimum floor height (defaults to doc.minHeight ?? doc.height ?? 900). */
  readonly minHeight?: number;
  /** Effective artboard width for horizontal staging filter (defaults to doc.width). */
  readonly docWidth?: number;
  /** Optional extra bottom breathing room in px added below the lowest qualifying node (default 0). */
  readonly bottomPadding?: number;
  /** Previous effective canvas height used for grow-only stability during active drag/resize. */
  readonly previousHeight?: number;
  /** When true, page height only grows and never shrinks until pointer-up. */
  readonly isDragging?: boolean;
  /** Optional pre-resolved nodes (e.g. live preview or auto-layout solved nodes) without mutating doc. */
  readonly nodes?: readonly DesignNode[];
  /** Optional safety ceiling in px (default 32768). */
  readonly maxHeight?: number;
}

export interface PageHeightMetrics {
  /** Effective displayed/exported height in px. */
  readonly effectiveHeight: number;
  /** Lowest qualifying node bottom edge in px (0 when no qualifying nodes exist). */
  readonly contentBottom: number;
  /** Resolved floor/viewport height in px. */
  readonly minHeight: number;
  /** Effective mode ('fixed' when doc.heightMode is omitted or 'fixed'). */
  readonly mode: PageHeightMode;
  /** True when mode is 'auto' and effectiveHeight exceeds minHeight. */
  readonly exceedsMinHeight: boolean;
  /** Number of nodes that passed the smart auto-height filter. */
  readonly qualifyingNodeCount: number;
}

export interface PageHeightUpdatePatch {
  readonly width?: number;
  readonly height?: number;
  readonly heightMode?: PageHeightMode;
  readonly minHeight?: number;
  readonly coalesceKey?: string;
}
