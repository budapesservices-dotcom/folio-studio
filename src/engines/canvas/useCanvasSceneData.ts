import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { nodeHasMediaFill } from '../../core/document/mediaFill';
import type { RefObject } from 'preact';
import type {
  AssetReference,
  BreakpointId,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  FolioDocument,
  PathNode,
} from '../../core/document/types';
import {
  buildFrameClipAncestorMap,
  buildLayerClipMaskMap,
  doesNodeClipChildren,
  expandSelectedLayerIds,
  getEffectiveLayerStates,
} from '../../core/document/layers';
import { getAuthoritativePaintOrder } from './hitTest';
import { getAssetCacheRevision, subscribeAssetCacheUpdates } from '../../core/persistence/assetStore';
import { computeAutoLayoutNodes } from '../layout/autoLayout';
import { isMotionEvaluatedNodes } from '../animation/evaluator/poseApplication';
import { decomposeNodesForShapeBuilder } from '../../core/document/vector';
import { sanitizeMaskIdSegment } from './svgIds';
import { findVisualStyleOnlyChangedIndices } from './sceneDiff';
import { hasActiveNodeOverrides, hasActiveNodeTransformOverrides } from './transformUtils';
import { applyPrototypeOverridesToNodes } from '../prototype/overrideResolution';
import type { PrototypeNodeOverride } from '../prototype/runtime';
import {
  buildChildrenByParentIndex,
  buildRenderOrderIndex,
  buildSpatialIndexForNodes,
  computeVisibleArtboardRect,
  cullVisibleRenderNodes,
} from './canvasHelpers';
import {
  type GpuSceneMetrics,
  type ViewportRendererMode,
} from './gpu/types';
import { shouldActivateHybridGpu } from './gpu/activationPolicy';

import { getVisualSelectionBounds } from './geometry';
function countComponentWorkloadNodes(
  nodes: readonly DesignNode[],
  componentById: ReadonlyMap<string, ComponentDefinition>,
  visitedComponentIds: ReadonlySet<string> = new Set(),
): number {
  let count = nodes.length;
  for (const node of nodes) {
    if (node.type !== 'component-instance' || visitedComponentIds.has(node.componentId)) continue;
    const component = componentById.get(node.componentId);
    if (!component) continue;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(node.componentId);
    count += countComponentWorkloadNodes(component.document.nodes, componentById, nextVisited);
  }
  return count;
}

function componentTreeHasAnimatedWorkload(
  nodes: readonly DesignNode[],
  componentById: ReadonlyMap<string, ComponentDefinition>,
  visitedComponentIds: ReadonlySet<string> = new Set(),
): boolean {
  for (const node of nodes) {
    if (node.type !== 'component-instance' || visitedComponentIds.has(node.componentId)) continue;
    const component = componentById.get(node.componentId);
    if (!component) continue;
    if (
      Boolean(component.document.rigs && component.document.rigs.length > 0) ||
      Boolean(component.animations?.some((clip) =>
        clip.tracks.length > 0 || (clip.boneTracks?.length ?? 0) > 0,
      ))
    ) return true;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(node.componentId);
    if (componentTreeHasAnimatedWorkload(component.document.nodes, componentById, nextVisited)) return true;
  }
  return false;
}

function componentTreeHasMediaFill(
  nodes: readonly DesignNode[],
  componentById: ReadonlyMap<string, ComponentDefinition>,
  visitedComponentIds: ReadonlySet<string> = new Set(),
): boolean {
  for (const node of nodes) {
    if (nodeHasMediaFill(node)) return true;
    if (node.type !== 'component-instance' || visitedComponentIds.has(node.componentId)) continue;
    const component = componentById.get(node.componentId);
    if (!component) continue;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(node.componentId);
    if (componentTreeHasMediaFill(component.document.nodes, componentById, nextVisited)) return true;
  }
  return false;
}


import {
  computeAutoPageHeightDetails,
  type AutoPageHeightResult,
} from './pageHeight';
import type { CanvasToolId, ToolWorkspaceScope } from './tools/types';

