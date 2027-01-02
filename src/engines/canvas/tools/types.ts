import type { BreakpointId, DesignNode, FolioDocument, PathNode, VectorAnchorPoint } from '../../../core/document/types';
import type { EffectiveLayerState } from '../../../core/document/layers';
import type { PlanarArrangement } from '../../../core/document/vector';
import type { SpatialIndexHandle } from '../../../core/kernels/types';
import type { Matrix2D } from '../../../core/transform';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  isAnimationCanvasToolId,
  type AnimationCanvasToolId,
  type CanvasToolGroupId,
  type CanvasToolId,
  type CanvasToolOptions,
  type StudioCanvasToolId,
  type ToolOperation,
  type ToolWorkspaceScope,
  type Wave1CanvasToolId,
  type WorkspaceToolMode,
} from '../../../core/tools/operationContract';
import type {
  AutoLayoutReorderSlot,
  GapAxis,
  PaddingEdge,
} from '../autoLayoutHandles';
import type { Bounds, ResizeHandle, SnapGuide, SnapLockState } from '../geometry';

export {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  isAnimationCanvasToolId,
  type AnimationCanvasToolId,
  type CanvasToolGroupId,
  type CanvasToolId,
  type CanvasToolOptions,
  type StudioCanvasToolId,
  type ToolOperation,
  type ToolWorkspaceScope,
  type Wave1CanvasToolId,
  type WorkspaceToolMode,
};

export interface VectorAnchorHit {
  nodeId: string;
  pointIndex: number;
  contourId?: string;
  pointId?: string;
  part: 'anchor' | 'handle-in' | 'handle-out';
}

export type SmartHandleHit =
  | { kind: 'corner-radius'; nodeId: string; corner: 'nw' | 'ne' | 'se' | 'sw' }
  | { kind: 'path-corner-radius'; nodeId: string; pointIndex: number }
  | { kind: 'star-inner'; nodeId: string }
  | { kind: 'pivot' }
  | { kind: 'autolayout-padding'; nodeId: string; edge: PaddingEdge }
  | { kind: 'autolayout-gap'; nodeId: string; axis: GapAxis; gapIndex: number };

