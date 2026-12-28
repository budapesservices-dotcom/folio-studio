import { useMemo, useRef } from 'preact/hooks';
import type { JSX } from 'preact';
import type {
  AssetReference,
  ComponentDefinition,
  DesignTokenCollection,
  FolioDocument,
  PrototypeStateDef,
} from '../../core/document/types';
import { buildFrameClipAncestorMap, buildLayerClipMaskMap, getEffectiveLayerStates, getLayerRenderOrder } from '../../core/document/layers';
import { applyPrototypeOverridesToNodes } from '../../engines/prototype/overrideResolution';
import type { PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import { computeAutoLayoutNodes } from '../../engines/layout/autoLayout';
import { CanvasSceneLayer } from '../../engines/canvas/CanvasSceneLayer';
import { sanitizeMaskIdSegment } from '../../engines/canvas/svgIds';

export interface PrototypeCanvasArtboardProps {
  scopeId: string;
  document: FolioDocument;
  state: PrototypeStateDef;
  components: readonly ComponentDefinition[];
  assets: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  onSelectNode: (nodeId: string) => void;
  onMoveNode: (nodeId: string, position: { x: number; y: number }) => void;
}

/** State projection rendered by the same SVG scene renderer as Main / Component Canvas. */
export function PrototypeCanvasArtboard({
  scopeId,
  document,
  state,
  components,
  assets,
  designTokens,
  onSelectNode,
  onMoveNode,
}: PrototypeCanvasArtboardProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    nodeId: string;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const layoutNodes = useMemo(() => computeAutoLayoutNodes(document.nodes, {
    breakpoint: 'desktop',
    tokens: designTokens,
    canvasWidth: document.width,
  }), [document.nodes, document.width, designTokens]);

  const nodeOverrides = useMemo(() => {
    if (!state.addedNodeIds?.length) {
      return state.propertyOverrides as Readonly<Record<string, PrototypeNodeOverride>>;
    }
    const overrides: Record<string, PrototypeNodeOverride> = {
      ...state.propertyOverrides,
    } as Record<string, PrototypeNodeOverride>;
    for (const nodeId of state.addedNodeIds) {
      if (!nodeId || overrides[nodeId]?.visible !== undefined) continue;
      overrides[nodeId] = { ...overrides[nodeId], visible: true };
    }
    return overrides;
  }, [state.propertyOverrides, state.addedNodeIds]);
  const canvasNodes = useMemo(
    () => applyPrototypeOverridesToNodes(layoutNodes, nodeOverrides),
    [layoutNodes, nodeOverrides],
  );
  const nodeById = useMemo(() => new Map(canvasNodes.map((node) => [node.id, node])), [canvasNodes]);
  const layerStates = useMemo(() => getEffectiveLayerStates(canvasNodes), [canvasNodes]);
  const clipMaskMap = useMemo(() => buildLayerClipMaskMap(canvasNodes, nodeById), [canvasNodes, nodeById]);
  const frameClipMap = useMemo(() => buildFrameClipAncestorMap(canvasNodes, nodeById), [canvasNodes, nodeById]);
  const renderNodes = useMemo(() => getLayerRenderOrder(canvasNodes).filter((node) => {
    const state = layerStates.get(node.id);
    if (!state?.visible) return false;
    return (clipMaskMap.get(node.id) ?? []).every((baseId) => layerStates.get(baseId)?.visible);
  }), [canvasNodes, layerStates, clipMaskMap]);
  const componentById = useMemo(() => new Map(components.map((component) => [component.id, component])), [components]);
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const maskPrefix = useMemo(
    () => `prototype-artboard-${sanitizeMaskIdSegment(scopeId)}-${sanitizeMaskIdSegment(state.id)}`,
    [scopeId, state.id],
  );

  const beginNodeDrag = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element;
    const wrapper = target.closest<SVGGElement>('[data-node-id]');
    const nodeId = wrapper?.getAttribute('data-node-id');
    if (!nodeId) return;
    const node = nodeById.get(nodeId);
    if (!node || layerStates.get(nodeId)?.locked) return;
    event.preventDefault();
    event.stopPropagation();
    dragRef.current = {
      pointerId: event.pointerId,
      nodeId,
      startX: event.clientX,
      startY: event.clientY,
      originX: node.x,
      originY: node.y,
    };
    onSelectNode(nodeId);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional. */ }
  };

  const finishNodeDrag = (event: JSX.TargetedPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const deltaX = (event.clientX - drag.startX) * document.width / rect.width;
    const deltaY = (event.clientY - drag.startY) * document.height / rect.height;
    if (Math.abs(deltaX) < 1 && Math.abs(deltaY) < 1) return;
    onMoveNode(drag.nodeId, {
      x: Math.max(-100000, Math.min(100000, drag.originX + deltaX)),
      y: Math.max(-100000, Math.min(100000, drag.originY + deltaY)),
    });
  };

  const cancelNodeDrag = () => { dragRef.current = null; };

  return (
    <svg
      ref={svgRef}
      class="prototype-canvas-artboard-svg"
      data-testid={`prototype-artboard-svg-${state.id}`}
      viewBox={`0 0 ${document.width} ${document.height}`}
      preserveAspectRatio="none"
      role="group"
      aria-label={`Prototype artboard ${state.name}`}
      onPointerDown={beginNodeDrag}
      onPointerUp={finishNodeDrag}
      onPointerCancel={cancelNodeDrag}
      onLostPointerCapture={cancelNodeDrag}
    >
      <CanvasSceneLayer
        width={document.width}
        height={document.height}
        background={document.background}
        canvasNodes={canvasNodes}
        renderNodes={renderNodes}
        inlineEditNodeId={null}
        components={components as ComponentDefinition[]}
        assets={assets}
        maskPrefix={maskPrefix}
        nodeById={nodeById}
        clipMaskMap={clipMaskMap}
        frameClipMap={frameClipMap}
        componentById={componentById}
        assetById={assetById}
        tokens={designTokens}
        nodeOverrides={nodeOverrides}
      />
    </svg>
  );
}
