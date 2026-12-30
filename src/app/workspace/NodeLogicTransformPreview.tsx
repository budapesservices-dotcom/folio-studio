import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
  LogicNode,
} from '../../core/document/types';
import { getEffectiveLayerStates, getLayerRenderOrder, type EffectiveLayerState } from '../../core/document/layers';
import {
  applyMatrixToPoint,
  compensateLocalTransformForOriginSwitch,
  normalizeReferenceOrigin,
  REFERENCE_ORIGIN_LIST,
  resolveOriginPointInBox,
  toCssTransformOrigin,
  type ReferenceOrigin,
} from '../../core/transform';
import { DocumentArtworkContent } from '../../engines/canvas/artwork';
import { computeEditorPasteboardInsets } from '../../engines/canvas/canvasHelpers';
import { hitTestNodesAtPoint } from '../../engines/canvas/hitTest';
import {
  areSnapGuidesEqual,
  solveTranslationSnap,
  type SnapGuide,
  type SnapLockState,
  type SnapProfile,
} from '../../engines/canvas/geometry';
import {
  computeVisualTransformDelta,
  parseCssTransformForVisual,
  parseSetLayerActionsConfig,
  serializeSetLayerActionsConfig,
  serializeVisualTransformToCss,
  SET_LAYER_ACTIONS_FIELD,
  type PrototypeNodeOverride,
  type TransformVisualValues,
} from '../../engines/prototype';
import {
  buildNodeLogicPreviewMatrix,
  computeTransformPreviewOverlayGeometry,
  hitTestTransformPreviewTarget,
  solveTransformPreviewRotateDrag,
  solveTransformPreviewScaleDrag,
  type TransformPreviewScaleHandle,
} from './nodeLogicTransformHandles';
import { StudioIcon } from './StudioIcon';

export interface NodeLogicTransformPreviewProps {
  document: FolioDocument;
  components: ComponentDefinition[];
  assets?: readonly AssetReference[];
  tokens?: DesignTokenCollection;
  logicNode: LogicNode;
  multiActionTargetId?: string | null;
  multiActionPropId?: string | null;
  resolvedTargetNodeId?: string | null;
  ownerLabel: string;
  snapProfile?: SnapProfile;
  onUpdateNodeData: (nodeId: string, patch: Record<string, string | number | boolean | null>) => void;
  onClose: () => void;
}

type PreviewDragMode =
  | { readonly kind: 'move' }
  | { readonly kind: 'scale'; readonly handle: TransformPreviewScaleHandle }
  | { readonly kind: 'rotate' }
  | { readonly kind: 'origin' };

interface DragSession {
  pointerId: number;
  mode: PreviewDragMode;
  targetNode: DesignNode;
  startDocX: number;
  startDocY: number;
  startValues: TransformVisualValues;
  origin: ReferenceOrigin;
  snapLock: SnapLockState | null;
}

interface PreviewPanSession {
  readonly pointerId: number;
  readonly startClientX: number;
  readonly startClientY: number;
  readonly startPanX: number;
  readonly startPanY: number;
  readonly startRootX: number;
  readonly startRootY: number;
}

export interface TransformPreviewSnapInput {
  targetNode: DesignNode;
  baseTranslateX: number;
  baseTranslateY: number;
  dragDeltaX: number;
  dragDeltaY: number;
  documentWidth: number;
  documentHeight: number;
  canvasNodes: readonly DesignNode[];
  nodeById: ReadonlyMap<string, DesignNode>;
  layerStates: ReadonlyMap<string, EffectiveLayerState>;
  canvasUnitsPerPixel: number;
  profile: SnapProfile;
  shiftKey: boolean;
  bypassSnap: boolean;
  previousLock: SnapLockState | null;
}

export interface TransformPreviewSnapResult {
  translateX: number;
  translateY: number;
  guides: SnapGuide[];
  nextLock: SnapLockState | null;
}

/**
 * Solves Set-in-Canvas translation snapping using Folio's unified `solveTranslationSnap`
 * engine so edge/center/spacing/artboard snapping, Shift axis-lock, Ctrl/Cmd bypass,
 * and hysteresis lock behavior match Main Canvas and Component Canvas identically.
 */
export function solveTransformPreviewDragSnap(
  input: TransformPreviewSnapInput,
): TransformPreviewSnapResult {
  let dragDx = input.dragDeltaX;
  let dragDy = input.dragDeltaY;
  let lockAxis: 'x' | 'y' | null = null;
  if (input.shiftKey) {
    if (Math.abs(dragDx) >= Math.abs(dragDy)) {
      dragDy = 0;
      lockAxis = 'x';
    } else {
      dragDx = 0;
      lockAxis = 'y';
    }
  }

  const rawTranslateX = input.baseTranslateX + dragDx;
  const rawTranslateY = input.baseTranslateY + dragDy;
  const otherNodes = input.canvasNodes.filter((node) => node.id !== input.targetNode.id);

  const solved = solveTranslationSnap({
    movingNodes: [input.targetNode],
    dx: rawTranslateX,
    dy: rawTranslateY,
    artboard: {
      x: 0,
      y: 0,
      width: Math.max(1, input.documentWidth),
      height: Math.max(1, input.documentHeight),
    },
    profile: input.profile,
    canvasUnitsPerPixel: Math.max(0.05, input.canvasUnitsPerPixel),
    bypass: input.bypassSnap,
    lockAxis,
    nodeById: input.nodeById,
    layerStates: input.layerStates,
    otherNodes,
    allNodes: input.canvasNodes,
    excludeIds: [input.targetNode.id],
    previousLock: input.bypassSnap ? null : input.previousLock,
  });

  return {
    translateX: Math.round(solved.dx * 10) / 10,
    translateY: Math.round(solved.dy * 10) / 10,
    guides: solved.guides,
    nextLock: solved.nextLock,
  };
}

function getSvgDocumentMetrics(
  svg: SVGSVGElement,
  docWidth: number,
  docHeight: number,
): { scale: number; offsetX: number; offsetY: number; rect: DOMRect } {
  const rect = svg.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { scale: 1, offsetX: 0, offsetY: 0, rect };
  }
  const scale = Math.min(rect.width / Math.max(1, docWidth), rect.height / Math.max(1, docHeight));
  const renderedW = docWidth * scale;
  const renderedH = docHeight * scale;
  return {
    scale: Math.max(0.0001, scale),
    offsetX: (rect.width - renderedW) / 2,
    offsetY: (rect.height - renderedH) / 2,
    rect,
  };
}

