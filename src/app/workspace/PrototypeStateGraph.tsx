import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { PrototypeScopeAST } from '../../core/document/types';

export interface PrototypeGraphViewport {
  x: number;
  y: number;
  zoom: number;
}

interface PrototypeStateGraphProps {
  scope: PrototypeScopeAST;
  selectedStateId: string | null;
  selectedEdgeId: string | null;
  viewport: PrototypeGraphViewport;
  onSelectState: (stateId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onViewportChange: (viewport: PrototypeGraphViewport) => void;
  onMoveState: (stateId: string, position: { x: number; y: number }) => void;
  onConnect: (sourceStateId: string, targetStateId: string) => void;
  onClose: () => void;
  sharedCamera?: boolean;
}

const CARD_WIDTH = 220;
const CARD_HEIGHT = 82;

export default function PrototypeStateGraph({
  scope,
  selectedStateId,
  selectedEdgeId,
  viewport,
  onSelectState,
  onSelectEdge,
  onViewportChange,
  onMoveState,
  onConnect,
  onClose,
  sharedCamera = false,
}: PrototypeStateGraphProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const cardDragRef = useRef<{
    stateId: string;
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const connectionSourceRef = useRef<string | null>(null);
  const connectionPointerRef = useRef<{ x: number; y: number } | null>(null);
  const selectedEdgePointerRef = useRef<string | null>(null);
  const viewportRef = useRef({ viewport, sharedCamera });
  viewportRef.current = { viewport, sharedCamera };
  const onConnectRef = useRef(onConnect);
  onConnectRef.current = onConnect;
  const onSelectEdgeRef = useRef(onSelectEdge);
  onSelectEdgeRef.current = onSelectEdge;
  const [connectionSourceId, setConnectionSourceId] = useState<string | null>(null);
  const [connectionPointer, setConnectionPointer] = useState<{ x: number; y: number } | null>(null);

  const [sharedGraphLeftInset, setSharedGraphLeftInset] = useState(0);

  useLayoutEffect(() => {
    if (!sharedCamera) return;
    const updateSharedGraphInset = () => {
      const panel = stageRef.current?.closest<HTMLElement>('.prototype-canvas-panel');
      const layers = document.querySelector<HTMLElement>(
        '.app-shell:not(.layers-hidden) .layers-panel:not(.is-hidden)',
      );
      if (!panel || !layers) {
        setSharedGraphLeftInset((current) => current === 0 ? current : 0);
        return;
      }
      const panelRect = panel.getBoundingClientRect();
      const layersRect = layers.getBoundingClientRect();
      const nextInset = layersRect.width > 0
        ? Math.max(0, Math.ceil(layersRect.right - panelRect.left + 16))
        : 0;
      setSharedGraphLeftInset((current) => current === nextInset ? current : nextInset);
    };

    updateSharedGraphInset();
    const panel = stageRef.current?.closest<HTMLElement>('.prototype-canvas-panel');
    const layers = document.querySelector<HTMLElement>('.layers-panel');
    const shell = document.querySelector<HTMLElement>('.app-shell');
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updateSharedGraphInset)
      : null;
    if (panel) resizeObserver?.observe(panel);
    if (layers) resizeObserver?.observe(layers);
    const mutationObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(updateSharedGraphInset)
      : null;
    if (shell) mutationObserver?.observe(shell, { attributes: true, attributeFilter: ['class'] });
    if (layers) mutationObserver?.observe(layers, { attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', updateSharedGraphInset);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', updateSharedGraphInset);
    };
  }, [sharedCamera]);


  const states = useMemo(
    () => Object.values(scope.states).sort((a, b) =>
      a.graphPosition.y - b.graphPosition.y ||
      a.graphPosition.x - b.graphPosition.x ||
      a.id.localeCompare(b.id),
    ),
    [scope.states],
  );
  const minX = Math.min(0, ...states.map((state) => state.graphPosition.x));
  const minY = Math.min(0, ...states.map((state) => state.graphPosition.y));
  const width = Math.max(480, ...states.map((state) => state.graphPosition.x - minX + CARD_WIDTH + 100));
  const height = Math.max(320, ...states.map((state) => state.graphPosition.y - minY + CARD_HEIGHT + 100));
  const positions = useMemo(() => new Map(states.map((state) => [
    state.id,
    {
      x: state.graphPosition.x - minX,
      y: state.graphPosition.y - minY,
    },
  ])), [states, minX, minY]);

  const worldPoint = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    // The shared Canvas stage already applies the document pan to this overlay.
    // Only the standalone graph owns its own x/y viewport translation.
    const camera = viewportRef.current;
    const panX = camera.sharedCamera ? 0 : camera.viewport.x;
    const panY = camera.sharedCamera ? 0 : camera.viewport.y;
    return {
      x: (clientX - rect.left - panX) / camera.viewport.zoom,
      y: (clientY - rect.top - panY) / camera.viewport.zoom,
    };
  };

