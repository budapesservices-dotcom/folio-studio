/**
 * Preact Hybrid GPU Viewport Layer.
 *
 * Mounts behind `<svg class="artboard">` when Hybrid GPU rendering is active.
 * Static artwork renders via WebGL2 instanced SDF quads + 512x512 LRU tile cache
 * (0 static artwork SVG DOM nodes), while selection outlines, resize/rotate handles,
 * Bezier anchors, snapping guides, redlines, and inline text stay razor-sharp in SVG.
 */

import { memo } from 'preact/compat';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  DocumentRigPoseInput,
} from '../../../core/document/types';
import { isVideoFillPaint } from '../../../core/document/mediaFill';
import type { PrototypeNodeOverride } from '../../prototype/overrideResolution';
import { subscribeCanvasAnimationFrame, type CanvasAnimationFrame } from '../animationFrameBridge';
import { subscribeAssetCacheUpdates } from '../../../core/persistence/assetStore';
import {
  HybridGpuViewportEngine,
  recordHybridGpuInitializationFailure,
  recordHybridGpuRenderFailure,
} from './gpuRenderer';
import type { GpuSceneMetrics, ViewportRect } from './types';

export interface GpuViewportLayerProps {
  readonly active: boolean;
  readonly docWidth: number;
  readonly docHeight: number;
  readonly background: string;
  readonly canvasNodes: readonly DesignNode[];
  readonly renderNodes: readonly DesignNode[];
  readonly viewportRect: ViewportRect | null;
  readonly zoom: number;
  readonly components: readonly ComponentDefinition[];
  readonly assets?: readonly AssetReference[];
  readonly nodeById: ReadonlyMap<string, DesignNode>;
  readonly clipMaskMap: ReadonlyMap<string, string[]>;
  readonly frameClipMap: ReadonlyMap<string, string[]>;
  readonly componentById: ReadonlyMap<string, ComponentDefinition>;
  readonly assetById?: ReadonlyMap<string, AssetReference>;
  readonly tokens?: DesignTokenCollection;
  readonly hiddenNodeIds?: ReadonlySet<string> | null;
  readonly inlineEditNodeId: string | null;
  readonly animationFrameScopeKey?: string | null;
  readonly animationTimeMs?: number;
  readonly nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly instanceRigPosesByPath?: Readonly<Record<string, Readonly<DocumentRigPoseInput>>>;
  readonly onMetrics?: (metrics: GpuSceneMetrics) => void;
}

function sceneHasAutoplayVideoFill(
  nodes: readonly DesignNode[],
  componentById: ReadonlyMap<string, ComponentDefinition>,
  visitedComponentIds: ReadonlySet<string> = new Set(),
): boolean {
  for (const node of nodes) {
    const fills = 'style' in node && 'fills' in node.style
      ? (node.style as { fills?: readonly unknown[] }).fills
      : undefined;
    if (
      Array.isArray(fills) &&
      fills.some((paint: unknown) =>
        isVideoFillPaint(paint) && paint.visible !== false && paint.autoplay !== false,
      )
    ) return true;
    if (node.type !== 'component-instance' || visitedComponentIds.has(node.componentId)) continue;
    const component = componentById.get(node.componentId);
    if (!component) continue;
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(node.componentId);
    if (sceneHasAutoplayVideoFill(component.document.nodes, componentById, nextVisited)) return true;
  }
  return false;
}

