import { createPortal } from 'preact/compat';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PrototypeScopeAST, PrototypeStateDef } from '../../core/document/types';
import { getPrototypeStateSubtreeIds } from '../../core/document/prototypeScopeMigration';
import type { PrototypeDockSnapshotMode } from './prototypeDockSnapshot';

export type PrototypeDockCreateTrigger = 'hover' | 'click' | 'focus' | 'scrollTrigger' | 'empty';

export interface PrototypeDockLayout {
  centerX: number;
  width: number;
}

export interface PrototypeDockSnapshot {
  cacheKey: string;
  dataUrl: string | null;
  artboardDataUrl?: string | null;
  mode: PrototypeDockSnapshotMode;
}

interface PrototypeFloatingStateDockProps {
  scope: PrototypeScopeAST;
  states: readonly PrototypeStateDef[];
  selectedStateId: string | null;
  snapshots: Readonly<Record<string, PrototypeDockSnapshot>>;
  expanded: boolean;
  activeBranchParentId: string | null;
  parentWidth: number;
  parentHeight: number;
  onExpandedChange: (expanded: boolean) => void;
  onPathChange: (parentStateId: string | null) => void;
  onSelectState: (stateId: string) => void;
  onCreateBranch: (sourceStateId: string, trigger: PrototypeDockCreateTrigger) => void;
  onDuplicateState: (stateId: string) => void;
  onSetInitialState: (stateId: string) => void;
  onSnapshotAccess: (stateId: string) => void;
  onDeleteState: (stateId: string) => void;
  onDeleteBranch: (stateId: string) => void;
  onReparentState: (stateId: string, parentStateId: string | null) => void;
  onOpenSettings: (stateId: string) => void;
  onOpenCustomLogic: (stateId: string) => void;
  onOpenGraph: () => void;
  flowGraphOpen: boolean;
  portalTarget: HTMLElement;
  layout: PrototypeDockLayout | null;
  interactionDisabled: boolean;
}

const triggerName = (type: string | undefined): string => {
  if (type === 'hover') return 'Hover';
  if (type === 'focus') return 'Focus';
  if (type === 'scrollTrigger') return 'Scroll';
  if (type === 'pointerDown') return 'Pressed';
  if (type === 'doubleClick') return 'Double';
  if (type === 'click') return 'Click';
  return '●';
};

