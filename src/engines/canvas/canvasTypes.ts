import type { ComponentChildren } from 'preact';
import type {
  AssetReference,
  BonePose,
  BreakpointId,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  DrawMaskMode,
  FolioDocument,
  MotionPathBinding,
} from '../../core/document/types';
import type { SelectSimilarCriterion } from '../../core/document/selectionQueries';
import type { MotionPathSpacingDot } from '../../core/document/pathStudio';
import type { InstanceRigPoseMap } from './artwork';
import type { PrototypeNodeOverride } from '../prototype/runtime';
import type { MorphCorrespondenceMeta, MotionPathPointSelection } from './MotionPathOverlay';
import type { CanvasRigEditorProps } from './BoneCanvasOverlay';
import type { BonePoseDragMode } from '../rig';
import type { GpuSceneMetrics, ViewportRendererMode } from './gpu/types';
import type { ValidatedToolOperation } from './geometryEngine';
import type { PageHeightUpdatePatch } from './pageHeight';
import type { CanvasToolId, CanvasToolOptions, ToolWorkspaceScope } from './tools/types';

export interface CanvasContextMenuActions {
  readonly onDeselect: () => void;
  readonly onInvertSelection: () => void;
  readonly onSelectSimilar: (criterion: SelectSimilarCriterion) => void;
  readonly onSetDrawMode: (mode: DrawMaskMode) => void;
  readonly onPermanentSubtractOutside: () => void;
  readonly onCombineSelection?: () => void;
  readonly onCopy?: () => void;
  readonly onCut?: () => void;
  readonly onPaste?: () => void;
  readonly canPaste?: boolean;
  readonly onDuplicate?: () => void;
  readonly onSelectAll?: () => void;
  readonly onGroupSelection?: () => void;
  readonly onUngroupSelection?: () => void;
  readonly onArrange?: (action: 'front' | 'forward' | 'backward' | 'back') => void;
  readonly onFlip?: (axis: 'horizontal' | 'vertical') => void;
  readonly onConvertToPath?: () => void;
  readonly onToggleVisible?: () => void;
  readonly onToggleLock?: () => void;
  readonly onRemoveFromCanvas?: () => void;
  readonly onDeleteSelection?: () => void;
  readonly onSaveAsComponent?: () => void;
  readonly onUnpackComponent?: (nodeId: string) => void;
  readonly onToggleShapeContainer?: (nodeId: string, nextContainer: boolean) => void;
  readonly onResetView?: () => void;
  readonly onChangeBackground?: (background: string) => void;
  readonly onQuickAdd?: (kind: 'rect' | 'ellipse' | 'triangle' | 'text' | 'frame') => void;
}

export type CanvasPrototypeEventType =
  | 'click'
  | 'doubleClick'
  | 'pointerEnter'
  | 'pointerLeave'
  | 'pointerDown'
  | 'pointerUp'
  | 'focus'
  | 'blur';

export interface CanvasPrototypeEvent {
  readonly type: CanvasPrototypeEventType;
  /** Deepest target first, followed by containing Canvas nodes. */
  readonly nodePath: readonly string[];
  /** Concrete embedded Component Instance path when the event originated inside a component. */
  readonly instancePath?: string;
}

/** Return the nodes whose pointer boundary was crossed, treating each embedded instance as its own node namespace. */
export function getPrototypeNodePathDelta(
  nodePath: readonly string[],
  relatedNodePath: readonly string[],
  instancePath?: string,
  relatedInstancePath?: string,
): string[] {
  if (instancePath !== relatedInstancePath) return [...nodePath];
  const related = new Set(relatedNodePath);
  return nodePath.filter((nodeId) => !related.has(nodeId));
}

