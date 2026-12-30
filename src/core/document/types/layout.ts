import type { CssLengthUnit, CssLengthValue } from '../cssUnits';
import type { ImageFitMode, TextAlign, TextWrapMode } from './styling';

export type SemanticHtmlTag =
  | 'div'
  | 'section'
  | 'header'
  | 'footer'
  | 'nav'
  | 'main'
  | 'article'
  | 'aside'
  | 'button'
  | 'a'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'p'
  | 'span'
  | 'ul'
  | 'li'
  | 'form'
  | 'input'
  | 'img';

export type BreakpointId = 'desktop' | 'tablet' | 'mobile';

export interface NodePadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export type LayoutMode = 'none' | 'flex' | 'grid';
export type LayoutDirection = 'row' | 'column' | 'row-reverse' | 'column-reverse';
export type LayoutWrap = 'nowrap' | 'wrap';
export type LayoutJustifyContent =
  | 'start'
  | 'center'
  | 'end'
  | 'space-between'
  | 'space-around'
  | 'space-evenly';
export type LayoutAlignItems = 'start' | 'center' | 'end' | 'stretch';
export type LayoutOverflow = 'visible' | 'clip' | 'hidden' | 'scroll' | 'scroll-y' | 'scroll-x' | 'auto';
export type LayoutPaddingMode = 'uniform' | 'per-side';
export type GridColumnsMode = 'fixed' | 'auto-fit' | 'custom';
export type GridRowsMode = 'auto' | 'fixed' | 'custom';
export type ScrollSnapType = 'none' | 'x' | 'y';
export type ScrollSnapAlign = 'none' | 'start' | 'center' | 'end';
export type StructuredLayoutOriginKind = 'flex' | 'grid' | 'overlay' | 'freeform';

export interface NodeLayoutConfig {
  mode: LayoutMode;
  direction: LayoutDirection;
  wrap?: LayoutWrap;
  justifyContent?: LayoutJustifyContent;
  alignItems?: LayoutAlignItems;
  gap: number;
  columnGap?: number;
  rowGap?: number;
  gridColumns?: number;
  /** CSS Grid column mode: fixed track count, responsive auto-fit, or custom CSS template. */
  gridColumnsMode?: GridColumnsMode;
  /** Minimum card width for gridColumnsMode === 'auto-fit' (compiled to minmax(X, 1fr)). */
  gridMinColumnWidth?: CssLengthValue;
  /** Custom CSS grid-template-columns expression when gridColumnsMode === 'custom'. */
  gridTemplateColumns?: string;
  /** CSS Grid row track mode: auto, fixed count, or custom template. */
  gridRowsMode?: GridRowsMode;
  /** Fixed row count (1-12) when gridRowsMode === 'fixed'. */
  gridRows?: number;
  /** Custom CSS grid-template-rows expression when gridRowsMode === 'custom'. */
  gridTemplateRows?: string;
  padding: NodePadding;
  /** Optional CSS overflow behavior (visible, clip, hidden, scroll, scroll-y, scroll-x, auto). */
  overflow?: LayoutOverflow;
  /** Optional CSS Scroll Snap container axis. */
  scrollSnapType?: ScrollSnapType;
  /** Optional inspector UI preference for uniform vs individual T/R/B/L padding. */
  paddingMode?: LayoutPaddingMode;
  /** Optional unit metadata for gap/padding codegen parity. */
  gapUnit?: CssLengthUnit;
  columnGapUnit?: CssLengthUnit;
  rowGapUnit?: CssLengthUnit;
  paddingUnit?: CssLengthUnit;
  /** Optional provenance set by Freeform-to-Structured Layout Engine for idempotency across Flex, Grid, Overlay, and Freeform. */
  structuredOrigin?: StructuredLayoutOriginKind;
}

export type LayoutSizingMode = 'fixed' | 'hug' | 'fill' | 'relative';
export type LayoutChildPosition = 'relative' | 'absolute' | 'fixed' | 'sticky';
export type HorizontalConstraint = 'left' | 'right' | 'left-right' | 'center' | 'scale';
export type VerticalConstraint = 'top' | 'bottom' | 'top-bottom' | 'center' | 'scale';

export interface NodeInsetOffsets {
  top?: CssLengthValue;
  right?: CssLengthValue;
  bottom?: CssLengthValue;
  left?: CssLengthValue;
}

export interface NodeLayoutChildConfig {
  /** Positioning mode: relative, absolute, fixed, or sticky. */
  position?: LayoutChildPosition;
  widthMode?: LayoutSizingMode;
  heightMode?: LayoutSizingMode;
  /** Optional explicit CSS length value (px, %, vw, vh, dvh, rem, em) for fixed width codegen. */
  widthValue?: CssLengthValue;
  /** Optional explicit CSS length value (px, %, vw, vh, dvh, rem, em) for fixed height codegen. */
  heightValue?: CssLengthValue;
  /** Percentage width (1–100+) when widthMode === 'relative'. */
  widthPercent?: number;
  /** Percentage height (1–100+) when heightMode === 'relative'. */
  heightPercent?: number;
  alignSelf?: 'auto' | 'start' | 'center' | 'end' | 'stretch';
  /** Proportional Fill weight (fr) when sizing mode is 'fill'. */
  flexGrow?: number;
  /** Optional CSS Grid column span (1–12) when parent layout mode is 'grid'. */
  gridColumnSpan?: number;
  /** When true inside a Grid parent, emits grid-column: 1 / -1. */
  gridColumnSpanFull?: boolean;
  /** Optional CSS Grid row span (1–6) when parent layout mode is 'grid'. */
  gridRowSpan?: number;
  /** Optional CSS Scroll Snap child alignment. */
  scrollSnapAlign?: ScrollSnapAlign;
  /** Optional stacking order when overlapping siblings or positioned absolutely/sticky/fixed. */
  zIndex?: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  minWidthValue?: CssLengthValue;
  maxWidthValue?: CssLengthValue;
  minHeightValue?: CssLengthValue;
  maxHeightValue?: CssLengthValue;
  /** Optional CSS aspect-ratio string (e.g. '16 / 9', '1 / 1', 'auto'). */
  aspectRatio?: string;
  /** Optional CSS inset offsets (top/right/bottom/left) for positioned elements. */
  inset?: NodeInsetOffsets;
  constraints?: {
    horizontal: HorizontalConstraint;
    vertical: VerticalConstraint;
  };
}

export interface ResponsiveNodeOverride {
  visible?: boolean;
  width?: number;
  height?: number;
  layoutDirection?: LayoutDirection;
  layoutWrap?: LayoutWrap;
  justifyContent?: LayoutJustifyContent;
  alignItems?: LayoutAlignItems;
  gridColumns?: number;
  gap?: number;
  padding?: NodePadding;
  /** Child responsive overrides inside Flex/Grid parents. */
  widthMode?: LayoutSizingMode;
  heightMode?: LayoutSizingMode;
  alignSelf?: 'auto' | 'start' | 'center' | 'end' | 'stretch';
  flexGrow?: number;
  gridColumnSpan?: number;
  gridRowSpan?: number;
  /** TextNode responsive typography overrides. */
  fontSize?: number;
  lineHeight?: number;
  letterSpacing?: number;
  textAlign?: TextAlign;
  textWrap?: TextWrapMode;
  /** ImageNode responsive fit & focal point overrides. */
  objectFit?: ImageFitMode;
  objectPositionX?: number;
  objectPositionY?: number;
}