export interface TransformPreviewViewport {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

export const DEFAULT_TRANSFORM_PREVIEW_VIEWPORT: TransformPreviewViewport = {
  zoom: 1,
  panX: 0,
  panY: 0,
};

export function getSvgDocumentPoint(
  svg: SVGSVGElement,
  clientX: number,
  clientY: number,
  docWidth: number,
  docHeight: number,
  viewport: TransformPreviewViewport = DEFAULT_TRANSFORM_PREVIEW_VIEWPORT,
): { x: number; y: number; unitsPerPixel: number } {
  const screenMatrix = svg.getScreenCTM?.();
  if (screenMatrix) {
    try {
      const inverse = screenMatrix.inverse();
      const point = svg.createSVGPoint();
      point.x = clientX;
      point.y = clientY;
      const local = point.matrixTransform(inverse);
      const xScale = Math.hypot(screenMatrix.a, screenMatrix.b);
      const yScale = Math.hypot(screenMatrix.c, screenMatrix.d);
      const scale = (xScale + yScale) / 2;
      if (
        Number.isFinite(local.x)
        && Number.isFinite(local.y)
        && Number.isFinite(scale)
        && scale > 0.0001
      ) {
        const zoom = Math.max(0.05, viewport.zoom);
        return {
          x: (local.x - viewport.panX) / zoom,
          y: (local.y - viewport.panY) / zoom,
          unitsPerPixel: 1 / (scale * zoom),
        };
      }
    } catch {
      // Detached SVGs and incomplete DOM shims fall back to measured bounds.
    }
  }

  const { scale, offsetX, offsetY, rect } = getSvgDocumentMetrics(svg, docWidth, docHeight);
  const zoom = Math.max(0.05, viewport.zoom);
  return {
    x: ((clientX - rect.left - offsetX) / scale - viewport.panX) / zoom,
    y: ((clientY - rect.top - offsetY) / scale - viewport.panY) / zoom,
    unitsPerPixel: 1 / (scale * zoom),
  };
}

function formatCompactCoord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Contextual direct-manipulation canvas preview rendered inside Node Logic Workspace
 * when the user clicks "Set in Canvas" on a Transform node.
 *
 * Reuses Folio's `DocumentArtworkContent`, Unified Transform Kernel, `hitTestNodesAtPoint`,
 * and `solveTranslationSnap` directly — supporting Drag Move, Drag Scale/Resize (8 handles),
 * Drag Rotate (rotate handle), and 9-point Reference Origin with live bidirectional sync.
 */
export function NodeLogicTransformPreview({
  document,
  components,
  assets = [],
  tokens,
  logicNode,
  multiActionTargetId = null,
  multiActionPropId = null,
  resolvedTargetNodeId,
  ownerLabel,
  snapProfile = 'main',
  onUpdateNodeData,
  onClose,
}: NodeLogicTransformPreviewProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dragRef = useRef<DragSession | null>(null);
  const panSessionRef = useRef<PreviewPanSession | null>(null);
  const [viewport, setViewport] = useState<TransformPreviewViewport>(DEFAULT_TRANSFORM_PREVIEW_VIEWPORT);
  const viewportRef = useRef<TransformPreviewViewport>(DEFAULT_TRANSFORM_PREVIEW_VIEWPORT);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const spaceHeldRef = useRef(false);
  const [panning, setPanning] = useState(false);
  const draftCssRef = useRef<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [draftCss, setDraftCss] = useState<string | null>(null);
  const [draftOrigin, setDraftOrigin] = useState<ReferenceOrigin | null>(null);
  const draftOriginRef = useRef<ReferenceOrigin | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const [invZoom, setInvZoom] = useState(1);

  viewportRef.current = viewport;

  useEffect(() => {
    const appShell = window.document.querySelector<HTMLElement>('.app-shell');
    const previousInert = appShell?.inert ?? false;
    const previousAriaHidden = appShell?.getAttribute('aria-hidden') ?? null;
    const previousBodyOverflow = window.document.body.style.overflow;
    const previouslyFocused = window.document.activeElement instanceof HTMLElement
      ? window.document.activeElement
      : null;

    if (appShell) {
      appShell.inert = true;
      appShell.setAttribute('aria-hidden', 'true');
    }
    window.document.body.style.overflow = 'hidden';
    dialogRef.current?.focus();

    const handleModalKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;

      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ));
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = window.document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    window.document.addEventListener('keydown', handleModalKeyDown, true);
    return () => {
      window.document.removeEventListener('keydown', handleModalKeyDown, true);
      if (appShell) {
        appShell.inert = previousInert;
        if (previousAriaHidden === null) appShell.removeAttribute('aria-hidden');
        else appShell.setAttribute('aria-hidden', previousAriaHidden);
      }
      window.document.body.style.overflow = previousBodyOverflow;
      if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
    };
  }, []);

  const commitViewport = (next: TransformPreviewViewport) => {
    const normalized = {
      zoom: Math.max(0.1, Math.min(8, Number.isFinite(next.zoom) ? next.zoom : 1)),
      panX: Number.isFinite(next.panX) ? next.panX : 0,
      panY: Number.isFinite(next.panY) ? next.panY : 0,
    };
    viewportRef.current = normalized;
    setViewport(normalized);
  };

  const zoomViewportAtRootPoint = (rootPoint: { x: number; y: number }, nextZoom: number) => {
    const current = viewportRef.current;
    const zoom = Math.max(0.1, Math.min(8, nextZoom));
    const worldX = (rootPoint.x - current.panX) / current.zoom;
    const worldY = (rootPoint.y - current.panY) / current.zoom;
    commitViewport({
      zoom,
      panX: rootPoint.x - worldX * zoom,
      panY: rootPoint.y - worldY * zoom,
    });
  };

  const resetViewport = () => commitViewport(DEFAULT_TRANSFORM_PREVIEW_VIEWPORT);

  const handleWheel = (event: WheelEvent) => {
    const svg = svgRef.current;
    if (!svg) return;
    event.preventDefault();
    // Zoom anchoring needs SVG-root coordinates, not already de-zoomed document coordinates.
    const rootPoint = getSvgDocumentPoint(
      svg,
      event.clientX,
      event.clientY,
      document.width,
      document.height,
      DEFAULT_TRANSFORM_PREVIEW_VIEWPORT,
    );
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2
      ? (stageRef.current?.clientHeight ?? 600)
      : 1;
    const deltaX = event.deltaX * unit * 0.8;
    const deltaY = event.deltaY * unit * 0.8;

    if (event.ctrlKey || event.metaKey) {
      const current = viewportRef.current;
      const factor = deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomViewportAtRootPoint(rootPoint, current.zoom * factor);
      return;
    }

    const current = viewportRef.current;
    const horizontalDelta = event.shiftKey
      ? (deltaX !== 0 ? deltaX : deltaY)
      : deltaX;
    const verticalDelta = event.shiftKey ? 0 : deltaY;
    const rootUnitsPerPixel = rootPoint.unitsPerPixel / Math.max(0.1, current.zoom);
    commitViewport({
      ...current,
      panX: current.panX - horizontalDelta * rootUnitsPerPixel,
      panY: current.panY - verticalDelta * rootUnitsPerPixel,
    });
  };

  const fitViewport = () => {
    // CSS constrains the artboard's intrinsic dimensions to the available stage.
    // Resetting the internal camera therefore fits the complete artboard at 100%.
    resetViewport();
  };

  const handlePreviewKeyDown = (event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : null;
    if (target?.isContentEditable || target?.matches('input, textarea, select, button, [role="button"]')) return;

    if (event.code === 'Space') {
      spaceHeldRef.current = true;
      setSpaceHeld(true);
      event.preventDefault();
      return;
    }

    const current = viewportRef.current;
    if (event.key === '+' || event.key === '=' ) {
      zoomViewportAtRootPoint(
        { x: document.width / 2, y: document.height / 2 },
        current.zoom * 1.12,
      );
      event.preventDefault();
    } else if (event.key === '-' || event.key === '_') {
      zoomViewportAtRootPoint(
        { x: document.width / 2, y: document.height / 2 },
        current.zoom / 1.12,
      );
      event.preventDefault();
    } else if (event.key === '0' || event.key === 'Home') {
      resetViewport();
      event.preventDefault();
    } else if (event.key.startsWith('Arrow')) {
      const step = 36 / Math.max(0.1, current.zoom);
      const dx = event.key === 'ArrowLeft' ? step : event.key === 'ArrowRight' ? -step : 0;
      const dy = event.key === 'ArrowUp' ? step : event.key === 'ArrowDown' ? -step : 0;
      commitViewport({ ...current, panX: current.panX + dx, panY: current.panY + dy });
      event.preventDefault();
    }
  };

  useEffect(() => {
    const releaseSpace = (event: KeyboardEvent) => {
      if (event.code !== 'Space') return;
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    const clearPan = () => {
      const session = panSessionRef.current;
      if (session) {
        commitViewport({
          ...viewportRef.current,
          panX: session.startPanX,
          panY: session.startPanY,
        });
      }
      panSessionRef.current = null;
      setPanning(false);
      spaceHeldRef.current = false;
      setSpaceHeld(false);
    };
    window.addEventListener('keyup', releaseSpace);
    window.addEventListener('blur', clearPan);
    return () => {
      window.removeEventListener('keyup', releaseSpace);
      window.removeEventListener('blur', clearPan);
    };
  }, []);

  const parsedMulti = useMemo(() => parseSetLayerActionsConfig(logicNode.data), [logicNode.data]);
  const activeMultiGroup = useMemo(() => {
    if (parsedMulti.mode !== 'multi' || !multiActionTargetId) return null;
    return parsedMulti.config.targets.find((g) => g.id === multiActionTargetId) ?? null;
  }, [parsedMulti, multiActionTargetId]);
  const activeMultiProp = useMemo(() => {
    if (!activeMultiGroup || !multiActionPropId) return null;
    return activeMultiGroup.properties.find((p) => p.id === multiActionPropId) ?? null;
  }, [activeMultiGroup, multiActionPropId]);

  const commitTransformPreviewPatch = (
    nextTargetNodeId: string | null,
    nextTransform: string | null,
    nextOrigin?: ReferenceOrigin | null,
  ) => {
    const shouldOverrideTarget = nextTargetNodeId !== null
      && (resolvedTargetNodeId === undefined || nextTargetNodeId !== resolvedTargetNodeId);
    if (parsedMulti.mode === 'multi' && activeMultiGroup && activeMultiProp) {
      const nextTargets = parsedMulti.config.targets.map((group) => {
        if (group.id !== activeMultiGroup.id) return group;
        return {
          ...group,
          ...(shouldOverrideTarget
            ? {
                target: {
                  ...group.target,
                  targetMode: 'override' as const,
                  targetNodeId: nextTargetNodeId,
                },
              }
            : {}),
          properties: group.properties.map((prop) => {
            if (prop.id !== activeMultiProp.id) return prop;
            return {
              ...prop,
              ...(nextTransform !== null ? { transform: nextTransform } : {}),
              ...(nextOrigin !== undefined && nextOrigin !== null ? { transformOrigin: nextOrigin } : {}),
            };
          }),
        };
      });
      onUpdateNodeData(logicNode.id, {
        [SET_LAYER_ACTIONS_FIELD]: serializeSetLayerActionsConfig({
          ...parsedMulti.config,
          targets: nextTargets,
        }),
      });
      return;
    }

    const patch: Record<string, string | number | boolean | null> = {};
    if (shouldOverrideTarget) {
      patch.targetMode = 'override';
      patch.targetNodeId = nextTargetNodeId;
    }
    if (nextTransform !== null) {
      patch.transform = nextTransform;
    }
    if (nextOrigin !== undefined && nextOrigin !== null) {
      patch.transformOrigin = nextOrigin;
    }
    onUpdateNodeData(logicNode.id, patch);
  };

  const rawTransform = activeMultiProp
    ? (typeof activeMultiProp.transform === 'string' ? activeMultiProp.transform : '')
    : (typeof logicNode.data.transform === 'string' ? logicNode.data.transform : '');
  const rawOrigin = activeMultiProp
    ? activeMultiProp.transformOrigin
    : (typeof logicNode.data.transformOrigin === 'string' ? logicNode.data.transformOrigin : undefined);

  const activeCss = draftCss ?? rawTransform;
  const parsed = useMemo(() => parseCssTransformForVisual(activeCss), [activeCss]);

  const canvasNodes = useMemo(
    () => document.nodes,
    [document.nodes],
  );
  const orderedCanvasNodes = useMemo(
    () => getLayerRenderOrder(canvasNodes),
    [canvasNodes],
  );
  const layerStates = useMemo(
    () => getEffectiveLayerStates(orderedCanvasNodes),
    [orderedCanvasNodes],
  );
  const nodeById = useMemo(() => {
    const map = new Map<string, DesignNode>();
    for (const node of canvasNodes) {
      map.set(node.id, node);
    }
    return map;
  }, [canvasNodes]);

  const pasteboardInsets = useMemo(
    () => computeEditorPasteboardInsets(canvasNodes, document.width, document.height),
    [canvasNodes, document.width, document.height],
  );

  const targetNodeId = resolvedTargetNodeId !== undefined
    ? (resolvedTargetNodeId ?? '')
    : activeMultiGroup
      ? activeMultiGroup.target.targetNodeId
      : (typeof logicNode.data.targetNodeId === 'string' ? logicNode.data.targetNodeId : '');
  const targetNode: DesignNode | null = useMemo(
    () => document.nodes.find((node) => node.id === targetNodeId) ?? null,
    [document.nodes, targetNodeId],
  );

  const effectiveOrigin: ReferenceOrigin = useMemo(
    () => normalizeReferenceOrigin(draftOrigin ?? rawOrigin ?? targetNode?.transformOrigin, 'center'),
    [draftOrigin, rawOrigin, targetNode?.transformOrigin],
  );

  const previewOverrides = useMemo<Readonly<Record<string, PrototypeNodeOverride>> | undefined>(() => {
    if (!targetNode || !activeCss.trim() || activeCss.trim().toLowerCase() === 'none') return undefined;
    return {
      [targetNode.id]: {
        transform: activeCss,
        transformOrigin: toCssTransformOrigin(effectiveOrigin),
      },
    };
  }, [targetNode, activeCss, effectiveOrigin]);

  const overlayGeom = useMemo(
    () =>
      targetNode
        ? computeTransformPreviewOverlayGeometry(targetNode, parsed.values, effectiveOrigin, invZoom)
        : null,
    [targetNode, parsed.values, effectiveOrigin, invZoom],
  );

  const startHandleDrag = (
    event: PointerEvent,
    mode: PreviewDragMode,
    pickedNode: DesignNode,
  ) => {
    if (!svgRef.current) return;
    const svg = svgRef.current;
    const docPoint = getSvgDocumentPoint(
      svg,
      event.clientX,
      event.clientY,
      document.width,
      document.height,
      viewportRef.current,
    );
    setInvZoom(docPoint.unitsPerPixel);
    event.preventDefault();
    event.stopPropagation();
    try {
      svg.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic or already-released pointer IDs may reject capture; drag still proceeds cleanly.
    }

    const startValues = pickedNode.id === targetNodeId
      ? parsed.values
      : parseCssTransformForVisual(rawTransform).values;

    dragRef.current = {
      pointerId: event.pointerId,
      mode,
      targetNode: pickedNode,
      startDocX: docPoint.x,
      startDocY: docPoint.y,
      startValues,
      origin: effectiveOrigin,
      snapLock: null,
    };
    draftCssRef.current = null;
    draftOriginRef.current = null;
    setDraftOrigin(null);
    setDragging(true);
    setGuides([]);
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!svgRef.current) return;
    const svg = svgRef.current;
    const rawEl = event.target as Element | null;

    // This handler runs in capture phase on the viewport so middle-mouse pan
    // works over artwork. Ignore interactive dock controls to prevent their
    // clicks from being interpreted as a canvas gesture.
    if (rawEl?.closest?.('button, input, textarea, select, a, [role="button"]')) return;

    const isPanGesture =
      event.button === 1 ||
      (event.button === 0 && (spaceHeldRef.current || spaceHeld || event.altKey));
    if (isPanGesture) {
      const rootPoint = getSvgDocumentPoint(
        svg,
        event.clientX,
        event.clientY,
        document.width,
        document.height,
        DEFAULT_TRANSFORM_PREVIEW_VIEWPORT,
      );
      panSessionRef.current = {
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPanX: viewportRef.current.panX,
        startPanY: viewportRef.current.panY,
        startRootX: rootPoint.x,
        startRootY: rootPoint.y,
      };
      try {
        svg.setPointerCapture?.(event.pointerId);
      } catch {
        // Pan continues without capture when the browser rejects it.
      }
      setPanning(true);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (event.button !== 0 || !rawEl || !svg.contains(rawEl)) return;
    stageRef.current?.focus();
    const docPoint = getSvgDocumentPoint(
      svg,
      event.clientX,
      event.clientY,
      document.width,
      document.height,
      viewportRef.current,
    );
    setInvZoom(docPoint.unitsPerPixel);

    // Check if the user grabbed a direct Scale/Resize or Rotate handle via data attributes
    const scaleHandleAttr = rawEl.getAttribute('data-nl-scale-handle') as TransformPreviewScaleHandle | null;
    if (targetNode && rawEl?.closest?.('[data-nl-origin-handle="true"]')) {
      startHandleDrag(event, { kind: 'origin' }, targetNode);
      return;
    }
    if (targetNode && scaleHandleAttr) {
      startHandleDrag(event, { kind: 'scale', handle: scaleHandleAttr }, targetNode);
      return;
    }
    if (targetNode && rawEl?.getAttribute?.('data-nl-rotate-handle') === 'true') {
      startHandleDrag(event, { kind: 'rotate' }, targetNode);
      return;
    }

    // Check if the user grabbed the currently targeted layer at its transformed position first (rotation/scale-safe!).
    let pickedNode: DesignNode | null = null;
    if (targetNode && hitTestTransformPreviewTarget(docPoint, targetNode, parsed.values, effectiveOrigin)) {
      pickedNode = targetNode;
    }

    if (!pickedNode) {
      const hitId = hitTestNodesAtPoint(orderedCanvasNodes, docPoint, layerStates);
      const hit = hitId ? nodeById.get(hitId) ?? null : null;
      if (hit) {
        pickedNode = hit;
        if (hit.id !== targetNodeId) {
          commitTransformPreviewPatch(hit.id, null);
        }
      }
    }

    if (!pickedNode) return;
    startHandleDrag(event, { kind: 'move' }, pickedNode);
  };

  const handlePointerMove = (event: PointerEvent) => {
    const panSession = panSessionRef.current;
    if (panSession && panSession.pointerId === event.pointerId && svgRef.current) {
      const currentRoot = getSvgDocumentPoint(
        svgRef.current,
        event.clientX,
        event.clientY,
        document.width,
        document.height,
        DEFAULT_TRANSFORM_PREVIEW_VIEWPORT,
      );
      commitViewport({
        ...viewportRef.current,
        panX: panSession.startPanX + (currentRoot.x - panSession.startRootX) / Math.max(0.1, viewportRef.current.zoom),
        panY: panSession.startPanY + (currentRoot.y - panSession.startRootY) / Math.max(0.1, viewportRef.current.zoom),
      });
      event.preventDefault();
      return;
    }

    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId || !svgRef.current) return;
    event.preventDefault();
    const current = getSvgDocumentPoint(
      svgRef.current,
      event.clientX,
      event.clientY,
      document.width,
      document.height,
      viewportRef.current,
    );
    setInvZoom(current.unitsPerPixel);

    if (session.mode.kind === 'origin') {
      let nearestOrigin = session.origin;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (const candidate of REFERENCE_ORIGIN_LIST) {
        const candidateMatrix = buildNodeLogicPreviewMatrix(session.targetNode, session.startValues, candidate);
        const candidatePoint = applyMatrixToPoint(
          candidateMatrix,
          resolveOriginPointInBox(session.targetNode, candidate),
        );
        const dx = current.x - candidatePoint.x;
        const dy = current.y - candidatePoint.y;
        const distance = dx * dx + dy * dy;
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearestOrigin = candidate;
        }
      }
      if (nearestOrigin !== draftOriginRef.current) {
        const compensated = compensateLocalTransformForOriginSwitch({
          bounds: {
            x: session.targetNode.x,
            y: session.targetNode.y,
            width: session.targetNode.width,
            height: session.targetNode.height,
          },
          translateX: session.startValues.translateX,
          translateY: session.startValues.translateY,
          rotationDeg: session.startValues.rotate,
          scaleX: session.startValues.scaleX,
          scaleY: session.startValues.uniformScale ? session.startValues.scaleX : session.startValues.scaleY,
          fromOrigin: session.origin,
          toOrigin: nearestOrigin,
        });
        const hasTransform =
          Math.abs(session.startValues.translateX) > 1e-4 ||
          Math.abs(session.startValues.translateY) > 1e-4 ||
          Math.abs(session.startValues.rotate) > 1e-4 ||
          Math.abs(session.startValues.scaleX - 1) > 1e-4 ||
          Math.abs(session.startValues.scaleY - 1) > 1e-4;
        const nextCss = hasTransform
          ? serializeVisualTransformToCss({
              ...session.startValues,
              translateX: compensated.translateX,
              translateY: compensated.translateY,
            })
          : null;
        draftOriginRef.current = nearestOrigin;
        setDraftOrigin(nearestOrigin);
        draftCssRef.current = nextCss;
        setDraftCss(nextCss);
      }
      return;
    }

    if (session.mode.kind === 'scale') {
      const nextValues = solveTransformPreviewScaleDrag({
        targetNode: session.targetNode,
        startValues: session.startValues,
        origin: session.origin,
        handle: session.mode.handle,
        startWorldPoint: { x: session.startDocX, y: session.startDocY },
        currentWorldPoint: current,
        shiftKey: event.shiftKey,
      });
      const nextCss = serializeVisualTransformToCss(nextValues);
      draftCssRef.current = nextCss;
      setDraftCss(nextCss);
      return;
    }

    if (session.mode.kind === 'rotate') {
      const nextValues = solveTransformPreviewRotateDrag({
        targetNode: session.targetNode,
        startValues: session.startValues,
        origin: session.origin,
        startWorldPoint: { x: session.startDocX, y: session.startDocY },
        currentWorldPoint: current,
        shiftKey: event.shiftKey,
      });
      const nextCss = serializeVisualTransformToCss(nextValues);
      draftCssRef.current = nextCss;
      setDraftCss(nextCss);
      return;
    }

    const delta = computeVisualTransformDelta(
      { x: session.startDocX, y: session.startDocY },
      current,
    );

    const snapped = solveTransformPreviewDragSnap({
      targetNode: session.targetNode,
      baseTranslateX: session.startValues.translateX,
      baseTranslateY: session.startValues.translateY,
      dragDeltaX: delta.translateX,
      dragDeltaY: delta.translateY,
      documentWidth: document.width,
      documentHeight: document.height,
      canvasNodes,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: current.unitsPerPixel,
      profile: snapProfile,
      shiftKey: event.shiftKey,
      bypassSnap: event.ctrlKey || event.metaKey,
      previousLock: session.snapLock,
    });

    session.snapLock = snapped.nextLock;
    setGuides((prev) => (areSnapGuidesEqual(prev, snapped.guides) ? prev : snapped.guides));

    const nextValues: TransformVisualValues = {
      ...session.startValues,
      translateX: snapped.translateX,
      translateY: snapped.translateY,
    };
    const nextCss = serializeVisualTransformToCss(nextValues);
    draftCssRef.current = nextCss;
    setDraftCss(nextCss);
  };

  const finishDrag = (event: PointerEvent, commit: boolean) => {
    const panSession = panSessionRef.current;
    if (panSession && panSession.pointerId === event.pointerId) {
      panSessionRef.current = null;
      setPanning(false);
      if (!commit) {
        commitViewport({
          ...viewportRef.current,
          panX: panSession.startPanX,
          panY: panSession.startPanY,
        });
      }
      try {
        svgRef.current?.releasePointerCapture?.(event.pointerId);
      } catch {
        // Ignore release errors when pointer capture was never active or already lost.
      }
      event.preventDefault();
      return;
    }

    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    setGuides([]);
    try {
      svgRef.current?.releasePointerCapture?.(event.pointerId);
    } catch {
      // Ignore release errors when pointer capture was never active or already lost.
    }

    const committedCss = draftCssRef.current ?? draftCss;
    const committedOrigin = draftOriginRef.current;
    draftCssRef.current = null;
    draftOriginRef.current = null;
    if (commit && (committedCss !== null || committedOrigin !== null)) {
      commitTransformPreviewPatch(session.targetNode.id, committedCss, committedOrigin);
    }
    setDraftCss(null);
    setDraftOrigin(null);
  };

  const docWidth = Math.max(1, document.width);
  const docHeight = Math.max(1, document.height);
  const destX = targetNode ? targetNode.x + parsed.values.translateX : 0;
  const destY = targetNode ? targetNode.y + parsed.values.translateY : 0;
  const tickHalf = 4 * invZoom;
  const markerRadius = 3.2 * invZoom;
  const handleHalf = Math.max(3.5, 4.5 * invZoom);
  const rotateHandleR = Math.max(4.5, 5.5 * invZoom);
  const strokeUnit = Math.max(1, Math.min(docWidth, docHeight) * 0.003);

  return (
    <div
      class="nl-transform-preview-backdrop"
      data-testid="nl-transform-preview-backdrop"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <section
        ref={dialogRef}
        class="nl-transform-preview-pane"
        role="dialog"
        aria-modal="true"
        aria-labelledby="nl-transform-preview-heading"
        aria-label="Visual Transform Canvas Preview"
        tabIndex={-1}
        data-testid="nl-transform-preview-pane"
      >
      <div class="nl-transform-preview-header">
        <div class="nl-transform-preview-title">
          <StudioIcon name="canvas" />
          <span id="nl-transform-preview-heading">Set in Canvas · {ownerLabel}</span>
        </div>
        <div class="nl-transform-preview-actions">
          <button
            type="button"
            class="nl-bar-btn"
            data-testid="nl-transform-preview-reset"
            title="Reset transform delta, scale, and rotation"
            onClick={() => {
              draftCssRef.current = null;
              draftOriginRef.current = null;
              setDraftCss(null);
              setDraftOrigin(null);
              setGuides([]);
              commitTransformPreviewPatch(null, 'scale(1)', rawOrigin ? 'center' : null);
            }}
          >
            Reset
          </button>
          <button
            type="button"
            class="nl-bar-btn is-accent"
            data-testid="nl-transform-preview-done"
            onClick={onClose}
          >
            Done
          </button>
        </div>
      </div>

      {/* Fixed-height non-wrapping readout prevents any vertical stage jitter while dragging */}
      <div class="nl-transform-preview-meta nl-tabular" data-testid="nl-transform-preview-readout">
        {targetNode ? (
          <>
            <div class="nl-transform-preview-meta-row">
              <span class="nl-transform-preview-meta-target" title={targetNode.name}>
                Target: <strong>{targetNode.name}</strong>
              </span>
              <span class="nl-transform-preview-meta-hint">Drag: Move · Handles: Scale · Top: Rotate</span>
            </div>
            <div class="nl-transform-preview-meta-coords">
              <span>End {formatCompactCoord(destX)}, {formatCompactCoord(destY)}</span>
              <span>Δ {formatCompactCoord(parsed.values.translateX)}, {formatCompactCoord(parsed.values.translateY)}</span>
              <span>Rot {formatCompactCoord(parsed.values.rotate)}°</span>
              <span>
                Scale {formatCompactCoord(parsed.values.scaleX)}
                {parsed.values.uniformScale ? '×' : `×${formatCompactCoord(parsed.values.scaleY)}`}
              </span>
            </div>
          </>
        ) : (
          <>
            <div class="nl-transform-preview-meta-row">
              <span class="nl-transform-preview-meta-target">Click a layer on the preview to select</span>
            </div>
            <div class="nl-transform-preview-meta-row">
              <span class="nl-transform-preview-meta-hint">Drag body to move · Handles to scale · Top handle to rotate</span>
            </div>
          </>
        )}
      </div>

      <div
        ref={stageRef}
        class={`nl-transform-preview-stage${dragging ? ' is-dragging' : ''}${panning ? ' is-panning' : ''}${spaceHeld ? ' is-space-pan' : ''}`}
        tabIndex={0}
        role="region"
        aria-label="Set in Canvas preview. Space or middle mouse to pan, mouse wheel to pan, Ctrl or Command plus wheel to zoom."
        onWheel={handleWheel}
        onPointerDownCapture={handlePointerDown}
        onPointerMoveCapture={handlePointerMove}
        onPointerUpCapture={(event) => finishDrag(event, true)}
        onPointerCancelCapture={(event) => finishDrag(event, false)}
        onAuxClick={(event) => {
          if (event.button === 1) event.preventDefault();
        }}
        onKeyDown={handlePreviewKeyDown}
        onKeyUp={(event) => {
          if (event.code === 'Space') {
            spaceHeldRef.current = false;
            setSpaceHeld(false);
          }
        }}
      >
        <svg
          ref={svgRef}
          class="nl-transform-preview-svg"
          data-testid="nl-transform-preview-svg"
          width={docWidth}
          height={docHeight}
          viewBox={`0 0 ${docWidth} ${docHeight}`}
          style={{
            width: `${docWidth}px`,
            height: `${docHeight}px`,
            aspectRatio: `${docWidth} / ${docHeight}`,
            overflow: 'visible',
            marginLeft: `${pasteboardInsets.left / Math.max(0.001, invZoom)}px`,
            marginTop: `${pasteboardInsets.top / Math.max(0.001, invZoom)}px`,
            marginRight: `${pasteboardInsets.right / Math.max(0.001, invZoom)}px`,
            marginBottom: `${pasteboardInsets.bottom / Math.max(0.001, invZoom)}px`,
          }}
          preserveAspectRatio="xMidYMid meet"
        >
          <g transform={`translate(${viewport.panX} ${viewport.panY}) scale(${viewport.zoom})`}>
          <DocumentArtworkContent
            document={document}
            components={components}
            assets={assets}
            maskPrefix={`nl-xform-${logicNode.id}`}
            tokens={tokens}
            nodeOverrides={previewOverrides}
            includeOffCanvasNodes
          />
          {targetNode && overlayGeom && (
            <g class="nl-transform-preview-guides">
              {/* Vector connector line from original center to destination center */}
              {(parsed.values.translateX !== 0 || parsed.values.translateY !== 0) && (
                <line
                  x1={targetNode.x + targetNode.width / 2}
                  y1={targetNode.y + targetNode.height / 2}
                  x2={overlayGeom.transformedCenter.x}
                  y2={overlayGeom.transformedCenter.y}
                  stroke="#38BDF8"
                  stroke-width={Math.max(1.5, strokeUnit * 1.25)}
                  stroke-dasharray="4 3"
                  pointer-events="none"
                />
              )}
              {/* Highlight box at the transformed destination (preserves x/y attrs & applies rotation/scale around Reference Origin) */}
              <rect
                x={destX}
                y={destY}
                width={targetNode.width}
                height={targetNode.height}
                transform={
                  parsed.values.rotate !== 0 ||
                  Math.abs(parsed.values.scaleX - 1) > 0.0005 ||
                  Math.abs(parsed.values.scaleY - 1) > 0.0005
                    ? `translate(${overlayGeom.transformedOriginPoint.x} ${overlayGeom.transformedOriginPoint.y}) rotate(${parsed.values.rotate}) scale(${parsed.values.scaleX} ${parsed.values.uniformScale ? parsed.values.scaleX : parsed.values.scaleY}) translate(${-overlayGeom.transformedOriginPoint.x} ${-overlayGeom.transformedOriginPoint.y})`
                    : undefined
                }
                fill="rgba(56, 189, 248, 0.08)"
                stroke="#38BDF8"
                stroke-width={Math.max(1.5, strokeUnit * 1.25)}
                pointer-events="none"
                data-testid="nl-transform-target-box"
              />
              {/* Reference Origin crosshair pin */}
              <g
                class="nl-transform-origin-pin"
                pointer-events="all"
                role="button"
                aria-label="Drag to change transform origin"
                style={{ cursor: 'grab' }}
                data-nl-origin-handle="true"
                data-testid="nl-transform-origin-pin"
              >
                <circle
                  cx={overlayGeom.transformedOriginPoint.x}
                  cy={overlayGeom.transformedOriginPoint.y}
                  r={Math.max(9, 12 * invZoom)}
                  fill="transparent"
                  stroke="none"
                  pointer-events="all"
                  data-nl-origin-handle="true"
                  data-testid="nl-transform-origin-hit-target"
                />
                <circle
                  cx={overlayGeom.transformedOriginPoint.x}
                  cy={overlayGeom.transformedOriginPoint.y}
                  r={Math.max(3.5, 4 * invZoom)}
                  fill="#0F172A"
                  stroke="#F59E0B"
                  stroke-width={Math.max(1.25, 1.5 * invZoom)}
                />
                <line
                  x1={overlayGeom.transformedOriginPoint.x - 6 * invZoom}
                  y1={overlayGeom.transformedOriginPoint.y}
                  x2={overlayGeom.transformedOriginPoint.x + 6 * invZoom}
                  y2={overlayGeom.transformedOriginPoint.y}
                  stroke="#F59E0B"
                  stroke-width={Math.max(1, 1.2 * invZoom)}
                />
                <line
                  x1={overlayGeom.transformedOriginPoint.x}
                  y1={overlayGeom.transformedOriginPoint.y - 6 * invZoom}
                  x2={overlayGeom.transformedOriginPoint.x}
                  y2={overlayGeom.transformedOriginPoint.y + 6 * invZoom}
                  stroke="#F59E0B"
                  stroke-width={Math.max(1, 1.2 * invZoom)}
                />
              </g>
              {/* Rotate handle stem & interactive knob */}
              <line
                x1={overlayGeom.rotateStemStart.x}
                y1={overlayGeom.rotateStemStart.y}
                x2={overlayGeom.rotateHandlePoint.x}
                y2={overlayGeom.rotateHandlePoint.y}
                stroke="#38BDF8"
                stroke-width={Math.max(1.2, 1.4 * invZoom)}
                pointer-events="none"
              />
              <circle
                cx={overlayGeom.rotateHandlePoint.x}
                cy={overlayGeom.rotateHandlePoint.y}
                r={rotateHandleR}
                fill="#FFFFFF"
                stroke="#38BDF8"
                stroke-width={Math.max(1.5, 1.75 * invZoom)}
                style={{ cursor: 'grab' }}
                data-nl-rotate-handle="true"
                data-testid="nl-transform-rotate-handle"
              />
              {/* 8 interactive Scale/Resize handles */}
              {overlayGeom.scaleHandles.map(({ id, point }) => (
                <rect
                  key={`nl-scale-${id}`}
                  x={point.x - handleHalf}
                  y={point.y - handleHalf}
                  width={handleHalf * 2}
                  height={handleHalf * 2}
                  rx={Math.max(1, 1.5 * invZoom)}
                  fill="#FFFFFF"
                  stroke="#38BDF8"
                  stroke-width={Math.max(1.25, 1.5 * invZoom)}
                  style={{ cursor: id === 'n' || id === 's' ? 'ns-resize' : id === 'e' || id === 'w' ? 'ew-resize' : 'nwse-resize' }}
                  data-nl-scale-handle={id}
                  data-testid={`nl-transform-scale-handle-${id}`}
                />
              ))}
            </g>
          )}
          {guides.length > 0 && (
            <g class="canvas-guides-layer" data-testid="nl-transform-snap-guides" pointer-events="none">
              {guides.map((guide, index) => {
                const kindClass = guide.kind ? ` is-${guide.kind}` : '';
                const isCenterGuide = guide.label === 'Center';
                const centerCrossHalf = 7 * invZoom;
                const x1 = guide.axis === 'x'
                  ? (guide.x1 ?? guide.position)
                  : (guide.x1 ?? 0);
                const y1 = guide.axis === 'y'
                  ? (guide.y1 ?? guide.position)
                  : (guide.y1 ?? 0);
                const x2 = guide.axis === 'x'
                  ? (guide.x2 ?? guide.position)
                  : (guide.x2 ?? docWidth);
                const y2 = guide.axis === 'y'
                  ? (guide.y2 ?? guide.position)
                  : (guide.y2 ?? docHeight);

                return (
                  <g key={`nl-guide-${guide.axis}-${guide.kind ?? 'base'}-${index}`} pointer-events="none">
                    <line
                      class={`canvas-guide${kindClass}${isCenterGuide ? ' is-center' : ''}`}
                      data-guide-axis={guide.axis}
                      data-guide-kind={guide.kind ?? 'alignment'}
                      data-guide-center={isCenterGuide ? 'true' : undefined}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      vector-effect="non-scaling-stroke"
                      pointer-events="none"
                    />

                    {guide.marker && (
                      guide.marker.kind === 'center' ? (
                        <g class="canvas-guide-center-marker" pointer-events="none">
                          <line
                            class="canvas-guide-center-cross"
                            x1={guide.marker.x - centerCrossHalf}
                            y1={guide.marker.y}
                            x2={guide.marker.x + centerCrossHalf}
                            y2={guide.marker.y}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                          <line
                            class="canvas-guide-center-cross"
                            x1={guide.marker.x}
                            y1={guide.marker.y - centerCrossHalf}
                            x2={guide.marker.x}
                            y2={guide.marker.y + centerCrossHalf}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                          <circle
                            class="canvas-guide-marker is-center"
                            cx={guide.marker.x}
                            cy={guide.marker.y}
                            r={4 * invZoom}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                        </g>
                      ) : (
                        <circle
                          class="canvas-guide-marker"
                          cx={guide.marker.x}
                          cy={guide.marker.y}
                          r={markerRadius}
                          vector-effect="non-scaling-stroke"
                          pointer-events="none"
                        />
                      )
                    )}

                    {guide.kind === 'fractional' && guide.label && (
                      <g
                        class="canvas-guide-chip is-fractional"
                        transform={`translate(${guide.axis === 'x' ? x1 : x1 + 18 * invZoom} ${guide.axis === 'x' ? y1 + 12 * invZoom : y1}) scale(${invZoom})`}
                        pointer-events="none"
                      >
                        <rect x="-14" y="-7.5" width="28" height="15" rx="3" />
                        <text x="0" y="0.5" text-anchor="middle" dominant-baseline="middle">
                          {guide.label}
                        </text>
                      </g>
                    )}

                    {guide.spacingSegments && guide.spacingSegments.map((seg, segIndex) => {
                      const midX = (seg.x1 + seg.x2) * 0.5;
                      const midY = (seg.y1 + seg.y2) * 0.5;
                      const labelText = `${seg.value}`;
                      const chipWidth = Math.max(22, labelText.length * 6.5 + 8);
                      return (
                        <g key={`nl-guide-seg-${index}-${segIndex}`} pointer-events="none">
                          <line
                            class="canvas-guide-spacing-line"
                            x1={seg.x1}
                            y1={seg.y1}
                            x2={seg.x2}
                            y2={seg.y2}
                            vector-effect="non-scaling-stroke"
                            pointer-events="none"
                          />
                          {seg.orientation === 'horizontal' ? (
                            <>
                              <line class="canvas-guide-spacing-tick" x1={seg.x1} y1={seg.y1 - tickHalf} x2={seg.x1} y2={seg.y1 + tickHalf} vector-effect="non-scaling-stroke" pointer-events="none" />
                              <line class="canvas-guide-spacing-tick" x1={seg.x2} y1={seg.y2 - tickHalf} x2={seg.x2} y2={seg.y2 + tickHalf} vector-effect="non-scaling-stroke" pointer-events="none" />
                            </>
                          ) : (
                            <>
                              <line class="canvas-guide-spacing-tick" x1={seg.x1 - tickHalf} y1={seg.y1} x2={seg.x1 + tickHalf} y2={seg.y1} vector-effect="non-scaling-stroke" pointer-events="none" />
                              <line class="canvas-guide-spacing-tick" x1={seg.x2 - tickHalf} y1={seg.y2} x2={seg.x2 + tickHalf} y2={seg.y2} vector-effect="non-scaling-stroke" pointer-events="none" />
                            </>
                          )}
                          {seg.value > 0 && (
                            <g
                              class="canvas-guide-chip"
                              transform={`translate(${midX} ${midY}) scale(${invZoom})`}
                              pointer-events="none"
                            >
                              <rect x={-chipWidth * 0.5} y="-7.5" width={chipWidth} height="15" rx="3" />
                              <text x="0" y="0.5" text-anchor="middle" dominant-baseline="middle">
                                {labelText}
                              </text>
                            </g>
                          )}
                        </g>
                      );
                    })}
                  </g>
                );
              })}
            </g>
          )}
          </g>
        </svg>
        <div class="nl-transform-preview-viewport-controls" aria-label="Preview viewport controls">
          <button type="button" aria-label="Zoom out preview" title="Zoom out (−)" onClick={() => zoomViewportAtRootPoint({ x: docWidth / 2, y: docHeight / 2 }, viewportRef.current.zoom / 1.12)}>−</button>
          <span class="nl-transform-preview-zoom" data-testid="nl-transform-preview-zoom">{Math.round(viewport.zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in preview" title="Zoom in (+)" onClick={() => zoomViewportAtRootPoint({ x: docWidth / 2, y: docHeight / 2 }, viewportRef.current.zoom * 1.12)}>+</button>
          <button type="button" aria-label="Fit preview" title="Fit artboard (Home)" onClick={fitViewport}>Fit</button>
          <button type="button" aria-label="Reset preview view" title="Reset view (0)" onClick={resetViewport}>Reset View</button>
        </div>
      </div>
      </section>
    </div>
  );
}
