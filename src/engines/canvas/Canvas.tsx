import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import type { JSX } from 'preact';
import type {
  AssetReference,
  BonePose,
  BreakpointId,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
  MotionPathBinding,
  PathNode,
  TextNode,
  VectorPointType,
} from '../../core/document/types';
import {
  insertMotionPathPointOnSegment,
  moveMotionPathAnchor,
  moveMotionPathHandle,
  projectPointOntoMotionPath,
  removeMotionPathPoint,
  setMotionPathPointType,
  type MotionPathSpacingDot,
} from '../../core/document/pathStudio';
import {
  buildFrameClipAncestorMap,
  buildLayerClipMaskMap,
  doesNodeClipChildren,
  expandSelectedLayerIds,
  getEffectiveLayerStates,
  getLayerRenderOrder,
  isShapeContainerCapable,
  isShapeContainerNode,
} from '../../core/document/layers';
import { getAssetCacheRevision, subscribeAssetCacheUpdates } from '../../core/persistence/assetStore';
import { computeAutoLayoutNodes, getBreakpointCanvasWidth } from '../layout/autoLayout';
import {
  decomposeNodesForShapeBuilder,
  findNearestSegmentHit,
  hitTestPlanarFace,
  nodeLocalPointToWorld,
  worldPointToNodeLocal,
} from '../../core/document/vector';
import {
  createToolOperation,
  extractToolOperationsFromTransition,
  type ToolOperation,
} from '../../core/tools/operationContract';
import { sanitizeMaskIdSegment, type InstanceRigPoseMap } from './artwork';
import { findVisualStyleOnlyChangedIndices } from './sceneDiff';
import { hasActiveNodeOverrides } from './transformUtils';
import { applyPrototypeOverridesToNodes } from '../prototype/overrideResolution';
import type { PrototypeNodeOverride } from '../prototype/runtime';
import {
  buildCanvasPointerInput,
  buildSpatialIndexForNodes,
  computeVisibleArtboardRect,
  cullVisibleRenderNodes,
  toCanvasPoint,
} from './canvasHelpers';
import { hitTestNodesAtPoint } from './hitTest';
import { CanvasInteractiveOverlays, type HoveredAutoLayoutHandle } from './CanvasOverlays';
import {
  MotionPathOverlay,
  type MorphCorrespondenceMeta,
  type MotionPathPointSelection,
} from './MotionPathOverlay';
import {
  BoneCanvasOverlay,
  type CanvasRigEditorProps,
  type DraftCreateBonePreview,
} from './BoneCanvasOverlay';
import {
  computeLiveBonePoseFromDrag,
  createRigFkScratchBuffer,
  evaluateRigFk,
  solveRigIk,
  updateBoneFromEndpointDrag,
  updateBoneFromHeadDrag,
  updateBoneFromRotationDrag,
  updateRigRootAnchor,
  type BonePoseDragMode,
  type RigFkScratchBuffer,
} from '../rig';
import { isAutoLayoutContainer } from './autoLayoutHandles';
import { CanvasSceneLayer, type LiveEraserPreview } from './CanvasSceneLayer';
import {
  GPU_HYBRID_AUTO_THRESHOLD,
  type GpuSceneMetrics,
  type ViewportRendererMode,
} from './gpu/types';

const LazyGpuViewportLayer = lazy(() =>
  import('./gpu/GpuViewportLayer').then((m) => ({ default: m.GpuViewportLayer })),
);
import { areSnapGuidesEqual, computeSpacingRedlines, getBounds, type Bounds, type SnapGuide } from './geometry';
import {
  evaluateToolOperation,
  evaluateToolOperationBatch,
  type ValidatedToolOperation,
} from './geometryEngine';
import { getStudioTool } from './tools/studioRegistry';
import { extractSampledColor } from './tools/utility-tools';
import { getLoadedVectorDrawingEngine, preloadVectorDrawingEngine } from './tools/vectorDrawingLoader';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  isAnimationCanvasToolId,
  type CanvasToolContext,
  type CanvasToolId,
  type CanvasToolOptions,
  type CanvasToolPointerInput,
  type CanvasToolSession,
  type CanvasToolTransition,
  type ToolWorkspaceScope,
} from './tools/types';
import './canvas.css';

import type { DrawMaskMode } from '../../core/document/types';
import type { SelectSimilarCriterion } from '../../core/document/selectionQueries';
import { StudioContextMenu, type StudioContextMenuEntry } from '../../shared/ui/StudioContextMenu';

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
  readonly onSaveAsComponent?: () => void;
  readonly onUnpackComponent?: (nodeId: string) => void;
  readonly onToggleShapeContainer?: (nodeId: string, nextContainer: boolean) => void;
  readonly onResetView?: () => void;
  readonly onChangeBackground?: (background: string) => void;
  readonly onQuickAdd?: (kind: 'rect' | 'ellipse' | 'triangle' | 'text' | 'frame') => void;
}

interface CanvasProps {
  document: FolioDocument;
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
  instanceRigPosesByPath?: InstanceRigPoseMap;
  rigEditor?: CanvasRigEditorProps;
}

interface PanSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  startPan: { x: number; y: number };
}

interface InlineTextEditState {
  nodeId: string;
  draft: string;
}

const VECTOR_OVERLAY_TOOLS = new Set<CanvasToolId>([
  'direct-selection',
  'anchor-point',
  'pen',
  'curvature',
  'scissors',
  'smooth',
]);

