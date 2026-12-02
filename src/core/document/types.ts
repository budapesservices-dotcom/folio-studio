/**
 * The native Folio project model.
 * Keep this layer independent from Preact and browser rendering APIs.
 */

import type { CssLengthUnit, CssLengthValue } from './cssUnits';
export type { CssLengthUnit, CssLengthValue };

export const FOLIO_FORMAT = 'folio-project' as const;
export const FOLIO_LEGACY_FORMAT_VERSION = 1 as const;
export const FOLIO_FORMAT_VERSION = 2 as const;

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
export type LayoutOverflow = 'visible' | 'hidden' | 'scroll' | 'scroll-y' | 'scroll-x' | 'auto';
export type LayoutPaddingMode = 'uniform' | 'per-side';
export type GridColumnsMode = 'fixed' | 'auto-fit' | 'custom';
export type GridRowsMode = 'auto' | 'fixed' | 'custom';
export type ScrollSnapType = 'none' | 'x' | 'y';
export type ScrollSnapAlign = 'none' | 'start' | 'center' | 'end';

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
  /** Optional Framer-style overflow behavior (visible, hidden, scroll, scroll-y, scroll-x, auto). */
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

export type InteractiveStateId = 'default' | 'hover' | 'active' | 'focus' | 'disabled';
export type PseudoStateKey = Exclude<InteractiveStateId, 'default'>;
export type TransitionPreset = 'none' | 'fast' | 'smooth' | 'bouncy';
export type NodeCursorType = 'default' | 'pointer' | 'grab' | 'text' | 'not-allowed';
export type BorderLineStyle = 'solid' | 'dashed' | 'dotted';

export interface NodeTransitionConfig {
  preset: TransitionPreset;
  durationMs?: number;
  durationUnit?: 'ms' | 's';
}

export interface NodeStateOverride {
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  opacity?: number;
  radius?: number;
  scale?: number;
  translateY?: number;
  shadowPreset?: 'none' | 'soft' | 'medium' | 'hard' | 'neon-glow';
}

export interface NodeCssFilters {
  brightness?: number;
  contrast?: number;
  saturate?: number;
  grayscale?: number;
}

export interface BorderSideStyle {
  width: number;
  widthUnit?: CssLengthUnit;
  color: string;
  style?: BorderLineStyle;
}

export interface BorderSidesConfig {
  top?: BorderSideStyle;
  right?: BorderSideStyle;
  bottom?: BorderSideStyle;
  left?: BorderSideStyle;
}

export interface CornerRadiiConfig {
  topLeft: number;
  topRight: number;
  bottomRight: number;
  bottomLeft: number;
}

export interface NodeTokenBindings {
  fill?: string;
  stroke?: string;
  radius?: string;
  gap?: string;
  padding?: string;
  fontSize?: string;
}

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export interface GradientStop {
  /** Stop position along gradient axis in [0, 1]. */
  offset: number;
  color: string;
  opacity?: number;
}

export type FillPaint =
  | {
      id: string;
      type: 'solid';
      color: string;
      opacity?: number;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'linear-gradient';
      /** CSS gradient angle in degrees (0 = bottom-to-top, 90 = left-to-right, 135 = diagonal). */
      angle: number;
      stops: GradientStop[];
      opacity?: number;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'radial-gradient';
      /** Normalized center coordinates & radius in [0, 1] (default 0.5, 0.5, 0.5). */
      cx?: number;
      cy?: number;
      r?: number;
      stops: GradientStop[];
      opacity?: number;
      visible?: boolean;
    };

export type VisualEffect =
  | {
      id: string;
      type: 'drop-shadow';
      x: number;
      y: number;
      blur: number;
      spread?: number;
      color: string;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'inner-shadow';
      x: number;
      y: number;
      blur: number;
      spread?: number;
      color: string;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'layer-blur';
      radius: number;
      visible?: boolean;
    }
  | {
      id: string;
      type: 'backdrop-blur';
      radius: number;
      visible?: boolean;
    };

export interface NodeBase {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  visible: boolean;
  locked: boolean;
  /** Optional label color used by the Layers panel, independent of canvas fill. */
  layerColor?: string;
  /** Optional parent layer ID. Missing/null means top-level for backward compatibility. */
  parentId?: string | null;
  /** Whether this source layer is currently placed on the Canvas. Missing means true for older projects. */
  onCanvas?: boolean;
  /** Base layer ID whose alpha bounds this layer as a Photoshop-style clipping layer. */
  clipMaskBaseId?: string;
  /** Vector clipping polarity when `clipMaskBaseId` is set ('inside' default, 'outside' inverted SVG mask). */
  clipMaskMode?: ClipMaskMode;
  /** Active draw-clipping mode for shape/frame containers ('normal', 'inside', 'outside'). */
  drawMode?: DrawMaskMode;
  /** Optional web semantic HTML tag (defaults to structural role when omitted). */
  semanticTag?: SemanticHtmlTag;
  /** Optional accessible label (aria-label) for semantic HTML export & a11y. */
  ariaLabel?: string;
  /** Optional link href when semanticTag is 'a'. */
  href?: string;
  /** Optional link target when semanticTag is 'a' ('_blank' emits rel="noopener noreferrer"). */
  linkTarget?: '_self' | '_blank';
  /** Optional HTML id attribute for semantic web export. */
  htmlId?: string;
  /** Optional extra CSS className(s) for semantic web export. */
  className?: string;
  /** Optional container Auto-Layout (Flex / Grid) configuration. */
  layout?: NodeLayoutConfig;
  /** Optional child sizing & constraint rules inside an Auto-Layout or responsive parent. */
  layoutChild?: NodeLayoutChildConfig;
  /** Optional per-breakpoint responsive overrides (desktop is the canonical base). */
  responsive?: Partial<Record<BreakpointId, ResponsiveNodeOverride>>;
  /** Optional explicit Design Token ID bindings (literals remain untouched unless bound). */
  tokenBindings?: NodeTokenBindings;
  /** Optional CSS mix-blend-mode compositing mode (default 'normal'). */
  blendMode?: BlendMode;
  /** Optional visual effects stack (Drop Shadow, Inner Shadow, Layer Blur, Backdrop Blur). */
  effects?: VisualEffect[];
  /** Optional CSS image/element filters (brightness, contrast, saturate, grayscale). */
  cssFilters?: NodeCssFilters;
  /** Optional web interaction properties (cursor, pointer-events, user-select). */
  cursor?: NodeCursorType;
  pointerEvents?: 'auto' | 'none';
  userSelect?: 'auto' | 'none';
  /** Optional CSS transition preset and duration. */
  transition?: NodeTransitionConfig;
  /** Optional CSS pseudo-state visual overrides (:hover, :active, :focus, :disabled). */
  stateOverrides?: Partial<Record<PseudoStateKey, NodeStateOverride>>;
  /** When true, W and H scale proportionally in the Inspector and across all canvas resize handles. */
  aspectRatioLocked?: boolean;
}

