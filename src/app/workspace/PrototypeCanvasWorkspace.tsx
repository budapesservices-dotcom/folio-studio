import { lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AssetReference, ComponentDefinition, DesignTokenCollection, FolioDocument, PrototypeScopeAST, PrototypeScopeKind, PrototypeStateDef, PrototypeTransitionEdge, PrototypeTrigger, PrototypeAction } from '../../core/document/types';
import { createAdjacentPrototypeArtboardState, createInitialPrototypeArtboardState, getAvailablePrototypeArtboardDirections, type PrototypeArtboardDirection } from './prototypeArtboardLayout';
import type { PrototypeScopeUiMemory } from './prototypeScopeUiMemory';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import { PrototypeCanvasArtboard } from './PrototypeCanvasArtboard';
import { MIN_CANVAS_ZOOM } from './canvasViewState';
import './PrototypeCanvasWorkspace.css';

const LazyPrototypeStateGraph = lazy(() => import('./PrototypeStateGraph'));

interface PrototypeNodeOption {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  supportsFill: boolean;
  overlay?: boolean;
}

interface PrototypeCanvasWorkspaceProps {
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  activePageId: string;
  pages: readonly { id: string; name: string }[];
  document: FolioDocument;
  workspace: 'main' | 'component';
  components: readonly ComponentDefinition[];
  assets: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  scope?: PrototypeScopeAST;
  previewStateId?: string | null;
  sharedViewport: { x: number; y: number; zoom: number };
  onSharedViewportChange: (viewport: { x: number; y: number; zoom: number }) => void;
  uiMemory: PrototypeScopeUiMemory;
  onUiMemoryChange: (patch: Partial<PrototypeScopeUiMemory>) => void;
  nodes: readonly PrototypeNodeOption[];
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onOpenCustomLogic?: (transitionId: string) => void;
}