export function Canvas({
  document,
  components = [],
  assets = [],
  designTokens,
  activeBreakpoint = 'desktop',
  selectedNodeIds,
  toolId,
  workspace = 'main',
  toolOptions = DEFAULT_CANVAS_TOOL_OPTIONS,
  zoom,
  pan,
  onToolOperation,
  onToolOperationBatch,
  onPanChange,
  onZoomChange,
  onSelectionChange,
  onTransformCommit,
  onLayerDrop,
  onDropImageFiles,
  onCreateNodes,
  onReplaceNodeWithNodes,
  onReplaceNodes,
  onMoveLayer,
  onSampledColor,
  onToolChange,
  onToolNotice,
  onInlineTextCommit,
  rendererMode = 'auto',
  onGpuMetrics,
  contextMenuActions,
  animationTimeMs,
  motionPaths,
  motionPathSpacingDotsByNodeId,
  selectedMotionPathPoint,
  onSelectMotionPathPoint,
  onUpdateMotionPath,
  showMorphCorrespondence,
  morphCorrespondenceMetaByNodeId,
  onPickMorphStartVertex,
  nodeOverrides,
  instanceRigPosesByPath,
  rigEditor,
}: CanvasProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const inlineTextInputRef = useRef<HTMLTextAreaElement | null>(null);
  const previewRef = useRef<DesignNode[] | null>(null);
  const [previewNodes, setPreviewNodes] = useState<DesignNode[] | null>(null);
  const [previewCreateNodes, setPreviewCreateNodes] = useState<DesignNode[] | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [isImageFileDragOver, setIsImageFileDragOver] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; hasObjectContext: boolean } | null>(null);
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const panRef = useRef<PanSession | null>(null);
  const toolSessionRef = useRef<CanvasToolSession | null>(null);
  const [toolSession, setToolSession] = useState<CanvasToolSession | null>(null);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [inlineTextEdit, setInlineTextEdit] = useState<InlineTextEditState | null>(null);
  const [customPivot, setCustomPivot] = useState<{ x: number; y: number } | null>(null);
  const [activeAnchor, setActiveAnchor] = useState<{ nodeId: string; pointIndex: number } | null>(null);
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(null);
  const [hoverNodeId, setHoverNodeId] = useState<string | null>(null);
  const [hoveredAutoLayoutHandle, setHoveredAutoLayoutHandle] = useState<HoveredAutoLayoutHandle>(null);
  const lastPointerRef = useRef<{ point: { x: number; y: number } | null; nodeId: string | null }>({
    point: null,
    nodeId: null,
  });
  const lastActivePointerInputRef = useRef<CanvasToolPointerInput | null>(null);
  const capturedPointerRef = useRef<{ svg: SVGSVGElement; pointerId: number } | null>(null);
  const motionPathDragRef = useRef<{
    kind: 'anchor' | 'handle-in' | 'handle-out';
    nodeId: string;
    pointIndex: number;
    binding: MotionPathBinding;
    coalesceKey: string;
    pointerId: number;
  } | null>(null);
  const rigDragRef = useRef<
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
      }
    | null
  >(null);
  const rigEditorRef = useRef(rigEditor);
  rigEditorRef.current = rigEditor;
  const ikScratchRef = useRef<RigFkScratchBuffer | null>(null);
  const [draftCreateBone, setDraftCreateBone] = useState<DraftCreateBonePreview | null>(null);
  const [hoveredBoneId, setHoveredBoneId] = useState<string | null>(null);
  const [hoveredRigNodeId, setHoveredRigNodeId] = useState<string | null>(null);
  const pendingInlineEditRef = useRef<InlineTextEditState | null>(null);
  const prevDocumentIdRef = useRef<string>(document.id);
  const [renderedSvgWidth, setRenderedSvgWidth] = useState<number>(0);

  // High-frequency pointer/pan/wheel RAF coalescing refs (120Hz–240Hz input protection)
  const panRafRef = useRef<number | null>(null);
  const pendingPanRef = useRef<{ x: number; y: number } | null>(null);
  const wheelPanRafRef = useRef<number | null>(null);
  const pendingWheelDeltaRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const pointerMoveRafRef = useRef<number | null>(null);
  const pendingPointerMoveRef = useRef<{
    input: CanvasToolPointerInput;
    svg: SVGSVGElement;
    pointerId: number;
  } | null>(null);
  // Queue all coalesced pointer samples during active freehand strokes (Eraser, Brush, Pencil, Smooth)
  // so fast curves never drop intermediate points between animation frames.
  const pendingFreehandQueueRef = useRef<Array<{
    input: CanvasToolPointerInput;
    svg: SVGSVGElement;
    pointerId: number;
  }>>([]);
  const latestPanRef = useRef(pan);
  latestPanRef.current = pan;
  const emitViewportUpdateRef = useRef<(update: { pan?: { x: number; y: number }; zoom?: number }) => void>(() => {});
  const processPointerMoveRef = useRef<(
    input: CanvasToolPointerInput,
    svg: SVGSVGElement,
    pointerId: number,
  ) => void>(() => {});

  const cancelPendingMotionFrames = () => {
    if (typeof cancelAnimationFrame === 'function') {
      if (panRafRef.current !== null) cancelAnimationFrame(panRafRef.current);
      if (wheelPanRafRef.current !== null) cancelAnimationFrame(wheelPanRafRef.current);
      if (pointerMoveRafRef.current !== null) cancelAnimationFrame(pointerMoveRafRef.current);
    }
    panRafRef.current = null;
    pendingPanRef.current = null;
    wheelPanRafRef.current = null;
    pendingWheelDeltaRef.current = { dx: 0, dy: 0 };
    pointerMoveRafRef.current = null;
    pendingPointerMoveRef.current = null;
    pendingFreehandQueueRef.current = [];
  };

  useEffect(() => () => cancelPendingMotionFrames(), []);

  const releaseCapturedPointer = () => {
    const captured = capturedPointerRef.current;
    capturedPointerRef.current = null;
    if (!captured) return;
    try {
      if (captured.svg.hasPointerCapture?.(captured.pointerId)) {
        captured.svg.releasePointerCapture(captured.pointerId);
      }
    } catch {
      // Ignore if pointer already ended or element detached.
    }
  };

  const cloneRigPoseSnapshot = (
    poses: Record<string, BonePose> | undefined,
  ): Record<string, BonePose> => {
    const snapshot: Record<string, BonePose> = {};
    if (!poses) return snapshot;
    for (const [boneId, pose] of Object.entries(poses)) {
      if (pose) snapshot[boneId] = { ...pose };
    }
    return snapshot;
  };

  const rollbackActiveRigDrag = (
    expectedPointerId?: number,
    mismatchContext?: { toolId: CanvasToolId; documentId: string },
  ): boolean => {
    const drag = rigDragRef.current;
    if (!drag) return false;
    if (expectedPointerId !== undefined && drag.pointerId !== expectedPointerId) {
      return false;
    }
    if (
      mismatchContext &&
      drag.toolId === mismatchContext.toolId &&
      drag.documentId === mismatchContext.documentId
    ) {
      return false;
    }
    rigDragRef.current = null;
    setDraftCreateBone(null);
    releaseCapturedPointer();
    if (drag.kind === 'ik-target') {
      const editor = rigEditorRef.current;
      if (editor?.onUpdateLiveRigPose) {
        editor.onUpdateLiveRigPose(drag.rigId, cloneRigPoseSnapshot(drag.basePoses));
      } else if (editor) {
        const rig = editor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          for (const bone of rig.bones) {
            const prevPose = drag.basePoses[bone.id];
            editor.onUpdateLiveBonePose(
              drag.rigId,
              bone.id,
              prevPose ? { ...prevPose } : {},
            );
          }
        }
      }
      editor?.onUpdateIkFeedback?.(null);
    }
    return true;
  };

  const effectiveDocWidth = useMemo(
    () => (workspace === 'main' ? getBreakpointCanvasWidth(document.width, activeBreakpoint) : document.width),
    [workspace, document.width, activeBreakpoint],
  );

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;

    let rafId: number | null = null;
    let disposed = false;

    const commitWidth = () => {
      if (disposed) return;
      const measured = svg.getBoundingClientRect().width;
      if (!Number.isFinite(measured) || measured <= 0) return;
      const rounded = Math.round(measured * 2) / 2;
      setRenderedSvgWidth((prev) => (Math.abs(prev - rounded) >= 0.5 ? rounded : prev));
    };

    const scheduleWidthUpdate = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame !== 'function') {
        commitWidth();
        return;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        commitWidth();
      });
    };

    commitWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => {
        scheduleWidthUpdate();
      });
      observer.observe(svg);
      return () => {
        disposed = true;
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        observer.disconnect();
      };
    }

    window.addEventListener('resize', scheduleWidthUpdate);
    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener('resize', scheduleWidthUpdate);
    };
  }, [effectiveDocWidth, zoom]);

  const rawCanvasUnitsPerPixel = renderedSvgWidth > 10
    ? effectiveDocWidth / renderedSvgWidth
    : 1 / Math.max(0.05, zoom);
  const canvasUnitsPerPixel = Math.min(20, Math.max(0.05, rawCanvasUnitsPerPixel));
  const invZoom = canvasUnitsPerPixel;
  const selectionKey = selectedNodeIds.join(',');

  const updateToolSession = (next: CanvasToolSession | null) => {
    toolSessionRef.current = next;
    if (!next) {
      lastActivePointerInputRef.current = null;
      releaseCapturedPointer();
    }
    setToolSession(next);
  };

  useLayoutEffect(() => {
    const docChanged = prevDocumentIdRef.current !== document.id;
    prevDocumentIdRef.current = document.id;
    rollbackActiveRigDrag(undefined, { toolId, documentId: document.id });
    if (!rigDragRef.current) {
      releaseCapturedPointer();
      updateToolSession(null);
    }
    lastActivePointerInputRef.current = null;
    panRef.current = null;
    setIsPanning(false);
    previewRef.current = null;
    setPreviewNodes(null);
    setPreviewCreateNodes(null);
    setGuides([]);
    setActiveAnchor(null);
    setHoverPoint(null);
    setHoverNodeId(null);
    if (docChanged) {
      pendingInlineEditRef.current = null;
      setInlineTextEdit(null);
    } else if (pendingInlineEditRef.current) {
      pendingInlineEditRef.current = null;
    } else {
      setInlineTextEdit(null);
    }
  }, [toolId, document.id]);

  useEffect(() => {
    if (toolId === 'brush' || toolId === 'eraser' || toolId === 'paint-bucket') {
      void preloadVectorDrawingEngine();
    }
  }, [toolId]);

  useLayoutEffect(() => {
    if (!rigEditor?.active) {
      rollbackActiveRigDrag();
    }
  }, [rigEditor?.active]);

  useLayoutEffect(() => () => {
    rollbackActiveRigDrag();
  }, []);

  useEffect(() => {
    setCustomPivot(null);
    setActiveAnchor(null);
    setHoveredAutoLayoutHandle(null);
  }, [selectionKey, document.id]);

  const syncActiveSessionModifiersRef = useRef<(event: KeyboardEvent) => void>(() => {});

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    const isInteractiveTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      return target.isContentEditable || target.matches('input, textarea, select, button, a, [role="button"]');
    };

    const isModifierKey = (key: string): boolean =>
      key === 'Shift' || key === 'Alt' || key === 'Control' || key === 'Meta';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(true);
      if (event.key === 'Shift') setShiftHeld(true);
      if (event.code === 'Space' && !toolSessionRef.current && !isInteractiveTarget(event.target)) {
        setSpaceHeld(true);
        event.preventDefault();
      }
      if (isModifierKey(event.key) && toolSessionRef.current) {
        syncActiveSessionModifiersRef.current(event);
      }
    };
    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltHeld(false);
      if (event.key === 'Shift') setShiftHeld(false);
      if (event.code === 'Space') setSpaceHeld(false);
      if (isModifierKey(event.key) && toolSessionRef.current) {
        syncActiveSessionModifiersRef.current(event);
      }
    };
    const handleWindowBlur = () => {
      setSpaceHeld(false);
      setAltHeld(false);
      setShiftHeld(false);
      panRef.current = null;
      motionPathDragRef.current = null;
      lastActivePointerInputRef.current = null;
      rollbackActiveRigDrag();
      releaseCapturedPointer();
      updateToolSession(null);
      previewRef.current = null;
      setPreviewNodes(null);
      setPreviewCreateNodes(null);
      setGuides([]);
      setIsPanning(false);
    };

    window.addEventListener('keydown', handleKeyDown, { signal });
    window.addEventListener('keyup', handleKeyUp, { signal });
    window.addEventListener('blur', handleWindowBlur, { signal });
    return () => controller.abort();
  }, []);

  const updatePreview = (nodes: DesignNode[] | null) => {
    previewRef.current = nodes;
    setPreviewNodes(nodes);
  };

  const [assetCacheRevision, setAssetCacheRevision] = useState(() => getAssetCacheRevision());

  useEffect(() => subscribeAssetCacheUpdates(() => {
    setAssetCacheRevision(getAssetCacheRevision());
  }), []);

  const prevLayoutCacheRef = useRef<{
    rawNodes: readonly DesignNode[];
    resolvedNodes: DesignNode[];
    breakpoint: BreakpointId;
    tokens: DesignTokenCollection | undefined;
    canvasWidth: number;
  } | null>(null);

  const resolvedLayoutNodes = useMemo(() => {
    const prev = prevLayoutCacheRef.current;
    if (
      prev &&
      prev.breakpoint === activeBreakpoint &&
      prev.tokens === designTokens &&
      prev.canvasWidth === effectiveDocWidth
    ) {
      const styleOnlyIndices = findVisualStyleOnlyChangedIndices(prev.rawNodes, document.nodes);
      if (styleOnlyIndices !== null) {
        if (styleOnlyIndices.length === 0) {
          prev.rawNodes = document.nodes;
          return prev.resolvedNodes;
        }
        // Visual-style-only update: skip O(N) Auto-Layout solver and preserve layout-computed geometry.
        const patched = prev.resolvedNodes.slice();
        for (let i = 0; i < styleOnlyIndices.length; i += 1) {
          const idx = styleOnlyIndices[i];
          const nextRaw = document.nodes[idx];
          const prevRes = prev.resolvedNodes[idx];
          if (
            prevRes.x === nextRaw.x &&
            prevRes.y === nextRaw.y &&
            prevRes.width === nextRaw.width &&
            prevRes.height === nextRaw.height
          ) {
            patched[idx] = nextRaw;
          } else {
            patched[idx] = {
              ...nextRaw,
              x: prevRes.x,
              y: prevRes.y,
              width: prevRes.width,
              height: prevRes.height,
            };
          }
        }
        prevLayoutCacheRef.current = {
          rawNodes: document.nodes,
          resolvedNodes: patched,
          breakpoint: activeBreakpoint,
          tokens: designTokens,
          canvasWidth: effectiveDocWidth,
        };
        return patched;
      }
    }

    const computed = computeAutoLayoutNodes(document.nodes, {
      breakpoint: activeBreakpoint,
      tokens: designTokens,
      canvasWidth: effectiveDocWidth,
    });
    prevLayoutCacheRef.current = {
      rawNodes: document.nodes,
      resolvedNodes: computed,
      breakpoint: activeBreakpoint,
      tokens: designTokens,
      canvasWidth: effectiveDocWidth,
    };
    return computed;
  }, [document.nodes, activeBreakpoint, designTokens, effectiveDocWidth]);

  // Static scene structures depend ONLY on committed layout nodes (not active drag preview),
  // so 1,500+ idle nodes keep stable references and skip reconciliation during drags.
  const staticCanvasNodes = useMemo(
    () =>
      applyPrototypeOverridesToNodes(
        resolvedLayoutNodes.filter((node) => node.onCanvas !== false),
        nodeOverrides,
      ),
    [resolvedLayoutNodes, nodeOverrides],
  );

  const prevStaticSceneRef = useRef<{
    canvasNodes: readonly DesignNode[];
    data: {
      nodeById: Map<string, DesignNode>;
      layerStates: ReturnType<typeof getEffectiveLayerStates>;
      clipMaskMap: Map<string, string[]>;
      frameClipMap: Map<string, string[]>;
      clipMaskBaseIds: Set<string>;
      visibleRenderNodes: DesignNode[];
      selectableNodes: DesignNode[];
      spatialIndex: ReturnType<typeof buildSpatialIndexForNodes>;
    };
  } | null>(null);

  const staticSceneData = useMemo(() => {
    const prev = prevStaticSceneRef.current;
    if (prev) {
      const styleOnlyIndices = findVisualStyleOnlyChangedIndices(prev.canvasNodes, staticCanvasNodes);
      if (styleOnlyIndices !== null) {
        if (styleOnlyIndices.length === 0) {
          return prev.data;
        }
        // Visual-style-only update: geometry, visibility, lock, hierarchy, clip masks,
        // frame clips, render order, and spatial index bounds are all 100% unchanged!
        const nextById = new Map(prev.data.nodeById);
        const changedById = new Map<string, DesignNode>();
        for (let i = 0; i < styleOnlyIndices.length; i += 1) {
          const updatedNode = staticCanvasNodes[styleOnlyIndices[i]];
          nextById.set(updatedNode.id, updatedNode);
          changedById.set(updatedNode.id, updatedNode);
        }
        const nextRenderNodes = prev.data.visibleRenderNodes.slice();
        for (let i = 0; i < nextRenderNodes.length; i += 1) {
          const replacement = changedById.get(nextRenderNodes[i].id);
          if (replacement) nextRenderNodes[i] = replacement;
        }
        const nextSelectable = prev.data.selectableNodes.slice();
        for (let i = 0; i < nextSelectable.length; i += 1) {
          const replacement = changedById.get(nextSelectable[i].id);
          if (replacement) nextSelectable[i] = replacement;
        }
        const nextData = {
          nodeById: nextById,
          layerStates: prev.data.layerStates,
          clipMaskMap: prev.data.clipMaskMap,
          frameClipMap: prev.data.frameClipMap,
          clipMaskBaseIds: prev.data.clipMaskBaseIds,
          visibleRenderNodes: nextRenderNodes,
          selectableNodes: nextSelectable,
          spatialIndex: prev.data.spatialIndex,
        };
        prevStaticSceneRef.current = { canvasNodes: staticCanvasNodes, data: nextData };
        return nextData;
      }
    }

    const byId = new Map(staticCanvasNodes.map((node) => [node.id, node]));
    const states = getEffectiveLayerStates(staticCanvasNodes);
    const masks = buildLayerClipMaskMap(staticCanvasNodes, byId);
    const frameClips = buildFrameClipAncestorMap(staticCanvasNodes, byId);
    const clipMaskBaseIds = new Set<string>();
    for (const baseIds of masks.values()) {
      for (const baseId of baseIds) clipMaskBaseIds.add(baseId);
    }
    const renderNodes = getLayerRenderOrder(staticCanvasNodes).filter((node) => {
      const state = states.get(node.id);
      if (!state?.visible) return false;
      const baseIds = masks.get(node.id) ?? [];
      return baseIds.every((baseId) => states.get(baseId)?.visible);
    });
    const selectable = staticCanvasNodes.filter((node) => {
      const effective = states.get(node.id);
      return effective?.visible && !effective.locked;
    });
    const nextData = {
      nodeById: byId,
      layerStates: states,
      clipMaskMap: masks,
      frameClipMap: frameClips,
      clipMaskBaseIds,
      visibleRenderNodes: renderNodes,
      selectableNodes: selectable,
      spatialIndex: buildSpatialIndexForNodes(renderNodes),
    };
    prevStaticSceneRef.current = { canvasNodes: staticCanvasNodes, data: nextData };
    return nextData;
  }, [staticCanvasNodes]);

  // Isolate dragged preview nodes onto the active overlay whenever they are not
  // acting as clip-mask bases or clipping frames for non-dragged children.
  const canIsolatePreviewNodes = useMemo(() => {
    if (!previewNodes || previewNodes.length === 0) return false;
    const previewIds = new Set(previewNodes.map((node) => node.id));
    for (const node of previewNodes) {
      if (staticSceneData.clipMaskBaseIds.has(node.id)) return false;
      if (doesNodeClipChildren(node)) return false;
    }
    for (const node of staticCanvasNodes) {
      if (!previewIds.has(node.id) && node.parentId && previewIds.has(node.parentId)) {
        return false;
      }
    }
    return true;
  }, [previewNodes, staticSceneData.clipMaskBaseIds, staticCanvasNodes]);

  // Key-stabilized Set so CanvasSceneLayer receives the exact same Set reference on frames 2..N of a drag.
  const isolatedPreviewKey = canIsolatePreviewNodes && previewNodes
    ? previewNodes.map((node) => node.id).join(',')
    : '';
  const isolatedPreviewIdSet = useMemo<ReadonlySet<string> | null>(
    () => (isolatedPreviewKey ? new Set(isolatedPreviewKey.split(',')) : null),
    [isolatedPreviewKey],
  );
  const isolatedPreviewNodes = canIsolatePreviewNodes ? previewNodes : null;

  const displayedNodes = useMemo(() => {
    if (!previewNodes || previewNodes.length === 0) return resolvedLayoutNodes;
    const previewById = new Map(previewNodes.map((node) => [node.id, node]));
    return resolvedLayoutNodes.map((node) => previewById.get(node.id) ?? node);
  }, [resolvedLayoutNodes, previewNodes]);

  const canvasNodes = useMemo(
    () =>
      previewNodes && previewNodes.length > 0
        ? applyPrototypeOverridesToNodes(
            displayedNodes.filter((node) => node.onCanvas !== false),
            nodeOverrides,
          )
        : staticCanvasNodes,
    [displayedNodes, nodeOverrides, previewNodes, staticCanvasNodes],
  );

  // When drag preview is isolated, reuse static scene maps and spatial index directly
  // instead of rebuilding the entire scene graph at 60–120Hz, while keeping nodeById
  // synchronized with live preview coordinates for selection bounds and handles.
  const {
    nodeById,
    layerStates,
    clipMaskMap,
    frameClipMap,
    visibleRenderNodes,
    selectableNodes,
    spatialIndex,
  } = useMemo(() => {
    if (!previewNodes || previewNodes.length === 0) {
      return {
        nodeById: staticSceneData.nodeById,
        layerStates: staticSceneData.layerStates,
        clipMaskMap: staticSceneData.clipMaskMap,
        frameClipMap: staticSceneData.frameClipMap,
        visibleRenderNodes: staticSceneData.visibleRenderNodes,
        selectableNodes: staticSceneData.selectableNodes,
        spatialIndex: staticSceneData.spatialIndex,
      };
    }
    if (canIsolatePreviewNodes) {
      const byId = new Map(staticSceneData.nodeById);
      for (let i = 0; i < previewNodes.length; i += 1) {
        const preview = previewNodes[i];
        if (preview.onCanvas !== false) {
          byId.set(preview.id, preview);
        }
      }
      return {
        nodeById: byId,
        layerStates: staticSceneData.layerStates,
        clipMaskMap: staticSceneData.clipMaskMap,
        frameClipMap: staticSceneData.frameClipMap,
        visibleRenderNodes: staticSceneData.visibleRenderNodes,
        selectableNodes: staticSceneData.selectableNodes,
        spatialIndex: staticSceneData.spatialIndex,
      };
    }
    const byId = new Map(canvasNodes.map((node) => [node.id, node]));
    const states = getEffectiveLayerStates(canvasNodes);
    const masks = buildLayerClipMaskMap(canvasNodes, byId);
    const frameClips = buildFrameClipAncestorMap(canvasNodes, byId);
    const renderNodes = getLayerRenderOrder(canvasNodes).filter((node) => {
      const state = states.get(node.id);
      if (!state?.visible) return false;
      const baseIds = masks.get(node.id) ?? [];
      return baseIds.every((baseId) => states.get(baseId)?.visible);
    });
    const selectable = canvasNodes.filter((node) => {
      const effective = states.get(node.id);
      return effective?.visible && !effective.locked;
    });
    return {
      nodeById: byId,
      layerStates: states,
      clipMaskMap: masks,
      frameClipMap: frameClips,
      visibleRenderNodes: renderNodes,
      selectableNodes: selectable,
      spatialIndex: buildSpatialIndexForNodes(renderNodes),
    };
  }, [canIsolatePreviewNodes, canvasNodes, previewNodes, staticSceneData]);

  const sceneCanvasNodes = canIsolatePreviewNodes ? staticCanvasNodes : canvasNodes;
  const sceneNodeById = canIsolatePreviewNodes ? staticSceneData.nodeById : nodeById;
  const sceneClipMaskMap = canIsolatePreviewNodes ? staticSceneData.clipMaskMap : clipMaskMap;
  const sceneFrameClipMap = canIsolatePreviewNodes ? staticSceneData.frameClipMap : frameClipMap;
  const sceneVisibleRenderNodes = canIsolatePreviewNodes ? staticSceneData.visibleRenderNodes : visibleRenderNodes;
  const sceneSpatialIndex = canIsolatePreviewNodes ? staticSceneData.spatialIndex : spatialIndex;

  const visibleArtboardRect = useMemo(
    () =>
      computeVisibleArtboardRect(
        scrollAreaRef.current,
        svgRef.current,
        effectiveDocWidth,
        document.height,
      ),
    [effectiveDocWidth, document.height, zoom, pan.x, pan.y, renderedSvgWidth],
  );

  const culledRenderNodes = useMemo(
    () =>
      cullVisibleRenderNodes(
        sceneVisibleRenderNodes,
        sceneSpatialIndex,
        visibleArtboardRect,
        selectedNodeIds,
        sceneNodeById,
      ),
    [
      sceneVisibleRenderNodes,
      sceneSpatialIndex,
      visibleArtboardRect,
      selectedNodeIds,
      sceneNodeById,
    ],
  );

  const hasAnimatedComponentInstance = useMemo(
    () =>
      sceneCanvasNodes.some((node) => {
        if (node.type !== 'component-instance') return false;
        const master = components.find((component) => component.id === node.componentId);
        const hasPlayingAnim =
          animationTimeMs !== undefined &&
          Boolean(master?.animations?.some((clip) => clip.tracks.length > 0));
        const hasRigs = Boolean(master?.document.rigs && master.document.rigs.length > 0);
        return hasPlayingAnim || hasRigs;
      }),
    [animationTimeMs, sceneCanvasNodes, components],
  );

  const hasRuntimeOverrides = useMemo(
    () => hasActiveNodeOverrides(nodeOverrides),
    [nodeOverrides],
  );

  const gpuHybridActive =
    !hasAnimatedComponentInstance &&
    !hasRuntimeOverrides &&
    (rendererMode === 'gpu-hybrid' ||
      (rendererMode === 'auto' && sceneCanvasNodes.length >= GPU_HYBRID_AUTO_THRESHOLD));

  useEffect(() => {
    if (!gpuHybridActive) {
      onGpuMetrics?.(null);
    }
  }, [gpuHybridActive, onGpuMetrics]);

  const gpuViewportRect = useMemo(
    () =>
      visibleArtboardRect
        ? {
            x: visibleArtboardRect.minX,
            y: visibleArtboardRect.minY,
            width: Math.max(1, visibleArtboardRect.maxX - visibleArtboardRect.minX),
            height: Math.max(1, visibleArtboardRect.maxY - visibleArtboardRect.minY),
          }
        : null,
    [visibleArtboardRect],
  );

  const componentById = useMemo(
    () => new Map(components.map((component) => [component.id, component])),
    [components],
  );

  const maskPrefix = useMemo(
    () => `folio-mask-${sanitizeMaskIdSegment(document.id)}`,
    [document.id],
  );

  const { selectedNodes, selectionBounds } = useMemo(() => {
    const selectedSet = new Set(selectedNodeIds);
    const activeSelection = canvasNodes.filter((node) => {
      if (!selectedSet.has(node.id)) return false;
      const effective = layerStates.get(node.id);
      return effective?.visible && !effective.locked;
    });
    const boundsNodes = activeSelection.flatMap((node) => {
      if (node.type !== 'group') return [node];
      const descendants = expandSelectedLayerIds(canvasNodes, [node.id])
        .filter((id) => id !== node.id)
        .map((id) => nodeById.get(id))
        .filter((child): child is DesignNode => Boolean(child && layerStates.get(child.id)?.visible));
      return descendants.length > 0 ? descendants : [node];
    });
    return {
      selectedNodes: activeSelection,
      selectionBounds: getBounds(boundsNodes),
    };
  }, [canvasNodes, layerStates, nodeById, selectedNodeIds]);

  const selectedPathNodes = useMemo(
    () => selectedNodes.filter((node): node is PathNode => node.type === 'path'),
    [selectedNodes],
  );

  const shapeBuilderHoverArrangement = useMemo(() => {
    if (toolId !== 'shape-builder') return null;
    const { candidates, arrangement } = decomposeNodesForShapeBuilder(selectedNodes);
    return candidates.length >= 2 && arrangement.faces.length > 0 ? arrangement : null;
  }, [toolId, selectedNodes]);

  const inlineEditNode = useMemo(() => {
    if (!inlineTextEdit) return null;
    const node = nodeById.get(inlineTextEdit.nodeId);
    return node?.type === 'text' ? (node as TextNode) : null;
  }, [inlineTextEdit, nodeById]);

  useEffect(() => {
    if (inlineEditNode && inlineTextInputRef.current) {
      inlineTextInputRef.current.focus();
      inlineTextInputRef.current.select();
    }
  }, [inlineEditNode?.id]);

  const needsHoverTracking =
    toolId === 'eyedropper' ||
    toolId === 'anchor-point' ||
    toolId === 'scissors' ||
    toolId === 'smooth' ||
    toolId === 'brush' ||
    toolId === 'eraser' ||
    toolId === 'paint-bucket' ||
    (toolId === 'shape-builder' && Boolean(shapeBuilderHoverArrangement)) ||
    (altHeld && Boolean(selectionBounds) && (toolId === 'select' || toolId === 'direct-selection'));

  useEffect(() => {
    if (needsHoverTracking) {
      setHoverPoint(lastPointerRef.current.point);
      setHoverNodeId(lastPointerRef.current.nodeId);
    } else {
      setHoverPoint((prev) => (prev === null ? prev : null));
      setHoverNodeId((prev) => (prev === null ? prev : null));
    }
  }, [needsHoverTracking]);

  const canResize = selectedNodes.length > 0;
  const activeTool = getStudioTool(toolId);

  const createToolContext = (): CanvasToolContext => ({
    document,
    canvasNodes,
    selectableNodes,
    otherNodes: selectableNodes,
    selectedNodeIds,
    selectedNodes,
    selectionBounds,
    zoom,
    canvasUnitsPerPixel,
    effectiveDocWidth,
    spatialIndex: staticSceneData.spatialIndex,
    staticNodeById: staticSceneData.nodeById,
    layerStates: staticSceneData.layerStates,
    pan,
    viewportWidth: scrollAreaRef.current?.clientWidth ?? effectiveDocWidth,
    session: toolSessionRef.current,
    toolOptions,
    workspace,
    designTokens,
    customPivot,
    activeAnchor,
  });

  const capturePointer = (svg: SVGSVGElement, pointerId: number) => {
    try {
      svg.setPointerCapture(pointerId);
      capturedPointerRef.current = { svg, pointerId };
    } catch {
      // Pointer capture can fail when the browser cancels the initiating pointer.
    }
  };

  const canEditInlineText = Boolean(onToolOperationBatch || onToolOperation || onInlineTextCommit);

  const dispatchValidatedOperation = (validated: ValidatedToolOperation) => {
    if (onToolOperation) {
      onToolOperation(validated);
      return;
    }
    const payload = validated.payload;
    switch (payload.kind) {
      case 'create-nodes':
        onCreateNodes?.([...payload.nodes]);
        return;
      case 'transform-nodes':
        onTransformCommit?.([...payload.nodes]);
        return;
      case 'replace-node-with-nodes':
        onReplaceNodeWithNodes?.(payload.nodeId, [...payload.nodes]);
        return;
      case 'replace-nodes':
        onReplaceNodes?.([...payload.removeIds], [...payload.insertNodes]);
        return;
      case 'sample-color':
        onSampledColor?.(payload.color, payload.sourceName, payload.target);
        return;
      case 'commit-inline-text':
        onInlineTextCommit?.(payload.nodeId, payload.text);
        return;
      case 'move-layer':
        onMoveLayer?.(payload.nodeId, payload.targetId, payload.position);
        return;
      case 'select-nodes':
        onSelectionChange?.([...payload.nodeIds]);
        return;
      case 'viewport-update':
        if (payload.pan !== undefined) onPanChange?.({ x: payload.pan.x, y: payload.pan.y });
        if (payload.zoom !== undefined) onZoomChange?.(payload.zoom);
        return;
      case 'switch-tool':
        onToolChange?.(payload.nextToolId);
        return;
      case 'notify':
        onToolNotice?.(payload.message);
        return;
    }
  };

  const dispatchValidatedOperationBatch = (validatedOps: readonly ValidatedToolOperation[]): boolean => {
    if (validatedOps.length === 0) return false;
    if (onToolOperationBatch) {
      const reports = onToolOperationBatch(validatedOps);
      if (Array.isArray(reports) && reports.some((report) => report.status === 'rejected')) {
        return false;
      }
      return true;
    }
    for (const validatedOp of validatedOps) {
      dispatchValidatedOperation(validatedOp);
    }
    return true;
  };

  const evaluateAndDispatchOperation = (operation: ToolOperation) => {
    const result = evaluateToolOperation(operation, {
      document,
      selectedNodeIds,
      effectiveLayerStates: layerStates,
    });
    if (result.status === 'ready') {
      dispatchValidatedOperation(result.operation);
    }
  };

  const emitViewportUpdate = (update: { pan?: { x: number; y: number }; zoom?: number }) => {
    evaluateAndDispatchOperation(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'viewport-update',
          ...(update.pan !== undefined ? { pan: update.pan } : {}),
          ...(update.zoom !== undefined ? { zoom: update.zoom } : {}),
        },
        { atomicHistoryStep: false },
      ),
    );
  };
  emitViewportUpdateRef.current = emitViewportUpdate;

  const flushPendingPan = () => {
    if (panRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    const nextPan = pendingPanRef.current;
    pendingPanRef.current = null;
    if (nextPan) {
      emitViewportUpdateRef.current({ pan: nextPan });
    }
  };

  const schedulePanUpdate = (nextPan: { x: number; y: number }) => {
    if (typeof requestAnimationFrame !== 'function') {
      emitViewportUpdate({ pan: nextPan });
      return;
    }
    pendingPanRef.current = nextPan;
    if (panRafRef.current !== null) return;
    panRafRef.current = requestAnimationFrame(() => {
      panRafRef.current = null;
      const queued = pendingPanRef.current;
      pendingPanRef.current = null;
      if (queued) emitViewportUpdateRef.current({ pan: queued });
    });
  };

  const scheduleWheelPanDelta = (dx: number, dy: number) => {
    if (typeof requestAnimationFrame !== 'function') {
      emitViewportUpdate({ pan: { x: latestPanRef.current.x - dx, y: latestPanRef.current.y - dy } });
      return;
    }
    pendingWheelDeltaRef.current.dx += dx;
    pendingWheelDeltaRef.current.dy += dy;
    if (wheelPanRafRef.current !== null) return;
    wheelPanRafRef.current = requestAnimationFrame(() => {
      wheelPanRafRef.current = null;
      const { dx: accumX, dy: accumY } = pendingWheelDeltaRef.current;
      pendingWheelDeltaRef.current = { dx: 0, dy: 0 };
      if (accumX !== 0 || accumY !== 0) {
        emitViewportUpdateRef.current({
          pan: {
            x: latestPanRef.current.x - accumX,
            y: latestPanRef.current.y - accumY,
          },
        });
      }
    });
  };

  const commitInlineText = () => {
    if (!inlineTextEdit) return;
    const trimmed = inlineTextEdit.draft;
    const nodeId = inlineTextEdit.nodeId;
    setInlineTextEdit(null);
    evaluateAndDispatchOperation(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'commit-inline-text',
          nodeId,
          text: trimmed.length > 0 ? trimmed : 'Text',
        },
        { description: 'Edit text on canvas' },
      ),
    );
  };

  const handleWheel = (event: JSX.TargetedWheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? event.currentTarget.clientHeight : 1;
    const deltaX = event.deltaX * unit * 0.55;
    const deltaY = event.deltaY * unit * 0.55;

    if (event.ctrlKey || event.metaKey) {
      const direction = deltaY > 0 ? -1 : 1;
      const nextZoom = Math.min(8, Math.max(0.15, Number((zoom * (direction > 0 ? 1.1 : 1 / 1.1)).toFixed(3))));
      if (nextZoom === zoom) return;

      const rect = event.currentTarget.getBoundingClientRect();
      const pointerX = event.clientX - rect.left - rect.width / 2;
      const pointerY = event.clientY - rect.top - rect.height / 2;
      const ratio = nextZoom / zoom;
      emitViewportUpdate({
        pan: {
          x: pointerX - (pointerX - pan.x) * ratio,
          y: pointerY - (pointerY - pan.y) * ratio,
        },
        zoom: nextZoom,
      });
      return;
    }

    if (event.shiftKey) {
      const delta = deltaX !== 0 ? deltaX : deltaY;
      scheduleWheelPanDelta(delta, 0);
      return;
    }

    scheduleWheelPanDelta(0, deltaY);
  };

  const handlePanPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    if (event.button === 1 && event.ctrlKey && event.shiftKey) {
      event.preventDefault();
      panRef.current = null;
      setIsPanning(false);
      emitViewportUpdate({ pan: { x: 0, y: 0 }, zoom: 1 });
      return;
    }

    const isMiddleDrag = event.button === 1;
    const isSpaceDrag = event.button === 0 && spaceHeld && !toolSessionRef.current;
    if (!isMiddleDrag && !isSpaceDrag) return;

    event.preventDefault();
    panRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPan: pan,
    };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture may fail if the browser cancels the initiating pointer.
    }
    setIsPanning(true);
  };

  const handlePanPointerMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;

    schedulePanUpdate({
      x: session.startPan.x + event.clientX - session.startClientX,
      y: session.startPan.y + event.clientY - session.startClientY,
    });
    event.preventDefault();
  };

  const finishPan = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    flushPendingPan();
    panRef.current = null;
    setIsPanning(false);
    event.preventDefault();
  };

  const cancelPan = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const session = panRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (panRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = null;
    }
    pendingPanRef.current = null;
    emitViewportUpdate({ pan: session.startPan });
    panRef.current = null;
    setIsPanning(false);
    event.preventDefault();
  };

  const handleLayerDragOver = (event: JSX.TargetedDragEvent<HTMLDivElement>) => {
    const types = event.dataTransfer ? Array.from(event.dataTransfer.types) : [];
    if (types.includes('application/x-folio-layer-ids')) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      return;
    }
    if (onDropImageFiles && types.includes('Files')) {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      if (!isImageFileDragOver) setIsImageFileDragOver(true);
    }
  };

  const handleLayerDragLeave = (event: JSX.TargetedDragEvent<HTMLDivElement>) => {
    if (!isImageFileDragOver) return;
    const related = event.relatedTarget as Node | null;
    if (!related || !event.currentTarget.contains(related)) {
      setIsImageFileDragOver(false);
    }
  };

  const handleLayerDrop = (event: JSX.TargetedDragEvent<HTMLDivElement>) => {
    setIsImageFileDragOver(false);
    const payload = event.dataTransfer?.getData('application/x-folio-layer-ids');
    if (payload) {
      event.preventDefault();
      try {
        const parsed: unknown = JSON.parse(payload);
        if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === 'string')) return;
        onLayerDrop(parsed);
      } catch {
        // Ignore malformed drag payloads instead of creating or moving arbitrary nodes.
      }
      return;
    }

    if (onDropImageFiles && event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
      const files = Array.from(event.dataTransfer.files);
      event.preventDefault();
      let canvasX = effectiveDocWidth * 0.5;
      let canvasY = document.height * 0.5;
      const svg = svgRef.current;
      if (svg) {
        const rect = svg.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          canvasX = ((event.clientX - rect.left) / rect.width) * effectiveDocWidth;
          canvasY = ((event.clientY - rect.top) / rect.height) * document.height;
        }
      }
      onDropImageFiles(files, { x: canvasX, y: canvasY });
    }
  };

  const resolveShapeAwareHitNodeId = (point: { x: number; y: number }): string | null => {
    const tol = 4 * invZoom;
    const spatialHits = spatialIndex.queryPoint(point.x, point.y, Math.max(8, tol * 2));
    if (spatialHits.length === 0) return null;
    const candidateIds = new Set(spatialHits);
    return hitTestNodesAtPoint(visibleRenderNodes, point, layerStates, {
      strokeTolerance: tol,
      candidateIds,
    });
  };

  const createPointerInput = (event: JSX.TargetedPointerEvent<SVGSVGElement>): CanvasToolPointerInput => {
    const raw = buildCanvasPointerInput(event, scrollAreaRef.current);
    // Freehand drawing/erasing doesn't need expensive per-move shape hit-testing while dragging
    if (toolSessionRef.current?.kind === 'freehand') {
      return raw;
    }
    if (
      raw.resizeHandle === null &&
      !raw.rotateHandle &&
      !raw.smartHandleHit &&
      !raw.anchorHit
    ) {
      const svgRect = event.currentTarget.getBoundingClientRect();
      const hasMeasuredViewport = svgRect.width > 1 && svgRect.height > 1;
      if (hasMeasuredViewport || gpuHybridActive) {
        const shapeHitId = resolveShapeAwareHitNodeId(raw.point);
        return { ...raw, targetNodeId: shapeHitId };
      }
    }
    return raw;
  };

  const handleCanvasContextMenu = (event: JSX.TargetedMouseEvent<SVGSVGElement>) => {
    if (!contextMenuActions) return;
    event.preventDefault();
    event.stopPropagation();
    const point = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
    const hitId = resolveShapeAwareHitNodeId(point);
    const insideSelectionBounds = Boolean(
      selectionBounds &&
      selectedNodeIds.length > 0 &&
      point.x >= selectionBounds.x &&
      point.x <= selectionBounds.x + selectionBounds.width &&
      point.y >= selectionBounds.y &&
      point.y <= selectionBounds.y + selectionBounds.height,
    );
    if (hitId && !selectedNodeIds.includes(hitId)) {
      evaluateAndDispatchOperation(
        createToolOperation(
          toolId,
          workspace,
          { kind: 'select-nodes', nodeIds: [hitId] },
          { description: 'Select layer for context menu', atomicHistoryStep: false },
        ),
      );
    }
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      hasObjectContext: Boolean(hitId) || insideSelectionBounds,
    });
  };

  const handlePasteboardContextMenu = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    if (!contextMenuActions) return;
    event.preventDefault();
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      hasObjectContext: false,
    });
  };

  const applyToolTransition = (
    transition: CanvasToolTransition,
    svg?: SVGSVGElement,
    pointerId?: number,
    sourceEvent?: { preventDefault(): void },
  ) => {
    if ('session' in transition) updateToolSession(transition.session ?? null);
    if ('previewNodes' in transition) updatePreview(transition.previewNodes ?? null);
    if ('previewCreateNodes' in transition) setPreviewCreateNodes(transition.previewCreateNodes ?? null);
    if ('customPivot' in transition) setCustomPivot(transition.customPivot ?? null);
    if ('activeAnchor' in transition) setActiveAnchor(transition.activeAnchor ?? null);
    if (transition.guides) {
      const nextGuides = transition.guides;
      setGuides((prev) => (areSnapGuidesEqual(prev, nextGuides) ? prev : nextGuides));
    }
    if (transition.capturePointer && svg && pointerId !== undefined) capturePointer(svg, pointerId);
    if (transition.preventDefault) sourceEvent?.preventDefault();

    const operations = extractToolOperationsFromTransition(toolId, workspace, transition);
    if (operations.length > 0) {
      const evaluated = evaluateToolOperationBatch(operations, {
        document,
        selectedNodeIds,
        effectiveLayerStates: layerStates,
      });
      if (evaluated.aborted || evaluated.rejected.length > 0 || evaluated.ready.length === 0) {
        return;
      }
      const committed = dispatchValidatedOperationBatch(evaluated.ready);
      if (committed && canEditInlineText) {
        for (const validatedOp of evaluated.ready) {
          const validatedPayload = validatedOp.payload;
          if (validatedPayload.kind === 'create-nodes' && validatedPayload.openInlineTextForNodeId) {
            const createdText = validatedPayload.nodes.find(
              (n): n is TextNode => n.id === validatedPayload.openInlineTextForNodeId && n.type === 'text',
            );
            if (createdText) {
              const nextEdit = { nodeId: createdText.id, draft: createdText.text };
              pendingInlineEditRef.current = nextEdit;
              setInlineTextEdit(nextEdit);
            }
          }
        }
      }
    }
  };

  const handlePointerDown = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (spaceHeld && !toolSessionRef.current) return;
    if ((event.target as Element)?.closest('.canvas-inline-text-editor')) return;
    if (inlineTextEdit) commitInlineText();

    // Direct Shape Morph start-vertex picker on Canvas (#1..#N badges)
    if (event.button === 0 && onPickMorphStartVertex && showMorphCorrespondence) {
      const targetEl = event.target as Element | null;
      const vertexPickEl = targetEl?.closest('[data-morph-vertex-pick]');
      if (vertexPickEl) {
        const nodeId = vertexPickEl.getAttribute('data-morph-node-id');
        const shiftDelta = Number(vertexPickEl.getAttribute('data-morph-vertex-shift'));
        const vertexCount = Number(vertexPickEl.getAttribute('data-morph-vertex-count'));
        if (nodeId && Number.isInteger(shiftDelta) && Number.isInteger(vertexCount) && vertexCount > 0) {
          onPickMorphStartVertex(nodeId, shiftDelta, vertexCount);
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
    }

    // Direct Motion Path editing (works live even during Motion playback/scrubbing)
    if (event.button === 0 && onUpdateMotionPath && motionPaths && motionPaths.length > 0) {
      const targetEl = event.target as Element | null;
      const anchorEl = targetEl?.closest('[data-motion-path-anchor]');
      const handleEl = targetEl?.closest('[data-motion-path-handle]');
      const curveEl = targetEl?.closest('[data-motion-path-curve]');

      if (anchorEl) {
        const nodeId = anchorEl.getAttribute('data-motion-path-node-id');
        const pointIndex = Number(anchorEl.getAttribute('data-motion-path-point-index'));
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (binding && Number.isInteger(pointIndex) && pointIndex >= 0 && pointIndex < binding.points.length) {
          onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex });
          motionPathDragRef.current = {
            kind: 'anchor',
            nodeId: binding.targetNodeId,
            pointIndex,
            binding,
            coalesceKey: `motion-path-anchor:${binding.id}:${Date.now()}`,
            pointerId: event.pointerId,
          };
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
            capturedPointerRef.current = { svg: event.currentTarget, pointerId: event.pointerId };
          } catch {
            // Pointer capture optional in headless environments.
          }
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      if (handleEl) {
        const nodeId = handleEl.getAttribute('data-motion-path-node-id');
        const handleType = handleEl.getAttribute('data-motion-path-handle');
        const pointIndex = Number(handleEl.getAttribute('data-motion-path-point-index'));
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (
          binding &&
          (handleType === 'in' || handleType === 'out') &&
          Number.isInteger(pointIndex) &&
          pointIndex >= 0 &&
          pointIndex < binding.points.length
        ) {
          onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex });
          motionPathDragRef.current = {
            kind: handleType === 'in' ? 'handle-in' : 'handle-out',
            nodeId: binding.targetNodeId,
            pointIndex,
            binding,
            coalesceKey: `motion-path-handle:${binding.id}:${Date.now()}`,
            pointerId: event.pointerId,
          };
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
            capturedPointerRef.current = { svg: event.currentTarget, pointerId: event.pointerId };
          } catch {
            // Pointer capture optional in headless environments.
          }
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }

      if (curveEl && event.altKey) {
        const nodeId = curveEl.getAttribute('data-motion-path-node-id');
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (binding) {
          const canvasPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
          const proj = projectPointOntoMotionPath(binding, canvasPt);
          if (proj) {
            const inserted = insertMotionPathPointOnSegment(binding, proj.segmentIndex, proj.t);
            if (inserted.insertedIndex >= 0) {
              onUpdateMotionPath(inserted.binding, { description: 'Insert motion path point' });
              onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex: inserted.insertedIndex });
            }
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
      }
    }

    // Native Visual Bone & Rig Editor interaction handling (Animation / Rig Mode)
    // Intercepts all Animation tools so design geometry is never accidentally mutated.
    if (event.button === 0 && rigEditor?.active && isAnimationCanvasToolId(toolId)) {
      const targetEl = event.target as Element | null;
      const canvasPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
      const handleEl = targetEl?.closest('[data-bone-handle]');
      const bodyEl = targetEl?.closest('[data-bone-body]');
      const handleKind = handleEl?.getAttribute('data-bone-handle') ?? null;
      const hitRigId =
        handleEl?.getAttribute('data-rig-id') ??
        bodyEl?.getAttribute('data-rig-id') ??
        null;
      const hitBoneId =
        handleEl?.getAttribute('data-bone-id') ??
        bodyEl?.getAttribute('data-bone-id') ??
        null;

      const captureRigPointer = () => {
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
          capturedPointerRef.current = { svg: event.currentTarget, pointerId: event.pointerId };
        } catch {
          // Pointer capture optional in headless environments.
        }
      };

      if (toolId === 'bone-create') {
        const parentRigId = hitRigId ?? rigEditor.selectedRigId;
        const parentBoneId = hitBoneId ?? rigEditor.selectedBoneId;
        rigDragRef.current = {
          kind: 'create',
          start: canvasPt,
          rigId: parentRigId,
          parentBoneId,
          pointerId: event.pointerId,
          toolId,
          documentId: document.id,
        };
        setDraftCreateBone({ start: canvasPt, end: canvasPt, parentBoneId });
        captureRigPointer();
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-anchor') {
        if (handleKind === 'root-anchor' && hitRigId) {
          const hitRig = rigEditor.rigs.find((entry) => entry.id === hitRigId);
          rigEditor.onSelectBone(
            hitRigId,
            rigEditor.selectedRigId === hitRigId
              ? rigEditor.selectedBoneId
              : (hitRig?.rootBoneId ?? null),
          );
          rigDragRef.current = {
            kind: 'edit-root-anchor',
            rigId: hitRigId,
            startPoint: canvasPt,
            moved: false,
            coalesceKey: `rig-root-anchor:${hitRigId}:${Date.now()}`,
            pointerId: event.pointerId,
            toolId,
            documentId: document.id,
          };
          captureRigPointer();
        } else if (hitRigId && hitBoneId) {
          rigEditor.onSelectBone(hitRigId, hitBoneId);
        } else if (rigEditor.selectedRigId) {
          const rig = rigEditor.rigs.find((entry) => entry.id === rigEditor.selectedRigId);
          if (rig) {
            rigEditor.onUpdateRig(
              updateRigRootAnchor(rig, canvasPt),
              `Move root anchor for "${rig.name}"`,
            );
          }
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-edit') {
        if (handleKind === 'root-anchor' && hitRigId) {
          rigDragRef.current = {
            kind: 'edit-root-anchor',
            rigId: hitRigId,
            startPoint: canvasPt,
            moved: false,
            coalesceKey: `rig-root-anchor:${hitRigId}:${Date.now()}`,
            pointerId: event.pointerId,
            toolId,
            documentId: document.id,
          };
          captureRigPointer();
        } else if (
          (handleKind === 'tail' || handleKind === 'rotate' || handleKind === 'head') &&
          hitRigId &&
          hitBoneId
        ) {
          rigEditor.onSelectBone(hitRigId, hitBoneId);
          rigDragRef.current = {
            kind:
              handleKind === 'tail'
                ? 'edit-tail'
                : handleKind === 'rotate'
                  ? 'edit-rotate'
                  : 'edit-head',
            rigId: hitRigId,
            boneId: hitBoneId,
            coalesceKey: `rig-edit-${handleKind}:${hitRigId}:${hitBoneId}:${Date.now()}`,
            pointerId: event.pointerId,
            toolId,
            documentId: document.id,
          };
          captureRigPointer();
        } else if (hitRigId && hitBoneId) {
          rigEditor.onSelectBone(hitRigId, hitBoneId);
          rigDragRef.current = {
            kind: 'edit-head',
            rigId: hitRigId,
            boneId: hitBoneId,
            coalesceKey: `rig-edit-head:${hitRigId}:${hitBoneId}:${Date.now()}`,
            pointerId: event.pointerId,
            toolId,
            documentId: document.id,
          };
          captureRigPointer();
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-pose') {
        if (hitRigId && hitBoneId) {
          rigEditor.onSelectBone(hitRigId, hitBoneId);
          const rig = rigEditor.rigs.find((entry) => entry.id === hitRigId);
          const bone = rig?.bones.find((entry) => entry.id === hitBoneId);
          if (bone) {
            if (bone.joint.type === 'fixed' && handleKind !== 'tail') {
              rigEditor.onNotice?.(`"${bone.name}" uses a Fixed joint and inherits parent motion only.`);
            } else {
              const dragMode: BonePoseDragMode =
                handleKind === 'tail'
                  ? 'stretch'
                  : handleKind === 'rotate'
                    ? 'rotate'
                    : handleKind === 'head'
                      ? 'translate'
                      : bone.joint.type === 'slider' || bone.joint.type === 'free'
                        ? 'translate'
                        : 'rotate';
              rigDragRef.current = {
                kind: 'pose',
                rigId: hitRigId,
                boneId: hitBoneId,
                mode: dragMode,
                startPoint: canvasPt,
                initialPose: rigEditor.activePosesByRigId[hitRigId]?.[hitBoneId],
                pointerId: event.pointerId,
                toolId,
                documentId: document.id,
              };
              captureRigPointer();
            }
          }
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-ik') {
        const solveAndApplyIk = (
          rigId: string,
          endEffectorBoneId: string,
          targetPoint: { x: number; y: number },
          basePoses: Record<string, BonePose>,
        ) => {
          const rig = rigEditor.rigs.find((entry) => entry.id === rigId);
          if (!rig) return false;
          if (!ikScratchRef.current || ikScratchRef.current.capacity < rig.bones.length) {
            ikScratchRef.current = createRigFkScratchBuffer(Math.max(16, rig.bones.length));
          }
          const result = solveRigIk(rig, {
            endEffectorBoneId,
            target: targetPoint,
            initialPoses: basePoses,
            scratch: ikScratchRef.current,
          });
          if (!result.valid) {
            rigEditor.onNotice?.(result.diagnostics[0]?.message ?? 'Unable to solve IK for this rig.');
            return false;
          }
          if (rigEditor.onUpdateLiveRigPose) {
            rigEditor.onUpdateLiveRigPose(rig.id, result.poses);
          } else {
            for (const boneId of result.chainBoneIds) {
              const pose = result.poses[boneId];
              if (pose) rigEditor.onUpdateLiveBonePose(rig.id, boneId, pose);
            }
          }
          rigEditor.onUpdateIkFeedback?.({
            rigId: rig.id,
            endEffectorBoneId,
            target: result.target,
            status: result.status,
            errorPx: result.errorPx,
            iterations: result.iterations,
            chainBoneIds: result.chainBoneIds,
            clampedBoneIds: result.clampedBoneIds,
          });
          return true;
        };

        if (handleKind === 'ik-target' && hitRigId && hitBoneId) {
          rollbackActiveRigDrag();
          rigEditor.onSelectBone(hitRigId, hitBoneId);
          const basePoses = cloneRigPoseSnapshot(rigEditor.activePosesByRigId[hitRigId]);
          rigDragRef.current = {
            kind: 'ik-target',
            rigId: hitRigId,
            endEffectorBoneId: hitBoneId,
            basePoses,
            pointerId: event.pointerId,
            toolId,
            documentId: document.id,
          };
          captureRigPointer();
        } else if (
          hitRigId &&
          hitBoneId &&
          (hitRigId !== rigEditor.selectedRigId || hitBoneId !== rigEditor.selectedBoneId)
        ) {
          rollbackActiveRigDrag();
          rigEditor.onSelectBone(hitRigId, hitBoneId);
          rigEditor.onUpdateIkFeedback?.(null);
        } else if (rigEditor.selectedRigId && rigEditor.selectedBoneId) {
          rollbackActiveRigDrag();
          const rigId = rigEditor.selectedRigId;
          const endEffectorBoneId = rigEditor.selectedBoneId;
          const basePoses = cloneRigPoseSnapshot(rigEditor.activePosesByRigId[rigId]);
          if (solveAndApplyIk(rigId, endEffectorBoneId, canvasPt, basePoses)) {
            rigDragRef.current = {
              kind: 'ik-target',
              rigId,
              endEffectorBoneId,
              basePoses,
              pointerId: event.pointerId,
              toolId,
              documentId: document.id,
            };
            captureRigPointer();
          }
        } else {
          rigEditor.onNotice?.('Select a bone in a valid rig to use IK.');
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-joint') {
        if (hitRigId && hitBoneId) {
          rigEditor.onCycleBoneJoint(hitRigId, hitBoneId);
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-reparent') {
        if (hitRigId && hitBoneId) {
          rigEditor.onReparentBoneClick(hitRigId, hitBoneId);
        } else if (rigEditor.selectedRigId && rigEditor.reparentSourceBoneId) {
          rigEditor.onReparentBoneClick(rigEditor.selectedRigId, null);
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      const domHitNodeId =
        targetEl?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null;

      if (toolId === 'bone-bind') {
        const hitNodeId = resolveShapeAwareHitNodeId(canvasPt) ?? domHitNodeId;
        if (hitNodeId) {
          rigEditor.onBindNodeToSelectedBone(hitNodeId);
        } else if (hitRigId && hitBoneId) {
          rigEditor.onSelectBone(hitRigId, hitBoneId);
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      if (toolId === 'bone-unbind') {
        const hitNodeId = resolveShapeAwareHitNodeId(canvasPt) ?? domHitNodeId;
        const isHitNodeBound = Boolean(
          hitNodeId &&
            rigEditor.rigs.some((rig) =>
              rig.bindings.some((binding) => binding.targetNodeId === hitNodeId),
            ),
        );
        if (hitNodeId && isHitNodeBound) {
          rigEditor.onUnbindNodeOrBone({ nodeId: hitNodeId });
        } else if (hitRigId && hitBoneId) {
          rigEditor.onUnbindNodeOrBone({ rigId: hitRigId, boneId: hitBoneId });
        } else if (hitNodeId) {
          rigEditor.onUnbindNodeOrBone({ nodeId: hitNodeId });
        }
        event.preventDefault();
        event.stopPropagation();
        return;
      }

      // Default animation tool: 'bone-select'
      if (hitRigId && hitBoneId) {
        rigEditor.onSelectBone(hitRigId, hitBoneId);
      } else if (handleKind === 'root-anchor' && hitRigId) {
        const hitRig = rigEditor.rigs.find((entry) => entry.id === hitRigId);
        rigEditor.onSelectBone(hitRigId, hitRig?.rootBoneId ?? null);
      } else {
        const hitNodeId = resolveShapeAwareHitNodeId(canvasPt) ?? domHitNodeId;
        if (hitNodeId) {
          onSelectionChange?.([hitNodeId]);
        } else {
          rigEditor.onSelectBone(rigEditor.selectedRigId, null);
        }
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const input = createPointerInput(event);
    if (needsHoverTracking) {
      setHoverPoint(input.point);
    }
    const transition = activeTool.onPointerDown(input, createToolContext());
    if (transition.session) {
      lastActivePointerInputRef.current = input;
    }
    applyToolTransition(transition, event.currentTarget, event.pointerId, event);
  };

  const processPointerMove = (
    input: CanvasToolPointerInput,
    svg: SVGSVGElement,
    pointerId: number,
  ) => {
    lastPointerRef.current = { point: input.point, nodeId: input.targetNodeId };
    if (toolSessionRef.current) {
      lastActivePointerInputRef.current = input;
    }
    if (needsHoverTracking) {
      setHoverPoint(input.point);
      setHoverNodeId((prev) => (prev === input.targetNodeId ? prev : input.targetNodeId));
    }
    const transition = activeTool.onPointerMove(input, createToolContext());
    applyToolTransition(transition, svg, pointerId);
  };
  processPointerMoveRef.current = processPointerMove;

  const drainPendingPointerMoves = () => {
    const freehandQueue = pendingFreehandQueueRef.current;
    if (freehandQueue.length > 0) {
      pendingFreehandQueueRef.current = [];
      for (const item of freehandQueue) {
        processPointerMoveRef.current(item.input, item.svg, item.pointerId);
      }
    }
    const queued = pendingPointerMoveRef.current;
    pendingPointerMoveRef.current = null;
    if (queued) {
      processPointerMoveRef.current(queued.input, queued.svg, queued.pointerId);
    }
  };

  const flushPendingPointerMove = () => {
    if (pointerMoveRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pointerMoveRafRef.current);
      pointerMoveRafRef.current = null;
    }
    drainPendingPointerMoves();
  };

  const handlePointerMove = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const svg = event.currentTarget;
    const pointerId = event.pointerId;

    if (motionPathDragRef.current && onUpdateMotionPath) {
      const drag = motionPathDragRef.current;
      const canvasPt = toCanvasPoint(svg, event.clientX, event.clientY);
      const next =
        drag.kind === 'anchor'
          ? moveMotionPathAnchor(drag.binding, drag.pointIndex, canvasPt.x, canvasPt.y)
          : moveMotionPathHandle(
              drag.binding,
              drag.pointIndex,
              drag.kind === 'handle-in' ? 'in' : 'out',
              canvasPt.x,
              canvasPt.y,
              event.altKey,
            );
      drag.binding = next;
      onUpdateMotionPath(next, {
        coalesceKey: drag.coalesceKey,
        description: drag.kind === 'anchor' ? 'Move motion path point' : 'Adjust motion path handle',
      });
      event.preventDefault();
      return;
    }

    if (rigDragRef.current && rigEditor?.active) {
      const drag = rigDragRef.current;
      if (drag.pointerId !== pointerId) {
        return;
      }
      const canvasPt = toCanvasPoint(svg, event.clientX, event.clientY);
      if (drag.kind === 'create') {
        setDraftCreateBone({ start: drag.start, end: canvasPt, parentBoneId: drag.parentBoneId });
      } else if (drag.kind === 'edit-root-anchor') {
        const rig = rigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          if (Math.hypot(canvasPt.x - drag.startPoint.x, canvasPt.y - drag.startPoint.y) > 2) {
            drag.moved = true;
          }
          if (drag.moved) {
            rigEditor.onUpdateRig(
              updateRigRootAnchor(rig, canvasPt),
              `Move root anchor for "${rig.name}"`,
              drag.coalesceKey,
            );
          }
        }
      } else if (
        drag.kind === 'edit-tail' ||
        drag.kind === 'edit-rotate' ||
        drag.kind === 'edit-head'
      ) {
        const rig = rigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          const nextRig =
            drag.kind === 'edit-tail'
              ? updateBoneFromEndpointDrag(rig, drag.boneId, canvasPt)
              : drag.kind === 'edit-rotate'
                ? updateBoneFromRotationDrag(rig, drag.boneId, canvasPt)
                : updateBoneFromHeadDrag(rig, drag.boneId, canvasPt);
          rigEditor.onUpdateRig(
            nextRig,
            drag.kind === 'edit-tail'
              ? 'Resize & orient bone'
              : drag.kind === 'edit-rotate'
                ? 'Rotate rest bone'
                : 'Move rest bone head',
            drag.coalesceKey,
          );
        }
      } else if (drag.kind === 'pose') {
        const rig = rigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          const rigPoses = rigEditor.activePosesByRigId[rig.id];
          const evaluatedRig =
            rigEditor.evaluatedRigs?.results.find((entry) => entry.rigId === rig.id) ??
            evaluateRigFk(rig, rigPoses);
          const nextPose = computeLiveBonePoseFromDrag(
            rig,
            evaluatedRig,
            drag.boneId,
            drag.mode,
            canvasPt,
            drag.startPoint,
            drag.initialPose,
          );
          if (nextPose) {
            rigEditor.onUpdateLiveBonePose(rig.id, drag.boneId, nextPose);
          }
        }
      } else if (drag.kind === 'ik-target') {
        const rig = rigEditor.rigs.find((entry) => entry.id === drag.rigId);
        if (rig) {
          if (!ikScratchRef.current || ikScratchRef.current.capacity < rig.bones.length) {
            ikScratchRef.current = createRigFkScratchBuffer(Math.max(16, rig.bones.length));
          }
          const currentPoses = rigEditor.activePosesByRigId[rig.id] ?? drag.basePoses;
          const result = solveRigIk(rig, {
            endEffectorBoneId: drag.endEffectorBoneId,
            target: canvasPt,
            initialPoses: currentPoses,
            scratch: ikScratchRef.current,
          });
          if (result.valid) {
            if (rigEditor.onUpdateLiveRigPose) {
              rigEditor.onUpdateLiveRigPose(rig.id, result.poses);
            } else {
              for (const boneId of result.chainBoneIds) {
                const pose = result.poses[boneId];
                if (pose) rigEditor.onUpdateLiveBonePose(rig.id, boneId, pose);
              }
            }
            rigEditor.onUpdateIkFeedback?.({
              rigId: rig.id,
              endEffectorBoneId: drag.endEffectorBoneId,
              target: result.target,
              status: result.status,
              errorPx: result.errorPx,
              iterations: result.iterations,
              chainBoneIds: result.chainBoneIds,
              clampedBoneIds: result.clampedBoneIds,
            });
          }
        }
      }
      event.preventDefault();
      return;
    }

    if (rigEditor?.active && isAnimationCanvasToolId(toolId)) {
      const targetEl = event.target as Element | null;
      const bodyOrHandle = targetEl?.closest('[data-bone-id]');
      const nextHoveredBoneId = bodyOrHandle?.getAttribute('data-bone-id') ?? null;
      setHoveredBoneId((prev) => (prev === nextHoveredBoneId ? prev : nextHoveredBoneId));
      if (toolId === 'bone-bind' || toolId === 'bone-unbind') {
        const canvasPt = toCanvasPoint(svg, event.clientX, event.clientY);
        const hitNodeId = resolveShapeAwareHitNodeId(canvasPt);
        setHoveredRigNodeId((prev) => (prev === hitNodeId ? prev : hitNodeId));
      } else {
        setHoveredRigNodeId((prev) => (prev === null ? prev : null));
      }
      return;
    }

    const isFreehandActive = toolSessionRef.current?.kind === 'freehand';
    if (toolSessionRef.current) {
      event.preventDefault();
    }

    if (isFreehandActive) {
      const baseInput = createPointerInput(event);
      const coalesced =
        typeof (event as unknown as PointerEvent).getCoalescedEvents === 'function'
          ? (event as unknown as PointerEvent).getCoalescedEvents()
          : [];
      const samples: CanvasToolPointerInput[] =
        coalesced && coalesced.length > 1
          ? coalesced.map((ce) => ({
              ...baseInput,
              point: toCanvasPoint(svg, ce.clientX, ce.clientY),
              clientX: ce.clientX,
              clientY: ce.clientY,
            }))
          : [baseInput];

      if (typeof requestAnimationFrame !== 'function') {
        for (const sample of samples) {
          processPointerMove(sample, svg, pointerId);
        }
        return;
      }
      for (const sample of samples) {
        pendingFreehandQueueRef.current.push({ input: sample, svg, pointerId });
      }
    } else {
      const input = createPointerInput(event);
      if (typeof requestAnimationFrame !== 'function') {
        processPointerMove(input, svg, pointerId);
        return;
      }
      pendingPointerMoveRef.current = { input, svg, pointerId };
    }

    if (pointerMoveRafRef.current !== null) return;
    pointerMoveRafRef.current = requestAnimationFrame(() => {
      pointerMoveRafRef.current = null;
      drainPendingPointerMoves();
    });
  };

  const handlePointerLeave = () => {
    if (pointerMoveRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pointerMoveRafRef.current);
      pointerMoveRafRef.current = null;
    }
    pendingPointerMoveRef.current = null;
    pendingFreehandQueueRef.current = [];
    lastPointerRef.current = { point: null, nodeId: null };
    setHoverPoint((prev) => (prev === null ? prev : null));
    setHoverNodeId((prev) => (prev === null ? prev : null));
    setHoveredBoneId((prev) => (prev === null ? prev : null));
    setHoveredRigNodeId((prev) => (prev === null ? prev : null));
  };

  const finishPointer = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (rigDragRef.current) {
      const drag = rigDragRef.current;
      if (drag.pointerId !== event.pointerId) return;
      rigDragRef.current = null;
      releaseCapturedPointer();
      if (drag.kind === 'create' && rigEditor?.active) {
        const endPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
        setDraftCreateBone(null);
        rigEditor.onCreateBoneFromDrag(drag.start, endPt, {
          rigId: drag.rigId,
          parentBoneId: drag.parentBoneId,
        });
      } else if (drag.kind === 'edit-root-anchor' && rigEditor?.active) {
        if (!drag.moved && toolId === 'bone-anchor') {
          rigEditor.onToggleRootAnchorPinned(drag.rigId);
        } else if (drag.moved) {
          rigEditor.onCommitRigEdit?.();
        }
      } else if (
        drag.kind === 'edit-tail' ||
        drag.kind === 'edit-rotate' ||
        drag.kind === 'edit-head'
      ) {
        rigEditor?.onCommitRigEdit?.();
      }
      return;
    }
    if (motionPathDragRef.current) {
      motionPathDragRef.current = null;
      releaseCapturedPointer();
      return;
    }
    flushPendingPointerMove();
    const input = createPointerInput(event);
    const transition = activeTool.onPointerUp(input, createToolContext());
    applyToolTransition(transition, event.currentTarget, event.pointerId, event);
    if (!toolSessionRef.current) {
      releaseCapturedPointer();
      lastActivePointerInputRef.current = null;
    }
  };

  const cancelPointer = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (rollbackActiveRigDrag(event.pointerId)) {
      return;
    }
    if (motionPathDragRef.current) {
      motionPathDragRef.current = null;
      releaseCapturedPointer();
      return;
    }
    if (pointerMoveRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pointerMoveRafRef.current);
      pointerMoveRafRef.current = null;
    }
    pendingPointerMoveRef.current = null;
    pendingFreehandQueueRef.current = [];
    const input = createPointerInput(event);
    const transition = activeTool.onPointerCancel(input, createToolContext());
    applyToolTransition(transition, event.currentTarget, event.pointerId, event);
    releaseCapturedPointer();
    lastActivePointerInputRef.current = null;
  };

  const handleLostPointerCapture = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    // Normal pointerup clears rigDragRef BEFORE releasing pointer capture;
    // any still-active rig drag here indicates unexpected capture loss and must roll back.
    rollbackActiveRigDrag(event.pointerId);
  };

  syncActiveSessionModifiersRef.current = (event: KeyboardEvent) => {
    const lastInput = lastActivePointerInputRef.current;
    if (!toolSessionRef.current || !lastInput) return;
    const syntheticInput: CanvasToolPointerInput = {
      ...lastInput,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    };
    lastActivePointerInputRef.current = syntheticInput;
    const transition = getStudioTool(toolId).onPointerMove(syntheticInput, createToolContext());
    applyToolTransition(transition);
  };

  const handleDoubleClick = (event: JSX.TargetedMouseEvent<SVGSVGElement>) => {
    const target = event.target as Element;

    // Direct Motion Path double-click: cycle anchor point type OR insert point on curve
    if (onUpdateMotionPath && motionPaths && motionPaths.length > 0) {
      const anchorEl = target.closest('[data-motion-path-anchor]');
      if (anchorEl) {
        const nodeId = anchorEl.getAttribute('data-motion-path-node-id');
        const pointIndex = Number(anchorEl.getAttribute('data-motion-path-point-index'));
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (binding && Number.isInteger(pointIndex) && pointIndex >= 0 && pointIndex < binding.points.length) {
          const currentType = binding.points[pointIndex].pointType;
          const nextType: VectorPointType =
            currentType === 'corner' ? 'smooth' : currentType === 'smooth' ? 'symmetric' : 'corner';
          const next = setMotionPathPointType(binding, pointIndex, nextType);
          onUpdateMotionPath(next, { description: `Set motion path point to ${nextType}` });
          onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex });
          event.preventDefault();
          event.stopPropagation();
          return;
        }
      }
      const curveEl = target.closest('[data-motion-path-curve]');
      if (curveEl) {
        const nodeId = curveEl.getAttribute('data-motion-path-node-id');
        const binding = nodeId ? motionPaths.find((mp) => mp.targetNodeId === nodeId) : undefined;
        if (binding) {
          const canvasPt = toCanvasPoint(event.currentTarget, event.clientX, event.clientY);
          const proj = projectPointOntoMotionPath(binding, canvasPt);
          if (proj) {
            const inserted = insertMotionPathPointOnSegment(binding, proj.segmentIndex, proj.t);
            if (inserted.insertedIndex >= 0) {
              onUpdateMotionPath(inserted.binding, { description: 'Insert motion path point' });
              onSelectMotionPathPoint?.({ nodeId: binding.targetNodeId, pointIndex: inserted.insertedIndex });
            }
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
      }
    }

    if (!canEditInlineText) return;
    if (toolId !== 'select' && toolId !== 'direct-selection') return;
    if (target.closest('[data-smart-handle]')) return;
    const svgRect = event.currentTarget.getBoundingClientRect();
    let nodeId = svgRect.width > 1 && svgRect.height > 1
      ? resolveShapeAwareHitNodeId(toCanvasPoint(event.currentTarget, event.clientX, event.clientY))
      : (target.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null);
    if (!nodeId) return;
    const node = nodeById.get(nodeId);
    if (!node || node.type !== 'text') return;
    const state = layerStates.get(node.id);
    if (!state?.visible || state.locked) return;
    event.preventDefault();
    setInlineTextEdit({ nodeId: node.id, draft: node.text });
  };

  const toolKeyDownRef = useRef<(event: KeyboardEvent) => void>(() => {});
  toolKeyDownRef.current = (event: KeyboardEvent) => {
    if (inlineTextEdit) return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (
      (targetEl instanceof HTMLElement && targetEl.isContentEditable) ||
      targetEl?.matches('input, textarea, select, [contenteditable="true"]')
    ) {
      return;
    }

    if (
      (event.key === 'Backspace' || event.key === 'Delete') &&
      selectedMotionPathPoint &&
      onUpdateMotionPath &&
      motionPaths &&
      motionPaths.length > 0
    ) {
      const binding = motionPaths.find((mp) => mp.targetNodeId === selectedMotionPathPoint.nodeId);
      if (binding && binding.points.length > 2) {
        const next = removeMotionPathPoint(binding, selectedMotionPathPoint.pointIndex);
        onUpdateMotionPath(next, { description: 'Remove motion path point' });
        onSelectMotionPathPoint?.({
          nodeId: binding.targetNodeId,
          pointIndex: Math.max(0, Math.min(selectedMotionPathPoint.pointIndex - 1, next.points.length - 1)),
        });
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    if (event.key === 'Escape') {
      if (panRef.current) {
        emitViewportUpdate({ pan: panRef.current.startPan });
        panRef.current = null;
        setIsPanning(false);
        event.preventDefault();
        return;
      }
      if (toolSessionRef.current) {
        const transition = getStudioTool(toolId).onKeyDown({
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
        }, createToolContext());
        applyToolTransition(transition, undefined, undefined, event);
        if (toolSessionRef.current !== null) {
          updateToolSession(null);
          updatePreview(null);
          setPreviewCreateNodes(null);
          setGuides([]);
          event.preventDefault();
        }
        return;
      }
    }

    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.matches('input, textarea, select, button, a, [role="button"], [role="treeitem"], [role="separator"], [role="menuitem"]') ||
        Boolean(target.closest('[role="tree"], [role="menu"], [role="menubar"]')))
    ) {
      return;
    }
    const transition = getStudioTool(toolId).onKeyDown({
      key: event.key,
      code: event.code,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
    }, createToolContext());
    applyToolTransition(transition, undefined, undefined, event);
  };

  useEffect(() => {
    const controller = new AbortController();
    window.addEventListener('keydown', (event) => toolKeyDownRef.current(event), {
      signal: controller.signal,
    });
    return () => controller.abort();
  }, []);

  const renderToolContext = createToolContext();
  const toolCursor = activeTool.cursorStyle(renderToolContext);
  const effectiveCursor = toolId === 'eraser' && hoverPoint ? 'none' : toolCursor;
  const rawToolOverlay = activeTool.renderOverlay(renderToolContext);
  const isActiveEraserDrag = toolId === 'eraser' && toolSession?.kind === 'freehand' && toolSession.mode === 'eraser';
  const showVectorAnchors = VECTOR_OVERLAY_TOOLS.has(toolId) && selectedPathNodes.length > 0;
  const vectorAnchorsInteractive = toolId === 'direct-selection' || toolId === 'anchor-point';
  const showSelectionBox = Boolean(selectionBounds) &&
    toolId !== 'shape-builder' &&
    !isActiveEraserDrag &&
    !(toolId === 'direct-selection' && selectedPathNodes.length === selectedNodes.length && selectedPathNodes.length > 0);

  // Live 60fps real-time eraser preview: SVG cutout mask in Slice mode, live dimming in Object mode
  const liveEraserPreview: LiveEraserPreview | null = useMemo(() => {
    if (!isActiveEraserDrag || toolSession?.kind !== 'freehand' || toolSession.points.length === 0) {
      return null;
    }
    const mode = toolOptions.eraserMode;
    const target = toolOptions.eraserTarget;
    const size = Math.max(4, toolOptions.eraserSize);

    if (mode === 'object') {
      const engine = getLoadedVectorDrawingEngine();
      const touchedIds = engine
        ? engine.findTouchedEraserNodeIds(selectableNodes, selectedNodeIds, toolSession.points, { size, target })
        : [];
      return {
        points: toolSession.points,
        size,
        mode: 'object',
        targetNodeIds: new Set(touchedIds),
      };
    }

    const selectedSet = new Set(selectedNodeIds);
    const sliceableIds = new Set<string>();
    for (const node of selectableNodes) {
      if (!node.visible || node.locked || node.onCanvas === false) continue;
      if (target === 'selected' && !selectedSet.has(node.id)) continue;
      if (node.type === 'rect' || node.type === 'ellipse' || node.type === 'frame' || node.type === 'path') {
        sliceableIds.add(node.id);
      }
    }
    if (sliceableIds.size === 0) return null;
    return {
      points: toolSession.points,
      size,
      mode: 'slice',
      targetNodeIds: sliceableIds,
    };
  }, [
    isActiveEraserDrag,
    toolSession,
    toolOptions.eraserMode,
    toolOptions.eraserTarget,
    toolOptions.eraserSize,
    selectableNodes,
    selectedNodeIds,
  ]);

  // In SVG DOM Slice mode, the live SVG mask already carves the real canvas cleanly underneath,
  // so skip the translucent red ribbon overlay; keep it in GPU Hybrid or Object Erase modes.
  const toolOverlay =
    rawToolOverlay?.kind === 'freehand' &&
    rawToolOverlay.mode === 'eraser' &&
    !gpuHybridActive &&
    liveEraserPreview?.mode === 'slice'
      ? null
      : rawToolOverlay;

  const spacingRedlines = useMemo(() => {
    if (!altHeld || toolSession || !selectionBounds) return null;
    if (toolId !== 'select' && toolId !== 'direct-selection') return null;
    const selectedSet = new Set(selectedNodeIds);
    const hoveredNode = hoverNodeId && !selectedSet.has(hoverNodeId) ? nodeById.get(hoverNodeId) : undefined;
    const hoveredVisible = hoveredNode && layerStates.get(hoveredNode.id)?.visible;
    const targetBounds: Bounds = hoveredVisible
      ? { x: hoveredNode.x, y: hoveredNode.y, width: hoveredNode.width, height: hoveredNode.height }
      : { x: 0, y: 0, width: effectiveDocWidth, height: document.height };
    return computeSpacingRedlines(selectionBounds, targetBounds);
  }, [altHeld, toolSession, selectionBounds, toolId, selectedNodeIds, hoverNodeId, nodeById, layerStates, effectiveDocWidth, document.height]);

  const pathSnapWorldPoint = useMemo(() => {
    if (!hoverPoint || toolSession) return null;
    if (toolId !== 'anchor-point' && toolId !== 'scissors') return null;
    const hoveredNode = hoverNodeId ? nodeById.get(hoverNodeId) : undefined;
    const candidates: PathNode[] =
      hoveredNode?.type === 'path'
        ? [hoveredNode]
        : selectedPathNodes.length > 0
          ? selectedPathNodes
          : [];
    const tolerance = 14 * invZoom;
    let bestWorld: { x: number; y: number } | null = null;
    let bestDist = tolerance;
    for (const candidate of candidates) {
      const localPt = worldPointToNodeLocal(candidate, hoverPoint);
      const hit = findNearestSegmentHit(candidate, localPt, bestDist);
      if (hit && hit.distance < bestDist) {
        bestDist = hit.distance;
        bestWorld = nodeLocalPointToWorld(candidate, hit.point);
      }
    }
    return bestWorld;
  }, [hoverPoint, toolSession, toolId, hoverNodeId, nodeById, selectedPathNodes, invZoom]);

  const eyedropperLoupe = useMemo(() => {
    if (toolId !== 'eyedropper' || !hoverPoint) return null;
    const hitNode = hoverNodeId ? nodeById.get(hoverNodeId) : undefined;
    const preferTarget: 'fill' | 'stroke' = shiftHeld ? 'stroke' : 'fill';
    const sampled = extractSampledColor(hitNode, document.background, preferTarget);
    return {
      x: hoverPoint.x,
      y: hoverPoint.y,
      color: sampled.color,
      hex: sampled.hex,
      alpha: sampled.alpha,
      isTransparent: sampled.isTransparent,
      sourceName: sampled.sourceName,
      target: shiftHeld ? 'STROKE' : 'FILL',
    };
  }, [toolId, hoverPoint, hoverNodeId, nodeById, document.background, shiftHeld]);

  const shapeBuilderHoveredFace = useMemo(() => {
    if (toolId !== 'shape-builder' || toolSession || !shapeBuilderHoverArrangement || !hoverPoint) return null;
    return hitTestPlanarFace(shapeBuilderHoverArrangement, hoverPoint);
  }, [toolId, toolSession, shapeBuilderHoverArrangement, hoverPoint]);

  const smartHandleNode =
    toolId === 'select' &&
    selectedNodes.length === 1 &&
    (!toolSession || toolSession.kind === 'smart-handle')
      ? selectedNodes[0]
      : null;

  // Detect a single selected root Auto-Layout container whether selected from Layers Panel (`[frame]`)
  // or clicked on Canvas (`[frame, ...descendants]`).
  const autoLayoutHandleContainer = useMemo(() => {
    if ((toolId !== 'select' && toolId !== 'direct-selection') || selectedNodes.length === 0) {
      return null;
    }
    if (toolSession && toolSession.kind !== 'smart-handle') {
      return null;
    }
    const selectedSet = new Set(selectedNodes.map((n) => n.id));
    const roots = selectedNodes.filter((n) => !n.parentId || !selectedSet.has(n.parentId));
    if (roots.length !== 1) return null;
    const candidate = roots[0];
    return isAutoLayoutContainer(candidate) ? candidate : null;
  }, [toolId, selectedNodes, toolSession]);

  const showPivotHandle = Boolean(selectionBounds) && (toolId === 'rotate' || customPivot !== null);
  const pivotPoint = showPivotHandle && selectionBounds
    ? (customPivot ?? {
      x: selectionBounds.x + selectionBounds.width / 2,
      y: selectionBounds.y + selectionBounds.height / 2,
    })
    : null;

  return (
    <div
      ref={scrollAreaRef}
      data-workspace={workspace}
      class={
        'canvas-scroll-area' +
        (workspace === 'component' ? ' is-component-studio' : '') +
        (spaceHeld ? ' canvas-pan-ready' : '') +
        (isPanning ? ' canvas-panning' : '') +
        (isImageFileDragOver ? ' is-file-drop-active' : '')
      }
      onWheel={handleWheel}
      onDragOver={handleLayerDragOver}
      onDragLeave={handleLayerDragLeave}
      onDrop={handleLayerDrop}
      onPointerDown={handlePanPointerDown}
      onPointerMove={handlePanPointerMove}
      onPointerUp={finishPan}
      onPointerCancel={cancelPan}
      onContextMenu={handlePasteboardContextMenu}
    >
      <div
        class="canvas-stage"
        style={{
          width: String(zoom * (effectiveDocWidth / Math.max(1, document.width)) * 100) + '%',
          transform: 'translate(' + pan.x + 'px, ' + pan.y + 'px)',
          transition: (isPanning || toolSession?.kind === 'hand' || toolSession?.kind === 'scrubby-zoom') ? 'none' : 'transform 110ms ease-out',
          willChange: 'transform',
        }}
      >
        <div class="artboard-label">
          <span>
            {document.name}
            {workspace === 'main' && activeBreakpoint !== 'desktop'
              ? ` · ${activeBreakpoint === 'tablet' ? 'Tablet' : 'Mobile'}`
              : ''}
          </span>
          <span>{effectiveDocWidth} × {document.height}</span>
        </div>
        <div class="artboard-stack">
          {gpuHybridActive && (
            <Suspense fallback={null}>
              <LazyGpuViewportLayer
                active={gpuHybridActive}
                docWidth={effectiveDocWidth}
                docHeight={document.height}
                background={document.background}
                canvasNodes={sceneCanvasNodes}
                renderNodes={sceneVisibleRenderNodes}
                viewportRect={gpuViewportRect}
                zoom={zoom}
                components={components}
                assets={assets}
                nodeById={sceneNodeById}
                clipMaskMap={sceneClipMaskMap}
                frameClipMap={sceneFrameClipMap}
                componentById={componentById}
                assetById={assetById}
                tokens={designTokens}
                hiddenNodeIds={isolatedPreviewIdSet}
                inlineEditNodeId={inlineEditNode?.id ?? null}
                onMetrics={onGpuMetrics}
              />
            </Suspense>
          )}
          <svg
            ref={svgRef}
            class={`artboard${gpuHybridActive ? ' is-gpu-hybrid' : ''}`}
            data-tool={toolId}
            data-workspace={workspace}
            data-breakpoint={activeBreakpoint}
            data-renderer={gpuHybridActive ? 'gpu-hybrid' : 'svg-dom'}
            style={{ cursor: effectiveCursor }}
            viewBox={'0 0 ' + effectiveDocWidth + ' ' + document.height}
            role="application"
            aria-label="Folio design artboard. Use the active Tool Rack tool to select, draw, edit vector paths, navigate, or inspect artwork."
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            onPointerUp={finishPointer}
            onPointerCancel={cancelPointer}
            onLostPointerCapture={handleLostPointerCapture}
            onDblClick={handleDoubleClick}
            onContextMenu={handleCanvasContextMenu}
          >
            {!gpuHybridActive && (
              <CanvasSceneLayer
                width={effectiveDocWidth}
                height={document.height}
                background={document.background}
                canvasNodes={sceneCanvasNodes}
                renderNodes={culledRenderNodes}
                inlineEditNodeId={inlineEditNode?.id ?? null}
                components={components}
                assets={assets}
                maskPrefix={maskPrefix}
                nodeById={sceneNodeById}
                clipMaskMap={sceneClipMaskMap}
                frameClipMap={sceneFrameClipMap}
                componentById={componentById}
                assetById={assetById}
                tokens={designTokens}
                hiddenNodeIds={isolatedPreviewIdSet}
                liveEraserPreview={liveEraserPreview}
                assetCacheRevision={assetCacheRevision}
                animationTimeMs={animationTimeMs}
                nodeOverrides={nodeOverrides}
                instanceRigPosesByPath={instanceRigPosesByPath}
              />
            )}

          <CanvasInteractiveOverlays
            docWidth={effectiveDocWidth}
            docHeight={document.height}
            invZoom={invZoom}
            toolId={toolId}
            toolOptions={toolOptions}
            toolSession={toolSession}
            toolOverlay={toolOverlay}
            selectedNodes={selectedNodes}
            selectedPathNodes={selectedPathNodes}
            selectionBounds={selectionBounds}
            showSelectionBox={showSelectionBox}
            canResize={canResize}
            showVectorAnchors={showVectorAnchors}
            vectorAnchorsInteractive={vectorAnchorsInteractive}
            activeAnchor={activeAnchor}
            previewCreateNodes={previewCreateNodes}
            isolatedPreviewNodes={isolatedPreviewNodes}
            canvasNodes={canvasNodes}
            components={components}
            assets={assets}
            maskPrefix={maskPrefix}
            clipMaskMap={clipMaskMap}
            frameClipMap={frameClipMap}
            componentById={componentById}
            assetById={assetById}
            designTokens={designTokens}
            shapeBuilderHoverArrangement={shapeBuilderHoverArrangement}
            shapeBuilderHoveredFace={shapeBuilderHoveredFace}
            altHeld={altHeld}
            shiftHeld={shiftHeld}
            smartHandleNode={smartHandleNode}
            autoLayoutHandleContainer={autoLayoutHandleContainer}
            hoveredAutoLayoutHandle={hoveredAutoLayoutHandle}
            onHoverAutoLayoutHandle={setHoveredAutoLayoutHandle}
            pivotPoint={pivotPoint}
            spacingRedlines={spacingRedlines}
            pathSnapWorldPoint={pathSnapWorldPoint}
            hoverPoint={hoverPoint}
            eyedropperLoupe={eyedropperLoupe}
            guides={guides}
            nodeOverrides={nodeOverrides}
          />

          <MotionPathOverlay
            motionPaths={motionPaths}
            motionPathSpacingDotsByNodeId={motionPathSpacingDotsByNodeId}
            canvasNodes={canvasNodes}
            selectedNodeIds={selectedNodeIds}
            selectedPoint={selectedMotionPathPoint}
            invZoom={invZoom}
            interactive={Boolean(onUpdateMotionPath)}
            showMorphCorrespondence={showMorphCorrespondence}
            morphCorrespondenceMetaByNodeId={morphCorrespondenceMetaByNodeId}
            morphVertexInteractive={Boolean(onPickMorphStartVertex)}
          />

          {rigEditor?.active && (
            <BoneCanvasOverlay
              rigs={rigEditor.rigs}
              evaluatedRigs={rigEditor.evaluatedRigs}
              canvasNodes={canvasNodes}
              toolId={toolId}
              selectedRigId={rigEditor.selectedRigId}
              selectedBoneId={rigEditor.selectedBoneId}
              reparentSourceBoneId={rigEditor.reparentSourceBoneId}
              activePosesByRigId={rigEditor.activePosesByRigId}
              draftCreateBone={draftCreateBone}
              hoveredBoneId={hoveredBoneId}
              hoveredNodeId={hoveredRigNodeId}
              ikFeedback={rigEditor.ikFeedback ?? null}
              invZoom={invZoom}
              interactive={isAnimationCanvasToolId(toolId)}
            />
          )}

          {inlineEditNode && inlineTextEdit && (
            <foreignObject
              x={inlineEditNode.x - 4}
              y={inlineEditNode.y - 4}
              width={Math.max(180, inlineEditNode.width + 44)}
              height={Math.max(44, inlineEditNode.height + 28)}
            >
              <textarea
                ref={inlineTextInputRef}
                class="canvas-inline-text-editor"
                value={inlineTextEdit.draft}
                style={{
                  fontSize: `${inlineEditNode.style.fontSize}px`,
                  fontFamily: inlineEditNode.style.fontFamily,
                  fontWeight: String(inlineEditNode.style.fontWeight),
                  lineHeight: String(inlineEditNode.style.lineHeight),
                  color: inlineEditNode.style.fill,
                }}
                onInput={(event) => {
                  setInlineTextEdit({
                    nodeId: inlineTextEdit.nodeId,
                    draft: (event.target as HTMLTextAreaElement).value,
                  });
                }}
                onBlur={commitInlineText}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    setInlineTextEdit(null);
                  } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    commitInlineText();
                  }
                }}
              />
            </foreignObject>
          )}
        </svg>
        </div>
      </div>

      {contextMenu && contextMenuActions && (() => {
        const primarySelected = selectedNodes.length === 1 ? selectedNodes[0] : null;
        const hasSelection = selectedNodeIds.length > 0;
        const showObjectMenu = contextMenu.hasObjectContext && hasSelection;
        const activeDrawMode = primarySelected?.drawMode ?? 'normal';
        const hasOutsideTargets = Boolean(
          primarySelected && (
            (primarySelected.clipMaskBaseId && primarySelected.clipMaskMode === 'outside') ||
            canvasNodes.some((n) => n.clipMaskBaseId === primarySelected.id && n.clipMaskMode === 'outside')
          ),
        );
        const canConvertToPath = selectedNodes.some(
          (n) => n.type === 'rect' || n.type === 'ellipse' || n.type === 'frame',
        );
        const hasGroupSelected = selectedNodes.some((n) => n.type === 'group');
        const isComponentInstance = primarySelected?.type === 'component-instance';

        const entries: StudioContextMenuEntry[] = [];

        if (showObjectMenu) {
          entries.push({
            kind: 'header',
            id: 'hdr-selection',
            label: primarySelected ? primarySelected.name : 'Selection',
            meta: `${selectedNodeIds.length} ${selectedNodeIds.length === 1 ? 'layer' : 'layers'}`,
          });
          if (contextMenuActions.onCut) {
            entries.push({ kind: 'item', id: 'cut', label: 'Cut', shortcut: ['Mod', 'X'], onSelect: contextMenuActions.onCut });
          }
          if (contextMenuActions.onCopy) {
            entries.push({ kind: 'item', id: 'copy', label: 'Copy', shortcut: ['Mod', 'C'], onSelect: contextMenuActions.onCopy });
          }
          if (contextMenuActions.onPaste) {
            entries.push({
              kind: 'item',
              id: 'paste',
              label: 'Paste',
              shortcut: ['Mod', 'V'],
              disabled: contextMenuActions.canPaste === false,
              onSelect: contextMenuActions.onPaste,
            });
          }
          if (contextMenuActions.onDuplicate) {
            entries.push({ kind: 'item', id: 'duplicate', label: 'Duplicate', shortcut: ['Mod', 'D'], onSelect: contextMenuActions.onDuplicate });
          }

          entries.push({ kind: 'divider', id: 'div-ops' });

          if (contextMenuActions.onCombineSelection && selectedNodeIds.length >= 2) {
            entries.push({
              kind: 'item',
              id: 'combine',
              label: 'Render to SVG',
              tone: 'accent',
              testId: 'canvas-context-combine-btn',
              onSelect: contextMenuActions.onCombineSelection,
            });
          }
          if (contextMenuActions.onGroupSelection && selectedNodeIds.length >= 2) {
            entries.push({ kind: 'item', id: 'group', label: 'Group Selection', shortcut: ['Mod', 'G'], onSelect: contextMenuActions.onGroupSelection });
          }
          if (contextMenuActions.onUngroupSelection && hasGroupSelected) {
            entries.push({ kind: 'item', id: 'ungroup', label: 'Ungroup', shortcut: ['Mod', 'Shift', 'G'], onSelect: contextMenuActions.onUngroupSelection });
          }
          if (isComponentInstance && primarySelected && contextMenuActions.onUnpackComponent) {
            entries.push({
              kind: 'item',
              id: 'unpack',
              label: 'Unpack Component to Layers',
              tone: 'accent',
              onSelect: () => contextMenuActions.onUnpackComponent!(primarySelected.id),
            });
          }
          if (primarySelected && isShapeContainerCapable(primarySelected) && contextMenuActions.onToggleShapeContainer) {
            const alreadyContainer = isShapeContainerNode(primarySelected);
            entries.push({
              kind: 'item',
              id: 'toggle-shape-container',
              label: alreadyContainer ? 'Release Container' : 'Set as Container',
              tone: alreadyContainer ? undefined : 'accent',
              testId: 'canvas-context-shape-container-btn',
              onSelect: () => contextMenuActions.onToggleShapeContainer!(primarySelected.id, !alreadyContainer),
            });
          }
          if (contextMenuActions.onSaveAsComponent) {
            entries.push({
              kind: 'item',
              id: 'save-comp',
              label: 'Save Selection as Component',
              onSelect: contextMenuActions.onSaveAsComponent,
            });
          }

          if (contextMenuActions.onArrange) {
            entries.push({ kind: 'divider', id: 'div-arrange' });
            entries.push({ kind: 'header', id: 'hdr-arrange', label: 'Arrange & Transform' });
            entries.push({ kind: 'item', id: 'arr-front', label: 'Bring to Front', shortcut: ['Mod', ']'], onSelect: () => contextMenuActions.onArrange!('front') });
            entries.push({ kind: 'item', id: 'arr-fwd', label: 'Bring Forward', shortcut: [']'], onSelect: () => contextMenuActions.onArrange!('forward') });
            entries.push({ kind: 'item', id: 'arr-bwd', label: 'Send Backward', shortcut: ['['], onSelect: () => contextMenuActions.onArrange!('backward') });
            entries.push({ kind: 'item', id: 'arr-back', label: 'Send to Back', shortcut: ['Mod', '['], onSelect: () => contextMenuActions.onArrange!('back') });
          }
          if (contextMenuActions.onFlip) {
            entries.push({ kind: 'item', id: 'flip-h', label: 'Flip Horizontal', onSelect: () => contextMenuActions.onFlip!('horizontal') });
            entries.push({ kind: 'item', id: 'flip-v', label: 'Flip Vertical', onSelect: () => contextMenuActions.onFlip!('vertical') });
          }
          if (canConvertToPath && contextMenuActions.onConvertToPath) {
            entries.push({ kind: 'item', id: 'to-path', label: 'Convert to Editable Path', onSelect: contextMenuActions.onConvertToPath });
          }

          entries.push({ kind: 'divider', id: 'div-select' });
          entries.push({ kind: 'header', id: 'hdr-select', label: 'Select & Draw Mode' });
          entries.push({ kind: 'item', id: 'sim-fill', label: 'Select Same Fill', onSelect: () => contextMenuActions.onSelectSimilar('fill') });
          entries.push({ kind: 'item', id: 'sim-stroke', label: 'Select Same Stroke', onSelect: () => contextMenuActions.onSelectSimilar('stroke') });
          entries.push({ kind: 'item', id: 'sim-type', label: 'Select Same Type', onSelect: () => contextMenuActions.onSelectSimilar('type') });
          entries.push({ kind: 'item', id: 'invert', label: 'Invert Selection', shortcut: ['Mod', 'Shift', 'I'], onSelect: contextMenuActions.onInvertSelection });
          entries.push({ kind: 'item', id: 'deselect', label: 'Deselect', shortcut: ['Esc'], onSelect: contextMenuActions.onDeselect });

          if (primarySelected) {
            entries.push({ kind: 'divider', id: 'div-drawmode' });
            for (const item of [
              { id: 'normal', label: 'Draw Normal' },
              { id: 'inside', label: 'Draw Inside' },
              { id: 'outside', label: 'Draw Outside' },
            ] as const) {
              entries.push({
                kind: 'item',
                id: `draw-${item.id}`,
                label: item.label,
                active: activeDrawMode === item.id,
                onSelect: () => contextMenuActions.onSetDrawMode(item.id),
              });
            }
            if (hasOutsideTargets) {
              entries.push({
                kind: 'item',
                id: 'perm-sub',
                label: 'Permanent Subtract (Pathfinder)',
                tone: 'accent',
                onSelect: contextMenuActions.onPermanentSubtractOutside,
              });
            }
          }

          entries.push({ kind: 'divider', id: 'div-state' });
          if (contextMenuActions.onToggleVisible) {
            entries.push({ kind: 'item', id: 'toggle-vis', label: primarySelected?.visible === false ? 'Show Layer' : 'Hide Layer', shortcut: ['Mod', 'Shift', 'H'], onSelect: contextMenuActions.onToggleVisible });
          }
          if (contextMenuActions.onToggleLock) {
            entries.push({ kind: 'item', id: 'toggle-lock', label: primarySelected?.locked ? 'Unlock Layer' : 'Lock Layer', shortcut: ['Mod', 'Shift', 'L'], onSelect: contextMenuActions.onToggleLock });
          }
          if (contextMenuActions.onRemoveFromCanvas) {
            entries.push({
              kind: 'item',
              id: 'remove-canvas',
              label: 'Remove from Canvas',
              shortcut: ['Delete'],
              tone: 'danger',
              onSelect: contextMenuActions.onRemoveFromCanvas,
            });
          }
        } else {
          // Empty canvas / pasteboard right-click menu
          entries.push({
            kind: 'header',
            id: 'hdr-canvas',
            label: workspace === 'component' ? 'Component Canvas' : 'Canvas',
            meta: `${Math.round(zoom * 100)}%`,
          });
          if (contextMenuActions.onPaste) {
            entries.push({
              kind: 'item',
              id: 'paste',
              label: 'Paste Here',
              shortcut: ['Mod', 'V'],
              disabled: contextMenuActions.canPaste === false,
              onSelect: contextMenuActions.onPaste,
            });
          }
          if (contextMenuActions.onSelectAll) {
            entries.push({
              kind: 'item',
              id: 'select-all',
              label: 'Select All Layers',
              shortcut: ['Mod', 'A'],
              disabled: canvasNodes.length === 0,
              onSelect: contextMenuActions.onSelectAll,
            });
          }
          if (hasSelection) {
            entries.push({
              kind: 'item',
              id: 'deselect',
              label: 'Deselect All',
              shortcut: ['Esc'],
              onSelect: contextMenuActions.onDeselect,
            });
          }

          if (contextMenuActions.onQuickAdd) {
            entries.push({ kind: 'divider', id: 'div-add' });
            entries.push({ kind: 'header', id: 'hdr-add', label: 'Quick Add' });
            entries.push({ kind: 'item', id: 'add-rect', label: 'Add Rectangle', shortcut: ['R'], onSelect: () => contextMenuActions.onQuickAdd!('rect') });
            entries.push({ kind: 'item', id: 'add-ellipse', label: 'Add Circle / Ellipse', shortcut: ['O'], onSelect: () => contextMenuActions.onQuickAdd!('ellipse') });
            entries.push({ kind: 'item', id: 'add-tri', label: 'Add Triangle', shortcut: ['Shift', 'T'], onSelect: () => contextMenuActions.onQuickAdd!('triangle') });
            entries.push({ kind: 'item', id: 'add-text', label: 'Add Text', shortcut: ['T'], onSelect: () => contextMenuActions.onQuickAdd!('text') });
            if (workspace === 'main') {
              entries.push({ kind: 'item', id: 'add-frame', label: 'Add Frame', shortcut: ['F'], onSelect: () => contextMenuActions.onQuickAdd!('frame') });
            }
          }

          if (contextMenuActions.onChangeBackground) {
            entries.push({ kind: 'divider', id: 'div-bg' });
            entries.push({ kind: 'header', id: 'hdr-bg', label: 'Canvas Background' });
            entries.push({
              kind: 'item',
              id: 'bg-trans',
              label: 'Transparent Checkerboard',
              active: document.background === '#00000000' || document.background === 'transparent',
              onSelect: () => contextMenuActions.onChangeBackground!('#00000000'),
            });
            entries.push({
              kind: 'item',
              id: 'bg-white',
              label: 'Clean White (#FFFFFF)',
              active: document.background.toUpperCase() === '#FFFFFF',
              onSelect: () => contextMenuActions.onChangeBackground!('#FFFFFF'),
            });
            entries.push({
              kind: 'item',
              id: 'bg-dark',
              label: 'Studio Dark (#111827)',
              active: document.background.toUpperCase() === '#111827',
              onSelect: () => contextMenuActions.onChangeBackground!('#111827'),
            });
          }

          if (contextMenuActions.onResetView) {
            entries.push({ kind: 'divider', id: 'div-view' });
            entries.push({
              kind: 'item',
              id: 'reset-zoom',
              label: 'Reset Zoom to 100%',
              shortcut: ['Mod', '0'],
              onSelect: contextMenuActions.onResetView,
            });
          }
        }

        return (
          <StudioContextMenu
            position={{ x: contextMenu.x, y: contextMenu.y }}
            ariaLabel={showObjectMenu ? 'Canvas object actions' : 'Canvas actions'}
            entries={entries}
            testId="canvas-context-menu"
            onClose={() => setContextMenu(null)}
          />
        );
      })()}
    </div>
  );
}
