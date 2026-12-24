import { lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { AssetReference, DesignNode, FolioDocument, PrototypeScopeAST, PrototypeScopeKind, PrototypeStateDef, PrototypeTransitionEdge, PrototypeTrigger, PrototypeAction } from '../../core/document/types';
import type { JSX } from 'preact';
import { applyPrototypeOverrideToNode, type PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import { createAdjacentPrototypeArtboardState, createInitialPrototypeArtboardState, type PrototypeArtboardDirection } from './prototypeArtboardLayout';
import type { PrototypeScopeUiMemory } from './prototypeScopeUiMemory';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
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
  supportsFill: boolean;
  overlay?: boolean;
}

interface PrototypeCanvasWorkspaceProps {
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  activePageId: string;
  pages: readonly { id: string; name: string }[];
  scope?: PrototypeScopeAST;
  document?: FolioDocument;
  assets?: readonly AssetReference[];
  previewStateId?: string | null;
  uiMemory: PrototypeScopeUiMemory;
  onUiMemoryChange: (patch: Partial<PrototypeScopeUiMemory>) => void;
  nodes: readonly PrototypeNodeOption[];
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onOpenCustomLogic?: (transitionId: string) => void;
  onSelectStatePreview?: (stateId: string) => void;
}

function createId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ? `state-${uuid}` : `state-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function resolvePreviewNodePosition(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): { x: number; y: number } {
  let x = node.x;
  let y = node.y;
  let parentId = node.parentId ?? null;
  const visited = new Set<string>([node.id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = nodeById.get(parentId);
    if (!parent) break;
    x += parent.x;
    y += parent.y;
    parentId = parent.parentId ?? null;
  }
  return { x, y };
}

function getPreviewFill(node: DesignNode): string | undefined {
  if (!('style' in node)) return undefined;
  const fill = (node.style as unknown as Record<string, unknown>).fill;
  if (typeof fill === 'string') return fill;
  if (!fill || typeof fill !== 'object') return undefined;
  const paint = fill as Record<string, unknown>;
  if (paint.type === 'solid' && typeof paint.color === 'string') return paint.color;
  if (paint.type === 'linear-gradient' && Array.isArray(paint.stops)) {
    const stops = paint.stops
      .filter((stop): stop is Record<string, unknown> => Boolean(stop && typeof stop === 'object'))
      .map((stop) => `${String(stop.color ?? 'transparent')} ${Math.max(0, Math.min(1, Number(stop.offset) || 0)) * 100}%`);
    return `linear-gradient(${Number(paint.angle) || 90}deg, ${stops.join(', ')})`;
  }
  return undefined;
}

function getPrototypePreviewNodeStyle(
  node: DesignNode,
  position: { x: number; y: number },
): JSX.CSSProperties {
  const nodeStyle = 'style' in node
    ? node.style as unknown as Record<string, unknown>
    : {};
  const fill = getPreviewFill(node);
  const stroke = typeof nodeStyle.stroke === 'string' ? nodeStyle.stroke : undefined;
  const strokeWidth = typeof nodeStyle.strokeWidth === 'number' ? nodeStyle.strokeWidth : 0;
  const radius = typeof nodeStyle.radius === 'number' ? nodeStyle.radius : 0;
  const style: JSX.CSSProperties = {
    position: 'absolute',
    left: position.x,
    top: position.y,
    width: Math.max(0, node.width),
    height: Math.max(0, node.height),
    opacity: node.opacity,
    display: node.visible ? 'block' : 'none',
    overflow: 'hidden',
    transform: `rotate(${node.rotation}deg) scale(${node.scaleX ?? 1}, ${node.scaleY ?? 1})`,
    transformOrigin: 'center center',
    background: node.type === 'text' ? 'transparent' : (fill ?? 'transparent'),
    color: node.type === 'text' ? (fill ?? '#20242b') : undefined,
    border: stroke && strokeWidth > 0 ? `${strokeWidth}px solid ${stroke}` : undefined,
    borderRadius: node.type === 'ellipse' ? '50%' : radius > 0 ? radius : undefined,
    boxSizing: 'border-box',
    fontFamily: node.type === 'text' ? node.style.fontFamily : undefined,
    fontSize: node.type === 'text' ? node.style.fontSize : undefined,
    fontWeight: node.type === 'text' ? node.style.fontWeight : undefined,
    textAlign: node.type === 'text' ? node.style.textAlign : undefined,
    lineHeight: node.type === 'text' ? node.style.lineHeight : undefined,
    whiteSpace: node.type === 'text' ? 'pre-wrap' : undefined,
  };
  return style;
}

interface PrototypeArtboardPreviewProps {
  document?: FolioDocument;
  assets: readonly AssetReference[];
  state: PrototypeStateDef;
}

function PrototypeArtboardPreview({ document, assets, state }: PrototypeArtboardPreviewProps) {
  const effectiveNodes = useMemo(() => {
    if (!document) return [];
    return document.nodes.map((node) => applyPrototypeOverrideToNode(
      node,
      state.propertyOverrides[node.id] as PrototypeNodeOverride | undefined,
    ));
  }, [document?.nodes, state.propertyOverrides]);
  const nodeById = useMemo(
    () => new Map(effectiveNodes.map((node) => [node.id, node])),
    [effectiveNodes],
  );
  const previewScale = document && document.width > 0 && document.height > 0
    ? Math.min(280 / document.width, 142 / document.height)
    : 1;

  return (
    <div class="prototype-artboard-preview-window" data-testid="prototype-artboard-preview">
      {document ? (
        <div
          class="prototype-artboard-scene"
          style={{
            width: document.width,
            height: document.height,
            transform: `scale(${previewScale})`,
            background: document.background,
          }}
        >
          {effectiveNodes.map((node) => {
            const asset = node.type === 'image'
              ? assets.find((item) => item.id === node.assetId)
              : undefined;
            const position = resolvePreviewNodePosition(node, nodeById);
            return (
              <div
                key={node.id}
                class="prototype-artboard-preview-node"
                data-preview-node-id={node.id}
                style={getPrototypePreviewNodeStyle(node, position)}
              >
                {node.type === 'text' ? node.text : null}
                {node.type === 'image' && asset?.source && (
                  <img src={asset.source} alt={node.alt ?? ''} draggable={false} />
                )}
                {node.type === 'image' && !asset?.source && <span>Image</span>}
                {node.type === 'component-instance' && <span>Component</span>}
              </div>
            );
          })}
        </div>
      ) : (
        <div class="prototype-artboard-preview-empty">Source canvas unavailable</div>
      )}
    </div>
  );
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
  scope,
  document,
  assets = [],
  previewStateId,
  uiMemory,
  onUiMemoryChange,
  nodes,
  commandClient,
  onClose,
  onOpenCustomLogic,
  onSelectStatePreview,
}: PrototypeCanvasWorkspaceProps) {
  const onSelectStatePreviewRef = useRef(onSelectStatePreview);
  onSelectStatePreviewRef.current = onSelectStatePreview;
  const previewSyncIdentityRef = useRef<{
    scopeId: string;
    previewStateId: string | null | undefined;
    initialStateId: string | undefined;
  } | null>(null);
  const skipPreviewEchoRef = useRef(false);
  const [renameDraft, setRenameDraft] = useState('');
  const [overrideTextDraft, setOverrideTextDraft] = useState('');
  const [overrideFillDraft, setOverrideFillDraft] = useState('');
  const [overrideVisible, setOverrideVisible] = useState(true);
  const [externalUrlDraft, setExternalUrlDraft] = useState('https://example.com');
  const [showFlowGraph, setShowFlowGraph] = useState(false);
  const autoCreatedScopeRef = useRef<string | null>(null);

  useEffect(() => {
    setRenameDraft('');
  }, [scopeId]);

  useEffect(() => {
    const previous = previewSyncIdentityRef.current;
    const externalPreviewChanged = !previous
      || previous.scopeId !== scopeId
      || previous.previewStateId !== previewStateId
      || previous.initialStateId !== scope?.initialStateId;
    previewSyncIdentityRef.current = {
      scopeId,
      previewStateId,
      initialStateId: scope?.initialStateId,
    };
    if (!externalPreviewChanged) return;

    // The parent is authoritative for the active preview. Synchronize the local
    // card selection without echoing the old local selection back into the bridge.
    skipPreviewEchoRef.current = true;
    const nextStateId = previewStateId && scope?.states[previewStateId]
      ? previewStateId
      : (scope?.initialStateId ?? null);
    onUiMemoryChange({ selectedStateId: nextStateId, selectedEdgeId: null });
  }, [scopeId, scope?.initialStateId, previewStateId, onUiMemoryChange]);

  const stateEntries = useMemo(
    () => Object.values(scope?.states ?? {}).sort((a, b) => a.graphPosition.y - b.graphPosition.y || a.graphPosition.x - b.graphPosition.x || a.name.localeCompare(b.name)),
    [scope?.states],
  );
  const hasValidLocalSelection = Boolean(
    uiMemory.selectedStateId && stateEntries.some((state) => state.id === uiMemory.selectedStateId),
  );
  const activeStateId = hasValidLocalSelection
    ? uiMemory.selectedStateId!
    : (scope?.initialStateId ?? stateEntries[0]?.id ?? null);
  const activeState = activeStateId ? scope?.states[activeStateId] : undefined;
  const artboardLayout = useMemo(() => {
    const minX = Math.min(0, ...stateEntries.map((state) => state.graphPosition.x));
    const minY = Math.min(0, ...stateEntries.map((state) => state.graphPosition.y));
    const positions = new Map(stateEntries.map((state) => [state.id, {
      x: state.graphPosition.x - minX + 42,
      y: state.graphPosition.y - minY + 42,
    }]));
    const width = Math.max(420, ...stateEntries.map((state) => state.graphPosition.x - minX + 390));
    const height = Math.max(280, ...stateEntries.map((state) => state.graphPosition.y - minY + 280));
    return { positions, width, height };
  }, [stateEntries]);

  useEffect(() => {
    if (skipPreviewEchoRef.current) {
      skipPreviewEchoRef.current = false;
      return;
    }
    // The displayed card may temporarily fall back to Initial while the owner
    // publishes a new scope snapshot (for example immediately after state.create).
    // That fallback is presentation-only; never echo it into the authoritative
    // bridge or it can erase a valid preview selection during the AST update.
    if (!uiMemory.selectedStateId || !hasValidLocalSelection || !activeStateId) return;
    const effectivePreviewStateId = previewStateId && scope?.states[previewStateId]
      ? previewStateId
      : (scope?.initialStateId ?? null);
    // Parent-driven synchronization is already reflected by the local selection.
    // Only a valid local selection that differs from the bridge's preview is user input.
    if (activeStateId === effectivePreviewStateId) return;
    onSelectStatePreviewRef.current?.(activeStateId);
  }, [scopeId, activeStateId, uiMemory.selectedStateId, hasValidLocalSelection, previewStateId, scope?.initialStateId, scope?.states]);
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
    onUiMemoryChange({ selectedStateId: stateId, selectedEdgeId: null });
  };

  const createAdjacentState = (sourceStateId: string, direction: PrototypeArtboardDirection) => {
    const states = scope?.states ?? {};
    const nextState = createAdjacentPrototypeArtboardState(states, sourceStateId, direction, createId());
    if (!nextState) return;
    const result = update({ type: 'state.create', state: nextState }, `Create prototype artboard ${direction}`);
    if (result.status === 'applied') {
      onUiMemoryChange({ selectedStateId: nextState.id, selectedEdgeId: null });
    }
  };

  const createState = () => {
    if (activeStateId) {
      createAdjacentState(activeStateId, 'right');
      return;
    }
    if (stateEntries.length > 0) return;
    const initialState = createInitialPrototypeArtboardState(createId());
    const result = update({ type: 'state.create', state: initialState }, 'Create first prototype artboard');
    if (result.status === 'applied') onUiMemoryChange({ selectedStateId: initialState.id, selectedEdgeId: null });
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
  };

  const deleteState = () => {
    if (!activeState || stateEntries.length <= 1) return;
    const nextId = scope?.initialStateId === activeState.id
      ? stateEntries.find((state) => state.id !== activeState.id)?.id ?? null
      : scope?.initialStateId ?? stateEntries.find((state) => state.id !== activeState.id)?.id ?? null;
    update({ type: 'state.delete', stateId: activeState.id }, 'Delete prototype state');
    onUiMemoryChange({ selectedStateId: nextId, selectedEdgeId: null });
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

  const saveNumericOverride = (property: 'x' | 'y' | 'width' | 'height' | 'rotation', value: number) => {
    if (!activeState || !selectedNodeId || !Number.isFinite(value)) return;
    const bounded = property === 'width' || property === 'height'
      ? Math.max(0, Math.min(100000, value))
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
  };

  const setInitialState = () => {
    if (!activeState || scope?.initialStateId === activeState.id) return;
    update({ type: 'initial.set', stateId: activeState.id }, 'Set prototype initial state');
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
    if (result.status === 'applied') onUiMemoryChange({ selectedEdgeId: edge.id });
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
    <aside class="prototype-canvas-panel" data-testid="prototype-canvas-panel" aria-label="Prototype Canvas">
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
            data-testid="prototype-inspector-toggle"
            aria-expanded={uiMemory.inspectorOpen}
            onClick={() => onUiMemoryChange({ inspectorOpen: !uiMemory.inspectorOpen })}
          >{uiMemory.inspectorOpen ? 'Hide inspector' : 'Show inspector'}</button>
          <button
            type="button"
            data-testid="prototype-flow-toggle"
            aria-pressed={showFlowGraph}
            onClick={() => setShowFlowGraph((value) => !value)}
          >{showFlowGraph ? 'Artboards' : 'Flow'}</button>
          <button type="button" data-testid="prototype-create-state" onClick={createState}>+ Canvas</button>
        </div>
      </div>

      {scope && (showFlowGraph ? (
        <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading state graph…</div>}>
          <LazyPrototypeStateGraph
            scope={scope}
            selectedStateId={activeStateId}
            selectedEdgeId={uiMemory.selectedEdgeId}
            viewport={{ x: uiMemory.graphPanX, y: uiMemory.graphPanY, zoom: uiMemory.graphZoom }}
            onSelectState={selectState}
            onSelectEdge={(edgeId) => onUiMemoryChange({ selectedEdgeId: edgeId })}
            onViewportChange={(viewport) => onUiMemoryChange({
              graphPanX: viewport.x,
              graphPanY: viewport.y,
              graphZoom: viewport.zoom,
            })}
            onMoveState={(stateId, position) => {
              const state = scope.states[stateId];
              if (state) saveGraphPosition(state, position);
            }}
            onConnect={createTransition}
          />
        </Suspense>
      ) : (
        <div class="prototype-artboard-viewport" data-testid="prototype-artboard-viewport">
          <div
            class="prototype-artboard-world"
            style={{ width: artboardLayout.width, height: artboardLayout.height }}
          >
            {stateEntries.map((state) => {
              const position = artboardLayout.positions.get(state.id) ?? { x: 42, y: 42 };
              return (
                <article
                  key={state.id}
                  class={`prototype-state-card prototype-artboard-card${activeStateId === state.id ? ' is-selected' : ''}`}
                  data-state-id={state.id}
                  style={{ left: position.x, top: position.y }}
                >
                  <button
                    type="button"
                    class="prototype-artboard-add prototype-artboard-add-up"
                    aria-label={`Add canvas above ${state.name}`}
                    title="Add canvas above"
                    data-testid={`prototype-add-state-up-${state.id}`}
                    onClick={() => createAdjacentState(state.id, 'up')}
                  >+</button>
                  <button
                    type="button"
                    class="prototype-artboard-add prototype-artboard-add-left"
                    aria-label={`Add canvas left of ${state.name}`}
                    title="Add canvas left"
                    data-testid={`prototype-add-state-left-${state.id}`}
                    onClick={() => createAdjacentState(state.id, 'left')}
                  >+</button>
                  <button
                    type="button"
                    class="prototype-artboard-add prototype-artboard-add-right"
                    aria-label={`Add canvas right of ${state.name}`}
                    title="Add canvas right"
                    data-testid={`prototype-add-state-right-${state.id}`}
                    onClick={() => createAdjacentState(state.id, 'right')}
                  >+</button>
                  <button
                    type="button"
                    class="prototype-artboard-add prototype-artboard-add-down"
                    aria-label={`Add canvas below ${state.name}`}
                    title="Add canvas below"
                    data-testid={`prototype-add-state-down-${state.id}`}
                    onClick={() => createAdjacentState(state.id, 'down')}
                  >+</button>
                  <button
                    type="button"
                    class="prototype-artboard-select"
                    data-testid="prototype-artboard-select"
                    onClick={() => selectState(state.id)}
                  >
                    <span class="prototype-artboard-heading">
                      <strong>{state.name}</strong>
                      {scope.initialStateId === state.id && <em>Initial</em>}
                    </span>
                    <PrototypeArtboardPreview document={document} assets={assets} state={state} />
                    <small>{Object.keys(state.propertyOverrides).length} modified layers</small>
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      ))}
      {!scope && (
        <div class="prototype-canvas-empty" role="status">
          <strong>Preparing the first artboard…</strong>
          <p>The initial design is being mirrored from the active Canvas.</p>
        </div>
      )}

      {uiMemory.inspectorOpen && activeState && (
        <section class="prototype-state-inspector" data-testid="prototype-state-inspector">
          <div class="prototype-state-title-row">
            <div>
              <span class="prototype-canvas-eyebrow">SELECTED STATE</span>
              <h3>{activeState.name}</h3>
            </div>
            <button type="button" disabled={scope?.initialStateId === activeState.id} onClick={setInitialState}>Set Initial</button>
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

      {uiMemory.inspectorOpen && selectedEdge && (
        <section class="prototype-state-inspector" data-testid="prototype-edge-inspector">
          <div class="prototype-state-title-row">
            <div>
              <span class="prototype-canvas-eyebrow">SELECTED TRANSITION</span>
              <h3>{selectedEdge.trigger.type} → {selectedEdge.action.type}</h3>
            </div>
            <button type="button" class="prototype-delete-state" onClick={deleteSelectedEdge}>Delete edge</button>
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
        <label>
          <span>UI Zoom</span>
          <input type="range" min="0.25" max="2.5" step="0.05" value={uiMemory.graphZoom} onInput={(event) => onUiMemoryChange({ graphZoom: Number(event.currentTarget.value) })} />
        </label>
        <span>{scopeKind} scope</span>
      </footer>
    </aside>
  );
}