  const beginConnection = (stateId: string, event: PointerEvent) => {
    if (event.button !== 0 || event.isPrimary === false) return;
    event.preventDefault();
    event.stopPropagation();
    connectionSourceRef.current = stateId;
    setConnectionSourceId(stateId);
    setConnectionPointer(worldPoint(event.clientX, event.clientY));
  };


  const handlePointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    const dragHandle = target.closest<HTMLElement>('[data-prototype-card-drag]');
    if (dragHandle?.dataset.prototypeCardDrag) {
      const stateId = dragHandle.dataset.prototypeCardDrag;
      const state = scope.states[stateId];
      if (!state || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      cardDragRef.current = {
        stateId,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: state.graphPosition.x,
        originY: state.graphPosition.y,
      };
      try { stageRef.current?.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional. */ }
      onSelectState(stateId);
      return;
    }
    if (!sharedCamera && (event.button === 1 || target === event.currentTarget)) {
      event.preventDefault();
      panDragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        originX: viewport.x,
        originY: viewport.y,
      };
      try { stageRef.current?.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional. */ }
    }
  };

  const handlePointerMove = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    const point = worldPoint(event.clientX, event.clientY);
    if (connectionSourceRef.current) setConnectionPointer(point);
    const cardDrag = cardDragRef.current;
    if (cardDrag && cardDrag.pointerId === event.pointerId) {
      onMoveState(cardDrag.stateId, {
        x: Math.max(-100000, Math.min(100000, cardDrag.originX + (event.clientX - cardDrag.startX) / viewport.zoom)),
        y: Math.max(-100000, Math.min(100000, cardDrag.originY + (event.clientY - cardDrag.startY) / viewport.zoom)),
      });
      return;
    }
    const panDrag = panDragRef.current;
    if (panDrag && panDrag.pointerId === event.pointerId) {
      onViewportChange({
        ...viewport,
        x: Math.max(-100000, Math.min(100000, panDrag.originX + event.clientX - panDrag.startX)),
        y: Math.max(-100000, Math.min(100000, panDrag.originY + event.clientY - panDrag.startY)),
      });
    }
  };

  useLayoutEffect(() => {
    const findInEventPath = <T extends HTMLElement>(event: Event, selector: string): T | null => {
      for (const entry of event.composedPath()) {
        if (entry instanceof HTMLElement && entry.matches(selector)) return entry as T;
      }
      const target = event.target;
      return target instanceof Element ? target.closest<T>(selector) : null;
    };

    const beginConnectionFromInput = (event: PointerEvent | MouseEvent) => {
      if (event.button !== 0 || ('isPrimary' in event && event.isPrimary === false)) return;
      if (connectionSourceRef.current) return;
      const source = findInEventPath<HTMLButtonElement>(event, '[data-prototype-connect-source]');
      const sourceStateId = source?.dataset.prototypeConnectSource;
      if (!sourceStateId) return;

      // Window capture runs before Canvas/document delegates, so the native
      // connector gesture cannot be consumed by the shared artboard event path.
      event.preventDefault();
      event.stopPropagation();
      connectionSourceRef.current = sourceStateId;
      setConnectionSourceId(sourceStateId);
      const point = worldPoint(event.clientX, event.clientY);
      connectionPointerRef.current = point;
      setConnectionPointer(point);
    };

    const updateConnectionPointer = (event: PointerEvent) => {
      if (!connectionSourceRef.current) return;
      const point = worldPoint(event.clientX, event.clientY);
      connectionPointerRef.current = point;
      setConnectionPointer(point);
    };

    const finishConnection = (event: PointerEvent | MouseEvent) => {
      const sourceStateId = connectionSourceRef.current;
      if (!sourceStateId) return;

      if ((event.type === 'pointerup' || event.type === 'mouseup') && event.button === 0) {
        const target = findInEventPath<HTMLButtonElement>(event, '[data-prototype-connect-target]')
          ?? document.elementFromPoint(event.clientX, event.clientY)
            ?.closest<HTMLButtonElement>('[data-prototype-connect-target]');
        const targetStateId = target?.dataset.prototypeConnectTarget;
        if (targetStateId && targetStateId !== sourceStateId) {
          onConnectRef.current(sourceStateId, targetStateId);
        }
      }

      connectionSourceRef.current = null;
      connectionPointerRef.current = null;
      setConnectionSourceId(null);
      setConnectionPointer(null);
    };

    const selectEdgeFromInput = (event: MouseEvent | PointerEvent) => {
      if ((event.type === 'pointerdown' || event.type === 'mousedown') && event.button !== 0) return;
      const trigger = findInEventPath<HTMLButtonElement>(
        event,
        '.prototype-graph-edge-inspector-trigger[data-edge-id]',
      );
      const edgeId = trigger?.dataset.edgeId;
      if (!edgeId) return;

      // Select on pointerdown for immediate feedback, and retain click handling
      // for keyboard activation and assistive-technology-generated clicks.
      if (event.type === 'click' && selectedEdgePointerRef.current === edgeId) {
        selectedEdgePointerRef.current = null;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.type === 'pointerdown') selectedEdgePointerRef.current = edgeId;
      event.preventDefault();
      event.stopPropagation();
      onSelectEdgeRef.current(edgeId);
    };

    window.addEventListener('pointerdown', beginConnectionFromInput, true);
    window.addEventListener('mousedown', beginConnectionFromInput, true);
    window.addEventListener('pointermove', updateConnectionPointer, true);
    window.addEventListener('pointerup', finishConnection, true);
    window.addEventListener('mouseup', finishConnection, true);
    window.addEventListener('pointercancel', finishConnection, true);
    window.addEventListener('pointerdown', selectEdgeFromInput, true);
    window.addEventListener('click', selectEdgeFromInput, true);
    return () => {
      window.removeEventListener('pointerdown', beginConnectionFromInput, true);
      window.removeEventListener('mousedown', beginConnectionFromInput, true);
      window.removeEventListener('pointermove', updateConnectionPointer, true);
      window.removeEventListener('pointerup', finishConnection, true);
      window.removeEventListener('mouseup', finishConnection, true);
      window.removeEventListener('pointercancel', finishConnection, true);
      window.removeEventListener('pointerdown', selectEdgeFromInput, true);
      window.removeEventListener('click', selectEdgeFromInput, true);
    };
  }, []);


  const finishPointer = () => {
    cardDragRef.current = null;
    panDragRef.current = null;
  };

  const adjustZoom = (delta: number, clientX?: number, clientY?: number) => {
    const nextZoom = Math.max(0.25, Math.min(2.5, viewport.zoom * delta));
    if (nextZoom === viewport.zoom) return;
    const rect = stageRef.current?.getBoundingClientRect();
    // A shared graph lives inside .canvas-stage, which has already translated by
    // the document pan. Convert screen coordinates back to the unpanned stage
    // origin before updating that shared camera; standalone graphs own their pan.
    const sharedPanX = sharedCamera ? viewport.x : 0;
    const sharedPanY = sharedCamera ? viewport.y : 0;
    const anchorX = clientX !== undefined && rect
      ? clientX - rect.left + sharedPanX
      : (rect?.width ?? 0) / 2 + sharedPanX;
    const anchorY = clientY !== undefined && rect
      ? clientY - rect.top + sharedPanY
      : (rect?.height ?? 0) / 2 + sharedPanY;
    const scale = nextZoom / viewport.zoom;
    onViewportChange({
      x: anchorX - (anchorX - viewport.x) * scale,
      y: anchorY - (anchorY - viewport.y) * scale,
      zoom: nextZoom,
    });
  };

  const edgePaths = Object.values(scope.transitions).map((edge) => {
    const source = positions.get(edge.sourceStateId);
    const target = edge.targetStateId ? positions.get(edge.targetStateId) : undefined;
    if (!source || !target) return null;
    const x1 = source.x + CARD_WIDTH;
    const y1 = source.y + CARD_HEIGHT / 2;
    const x2 = target.x;
    const y2 = target.y + CARD_HEIGHT / 2;
    const curve = Math.max(48, Math.abs(x2 - x1) * 0.45);
    return {
      edge,
      midpoint: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
      d: `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`,
    };
  }).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const connectionStart = connectionSourceId ? positions.get(connectionSourceId) : undefined;
  const connectionPreviewPath = connectionStart && connectionPointer
    ? `M ${connectionStart.x + CARD_WIDTH} ${connectionStart.y + CARD_HEIGHT / 2} C ${connectionStart.x + CARD_WIDTH + 64} ${connectionStart.y + CARD_HEIGHT / 2}, ${connectionPointer.x - 64} ${connectionPointer.y}, ${connectionPointer.x} ${connectionPointer.y}`
    : null;

  return (
    <div class={`prototype-graph-shell${sharedCamera ? ' is-shared-camera' : ''}`} data-testid="prototype-state-graph">
      <div class="prototype-graph-tools">
        <span>State graph · drag a connector to another state</span>
        <div>
          <button type="button" aria-label="Zoom out prototype graph" onClick={() => adjustZoom(0.9)}>−</button>
          <span>{Math.round(viewport.zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in prototype graph" onClick={() => adjustZoom(1.1)}>+</button>
          <button type="button" onClick={() => onViewportChange({ x: 24, y: 24, zoom: 1 })}>Fit</button>
          <button
            type="button"
            class="prototype-graph-return-to-dock"
            data-testid="prototype-flow-toggle"
            aria-label="Return to Prototype State Dock"
            aria-pressed={true}
            onClick={onClose}
          >Back to States</button>
        </div>
      </div>
      <div
        ref={stageRef}
        class="prototype-graph-stage"
        data-testid="prototype-graph-stage"
        style={sharedCamera ? { left: sharedGraphLeftInset + 'px' } : undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        onWheel={(event) => {
          if (sharedCamera || (!event.ctrlKey && !event.metaKey)) return;
          event.preventDefault();
          adjustZoom(event.deltaY < 0 ? 1.08 : 0.92, event.clientX, event.clientY);
        }}
      >
        <div
          class="prototype-graph-world"
          style={{
            width,
            height,
            // The enclosing Canvas applies shared pan; standalone graph owns x/y.
            transform: sharedCamera
              ? `scale(${viewport.zoom})`
              : `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
          }}
        >
          <svg class="prototype-graph-wires" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-label="Prototype transitions">
            <defs>
              <marker id="prototype-edge-arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
                <path d="M0,0 L0,6 L6,3 z" />
              </marker>
            </defs>
            {edgePaths.map(({ edge, d }) => (
              <g key={edge.id} class="prototype-graph-edge-group">
                <path
                  d={d}
                  class={`prototype-graph-edge ${selectedEdgeId === edge.id ? 'is-selected' : ''}`}
                  markerEnd="url(#prototype-edge-arrow)"
                  data-testid="prototype-graph-edge-visual"
                  data-edge-visual-id={edge.id}
                  aria-hidden="true"
                  pointerEvents="none"
                />
              </g>
            ))}
            {connectionPreviewPath && <path d={connectionPreviewPath} class="prototype-graph-edge is-preview" />}
          </svg>
          {edgePaths.map(({ edge, midpoint }) => (
            <button
              key={edge.id}
              type="button"
              class={`prototype-graph-edge-inspector-trigger${selectedEdgeId === edge.id ? ' is-selected' : ''}`}
              data-edge-id={edge.id}
              data-testid={`prototype-graph-edge-inspector-${edge.id}`}
              aria-label={`Open settings for transition ${edge.id}`}
              title="Configure transition"
              style={{ left: midpoint.x, top: midpoint.y }}
            >
              <span aria-hidden="true" />
            </button>
          ))}
          {states.map((state) => {
            const point = positions.get(state.id)!;
            const isInitial = scope.initialStateId === state.id;
            return (
              <div
                key={state.id}
                class={`prototype-graph-state prototype-state-card ${selectedStateId === state.id ? 'is-selected' : ''}`}
                data-prototype-state-id={state.id}
                data-state-id={state.id}
                data-testid="prototype-state-card"
                style={{ left: point.x, top: point.y, width: CARD_WIDTH, height: CARD_HEIGHT }}
                onClick={() => onSelectState(state.id)}
              >
                <button
                  type="button"
                  class="prototype-graph-state-drag"
                  data-prototype-card-drag={state.id}
                  aria-label={`Move state ${state.name}`}
                  title="Drag to reposition"
                >
                  <span>{state.name}</span>
                  {isInitial && <em>Initial</em>}
                </button>
                <div class="prototype-graph-state-meta">
                  <span>{state.layer}</span>
                  <span>{Object.keys(state.propertyOverrides).length} overrides</span>
                </div>
                <button
                  type="button"
                  class="prototype-graph-port prototype-graph-port-in"
                  data-prototype-connect-target={state.id}
                  aria-label={`Connect transition to ${state.name}`}
                  title="Drop a connection here"
                />
                <button
                  type="button"
                  class="prototype-graph-port prototype-graph-port-out"
                  data-prototype-connect-source={state.id}
                  aria-label={`Create transition from ${state.name}`}
                  title="Drag to another state"
                />
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
