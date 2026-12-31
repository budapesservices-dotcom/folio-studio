import { createPortal } from 'preact/compat';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PrototypeScopeAST, PrototypeStateDef } from '../../core/document/types';
import { getPrototypeStatePath, getPrototypeStateSubtreeIds } from '../../core/document/prototypeScopeTree';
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
  const [contextMenuAnchor, setContextMenuAnchor] = useState({ x: 0, y: 0 });
  const stateById = useMemo(() => new Map(states.map((state) => [state.id, state])), [states]);
  const transitions = useMemo(() => Object.values(scope.transitions), [scope.transitions]);
  const childrenByState = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const state of states) {
      if (typeof state.parentStateId !== 'string') continue;
      const children = result.get(state.parentStateId) ?? [];
      children.push(state.id);
      result.set(state.parentStateId, children);
    }
    for (const children of result.values()) {
      children.sort((left, right) => left.localeCompare(right));
    }
    return result;
  }, [states]);
  const safeParentId = activeBranchParentId && stateById.has(activeBranchParentId)
    ? activeBranchParentId
    : null;
  const safePath = useMemo(
    () => getPrototypeStatePath(scope, safeParentId),
    [scope, safeParentId],
  );
  const quickAddOpenRef = useRef(quickAddOpen);
  const contextStateIdRef = useRef(contextStateId);
  const pathStateIdsRef = useRef<string[]>([]);
  const onPathChangeRef = useRef(onPathChange);
  const restingPillRef = useRef<HTMLButtonElement | null>(null);
  const pendingPointerIdRef = useRef<number | null>(null);
  const pendingMouseRef = useRef(false);
  const expandRequestedRef = useRef(false);
  const onExpandedChangeRef = useRef(onExpandedChange);
  onExpandedChangeRef.current = onExpandedChange;

  const requestDockExpansion = () => {
    if (expandRequestedRef.current) return;
    expandRequestedRef.current = true;
    onExpandedChangeRef.current(true);
  };
  quickAddOpenRef.current = quickAddOpen;
  contextStateIdRef.current = contextStateId;
  pathStateIdsRef.current = safePath;
  onPathChangeRef.current = onPathChange;
  const parentStateId = safeParentId;
  const parentState = parentStateId ? stateById.get(parentStateId) : undefined;
  const visibleStates = useMemo(() => parentStateId
    ? (childrenByState.get(parentStateId) ?? [])
      .map((stateId) => stateById.get(stateId))
      .filter((state): state is PrototypeStateDef => Boolean(state))
    : states.filter((state) => state.parentStateId === null),
  [childrenByState, parentStateId, stateById, states]);
  const activeState = selectedStateId ? stateById.get(selectedStateId) : undefined;
  const dockClassName = 'prototype-floating-dock' + (interactionDisabled ? ' is-interaction-locked' : '');
  const visibleCardCount = visibleStates.length + (parentState ? 1 : 0);
  const visibleCardCapacity = Math.min(5, visibleCardCount);
  const visibleCardWidth = visibleCardCapacity * 88
    + Math.max(0, visibleCardCapacity - 1) * 9
    + (parentState ? 12 : 0);
  // Reserve the two 30px action buttons, their gap, the Dock's horizontal
  // padding and the card-list gap before calculating the full visible width.
  const dockChromeWidth = 95 + (visibleCardCount > 5 ? 24 : 0);
  const naturalDockWidth = Math.min(980, Math.max(190, dockChromeWidth + visibleCardWidth));
  // The Dock is portaled to app-shell, not constrained to the artboard's width.
  // Keep enough room for its visible cards and action controls, then cap at viewport width.
  const availableDockWidth = Math.max(190, window.innerWidth - 24);
  const dockPositionStyle = layout ? {
    left: layout.centerX + 'px',
    width: (expanded
      ? Math.min(availableDockWidth, naturalDockWidth)
      : Math.min(360, Math.max(190, layout.width))) + 'px',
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
    if (expanded) {
      expandRequestedRef.current = false;
      pendingPointerIdRef.current = null;
      pendingMouseRef.current = false;
      return;
    }

    // The Dock is portaled and swaps its entire resting/expanded subtree.
    // Observe the completed input gesture at window capture so expansion does
    // not depend on a button-local handler surviving Preact's DOM replacement.
    const startedOnRestingPill = (event: Event) => {
      const pill = restingPillRef.current;
      return Boolean(pill && event.composedPath().includes(pill));
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!startedOnRestingPill(event)) return;
      pendingPointerIdRef.current = event.pointerId;
      pendingMouseRef.current = false;
      event.stopPropagation();
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pendingPointerIdRef.current !== event.pointerId) return;
      pendingPointerIdRef.current = null;
      pendingMouseRef.current = false;
      event.stopPropagation();
      requestDockExpansion();
    };
    const onPointerCancel = (event: PointerEvent) => {
      if (pendingPointerIdRef.current !== event.pointerId) return;
      pendingPointerIdRef.current = null;
      pendingMouseRef.current = false;
    };
    const onMouseDown = (event: MouseEvent) => {
      if (!startedOnRestingPill(event) || pendingPointerIdRef.current !== null) return;
      pendingMouseRef.current = true;
      event.stopPropagation();
    };
    const onMouseUp = (event: MouseEvent) => {
      if (!pendingMouseRef.current) return;
      pendingMouseRef.current = false;
      event.stopPropagation();
      requestDockExpansion();
    };

    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('mouseup', onMouseUp, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      pendingPointerIdRef.current = null;
      pendingMouseRef.current = false;
    };
  }, [expanded]);

  useLayoutEffect(() => {
    if (!expanded) return;
    window.addEventListener('keydown', handleDockKeyDown, true);
    return () => window.removeEventListener('keydown', handleDockKeyDown, true);
  }, [expanded]);

  useLayoutEffect(() => {
    if (!contextStateId) return;
    const menu = document.querySelector<HTMLElement>('.prototype-dock-context-menu');
    if (!menu) return;
    const reposition = () => {
      const bounds = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(contextMenuAnchor.x, window.innerWidth - bounds.width - 8));
      const top = Math.max(8, Math.min(contextMenuAnchor.y - bounds.height, window.innerHeight - bounds.height - 8));
      setContextMenuPosition((previous) =>
        Math.abs(previous.left - left) < 0.5 && Math.abs(previous.top - top) < 0.5
          ? previous
          : { left, top },
      );
    };
    reposition();
    window.addEventListener('resize', reposition);
    return () => window.removeEventListener('resize', reposition);
  }, [contextStateId, contextMenuAnchor.x, contextMenuAnchor.y]);

  const incomingEdges = (stateId: string) => transitions.filter((edge) =>
    edge.action.type === 'setState' && edge.action.targetStateId === stateId,
  );
  const logicEdges = (stateId: string) => incomingEdges(stateId).filter((edge) => Boolean(edge.customLogicPatch));
  const branchCount = (stateId: string) => childrenByState.get(stateId)?.length ?? 0;

  const openContextMenu = (stateId: string, clientX: number, clientY: number) => {
    setQuickAddOpen(false);
    setContextStateId(stateId);

    setContextMenuAnchor({ x: clientX, y: clientY });
    setContextMenuPosition({ left: clientX, top: clientY });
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
          data-state-id={state.id}
          onPointerEnter={(event) => {
            // If this is the partially visible final card, reveal its settings control
            // inside the horizontal Dock viewport before the user tries to activate it.
            const cardWrap = (event.currentTarget as HTMLButtonElement).parentElement;
            const scroller = cardWrap?.closest('.prototype-dock-cards') as HTMLDivElement | null;
            const settings = cardWrap?.querySelector('.prototype-dock-card-settings') as HTMLButtonElement | null;
            if (!scroller || !settings || getComputedStyle(settings).display === 'none') return;
            const viewportRect = scroller.getBoundingClientRect();
            const settingsRect = settings.getBoundingClientRect();
            const rightOverflow = settingsRect.right - viewportRect.right + 8;
            const leftOverflow = viewportRect.left - settingsRect.left + 8;
            if (rightOverflow > 0) scroller.scrollLeft += rightOverflow;
            else if (leftOverflow > 0) scroller.scrollLeft -= leftOverflow;
          }}
          aria-label={'Select ' + state.name + ', parent canvas ' + dimensions}
          title={dimensions}
          aria-pressed={selected}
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
            >{isInitialState ? '●' : !parentAnchor && incoming ? triggerName(incoming.trigger.type) : ''}</span>
            {parentAnchor && <span class="prototype-dock-parent-badge" aria-hidden="true">←</span>}
          </span>
        </button>
        <div class="prototype-dock-card-meta">
          <button
            type="button"
            class="prototype-dock-state-name"
            data-testid={'prototype-dock-select-state-' + state.id}
            data-dock-testid={'prototype-dock-state-' + state.id}
            aria-label={parentAnchor
              ? 'Return to parent state ' + state.name
              : 'Select state ' + state.name}
            title={parentAnchor ? 'Return to parent state' : 'Select state ' + state.name}
            onClick={() => parentAnchor
              ? onPathChange(safePath.length > 1 ? safePath[safePath.length - 2] : null)
              : onSelectState(state.id)}
          >{state.name}</button>
          <div class="prototype-dock-card-actions">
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
        </div>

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
          ref={restingPillRef}
          onClick={(event) => {
            // Preserve keyboard and assistive-technology activation.
            event.stopPropagation();
            requestDockExpansion();
          }}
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
  const contextMenuSubtree = contextMenuState
    ? getPrototypeStateSubtreeIds(scope, contextMenuState.id)
    : [];
  const contextMenuDescendants = contextMenuSubtree.slice(1);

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
        <div class={'prototype-dock-cards' + (visibleCardCount > 5 ? ' is-overflowing' : '')} role="list" aria-label="Prototype states"
          onWheel={(event) => {
            const element = event.currentTarget as HTMLDivElement;
            if (element.scrollWidth <= element.clientWidth) return;
            if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
              element.scrollLeft += event.deltaY;
              event.preventDefault();
            }
          }}>
          {parentState && renderCard(parentState, true)}
          {visibleStates.filter((state) => state.layer === 'base').map((state) => renderCard(state))}
          {visibleStates.some((state) => state.layer === 'base') && visibleStates.some((state) => state.layer === 'modifier') && (
            <span class="prototype-dock-state-group-divider" role="separator" aria-label="Reversible modifiers" />
          )}
          {visibleStates.filter((state) => state.layer === 'modifier').map((state) => renderCard(state))}
          {visibleStates.length === 0 && <span class="prototype-dock-empty">No child states yet</span>}
        </div>
        <div class="prototype-dock-actions">
          <button
            type="button"
            class="prototype-dock-map-button"
            data-testid="prototype-dock-map"
            aria-label="Open full-screen Prototype Map"
            title="Open full-screen Prototype Map"
            aria-expanded={flowGraphOpen}
            disabled={flowGraphOpen}
            onClick={onOpenGraph}
          >⌃</button>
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
          <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onCreateBranch(contextMenuState.id, 'click'); }}>Cabangkan</button>
          <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onDuplicateState(contextMenuState.id); }}>Duplikat</button>
          <button type="button" role="menuitem" disabled={scope.initialStateId === contextMenuState.id} onClick={() => { setContextStateId(null); onSetInitialState(contextMenuState.id); }}>Jadikan Initial State</button>
          {contextMenuHasLogic && <button type="button" role="menuitem" onClick={() => { setContextStateId(null); onOpenCustomLogic(contextMenuState.id); }}>Buka X-Ray Logic</button>}
          <button type="button" role="menuitem" disabled={states.length <= 1} onClick={() => { setContextStateId(null); onDeleteState(contextMenuState.id); }}>Hapus state</button>
          {contextMenuDescendants.length > 0 && (
            <button type="button" role="menuitem" disabled={contextMenuSubtree.length >= states.length}
              onClick={() => { setContextStateId(null); onDeleteBranch(contextMenuState.id); }}>
              Hapus cabang ({contextMenuSubtree.length})
            </button>
          )}
          <button type="button" role="menuitem" disabled={contextMenuState.parentStateId == null}
            onClick={() => { setContextStateId(null); onReparentState(contextMenuState.id, null); }}>
            Pindahkan ke Root
          </button>
          <label class="prototype-dock-reparent-label">
            Pindahkan ke…
            <select disabled={contextMenuState.id === scope.initialStateId}
              aria-label={'Pindahkan ' + contextMenuState.name + ' ke parent'} value=""
              onChange={(event) => {
                const parentId = event.currentTarget.value;
                if (parentId) onReparentState(contextMenuState.id, parentId);
                setContextStateId(null);
              }}>
              <option value="">Pilih parent</option>
              {states.filter((candidate) => candidate.id !== contextMenuState.id
                && !contextMenuDescendants.includes(candidate.id)
                && candidate.id !== contextMenuState.parentStateId)
                .map((candidate) => <option value={candidate.id}>{candidate.name}</option>)}
            </select>
          </label>
        </div>
      )}
    </>
  );
  return createPortal(expandedDock, portalTarget);
}