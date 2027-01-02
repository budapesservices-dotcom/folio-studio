import { resolveNodeEffectiveSvgTransform } from './transformUtils';
import { computeTextVerticalOffset, wrapTextLines } from '../../core/document/typography';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import type { JSX } from 'preact';
import type { AnchorRef, ComponentDefinition, DesignNode, PathNode, TextNode } from '../../core/document/types';
import { getBreakpointCanvasWidth } from '../layout/autoLayout';
import {
  createToolOperation,
  extractToolOperationsFromTransition,
  type ToolOperation,
} from '../../core/tools/operationContract';
import { buildCanvasPointerInput, computeEditorPasteboardInsets, toCanvasPoint } from './canvasHelpers';
import { hitTestStack } from './hitTest';
import { hitTestVectorHandles, shouldHitTestVectorHandles } from './vectorHandleHitTest';
import { CanvasInteractiveOverlays, type HoveredAutoLayoutHandle } from './CanvasOverlays';
import { CanvasSceneLayer } from './CanvasSceneLayer';
import { getCanvasAnimationFrameScopeKey, subscribeCanvasAnimationFrame } from './animationFrameBridge';
import { areSnapGuidesEqual, type SnapGuide } from './geometry';
import {
  evaluateToolOperation,
  evaluateToolOperationBatch,
  type ValidatedToolOperation,
} from './geometryEngine';
import { getLoadedStudioTool, loadStudioTool } from './tools/studioRegistry';
import { deriveActiveAnchorFromSelection, reconcileSelectedAnchorsForSelection } from './tools/select';
import {
  createGestureSessionController,
  registerActiveCanvasGestureBridge,
  type GestureAbortReason,
  type GestureSessionController,
} from './gestureSessionGate';
import { preloadVectorDrawingEngine } from './tools/vectorDrawingLoader';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  isAnimationCanvasToolId,
  type CanvasToolContext,
  type CanvasToolId,
  type CanvasToolPointerInput,
  type CanvasToolSession,
  type CanvasToolTransition,
  isCanvasToolSessionOwnedByTool,
} from './tools/types';
import { StudioContextMenu } from '../../shared/ui/StudioContextMenu';
import { getPrototypeNodePathDelta } from './canvasTypes';
import {
  type CanvasContextMenuActions,
  type CanvasProps,
  type CanvasPrototypeEvent,
  type InlineTextEditState,
} from './canvasTypes';
import { buildCanvasContextMenuEntries } from './canvasContextMenuBuilder';
import { useCanvasSceneData } from './useCanvasSceneData';
import { useCanvasViewportPanZoom } from './useCanvasViewportPanZoom';
import { useCanvasRigInteractions } from './useCanvasRigInteractions';
import { useCanvasMotionPathInteractions } from './useCanvasMotionPathInteractions';
import { useCanvasOverlayDerivatives } from './useCanvasOverlayDerivatives';
import { getCanvasArtboardCaptionStyle } from './canvasCaptionMetrics';
import { CanvasBottomHeightBar, ViewportFoldGuide } from './pageHeight';
import { resolveCoalescedPointerEvents, shouldSkipShapeAwareHitTest } from './lasso';
import './canvas.css';

export type { CanvasContextMenuActions };

const LazyGpuViewportLayer = lazy(() =>
  import('./gpu/GpuViewportLayer').then((m) => ({ default: m.GpuViewportLayer })),
);

const LazyMotionPathOverlay = lazy(() =>
  import('./MotionPathOverlay').then((m) => ({ default: m.MotionPathOverlay })),
);
const LazyBoneCanvasOverlay = lazy(() =>
  import('./BoneCanvasOverlay').then((m) => ({ default: m.BoneCanvasOverlay })),
);

type CanvasAnimationFrameDomModule = typeof import('./animationFrameDom');
let canvasAnimationFrameDomModule: CanvasAnimationFrameDomModule | null = null;
let canvasAnimationFrameDomPromise: Promise<CanvasAnimationFrameDomModule> | null = null;
type CanvasAnimationFrameDomArgs = Parameters<CanvasAnimationFrameDomModule['applyCanvasAnimationFrameToSvg']>;
let pendingCanvasAnimationFrameDomArgs: CanvasAnimationFrameDomArgs | null = null;

function componentTreeHasAnimatedWorkload(
  nodes: readonly DesignNode[],
  components: readonly ComponentDefinition[],
  visitedComponentIds: ReadonlySet<string> = new Set(),
): boolean {
  const componentById = new Map(components.map((component) => [component.id, component]));
  for (const node of nodes) {
    if (node.type !== 'component-instance' || visitedComponentIds.has(node.componentId)) continue;
    const component = componentById.get(node.componentId);
    if (!component) continue;
    if (
      Boolean(component.document.rigs?.length) ||
      Boolean(component.animations?.some((clip) =>
        clip.tracks.length > 0 || (clip.boneTracks?.length ?? 0) > 0,
      ))
    ) return true;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(component.id);
    if (componentTreeHasAnimatedWorkload(component.document.nodes, components, nextVisited)) return true;
  }
  return false;
}

/** Load the imperative animation patcher only when an animation frame is first published. */
function reportCanvasAnimationFrameRuntimeError(error: unknown): void {
  console.error('[FOLIO] Unable to apply canvas animation frame.', error);
}

function applyCanvasAnimationFrameToSvgLazy(
  ...args: Parameters<CanvasAnimationFrameDomModule['applyCanvasAnimationFrameToSvg']>
): void {
  if (canvasAnimationFrameDomModule) {
    void canvasAnimationFrameDomModule.applyCanvasAnimationFrameToSvg(...args).catch(reportCanvasAnimationFrameRuntimeError);
    return;
  }
  // Keep only the newest frame while the optional runtime chunk is in flight.
  // Replaying every queued frame after download would create a burst of stale DOM writes.
  pendingCanvasAnimationFrameDomArgs = args;
  if (!canvasAnimationFrameDomPromise) {
    canvasAnimationFrameDomPromise = import('./animationFrameDom').then((module) => {
      canvasAnimationFrameDomModule = module;
      const pendingArgs = pendingCanvasAnimationFrameDomArgs;
      pendingCanvasAnimationFrameDomArgs = null;
      if (pendingArgs) {
        void module.applyCanvasAnimationFrameToSvg(...pendingArgs).catch(reportCanvasAnimationFrameRuntimeError);
      }
      return module;
    }).catch((error: unknown) => {
      canvasAnimationFrameDomPromise = null;
      console.error('[FOLIO] Unable to load canvas animation runtime.', error);
      throw error;
    });
  }
  void canvasAnimationFrameDomPromise.catch(() => {
    // The promise is reset above so a later frame can retry after a transient chunk failure.
  });
}