export function PrototypeFloatingStateDock({
  scope,
  states,
  selectedStateId,
  snapshots,
  expanded,
  activeBranchParentId,
  parentWidth,
  parentHeight,
  onExpandedChange,
  onPathChange,
  onSelectState,
  onCreateBranch,
  onDuplicateState,
  onSetInitialState,
  onSnapshotAccess,
  onDeleteState,
  onDeleteBranch,
  onReparentState,
  onOpenSettings,
  onOpenCustomLogic,
  onOpenGraph,
  flowGraphOpen,
  portalTarget,
  layout,
  interactionDisabled,
}: PrototypeFloatingStateDockProps) {
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const [contextStateId, setContextStateId] = useState<string | null>(null);
  const [contextMenuPosition, setContextMenuPosition] = useState({ left: 0, top: 0 });
  const stateById = useMemo(() => new Map(states.map((state) => [state.id, state])), [states]);
  const transitions = useMemo(() => Object.values(scope.transitions), [scope.transitions]);
  const childrenByState = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const state of states) {
      const parentId = state.parentStateId ?? null;
      if (!parentId || !scope.states[parentId]) continue;
      const children = result.get(parentId) ?? [];
      children.push(state.id);
      result.set(parentId, children);
    }
    for (const children of result.values()) children.sort((a, b) =>
      (stateById.get(a)?.graphPosition.y ?? 0) - (stateById.get(b)?.graphPosition.y ?? 0) ||
      (stateById.get(a)?.graphPosition.x ?? 0) - (stateById.get(b)?.graphPosition.x ?? 0) ||
      a.localeCompare(b),
    );
    return result;
  }, [scope.states, stateById, states]);
  const safePath = useMemo(() => {
    const reversePath: string[] = [];
    const visited = new Set<string>();
    let cursor = activeBranchParentId;
    while (cursor && stateById.has(cursor) && !visited.has(cursor)) {
      visited.add(cursor);
      reversePath.push(cursor);
      cursor = stateById.get(cursor)?.parentStateId ?? null;
    }
    return reversePath.reverse();
  }, [activeBranchParentId, stateById]);
  const quickAddOpenRef = useRef(quickAddOpen);
  const contextStateIdRef = useRef(contextStateId);
  const pathStateIdsRef = useRef<string[]>([]);
  const onPathChangeRef = useRef(onPathChange);
  quickAddOpenRef.current = quickAddOpen;
  contextStateIdRef.current = contextStateId;
  pathStateIdsRef.current = safePath;
  onPathChangeRef.current = onPathChange;
  const parentStateId = activeBranchParentId && stateById.has(activeBranchParentId) ? activeBranchParentId : null;
  const parentState = parentStateId ? stateById.get(parentStateId) : undefined;
  const visibleStates = useMemo(() => {
    if (!parentStateId) return states.filter((state) => state.parentStateId == null);
    return (childrenByState.get(parentStateId) ?? [])
      .map((stateId) => stateById.get(stateId))
      .filter((state): state is PrototypeStateDef => Boolean(state));
  }, [childrenByState, parentStateId, stateById, states]);
  const activeState = selectedStateId ? stateById.get(selectedStateId) : undefined;
  const dockClassName = 'prototype-floating-dock' + (interactionDisabled ? ' is-interaction-locked' : '');
  const dockCardCount = Number(Boolean(parentState)) + visibleStates.length;
  // Keep the capsule content-sized through five cards. Additional cards remain
  // reachable through horizontal scrolling without widening the Dock indefinitely.
  const expandedDockWidth = layout
    ? Math.min(layout.width, Math.max(190, 24 + Math.min(dockCardCount, 5) * 97 + 46))
    : 0;
  const dockPositionStyle = layout ? {
    left: layout.centerX + 'px',
    width: (expanded ? expandedDockWidth : Math.min(360, Math.max(190, layout.width))) + 'px',
  } : undefined;
  // Quick-add follows the selected card only when it belongs to the current
  // dock level; otherwise it branches from the breadcrumb's parent anchor.
  const quickAddSourceStateId = selectedStateId && (
    selectedStateId === parentStateId || visibleStates.some((state) => state.id === selectedStateId)
  )
    ? selectedStateId
    : parentStateId ?? scope.initialStateId;

  const handleDockKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    const hasTransientMenu = contextStateIdRef.current !== null || quickAddOpenRef.current;
    const currentPath = pathStateIdsRef.current;
    if (!hasTransientMenu && currentPath.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (hasTransientMenu) {
      contextStateIdRef.current = null;
      quickAddOpenRef.current = false;
      setContextStateId(null);
      setQuickAddOpen(false);
      return;
    }
    if (currentPath.length > 0) onPathChangeRef.current(currentPath.length > 1 ? currentPath[currentPath.length - 2] : null);
  };

  useLayoutEffect(() => {
    if (activeBranchParentId && !stateById.has(activeBranchParentId)) onPathChange(null);
  }, [activeBranchParentId, onPathChange, stateById]);

  useLayoutEffect(() => {
    if (!expanded) return;
    window.addEventListener('keydown', handleDockKeyDown, true);
    return () => window.removeEventListener('keydown', handleDockKeyDown, true);
  }, [expanded]);

  const incomingEdges = (stateId: string) => transitions.filter((edge) =>
    edge.action.type === 'setState' && edge.action.targetStateId === stateId,
  );
  const logicEdges = (stateId: string) => incomingEdges(stateId).filter((edge) => Boolean(edge.customLogicPatch));
  const branchCount = (stateId: string) => childrenByState.get(stateId)?.length ?? 0;

  const openContextMenu = (stateId: string, clientX: number, clientY: number) => {
    setQuickAddOpen(false);
    setContextStateId(stateId);

    setContextMenuPosition({
      left: Math.max(8, Math.min(clientX, window.innerWidth - 190)),
      top: Math.max(8, Math.min(clientY, window.innerHeight - 190)),
    });
  };

  const renderCard = (state: PrototypeStateDef, parentAnchor = false) => {
    const snapshot = snapshots[state.id];
    const incoming = incomingEdges(state.id)[0];
    const isInitialState = scope.initialStateId === state.id;
    const customLogic = logicEdges(state.id)[0];
    const selected = selectedStateId === state.id;
    const count = branchCount(state.id);
    const dimensions = parentWidth + ' × ' + parentHeight + ' px';
    return (
      <div
        class={'prototype-dock-card-wrap' + (parentAnchor ? ' is-parent-anchor' : '')}
        key={state.id}
        role="listitem"
        data-state-id={state.id}
      >
        <button
          type="button"
          class={'prototype-dock-state-card' + (selected ? ' is-selected' : '') + (parentAnchor ? ' is-muted-anchor' : '')}
          data-testid={'prototype-dock-state-card-' + state.id}
          data-dock-testid={'prototype-dock-state-' + state.id}
          data-state-id={state.id}
          aria-label={'Select ' + state.name + ', parent canvas ' + dimensions}
          title={dimensions}
          aria-pressed={selected}
          onMouseEnter={() => onSnapshotAccess(state.id)}
          onFocus={() => onSnapshotAccess(state.id)}
          onClick={() => parentAnchor ? onPathChange(safePath.length > 1 ? safePath[safePath.length - 2] : null) : onSelectState(state.id)}
          onContextMenu={(event) => {
            event.preventDefault();
            openContextMenu(state.id, event.clientX, event.clientY);
          }}
          onKeyDown={(event) => {
            if (event.shiftKey && event.key === 'F10') {
              event.preventDefault();
              const rect = event.currentTarget.getBoundingClientRect();
              openContextMenu(state.id, rect.left + rect.width / 2, rect.top + rect.height / 2);
              return;
            }
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              const cards = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('.prototype-dock-state-card') ?? []);
              const currentIndex = cards.indexOf(event.currentTarget);
              const next = cards[currentIndex + (event.key === 'ArrowRight' ? 1 : -1)];
              if (next) {
                event.preventDefault();
                next.focus();
              }
            }
          }}
        >
          <span class={'prototype-dock-preview-frame is-' + (snapshot?.mode ?? 'normal')} data-testid={'prototype-dock-preview-' + state.id}>
            {snapshot?.dataUrl
              ? <img src={snapshot.dataUrl} alt="" draggable={false} />
              : <span class="prototype-dock-preview-placeholder" aria-hidden="true"><i /><i /><i /></span>}
            {snapshot?.mode === 'tall-page' && <span class="prototype-dock-preview-fade" aria-hidden="true" />}
            <span
              class="prototype-dock-trigger-badge"
              data-testid={isInitialState ? 'prototype-dock-initial-marker' : undefined}
            >{parentAnchor ? '←' : isInitialState ? '●' : incoming ? triggerName(incoming.trigger.type) : ''}</span>
          </span>
          <span class="prototype-dock-state-name">{state.name}</span>
        </button>
        {!parentAnchor && count > 0 && (
          <button
            type="button"
            class="prototype-dock-branch-badge"
            data-testid={'prototype-dock-branch-' + state.id}
            aria-label={'Open ' + count + ' child states of ' + state.name}
            title={'Open ' + count + ' child states'}
            onClick={() => onPathChange(state.id)}
          >⑂ {count}</button>
        )}
        {!parentAnchor && customLogic && (
          <button
            type="button"
            class="prototype-dock-logic-badge"
            data-testid={'prototype-dock-logic-' + state.id}
            aria-label={'Open custom logic for ' + state.name}
            title="Open Custom Logic X-Ray"
            onClick={() => onOpenCustomLogic(state.id)}
          >⚡</button>
        )}
        <button
          type="button"
          class="prototype-dock-card-settings"
          data-testid={'prototype-dock-state-settings-' + state.id}
          aria-label={'State settings for ' + state.name}
          title={'State settings for ' + state.name}
          onClick={() => onOpenSettings(state.id)}
        >▾</button>

      </div>
    );
  };

  if (!expanded) {
    const restingDock = (
      <div class={dockClassName + ' is-resting-pill'} style={dockPositionStyle} data-testid="prototype-floating-dock" data-dock-state="resting">
        <button
          type="button"
          class="prototype-dock-resting-pill"
          data-testid="prototype-dock-expand"
          aria-expanded={false}
          aria-label={'Expand Prototype State Dock. Active state ' + (activeState?.name ?? 'None') + ', ' + states.length + ' states'}
          onClick={() => onExpandedChange(true)}
        >
          <span
            class={'prototype-dock-active-dot is-' + (
              activeState?.id === scope.initialStateId
                ? 'initial'
                : activeState?.layer === 'modifier' ? 'modifier' : 'base'
            ) + (activeState && logicEdges(activeState.id).length > 0 ? ' has-custom-logic' : '')}
            aria-hidden="true"
          />
          <strong>{activeState?.name ?? 'Prototype'}</strong>
          <span>· {states.length} states</span>
        </button>
      </div>
    );
    return createPortal(restingDock, portalTarget);
  }

  const contextMenuState = contextStateId ? stateById.get(contextStateId) : undefined;
  const contextMenuHasLogic = contextMenuState
    ? logicEdges(contextMenuState.id).length > 0
    : false;

  const expandedDock = (
    <>
      <section class={dockClassName + ' is-expanded' + (flowGraphOpen ? ' is-graph-open' : '')} style={dockPositionStyle} data-testid="prototype-floating-dock" data-dock-state="expanded" aria-label="Prototype State Dock"
        onKeyDownCapture={(event) => handleDockKeyDown(event as unknown as KeyboardEvent)}>
      {safePath.length > 0 && (
        <nav class="prototype-dock-breadcrumb" aria-label="Prototype state path">
          <button type="button" onClick={() => onPathChange(null)}>All states</button>
          {safePath.map((stateId, index) => (
            <span key={stateId}>
              <i aria-hidden="true">›</i>
              <button type="button" aria-current={index === safePath.length - 1 ? 'page' : undefined}
                onClick={() => onPathChange(stateId)}>
                {stateById.get(stateId)?.name ?? stateId}
              </button>
            </span>
          ))}
        </nav>
      )}
      <div class="prototype-dock-content">
        <div
          class="prototype-dock-cards"
          role="list"
          aria-label="Prototype states"
          onWheel={(event) => {
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              event.preventDefault();
              event.currentTarget.scrollLeft += event.deltaY;
            }
          }}
        >
          {parentState && renderCard(parentState, true)}
          {visibleStates.filter((state) => state.layer === 'base').map((state) => renderCard(state))}
          {visibleStates.some((state) => state.layer === 'base') && visibleStates.some((state) => state.layer === 'modifier') && (
            <span class="prototype-dock-state-group-divider" role="separator" aria-label="Reversible modifiers" />
          )}
          {visibleStates.filter((state) => state.layer === 'modifier').map((state) => renderCard(state))}
          {visibleStates.length === 0 && <span class="prototype-dock-empty">No child states yet</span>}
        </div>
        <div class="prototype-dock-actions">
          <div class="prototype-dock-add-wrap">
            <button
              type="button"
              class="prototype-dock-add-button"
              data-testid="prototype-dock-add"
              aria-label="Prototype Dock actions" title="Prototype Dock actions"
              aria-expanded={quickAddOpen}
              onClick={() => { setContextStateId(null); setQuickAddOpen(!quickAddOpen); }}
            >+</button>
            {quickAddOpen && (
              <div class="prototype-dock-add-menu" role="menu" aria-label="Prototype Dock actions">
                <button type="button" role="menuitem" class="prototype-dock-create-state" disabled={flowGraphOpen} onClick={() => { setQuickAddOpen(false); onCreateBranch(quickAddSourceStateId, 'hover'); }}>Saat Hover · Reversibel</button>
                <button type="button" role="menuitem" class="prototype-dock-create-state" disabled={flowGraphOpen} onClick={() => { setQuickAddOpen(false); onCreateBranch(quickAddSourceStateId, 'click'); }}>Saat Klik · Modifier</button>
                <button type="button" role="menuitem" class="prototype-dock-create-state" disabled={flowGraphOpen} onClick={() => { setQuickAddOpen(false); onCreateBranch(quickAddSourceStateId, 'focus'); }}>Saat Fokus</button>
                <button type="button" role="menuitem" class="prototype-dock-create-state" disabled={flowGraphOpen} onClick={() => { setQuickAddOpen(false); onCreateBranch(quickAddSourceStateId, 'scrollTrigger'); }}>Saat Scroll</button>
                <button type="button" role="menuitem" class="prototype-dock-create-state" disabled={flowGraphOpen} onClick={() => { setQuickAddOpen(false); onCreateBranch(quickAddSourceStateId, 'empty'); }}>State Kosong</button>
                <div class="prototype-dock-menu-divider" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  data-testid="prototype-flow-toggle"
                  aria-pressed={flowGraphOpen}
                  disabled={flowGraphOpen}
                  onClick={() => { setQuickAddOpen(false); onOpenGraph(); }}
                >Flow / Graph</button>
                <button
                  type="button"
                  role="menuitem"
                  data-testid="prototype-dock-collapse"
                  onClick={() => { setQuickAddOpen(false); setContextStateId(null); onExpandedChange(false); }}
                >Ciutkan Dock</button>
              </div>
            )}
          </div>
        </div>
      </div>
      </section>
      {contextMenuState && (
        <div
          class="prototype-dock-context-menu"
          role="menu"
          aria-label={'Actions for ' + contextMenuState.name}
          style={{ left: contextMenuPosition.left + 'px', top: contextMenuPosition.top + 'px' }}
        >
          <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onCreateBranch(contextMenuState.id, 'click'); }}>Cabangkan (Click)</button>
          <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onCreateBranch(contextMenuState.id, 'empty'); }}>Tambah Anak Kosong</button>
          <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onDuplicateState(contextMenuState.id); }}>Duplikat</button>
          <div class="prototype-dock-menu-divider" role="separator" />
          <div class="prototype-dock-menu-group" role="group" aria-label="Move state to parent">
            <span>Pindahkan ke…</span>
            <button type="button" role="menuitem" disabled={(contextMenuState.parentStateId ?? null) === null}
              onClick={() => { setContextStateId(null); onReparentState(contextMenuState.id, null); }}>Pindah ke Root</button>
            {states.filter((candidate) => candidate.id !== contextMenuState.id &&
              !getPrototypeStateSubtreeIds(scope, contextMenuState.id).includes(candidate.id)).map((candidate) => (
              <button type="button" role="menuitem" key={candidate.id}
                disabled={contextMenuState.parentStateId === candidate.id}
                onClick={() => { setContextStateId(null); onReparentState(contextMenuState.id, candidate.id); }}>
                {candidate.name}
              </button>
            ))}
          </div>
          <div class="prototype-dock-menu-divider" role="separator" />
          <button type="button" role="menuitem" disabled={scope.initialStateId === contextMenuState.id} onClick={() => { setContextStateId(null); onSetInitialState(contextMenuState.id); }}>Jadikan Initial State</button>
          <button type="button" role="menuitem" disabled={states.length <= 1}
            onClick={() => { setContextStateId(null); onDeleteState(contextMenuState.id); }}>Hapus State</button>
          <button type="button" role="menuitem" disabled={getPrototypeStateSubtreeIds(scope, contextMenuState.id).length >= states.length}
            onClick={() => {
              const count = getPrototypeStateSubtreeIds(scope, contextMenuState.id).length;
              if (!window.confirm('Hapus cabang ' + contextMenuState.name + ' beserta ' + count + ' state? Tindakan ini dapat di-Undo.')) return;
              setContextStateId(null);
              onDeleteBranch(contextMenuState.id);
            }}>Hapus Cabang ({getPrototypeStateSubtreeIds(scope, contextMenuState.id).length})</button>
          {contextMenuHasLogic && <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onOpenCustomLogic(contextMenuState.id); }}>Buka X-Ray Logic</button>}
        </div>
      )}
    </>
  );
  return createPortal(expandedDock, portalTarget);
}