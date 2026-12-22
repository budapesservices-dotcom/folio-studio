import { useEffect, useMemo, useState } from 'preact/hooks';
import type { PrototypeScopeAST, PrototypeScopeKind, PrototypeStateDef } from '../../core/document/types';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import './PrototypeCanvasWorkspace.css';

interface PrototypeNodeOption {
  id: string;
  name: string;
  type: string;
}

interface PrototypeCanvasWorkspaceProps {
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  scope?: PrototypeScopeAST;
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
  nodes,
  commandClient,
  onClose,
  onSelectStatePreview,
}: PrototypeCanvasWorkspaceProps) {
  const [memory, setMemory] = useState<PrototypeWorkspaceMemory>(() => readMemory(scopeId));
  const [renameDraft, setRenameDraft] = useState('');
  const [overrideTextDraft, setOverrideTextDraft] = useState('');
  const [overrideVisible, setOverrideVisible] = useState(true);

  useEffect(() => {
    setMemory(readMemory(scopeId));
    setRenameDraft('');
  }, [scopeId]);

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
  const activeStateId = stateEntries.some((state) => state.id === memory.selectedStateId)
    ? memory.selectedStateId!
    : (scope?.initialStateId ?? stateEntries[0]?.id ?? null);
  const activeState = activeStateId ? scope?.states[activeStateId] : undefined;

  useEffect(() => {
    if (activeStateId) onSelectStatePreview?.(activeStateId);
  }, [scopeId, activeStateId, onSelectStatePreview]);
  const selectedNodeId = nodes.some((node) => node.id === memory.selectedNodeId)
    ? memory.selectedNodeId!
    : (nodes[0]?.id ?? null);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedOverride = activeState && selectedNodeId
    ? activeState.propertyOverrides[selectedNodeId] ?? {}
    : {};

  useEffect(() => {
    setOverrideTextDraft(typeof selectedOverride.text === 'string' ? selectedOverride.text : '');
    setOverrideVisible(typeof selectedOverride.visible === 'boolean' ? selectedOverride.visible : true);
  }, [activeStateId, selectedNodeId, scope]);

  const update = (mutation: Parameters<MainCanvasCommandClient['updatePrototypeScope']>[2], description: string) => {
    commandClient.updatePrototypeScope(scopeKind, ownerId, mutation, description);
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
    setOverrideVisible(true);
  };

  const setInitialState = () => {
    if (!activeState || scope?.initialStateId === activeState.id) return;
    update({ type: 'initial.set', stateId: activeState.id }, 'Set prototype initial state');
  };

  const updateGraphPosition = (axis: 'x' | 'y', raw: string) => {
    if (!activeState || !/^-?\d{1,6}(?:\.\d{1,3})?$/.test(raw)) return;
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) > 100000) return;
    update({
      type: 'graph.position',
      stateId: activeState.id,
      position: { ...activeState.graphPosition, [axis]: value },
      coalesceKey: `prototype-graph-position:${scopeId}:${activeState.id}`,
    }, 'Move prototype state card');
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
        class="prototype-canvas-state-list"
        data-testid="prototype-state-list"
        style={{ zoom: memory.zoom, scrollTop: memory.scrollTop, scrollLeft: memory.scrollLeft } as never}
        onScroll={(event) => setMemory((current) => ({ ...current, scrollTop: event.currentTarget.scrollTop, scrollLeft: event.currentTarget.scrollLeft }))}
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
              data-state-id={state.id}
              aria-pressed={selected}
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
                    <input value={overrideTextDraft} placeholder="Inherit from Master" onInput={(event) => setOverrideTextDraft(event.currentTarget.value)} />
                    <button type="button" onClick={saveTextOverride}>Apply</button>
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
