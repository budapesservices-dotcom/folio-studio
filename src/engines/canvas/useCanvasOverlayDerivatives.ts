import { useMemo } from 'preact/hooks';
import type { DesignNode, PathNode } from '../../core/document/types';
import type { getEffectiveLayerStates } from '../../core/document/layers';
import {
  findNearestSegmentHit,
  hitTestPlanarFace,
  nodeLocalPointToWorld,
  worldPointToNodeLocal,
  type PlanarArrangement,
} from '../../core/document/vector';
import { isAutoLayoutContainer } from './autoLayoutHandles';
import type { LiveEraserPreview } from './CanvasSceneLayer';
import { computeSpacingRedlines, type Bounds } from './geometry';
import { extractSampledColor } from './tools/colorSampling';
import { getLoadedVectorDrawingEngine } from './tools/vectorDrawingLoader';
import type {
  CanvasToolId,
  CanvasToolOptions,
  CanvasToolOverlay,
  CanvasToolSession,
} from './tools/types';
import { VECTOR_OVERLAY_TOOLS } from './canvasTypes';

export interface UseCanvasOverlayDerivativesParams {
  toolId: CanvasToolId;
  toolOptions: CanvasToolOptions;
  toolSession: CanvasToolSession | null;
  rawToolOverlay: CanvasToolOverlay | null;
  toolCursor: string;
  gpuHybridActive: boolean;
  selectableNodes: DesignNode[];
  selectedNodeIds: string[];
  selectedNodes: DesignNode[];
  selectedPathNodes: PathNode[];
  /** Paths temporarily shown for Direct Selection Anchor hover affordances. */
  vectorAnchorPaths?: PathNode[];
  selectionBounds: Bounds | null;
  nodeById: Map<string, DesignNode>;
  layerStates: ReturnType<typeof getEffectiveLayerStates>;
  effectiveDocWidth: number;
  documentHeight: number;
  documentBackground: string;
  invZoom: number;
  altHeld: boolean;
  shiftHeld: boolean;
  hoverPoint: { x: number; y: number } | null;
  hoverNodeId: string | null;
  customPivot: { x: number; y: number } | null;
  shapeBuilderHoverArrangement: PlanarArrangement | null;
}

export function useCanvasOverlayDerivatives({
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
  vectorAnchorPaths,
  selectionBounds,
  nodeById,
  layerStates,
  effectiveDocWidth,
  documentHeight,
  documentBackground,
  invZoom,
  altHeld,
  shiftHeld,
  hoverPoint,
  hoverNodeId,
  customPivot,
  shapeBuilderHoverArrangement,
}: UseCanvasOverlayDerivativesParams) {
  const effectiveCursor = toolId === 'eraser' && hoverPoint ? 'none' : toolCursor;
  const isActiveEraserDrag = toolId === 'eraser' && toolSession?.kind === 'freehand' && toolSession.mode === 'eraser';
  const showVectorAnchors = VECTOR_OVERLAY_TOOLS.has(toolId) && (vectorAnchorPaths ?? selectedPathNodes).length > 0;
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
      : { x: 0, y: 0, width: effectiveDocWidth, height: documentHeight };
    return computeSpacingRedlines(selectionBounds, targetBounds);
  }, [altHeld, toolSession, selectionBounds, toolId, selectedNodeIds, hoverNodeId, nodeById, layerStates, effectiveDocWidth, documentHeight]);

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
    const sampled = extractSampledColor(hitNode, documentBackground, preferTarget);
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
  }, [toolId, hoverPoint, hoverNodeId, nodeById, documentBackground, shiftHeld]);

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

  return {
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
  };
}