export function Canvas({
  document,
  canonicalDocument,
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
  onUpdateDocumentHeight,
  onCommitDocumentHeight,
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
  prototypeMode = 'edit',
  onPrototypeEvent,
  instanceRigPosesByPath,
  rigEditor,
  workspaceOverlay,
}: CanvasProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const prototypeClickTimerRef = useRef<number | null>(null);
  const prototypePointerClickFallbackTimerRef = useRef<number | null>(null);
  const prototypeHoverPathRef = useRef<{ nodePath: string[]; instancePath?: string } | null>(null);
  const prototypePointerDownRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    nodePath: string[];
    instancePath?: string;
  } | null>(null);
  const [nodeLogicFrameActive, setNodeLogicFrameActive] = useState(false);
  const [, setAnimationRuntimeRevision] = useState(0);
  const nodeLogicFrameActiveRef = useRef(false);
  const animationDocumentRef = useRef(document);
  animationDocumentRef.current = document;
  const animationNodeOverridesRef = useRef(nodeOverrides);
  animationNodeOverridesRef.current = nodeOverrides;
  const animationComponentsRef = useRef(components);
  animationComponentsRef.current = components;
  const animationTokensRef = useRef(designTokens);
  animationTokensRef.current = designTokens;
  const animationInstanceRigPosesRef = useRef(instanceRigPosesByPath);
  animationInstanceRigPosesRef.current = instanceRigPosesByPath;
  const animationFrameScopeKey = workspace === 'main' || workspace === 'component'
    ? getCanvasAnimationFrameScopeKey(workspace, document.id)
    : null;
  const hasAnimatedComponentWorkload = componentTreeHasAnimatedWorkload(document.nodes, components);
  const shouldWarmPreloadAnimationRuntime =
    Boolean(document.rigs?.length) || hasAnimatedComponentWorkload || Boolean(motionPaths?.length);

  useEffect(() => {
    if (!shouldWarmPreloadAnimationRuntime) return;
    let cancelled = false;
    void import('./animationFrameDom')
      .then((module) => {
        if (cancelled) return;
        return module.preloadCanvasAnimationFrameRuntime({
          componentWorkload: hasAnimatedComponentWorkload,
        }).then(() => {
          if (!cancelled && hasAnimatedComponentWorkload) {
            setAnimationRuntimeRevision((revision) => revision + 1);
          }
        });
      })
      .catch(reportCanvasAnimationFrameRuntimeError);
    return () => {
      cancelled = true;
    };
  }, [shouldWarmPreloadAnimationRuntime, hasAnimatedComponentWorkload]);

  useEffect(() => () => {
    if (prototypeClickTimerRef.current !== null) {
      window.clearTimeout(prototypeClickTimerRef.current);
      prototypeClickTimerRef.current = null;
    }
    if (prototypePointerClickFallbackTimerRef.current !== null) {
      window.clearTimeout(prototypePointerClickFallbackTimerRef.current);
      prototypePointerClickFallbackTimerRef.current = null;
    }
    prototypePointerDownRef.current = null;
  }, []);

  useLayoutEffect(() => {
    if (!animationFrameScopeKey) return;
    return subscribeCanvasAnimationFrame(animationFrameScopeKey, (frame) => {
      const nextNodeLogicFrameActive = Boolean(frame?.nodeLogicActive);
      if (nodeLogicFrameActiveRef.current !== nextNodeLogicFrameActive) {
        nodeLogicFrameActiveRef.current = nextNodeLogicFrameActive;
        setNodeLogicFrameActive(nextNodeLogicFrameActive);
      }
      if (!frame) return;
      applyCanvasAnimationFrameToSvgLazy(
        svgRef.current,
        animationDocumentRef.current,
        frame,
        animationNodeOverridesRef.current,
        animationComponentsRef.current,
        animationTokensRef.current,
        animationInstanceRigPosesRef.current,
      );
    });
  }, [animationFrameScopeKey]);
  const scrollAreaRef = useRef<HTMLDivElement | null>(null);
  const inlineTextInputRef = useRef<HTMLTextAreaElement | null>(null);
  const inlineTextCompositionRef = useRef(false);
  const previewRef = useRef<DesignNode[] | null>(null);
  const [previewNodes, setPreviewNodes] = useState<DesignNode[] | null>(null);
  const [previewCreateNodes, setPreviewCreateNodes] = useState<DesignNode[] | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [isImageFileDragOver, setIsImageFileDragOver] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; hasObjectContext: boolean } | null>(null);
  const toolSessionRef = useRef<CanvasToolSession | null>(null);
  const [toolSession, setToolSession] = useState<CanvasToolSession | null>(null);
  const [resolvedToolId, setResolvedToolId] = useState<CanvasToolId | null>(() =>
    getLoadedStudioTool(toolId) ? toolId : null,
  );
  const [toolLoadFailed, setToolLoadFailed] = useState(false);
  const onToolNoticeRef = useRef(onToolNotice);
  onToolNoticeRef.current = onToolNotice;

  useEffect(() => {
    if (getLoadedStudioTool(toolId)) {
      setResolvedToolId(toolId);
      setToolLoadFailed(false);
      return;
    }

    let cancelled = false;
    setResolvedToolId(null);
    setToolLoadFailed(false);
    void loadStudioTool(toolId)
      .then(() => {
        if (!cancelled) setResolvedToolId(toolId);
      })
      .catch(() => {
        if (cancelled) return;
        setToolLoadFailed(true);
        onToolNoticeRef.current?.(
          'Could not load the ' + toolId + ' tool. Switch tools and try again.',
        );
      });

    return () => { cancelled = true; };
  }, [toolId]);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [altHeld, setAltHeld] = useState(false);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [inlineTextEdit, setInlineTextEdit] = useState<InlineTextEditState | null>(null);
  const [customPivot, setCustomPivot] = useState<{ x: number; y: number } | null>(null);
  const [selectedAnchors, setSelectedAnchors] = useState<readonly AnchorRef[]>([]);
  const [legacyActiveAnchor, setLegacyActiveAnchor] = useState<{ nodeId: string; pointIndex: number; contourId?: string; pointId?: string } | null>(null);
  const setActiveAnchor = (next: { nodeId: string; pointIndex: number; contourId?: string; pointId?: string } | null) => {
    setLegacyActiveAnchor(next);
    if (!next) {
      setSelectedAnchors([]);
    } else if (next.contourId && next.pointId) {
      setSelectedAnchors([{ nodeId: next.nodeId, contourId: next.contourId, pointId: next.pointId }]);
    }
  };
  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number } | null>(null);
  const [hoverNodeId, setHoverNodeId] = useState<string | null>(null);
  const [hoveredAutoLayoutHandle, setHoveredAutoLayoutHandle] = useState<HoveredAutoLayoutHandle>(null);
  const lastPointerRef = useRef<{ point: { x: number; y: number } | null; nodeId: string | null }>({
    point: null,
    nodeId: null,
  });
  const lastActivePointerInputRef = useRef<CanvasToolPointerInput | null>(null);
  const capturedPointerRef = useRef<{ svg: SVGSVGElement; pointerId: number } | null>(null);
  // A browser may revoke capture mid-gesture. Permit one active-pointer recovery per gesture.
  const lostPointerCaptureRecoveryRef = useRef<number | null>(null);
  const pendingInlineEditRef = useRef<InlineTextEditState | null>(null);
  const prevDocumentIdRef = useRef<string>(document.id);

  // High-frequency pointer-move RAF coalescing refs (120Hz–240Hz input protection)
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
  const emitViewportUpdateRef = useRef<(update: { pan?: { x: number; y: number }; zoom?: number }) => void>(() => {});
  const processPointerMoveRef = useRef<(
    input: CanvasToolPointerInput,
    svg: SVGSVGElement,
    pointerId: number,
  ) => void>(() => {});

  const cancelPendingPointerFrames = () => {
    if (typeof cancelAnimationFrame === 'function' && pointerMoveRafRef.current !== null) {
      cancelAnimationFrame(pointerMoveRafRef.current);
    }
    pointerMoveRafRef.current = null;
    pendingPointerMoveRef.current = null;
    pendingFreehandQueueRef.current = [];
  };

  useEffect(() => () => cancelPendingPointerFrames(), []);

  const capturePointer = (svg: SVGSVGElement, pointerId: number) => {
    try {
      svg.setPointerCapture(pointerId);
      capturedPointerRef.current = { svg, pointerId };
    } catch {
      // Pointer capture can fail when the browser cancels the initiating pointer.
    }
  };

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

  const effectiveDocWidth = useMemo(
    () => (workspace === 'main' ? getBreakpointCanvasWidth(document.width, activeBreakpoint) : document.width),
    [workspace, document.width, activeBreakpoint],
  );

  const {
    isPanning,
    renderedSvgWidth,
    canvasUnitsPerPixel,
    invZoom,
    handleWheel,
    handlePanPointerDown,
    handlePanPointerMove,
    finishPan,
    cancelPan,
    resetPanSession,
    revertPanOnEscape,
  } = useCanvasViewportPanZoom({
    svgRef,
    effectiveDocWidth,
    zoom,
    pan,
    spaceHeld,
    toolSessionRef,
    emitViewportUpdateRef,
  });

  const {
    draftCreateBone,
    hoveredBoneId,
    hoveredRigNodeId,
    hasActiveRigDrag,
    rollbackActiveRigDrag,
    clearRigHover,
    handleRigPointerDown,
    handleRigPointerMove,
    handleRigPointerUp,
    handleRigPointerCancel,
    handleRigLostPointerCapture,
  } = useCanvasRigInteractions({
    rigEditor,
    toolId,
    documentId: document.id,
    onSelectionChange,
    capturePointer,
    releaseCapturedPointer,
  });

  const {
    clearMotionPathDrag,
    handleMotionPathPointerDown,
    handleMotionPathPointerMove,
    handleMotionPathPointerEnd,
    handleMotionPathDoubleClick,
    handleMotionPathKeyDown,
  } = useCanvasMotionPathInteractions({
    motionPaths,
    selectedMotionPathPoint,
    onSelectMotionPathPoint,
    onUpdateMotionPath,
    showMorphCorrespondence,
    onPickMorphStartVertex,
    capturePointer,
    releaseCapturedPointer,
  });

  const selectionKey = selectedNodeIds.join(',');

  const gestureControllerRef = useRef<GestureSessionController | null>(null);
  if (!gestureControllerRef.current) {
    gestureControllerRef.current = createGestureSessionController(document.id);
  }
  const prevDocumentNodesRef = useRef<readonly DesignNode[]>(document.nodes);
  if (
    prevDocumentNodesRef.current !== document.nodes ||
    gestureControllerRef.current.getState().documentId !== document.id
  ) {
    const nodesChanged = prevDocumentNodesRef.current !== document.nodes;
    prevDocumentNodesRef.current = document.nodes;
    gestureControllerRef.current.syncDocument(document.id, nodesChanged);
  }

  const abortActiveGesture = (reason: GestureAbortReason): boolean => {
    return (
      gestureControllerRef.current?.abortActiveGesture(
        reason,
        releaseCapturedPointer,
        () => {
          cancelPendingPointerFrames();
          toolSessionRef.current = null;
          lastActivePointerInputRef.current = null;
          setToolSession(null);
          previewRef.current = null;
          setPreviewNodes(null);
          setPreviewCreateNodes(null);
          setGuides([]);
        },
      ) ?? false
    );
  };
  const abortActiveGestureRef = useRef(abortActiveGesture);
  abortActiveGestureRef.current = abortActiveGesture;

  useEffect(
    () =>
      registerActiveCanvasGestureBridge({
        hasActiveGesture: () =>
          Boolean(toolSessionRef.current) || Boolean(gestureControllerRef.current?.hasActiveGesture()),
        abortActiveGesture: (reason) => abortActiveGestureRef.current(reason),
      }),
    [],
  );

  const updateToolSession = (next: CanvasToolSession | null) => {
    const hadSession = toolSessionRef.current !== null;
    toolSessionRef.current = next;
    if (!hadSession && next) {
      gestureControllerRef.current?.beginGesture();
    } else if (hadSession && !next) {
      gestureControllerRef.current?.endGesture();
    }
    if (!next) {
      lostPointerCaptureRecoveryRef.current = null;
      lastActivePointerInputRef.current = null;
      releaseCapturedPointer();
    }
    setToolSession(next);
  };

  useLayoutEffect(() => {
    const docChanged = prevDocumentIdRef.current !== document.id;
    prevDocumentIdRef.current = document.id;
    rollbackActiveRigDrag(undefined, { toolId, documentId: document.id });
    if (!hasActiveRigDrag()) {
      if (!abortActiveGesture(docChanged ? 'document-change' : 'tool-change')) {
        releaseCapturedPointer();
        updateToolSession(null);
      }
    }
    lastActivePointerInputRef.current = null;
    resetPanSession();
    previewRef.current = null;
    setPreviewNodes(null);
    setPreviewCreateNodes(null);
    setGuides([]);
    if (docChanged) setActiveAnchor(null);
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

  const syncActiveSessionModifiersRef = useRef<(event: KeyboardEvent) => void>(() => {});
  const nudgeFlushTimerRef = useRef<number | null>(null);
  const hasOpenNudgeGroupRef = useRef(false);
  const selectedAnchorsKey = selectedAnchors
    .map((anchor) => `${anchor.nodeId}:${anchor.contourId}:${anchor.pointId}`)
    .join(',');
  const flushPendingNudge = () => {
    if (nudgeFlushTimerRef.current !== null) {
      window.clearTimeout(nudgeFlushTimerRef.current);
      nudgeFlushTimerRef.current = null;
    }
    if (!hasOpenNudgeGroupRef.current) return;
    hasOpenNudgeGroupRef.current = false;
    onCommitDocumentHeight?.();
  };

  const flushPendingNudgeRef = useRef(flushPendingNudge);
  flushPendingNudgeRef.current = flushPendingNudge;

  // Close an open nudge history group before anchor selection, node selection, document, or active tool changes.
  useLayoutEffect(() => {
    flushPendingNudgeRef.current();
  }, [selectedAnchorsKey, selectionKey, document.id, toolId]);

  useEffect(() => () => flushPendingNudgeRef.current(), []);

  // Flush synchronously in capture phase so Undo/Redo observes the nudge commit first
  // without interfering with P0.1 Abort-First when a pointer gesture is active.
  useEffect(() => {
    const handleHistoryShortcut = (event: KeyboardEvent) => {
      if (toolSessionRef.current !== null) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') flushPendingNudgeRef.current();
    };
    window.addEventListener('keydown', handleHistoryShortcut, true);
    return () => window.removeEventListener('keydown', handleHistoryShortcut, true);
  }, []);

  const blurCleanupRef = useRef<() => void>(() => {});
  blurCleanupRef.current = () => {
    flushPendingNudge();
    setSpaceHeld(false);
    setAltHeld(false);
    setShiftHeld(false);
    resetPanSession();
    clearMotionPathDrag();
    lastActivePointerInputRef.current = null;
    rollbackActiveRigDrag();
    if (!abortActiveGesture('blur')) {
      releaseCapturedPointer();
      updateToolSession(null);
    }
    previewRef.current = null;
    setPreviewNodes(null);
    setPreviewCreateNodes(null);
    setGuides([]);
  };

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
      blurCleanupRef.current();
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

  // Interact Mode is a runtime preview surface, not an editor gesture surface.
  // End any in-flight edit gesture once when the mode changes; pointer movement
  // itself remains outside Preact state and outside this effect.
  useEffect(() => {
    if (prototypeMode !== 'interact') {
      prototypeHoverPathRef.current = null;
      return;
    }
    cancelPendingPointerFrames();
    clearMotionPathDrag();
    rollbackActiveRigDrag();
    releaseCapturedPointer();
    updateToolSession(null);
    updatePreview(null);
    setPreviewCreateNodes(null);
    setGuides([]);
    setActiveAnchor(null);
    setHoverPoint(null);
    setHoverNodeId(null);
    setHoveredAutoLayoutHandle(null);
    setContextMenu(null);
    setIsImageFileDragOver(false);
    if (prototypeClickTimerRef.current !== null) {
      window.clearTimeout(prototypeClickTimerRef.current);
      prototypeClickTimerRef.current = null;
    }
  }, [prototypeMode]);

  const {
    assetById,
    assetCacheRevision,
    staticSceneData,
    isolatedPreviewIdSet,
    isolatedPreviewNodes,
    canvasNodes,
    nodeById,
    layerStates,
    clipMaskMap,
    frameClipMap,
    visibleRenderNodes,
    selectableNodes,
    spatialIndex,
    sceneCanvasNodes,
    sceneNodeById,
    sceneClipMaskMap,
    sceneFrameClipMap,
    sceneVisibleRenderNodes,
    culledRenderNodes,
    gpuHybridActive,
    gpuViewportRect,
    componentById,
    maskPrefix,
    selectedNodes,
    selectionBounds,
    selectedPathNodes,
    shapeBuilderHoverArrangement,
    effectiveDocHeight,
    pageHeightMetrics,
  } = useCanvasSceneData({
    document,
    workspace,
    components,
    assets,
    designTokens,
    activeBreakpoint,
    effectiveDocWidth,
    selectedNodeIds,
    toolId,
    previewNodes,
    zoom,
    pan,
    renderedSvgWidth,
    scrollAreaRef,
    svgRef,
    rendererMode: prototypeMode === 'interact' || nodeLogicFrameActive ? 'svg-dom' : rendererMode,
    onGpuMetrics,
    nodeOverrides,
  });

  // Reconcile anchor references against the current selected PathNodes rather than
  // clearing them whenever the object selection changes. This preserves selected
  // anchors when Anchor Lasso selects its owning paths and the user switches to
  // Direct Selection, while pruning refs when a path/point is no longer selected.
  const anchorSelectionDocumentIdRef = useRef(document.id);
  const selectedPathNodeKey = selectedPathNodes.map((node) => node.id).join('\\0');
  useEffect(() => {
    const documentChanged = anchorSelectionDocumentIdRef.current !== document.id;
    anchorSelectionDocumentIdRef.current = document.id;
    setCustomPivot(null);
    setLegacyActiveAnchor(null);
    setSelectedAnchors((current) =>
      documentChanged ? [] : reconcileSelectedAnchorsForSelection(current, selectedPathNodes),
    );
    setHoveredAutoLayoutHandle(null);
  }, [selectionKey, document.id, document.nodes, selectedPathNodeKey]);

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
    toolId === 'direct-selection' ||
    (altHeld && Boolean(selectionBounds) && toolId === 'select');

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
  const toolReady =
    resolvedToolId === toolId && getLoadedStudioTool(toolId) !== null && !toolLoadFailed;
  const activeTool = toolReady
    ? getLoadedStudioTool(toolId)!
    : getLoadedStudioTool('select')!;

  // Direct Selection must hit-test any editable Path, not only Paths already selected.
  // This keeps first-click Anchor editing immediate while the spatial index limits per-pointer work.
  const directSelectionPathById = useMemo(() => {
    const paths = new Map<string, PathNode>();
    if (toolId !== 'direct-selection') return paths;
    for (const node of selectableNodes) {
      if (node.type !== 'path' || node.visible === false || node.onCanvas === false) continue;
      const state = layerStates.get(node.id);
      if (state && (!state.visible || state.locked)) continue;
      paths.set(node.id, node);
    }
    return paths;
  }, [toolId, selectableNodes, layerStates]);

  const directSelectionOverlayPaths = useMemo(() => {
    if (toolId !== 'direct-selection' || !hoverNodeId) return selectedPathNodes;
    const hoveredPath = directSelectionPathById.get(hoverNodeId);
    if (!hoveredPath || selectedPathNodes.some((node) => node.id === hoveredPath.id)) return selectedPathNodes;
    return [...selectedPathNodes, hoveredPath];
  }, [toolId, hoverNodeId, directSelectionPathById, selectedPathNodes]);

  const resolveDirectSelectionHitPaths = (
    point: { x: number; y: number },
    preferredNodeId?: string | null,
  ): PathNode[] => {
    const candidateIds = spatialIndex.queryPoint(point.x, point.y, Math.max(8, 16 * invZoom));
    const candidates: PathNode[] = [];
    const seen = new Set<string>();
    const addPath = (nodeId: string) => {
      if (seen.has(nodeId)) return;
      const node = directSelectionPathById.get(nodeId);
      if (!node) return;
      seen.add(nodeId);
      candidates.push(node);
    };
    for (const node of selectedPathNodes) addPath(node.id);
    for (const nodeId of candidateIds) addPath(nodeId);
    if (preferredNodeId) addPath(preferredNodeId);
    return candidates;
  };

  const activeAnchor = useMemo(
    () =>
      selectedAnchors.length > 0
        ? deriveActiveAnchorFromSelection(selectedAnchors, canvasNodes)
        : legacyActiveAnchor,
    [selectedAnchors, canvasNodes, legacyActiveAnchor],
  );

  const hoveredAnchor = useMemo(() => {
    if (toolId !== 'direct-selection' || !hoverPoint || toolSession || directSelectionOverlayPaths.length === 0) {
      return null;
    }
    return hitTestVectorHandles(hoverPoint, directSelectionOverlayPaths, { zoom, nodeById });
  }, [toolId, hoverPoint, toolSession, directSelectionOverlayPaths, zoom, nodeById]);

  const createToolContext = (): CanvasToolContext => ({
    document,
    canonicalDocument: canonicalDocument ?? document,
    canvasNodes,
    selectableNodes,
    otherNodes: selectableNodes,
    selectedNodeIds,
    selectedNodes,
    selectionBounds,
    zoom,
    canvasUnitsPerPixel,
    effectiveDocWidth,
    activeBreakpoint,
    spatialIndex: staticSceneData.spatialIndex,
    staticNodeById: staticSceneData.nodeById,
    childrenByParent: staticSceneData.childrenByParent,
    layerStates: staticSceneData.layerStates,
    pan,
    viewportWidth: scrollAreaRef.current?.clientWidth ?? effectiveDocWidth,
    session: toolSessionRef.current,
    toolOptions,
    workspace,
    designTokens,
    customPivot,
    selectedAnchors,
    activeAnchor,
    hoveredAnchor,
  });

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

  const handleLayerDragOver = (event: JSX.TargetedDragEvent<HTMLDivElement>) => {
    if (prototypeMode === 'interact') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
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
    if (prototypeMode === 'interact') {
      setIsImageFileDragOver(false);
      return;
    }
    if (!isImageFileDragOver) return;
    const related = event.relatedTarget as Node | null;
    if (!related || !event.currentTarget.contains(related)) {
      setIsImageFileDragOver(false);
    }
  };

  const handleLayerDrop = (event: JSX.TargetedDragEvent<HTMLDivElement>) => {
    if (prototypeMode === 'interact') {
      event.preventDefault();
      event.stopPropagation();
      setIsImageFileDragOver(false);
      return;
    }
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
      let canvasY = effectiveDocHeight * 0.5;
      const svg = svgRef.current;
      if (svg) {
        const rect = svg.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          canvasX = ((event.clientX - rect.left) / rect.width) * effectiveDocWidth;
          canvasY = ((event.clientY - rect.top) / rect.height) * effectiveDocHeight;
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
    const hits = hitTestStack(point, visibleRenderNodes, {
      strokeTolerance: tol,
      layerStates,
      candidateIds,
      nodeById,
    });
    return hits[0]?.id ?? null;
  };

  const createPointerInput = (event: JSX.TargetedPointerEvent<SVGSVGElement>): CanvasToolPointerInput => {
    let raw = buildCanvasPointerInput(event, scrollAreaRef.current);
    const anchorSession = toolSessionRef.current?.kind === 'anchor-edit'
      ? toolSessionRef.current
      : null;
    const lockedScreenToWorld = anchorSession?.screenToWorldAtStart;
    if (lockedScreenToWorld) {
      const [a, b, c, d, e, f] = lockedScreenToWorld;
      raw = {
        ...raw,
        point: {
          x: a * raw.clientX + c * raw.clientY + e,
          y: b * raw.clientX + d * raw.clientY + f,
        },
      };
    }
    // Freehand drawing/erasing doesn't need expensive per-move shape hit-testing while dragging
    if (toolSessionRef.current?.kind === 'freehand') {
      return raw;
    }
    const hasOtherHandleHit =
      raw.resizeHandle !== null || Boolean(raw.rotateHandle) || Boolean(raw.smartHandleHit);
    const directSelectionCandidates = toolId === 'direct-selection'
      ? resolveDirectSelectionHitPaths(raw.point, raw.anchorHit?.nodeId ?? raw.targetNodeId)
      : [];
    const directSelectAnchorHit = shouldHitTestVectorHandles(
      toolId,
      toolSessionRef.current?.kind,
      directSelectionCandidates.length,
      hasOtherHandleHit,
    )
      ? hitTestVectorHandles(raw.point, directSelectionCandidates, { zoom, nodeById })
      : null;
    // A rendered SVG marker is authoritative; geometry scanning is only a fallback.
    // In particular, never turn a valid Anchor down-event into an empty-canvas gesture.
    const effectiveAnchorHit = raw.anchorHit ?? directSelectAnchorHit;
    const effectiveRaw = toolId === 'direct-selection'
      ? {
          ...raw,
          anchorHit: effectiveAnchorHit,
          targetNodeId: effectiveAnchorHit?.nodeId ?? raw.targetNodeId ?? null,
        }
      : raw;
    if (
      !shouldSkipShapeAwareHitTest(toolId, toolSessionRef.current?.kind) &&
      effectiveRaw.resizeHandle === null &&
      !effectiveRaw.rotateHandle &&
      !effectiveRaw.smartHandleHit &&
      !effectiveRaw.anchorHit
    ) {
      const svgRect = event.currentTarget.getBoundingClientRect();
      const hasMeasuredViewport = svgRect.width > 1 && svgRect.height > 1;
      if (hasMeasuredViewport || gpuHybridActive) {
        const shapeHitId = resolveShapeAwareHitNodeId(effectiveRaw.point);
        return { ...effectiveRaw, targetNodeId: shapeHitId };
      }
    }
    return effectiveRaw;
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
    if (prototypeMode === 'interact') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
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
    const gestureCommitAllowed = gestureControllerRef.current?.canCommitActiveGesture() ?? true;
    if ('session' in transition) updateToolSession(transition.session ?? null);
    if (!gestureCommitAllowed) {
      updatePreview(null);
      setPreviewCreateNodes(null);
      setGuides([]);
      if (transition.preventDefault) sourceEvent?.preventDefault();
      return;
    }
    if ('previewNodes' in transition) updatePreview(transition.previewNodes ?? null);
    if ('previewCreateNodes' in transition) setPreviewCreateNodes(transition.previewCreateNodes ?? null);
    if ('customPivot' in transition) setCustomPivot(transition.customPivot ?? null);
    if ('selectedAnchors' in transition) {
      const nextAnchors = transition.selectedAnchors ?? [];
      setLegacyActiveAnchor(null);
      setSelectedAnchors(nextAnchors);
    } else if ('activeAnchor' in transition) {
      setActiveAnchor(transition.activeAnchor ?? null);
    }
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

  const getPrototypeInstancePathForPointer = (target: EventTarget | null): string | undefined => {
    const element = target instanceof Element ? target : null;
    return element?.closest('[data-folio-instance-path]')?.getAttribute('data-folio-instance-path') ?? undefined;
  };

  const getPrototypeNodePathForPointer = (target: EventTarget | null): string[] => {
    const root = svgRef.current;
    const element = target instanceof Element ? target : null;
    const path: string[] = [];
    let current: Element | null = element;
    while (current && current !== root) {
      const nodeId = current.getAttribute('data-node-id')
        ?? current.getAttribute('data-folio-instance-node-id');
      if (nodeId && !path.includes(nodeId)) path.push(nodeId);
      current = current.parentElement;
    }
    return path;
  };

  // Capture input before a child SVG layer can stop bubbling. The Canvas's
  // nested shape renderers own hit geometry, but Interact Mode owns activation.
  const handlePrototypePointerDownCapture = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (prototypeMode !== 'interact') return;
    if (event.button !== 0 || !event.isPrimary) {
      prototypePointerDownRef.current = null;
      return;
    }
    const nodePath = getPrototypeNodePathForPointer(event.target);
    prototypePointerDownRef.current = {
      pointerId: event.pointerId,
      clientX: event.clientX,
      clientY: event.clientY,
      nodePath,
      instancePath: getPrototypeInstancePathForPointer(event.target),
    };
    dispatchPrototypeEvent('pointerDown', nodePath, getPrototypeInstancePathForPointer(event.target));
  };

  const handlePrototypePointerUpCapture = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (prototypeMode !== 'interact') return;
    const pointerDown = prototypePointerDownRef.current;
    prototypePointerDownRef.current = null;
    if (!pointerDown || pointerDown.pointerId !== event.pointerId || event.button !== 0 || !event.isPrimary) return;
    dispatchPrototypeEvent('pointerUp', pointerDown.nodePath, pointerDown.instancePath);
    const moved = Math.hypot(
      event.clientX - pointerDown.clientX,
      event.clientY - pointerDown.clientY,
    );
    const nodePath = getPrototypeNodePathForPointer(event.target);
    const instancePath = getPrototypeInstancePathForPointer(event.target);
    const sameNode = pointerDown.nodePath[0] !== undefined && pointerDown.nodePath[0] === nodePath[0] &&
      pointerDown.instancePath === instancePath;
    if (moved > 5 || !sameNode || nodePath.length === 0) return;
    if (prototypePointerClickFallbackTimerRef.current !== null) {
      window.clearTimeout(prototypePointerClickFallbackTimerRef.current);
    }
    // Native click is preferred and cancels this fallback in capture phase. The
    // fallback covers browsers/input bridges that dispatch pointerup without click.
    prototypePointerClickFallbackTimerRef.current = window.setTimeout(() => {
      prototypePointerClickFallbackTimerRef.current = null;
      if (prototypeMode !== 'interact') return;
      onPrototypeEvent?.({ type: 'click', nodePath, ...(instancePath ? { instancePath } : {}) });
    }, 0);
  };

  const handlePrototypePointerCancelCapture = () => {
    prototypePointerDownRef.current = null;
    if (prototypePointerClickFallbackTimerRef.current !== null) {
      window.clearTimeout(prototypePointerClickFallbackTimerRef.current);
      prototypePointerClickFallbackTimerRef.current = null;
    }
  };

  const handlePointerDown = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (!toolSessionRef.current) lostPointerCaptureRecoveryRef.current = null;
    flushPendingNudge();
    if (prototypeMode === 'interact') {
      event.stopPropagation();
      return;
    }
    if (spaceHeld && !toolSessionRef.current) return;
    if ((event.target as Element)?.closest('.canvas-inline-text-editor')) return;
    if (inlineTextEdit) commitInlineText();

    if (handleMotionPathPointerDown(event)) return;
    if (handleRigPointerDown(event, resolveShapeAwareHitNodeId)) return;

    if (!toolReady) return;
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
    if (!toolReady) return;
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
    if (prototypeMode === 'interact') {
      event.stopPropagation();
      return;
    }
    const svg = event.currentTarget;
    const pointerId = event.pointerId;

    if (handleMotionPathPointerMove(event, svg)) return;
    if (handleRigPointerMove(event, svg, pointerId, resolveShapeAwareHitNodeId)) return;

    const isCoalescedStreamActive =
      toolSessionRef.current?.kind === 'freehand' ||
      toolSessionRef.current?.kind === 'lasso-selection';
    if (toolSessionRef.current) {
      event.preventDefault();
    }

    if (isCoalescedStreamActive) {
      const baseInput = createPointerInput(event);
      const coalesced = resolveCoalescedPointerEvents(event as unknown as PointerEvent);
      const samples: CanvasToolPointerInput[] = coalesced.map((ce) => ({
        ...baseInput,
        point: toCanvasPoint(svg, ce.clientX, ce.clientY),
        clientX: ce.clientX,
        clientY: ce.clientY,
      }));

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
    if (prototypeMode === 'interact') return;
    cancelPendingPointerFrames();
    lastPointerRef.current = { point: null, nodeId: null };
    setHoverPoint((prev) => (prev === null ? prev : null));
    setHoverNodeId((prev) => (prev === null ? prev : null));
    clearRigHover();
  };

  const finishPointer = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (prototypeMode === 'interact') {
      event.stopPropagation();
      return;
    }
    if (handleRigPointerUp(event)) return;
    if (handleMotionPathPointerEnd()) return;
    if (!toolReady) {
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
    if (prototypeMode === 'interact') {
      prototypePointerDownRef.current = null;
      if (prototypePointerClickFallbackTimerRef.current !== null) {
        window.clearTimeout(prototypePointerClickFallbackTimerRef.current);
        prototypePointerClickFallbackTimerRef.current = null;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (handleRigPointerCancel(event)) return;
    if (handleMotionPathPointerEnd()) return;
    if (!toolReady) {
      cancelPendingPointerFrames();
      releaseCapturedPointer();
      return;
    }
    cancelPendingPointerFrames();
    if (abortActiveGesture('pointercancel')) {
      return;
    }
    const input = createPointerInput(event);
    const transition = activeTool.onPointerCancel(input, createToolContext());
    applyToolTransition(transition, event.currentTarget, event.pointerId, event);
    releaseCapturedPointer();
    lastActivePointerInputRef.current = null;
  };

  const handleLostPointerCapture = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    handleRigLostPointerCapture(event);
    const activeSession = toolSessionRef.current;
    if (!activeSession) return;
    if (!('pointerId' in activeSession) || activeSession.pointerId !== event.pointerId) return;

    // A lost-capture notification can arrive while the physical pointer is still down.
    // Recover once before aborting so a transient browser capture loss cannot cancel a drag.
    if (
      event.buttons > 0 &&
      event.isPrimary &&
      event.currentTarget.isConnected &&
      lostPointerCaptureRecoveryRef.current !== event.pointerId
    ) {
      lostPointerCaptureRecoveryRef.current = event.pointerId;
      if (capturedPointerRef.current?.pointerId === event.pointerId) {
        capturedPointerRef.current = null;
      }
      capturePointer(event.currentTarget, event.pointerId);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) return;
      } catch {
        // Fall through to the normal abort path if capture cannot be verified.
      }
    }

    abortActiveGesture('lostpointercapture');
  };

  syncActiveSessionModifiersRef.current = (event: KeyboardEvent) => {
    const lastInput = lastActivePointerInputRef.current;
    if (!toolReady || !toolSessionRef.current || !lastInput) return;
    const syntheticInput: CanvasToolPointerInput = {
      ...lastInput,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    };
    lastActivePointerInputRef.current = syntheticInput;
    const transition = activeTool.onPointerMove(syntheticInput, createToolContext());
    applyToolTransition(transition);
  };

  const resolvePrototypeNodePath = (target: EventTarget | null): string[] =>
    getPrototypeNodePathForPointer(target);

  const dispatchPrototypeEvent = (
    type: CanvasPrototypeEvent['type'],
    nodePath: readonly string[],
    instancePath?: string,
  ) => {
    if (prototypeMode !== 'interact' || nodePath.length === 0) return;
    if (import.meta.env.MODE === 'test' && svgRef.current) {
      svgRef.current.setAttribute('data-prototype-last-event-type', type);
      svgRef.current.setAttribute('data-prototype-last-node-path', nodePath.join(','));
    }
    onPrototypeEvent?.({ type, nodePath, ...(instancePath ? { instancePath } : {}) });
  };

  const handlePrototypeClick = (event: JSX.TargetedMouseEvent<SVGSVGElement>) => {
    if (prototypeMode !== 'interact') return;
    if (prototypePointerClickFallbackTimerRef.current !== null) {
      window.clearTimeout(prototypePointerClickFallbackTimerRef.current);
      prototypePointerClickFallbackTimerRef.current = null;
    }
    event.preventDefault();
    event.stopPropagation();
    // Delay the single click long enough to distinguish the browser's native
    // double-click sequence. The timer is discrete UI input, not a frame loop.
    if (event.detail > 1) return;
    if (prototypeClickTimerRef.current !== null) window.clearTimeout(prototypeClickTimerRef.current);
    const nodePath = resolvePrototypeNodePath(event.target);
    prototypeClickTimerRef.current = window.setTimeout(() => {
      prototypeClickTimerRef.current = null;
      dispatchPrototypeEvent('click', nodePath, getPrototypeInstancePathForPointer(event.target));
    }, 220);
  };

  const updatePrototypeHoverPath = (target: EventTarget | null) => {
    if (prototypeMode !== 'interact') return;
    const nextNodePath = target ? resolvePrototypeNodePath(target) : [];
    const nextInstancePath = target ? getPrototypeInstancePathForPointer(target) : undefined;
    const previous = prototypeHoverPathRef.current;
    const previousNodePath = previous?.nodePath ?? [];
    const previousInstancePath = previous?.instancePath;
    const newlyExited = getPrototypeNodePathDelta(
      previousNodePath,
      nextNodePath,
      previousInstancePath,
      nextInstancePath,
    );
    const newlyEntered = getPrototypeNodePathDelta(
      nextNodePath,
      previousNodePath,
      nextInstancePath,
      previousInstancePath,
    );
    if (newlyExited.length > 0) dispatchPrototypeEvent('pointerLeave', newlyExited, previousInstancePath);
    if (newlyEntered.length > 0) dispatchPrototypeEvent('pointerEnter', newlyEntered, nextInstancePath);
    prototypeHoverPathRef.current = nextNodePath.length > 0
      ? { nodePath: [...nextNodePath], ...(nextInstancePath ? { instancePath: nextInstancePath } : {}) }
      : null;
  };

  const handlePrototypePointerOver = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    updatePrototypeHoverPath(event.target);
  };

  const handlePrototypePointerOut = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const related = event.relatedTarget instanceof Element && svgRef.current?.contains(event.relatedTarget)
      ? event.relatedTarget
      : null;
    updatePrototypeHoverPath(related);
  };

  const resolvePrototypeHoverTargetAtPoint = (
    clientX: number,
    clientY: number,
    fallback: EventTarget | null,
  ): EventTarget | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    // Pointer capture can keep event.target on the capture element even while
    // the cursor crosses other layers. Resolve the actual rendered hit target.
    const hit = window.document.elementFromPoint(clientX, clientY);
    if (hit) return svg.contains(hit) ? hit : null;
    return fallback instanceof Node && svg.contains(fallback) ? fallback : null;
  };

  const handlePrototypePointerMoveCapture = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    updatePrototypeHoverPath(resolvePrototypeHoverTargetAtPoint(event.clientX, event.clientY, event.target));
  };

  const handlePrototypeMouseMoveCapture = (event: JSX.TargetedMouseEvent<SVGSVGElement>) => {
    updatePrototypeHoverPath(resolvePrototypeHoverTargetAtPoint(event.clientX, event.clientY, event.target));
  };

  const handlePrototypePointerLeaveCapture = () => {
    updatePrototypeHoverPath(null);
  };

  const handlePrototypeMouseLeaveCapture = () => {
    updatePrototypeHoverPath(null);
  };

  useLayoutEffect(() => {
    if (prototypeMode !== 'interact') {
      prototypeHoverPathRef.current = null;
      return;
    }
    const updateFromGlobalMove = (event: MouseEvent | PointerEvent) => {
      updatePrototypeHoverPath(resolvePrototypeHoverTargetAtPoint(event.clientX, event.clientY, event.target));
    };
    const clearWhenLeavingCanvas = (event: MouseEvent | PointerEvent) => {
      const related = event.relatedTarget;
      const svg = svgRef.current;
      if (!(related instanceof Node) || !svg?.contains(related)) {
        updatePrototypeHoverPath(null);
      }
    };
    const handleMouseMove = (event: MouseEvent) => updateFromGlobalMove(event);
    const handlePointerMove = (event: PointerEvent) => updateFromGlobalMove(event);
    const handleMouseOut = (event: MouseEvent) => clearWhenLeavingCanvas(event);
    const handlePointerOut = (event: PointerEvent) => clearWhenLeavingCanvas(event);
    window.addEventListener('mousemove', handleMouseMove, true);
    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('mouseout', handleMouseOut, true);
    window.addEventListener('pointerout', handlePointerOut, true);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove, true);
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('mouseout', handleMouseOut, true);
      window.removeEventListener('pointerout', handlePointerOut, true);
      prototypeHoverPathRef.current = null;
    };
  }, [prototypeMode]);

  const handleDoubleClick = (event: JSX.TargetedMouseEvent<SVGSVGElement>) => {
    if (prototypeMode === 'interact') {
      if (prototypePointerClickFallbackTimerRef.current !== null) {
        window.clearTimeout(prototypePointerClickFallbackTimerRef.current);
        prototypePointerClickFallbackTimerRef.current = null;
      }
      event.preventDefault();
      event.stopPropagation();
      if (prototypeClickTimerRef.current !== null) {
        window.clearTimeout(prototypeClickTimerRef.current);
        prototypeClickTimerRef.current = null;
      }
      dispatchPrototypeEvent('doubleClick', resolvePrototypeNodePath(event.target), getPrototypeInstancePathForPointer(event.target));
      return;
    }
    if (handleMotionPathDoubleClick(event)) return;

    // Point-type editing belongs to the native dblclick event, not pointerdown.detail.
    if (toolId === 'direct-selection' && toolReady && activeTool.onDoubleClick) {
      const raw = buildCanvasPointerInput(
        event as unknown as JSX.TargetedPointerEvent<SVGSVGElement>,
        scrollAreaRef.current,
      );
      const candidates = resolveDirectSelectionHitPaths(raw.point, raw.anchorHit?.nodeId ?? raw.targetNodeId);
      const geometricHit = candidates.length > 0
        ? hitTestVectorHandles(raw.point, candidates, { zoom, nodeById })
        : null;
      const anchorHit = raw.anchorHit ?? geometricHit;
      if (anchorHit?.part === 'anchor') {
        const transition = activeTool.onDoubleClick({
          ...raw,
          pointerId: -1,
          detail: 2,
          anchorHit,
        }, createToolContext());
        applyToolTransition(transition, undefined, undefined, event);
        if (transition.preventDefault) event.preventDefault();
        return;
      }
    }

    const target = event.target as Element;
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
    if (prototypeMode === 'interact') return;
    if (inlineTextEdit) return;
    const targetEl = event.target instanceof Element ? event.target : null;
    if (
      (targetEl instanceof HTMLElement && targetEl.isContentEditable) ||
      targetEl?.matches('input, textarea, select, [contenteditable="true"]')
    ) {
      return;
    }

    if (handleMotionPathKeyDown(event)) return;
    if (!toolReady) {
      if (event.key === 'Escape' && revertPanOnEscape()) event.preventDefault();
      return;
    }

    if (event.key === 'Escape') {
      if (revertPanOnEscape()) {
        event.preventDefault();
        return;
      }
      const activeSession = toolSessionRef.current;
      const ownsActiveDraft = isCanvasToolSessionOwnedByTool(activeSession, activeTool.id);
      if (activeSession && !ownsActiveDraft) {
        // A stale Pen/Curvature draft is owned by its originating handler. Do not
        // let another tool's generic Escape fallback discard that foreign session.
        event.preventDefault();
        return;
      }
      if (activeSession) {
        const transition = activeTool.onKeyDown({
          key: event.key,
          code: event.code,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
        }, createToolContext());
        applyToolTransition(transition, undefined, undefined, event);
        const remainingSession = toolSessionRef.current;
        const ownsRemainingDraft = isCanvasToolSessionOwnedByTool(remainingSession, activeTool.id);
        if (remainingSession !== null && ownsRemainingDraft) {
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
    const isArrowNudgeKey =
      !toolSessionRef.current &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown');

    if (!isArrowNudgeKey) {
      flushPendingNudge();
    }

    const transition = activeTool.onKeyDown({
      key: event.key,
      code: event.code,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      altKey: event.altKey,
    }, createToolContext());

    if (
      isArrowNudgeKey &&
      transition.commitNodes &&
      transition.commitNodes.length > 0 &&
      !transition.moveLayer
    ) {
      applyToolTransition({ ...transition, previewNodes: null }, undefined, undefined, event);
      hasOpenNudgeGroupRef.current = true;
      if (nudgeFlushTimerRef.current !== null) {
        window.clearTimeout(nudgeFlushTimerRef.current);
      }
      nudgeFlushTimerRef.current = window.setTimeout(() => {
        nudgeFlushTimerRef.current = null;
        flushPendingNudgeRef.current();
      }, 350);
      return;
    }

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
  const toolCursor = toolReady ? activeTool.cursorStyle(renderToolContext) : 'wait';
  const rawToolOverlay = toolReady ? activeTool.renderOverlay(renderToolContext) : null;

  const {
    effectiveCursor,
    showVectorAnchors,
    vectorAnchorsInteractive,
    showSelectionBox,
    liveEraserPreview,
    toolOverlay,
    spacingRedlines,
    pathSnapWorldPoint,
    eyedropperLoupe,
    shapeBuilderHoveredFace,
    smartHandleNode,
    autoLayoutHandleContainer,
    pivotPoint,
  } = useCanvasOverlayDerivatives({
    toolId,
    toolOptions,
    toolSession,
    rawToolOverlay,
    toolCursor,
    gpuHybridActive,
    selectableNodes,
    selectedNodeIds,
    selectedNodes,
    selectedPathNodes,
    vectorAnchorPaths: directSelectionOverlayPaths,
    selectionBounds,
    nodeById,
    layerStates,
    effectiveDocWidth,
    documentHeight: effectiveDocHeight,
    documentBackground: document.background,
    invZoom,
    altHeld,
    shiftHeld,
    hoverPoint,
    hoverNodeId,
    customPivot,
    shapeBuilderHoverArrangement,
  });

  const pasteboardInsets = useMemo(
    () => computeEditorPasteboardInsets(canvasNodes, effectiveDocWidth, effectiveDocHeight),
    [canvasNodes, effectiveDocWidth, effectiveDocHeight],
  );

  const builtContextMenu = contextMenu && contextMenuActions
    ? buildCanvasContextMenuEntries({
        hasObjectContext: contextMenu.hasObjectContext,
        selectedNodes,
        selectedNodeIds,
        canvasNodes,
        workspace,
        zoom,
        documentBackground: document.background,
        contextMenuActions,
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
        (isImageFileDragOver ? ' is-file-drop-active' : '') +
        (!toolReady ? ' canvas-tool-loading' : '')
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
        <div
          class="artboard-label"
          style={getCanvasArtboardCaptionStyle(invZoom, pasteboardInsets.left)}
        >
          <span>
            {document.name}
            {workspace === 'main' && activeBreakpoint !== 'desktop'
              ? ` · ${activeBreakpoint === 'tablet' ? 'Tablet' : 'Mobile'}`
              : ''}
          </span>
          <span class="artboard-dimensions-label">
            {effectiveDocWidth} × {Math.round(effectiveDocHeight)}
            {workspace === 'main' && pageHeightMetrics.mode === 'auto' ? ' · Auto' : ''}
          </span>
        </div>
        <div class={`artboard-stack${prototypeMode === 'interact' ? ' is-prototype-interacting' : ''}`}>
          {gpuHybridActive && (
            <Suspense fallback={null}>
              <LazyGpuViewportLayer
                active={gpuHybridActive}
                docWidth={effectiveDocWidth}
                docHeight={effectiveDocHeight}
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
                animationFrameScopeKey={animationFrameScopeKey}
                animationTimeMs={animationTimeMs}
                nodeOverrides={nodeOverrides}
                instanceRigPosesByPath={instanceRigPosesByPath}
                onMetrics={onGpuMetrics}
              />
            </Suspense>
          )}
          <svg
            ref={svgRef}
            class={`artboard${gpuHybridActive ? ' is-gpu-hybrid' : ''}`}
            data-tool={toolId}
            data-prototype-mode={prototypeMode}
            data-prototype-event-handler={import.meta.env.MODE === 'test' ? (onPrototypeEvent ? 'connected' : 'missing') : undefined}
            data-prototype-last-event-type={undefined}
            data-tool-ready={toolReady ? 'true' : 'false'}
            data-tool-load-error={toolLoadFailed ? 'true' : 'false'}
            data-workspace={workspace}
            data-breakpoint={activeBreakpoint}
            data-renderer={gpuHybridActive ? 'gpu-hybrid' : 'svg-dom'}
            data-test-visible-override-ids={import.meta.env.MODE === 'test'
              ? Object.keys(nodeOverrides ?? {})
                  .filter((nodeId) => sceneVisibleRenderNodes.some((node) => node.id === nodeId))
                  .join(',')
              : undefined}
            data-height-mode={pageHeightMetrics.mode}
            data-tool-session-kind={toolSession?.kind ?? 'idle'}
            data-tool-session-mode={
              toolSession?.kind === 'pen-draft' || toolSession?.kind === 'select-transform'
                ? toolSession.mode
                : undefined
            }
            data-tool-session-node-ids={toolSession?.kind === 'select-transform' ? toolSession.ids.join(',') : undefined}
            data-preview-node-ids={previewNodes?.map((node) => node.id).join(',') ?? ''}
            data-guide-count={guides.length}
            data-pointer-captured={capturedPointerRef.current ? 'true' : 'false'}
            style={{
              cursor: effectiveCursor,
              overflow: 'visible',
              marginLeft: `${pasteboardInsets.left / Math.max(0.001, invZoom)}px`,
              marginTop: `${pasteboardInsets.top / Math.max(0.001, invZoom)}px`,
              marginRight: `${pasteboardInsets.right / Math.max(0.001, invZoom)}px`,
              marginBottom: `${pasteboardInsets.bottom / Math.max(0.001, invZoom)}px`,
            }}
            viewBox={'0 0 ' + effectiveDocWidth + ' ' + effectiveDocHeight}
            role="application"
            aria-busy={!toolReady}
            aria-label="Folio design artboard. Use the active Tool Rack tool to select, draw, edit vector paths, navigate, or inspect artwork."
            onPointerDownCapture={handlePrototypePointerDownCapture}
            onPointerMoveCapture={handlePrototypePointerMoveCapture}
            onMouseMoveCapture={handlePrototypeMouseMoveCapture}
            onPointerLeaveCapture={handlePrototypePointerLeaveCapture}
            onMouseLeaveCapture={handlePrototypeMouseLeaveCapture}
            onFocusCapture={(event) => {
              if (prototypeMode === 'interact') dispatchPrototypeEvent('focus', resolvePrototypeNodePath(event.target));
            }}
            onBlurCapture={(event) => {
              if (prototypeMode === 'interact') dispatchPrototypeEvent('blur', resolvePrototypeNodePath(event.target));
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerOverCapture={handlePrototypePointerOver}
            onPointerOutCapture={handlePrototypePointerOut}
            onPointerLeave={handlePointerLeave}
            onPointerUpCapture={handlePrototypePointerUpCapture}
            onPointerUp={finishPointer}
            onPointerCancelCapture={handlePrototypePointerCancelCapture}
            onPointerCancel={cancelPointer}
            onLostPointerCapture={handleLostPointerCapture}
            onClickCapture={handlePrototypeClick}
            onDblClickCapture={handleDoubleClick}
            onContextMenu={(event) => {
              if (prototypeMode === 'interact') {
                event.preventDefault();
                event.stopPropagation();
                return;
              }
              handleCanvasContextMenu(event);
            }}
          >
            {!gpuHybridActive && (
              <CanvasSceneLayer
                width={effectiveDocWidth}
                height={effectiveDocHeight}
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

          {workspace === 'main' && (
            <ViewportFoldGuide
              docWidth={effectiveDocWidth}
              minHeight={pageHeightMetrics.minHeight}
              effectiveHeight={effectiveDocHeight}
              zoom={zoom}
              invZoom={invZoom}
            />
          )}

          {prototypeMode === 'edit' && (
          <CanvasInteractiveOverlays
            docWidth={effectiveDocWidth}
            docHeight={effectiveDocHeight}
            invZoom={invZoom}
            toolId={toolId}
            toolOptions={toolOptions}
            toolSession={toolSession}
            toolOverlay={toolOverlay}
            selectedNodes={selectedNodes}
            selectedPathNodes={directSelectionOverlayPaths}
            selectionBounds={selectionBounds}
            showSelectionBox={showSelectionBox}
            canResize={canResize}
            showVectorAnchors={
              showVectorAnchors ||
              (toolId === 'lasso-selection' &&
                toolOptions.lassoTarget === 'anchors' &&
                selectedPathNodes.length > 0)
            }
            vectorAnchorsInteractive={vectorAnchorsInteractive}
            selectedAnchors={selectedAnchors}
            activeAnchor={activeAnchor}
            hoveredAnchor={hoveredAnchor}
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
          )}

          {prototypeMode === 'edit' && ((motionPaths?.length ?? 0) > 0 || showMorphCorrespondence || selectedMotionPathPoint) && (
            <Suspense fallback={null}>
              <LazyMotionPathOverlay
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
            </Suspense>
          )}

          {prototypeMode === 'edit' && rigEditor?.active && (
            <Suspense fallback={null}>
              <LazyBoneCanvasOverlay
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
            </Suspense>
          )}

          {prototypeMode === 'edit' && inlineEditNode && inlineTextEdit && (() => {
            const draftLines = wrapTextLines(inlineTextEdit.draft, {
              maxWidth: inlineEditNode.width,
              fontSize: inlineEditNode.style.fontSize,
              fontFamily: inlineEditNode.style.fontFamily,
              fontWeight: inlineEditNode.style.fontWeight,
              letterSpacing: inlineEditNode.style.letterSpacing,
              textWrap: inlineEditNode.style.textWrap,
              textTransform: inlineEditNode.style.textTransform,
            });
            const editVertOffset = computeTextVerticalOffset(
              inlineEditNode.height,
              draftLines.length,
              inlineEditNode.style.fontSize,
              inlineEditNode.style.lineHeight,
              inlineEditNode.style.verticalAlign,
            );
            const { svgTransform: editTransform } = resolveNodeEffectiveSvgTransform(
              inlineEditNode,
              nodeOverrides,
              '',
              sceneNodeById,
            );
            return (
            <g transform={editTransform}>
            <foreignObject
              x={inlineEditNode.x}
              y={inlineEditNode.y}
              width={Math.max(24, inlineEditNode.width)}
              height={Math.max(24, inlineEditNode.height)}
              style={{ overflow: 'visible' }}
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
                  letterSpacing: inlineEditNode.style.letterSpacing ? `${inlineEditNode.style.letterSpacing}px` : undefined,
                  textAlign: inlineEditNode.style.textAlign ?? 'left',
                  textTransform: inlineEditNode.style.textTransform ?? 'none',
                  paddingTop: `${editVertOffset}px`,
                  color: inlineEditNode.style.fill,
                }}
                onInput={(event) => {
                  setInlineTextEdit({
                    nodeId: inlineTextEdit.nodeId,
                    draft: (event.target as HTMLTextAreaElement).value,
                  });
                }}
                onCompositionStart={() => {
                  inlineTextCompositionRef.current = true;
                }}
                onCompositionEnd={() => {
                  inlineTextCompositionRef.current = false;
                }}
                onBlur={commitInlineText}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.isComposing || event.keyCode === 229 || inlineTextCompositionRef.current) return;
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
            </g>
            );
          })()}
        </svg>
        {workspaceOverlay}
        </div>
        {workspace === 'main' && onUpdateDocumentHeight && (
          <CanvasBottomHeightBar
            document={{ ...document, nodes: sceneCanvasNodes }}
            docWidth={effectiveDocWidth}
            effectiveHeight={effectiveDocHeight}
            zoom={zoom}
            canvasUnitsPerPixel={canvasUnitsPerPixel}
            onUpdateDocumentHeight={onUpdateDocumentHeight}
            onCommitDocumentHeight={onCommitDocumentHeight}
          />
        )}
      </div>

      {contextMenu && builtContextMenu && (
        <StudioContextMenu
          position={{ x: contextMenu.x, y: contextMenu.y }}
          ariaLabel={builtContextMenu.ariaLabel}
          entries={builtContextMenu.entries}
          testId="canvas-context-menu"
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