export type StrokeAlign = 'inside' | 'center' | 'outside';
export type ClipMaskMode = 'inside' | 'outside';
export type DrawMaskMode = 'normal' | 'inside' | 'outside';

export type TrimPathMode = 'simultaneous' | 'sequential';

export interface ShapeStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeWidthUnit?: CssLengthUnit;
  strokeStyle?: BorderLineStyle;
  strokeDasharray?: string;
  strokeAlign?: StrokeAlign;
  /** Optional per-side CSS border definitions (top/right/bottom/left). */
  borderSides?: BorderSidesConfig;
  radius?: number;
  radiusUnit?: CssLengthUnit;
  /** Optional individual corner radii (TL/TR/BR/BL). */
  cornerRadii?: CornerRadiiConfig;
  /** Optional ordered multi-fill paint stack (bottom-to-top; falls back to `fill` when omitted). */
  fills?: FillPaint[];
  /** Optional Trim Path start percentage (0..100, default 0). */
  trimStart?: number;
  /** Optional Trim Path end percentage (0..100, default 100). */
  trimEnd?: number;
  /** Optional Trim Path offset percentage (-1000..1000, wraps modulo 100, default 0). */
  trimOffset?: number;
  /** How Trim Path distributes across contours (`simultaneous` or `sequential`). */
  trimMode?: TrimPathMode;
}

export interface VectorPointHandle {
  x: number;
  y: number;
}

export type VectorPointType = 'corner' | 'smooth' | 'symmetric';

export interface VectorAnchorPoint {
  id: string;
  /** Local X coordinate relative to the PathNode's x origin. */
  x: number;
  /** Local Y coordinate relative to the PathNode's y origin. */
  y: number;
  /** Incoming cubic Bezier control handle in local coordinates. */
  handleIn?: VectorPointHandle;
  /** Outgoing cubic Bezier control handle in local coordinates. */
  handleOut?: VectorPointHandle;
  pointType: VectorPointType;
  /** Optional per-vertex corner rounding radius (px) applied non-destructively to corner vertices. */
  cornerRadius?: number;
}

export interface VectorSubpath {
  points: VectorAnchorPoint[];
  closed: boolean;
}

export interface PathStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeLinecap?: 'butt' | 'round' | 'square';
  strokeLinejoin?: 'miter' | 'round' | 'bevel';
  strokeDasharray?: string;
  strokeAlign?: StrokeAlign;
  fillRule?: 'nonzero' | 'evenodd';
  arrowStart?: boolean;
  arrowEnd?: boolean;
  /** Optional ordered multi-fill paint stack (bottom-to-top; falls back to `fill` when omitted). */
  fills?: FillPaint[];
  /** Optional Trim Path start percentage (0..100, default 0). */
  trimStart?: number;
  /** Optional Trim Path end percentage (0..100, default 100). */
  trimEnd?: number;
  /** Optional Trim Path offset percentage (-1000..1000, wraps modulo 100, default 0). */
  trimOffset?: number;
  /** How Trim Path distributes across multi-contour paths (`simultaneous` or `sequential`). */
  trimMode?: TrimPathMode;
}

export type VectorPathKind =
  | 'pen'
  | 'curvature'
  | 'pencil'
  | 'line'
  | 'arrow'
  | 'triangle'
  | 'polygon'
  | 'star'
  | 'boolean'
  | 'outline';

export interface GroupNode extends NodeBase {
  type: 'group';
}

export interface FrameNode extends NodeBase {
  type: 'frame';
  style: ShapeStyle;
  clipContent?: boolean;
  isSection?: boolean;
}

export interface RectNode extends NodeBase {
  type: 'rect';
  style: ShapeStyle;
  /** When true, this shape acts as a Shape Container that owns child layers, bounds, and interaction hit area. */
  isContainer?: boolean;
  /** When isContainer is true, clips child layers to this shape's rounded rectangle bounds. */
  clipContent?: boolean;
}

export interface EllipseNode extends NodeBase {
  type: 'ellipse';
  style: ShapeStyle;
  /** When true, this shape acts as a Shape Container that owns child layers, bounds, and interaction hit area. */
  isContainer?: boolean;
  /** When isContainer is true, clips child layers to this shape's elliptical bounds. */
  clipContent?: boolean;
}

