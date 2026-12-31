import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { PrototypeScopeAST } from '../../core/document/types';
import { matchesPrototypeGraphEdgeFilter, type PrototypeGraphEdgeFilter } from './prototypeStateGraphFilters';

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
  onEditState: (stateId: string) => void;
  onSelectEdge: (edgeId: string) => void;
  onViewportChange: (viewport: PrototypeGraphViewport) => void;
  onMoveState: (stateId: string, position: { x: number; y: number }) => void;
  onConnect: (sourceStateId: string, targetStateId: string) => void;
  onClose: () => void;
  onAutoLayout: () => void;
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
  onEditState,
  onSelectEdge,
  onViewportChange,
  onMoveState,
  onConnect,
  onClose,
  onAutoLayout,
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
  const onConnectRef = useRef(onConnect);
  onConnectRef.current = onConnect;
  const viewportRef = useRef({ viewport, sharedCamera });
  viewportRef.current = { viewport, sharedCamera };
  const [connectionSourceId, setConnectionSourceId] = useState<string | null>(null);
  const [connectionPointer, setConnectionPointer] = useState<{ x: number; y: number } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [mapFilter, setMapFilter] = useState<'all' | 'branch' | 'interactive'>('all');
  const [mapEdgeFilter, setMapEdgeFilter] = useState<PrototypeGraphEdgeFilter>('all');

  const [sharedGraphLeftInset, setSharedGraphLeftInset] = useState(0);
  const [sharedGraphRightInset, setSharedGraphRightInset] = useState(0);

  useLayoutEffect(() => {
    if (!sharedCamera) return;
    const panel = stageRef.current?.closest<HTMLElement>('.prototype-canvas-panel');
    const shell = panel?.closest<HTMLElement>('.app-shell');
    if (!panel || !shell) return;

    const layers = shell.querySelector<HTMLElement>('.layers-panel:not(.is-hidden)');
    const inspector = shell.querySelector<HTMLElement>('.inspector-panel:not(.is-hidden)');
    const inspectorResizeHandle = shell.querySelector<HTMLElement>('[data-resize-panel="inspector"]');
    const updateSharedGraphInset = () => {
      const panelRect = panel.getBoundingClientRect();
      const layersRect = layers?.getBoundingClientRect();
      const layersVisible = !shell.classList.contains('layers-hidden')
        && Boolean(layers)
        && getComputedStyle(layers!).display !== 'none'
        && Boolean(layersRect && layersRect.width > 0);
      const nextLeftInset = layersVisible
        ? Math.max(0, Math.ceil(layersRect!.right - panelRect.left + 16))
        : 0;

      // A translated-offscreen global Inspector must not reserve Graph space.
      const inspectorRect = inspector?.getBoundingClientRect();
      const inspectorVisible = !shell.classList.contains('inspector-hidden')
        && Boolean(inspector)
        && getComputedStyle(inspector!).display !== 'none'
        && Boolean(inspectorRect && inspectorRect.width > 0);
      const globalInspectorInset = inspectorVisible
        ? Math.max(0, Math.ceil(panelRect.right - inspectorRect!.left + 16))
        : 0;

      // Prototype Inspectors are app-shell portals too. Reserve their actual
      // footprint so the Graph never places cards/connector targets beneath them.
      const prototypeInspector = shell.querySelector<HTMLElement>('.prototype-floating-inspector');
      const prototypeInspectorRect = prototypeInspector?.getBoundingClientRect();
      const prototypeInspectorVisible = Boolean(
        prototypeInspector
        && getComputedStyle(prototypeInspector).display !== 'none'
        && prototypeInspectorRect
        && prototypeInspectorRect.width > 0
        && prototypeInspectorRect.height > 0,
      );
      const prototypeInspectorInset = prototypeInspectorVisible
        ? Math.max(0, Math.ceil(panelRect.right - prototypeInspectorRect!.left + 16))
        : 0;
      const resizeHandleRect = inspectorResizeHandle?.getBoundingClientRect();
      const resizeHandleStyle = inspectorResizeHandle ? getComputedStyle(inspectorResizeHandle) : null;
      const resizeHandleVisible = Boolean(
        resizeHandleRect
        && resizeHandleStyle
        && resizeHandleStyle.display !== 'none'
        && resizeHandleStyle.visibility !== 'hidden'
        && resizeHandleStyle.pointerEvents !== 'none'
        && resizeHandleRect.width > 0
        && resizeHandleRect.height > 0
        && resizeHandleRect.left < panelRect.right
        && resizeHandleRect.right > panelRect.left
        && resizeHandleRect.bottom > panelRect.top
        && resizeHandleRect.top < panelRect.bottom,
      );
      const resizeHandleInset = resizeHandleVisible
        ? Math.max(0, Math.ceil(panelRect.right - resizeHandleRect!.left + 8))
        : 0;
      const nextRightInset = Math.max(globalInspectorInset, prototypeInspectorInset, resizeHandleInset);

      setSharedGraphLeftInset((current) => current === nextLeftInset ? current : nextLeftInset);
      setSharedGraphRightInset((current) => current === nextRightInset ? current : nextRightInset);
    };

    updateSharedGraphInset();
    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updateSharedGraphInset)
      : null;
    resizeObserver?.observe(panel);
    if (layers) resizeObserver?.observe(layers);
    if (inspector) resizeObserver?.observe(inspector);
    if (inspectorResizeHandle) resizeObserver?.observe(inspectorResizeHandle);
    const mutationObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver(updateSharedGraphInset)
      : null;
    mutationObserver?.observe(shell, { attributes: true, attributeFilter: ['class'] });
    if (layers) mutationObserver?.observe(layers, { attributes: true, attributeFilter: ['class', 'style'] });
    if (inspector) mutationObserver?.observe(inspector, { attributes: true, attributeFilter: ['class', 'style'] });
    if (inspectorResizeHandle) mutationObserver?.observe(inspectorResizeHandle, { attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', updateSharedGraphInset);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', updateSharedGraphInset);
    };
  }, [sharedCamera, selectedStateId, selectedEdgeId]);


  const states = useMemo(
    () => Object.values(scope.states).sort((a, b) =>
      a.graphPosition.y - b.graphPosition.y ||
      a.graphPosition.x - b.graphPosition.x ||
      a.id.localeCompare(b.id),
    ),
    [scope.states],
  );
  const mapSearchEnabled = states.length > 20;
  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const interactiveStateIds = useMemo(() => {
    const result = new Set<string>();
    for (const edge of Object.values(scope.transitions)) {
      result.add(edge.sourceStateId);
      if (edge.targetStateId) result.add(edge.targetStateId);
      if (edge.action.type === 'setState') result.add(edge.action.targetStateId);
      if (edge.action.type === 'toggleState') {
        result.add(edge.action.stateAId);
        result.add(edge.action.stateBId);
      }
    }
    return result;
  }, [scope.transitions]);
  const matchingStateIds = useMemo(() => new Set(states
    .filter((state) => {
      const matchesName = !normalizedSearchQuery || state.name.toLocaleLowerCase().includes(normalizedSearchQuery);
      const matchesFilter = mapFilter === 'all'
        || (mapFilter === 'branch' && state.parentStateId !== null)
        || (mapFilter === 'interactive' && interactiveStateIds.has(state.id));
      return matchesName && matchesFilter;
    })
    .map((state) => state.id)), [states, normalizedSearchQuery, mapFilter, interactiveStateIds]);
  const matchingEdgeIds = useMemo(() => new Set(Object.values(scope.transitions)
    .filter((edge) => matchesPrototypeGraphEdgeFilter(edge, selectedStateId, mapEdgeFilter))
    .map((edge) => edge.id)), [scope.transitions, selectedStateId, mapEdgeFilter]);

  const minX = Math.min(0, ...states.map((state) => state.graphPosition.x));
  const minY = Math.min(0, ...states.map((state) => state.graphPosition.y));
  // Connector circles extend 7px outside each state card. Reserve a small
  // world-space gutter so the first state's input port remains inside the
  // clipped Graph stage and can be targeted at every supported zoom level.
  const connectorGutter = 14;
  const width = Math.max(480, ...states.map((state) => state.graphPosition.x - minX + CARD_WIDTH + 100 + connectorGutter * 2));
  const height = Math.max(320, ...states.map((state) => state.graphPosition.y - minY + CARD_HEIGHT + 100 + connectorGutter * 2));
  const positions = useMemo(() => new Map(states.map((state) => [
    state.id,
    {
      x: state.graphPosition.x - minX + connectorGutter,
      y: state.graphPosition.y - minY + connectorGutter,
    },
  ])), [states, minX, minY]);

  const worldPoint = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    // The Graph is portaled to app-shell, not nested in the transformed Canvas
    // stage. It must therefore apply the shared Canvas pan in its own world transform.
    const camera = viewportRef.current;
    return {
      x: (clientX - rect.left - camera.viewport.x) / camera.viewport.zoom,
      y: (clientY - rect.top - camera.viewport.y) / camera.viewport.zoom,
    };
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

  const finishPointer = () => {
    cardDragRef.current = null;
    panDragRef.current = null;
  };

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    // Native capture listeners keep Graph interactions independent from the
    // Preact delegated input path used by the shared Main/Component Canvas.
    const beginConnection = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary || connectionSourceRef.current) return;

      // Keep the midpoint Inspector closed through pointerdown/pointerup. Opening
      // it on pointerdown can cover the button before Chromium synthesizes click,
      // causing the native click to be cancelled. The button's real onClick handler
      // selects the edge after the complete pointer sequence.
      const pointEdge = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLButtonElement>('.prototype-graph-edge-inspector-trigger[data-edge-id]');
      const pathEdge = event.composedPath().find((entry): entry is HTMLButtonElement =>
        entry instanceof HTMLButtonElement
        && entry.classList.contains('prototype-graph-edge-inspector-trigger')
        && entry.hasAttribute('data-edge-id'),
      );
      const edgeButton = pointEdge ?? pathEdge;
      const edgeId = edgeButton?.dataset.edgeId;
      if (edgeId) {
        recordGraphInput(event, { edgeId });
        return;
      }

      const pointSource = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLButtonElement>('[data-prototype-connect-source]');
      const pathSource = event.composedPath().find((entry): entry is HTMLButtonElement =>
        entry instanceof HTMLButtonElement && entry.hasAttribute('data-prototype-connect-source'),
      );
      const source = pointSource ?? pathSource;
      const sourceStateId = source?.dataset.prototypeConnectSource;
      recordGraphInput(event, { sourceStateId });
      if (!sourceStateId) return;
      // A connector gesture belongs to the graph. Do not let the enclosing
      // Canvas interpret it as a canvas pan or artboard interaction.
      event.preventDefault();
      event.stopPropagation();
      connectionSourceRef.current = sourceStateId;
      setConnectionSourceId(sourceStateId);
      setConnectionPointer(worldPoint(event.clientX, event.clientY));
    };

    const moveConnection = (event: PointerEvent) => {
      if (!connectionSourceRef.current) return;
      setConnectionPointer(worldPoint(event.clientX, event.clientY));
    };

    const recordGraphInput = (
      event: PointerEvent | MouseEvent,
      matched: { sourceStateId?: string | null; targetStateId?: string | null; edgeId?: string | null },
    ) => {
      if (import.meta.env.MODE !== 'test') return;
      const debugWindow = window as Window & {
        __folioPrototypeGraphInputTrace?: Array<Readonly<Record<string, unknown>>>;
      };
      const target = event.target instanceof Element ? event.target : null;
      const pointHit = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
        ? document.elementFromPoint(event.clientX, event.clientY)
        : null;
      const trace = debugWindow.__folioPrototypeGraphInputTrace ??= [];
      trace.push({
        type: event.type,
        button: event.button,
        detail: 'detail' in event ? event.detail : null,
        clientX: event.clientX,
        clientY: event.clientY,
        target: target?.tagName ?? null,
        targetClass: target?.getAttribute('class') ?? null,
        sourceStateId: matched.sourceStateId ?? null,
        targetStateId: matched.targetStateId ?? null,
        edgeId: matched.edgeId ?? null,
        pointHitTag: pointHit?.tagName ?? null,
        pointHitClass: pointHit?.getAttribute('class') ?? null,
        pointHitSource: pointHit?.closest<HTMLElement>('[data-prototype-connect-source]')?.dataset.prototypeConnectSource ?? null,
        pointHitTarget: pointHit?.closest<HTMLElement>('[data-prototype-connect-target]')?.dataset.prototypeConnectTarget ?? null,
        pointHitEdge: pointHit?.closest<HTMLElement>('.prototype-graph-edge-inspector-trigger')?.dataset.edgeId ?? null,
      });
      if (trace.length > 120) trace.splice(0, trace.length - 120);
    };

    const finishConnection = (event: PointerEvent) => {
      const sourceStateId = connectionSourceRef.current;
      if (!sourceStateId) return;
      // Prefer the physical pointer hit over the event path. Pointer capture
      // may keep pointerup targeted at the source connector after a drag.
      const pointTarget = document.elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLButtonElement>('[data-prototype-connect-target]');
      const pathTarget = event.composedPath().find((entry): entry is HTMLButtonElement =>
        entry instanceof HTMLButtonElement && entry.hasAttribute('data-prototype-connect-target'),
      );
      const target = pointTarget ?? pathTarget;
      const targetStateId = target?.dataset.prototypeConnectTarget ?? null;
      recordGraphInput(event, { sourceStateId, targetStateId });
      if (event.type === 'pointerup' && event.button === 0 && targetStateId && targetStateId !== sourceStateId) {
        onConnectRef.current(sourceStateId, targetStateId);
      }
      connectionSourceRef.current = null;
      setConnectionSourceId(null);
      setConnectionPointer(null);
    };

    stage.addEventListener('pointerdown', beginConnection, true);
    stage.addEventListener('pointermove', moveConnection, true);
    stage.addEventListener('pointerup', finishConnection, true);
    stage.addEventListener('pointercancel', finishConnection, true);
    return () => {
      stage.removeEventListener('pointerdown', beginConnection, true);
      stage.removeEventListener('pointermove', moveConnection, true);
      stage.removeEventListener('pointerup', finishConnection, true);
      stage.removeEventListener('pointercancel', finishConnection, true);
    };
  }, []);

  useLayoutEffect(() => {
    const clearOutsideConnection = () => {
      connectionSourceRef.current = null;
      setConnectionSourceId(null);
      setConnectionPointer(null);
    };
    window.addEventListener('pointerup', clearOutsideConnection);
    window.addEventListener('pointercancel', clearOutsideConnection);
    return () => {
      window.removeEventListener('pointerup', clearOutsideConnection);
      window.removeEventListener('pointercancel', clearOutsideConnection);
    };
  }, []);



  const adjustZoom = (delta: number, clientX?: number, clientY?: number) => {
    const nextZoom = Math.max(0.25, Math.min(2.5, viewport.zoom * delta));
    if (nextZoom === viewport.zoom) return;
    const rect = stageRef.current?.getBoundingClientRect();
    // Shared and standalone Graph worlds both own their pan because this
    // component is rendered in screen space. Keep the world point under the
    // pointer fixed while changing zoom.
    const anchorX = clientX !== undefined && rect
      ? clientX - rect.left
      : (rect?.width ?? 0) / 2;
    const anchorY = clientY !== undefined && rect
      ? clientY - rect.top
      : (rect?.height ?? 0) / 2;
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

  const sharedGraphPanelWidth = stageRef.current?.closest<HTMLElement>('.prototype-canvas-panel')?.clientWidth ?? 0;
  const sharedGraphAvailableWidth = Math.max(0, sharedGraphPanelWidth - sharedGraphLeftInset - sharedGraphRightInset);
  const sharedGraphMaxEdgeX = sharedCamera
    ? Math.max(14, sharedGraphAvailableWidth / Math.max(0.01, viewport.zoom) - 14)
    : Number.POSITIVE_INFINITY;

  // Midpoint inspector buttons are independent controls. Several transitions can
  // share the same midpoint (especially reverse edges), so fan their hit targets
  // out deterministically instead of allowing the last DOM button to cover the rest.
  const edgeInspectorPositions = new Map<string, { x: number; y: number }>();
  const occupiedEdgeInspectorPositions: Array<{ x: number; y: number }> = [];
  const edgeInspectorOffsets = [
    [0, 0], [0, -28], [0, 28], [0, -56], [0, 56],
    [-28, 0], [28, 0], [-28, -28], [28, -28],
    [-28, 28], [28, 28], [0, -84], [0, 84],
    [-56, 0], [56, 0], [-56, -28], [56, -28],
    [-56, 28], [56, 28], [0, -112], [0, 112],
  ] as const;
  const edgeInspectorMaxX = Math.max(14, Math.min(width - 14, sharedGraphMaxEdgeX));
  const edgeInspectorMaxY = Math.max(14, height - 14);
  for (const entry of [...edgePaths].sort((a, b) => a.edge.id.localeCompare(b.edge.id))) {
    const baseX = Math.max(14, Math.min(edgeInspectorMaxX, entry.midpoint.x));
    const baseY = Math.max(14, Math.min(edgeInspectorMaxY, entry.midpoint.y));
    let placed: { x: number; y: number } | null = null;
    for (const [offsetX, offsetY] of edgeInspectorOffsets) {
      const candidate = {
        x: Math.max(14, Math.min(edgeInspectorMaxX, baseX + offsetX)),
        y: Math.max(14, Math.min(edgeInspectorMaxY, baseY + offsetY)),
      };
      const overlaps = occupiedEdgeInspectorPositions.some((point) =>
        Math.abs(point.x - candidate.x) < 25 && Math.abs(point.y - candidate.y) < 25,
      );
      if (!overlaps) {
        placed = candidate;
        break;
      }
    }
    // Very dense graphs can exhaust the preferred offsets. Continue scanning
    // the world on a 28px grid so every transition remains independently clickable.
    if (!placed) {
      const columns = Math.max(1, Math.floor((edgeInspectorMaxX - 14) / 28) + 1);
      const rows = Math.max(1, Math.floor((edgeInspectorMaxY - 14) / 28) + 1);
      for (let index = 0; index < columns * rows && !placed; index += 1) {
        const candidate = {
          x: 14 + (index % columns) * 28,
          y: 14 + Math.floor(index / columns) * 28,
        };
        const overlaps = occupiedEdgeInspectorPositions.some((point) =>
          Math.abs(point.x - candidate.x) < 25 && Math.abs(point.y - candidate.y) < 25,
        );
        if (!overlaps) placed = candidate;
      }
    }
    if (!placed) {
      // If the graph viewport is physically smaller than the control grid, retain
      // a stable distinct position even though the controls may need scrolling.
      const index = occupiedEdgeInspectorPositions.length;
      placed = {
        x: Math.max(14, Math.min(edgeInspectorMaxX, 14 + (index % 4) * 28)),
        y: Math.max(14, Math.min(edgeInspectorMaxY, 14 + Math.floor(index / 4) * 28)),
      };
    }
    edgeInspectorPositions.set(entry.edge.id, placed);
    occupiedEdgeInspectorPositions.push(placed);
  }

  const connectionStart = connectionSourceId ? positions.get(connectionSourceId) : undefined;
  const connectionPreviewPath = connectionStart && connectionPointer
    ? `M ${connectionStart.x + CARD_WIDTH} ${connectionStart.y + CARD_HEIGHT / 2} C ${connectionStart.x + CARD_WIDTH + 64} ${connectionStart.y + CARD_HEIGHT / 2}, ${connectionPointer.x - 64} ${connectionPointer.y}, ${connectionPointer.x} ${connectionPointer.y}`
    : null;

  return (
    <div class={`prototype-graph-shell${sharedCamera ? ' is-shared-camera' : ''}`} data-testid="prototype-state-graph">
      <div class="prototype-graph-tools">
        <span>State graph · drag a connector to another state</span>
        {mapSearchEnabled && (
          <div class="prototype-graph-filters">
            <input type="search" data-testid="prototype-graph-search"
              aria-label="Search prototype states" placeholder="Cari state…"
              value={searchQuery}
              onInput={(event) => setSearchQuery(event.currentTarget.value)} />
            <select data-testid="prototype-graph-filter" aria-label="Filter prototype states"
              value={mapFilter}
              onChange={(event) => setMapFilter(event.currentTarget.value as typeof mapFilter)}>
              <option value="all">Semua state</option>
              <option value="branch">State cabang</option>
              <option value="interactive">State interaktif</option>
            </select>
            <select data-testid="prototype-graph-edge-filter"
              aria-label="Isolate transition edges relative to the selected state"
              value={mapEdgeFilter}
              disabled={!selectedStateId}
              onChange={(event) => setMapEdgeFilter(event.currentTarget.value as PrototypeGraphEdgeFilter)}>
              <option value="all">Semua edge</option>
              <option value="incoming">Edge masuk</option>
              <option value="outgoing">Edge keluar</option>
            </select>
            <span>{matchingStateIds.size}/{states.length} · {matchingEdgeIds.size}/{Object.keys(scope.transitions).length} edge</span>
          </div>
        )}
        <div>
          <button type="button" aria-label="Zoom out prototype graph" onClick={() => adjustZoom(0.9)}>−</button>
          <span>{Math.round(viewport.zoom * 100)}%</span>
          <button type="button" aria-label="Zoom in prototype graph" onClick={() => adjustZoom(1.1)}>+</button>
          <button type="button" onClick={() => onViewportChange({ x: 24, y: 24, zoom: 1 })}>Fit</button>
          <button type="button" data-testid="prototype-graph-auto-layout" onClick={onAutoLayout}>
            Rapikan Peta
          </button>
          <button
            type="button"
            class="prototype-graph-return-to-dock"
            data-testid="prototype-graph-return-to-dock"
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
        style={sharedCamera ? {
          left: sharedGraphLeftInset + 'px',
          right: sharedGraphRightInset + 'px',
        } : undefined}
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
            // This world is portaled outside the Canvas stage, so it applies
            // both shared and standalone pan before the zoom transform.
            transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`,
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
                  class={`prototype-graph-edge ${selectedEdgeId === edge.id ? 'is-selected' : ''} ${selectedStateId === edge.sourceStateId || selectedStateId === edge.targetStateId ? 'is-related' : ''} ${mapSearchEnabled && !matchingStateIds.has(edge.sourceStateId) && !(edge.targetStateId && matchingStateIds.has(edge.targetStateId)) ? 'is-search-hidden' : ''} ${mapSearchEnabled && !matchingEdgeIds.has(edge.id) ? 'is-isolation-hidden' : ''}`}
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
              class={`prototype-graph-edge-inspector-trigger${selectedEdgeId === edge.id ? ' is-selected' : ''}${mapSearchEnabled && !matchingStateIds.has(edge.sourceStateId) && !(edge.targetStateId && matchingStateIds.has(edge.targetStateId)) ? ' is-search-hidden' : ''}${mapSearchEnabled && !matchingEdgeIds.has(edge.id) ? ' is-isolation-hidden' : ''}`}
              data-edge-id={edge.id}
              data-testid={`prototype-graph-edge-inspector-${edge.id}`}
              aria-label={`Open settings for transition ${edge.id}`}
              title="Configure transition"
              style={{
                left: edgeInspectorPositions.get(edge.id)?.x ?? Math.min(midpoint.x, sharedGraphMaxEdgeX),
                top: edgeInspectorPositions.get(edge.id)?.y ?? midpoint.y,
              }}
              onClick={(event) => {
                event.stopPropagation();
                onSelectEdge(edge.id);
              }}
            >
              <span aria-hidden="true" style={{ pointerEvents: 'none' }} />
            </button>
          ))}
          {states.map((state) => {
            const point = positions.get(state.id)!;
            const isInitial = scope.initialStateId === state.id;
            return (
              <div
                key={state.id}
                class={`prototype-graph-state prototype-state-card ${selectedStateId === state.id ? 'is-selected' : ''} ${mapSearchEnabled && !matchingStateIds.has(state.id) ? 'is-search-hidden' : ''}`}
                data-prototype-state-id={state.id}
                data-state-id={state.id}
                data-testid="prototype-state-card"
                style={{ left: point.x, top: point.y, width: CARD_WIDTH, height: CARD_HEIGHT }}
                onClick={() => onSelectState(state.id)}
                onDblClick={() => onEditState(state.id)}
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
                  <button type="button" class="prototype-graph-state-edit"
                    aria-label={'Edit ' + state.name + ' on Active Canvas'}
                    onClick={(event) => { event.stopPropagation(); onEditState(state.id); }}>
                    Edit
                  </button>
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