export interface UseCanvasSceneDataParams {
  document: FolioDocument;
  workspace?: ToolWorkspaceScope;
  components: ComponentDefinition[];
  assets: readonly AssetReference[];
  designTokens: DesignTokenCollection | undefined;
  activeBreakpoint: BreakpointId;
  effectiveDocWidth: number;
  selectedNodeIds: string[];
  toolId: CanvasToolId;
  previewNodes: DesignNode[] | null;
  zoom: number;
  pan: { x: number; y: number };
  renderedSvgWidth: number;
  scrollAreaRef: RefObject<HTMLDivElement>;
  svgRef: RefObject<SVGSVGElement>;
  rendererMode: ViewportRendererMode;
  onGpuMetrics?: (metrics: GpuSceneMetrics | null) => void;
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
}

export function useCanvasSceneData({
  document,
  workspace = 'main',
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
  rendererMode,
  onGpuMetrics,
  nodeOverrides,
}: UseCanvasSceneDataParams) {
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);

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

    if (isMotionEvaluatedNodes(document.nodes)) {
      return document.nodes;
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
        resolvedLayoutNodes,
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
      childrenByParent: ReturnType<typeof buildChildrenByParentIndex>;
      renderOrderById: ReturnType<typeof buildRenderOrderIndex>;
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
          childrenByParent: prev.data.childrenByParent,
          renderOrderById: prev.data.renderOrderById,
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
    const renderNodes = getAuthoritativePaintOrder(staticCanvasNodes).filter((node) => {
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
      spatialIndex: buildSpatialIndexForNodes(renderNodes, byId),
      childrenByParent: buildChildrenByParentIndex(staticCanvasNodes),
      renderOrderById: buildRenderOrderIndex(renderNodes),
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
            displayedNodes,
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
    renderOrderById,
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
        renderOrderById: staticSceneData.renderOrderById,
      };
    }
    if (canIsolatePreviewNodes) {
      const byId = new Map(staticSceneData.nodeById);
      for (let i = 0; i < previewNodes.length; i += 1) {
        const preview = previewNodes[i];
        byId.set(preview.id, preview);
      }
      return {
        nodeById: byId,
        layerStates: staticSceneData.layerStates,
        clipMaskMap: staticSceneData.clipMaskMap,
        frameClipMap: staticSceneData.frameClipMap,
        visibleRenderNodes: staticSceneData.visibleRenderNodes,
        selectableNodes: staticSceneData.selectableNodes,
        spatialIndex: staticSceneData.spatialIndex,
        renderOrderById: staticSceneData.renderOrderById,
      };
    }
    const byId = new Map(canvasNodes.map((node) => [node.id, node]));
    const states = getEffectiveLayerStates(canvasNodes);
    const masks = buildLayerClipMaskMap(canvasNodes, byId);
    const frameClips = buildFrameClipAncestorMap(canvasNodes, byId);
    const renderNodes = getAuthoritativePaintOrder(canvasNodes).filter((node) => {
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
      spatialIndex: buildSpatialIndexForNodes(renderNodes, byId),
      renderOrderById: buildRenderOrderIndex(renderNodes),
    };
  }, [canIsolatePreviewNodes, canvasNodes, previewNodes, staticSceneData]);

  const sceneCanvasNodes = canIsolatePreviewNodes ? staticCanvasNodes : canvasNodes;
  const sceneNodeById = canIsolatePreviewNodes ? staticSceneData.nodeById : nodeById;
  const sceneClipMaskMap = canIsolatePreviewNodes ? staticSceneData.clipMaskMap : clipMaskMap;
  const sceneFrameClipMap = canIsolatePreviewNodes ? staticSceneData.frameClipMap : frameClipMap;
  const sceneVisibleRenderNodes = canIsolatePreviewNodes ? staticSceneData.visibleRenderNodes : visibleRenderNodes;
  const sceneSpatialIndex = canIsolatePreviewNodes ? staticSceneData.spatialIndex : spatialIndex;

  const isActiveDragPreview = Boolean(previewNodes && previewNodes.length > 0);
  const prevAutoHeightRef = useRef<{ docId: string; height: number }>({
    docId: document.id,
    height: document.height,
  });

  const pageHeightMetrics = useMemo<AutoPageHeightResult>(() => {
    if (workspace !== 'main') {
      const safeH = Math.max(1, Math.round(document.height || 1));
      return {
        mode: 'fixed',
        minHeight: safeH,
        contentBottom: 0,
        effectiveHeight: safeH,
        isExpanded: false,
        exceedsMinHeight: false,
        qualifyingNodeCount: 0,
      };
    }
    const prevHeight =
      prevAutoHeightRef.current.docId === document.id
        ? prevAutoHeightRef.current.height
        : undefined;
    const computed = computeAutoPageHeightDetails(document, {
      nodesOverride: displayedNodes,
      docWidthOverride: effectiveDocWidth,
      isDragging: isActiveDragPreview,
      previousHeight: prevHeight,
    });
    prevAutoHeightRef.current = {
      docId: document.id,
      height: computed.effectiveHeight,
    };
    return computed;
  }, [
    workspace,
    document,
    displayedNodes,
    effectiveDocWidth,
    isActiveDragPreview,
  ]);

  const effectiveDocHeight = pageHeightMetrics.effectiveHeight;

  const visibleArtboardRect = useMemo(
    () =>
      computeVisibleArtboardRect(
        scrollAreaRef.current,
        svgRef.current,
        effectiveDocWidth,
        effectiveDocHeight,
      ),
    [effectiveDocWidth, effectiveDocHeight, zoom, pan.x, pan.y, renderedSvgWidth],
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

  const componentByIdForGpuPolicy = useMemo(
    () => new Map(components.map((component) => [component.id, component])),
    [components],
  );

  const hasAnimatedComponentInstance = useMemo(
    () => componentTreeHasAnimatedWorkload(sceneCanvasNodes, componentByIdForGpuPolicy),
    [sceneCanvasNodes, componentByIdForGpuPolicy],
  );

  const hasRuntimeOverrides = useMemo(
    () => hasActiveNodeOverrides(nodeOverrides),
    [nodeOverrides],
  );

  // The current GPU scene packer does not project root-node Node Logic transforms.
  // Keep active transform overrides on SVG DOM so Canvas uses the same transform
  // resolver as Preview, including numeric channels and custom transform origins.
  const hasRuntimeTransformOverrides = useMemo(
    () => hasActiveNodeTransformOverrides(nodeOverrides),
    [nodeOverrides],
  );

  const hasMediaFillNodes = useMemo(
    () => componentTreeHasMediaFill(sceneCanvasNodes, componentByIdForGpuPolicy),
    [sceneCanvasNodes, componentByIdForGpuPolicy],
  );

  const gpuWorkloadNodeCount = useMemo(
    () => countComponentWorkloadNodes(sceneCanvasNodes, componentByIdForGpuPolicy),
    [sceneCanvasNodes, componentByIdForGpuPolicy],
  );

  const hasPasteboardNodes = useMemo(
    () => sceneCanvasNodes.some((node) => {
      if (node.onCanvas === false) return true;
      if (node.visible === false) return false;
      const values = [node.x, node.y, node.width, node.height, node.rotation];
      if (!values.every(Number.isFinite)) return false;
      const width = Math.max(0, node.width);
      const height = Math.max(0, node.height);
      const radians = (node.rotation * Math.PI) / 180;
      const halfWidth = (Math.abs(Math.cos(radians)) * width + Math.abs(Math.sin(radians)) * height) / 2;
      const halfHeight = (Math.abs(Math.sin(radians)) * width + Math.abs(Math.cos(radians)) * height) / 2;
      const centerX = node.x + width / 2;
      const centerY = node.y + height / 2;
      return centerX - halfWidth < 0
        || centerY - halfHeight < 0
        || centerX + halfWidth > effectiveDocWidth
        || centerY + halfHeight > effectiveDocHeight;
    }),
    [sceneCanvasNodes, effectiveDocWidth, effectiveDocHeight],
  );

  const gpuHybridActive = shouldActivateHybridGpu({
    rendererMode,
    nodeCount: gpuWorkloadNodeCount,
    hasPasteboardNodes,
    hasAnimatedComponentInstance,
    hasRuntimeOverrides,
    hasRuntimeTransformOverrides,
    hasMediaFillNodes,
  });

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
      // The canvas outline/handles and the Select tool must use identical transformed glyph bounds.
      selectionBounds: getVisualSelectionBounds(boundsNodes, nodeById),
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

  return {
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
    renderOrderById,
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
  };
}