export type VectorShapeMeta =
  | { kind: 'triangle' }
  | { kind: 'polygon'; sides: number }
  | { kind: 'star'; spikes: number; innerRatio: number };

export interface PathNode extends NodeBase {
  type: 'path';
  points: VectorAnchorPoint[];
  closed: boolean;
  style: PathStyle;
  pathKind?: VectorPathKind;
  /** Optional compound subpaths for Illustrator Pathfinder cutouts/exclusions. */
  subpaths?: VectorSubpath[];
  /** Optional parametric metadata for live on-canvas polygon/star Smart Handles. */
  shapeMeta?: VectorShapeMeta;
  /** When true, this custom path acts as a Shape Container that owns child layers, bounds, and interaction hit area. */
  isContainer?: boolean;
  /** When isContainer is true, clips child layers to this custom vector path boundary. */
  clipContent?: boolean;
}

export type ShapeContainerNode = (RectNode | EllipseNode | PathNode) & { isContainer: true };

export type TextAlign = 'left' | 'center' | 'right' | 'justify';
export type TextVerticalAlign = 'top' | 'middle' | 'bottom';
export type TextWrapMode = 'wrap' | 'nowrap';
export type TextTransform = 'none' | 'uppercase' | 'lowercase' | 'capitalize';
export type TextDecoration = 'none' | 'underline' | 'line-through';

export interface TextNode extends NodeBase {
  type: 'text';
  text: string;
  style: {
    fill: string;
    fontSize: number;
    fontSizeUnit?: 'px' | 'rem' | 'em';
    fontFamily: string;
    fontWeight: number;
    letterSpacing: number;
    letterSpacingUnit?: 'px' | 'em';
    lineHeight: number;
    lineHeightUnit?: '' | 'px' | '%';
    textAlign?: TextAlign;
    verticalAlign?: TextVerticalAlign;
    textWrap?: TextWrapMode;
    textTransform?: TextTransform;
    textDecoration?: TextDecoration;
  };
}

export type ImageFitMode = 'cover' | 'contain' | 'fill';

export interface ImageStyle {
  fit: ImageFitMode;
  /** Horizontal focal position percentage (0..100, default 50). */
  objectPositionX?: number;
  /** Vertical focal position percentage (0..100, default 50). */
  objectPositionY?: number;
  radius?: number;
  radiusUnit?: CssLengthUnit;
  cornerRadii?: CornerRadiiConfig;
  stroke?: string;
  strokeWidth?: number;
  strokeWidthUnit?: CssLengthUnit;
  strokeStyle?: BorderLineStyle;
  borderSides?: BorderSidesConfig;
}

export interface ImageNode extends NodeBase {
  type: 'image';
  /** References an AssetReference.id inside project.assets. */
  assetId: string;
  /** Accessible alternative text for semantic <img> export. */
  alt?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  style: ImageStyle;
}

export interface ComponentNodeOverride {
  fill?: string;
  stroke?: string;
  text?: string;
  visible?: boolean;
}

export type ComponentInstanceOverrides = Record<string, ComponentNodeOverride>;

export interface ComponentSlotAssignment {
  text?: string;
  fill?: string;
  visible?: boolean;
}

export interface ComponentInstanceNode extends NodeBase {
  type: 'component-instance';
  componentId: string;
  overrides: ComponentInstanceOverrides;
  /** Optional selected option ID per ComponentVariantAxis ID. */
  variantSelection?: Record<string, string>;
  /** Optional content/visibility assignment per ComponentSlotDefinition ID. */
  slotAssignments?: Record<string, ComponentSlotAssignment>;
}

export type DesignNode =
  | GroupNode
  | FrameNode
  | RectNode
  | EllipseNode
  | PathNode
  | TextNode
  | ImageNode
  | ComponentInstanceNode;

export interface FolioDocument {
  id: string;
  name: string;
  width: number;
  height: number;
  background: string;
  nodes: DesignNode[];
  /**
   * Optional Native Bone & Rig definitions owned directly by this document
   * (page rigs live on `page.document.rigs`; component master rigs live on
   * `component.document.rigs`). Omitted on legacy `.flop` v2 documents without rigs.
   */
  rigs?: RigDefinition[];
}