function createId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ? `state-${uuid}` : `state-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Lazy-mounted Prototype Canvas editor for a single isolated scope.
 * The component deliberately owns no animation loop, observer, or external store
 * subscription. Unmounting this component is the render gate.
 */
export function PrototypeCanvasWorkspace({
  scopeId,
  scopeKind,
  ownerId,
  activePageId,
  pages,
  document,
  workspace,
  components,
  assets,
  designTokens,
  scope,
  previewStateId,
  sharedViewport,
  onSharedViewportChange,
  uiMemory,
  onUiMemoryChange,
  nodes,
  commandClient,
  onClose,
  onOpenCustomLogic,
}: PrototypeCanvasWorkspaceProps) {
  const previewSyncIdentityRef = useRef<{
    scopeId: string;
    previewStateId: string | null | undefined;
    initialStateId: string | undefined;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [overrideTextDraft, setOverrideTextDraft] = useState('');
  const [overrideFillDraft, setOverrideFillDraft] = useState('');
  const [overrideVisible, setOverrideVisible] = useState(true);
  const [externalUrlDraft, setExternalUrlDraft] = useState('https://example.com');
  const [showFlowGraph, setShowFlowGraph] = useState(false);
  const autoCreatedScopeRef = useRef<string | null>(null);
  const cameraFitAppliedRef = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const [sourceBoard, setSourceBoard] = useState<{
    left: number; top: number; sourceLeft: number; sourceTop: number;
    width: number; height: number; viewportWidth: number; viewportHeight: number;
  } | null>(null);

  useEffect(() => {
    setRenameDraft('');
  }, [scopeId]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const scrollArea = panel?.closest<HTMLElement>('.canvas-scroll-area');
    if (!panel || !scrollArea) return;
    const updateSourceBoard = () => {
      const source = scrollArea.querySelector<SVGSVGElement>(
        `.canvas-stage svg.artboard[data-workspace="${workspace}"]`,
      );
      if (!source) return;
      const sourceRect = source.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      const scrollRect = scrollArea.getBoundingClientRect();
      if (sourceRect.width <= 0 || sourceRect.height <= 0) return;
      const visibleRight = Math.min(scrollRect.right, window.innerWidth);
      const visibleBottom = Math.min(scrollRect.bottom, window.innerHeight);
      const visibleWidth = Math.max(0, visibleRight - panelRect.left);
      const visibleHeight = Math.max(0, visibleBottom - panelRect.top);
      const next = {
        left: sourceRect.right - panelRect.left + 48,
        top: sourceRect.top - panelRect.top,
        sourceLeft: sourceRect.left - panelRect.left,
        sourceTop: sourceRect.top - panelRect.top,
        width: sourceRect.width,
        height: sourceRect.height,
        // These are visible screen-space extents relative to the overlay origin.
        viewportWidth: visibleWidth,
        viewportHeight: visibleHeight,
      };
      setSourceBoard((previous) => previous &&
        Math.abs(previous.left - next.left) < 0.25 &&
        Math.abs(previous.top - next.top) < 0.25 &&
        Math.abs(previous.sourceLeft - next.sourceLeft) < 0.25 &&
        Math.abs(previous.sourceTop - next.sourceTop) < 0.25 &&
        Math.abs(previous.width - next.width) < 0.25 &&
        Math.abs(previous.height - next.height) < 0.25 &&
        previous.viewportWidth === next.viewportWidth &&
        previous.viewportHeight === next.viewportHeight
          ? previous
          : next);
    };
    updateSourceBoard();
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSourceBoard) : null;
    const source = scrollArea.querySelector<SVGSVGElement>(
      `.canvas-stage svg.artboard[data-workspace="${workspace}"]`,
    );
    if (source) resizeObserver?.observe(source);
    resizeObserver?.observe(scrollArea);
    scrollArea.addEventListener('scroll', updateSourceBoard, { passive: true });
    window.addEventListener('resize', updateSourceBoard);
    const mutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(updateSourceBoard) : null;
    mutationObserver?.observe(scrollArea, { childList: true, subtree: true });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      scrollArea.removeEventListener('scroll', updateSourceBoard);
      window.removeEventListener('resize', updateSourceBoard);
    };
  }, [workspace, sharedViewport.x, sharedViewport.y, sharedViewport.zoom, document.width, document.height, scopeId]);

  useLayoutEffect(() => {
    if (!sourceBoard || cameraFitAppliedRef.current === scopeId) return;

    // Wait for the scope's first persisted state. Empty scopes create that state
    // in an effect; fitting before it exists would permanently skip the fit.
    const states = Object.values(scope?.states ?? {});
    if (states.length === 0) return;

    cameraFitAppliedRef.current = scopeId;

    // Fit every state artboard that exists on the initial mount, not only the
    // first one. The Prototype projection is absolutely positioned and does not
    // contribute to the scroll viewport's scrollWidth/scrollHeight.
    const extents = states.map((state) => {
      const graphXSlot = state.graphPosition.x / 440;
      const visualXSlot = graphXSlot < 0 ? graphXSlot - 1 : graphXSlot;
      const boardLeft = sourceBoard.left + visualXSlot * (sourceBoard.width + 48);
      const boardTop = sourceBoard.top
        + (state.graphPosition.y / 300) * (sourceBoard.height + 48);
      return {
        right: boardLeft + sourceBoard.width + 14 + 16,
        bottom: boardTop + sourceBoard.height + 14 + 16,
      };
    });
    const requiredWidth = Math.max(1, ...extents.map((extent) => extent.right));
    const requiredHeight = Math.max(1, ...extents.map((extent) => extent.bottom));
    // Keep a real pointer-safe inset inside the visible browser/scroll viewport.
    // clientWidth alone is not proof that an off-window control is hittable.
    const availableWidth = Math.max(120, sourceBoard.viewportWidth - 24);
    const availableHeight = Math.max(120, sourceBoard.viewportHeight - 24);
    const fitRatio = Math.min(
      1,
      availableWidth / requiredWidth,
      availableHeight / requiredHeight,
    );
    const nextZoom = Math.max(MIN_CANVAS_ZOOM, sharedViewport.zoom * fitRatio);
    const ratio = nextZoom / sharedViewport.zoom;
    const nextViewport = {
      x: (sharedViewport.x - sourceBoard.sourceLeft) * ratio + 16,
      y: sharedViewport.y + sourceBoard.sourceTop * (1 - ratio),
      zoom: nextZoom,
    };
    if (Math.abs(nextViewport.x - sharedViewport.x) > 0.5 ||
        Math.abs(nextViewport.y - sharedViewport.y) > 0.5 ||
        Math.abs(nextViewport.zoom - sharedViewport.zoom) > 0.001) {
      // Reveal the source and initial Prototype artboards with the one existing
      // Canvas camera. Subsequent user pan/zoom is left entirely under their control.
      onSharedViewportChange(nextViewport);
    }
  }, [sourceBoard, scope?.states, scopeId, sharedViewport.x, sharedViewport.y, sharedViewport.zoom, onSharedViewportChange]);

  useEffect(() => {
    const previous = previewSyncIdentityRef.current;
    const externalPreviewChanged = previous
      ? previous.scopeId !== scopeId
        || previous.previewStateId !== previewStateId
        || previous.initialStateId !== scope?.initialStateId
      : Boolean(previewStateId && scope?.states[previewStateId]);
    previewSyncIdentityRef.current = {
      scopeId,
      previewStateId,
      initialStateId: scope?.initialStateId,
    };
    if (!externalPreviewChanged) return;

    // An actual runtime preview is authoritative. On the first mount without
    // an active runtime preview, preserve the user's valid locally-selected
    // Prototype board instead of forcing Initial over it.
    const nextStateId = previewStateId && scope?.states[previewStateId]
      ? previewStateId
      : (scope?.initialStateId ?? null);
    onUiMemoryChange({ selectedStateId: nextStateId, selectedEdgeId: null });
  }, [scopeId, scope?.initialStateId, previewStateId, onUiMemoryChange]);

  const stateEntries = useMemo(
    () => Object.values(scope?.states ?? {}).sort((a, b) => a.graphPosition.y - b.graphPosition.y || a.graphPosition.x - b.graphPosition.x || a.name.localeCompare(b.name)),
    [scope?.states],
  );
  const availableDirectionsByState = useMemo(
    () => new Map(stateEntries.map((state) => [
      state.id,
      getAvailablePrototypeArtboardDirections(scope?.states ?? {}, state.id),
    ] as const)),
    [scope?.states, stateEntries],
  );
  const hasValidLocalSelection = Boolean(
    uiMemory.selectedStateId && stateEntries.some((state) => state.id === uiMemory.selectedStateId),
  );
  const activeStateId = hasValidLocalSelection
    ? uiMemory.selectedStateId!
    : (scope?.initialStateId ?? stateEntries[0]?.id ?? null);
  const activeState = activeStateId ? scope?.states[activeStateId] : undefined;

  const selectedNodeId = nodes.some((node) => node.id === uiMemory.selectedNodeId)
    ? uiMemory.selectedNodeId!
    : (nodes[0]?.id ?? null);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = uiMemory.selectedEdgeId ? scope?.transitions[uiMemory.selectedEdgeId] : undefined;
  useEffect(() => {
    setExternalUrlDraft(selectedEdge?.action.type === 'externalUrl' ? selectedEdge.action.url : 'https://example.com');
  }, [selectedEdge?.id, selectedEdge?.action.type === 'externalUrl' ? selectedEdge.action.url : null]);
  const selectedOverride = activeState && selectedNodeId
    ? activeState.propertyOverrides[selectedNodeId] ?? {}
    : {};

  useLayoutEffect(() => {
    setOverrideTextDraft(typeof selectedOverride.text === 'string' ? selectedOverride.text : '');
    setOverrideFillDraft(typeof selectedOverride.fill === 'string' ? selectedOverride.fill : '');
    setOverrideVisible(typeof selectedOverride.visible === 'boolean' ? selectedOverride.visible : true);
  }, [activeStateId, selectedNodeId, scope]);

  const update = useCallback((
    mutation: Parameters<MainCanvasCommandClient['updatePrototypeScope']>[2],
    description: string,
  ) => {
    const result = commandClient.updatePrototypeScope(scopeKind, ownerId, mutation, description);
    if (import.meta.env.MODE === 'test' && typeof window !== 'undefined') {
      const debugWindow = window as Window & {
        __folioPrototypeCommandDebug?: Array<Readonly<Record<string, unknown>>>;
      };
      (debugWindow.__folioPrototypeCommandDebug ??= []).push({
        scopeId,
        scopeKind,
        ownerId,
        mutation,
        description,
        result,
      });
    }
    return result;
  }, [commandClient, ownerId, scopeId, scopeKind]);

  const selectState = (stateId: string) => {
    // Selecting a state changes the graph focus, not the inspector visibility.
    // In Flow view, only the midpoint transition control may open an inspector.
    onUiMemoryChange({ selectedStateId: stateId, selectedEdgeId: null, inspectorOpen: false });
  };

  useEffect(() => {
    if (!uiMemory.inspectorOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(
        '.prototype-artboard-inspector-toggle, .prototype-state-inspector, .prototype-graph-edge-inspector-trigger, .prototype-edge-logic-overlay',
      )) return;
      onUiMemoryChange({ inspectorOpen: false });
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onUiMemoryChange({ inspectorOpen: false });
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [uiMemory.inspectorOpen, onUiMemoryChange]);

  const createAdjacentState = (sourceStateId: string, direction: PrototypeArtboardDirection) => {
    const states = scope?.states ?? {};
    const nextState = createAdjacentPrototypeArtboardState(states, sourceStateId, direction, createId());
    if (!nextState) return;
    const result = update({ type: 'state.create', state: nextState }, `Create prototype artboard ${direction}`);
    if (result.status === 'applied') {
      onUiMemoryChange({ selectedStateId: nextState.id, selectedEdgeId: null });
    }
  };

  useEffect(() => {
    if (stateEntries.length > 0) {
      autoCreatedScopeRef.current = null;
      return;
    }
    if (autoCreatedScopeRef.current === scopeId) return;
    autoCreatedScopeRef.current = scopeId;
    const initialState = createInitialPrototypeArtboardState(createId());
    const result = update({ type: 'state.create', state: initialState }, 'Initialize first prototype artboard');
    if (result.status === 'applied') {
      onUiMemoryChange({ selectedStateId: initialState.id, selectedEdgeId: null });
    } else {
      autoCreatedScopeRef.current = null;
    }
  }, [onUiMemoryChange, scopeId, stateEntries.length, update]);

  const renameState = () => {
    if (!activeState || !renameDraft.trim()) return;
    update({ type: 'state.rename', stateId: activeState.id, name: renameDraft.trim() }, 'Rename prototype state');
    setRenameDraft('');
    onUiMemoryChange({ inspectorOpen: false });
  };

  const deleteState = () => {
    if (!activeState || stateEntries.length <= 1) return;
    const nextId = scope?.initialStateId === activeState.id
      ? stateEntries.find((state) => state.id !== activeState.id)?.id ?? null
      : scope?.initialStateId ?? stateEntries.find((state) => state.id !== activeState.id)?.id ?? null;
    update({ type: 'state.delete', stateId: activeState.id }, 'Delete prototype state');
    onUiMemoryChange({ selectedStateId: nextId, selectedEdgeId: null, inspectorOpen: false });
  };

  const saveTextOverride = () => {
    if (!activeState || !selectedNodeId) return;
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { text: overrideTextDraft },
    }, 'Update prototype text override');
  };

  const saveFillOverride = () => {
    if (!activeState || !selectedNodeId || !overrideFillDraft.trim()) return;
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { fill: overrideFillDraft.trim() },
    }, 'Update prototype fill override');
  };

  const saveNumericOverride = (property: 'x' | 'y' | 'width' | 'height' | 'rotation' | 'opacity', value: number) => {
    if (!activeState || !selectedNodeId || !Number.isFinite(value)) return;
    const bounded = property === 'width' || property === 'height'
      ? Math.max(0, Math.min(100000, value))
      : property === 'opacity'
        ? Math.max(0, Math.min(1, value))
        : Math.max(-100000, Math.min(100000, value));
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { [property]: bounded },
    }, `Update prototype ${property} override`);
  };

  const saveVisibleOverride = (visible: boolean) => {
    setOverrideVisible(visible);
    if (!activeState || !selectedNodeId) return;
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { visible },
    }, 'Update prototype visibility override');
  };

  const resetOverride = () => {
    if (!activeState || !selectedNodeId || !Object.prototype.hasOwnProperty.call(activeState.propertyOverrides, selectedNodeId)) return;
    update({ type: 'override.reset', stateId: activeState.id, nodeId: selectedNodeId }, 'Reset prototype override');
    setOverrideTextDraft('');
    setOverrideFillDraft('');
    setOverrideVisible(true);
    onUiMemoryChange({ inspectorOpen: false });
  };

  const setInitialState = () => {
    if (!activeState || scope?.initialStateId === activeState.id) return;
    update({ type: 'initial.set', stateId: activeState.id }, 'Set prototype initial state');
    onUiMemoryChange({ inspectorOpen: false });
  };

  const createTransition = (sourceStateId: string, targetStateId: string) => {
    if (!scope || !scope.states[sourceStateId] || !scope.states[targetStateId]) return;
    const edge: PrototypeTransitionEdge = {
      id: createId().replace(/^state-/, 'transition-'),
      sourceStateId,
      targetStateId,
      trigger: { type: 'click' },
      action: { type: 'setState', targetStateId },
      motion: { easing: 'ease-out', durationMs: 180 },
    };
    const result = update({ type: 'transition.create', edge }, 'Create prototype transition');
    if (result.status === 'applied') onUiMemoryChange({ selectedEdgeId: edge.id, inspectorOpen: false });
  };

  const updateSelectedEdge = (patch: Partial<Pick<PrototypeTransitionEdge, 'trigger' | 'action' | 'motion' | 'sourceNodeId' | 'sourceStateId' | 'targetStateId'>>) => {
    if (!selectedEdge) return;
    update({ type: 'transition.update', transitionId: selectedEdge.id, patch }, 'Update prototype transition');
  };

  const setSelectedEdgeTrigger = (triggerType: string) => {
    if (!selectedEdge) return;
    let trigger: PrototypeTrigger;
    if (triggerType === 'hover') trigger = { type: 'hover', reversible: true };
    else if (triggerType === 'focus') trigger = { type: 'focus', reversible: true };
    else if (triggerType === 'doubleClick') trigger = { type: 'doubleClick' };
    else if (triggerType === 'pointerDown') trigger = { type: 'pointerDown', reversible: true };
    else if (triggerType === 'scrollTrigger') {
      const sectionId = selectedEdge.sourceNodeId ?? nodes[0]?.id;
      if (!sectionId) return;
      trigger = { type: 'scrollTrigger', sectionId, start: 0, end: 1 };
    } else trigger = { type: 'click' };
    updateSelectedEdge({ trigger });
  };

  const updateScrollTrigger = (patch: Partial<Pick<Extract<PrototypeTrigger, { type: 'scrollTrigger' }>, 'sectionId' | 'start' | 'end' | 'targetInstanceId'>>) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger') return;
    const next = { ...selectedEdge.trigger, ...patch };
    if (!next.sectionId || next.start < 0 || next.end > 1 || next.start > next.end) return;
    updateSelectedEdge({ trigger: next });
  };

  const setScrollStart = (value: number) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger' || !Number.isFinite(value)) return;
    updateScrollTrigger({ start: Math.max(0, Math.min(value, selectedEdge.trigger.end)) });
  };

  const setScrollEnd = (value: number) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger' || !Number.isFinite(value)) return;
    updateScrollTrigger({ end: Math.max(selectedEdge.trigger.start, Math.min(1, value)) });
  };

  const setScrollInstanceTarget = (value: string) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger') return;
    const { targetInstanceId: _oldTarget, ...trigger } = selectedEdge.trigger;
    updateSelectedEdge({
      trigger: value.trim()
        ? { ...trigger, targetInstanceId: value.trim() }
        : trigger,
    });
  };

  const setSelectedEdgeAction = (actionType: string) => {
    if (!selectedEdge) return;
    let action: PrototypeAction;
    if (actionType === 'navigatePage') action = { type: 'navigatePage', targetPageId: pages[0]?.id ?? activePageId };
    else if (actionType === 'openOverlay') {
      const overlay = nodes.find((node) => node.overlay);
      if (!overlay) return;
      action = { type: 'openOverlay', overlayNodeId: overlay.id };
    } else if (actionType === 'closeOverlay') action = { type: 'closeOverlay' };
    else if (actionType === 'scrollToSection') {
      const section = nodes[0];
      if (!section) return;
      action = { type: 'scrollToSection', sectionId: section.id, behavior: 'smooth' };
    } else if (actionType === 'externalUrl') action = { type: 'externalUrl', url: 'https://example.com', newTab: true };
    else action = { type: 'setState', targetStateId: selectedEdge.targetStateId ?? scope?.initialStateId ?? '' };
    updateSelectedEdge({ action });
  };

  const setSelectedEdgeActionTarget = (value: string) => {
    if (!selectedEdge) return;
    const action = selectedEdge.action;
    if (action.type === 'setState') updateSelectedEdge({ action: { ...action, targetStateId: value }, targetStateId: value });
    else if (action.type === 'navigatePage') updateSelectedEdge({ action: { ...action, targetPageId: value } });
    else if (action.type === 'openOverlay') updateSelectedEdge({ action: { ...action, overlayNodeId: value } });
    else if (action.type === 'scrollToSection') updateSelectedEdge({ action: { ...action, sectionId: value } });
    else if (action.type === 'externalUrl') updateSelectedEdge({ action: { ...action, url: value } });
  };

  const setExternalUrlNewTab = (newTab: boolean) => {
    const action = selectedEdge?.action;
    if (action?.type !== 'externalUrl') return;
    updateSelectedEdge({ action: { ...action, newTab } });
  };

  const applyExternalUrl = () => {
    try {
      const url = new URL(externalUrlDraft);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        setSelectedEdgeActionTarget(url.toString());
      }
    } catch {
      // Keep the draft until it becomes a valid HTTP(S) URL.
    }
  };

  const attachCustomLogic = () => {
    if (!selectedEdge || selectedEdge.customLogicPatch) return;
    update({
      type: 'transition.custom-logic.attach',
      transitionId: selectedEdge.id,
      customLogicPatch: {
        guardNodeIds: [],
        sideEffectNodeIds: [],
        preservedRawGraph: true,
        nodes: [],
        connections: [],
      },
    }, 'Attach custom transition logic');
  };

  const detachCustomLogic = () => {
    if (!selectedEdge?.customLogicPatch) return;
    update({ type: 'transition.custom-logic.detach', transitionId: selectedEdge.id }, 'Detach custom transition logic');
  };

  const deleteSelectedEdge = () => {
    if (!selectedEdge) return;
    update({ type: 'transition.delete', transitionId: selectedEdge.id }, 'Delete prototype transition');
    onUiMemoryChange({ selectedEdgeId: null });
  };

  const saveGraphPosition = (state: PrototypeStateDef, position: { x: number; y: number }) => {
    update({
      type: 'graph.position',
      stateId: state.id,
      position,
      coalesceKey: `prototype-graph-position:${scopeId}:${state.id}`,
    }, 'Move prototype state card');
  };

  const updateGraphPosition = (axis: 'x' | 'y', raw: string) => {
    if (!activeState || !/^-?\d{1,6}(?:\.\d{1,3})?$/.test(raw)) return;
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) > 100000) return;
    saveGraphPosition(activeState, { ...activeState.graphPosition, [axis]: value });
  };

  return (
    <div
      ref={panelRef}
      class="prototype-canvas-panel prototype-canvas-overlay"
      data-testid="prototype-canvas-panel"
      aria-label="Prototype Canvas"
      style={sourceBoard ? {
        left: '0px', top: '0px', right: 'auto', bottom: 'auto',
        width: `${Math.max(sourceBoard.viewportWidth, sourceBoard.left + sourceBoard.width + 48 + Math.max(0, ...stateEntries.map((state) => (state.graphPosition.x / 440) * (sourceBoard.width + 48 + sourceBoard.width))))}px`,
        height: `${Math.max(sourceBoard.viewportHeight, sourceBoard.top + sourceBoard.height + 48 + Math.max(0, ...stateEntries.map((state) => (state.graphPosition.y / 300) * (sourceBoard.height + 48 + sourceBoard.height))))}px`,
      } : undefined}
    >
      {sourceBoard && (
        <div
          class="prototype-canvas-chrome"
          data-testid="prototype-canvas-chrome"
          style={{
            left: '8px',
            top: `${Math.max(8, sourceBoard.top - 48)}px`,
          }}
        >
          <header class="prototype-canvas-header">
            <div>
              <span class="prototype-canvas-eyebrow">FOLIO / PROTOTYPE</span>
              <strong>Prototype Canvas</strong>
              <small>{scopeId}</small>
            </div>
            <button type="button" class="prototype-canvas-close" aria-label="Hide Prototype Canvas" onClick={onClose}>×</button>
          </header>
          <div class="prototype-canvas-toolbar">
            <span>{stateEntries.length} artboards</span>
            <div>
              <button
                type="button"
                data-testid="prototype-flow-toggle"
                aria-pressed={showFlowGraph}
                onClick={() => {
                  setShowFlowGraph((value) => !value);
                  onUiMemoryChange({ inspectorOpen: false, selectedEdgeId: null });
                }}
              >{showFlowGraph ? 'Artboards' : 'Flow'}</button>
            </div>
          </div>
        </div>
      )}

      {scope && (showFlowGraph ? (
        <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading state graph…</div>}>
          <LazyPrototypeStateGraph
            scope={scope}
            selectedStateId={activeStateId}
            selectedEdgeId={uiMemory.selectedEdgeId}
            viewport={sharedViewport}
            sharedCamera

            onSelectState={selectState}
            onSelectEdge={(edgeId) => onUiMemoryChange({ selectedEdgeId: edgeId, inspectorOpen: true })}
            onViewportChange={onSharedViewportChange}
            onMoveState={(stateId, position) => {
              const state = scope.states[stateId];
              if (state) saveGraphPosition(state, position);
            }}
            onConnect={createTransition}
          />
        </Suspense>
      ) : (
        <>
          {sourceBoard && stateEntries.map((state) => {
            const graphXSlot = state.graphPosition.x / 440;
            // The active source Canvas is outside the Prototype board set. Reserve
            // its footprint so a new "left" artboard never covers the source design.
            const visualXSlot = graphXSlot < 0 ? graphXSlot - 1 : graphXSlot;
            const boardLeft = sourceBoard.left + (visualXSlot * (sourceBoard.width + 48));
            const boardTop = sourceBoard.top
              + (state.graphPosition.y / 300) * (sourceBoard.height + 48);
            const selected = activeStateId === state.id;
            return (
              <article
                key={state.id}
                class={`prototype-canvas-artboard${selected ? ' is-selected' : ''}`}
                data-testid={`prototype-artboard-board-${state.id}`}
                data-state-id={state.id}
                style={{
                  left: `${boardLeft}px`,
                  top: `${boardTop}px`,
                  width: `${sourceBoard.width}px`,
                }}
              >
                <header class="prototype-artboard-titlebar">
                  <button
                    type="button"
                    class="prototype-artboard-title"
                    data-testid={`prototype-artboard-title-${state.id}`}
                    aria-pressed={selected}
                    onClick={() => selectState(state.id)}
                  >
                    <strong>{state.name}</strong>
                    {scope.initialStateId === state.id && <em data-testid="prototype-artboard-initial-marker">Initial</em>}
                    <small>{Object.keys(state.propertyOverrides).length} edits</small>
                  </button>
                  <button
                    type="button"
                    class="prototype-artboard-inspector-toggle"
                    data-testid="prototype-artboard-inspector-toggle"
                    aria-label={`State settings for ${state.name}`}
                    title={`State settings for ${state.name}`}
                    aria-expanded={selected && uiMemory.inspectorOpen && !selectedEdge}
                    onClick={() => onUiMemoryChange({
                      selectedStateId: state.id,
                      selectedEdgeId: null,
                      inspectorOpen: !(selected && uiMemory.inspectorOpen && !selectedEdge),
                    })}
                  ><span aria-hidden="true">▾</span></button>
                </header>
                <div
                  class="prototype-artboard-surface"
                  data-testid={`prototype-artboard-surface-${state.id}`}
                  style={{ width: `${sourceBoard.width}px`, height: `${sourceBoard.height}px` }}
                >
                  <PrototypeCanvasArtboard
                    scopeId={scopeId}
                    document={document}
                    state={state}
                    components={components}
                    assets={assets}
                    designTokens={designTokens}
                    onSelectNode={(nodeId) => {
                      if (!selected) selectState(state.id);
                      onUiMemoryChange({ selectedStateId: state.id, selectedNodeId: nodeId, selectedEdgeId: null, inspectorOpen: false });
                    }}
                    onMoveNode={(nodeId, position) => {
                      update({
                        type: 'override.upsert',
                        stateId: state.id,
                        nodeId,
                        properties: position,
                      }, 'Move layer on prototype artboard');
                      onUiMemoryChange({ selectedStateId: state.id, selectedNodeId: nodeId, selectedEdgeId: null, inspectorOpen: false });
                    }}
                  />
                  <div class="prototype-artboard-edge-controls" data-testid={`prototype-artboard-edge-controls-${state.id}`}>
                    {availableDirectionsByState.get(state.id)?.includes('up') && (
                      <button type="button" class="prototype-artboard-add prototype-artboard-add-up"
                        aria-label={`Add canvas above ${state.name}`} data-testid={`prototype-add-state-up-${state.id}`}
                        onClick={() => createAdjacentState(state.id, 'up')}>+</button>
                    )}
                    {availableDirectionsByState.get(state.id)?.includes('left') && (
                      <button type="button" class="prototype-artboard-add prototype-artboard-add-left"
                        aria-label={`Add canvas left of ${state.name}`} data-testid={`prototype-add-state-left-${state.id}`}
                        onClick={() => createAdjacentState(state.id, 'left')}>+</button>
                    )}
                    {availableDirectionsByState.get(state.id)?.includes('right') && (
                      <button type="button" class="prototype-artboard-add prototype-artboard-add-right"
                        aria-label={`Add canvas right of ${state.name}`} data-testid={`prototype-add-state-right-${state.id}`}
                        onClick={() => createAdjacentState(state.id, 'right')}>+</button>
                    )}
                    {availableDirectionsByState.get(state.id)?.includes('down') && (
                      <button type="button" class="prototype-artboard-add prototype-artboard-add-down"
                        aria-label={`Add canvas below ${state.name}`} data-testid={`prototype-add-state-down-${state.id}`}
                        onClick={() => createAdjacentState(state.id, 'down')}>+</button>
                    )}
                  </div>
                </div>
      {selected && uiMemory.inspectorOpen && !selectedEdge && activeState?.id === state.id && (
        <section ref={inspectorRef} class="prototype-state-inspector" data-testid="prototype-state-inspector">
          <div class="prototype-state-title-row">
            <div>
              <span class="prototype-canvas-eyebrow">SELECTED STATE</span>
              <h3>{activeState.name}</h3>
            </div>
            <div class="prototype-inspector-actions">
              <button type="button" disabled={scope?.initialStateId === activeState.id} onClick={setInitialState}>Set Initial</button>
              <button type="button" aria-label="Close state inspector" data-testid="prototype-state-inspector-close" onClick={() => onUiMemoryChange({ inspectorOpen: false })}>×</button>
            </div>
          </div>

          <label class="prototype-field">
            <span>Rename state</span>
            <div class="prototype-inline-field">
              <input value={renameDraft} placeholder={activeState.name} onInput={(event) => setRenameDraft(event.currentTarget.value)} />
              <button type="button" disabled={!renameDraft.trim() || renameDraft.trim() === activeState.name} onClick={renameState}>Save</button>
            </div>
          </label>

          <div class="prototype-fields-grid">
            <label class="prototype-field">
              <span>Card X</span>
              <input type="number" value={activeState.graphPosition.x} onChange={(event) => updateGraphPosition('x', event.currentTarget.value)} />
            </label>
            <label class="prototype-field">
              <span>Card Y</span>
              <input type="number" value={activeState.graphPosition.y} onChange={(event) => updateGraphPosition('y', event.currentTarget.value)} />
            </label>
          </div>

          <div class="prototype-canvas-section-label">DELTA OVERRIDES</div>
          {selectedNode && (
            <>
              <label class="prototype-field">
                <span>Master layer</span>
                <select value={selectedNodeId ?? ''} onChange={(event) => onUiMemoryChange({ selectedNodeId: event.currentTarget.value })}>
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.name} · {node.type}</option>)}
                </select>
              </label>
              <label class="prototype-check-field">
                <input type="checkbox" checked={overrideVisible} onChange={(event) => saveVisibleOverride(event.currentTarget.checked)} />
                <span>Visible in this state</span>
              </label>
              <div class="prototype-canvas-section-label">POSITION & SIZE</div>
              <div class="prototype-fields-grid" data-testid="prototype-artboard-geometry">
                {(['x', 'y', 'width', 'height'] as const).map((property) => (
                  <label class="prototype-field" key={property}>
                    <span>{property.toUpperCase()}</span>
                    <input
                      type="number"
                      value={typeof selectedOverride[property] === 'number'
                        ? selectedOverride[property] as number
                        : selectedNode[property]}
                      onChange={(event) => saveNumericOverride(property, Number(event.currentTarget.value))}
                    />
                  </label>
                ))}
              </div>
              <div class="prototype-canvas-section-label">TRANSFORM & APPEARANCE</div>
              <div class="prototype-fields-grid" data-testid="prototype-artboard-visual-properties">
                <label class="prototype-field">
                  <span>Rotation (°)</span>
                  <input
                    data-testid="prototype-override-rotation"
                    type="number"
                    step="1"
                    value={typeof selectedOverride.rotation === 'number' ? selectedOverride.rotation : selectedNode.rotation}
                    onChange={(event) => saveNumericOverride('rotation', Number(event.currentTarget.value))}
                  />
                </label>
                <label class="prototype-field">
                  <span>Opacity (0–1)</span>
                  <input
                    data-testid="prototype-override-opacity"
                    type="number"
                    min="0"
                    max="1"
                    step="0.05"
                    value={typeof selectedOverride.opacity === 'number' ? selectedOverride.opacity : selectedNode.opacity}
                    onChange={(event) => saveNumericOverride('opacity', Number(event.currentTarget.value))}
                  />
                </label>
              </div>
              {selectedNode.type === 'text' && (
                <label class="prototype-field">
                  <span>Text override</span>
                  <div class="prototype-inline-field">
                    <input data-testid="prototype-text-override-input" value={overrideTextDraft} placeholder="Inherit from Master" onInput={(event) => setOverrideTextDraft(event.currentTarget.value)} />
                    <button type="button" data-testid="prototype-text-override-apply" onClick={saveTextOverride}>Apply</button>
                  </div>
                </label>
              )}
              {selectedNode.supportsFill && (
                <label class="prototype-field">
                  <span>Fill override</span>
                  <div class="prototype-inline-field">
                    <input data-testid="prototype-fill-override-input" value={overrideFillDraft} placeholder="Inherit from Master" onInput={(event) => setOverrideFillDraft(event.currentTarget.value)} />
                    <button type="button" data-testid="prototype-fill-override-apply" disabled={!overrideFillDraft.trim()} onClick={saveFillOverride}>Apply</button>
                  </div>
                </label>
              )}
              <button
                type="button"
                class="prototype-reset-override"
                disabled={!Object.prototype.hasOwnProperty.call(activeState.propertyOverrides, selectedNodeId ?? '')}
                onClick={resetOverride}
              >
                Reset layer override
              </button>
            </>
          )}
          {!selectedNode && <p class="prototype-muted">No master layers are available in this scope.</p>}
          <button type="button" class="prototype-delete-state" disabled={stateEntries.length <= 1} onClick={deleteState}>Delete state</button>
        </section>
      )}

              </article>
            );
          })}
          {!sourceBoard && (
            <div class="prototype-canvas-empty" role="status">
              <strong>Preparing Prototype artboards…</strong>
              <p>Prototype artboards are positioned beside the active Canvas and share its viewport.</p>
            </div>
          )}
        </>
      ))}
      {!scope && (
        <div class="prototype-canvas-empty" role="status">
          <strong>Preparing the first artboard…</strong>
          <p>The initial design is being mirrored from the active Canvas.</p>
        </div>
      )}

      {uiMemory.inspectorOpen && selectedEdge && (
        <section class="prototype-state-inspector" data-testid="prototype-edge-inspector">
          <div class="prototype-state-title-row">
            <div>
              <span class="prototype-canvas-eyebrow">SELECTED TRANSITION</span>
              <h3>{selectedEdge.trigger.type} → {selectedEdge.action.type}</h3>
            </div>
            <div class="prototype-inspector-actions">
              <button type="button" class="prototype-delete-state" onClick={deleteSelectedEdge}>Delete edge</button>
              <button type="button" aria-label="Close transition inspector" data-testid="prototype-edge-inspector-close" onClick={() => onUiMemoryChange({ inspectorOpen: false })}>×</button>
            </div>
          </div>
          <label class="prototype-field">
            <span>Trigger</span>
            <select value={selectedEdge.trigger.type} onChange={(event) => setSelectedEdgeTrigger(event.currentTarget.value)}>
              <option value="click">Click</option>
              <option value="doubleClick">Double click</option>
              <option value="hover">Hover (reversible)</option>
              <option value="focus">Focus (reversible)</option>
              <option value="pointerDown">Pressed</option>
              <option value="scrollTrigger">Scroll range</option>
            </select>
          </label>
          {selectedEdge.trigger.type === 'scrollTrigger' && (
            <div class="prototype-scroll-trigger-fields" data-testid="prototype-scroll-trigger-fields">
              <label class="prototype-field">
                <span>Section / trigger node</span>
                <select
                  value={selectedEdge.trigger.sectionId}
                  onChange={(event) => updateScrollTrigger({ sectionId: event.currentTarget.value })}
                >
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
                </select>
              </label>
              <div class="prototype-scroll-range-fields">
                <label class="prototype-field">
                  <span>Start progress</span>
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    value={selectedEdge.trigger.start}
                    onChange={(event) => setScrollStart(Number(event.currentTarget.value))}
                  />
                </label>
                <label class="prototype-field">
                  <span>End progress</span>
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.01"
                    value={selectedEdge.trigger.end}
                    onChange={(event) => setScrollEnd(Number(event.currentTarget.value))}
                  />
                </label>
              </div>
              <label class="prototype-field">
                <span>Target Component Instance ID (optional)</span>
                <input
                  value={selectedEdge.trigger.targetInstanceId ?? ''}
                  placeholder="All matching instances"
                  onChange={(event) => setScrollInstanceTarget(event.currentTarget.value)}
                />
              </label>
              <small>Uses the existing Scroll Experience progress signal; no additional observer or timeline is created.</small>
            </div>
          )}
          <label class="prototype-field">
            <span>Action</span>
            <select value={selectedEdge.action.type} onChange={(event) => setSelectedEdgeAction(event.currentTarget.value)}>
              <option value="setState">Set state</option>
              <option value="navigatePage">Navigate page</option>
              <option value="openOverlay">Open overlay</option>
              <option value="closeOverlay">Close overlay</option>
              <option value="scrollToSection">Scroll to section</option>
              <option value="externalUrl">External URL</option>
            </select>
          </label>
          {selectedEdge.action.type === 'setState' && (
            <label class="prototype-field">
              <span>Target state</span>
              <select value={selectedEdge.action.targetStateId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {stateEntries.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'navigatePage' && (
            <label class="prototype-field">
              <span>Target page</span>
              <select value={selectedEdge.action.targetPageId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {pages.map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'openOverlay' && (
            <label class="prototype-field">
              <span>Overlay layer</span>
              <select value={selectedEdge.action.overlayNodeId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {nodes.filter((node) => node.overlay).map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'scrollToSection' && (
            <label class="prototype-field">
              <span>Section</span>
              <select value={selectedEdge.action.sectionId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'externalUrl' && (
            <>
              <label class="prototype-field">
                <span>URL</span>
                <div class="prototype-inline-field">
                  <input value={externalUrlDraft} onInput={(event) => setExternalUrlDraft(event.currentTarget.value)} />
                  <button type="button" onClick={applyExternalUrl} disabled={!/^https?:\/\//i.test(externalUrlDraft)}>Apply</button>
                </div>
              </label>
              <label class="prototype-check-field">
                <input
                  type="checkbox"
                  checked={selectedEdge.action.newTab}
                  onChange={(event) => setExternalUrlNewTab(event.currentTarget.checked)}
                />
                <span>Open in new tab</span>
              </label>
            </>
          )}
          <label class="prototype-field">
            <span>Transition duration (ms)</span>
            <input
              type="number"
              min="0"
              max="10000"
              value={selectedEdge.motion.durationMs}
              onChange={(event) => {
                const durationMs = Number(event.currentTarget.value);
                if (Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= 10000) {
                  updateSelectedEdge({ motion: { ...selectedEdge.motion, durationMs } });
                }
              }}
            />
          </label>
          {selectedEdge.customLogicPatch ? (
            <button
              type="button"
              class="prototype-custom-logic-badge"
              data-testid="prototype-custom-logic-badge"
              onClick={() => {
                onUiMemoryChange({ selectedEdgeId: selectedEdge.id, inspectorOpen: true });
                onOpenCustomLogic?.(selectedEdge.id);
              }}
              title="Custom Logic fragment is attached to this transition"
            >⚡ Custom Logic · {selectedEdge.customLogicPatch.nodes.length} nodes</button>
          ) : (
            <button type="button" onClick={attachCustomLogic}>Attach Custom Logic</button>
          )}
          {selectedEdge.customLogicPatch && (
            <button type="button" class="prototype-reset-override" onClick={detachCustomLogic}>Detach Custom Logic</button>
          )}
        </section>
      )}

      <footer class="prototype-canvas-footer">
        <span>Shares Canvas zoom & pan</span>
        <span>{scopeKind} scope</span>
      </footer>
    </div>
  );
}