export const GpuViewportLayer = memo(function GpuViewportLayer({
  active,
  docWidth,
  docHeight,
  background,
  canvasNodes,
  renderNodes,
  viewportRect,
  zoom,
  components,
  assets,
  nodeById,
  clipMaskMap,
  frameClipMap,
  componentById,
  assetById,
  tokens,
  hiddenNodeIds,
  inlineEditNodeId,
  animationFrameScopeKey,
  animationTimeMs,
  nodeOverrides,
  instanceRigPosesByPath,
  onMetrics,
}: GpuViewportLayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const instancedCanvasRef = useRef<HTMLCanvasElement>(null);
  const webgpuCanvasRef = useRef<HTMLCanvasElement>(null);
  const tileCanvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<HybridGpuViewportEngine | null>(null);
  const animationFrameRef = useRef<CanvasAnimationFrame | null>(null);
  const renderFrameRef = useRef<() => void>(() => undefined);
  const frameSequenceRef = useRef(0);
  const lastMetricsPublishedAtRef = useRef<number | null>(null);
  const [assetVersion, setAssetVersion] = useState(0);

  const hasAutoplayVideo = useMemo(
    () => sceneHasAutoplayVideoFill(canvasNodes, componentById),
    [canvasNodes, componentById],
  );

  // Invalidate cached tiles immediately when IndexedDB asset hydration finishes
  useEffect(() => {
    if (!active) return;
    return subscribeAssetCacheUpdates(() => {
      engineRef.current?.invalidateTiles();
      setAssetVersion((v) => v + 1);
    });
  }, [active]);

  // Initialize / dispose GPU engine tied to `active` lifecycle, then opportunistically upgrade to WebGPU
  useEffect(() => {
    if (!active) {
      if (engineRef.current) {
        engineRef.current.dispose();
        engineRef.current = null;
      }
      return;
    }

    const instanced = instancedCanvasRef.current;
    const webgpuCanvas = webgpuCanvasRef.current;
    const tile = tileCanvasRef.current;
    if (!instanced || !tile) return;

    let engine: HybridGpuViewportEngine;
    try {
      engine = new HybridGpuViewportEngine(instanced, tile, 64);
    } catch (error) {
      recordHybridGpuInitializationFailure(error);
      return;
    }
    engineRef.current = engine;

    let cancelled = false;
    if (webgpuCanvas) {
      void engine.upgradeToWebGpuAsync(webgpuCanvas).then((upgraded) => {
        if (!cancelled && upgraded && engineRef.current === engine) {
          setAssetVersion((v) => v + 1);
        }
      });
    }

    return () => {
      cancelled = true;
      engine.dispose();
      if (engineRef.current === engine) {
        engineRef.current = null;
      }
    };
  }, [active]);

  // The renderer is called imperatively by both prop changes and the animation bridge.
  // Animation/video frames therefore do not create a Preact state update per frame.
  renderFrameRef.current = () => {
    if (!active || !engineRef.current) return;
    const container = containerRef.current;
    if (!container) return;

    const rect = container.getBoundingClientRect();
    const displayW = rect.width > 8 ? rect.width : docWidth * Math.max(0.25, zoom);
    const displayH = rect.height > 8 ? rect.height : docHeight * Math.max(0.25, zoom);
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const effectiveViewport: ViewportRect = viewportRect ?? {
      x: 0,
      y: 0,
      width: docWidth,
      height: docHeight,
    };
    const frameTimeMs = animationFrameRef.current?.animationTimeMs ?? animationTimeMs;

    let metrics: GpuSceneMetrics;
    try {
      metrics = engineRef.current.renderFrame({
      docWidth,
      docHeight,
      background,
      renderNodes,
      viewportRect: effectiveViewport,
      dpr,
      displayWidthPx: displayW,
      displayHeightPx: displayH,
      hiddenNodeIds,
      inlineEditNodeId,
      animationTimeMs: frameTimeMs,
      nodeOverrides,
      instanceRigPosesByPath,
      dynamicFrameKey: frameSequenceRef.current,
      richContext: {
        allNodes: canvasNodes,
        components,
        componentById,
        assets,
        assetById,
        tokens,
        clipMaskMap,
        frameClipMap,
        nodeById,
        onAsyncAssetLoaded: () => {
          engineRef.current?.invalidateTiles();
          setAssetVersion((v) => v + 1);
        },
      },
      });
    } catch (error) {
      recordHybridGpuRenderFailure(error);
      return;
    }

    const now = performance.now();
    if (
      lastMetricsPublishedAtRef.current === null ||
      now - lastMetricsPublishedAtRef.current >= 250
    ) {
      lastMetricsPublishedAtRef.current = now;
      onMetrics?.(metrics);
    }
  };

  // Re-render when scene inputs change, while frame updates arrive directly from the bridge.
  useEffect(() => {
    renderFrameRef.current();
  }, [
    active,
    docWidth,
    docHeight,
    background,
    canvasNodes,
    renderNodes,
    viewportRect,
    zoom,
    components,
    assets,
    nodeById,
    clipMaskMap,
    frameClipMap,
    componentById,
    assetById,
    tokens,
    hiddenNodeIds,
    inlineEditNodeId,
    animationTimeMs,
    nodeOverrides,
    instanceRigPosesByPath,
    assetVersion,
    onMetrics,
  ]);

  useEffect(() => {
    if (!active || !animationFrameScopeKey) {
      animationFrameRef.current = null;
      return;
    }
    return subscribeCanvasAnimationFrame(animationFrameScopeKey, (frame) => {
      animationFrameRef.current = frame;
      frameSequenceRef.current += 1;
      renderFrameRef.current();
    });
  }, [active, animationFrameScopeKey]);

  useEffect(() => {
    if (!active || !hasAutoplayVideo || typeof window === 'undefined') return;
    let cancelled = false;
    let rafId = 0;
    const tick = () => {
      if (cancelled) return;
      frameSequenceRef.current += 1;
      renderFrameRef.current();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
    };
  }, [active, hasAutoplayVideo]);

  if (!active) return null;

  return (
    <div
      ref={containerRef}
      class="gpu-viewport-layer"
      data-gpu-viewport="active"
      aria-hidden="true"
    >
      <canvas ref={instancedCanvasRef} class="gpu-viewport-canvas gpu-instanced-layer" />
      <canvas
        ref={webgpuCanvasRef}
        class="gpu-viewport-canvas gpu-instanced-layer"
        style={{ display: 'none' }}
      />
      <canvas ref={tileCanvasRef} class="gpu-viewport-canvas gpu-tile-layer" />
    </div>
  );
});