export interface ProjectMetadata {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface FolioApplication {
  id: string;
  name: string;
  slug: string;
  basePath: string;
}

export type ComponentScope = 'global' | 'local';

export interface FolioPage {
  id: string;
  name: string;
  route: string;
  /** Optional owning application ID for multi-application projects. */
  applicationId?: string;
  document: FolioDocument;
}

export interface ComponentVariantOverride {
  fill?: string;
  stroke?: string;
  text?: string;
  visible?: boolean;
}

export interface ComponentVariantOption {
  id: string;
  label: string;
  /** Per master-layer ID overrides applied when this variant option is active. */
  overrides: Record<string, ComponentVariantOverride>;
}

export interface ComponentVariantAxis {
  id: string;
  name: string;
  defaultOptionId: string;
  options: ComponentVariantOption[];
}

export interface ComponentSlotDefinition {
  id: string;
  name: string;
  /** Internal master node ID targeted by this slot. */
  targetNodeId: string;
  description?: string;
  defaultText?: string;
}

export interface ComponentDefinition {
  id: string;
  name: string;
  document: FolioDocument;
  createdAt: string;
  updatedAt: string;
  /** Optional named variant axes defining typed visual/content states. */
  variants?: ComponentVariantAxis[];
  /** Optional named slots enabling structured content insertion on instances. */
  slots?: ComponentSlotDefinition[];
  /** Optional opt-in flag exposing this component inside Node Logic Component nodes. */
  nodeLogicEnabled?: boolean;
  /** Optional Motion Timeline clips authored in Component Canvas so saved instances animate as 1 unified object. */
  animations?: AnimationClip[];
  /** Optional Native Animation State Machines (Phase 2E) scoped to this Component Master. */
  stateMachines?: AnimationStateMachine[];
  /** Project-wide Global component (default) or application-scoped Local component. */
  scope?: ComponentScope;
  /** Owning application ID when scope === 'local'. */
  applicationId?: string;
}

export type DesignTokenLayer = 'primitive' | 'semantic';
export type DesignTokenCategory = 'color' | 'spacing' | 'radius' | 'typography';
export type DesignTokenUnit = 'px' | 'rem' | '%' | 'em';

export type DesignTokenValue =
  | { kind: 'literal'; value: string | number; unit?: DesignTokenUnit }
  | { kind: 'alias'; tokenId: string };

export interface DesignTokenDefinition {
  /** Stable internal token ID independent of editable token name. */
  id: string;
  name: string;
  layer: DesignTokenLayer;
  category: DesignTokenCategory;
  value: DesignTokenValue;
  description?: string;
  /** Optional theme-specific value overrides keyed by DesignThemeDefinition.id. */
  themeValues?: Record<string, DesignTokenValue>;
}

export interface DesignThemeDefinition {
  id: string;
  name: string;
}

export interface DesignTokenCollection {
  activeThemeId: string;
  themes: DesignThemeDefinition[];
  tokens: DesignTokenDefinition[];
}

/** Typed values supported by Folio Node Logic variables and data ports. */
export type LogicValueType = 'string' | 'number' | 'boolean' | 'list' | 'object';
export type LogicVariableValue = string | number | boolean | readonly unknown[] | Readonly<Record<string, unknown>>;
export type LogicVariableScope = 'local' | 'global';
export type LogicVariablePersist = 'none' | 'local' | 'session';

/** Declared graph-scoped or project-scoped variable for Node Logic. */
export interface LogicVariableDefinition {
  /** Stable internal variable ID independent of editable display name. */
  id: string;
  name: string;
  valueType: LogicValueType;
  initialValue: LogicVariableValue;
  description?: string;
  scope?: LogicVariableScope;
  persist?: LogicVariablePersist;
  computed?: boolean;
  computedExpression?: string;
}

/**
 * Project/graph-level network defaults used by HTTP Request and Realtime Socket nodes.
 * Stores only an environment/secret key reference (`authSecretRef`, e.g. `API_TOKEN`),
 * never raw tokens or credentials in `.flop` files or exported bundles.
 */
export interface LogicNetworkSettings {
  baseUrl: string;
  globalHeaders: string;
  authSecretRef: string;
}

/** Versioned node graph contract for the Folio Node Logic engine (.flop v2 compatible). */
export interface LogicNode {
  id: string;
  type: string;
  x: number;
  y: number;
  data: Record<string, string | number | boolean | null>;
}

export interface LogicConnection {
  id: string;
  sourceNodeId: string;
  sourcePortId: string;
  targetNodeId: string;
  targetPortId: string;
}

export interface LogicFrameBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LogicFrameExposedInput {
  portId: string;
  targetNodeId: string;
  targetPort: string;
  label: string;
  kind: 'exec' | 'data';
  dataType?: string;
}

export interface LogicFrameExposedOutput {
  portId: string;
  sourceNodeId: string;
  sourcePort: string;
  label: string;
  kind: 'exec' | 'data';
  dataType?: string;
}

export type LogicFrameExposedParamType = 'string' | 'number' | 'boolean' | 'color' | 'select';

export interface LogicFrameExposedParam {
  paramId: string;
  nodeId: string;
  field: string;
  label: string;
  type: LogicFrameExposedParamType;
}

export interface LogicFrameCompiledEdge {
  targetNodeId: string;
  targetPort: string;
}

export interface LogicFrameCompiledDataInput {
  sourceNodeId: string;
  sourcePort: string;
}

export interface LogicFrameCompiledStep {
  nodeId: string;
  order: number;
  nextByPort: Record<string, LogicFrameCompiledEdge[]>;
  dataInputs: Record<string, LogicFrameCompiledDataInput>;
  externalExitsByPort: Record<string, string[]>;
}

export interface LogicFrameCompiledPlan {
  version: 1;
  internalNodeIds: string[];
  entryRoutes: Record<string, { targetNodeId: string; targetPort: string }>;
  steps: LogicFrameCompiledStep[];
}

export interface LogicFrameBakedData {
  exposedInputs: LogicFrameExposedInput[];
  exposedOutputs: LogicFrameExposedOutput[];
  compiledPlan: LogicFrameCompiledPlan;
  exposedParams: LogicFrameExposedParam[];
  bakedAt?: string;
}

/** Smart Logic Frame grouping visual nodes and supporting Function Baking (.flop v2 compatible). */
export interface LogicFrame {
  id: string;
  title: string;
  color: string;
  bounds: LogicFrameBounds;
  childNodeIds: string[];
  isBaked: boolean;
  /** Pinned editable parameters preserved across unbake/bake transitions. */
  exposedParams?: LogicFrameExposedParam[];
  bakedData?: LogicFrameBakedData;
}

/** Reusable baked Smart Logic Frame preset persisted inside `.flop` v2 or local studio presets. */
export interface LogicFramePreset {
  id: string;
  name: string;
  description?: string;
  color: string;
  createdAt: string;
  frame: LogicFrame;
  nodes: LogicNode[];
  connections: LogicConnection[];
}

export interface LogicGraph {
  id: string;
  name: string;
  scope: 'project' | 'page' | 'component';
  targetId: string | null;
  /** Optional typed variables declared for this graph (omitted in legacy .flop v2 files). */
  variables?: LogicVariableDefinition[];
  /** Optional network settings (Base URL, Global Headers, Auth Token) for Network nodes. */
  networkSettings?: LogicNetworkSettings;
  /** Optional Smart Logic Frames (visual grouping & baked function blocks). */
  frames?: LogicFrame[];
  nodes: LogicNode[];
  connections: LogicConnection[];
  createdAt: string;
  updatedAt: string;
}

export interface AssetReference {
  id: string;
  name: string;
  kind: 'image' | 'font' | 'file';
  mimeType: string;
  source: string;
  createdAt: string;
  /** Optional SHA-256 content hash for deduplicated IndexedDB binary blob storage. */
  sha256?: string;
  /** Optional decoded binary byte length. */
  byteLength?: number;
  /** Optional natural pixel width/height for image assets. */
  width?: number;
  height?: number;
}

/** Legacy single-document project accepted only at migration boundaries. */
export interface FolioProjectV1 {
  format: typeof FOLIO_FORMAT;
  formatVersion: typeof FOLIO_LEGACY_FORMAT_VERSION;
  appVersion: string;
  metadata: ProjectMetadata;
  document: FolioDocument;
}

export type CodeMappingCategory = 'generated' | 'mapped' | 'custom' | 'extension';
export type CodeModuleLanguage = 'html' | 'css' | 'tsx' | 'ts' | 'js';

/**
 * Developer-authored custom code or node/page extension stored inside the
 * unified `.flop` v2 project. Visual edits never overwrite custom or extension
 * modules, and stable IDs (`targetNodeId`, `targetPageId`) anchor extensions
 * safely across visual hierarchy updates.
 */
export interface CodeModuleRecord {
  id: string;
  path: string;
  language: CodeModuleLanguage;
  mapping: 'custom' | 'extension';
  content: string;
  targetNodeId?: string;
  targetPageId?: string;
  description?: string;
  updatedAt: string;
}

export type LegacyAnimationEasing =
  | 'linear'
  | 'ease'
  | 'ease-in'
  | 'ease-out'
  | 'ease-in-out'
  | 'spring';

export type AnimationEasingPreset =
  | LegacyAnimationEasing
  // Standard Penner families
  | 'ease-in-sine'
  | 'ease-out-sine'
  | 'ease-in-out-sine'
  | 'ease-in-quad'
  | 'ease-out-quad'
  | 'ease-in-out-quad'
  | 'ease-in-cubic'
  | 'ease-out-cubic'
  | 'ease-in-out-cubic'
  | 'ease-in-quart'
  | 'ease-out-quart'
  | 'ease-in-out-quart'
  // UI & Design System curves
  | 'apple-ease'
  | 'ios-sheet'
  | 'material-standard'
  | 'material-emphasized'
  | 'material-decelerate'
  | 'material-accelerate'
  | 'fluent-standard'
  | 'fluent-decelerate'
  | 'fluent-accelerate'
  | 'framer-smooth'
  | 'snappy-ui'
  | 'swift-out'
  // Dynamic & High-contrast curves
  | 'ease-in-quint'
  | 'ease-out-quint'
  | 'ease-in-out-quint'
  | 'ease-in-expo'
  | 'ease-out-expo'
  | 'ease-in-out-expo'
  | 'ease-in-circ'
  | 'ease-out-circ'
  | 'ease-in-out-circ'
  | 'fast-slow-fast'
  | 'slow-fast-slow'
  | 'whip-in-out'
  // Physics (Springs & Bounces)
  | 'spring-gentle'
  | 'spring-snappy'
  | 'spring-bouncy'
  | 'spring-stiff'
  | 'spring-wobbly'
  | 'spring-heavy'
  | 'bounce-in'
  | 'bounce-out'
  | 'bounce-in-out'
  | 'bounce-soft'
  // Expressive (Overshoot, Anticipation, Elastic)
  | 'overshoot-out'
  | 'overshoot-soft'
  | 'overshoot-bold'
  | 'back-in'
  | 'back-in-out'
  | 'anticipation-snap'
  | 'elastic-in'
  | 'elastic-out'
  | 'elastic-in-out'
  | 'elastic-soft'
  // Stepped & Quantized
  | 'steps-2'
  | 'steps-4'
  | 'steps-6'
  | 'steps-8'
  | 'steps-12'
  | 'step-end';

export interface CubicBezierEasing {
  type: 'cubic-bezier';
  /** First control point [x1, y1] with x1 in [0, 1] and y1 allowing overshoot. */
  p1: [number, number];
  /** Second control point [x2, y2] with x2 in [0, 1] and y2 allowing overshoot. */
  p2: [number, number];
}

export interface MultiPointEasingStop {
  /** Normalized progress time in [0, 1]. */
  x: number;
  /** Normalized output progress (may overshoot outside [0, 1]). */
  y: number;
}

export interface MultiPointEasing {
  type: 'multi-point';
  /** Monotonic stops sorted by x, starting at x=0 and ending at x=1. */
  points: MultiPointEasingStop[];
}

export type AnimationEasing =
  | AnimationEasingPreset
  | CubicBezierEasing
  | MultiPointEasing;

export interface CustomEasingPreset {
  id: string;
  name: string;
  easing: AnimationEasing;
}

export type AnimatableProperty =
  | 'x'
  | 'y'
  | 'width'
  | 'height'
  | 'opacity'
  | 'rotation'
  | 'scale'
  | 'radius'
  | 'fill'
  | 'stroke'
  | 'strokeWidth'
  | 'pathMorph'
  | 'motionPathProgress'
  | 'motionPathStart'
  | 'motionPathEnd'
  | 'motionPathOffset'
  | 'trimStart'
  | 'trimEnd'
  | 'trimOffset'
  | 'layerBlur'
  | 'backdropBlur'
  | 'shadowOffsetX'
  | 'shadowOffsetY'
  | 'shadowBlur'
  | 'shadowSpread'
  | 'shadowOpacity'
  | 'brightness'
  | 'contrast'
  | 'saturate'
  | 'grayscale';

export type MotionPathLoopMode = 'none' | 'loop' | 'ping-pong';

/**
 * Keyframed snapshot of a Motion Path's world-space cubic Bézier geometry
 * so the trajectory curve itself can animate smoothly over time.
 */
export interface MotionPathShapeKeyframe {
  id: string;
  /** Time offset in milliseconds within [0, clip.durationMs]. */
  timeMs: number;
  /** Cubic Bézier anchors in world/document coordinates (min 2 points). */
  points: VectorAnchorPoint[];
  /** Optional easing curve applied when interpolating into this keyframe. */
  easing?: AnimationEasing;
}

/**
 * Motion Path binding stored inside an `AnimationClip` for a target node.
 * Anchor points and handles are stored in world/document coordinates so the
 * path stays anchored in space while the node travels along it.
 */
export interface MotionPathBinding {
  id: string;
  targetNodeId: string;
  /** Cubic Bézier anchors in world/document coordinates (min 2 points). */
  points: VectorAnchorPoint[];
  /** Optional time-keyframed trajectory snapshots allowing the motion path curve itself to morph over time. */
  pathKeyframes?: MotionPathShapeKeyframe[];
  /** Whether the last anchor connects back to the first anchor. */
  closed: boolean;
  /** Optional source `PathNode.id` if created from an existing vector layer. */
  sourcePathNodeId?: string;
  /** Automatically rotate the object to align with the curve tangent. */
  autoOrient: boolean;
  /** Additional rotation offset in degrees applied when `autoOrient` is true. */
  orientOffsetDeg?: number;
  /** Traverse the path from end to start. */
  reverse: boolean;
  /** Start window along the path (0..100%). */
  startPct: number;
  /** End window along the path (0..100%). */
  endPct: number;
  /** Perpendicular offset from the path in px (along the curve normal). */
  offsetPx: number;
  /** Reparameterize by arc length for uniform constant speed along curves. */
  constantSpeed: boolean;
  /** Repetition mode along the path (`none`, `loop`, or `ping-pong`). */
  loopMode: MotionPathLoopMode;
  /** Whether the motion path guide curve is shown on Canvas (default: true). */
  visible?: boolean;
}

export interface AnimationKeyframe {
  id: string;
  /** Time offset in milliseconds within [0, clip.durationMs]. */
  timeMs: number;
  /** Numeric value for geometry/opacity/scale/rotation/radius/strokeWidth/effects/path studio, CSS color string for fill/stroke, or serialized PathMorphSnapshot JSON for pathMorph. */
  value: number | string;
  easing: AnimationEasing;
}

export interface AnimationTrack {
  id: string;
  targetNodeId: string;
  property: AnimatableProperty;
  /** Optional Trim Path distribution mode for Trim Path tracks (`simultaneous` or `sequential`). */
  trimMode?: TrimPathMode;
  keyframes: AnimationKeyframe[];
}

/**
 * Keyframed BonePose snapshot at a specific timestamp inside an `AnimationClip`.
 * Stores transient pose deltas relative to `RigBone.restPose` — never mutates Rest Pose.
 */
export interface BoneAnimationKeyframe {
  id: string;
  /** Time offset in milliseconds within [0, clip.durationMs]. */
  timeMs: number;
  /** Recorded bone pose delta (rotation, translation, slide, stretch, squash). */
  pose: BonePose;
  /** Easing curve applied when interpolating into this keyframe. */
  easing: AnimationEasing;
}

/**
 * Native Bone Animation track bound to permanent `rigId` and `boneId` identifiers.
 */
export interface BoneAnimationTrack {
  id: string;
  /** Permanent `RigDefinition.id` inside the owning Page or Component document. */
  rigId: string;
  /** Permanent `RigBone.id` inside the referenced rig. */
  boneId: string;
  keyframes: BoneAnimationKeyframe[];
}

export interface AnimationClip {
  id: string;
  name: string;
  pageId: string;
  durationMs: number;
  loop: boolean;
  autoplay: boolean;
  tracks: AnimationTrack[];
  /** Optional FOLIO Path Studio Motion Path bindings scoped to this clip. */
  motionPaths?: MotionPathBinding[];
  /** Optional native Bone Rig animation tracks (Phase 2C) scoped to this clip. */
  boneTracks?: BoneAnimationTrack[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Native Bone Joint types (Phase 2A Foundation).
 * Root anchor behavior is configured separately via `RigDefinition.rootAnchor`,
 * never mixed into `BoneJointType`.
 */
export type BoneJointType = 'fixed' | 'hinge' | 'slider' | 'free';

/**
 * Composable Bone behavior capabilities (NOT mutually exclusive bone types).
 *
 * Phase 2A active capabilities: `anchor`, `rigid`, `stretch`, `squashStretch`.
 * Roadmap (stored safely in AST, NOT active in Phase 2A FK evaluator):
 * `elasticSpring`, `segmentedChain`.
 */
export interface BoneBehaviorCapabilities {
  /** Pins local bone translation delta to zero while preserving parent inheritance and allowed rotation. */
  readonly anchor?: boolean;
  /** Enforces rigid length preservation (locks effective stretch to 1). */
  readonly rigid?: boolean;
  /** Enables longitudinal stretching along the bone's local +X length axis. */
  readonly stretch?: boolean;
  /** Enables area-preserving squash & stretch coupling perpendicular +Y scale to stretch. */
  readonly squashStretch?: boolean;
  /** Roadmap (inactive in Phase 2A): secondary spring/damping physics driven by parent velocity. */
  readonly elasticSpring?: boolean;
  /** Roadmap (inactive in Phase 2A): subdivided bendable spline chain. */
  readonly segmentedChain?: boolean;
}

export interface BoneJointLimits {
  /** Minimum local rotation delta in degrees (used by `hinge` and `free`). */
  minRotationDeg?: number;
  /** Maximum local rotation delta in degrees (used by `hinge` and `free`). */
  maxRotationDeg?: number;
  /** Minimum translation in px (slider axis for `slider`, fallback X/Y for `free`). */
  minTranslate?: number;
  /** Maximum translation in px (slider axis for `slider`, fallback X/Y for `free`). */
  maxTranslate?: number;
  /** Optional X-axis minimum translation delta in px for `free` joints. */
  minTranslateX?: number;
  /** Optional X-axis maximum translation delta in px for `free` joints. */
  maxTranslateX?: number;
  /** Optional Y-axis minimum translation delta in px for `free` joints. */
  minTranslateY?: number;
  /** Optional Y-axis maximum translation delta in px for `free` joints. */
  maxTranslateY?: number;
  /** Minimum stretch multiplier (> 0) when `stretch` or `squashStretch` is active. */
  minStretch?: number;
  /** Maximum stretch multiplier (> 0) when `stretch` or `squashStretch` is active. */
  maxStretch?: number;
}

export interface BoneJointConfig {
  type: BoneJointType;
  /** Local direction vector for `slider` joints (defaults to `{ x: 1, y: 0 }`). */
  sliderAxis?: { x: number; y: number };
  limits?: BoneJointLimits;
}

/**
 * Rest pose in canonical FOLIO 2D coordinates:
 * - `+X` right, `+Y` down; angles in degrees clockwise.
 * - Bone pivot is at head `(0, 0)` and bone length extends along local `+X`.
 */
export interface BoneRestPose {
  x: number;
  y: number;
  rotationDeg: number;
  /** Rest bone length in px along local +X (must be strictly > 0). */
  length: number;
  scaleX?: number;
  scaleY?: number;
}

/** Transient runtime/input pose delta applied to a bone during FK evaluation. */
export interface BonePose {
  translateX?: number;
  translateY?: number;
  slide?: number;
  rotationDeg?: number;
  /** Longitudinal stretch multiplier (1 = rest length). */
  stretch?: number;
  /** Volume-preservation exponent for `squashStretch` in `[0, 2]` (default 1). */
  squashStrength?: number;
}

/** Dedicated root anchor configuration for a rig (separate from joint types). */
export interface RigRootAnchorConfig {
  x: number;
  y: number;
  rotationDeg?: number;
  pinned?: boolean;
}

export interface RigBone {
  /** Permanent stable bone ID independent of display name or array position. */
  id: string;
  name: string;
  parentBoneId: string | null;
  /** Normalized attachment ratio along parent bone length in `[0, 1]` (default `1` = parent tail). */
  attachRatio?: number;
  restPose: BoneRestPose;
  joint: BoneJointConfig;
  capabilities: BoneBehaviorCapabilities;
}

/** Extensible binding kind: Phase 2A implements `'rigid'`; future phases may add `'skinned-mesh'`. */
export type BoneBindingKind = 'rigid';

export interface BoneBinding {
  /** Permanent stable binding ID. */
  id: string;
  kind: BoneBindingKind;
  boneId: string;
  targetNodeId: string;
  /** Bound node center offset in bone rest-pose local coordinates (px). */
  offsetX: number;
  offsetY: number;
  /** Bound node rotation offset relative to bone rest-pose world rotation (degrees). */
  rotationOffsetDeg: number;
  /** Whether bound node dimensions inherit bone stretch/squash scale (default true). */
  inheritScale?: boolean;
  /** Optional bind-time node base dimensions for deterministic scale application. */
  bindWidth?: number;
  bindHeight?: number;
}

export interface RigDefinition {
  /** Permanent stable rig ID. */
  id: string;
  name: string;
  schemaVersion: 1;
  rootBoneId: string;
  rootAnchor: RigRootAnchorConfig;
  bones: RigBone[];
  bindings: BoneBinding[];
  createdAt?: string;
  updatedAt?: string;
}

/** Map of permanent `boneId` -> transient `BonePose` input for one rig. */
export type RigPoseMap = Record<string, BonePose>;

/** Map of permanent `rigId` -> `RigPoseMap` for document-level rig evaluation. */
export type DocumentRigPoseInput = Record<string, RigPoseMap>;

/** Reserved pseudo-state IDs for Native Animation State Machine v1. */
export const STATE_MACHINE_ANY_STATE_ID = '__any__' as const;
export const STATE_MACHINE_EXIT_STATE_ID = '__exit__' as const;
export const STATE_MACHINE_SCHEMA_VERSION = 1 as const;

export type StateMachineParameterType = 'boolean' | 'number' | 'trigger';

export interface StateMachineBooleanParameter {
  id: string;
  name: string;
  type: 'boolean';
  defaultValue: boolean;
}

export interface StateMachineNumberParameter {
  id: string;
  name: string;
  type: 'number';
  defaultValue: number;
  min?: number;
  max?: number;
}

export interface StateMachineTriggerParameter {
  id: string;
  name: string;
  type: 'trigger';
}

export type StateMachineParameter =
  | StateMachineBooleanParameter
  | StateMachineNumberParameter
  | StateMachineTriggerParameter;

export type StateConditionOperator =
  | 'isTrue'
  | 'isFalse'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'fired';

export interface StateTransitionCondition {
  id: string;
  parameterId: string;
  op: StateConditionOperator;
  /** Required for numeric comparison operators (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`). Ignored for `isTrue`, `isFalse`, `fired`. */
  value?: number;
}

export type StatePlaybackMode = 'clip-default' | 'loop' | 'once' | 'hold';
export type StateExitBehavior = 'hold-last-pose' | 'reset-to-rest' | 'restart-entry';
export type StateTransitionInterruptionPolicy =
  | 'none'
  | 'source-only'
  | 'destination-only'
  | 'any';

export interface AnimationStateNode {
  /** Permanent stable state ID (never `__any__`, `__exit__`, or `__entry__`). */
  id: string;
  name: string;
  /** Permanent `AnimationClip.id` in the same owner scope, or `null` for an empty/rest state. */
  clipId: string | null;
  /** Playback speed multiplier in `[0.1, 4.0]`. Defaults to `1`. */
  speed?: number;
  /** Overrides `clip.loop` when set; `'clip-default'` inherits `clip.loop`. */
  playbackMode?: StatePlaybackMode;
  /** Optional Phase 2E.2 visual editor node coordinates (ignored by runtime evaluator). */
  editorPosition?: { x: number; y: number };
}

export interface StateTransition {
  /** Permanent stable transition ID. */
  id: string;
  /** Source `AnimationStateNode.id` or `STATE_MACHINE_ANY_STATE_ID` (`'__any__'`). */
  fromStateId: string;
  /** Destination `AnimationStateNode.id` or `STATE_MACHINE_EXIT_STATE_ID` (`'__exit__'`). */
  toStateId: string;
  /** Higher integer wins first. Safe integer in `[-1000, 1000]`. Default `0`. */
  priority: number;
  /** Whether the source state must reach `exitTimeNormalized` before transitioning. */
  hasExitTime: boolean;
  /** Normalized source clip time in `[0, 1]` when `hasExitTime === true`. Default `1`. */
  exitTimeNormalized?: number;
  /** Cross-fade duration in milliseconds (`0` = instant cut). Safe integer in `[0, 10000]`. */
  durationMs: number;
  /** Easing curve for cross-fade progress `alpha` in `[0, 1]`. Default `'ease-in-out'`. */
  easing?: AnimationEasing;
  /** Policy governing whether an in-flight transition can be interrupted. Default `'none'`. */
  interruptionPolicy?: StateTransitionInterruptionPolicy;
  /** All conditions are combined with logical AND (`conditions.every(...)`). */
  conditions: StateTransitionCondition[];
  /** When `fromStateId === '__any__'`, whether transitioning to the already-active state is allowed. Default `false`. */
  canTransitionToSelf?: boolean;
}

export interface AnimationStateMachine {
  /** Permanent stable state machine ID. */
  id: string;
  name: string;
  schemaVersion: typeof STATE_MACHINE_SCHEMA_VERSION;
  /** Page ID for page-scoped machines, or `'component-master'` for component-scoped machines. */
  pageId: string;
  /** Whether this state machine is enabled as the active controller for its scope. */
  enabled: boolean;
  /** Permanent `AnimationStateNode.id` entered at `t = 0` or on `reset()`. */
  defaultStateId: string;
  /** Behavior when a transition targets `STATE_MACHINE_EXIT_STATE_ID` (`'__exit__'`). Default `'hold-last-pose'`. */
  exitBehavior?: StateExitBehavior;
  parameters: StateMachineParameter[];
  states: AnimationStateNode[];
  transitions: StateTransition[];
  createdAt: string;
  updatedAt: string;
}

/** Unified native project. All workspace content belongs to this aggregate. */
export interface FolioProjectV2 {
  format: typeof FOLIO_FORMAT;
  formatVersion: typeof FOLIO_FORMAT_VERSION;
  appVersion: string;
  metadata: ProjectMetadata;
  activePageId: string;
  pages: FolioPage[];
  components: ComponentDefinition[];
  logicGraphs: LogicGraph[];
  assets: AssetReference[];
  /** Optional project-level Design Tokens & Theme definitions. */
  designTokens?: DesignTokenCollection;
  /** Optional developer-authored Custom & Extension code modules. */
  codeModules?: CodeModuleRecord[];
  /** Optional Motion & Animation timeline clips anchored to pages & stable node IDs. */
  animations?: AnimationClip[];
  /** Optional Native Animation State Machines (Phase 2E) anchored to pages & clips. */
  stateMachines?: AnimationStateMachine[];
  /** Optional reusable custom easing curves saved from the Motion Graph Editor. */
  customEasings?: CustomEasingPreset[];
  /** Optional reusable Smart Logic Frame presets saved by the user. */
  logicFramePresets?: LogicFramePreset[];
  /** Optional multi-application manifest inside a unified `.flop` v2 project. */
  applications?: FolioApplication[];
  /** Optional currently active application ID when `applications` is defined. */
  activeApplicationId?: string;
}

/** Current project alias used by the editor, persistence and file I/O. */
export type FolioProject = FolioProjectV2;
