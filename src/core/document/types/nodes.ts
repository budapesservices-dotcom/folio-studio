import type {
  BreakpointId,
  NodeLayoutChildConfig,
  NodeLayoutConfig,
  ResponsiveNodeOverride,
  SemanticHtmlTag,
} from './layout';
import type { RigDefinition } from './rig';
import type { StateMachineCharacterPhysicsKeyBindings } from './stateMachine';
import type {
  BlendMode,
  ClipMaskMode,
  DrawMaskMode,
  ImageStyle,
  NodeCssFilters,
  NodeCursorType,
  NodeStateOverride,
  NodeSurface3D,
  NodeTokenBindings,
  NodeTransitionConfig,
  PathStyle,
  PseudoStateKey,
  ShapeStyle,
  TextAlign,
  TextDecoration,
  TextTransform,
  TextVerticalAlign,
  TextWrapMode,
  VisualEffect,
} from './styling';
import type {
  VectorAnchorPoint,
  VectorPathKind,
  VectorShapeMeta,
  VectorSubpath,
} from './vector';

import type { ReferenceOrigin } from '../../transform/types';

export type PhysicsColliderSlopeDirection = 'rising-right' | 'rising-left';

export type PhysicsColliderMaterial = 'default' | 'ice' | 'mud' | 'rubber';

export type PhysicsColliderTerrainMode = 'linear' | 'smooth';

/** Normalized point on an editable collider top profile (0..1 within node bounds). */
export interface PhysicsColliderTerrainPoint {
  x: number;
  y: number;
}

export interface NodeBase {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  /** Optional 9-point Reference Origin governing transforms, scaling, rotation, animation, and CSS transform-origin. */
  transformOrigin?: ReferenceOrigin;
  /** Optional persistent hierarchical scale (default 1,1); composed via world matrices, never baked into children. */
  scaleX?: number;
  scaleY?: number;
  /** Optional freeform visual offset in parent-local space (default 0,0); separate from layout slot `x`/`y`. */
  visualOffset?: { x: number; y: number };
  /** Optional custom pivot as box fractions (0..1); overrides 9-point `transformOrigin` when set. */
  customPivot?: { x: number; y: number };
  opacity: number;
  visible: boolean;
  locked: boolean;
  /** Hard interaction lock for Prototype Runtime events; distinct from editor layer locking. */
  disabled?: boolean;
  /** Render this layer in the workspace/export top layer as an overlay (portal semantics). */
  overlay?: boolean;
  /** Optional label color used by the Layers panel, independent of canvas fill. */
  layerColor?: string;
  /** Optional parent layer ID. Missing/null means top-level for backward compatibility. */
  parentId?: string | null;
  /** Whether this source layer is currently placed on the Canvas. Missing means true for older projects. */
  onCanvas?: boolean;
  /** Uses this layer's visible bounds as a Character Physics collider in runtime/export. */
  physicsCollider?: boolean;
  /** Emits non-blocking overlap enter/exit events instead of solid collision. Requires physicsCollider. */
  physicsColliderSensor?: boolean;
  /** Allows landing from above while letting characters pass through from below and sides. */
  physicsColliderOneWay?: boolean;
  /** Measures this collider's DOM movement and carries grounded Character Controllers. */
  physicsColliderMoving?: boolean;
  /** Uses the collider bounds as a triangular ramp with the named uphill direction. */
  physicsColliderSlope?: PhysicsColliderSlopeDirection;
  /** Optional physical surface preset controlling grounded traction and movement speed. */
  physicsColliderMaterial?: PhysicsColliderMaterial;
  /** Optional polyline terrain surface, ordered left-to-right and bounded to the node rectangle. */
  physicsColliderTerrain?: PhysicsColliderTerrainPoint[];
  /** Interpolation for custom terrain points; omitted defaults to linear for legacy files. */
  physicsColliderTerrainMode?: PhysicsColliderTerrainMode;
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
  /** Optional 3D Surface Lighting, Bevel, Tilt, Extrusion & Interactive Tilt configuration. */
  surface3d?: NodeSurface3D;
  /** When true, W and H scale proportionally in the Inspector and across all canvas resize handles. */
  aspectRatioLocked?: boolean;
  /** When true, this node is excluded from Auto-Growing Page Height bounds calculation. */
  excludeFromAutoHeight?: boolean;
}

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
  /** Optional per-instance input overrides for an enabled Character Physics controller in this component. */
  characterPhysicsKeyBindings?: Partial<StateMachineCharacterPhysicsKeyBindings>;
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

export type DocumentHeightMode = 'fixed' | 'auto';

export interface FolioDocument {
  id: string;
  name: string;
  width: number;
  height: number;
  /** Page height sizing mode. Omitted/undefined behaves as 'fixed' for backward compatibility. */
  heightMode?: DocumentHeightMode;
  /** Viewport/floor height in px when heightMode is 'auto' (falls back to document.height or 900). */
  minHeight?: number;
  background: string;
  nodes: DesignNode[];
  /**
   * Optional Native Bone & Rig definitions owned directly by this document
   * (page rigs live on `page.document.rigs`; component master rigs live on
   * `component.document.rigs`). Omitted on legacy `.flop` v2 documents without rigs.
   */
  rigs?: RigDefinition[];
}