export interface CanvasToolPointerInput {
  pointerId: number;
  button: number;
  point: { x: number; y: number };
  clientX: number;
  clientY: number;
  /** Screen-to-world transform captured from the SVG at event time. */
  screenToWorldMatrix?: Matrix2D;
  viewportAnchor: { x: number; y: number };
  targetNodeId: string | null;
  resizeHandle: ResizeHandle | null;
  rotateHandle?: boolean;
  anchorHit?: VectorAnchorHit | null;
  smartHandleHit?: SmartHandleHit | null;
  detail?: number;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface CanvasToolKeyInput {
  key: string;
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
}

export interface GestureModifierSnapshot {
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

export interface SelectTransformSession {
  kind: 'select-transform';
  pointerId: number;
  mode: 'move' | 'resize' | 'rotate';
  start: { x: number; y: number };
  lastPoint?: { x: number; y: number };
  lastModifiers?: GestureModifierSnapshot;
  nodes: DesignNode[];
  bounds: Bounds;
  ids: string[];
  selectionIds?: string[];
  handle?: ResizeHandle;
  /** Parent-local box and world-to-local mapper for a single affine-transformed selection. */
  resizeLocalBounds?: Bounds;
  resizeWorldToLocal?: Matrix2D;
  resizeRootId?: string;
  /** World-AABB handle mapping is exact only for axis-aligned or quarter-turn affine transforms. */
  resizeSnapHandle?: ResizeHandle | null;
  uniformScale?: boolean;
  pivot?: { x: number; y: number };
  startAngle?: number;
  currentAngle?: number;
  cloneMode?: boolean;
  cloneIdMap?: Record<string, string>;
  previewNodes?: DesignNode[];
  hudLabel?: string;
  snapLock?: SnapLockState | null;
  /** Candidate flow roots for the explicit Ctrl+Alt+Drag visual-translate override. */
  visualOffsetDrag?: { rootId: string };
  /** Normal design-mode drags of in-flow Stack/Grid children may reorder only, never mutate x/y. */
  flowLayoutDragLocked?: boolean;
  autoLayoutReorder?: {
    containerId: string;
    containerBounds: Bounds;
    containerCorners?: readonly { x: number; y: number }[];
    slot: AutoLayoutReorderSlot | null;
    containerScopeNodes?: DesignNode[];
  };
}

export interface SmartHandleSession {
  kind: 'smart-handle';
  pointerId: number;
  handle: SmartHandleHit;
  start: { x: number; y: number };
  lastPoint?: { x: number; y: number };
  lastModifiers?: GestureModifierSnapshot;
  node?: DesignNode;
  previewNode?: DesignNode;
  previewNodes?: DesignNode[];
  pivot?: { x: number; y: number };
  initialPivot?: { x: number; y: number } | null;
  hudLabel?: string;
  hudPoint?: { x: number; y: number };
  activeEdges?: readonly PaddingEdge[];
  activeGapAxes?: readonly GapAxis[];
}

export interface AnchorEditSession {
  kind: 'anchor-edit';
  pointerId: number;
  node: PathNode;
  pointIndex: number;
  anchorRef?: import('../../../core/document/types').AnchorRef;
  part: 'anchor' | 'handle-in' | 'handle-out';
  start: { x: number; y: number };
  /** Stable screen-space origin for drag deadzones; world coordinates can shift when the Canvas re-renders. */
  startClientX?: number;
  startClientY?: number;
  /** Freeze screen-to-world mapping across layout shifts during an active pointer gesture. */
  screenToWorldAtStart?: Matrix2D;
  lastPoint?: { x: number; y: number };
  lastModifiers?: GestureModifierSnapshot;
  previewNode?: PathNode;
  selectedAnchors?: import('../../../core/document/types').AnchorRef[];
  multiNodes?: PathNode[];
  previewNodes?: PathNode[];
  collapseToSingleOnClick?: boolean;
  /** Toggle an already-selected anchor only if a modifier gesture ends without a drag. */
  toggleAnchorOnClick?: boolean;
  symmetricConvert?: boolean;
  altPendingToggle?: boolean;
  passedDeadzone?: boolean;
  zoomAtStart?: number;
}

export interface MarqueeSelectionSession {
  kind: 'marquee-selection';
  pointerId: number;
  start: { x: number; y: number };
  current: { x: number; y: number };
  additive: boolean;
  subtractive: boolean;
  initialIds: string[];
}

export interface LassoSelectionSession {
  kind: 'lasso-selection';
  pointerId: number;
  points: Array<{ x: number; y: number }>;
  buffer?: import('../lasso').LassoBuffer;
  decimator?: import('../lasso').BoundedWindowLassoDecimator;
  additive: boolean;
  subtractive: boolean;
  initialIds: string[];
}

export interface HandSession {
  kind: 'hand';
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startPan: { x: number; y: number };
}

export interface ScrubbyZoomSession {
  kind: 'scrubby-zoom';
  pointerId: number;
  startClientX: number;
  startZoom: number;
  startPan: { x: number; y: number };
  anchor: { x: number; y: number };
}

export interface DrawShapeSession {
  kind: 'draw-shape';
  pointerId: number;
  toolId: CanvasToolId;
  start: { x: number; y: number };
  current: { x: number; y: number };
  constrain: boolean;
  fromCenter: boolean;
  sidesOverride?: number;
  spikesOverride?: number;
  innerRatioOverride?: number;
}

export interface PenDraftSession {
  kind: 'pen-draft';
  mode: 'pen' | 'curvature';
  points: VectorAnchorPoint[];
  rawCurvaturePoints?: Array<{ x: number; y: number; corner?: boolean }>;
  draggingHandle: boolean;
  pointerId: number | null;
  cursor: { x: number; y: number };
  hoverClose: boolean;
}

export interface FreehandSession {
  kind: 'freehand';
  mode: 'pencil' | 'smooth' | 'brush' | 'eraser';
  pointerId: number;
  points: Array<{ x: number; y: number }>;
  rawPoints?: Array<{ x: number; y: number }>;
  targetNode?: PathNode;
  previewNode?: PathNode;
}

export interface ShapeBuilderSession {
  kind: 'shape-builder';
  pointerId: number;
  mode: 'merge' | 'punch';
  candidateIds: string[];
  candidates: DesignNode[];
  arrangement: PlanarArrangement;
  strokePoints: Array<{ x: number; y: number }>;
  touchedFaceIds: number[];
}

export interface MeasureSession {
  kind: 'measure';
  pointerId: number;
  start: { x: number; y: number };
  current: { x: number; y: number };
  active: boolean;
  snappedStart?: boolean;
  snappedEnd?: boolean;
  targetNodeId?: string | null;
  inspectedBounds?: Bounds;
  inspectedLabel?: string;
}

export type CanvasToolSession =
  | SelectTransformSession
  | SmartHandleSession
  | AnchorEditSession
  | MarqueeSelectionSession
  | LassoSelectionSession
  | HandSession
  | ScrubbyZoomSession
  | DrawShapeSession
  | PenDraftSession
  | FreehandSession
  | ShapeBuilderSession
  | MeasureSession;

/** True when the current tool owns a shared Pen/Curvature draft session. */
export function isCanvasToolSessionOwnedByTool(
  session: CanvasToolSession | null | undefined,
  toolId: CanvasToolId,
): boolean {
  return session?.kind !== 'pen-draft' || session.mode === toolId;
}

export interface CanvasToolContext {
  document: FolioDocument;
  /** Canonical editor AST; `document` may be a resolved/rendering projection. */
  canonicalDocument?: FolioDocument;
  canvasNodes: DesignNode[];
  selectableNodes: DesignNode[];
  otherNodes: DesignNode[];
  selectedNodeIds: string[];
  selectedNodes: DesignNode[];
  selectionBounds: Bounds | null;
  zoom: number;
  canvasUnitsPerPixel?: number;
  effectiveDocWidth?: number;
  /** Responsive layout breakpoint currently active in the Canvas workspace. */
  activeBreakpoint?: BreakpointId;
  spatialIndex?: SpatialIndexHandle | null;
  staticNodeById?: ReadonlyMap<string, DesignNode> | null;
  /** Parent-to-child ID index from the static scene; stable for the lifetime of a drag. */
  childrenByParent?: ReadonlyMap<string, readonly string[]> | null;
  layerStates?: ReadonlyMap<string, EffectiveLayerState> | null;
  pan: { x: number; y: number };
  viewportWidth: number;
  session: CanvasToolSession | null;
  toolOptions?: CanvasToolOptions;
  designTokens?: import('../../../core/document/types').DesignTokenCollection;
  workspace?: ToolWorkspaceScope;
  customPivot?: { x: number; y: number } | null;
  selectedAnchors?: readonly import('../../../core/document/types').AnchorRef[];
  activeAnchor?: { nodeId: string; pointIndex: number; contourId?: string; pointId?: string } | null;
  hoveredAnchor?: VectorAnchorHit | null;
}

export type CanvasToolOverlay =
  | { kind: 'marquee'; bounds: Bounds }
  | { kind: 'lasso'; points: Array<{ x: number; y: number }>; pointsAttr?: string }
  | { kind: 'draw-preview'; node: DesignNode; label: string; labelX: number; labelY: number }
  | { kind: 'pen-draft'; points: VectorAnchorPoint[]; cursor: { x: number; y: number }; hoverClose: boolean; closedPreview?: boolean; previewPoints?: VectorAnchorPoint[]; segmentHud?: string }
  | {
      kind: 'freehand';
      points: Array<{ x: number; y: number }>;
      mode: 'pencil' | 'smooth' | 'brush' | 'eraser';
      strokeWidth?: number;
      strokeColor?: string;
      strokeLinecap?: 'butt' | 'round' | 'square';
    }
  | { kind: 'rotate-ring'; center: { x: number; y: number }; radius: number; angleDeg: number }
  | { kind: 'measure'; start: { x: number; y: number }; end: { x: number; y: number }; dx: number; dy: number; distance: number; angleDeg: number; snappedStart?: boolean; snappedEnd?: boolean; inspectedBounds?: Bounds; inspectedLabel?: string }
  | { kind: 'smart-hud'; x: number; y: number; text: string; variant?: 'default' | 'measure' | 'rotate' | 'spacing' }
  | { kind: 'autolayout-reorder'; containerBounds: Bounds; containerCorners?: readonly { x: number; y: number }[]; slot: AutoLayoutReorderSlot }
  | { kind: 'shape-builder'; arrangement: PlanarArrangement; touchedFaceIds: number[]; strokePoints: Array<{ x: number; y: number }>; mode: 'merge' | 'punch' };

export interface CanvasToolTransition {
  session?: CanvasToolSession | null;
  selection?: string[];
  previewNodes?: DesignNode[] | null;
  previewCreateNodes?: DesignNode[] | null;
  commitNodes?: DesignNode[];
  createNodes?: DesignNode[];
  replaceNodeWithNodes?: { nodeId: string; nodes: DesignNode[] };
  replaceNodes?: { removeIds: string[]; insertNodes: DesignNode[] };
  moveLayer?: { nodeId: string; targetId: string; position: 'before' | 'after' | 'inside' };
  sampledColor?: { color: string; sourceName: string; target?: 'fill' | 'stroke' };
  customPivot?: { x: number; y: number } | null;
  selectedAnchors?: readonly import('../../../core/document/types').AnchorRef[];
  activeAnchor?: { nodeId: string; pointIndex: number; contourId?: string; pointId?: string } | null;
  editTextNodeId?: string;
  nextToolId?: CanvasToolId;
  notice?: string;
  pan?: { x: number; y: number };
  zoom?: number;
  operations?: readonly ToolOperation[];
  guides?: SnapGuide[];
  coalesceKey?: string | null;
  capturePointer?: boolean;
  preventDefault?: boolean;
}

export interface CanvasToolHandler {
  readonly id: CanvasToolId;
  readonly label: string;
  readonly description: string;
  readonly group: CanvasToolGroupId;
  readonly icon: string;
  readonly shortcut?: string;
  readonly workspaces?: readonly ToolWorkspaceScope[];
  onPointerDown(event: CanvasToolPointerInput, context: CanvasToolContext): CanvasToolTransition;
  onDoubleClick?(event: CanvasToolPointerInput, context: CanvasToolContext): CanvasToolTransition;
  onPointerMove(event: CanvasToolPointerInput, context: CanvasToolContext): CanvasToolTransition;
  onPointerUp(event: CanvasToolPointerInput, context: CanvasToolContext): CanvasToolTransition;
  onPointerCancel(event: CanvasToolPointerInput, context: CanvasToolContext): CanvasToolTransition;
  onKeyDown(event: CanvasToolKeyInput, context: CanvasToolContext): CanvasToolTransition;
  renderOverlay(context: CanvasToolContext): CanvasToolOverlay | null;
  cursorStyle(context: CanvasToolContext): string;
}