export interface CanvasProps {
  document: FolioDocument;
  /** Unresolved editor AST used as the source of truth for edits; may differ from the rendered document. */
  canonicalDocument?: FolioDocument;
  components?: ComponentDefinition[];
  assets?: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  activeBreakpoint?: BreakpointId;
  selectedNodeIds: string[];
  toolId: CanvasToolId;
  workspace?: ToolWorkspaceScope;
  toolOptions?: CanvasToolOptions;
  zoom: number;
  pan: { x: number; y: number };
  onToolOperation?: (operation: ValidatedToolOperation) => void;
  onToolOperationBatch?: (
    operations: readonly ValidatedToolOperation[],
  ) => ReadonlyArray<{ readonly operationId: string; readonly status: 'applied' | 'no-op' | 'rejected' }> | void;
  onPanChange?: (pan: { x: number; y: number }) => void;
  onZoomChange?: (zoom: number) => void;
  onSelectionChange?: (nodeIds: string[]) => void;
  onTransformCommit?: (nodes: DesignNode[]) => void;
  onLayerDrop: (nodeIds: string[]) => void;
  onDropImageFiles?: (files: readonly File[], canvasPoint: { x: number; y: number }) => void;
  onCreateNodes?: (nodes: DesignNode[]) => void;
  onReplaceNodeWithNodes?: (nodeId: string, nodes: DesignNode[]) => void;
  onReplaceNodes?: (removeIds: string[], insertNodes: DesignNode[]) => void;
  onMoveLayer?: (nodeId: string, targetId: string, position: 'before' | 'after' | 'inside') => void;
  onSampledColor?: (color: string, sourceName: string, target?: 'fill' | 'stroke') => void;
  onToolChange?: (toolId: CanvasToolId) => void;
  onToolNotice?: (message: string) => void;
  onInlineTextCommit?: (nodeId: string, text: string) => void;
  onUpdateDocumentHeight?: (
    patch: PageHeightUpdatePatch,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  onCommitDocumentHeight?: () => void;
  rendererMode?: ViewportRendererMode;
  onGpuMetrics?: (metrics: GpuSceneMetrics | null) => void;
  contextMenuActions?: CanvasContextMenuActions;
  animationTimeMs?: number;
  motionPaths?: readonly MotionPathBinding[];
  motionPathSpacingDotsByNodeId?: Readonly<Record<string, readonly MotionPathSpacingDot[]>>;
  selectedMotionPathPoint?: MotionPathPointSelection | null;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  onUpdateMotionPath?: (
    binding: MotionPathBinding,
    options?: { coalesceKey?: string; description?: string },
  ) => void;
  showMorphCorrespondence?: boolean;
  morphCorrespondenceMetaByNodeId?: Readonly<Record<string, MorphCorrespondenceMeta>>;
  onPickMorphStartVertex?: (nodeId: string, shiftDelta: number, vertexCount: number) => void;
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  prototypeMode?: 'edit' | 'interact';
  onPrototypeEvent?: (event: CanvasPrototypeEvent) => void;
  instanceRigPosesByPath?: InstanceRigPoseMap;
  rigEditor?: CanvasRigEditorProps;
  /** App-owned overlays rendered inside this Canvas stage and sharing its camera/input. */
  workspaceOverlay?: ComponentChildren;
}

export interface PanSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startPan: { x: number; y: number };
}

export interface InlineTextEditState {
  nodeId: string;
  draft: string;
}

export interface MotionPathDragState {
  kind: 'anchor' | 'handle-in' | 'handle-out';
  nodeId: string;
  pointIndex: number;
  binding: MotionPathBinding;
  coalesceKey: string;
  pointerId: number;
}

export type RigDragState =
  | {
      kind: 'create';
      start: { x: number; y: number };
      rigId: string | null;
      parentBoneId: string | null;
      pointerId: number;
      toolId: CanvasToolId;
      documentId: string;
    }
  | {
      kind: 'edit-tail' | 'edit-rotate' | 'edit-head';
      rigId: string;
      boneId: string;
      coalesceKey: string;
      pointerId: number;
      toolId: CanvasToolId;
      documentId: string;
    }
  | {
      kind: 'edit-root-anchor';
      rigId: string;
      startPoint: { x: number; y: number };
      moved: boolean;
      coalesceKey: string;
      pointerId: number;
      toolId: CanvasToolId;
      documentId: string;
    }
  | {
      kind: 'pose';
      rigId: string;
      boneId: string;
      mode: BonePoseDragMode;
      startPoint: { x: number; y: number };
      initialPose: BonePose | undefined;
      pointerId: number;
      toolId: CanvasToolId;
      documentId: string;
    }
  | {
      kind: 'ik-target';
      rigId: string;
      endEffectorBoneId: string;
      basePoses: Record<string, BonePose>;
      pointerId: number;
      toolId: CanvasToolId;
      documentId: string;
    };

export const VECTOR_OVERLAY_TOOLS = new Set<CanvasToolId>([
  'direct-selection',
  'anchor-point',
  'pen',
  'curvature',
  'scissors',
  'smooth',
]);
