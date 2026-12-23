import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { PrototypeScopeAST, PrototypeScopeKind, PrototypeStateDef } from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import './PrototypeCanvasWorkspace.css';

interface PrototypeNodeOption {
  id: string;
  name: string;
  type: string;
  supportsFill: boolean;
}

interface PrototypeCanvasWorkspaceProps {
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  scope?: PrototypeScopeAST;
  previewStateId?: string | null;
  nodes: readonly PrototypeNodeOption[];
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onSelectStatePreview?: (stateId: string) => void;
}

interface PrototypeWorkspaceMemory {
  selectedStateId: string | null;
  selectedNodeId: string | null;
  scrollTop: number;
  scrollLeft: number;
  zoom: number;
}

const DEFAULT_MEMORY: PrototypeWorkspaceMemory = {
  selectedStateId: null,
  selectedNodeId: null,
  scrollTop: 0,
  scrollLeft: 0,
  zoom: 1,
};

function readMemory(scopeId: string): PrototypeWorkspaceMemory {
  try {
    const raw = localStorage.getItem(`folio.prototype-canvas.v1:${scopeId}`);
    if (!raw) return DEFAULT_MEMORY;
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_MEMORY;
    const record = value as Record<string, unknown>;
    return {
      selectedStateId: typeof record.selectedStateId === 'string' ? record.selectedStateId : null,
      selectedNodeId: typeof record.selectedNodeId === 'string' ? record.selectedNodeId : null,
      scrollTop: typeof record.scrollTop === 'number' && Number.isFinite(record.scrollTop) ? Math.max(0, record.scrollTop) : 0,
      scrollLeft: typeof record.scrollLeft === 'number' && Number.isFinite(record.scrollLeft) ? Math.max(0, record.scrollLeft) : 0,
      zoom: typeof record.zoom === 'number' && Number.isFinite(record.zoom) ? Math.min(1.5, Math.max(0.65, record.zoom)) : 1,
    };
  } catch {
    return DEFAULT_MEMORY;
  }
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
  scope,
  previewStateId,
  nodes,
  commandClient,
  onClose,
  onSelectStatePreview,
}: PrototypeCanvasWorkspaceProps) {
  const [memory, setMemory] = useState<PrototypeWorkspaceMemory>(() => readMemory(scopeId));
  const onSelectStatePreviewRef = useRef(onSelectStatePreview);
  onSelectStatePreviewRef.current = onSelectStatePreview;
  const previewSyncIdentityRef = useRef<{
    scopeId: string;
    previewStateId: string | null | undefined;
    initialStateId: string | undefined;
  } | null>(null);
  const skipPreviewEchoRef = useRef(false);
  const stateListRef = useRef<HTMLDivElement | null>(null);
  const cardDragRef = useRef<{ stateId: string; pointerId: number; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [overrideTextDraft, setOverrideTextDraft] = useState('');
  const [overrideFillDraft, setOverrideFillDraft] = useState('');
  const [overrideVisible, setOverrideVisible] = useState(true);

  useEffect(() => {
    const nextMemory = readMemory(scopeId);
    setMemory(nextMemory);
    setRenameDraft('');
    const list = stateListRef.current;
    if (list) {
      list.scrollTop = nextMemory.scrollTop;
      list.scrollLeft = nextMemory.scrollLeft;
    }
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
    setMemory((current) => current.selectedStateId === nextStateId
      ? current
      : { ...current, selectedStateId: nextStateId });
  }, [scopeId, scope?.initialStateId, previewStateId]);

  useEffect(() => {
    try {
      localStorage.setItem(`folio.prototype-canvas.v1:${scopeId}`, JSON.stringify(memory));
    } catch {
      // Workspace UI memory is best-effort and never blocks project editing.
    }
  }, [scopeId, memory]);

  const stateEntries = useMemo(
    () => Object.values(scope?.states ?? {}).sort((a, b) => a.graphPosition.y - b.graphPosition.y || a.graphPosition.x - b.graphPosition.x || a.name.localeCompare(b.name)),
    [scope?.states],
  );
  const hasValidLocalSelection = Boolean(
    memory.selectedStateId && stateEntries.some((state) => state.id === memory.selectedStateId),
  );
  const activeStateId = hasValidLocalSelection
    ? memory.selectedStateId!
    : (scope?.initialStateId ?? stateEntries[0]?.id ?? null);
  const activeState = activeStateId ? scope?.states[activeStateId] : undefined;

  const graphMinX = Math.min(0, ...stateEntries.map((state) => state.graphPosition.x));
  const graphMinY = Math.min(0, ...stateEntries.map((state) => state.graphPosition.y));
  const graphWidth = Math.max(320, ...stateEntries.map((state) => state.graphPosition.x + 244)) - graphMinX;
  const graphHeight = Math.max(240, ...stateEntries.map((state) => state.graphPosition.y + 88)) - graphMinY;

  useEffect(() => {
    if (skipPreviewEchoRef.current) {
      skipPreviewEchoRef.current = false;
      return;
    }
    // The displayed card may temporarily fall back to Initial while the owner
    // publishes a new scope snapshot (for example immediately after state.create).
    // That fallback is presentation-only; never echo it into the authoritative
    // bridge or it can erase a valid preview selection during the AST update.
    if (!memory.selectedStateId || !hasValidLocalSelection || !activeStateId) return;
    const effectivePreviewStateId = previewStateId && scope?.states[previewStateId]
      ? previewStateId
      : (scope?.initialStateId ?? null);
    // Parent-driven synchronization is already reflected by the local selection.
    // Only a valid local selection that differs from the bridge's preview is user input.
    if (activeStateId === effectivePreviewStateId) return;
    onSelectStatePreviewRef.current?.(activeStateId);
  }, [scopeId, activeStateId, memory.selectedStateId, hasValidLocalSelection, previewStateId, scope?.initialStateId, scope?.states]);
  const selectedNodeId = nodes.some((node) => node.id === memory.selectedNodeId)
    ? memory.selectedNodeId!
    : (nodes[0]?.id ?? null);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedOverride = activeState && selectedNodeId
    ? activeState.propertyOverrides[selectedNodeId] ?? {}
    : {};

  useLayoutEffect(() => {
    setOverrideTextDraft(typeof selectedOverride.text === 'string' ? selectedOverride.text : '');
    setOverrideFillDraft(typeof selectedOverride.fill === 'string' ? selectedOverride.fill : '');
    setOverrideVisible(typeof selectedOverride.visible === 'boolean' ? selectedOverride.visible : true);
  }, [activeStateId, selectedNodeId, scope]);

  const update = (mutation: Parameters<MainCanvasCommandClient['updatePrototypeScope']>[2], description: string) => {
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
  };

  const selectState = (stateId: string) => {
    setMemory((current) => ({ ...current, selectedStateId: stateId }));
  };

  const createState = () => {
    const id = createId();
    const index = stateEntries.length;
    const nextState: PrototypeStateDef = {
      id,
      name: stateEntries.length === 0 ? 'Default' : `State ${index + 1}`,
      layer: stateEntries.length === 0 ? 'base' : 'modifier',
      propertyOverrides: {},
      addedNodeIds: [],
      graphPosition: { x: 48 + (index % 3) * 248, y: 48 + Math.floor(index / 3) * 180 },
    };
    update({ type: 'state.create', state: nextState }, 'Create prototype state');
    setMemory((current) => ({ ...current, selectedStateId: id }));
  };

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
    setMemory((current) => ({ ...current, selectedStateId: nextId }));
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

  const saveGraphPosition = (state: PrototypeStateDef, position: { x: number; y: number }) => {
    update({
      type: 'graph.position',
      stateId: state.id,
      position,
      coalesceKey: `prototype-graph-position:${scopeId}:${state.id}`,
    }, 'Move prototype state card');
  };

  const beginCardDrag = (state: PrototypeStateDef, event: JSX.TargetedPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    cardDragRef.current = {
      stateId: state.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: state.graphPosition.x,
      originY: state.graphPosition.y,
      moved: false,
    };
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in older embedded browsers. */ }
  };

  const moveCardDrag = (event: JSX.TargetedPointerEvent<HTMLButtonElement>) => {
    const drag = cardDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = (event.clientX - drag.startX) / memory.zoom;
    const deltaY = (event.clientY - drag.startY) / memory.zoom;
    if (!drag.moved && Math.hypot(deltaX, deltaY) < 3) return;
    drag.moved = true;
    const state = scope?.states[drag.stateId];
    if (!state) return;
    saveGraphPosition(state, {
      x: Math.max(-100000, Math.min(100000, drag.originX + deltaX)),
      y: Math.max(-100000, Math.min(100000, drag.originY + deltaY)),
    });
  };

  const finishCardDrag = (event: JSX.TargetedPointerEvent<HTMLButtonElement>) => {
    if (cardDragRef.current?.pointerId !== event.pointerId) return;
    cardDragRef.current = null;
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
        <span>{stateEntries.length} states</span>
        <button type="button" onClick={createState}>+ State</button>
      </div>

      <div
        ref={stateListRef}
        class="prototype-canvas-state-list"
        data-testid="prototype-state-list"
        style={{ zoom: memory.zoom } as never}
        onScroll={(event) => setMemory((current) => ({ ...current, scrollTop: event.currentTarget.scrollTop, scrollLeft: event.currentTarget.scrollLeft }))}
      >
        <div
          class="prototype-state-canvas"
          style={{ width: graphWidth, height: graphHeight } as never}
          data-testid="prototype-state-canvas"
        >
          {stateEntries.length === 0 && (
            <div class="prototype-canvas-empty">
              <strong>No prototype states</strong>
              <p>Create the first base state. State records store deltas only; the master document is never cloned.</p>
              <button type="button" onClick={createState}>Create Default State</button>
            </div>
          )}
          {stateEntries.map((state) => {
            const selected = state.id === activeStateId;
            return (
              <button
                key={state.id}
                type="button"
                class={`prototype-state-card ${selected ? 'is-selected' : ''}`}
                data-testid="prototype-state-card"
                data-state-id={state.id}
                aria-pressed={selected}
                style={{
                  left: state.graphPosition.x - graphMinX,
                  top: state.graphPosition.y - graphMinY,
                  width: 220,
                } as never}
                onPointerDown={(event) => beginCardDrag(state, event)}
                onPointerMove={moveCardDrag}
                onPointerUp={finishCardDrag}
                onPointerCancel={finishCardDrag}
                onClick={() => selectState(state.id)}
              >
                <span class="prototype-state-card-top">
                  <strong>{state.name}</strong>
                  {scope?.initialStateId === state.id && <em>Initial</em>}
                </span>
                <small>{state.layer} · {Object.keys(state.propertyOverrides).length} overrides · {state.addedNodeIds.length} added layers</small>
              </button>
            );
          })}
        </div>
      </div>

      {activeState && (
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
                <select value={selectedNodeId ?? ''} onChange={(event) => setMemory((current) => ({ ...current, selectedNodeId: event.currentTarget.value }))}>
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.name} · {node.type}</option>)}
                </select>
              </label>
              <label class="prototype-check-field">
                <input type="checkbox" checked={overrideVisible} onChange={(event) => saveVisibleOverride(event.currentTarget.checked)} />
                <span>Visible in this state</span>
              </label>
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

      <footer class="prototype-canvas-footer">
        <label>
          <span>UI Zoom</span>
          <input type="range" min="0.65" max="1.5" step="0.05" value={memory.zoom} onInput={(event) => setMemory((current) => ({ ...current, zoom: Number(event.currentTarget.value) }))} />
        </label>
        <span>{scopeKind} scope</span>
      </footer>
    </aside>
  );
}
