import { useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  type AnimationClip,
  type AnimationStateMachine,
} from '../../core/document/types';
import type { StateMachineRuntimeState } from '../../engines/animation';
import {
  computeStateGraphLayout,
  type StateGraphEdgeLayout,
  type StateGraphNodeLayout,
} from './stateMachineEditorModel';
import { StudioIcon } from './StudioIcon';

export type StateMachineSelection =
  | { readonly kind: 'state'; readonly stateId: string }
  | { readonly kind: 'transition'; readonly transitionId: string }
  | null;

export interface StateMachineGraphCanvasProps {
  machine: AnimationStateMachine;
  pageClips: readonly AnimationClip[];
  selection: StateMachineSelection;
  connectFromId: string | null;
  isLivePlaying: boolean;
  runtimeState: StateMachineRuntimeState | null;
  onSelect: (selection: StateMachineSelection) => void;
  onStartConnect: (fromId: string) => void;
  onCancelConnect: () => void;
  onCompleteConnect: (fromId: string, toId: string) => void;
  onAddState: () => void;
  onMoveState: (stateId: string, x: number, y: number, commit?: boolean) => void;
  onResetLayout?: () => void;
}

function summarizeTransitionConditions(
  machine: AnimationStateMachine,
  edge: StateGraphEdgeLayout,
): string {
  const tr = edge.transition;
  if (!tr) return '';
  if (tr.conditions.length === 0) {
    return tr.hasExitTime ? `Exit ${Math.round((tr.exitTimeNormalized ?? 1) * 100)}%` : 'Auto';
  }
  const first = tr.conditions[0];
  const param = machine.parameters.find((p) => p.id === first.parameterId);
  const name = param?.name ?? '?';
  let label = name;
  if (first.op === 'isTrue') label = `${name} = true`;
  else if (first.op === 'isFalse') label = `${name} = false`;
  else if (first.op === 'fired') label = `⚡ ${name}`;
  else {
    const sym: Record<string, string> = {
      eq: '=',
      neq: '≠',
      gt: '>',
      gte: '≥',
      lt: '<',
      lte: '≤',
    };
    label = `${name} ${sym[first.op] ?? first.op} ${first.value ?? 0}`;
  }
  if (tr.conditions.length > 1) {
    return `${label} +${tr.conditions.length - 1}`;
  }
  return label;
}

function getNodeDisplayName(machine: AnimationStateMachine, id: string): string {
  if (id === STATE_MACHINE_ANY_STATE_ID) return 'Any State';
  if (id === STATE_MACHINE_EXIT_STATE_ID) return 'Exit';
  return machine.states.find((s) => s.id === id)?.name ?? id;
}

export function StateMachineGraphCanvas({
  machine,
  pageClips,
  selection,
  connectFromId,
  isLivePlaying,
  runtimeState,
  onSelect,
  onStartConnect,
  onCancelConnect,
  onCompleteConnect,
  onAddState,
  onMoveState,
  onResetLayout,
}: StateMachineGraphCanvasProps) {
  const [draggingStateId, setDraggingStateId] = useState<string | null>(null);
  const clipById = new Map(pageClips.map((c) => [c.id, c]));
  const layout = computeStateGraphLayout(machine);

  const dragMovedRef = useRef(false);

  const activeTransition = runtimeState?.activeTransition ?? null;
  const activeStateId = runtimeState?.activeStateId ?? null;

  const isTargetable = (node: StateGraphNodeLayout): boolean => {
    if (!connectFromId) return false;
    if (node.kind === 'entry' || node.kind === 'any') return false;
    if (connectFromId === STATE_MACHINE_ANY_STATE_ID && node.kind === 'exit' && machine.parameters.length === 0) {
      return false;
    }
    return true;
  };

  const handleStatePointerDown = (
    event: JSX.TargetedPointerEvent<HTMLDivElement>,
    node: StateGraphNodeLayout,
  ) => {
    if (node.kind !== 'state' || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('button')) return;

    if (connectFromId) {
      event.stopPropagation();
      if (isTargetable(node)) {
        onCompleteConnect(connectFromId, node.id);
      }
      return;
    }

    event.stopPropagation();
    const startX = event.clientX;
    const startY = event.clientY;
    const origX = node.x;
    const origY = node.y;
    let moved = false;
    let lastX = origX;
    let lastY = origY;
    dragMovedRef.current = false;

    const handleMove = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      if (!moved) {
        moved = true;
        dragMovedRef.current = true;
        setDraggingStateId(node.id);
      }
      lastX = Math.max(16, Math.round(origX + dx));
      lastY = Math.max(16, Math.round(origY + dy));
      onMoveState(node.id, lastX, lastY, false);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (moved) {
        setDraggingStateId(null);
        onMoveState(node.id, lastX, lastY, true);
      } else {
        onSelect({ kind: 'state', stateId: node.id });
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleCanvasBackgroundClick = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    if (connectFromId) {
      onCancelConnect();
    } else {
      onSelect(null);
    }
  };

  const selectedStateId = selection?.kind === 'state' ? selection.stateId : null;
  const selectedTransitionId = selection?.kind === 'transition' ? selection.transitionId : null;

  return (
    <div class="sm-graph-pane" data-testid="sm-graph-pane">
      <div class="sm-graph-toolbar">
        <div class="sm-graph-toolbar-left">
          <button
            type="button"
            class="mt-btn"
            data-testid="sm-add-state-btn"
            onClick={onAddState}
            title="Add a new animation state node"
          >
            + State
          </button>
          {onResetLayout && (
            <button
              type="button"
              class="mt-btn"
              data-testid="sm-auto-layout-btn"
              onClick={onResetLayout}
              title="Reset state node positions to automatic grid layout"
            >
              Auto Layout
            </button>
          )}
          {selectedStateId && !connectFromId && (
            <button
              type="button"
              class="mt-btn"
              data-testid="sm-connect-selected-btn"
              onClick={() => onStartConnect(selectedStateId)}
              title="Create a transition from the selected state"
            >
              Connect →
            </button>
          )}
          {connectFromId && (
            <div class="sm-connect-banner" role="status" data-testid="sm-connect-banner">
              <span>
                Connect from <strong>{getNodeDisplayName(machine, connectFromId)}</strong> — click a target State or Exit
              </span>
              <button
                type="button"
                class="mt-btn sm-btn-compact"
                data-testid="sm-cancel-connect-btn"
                onClick={onCancelConnect}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
        <div class="sm-graph-toolbar-right">
          {runtimeState && (
            <span
              class={`sm-live-indicator${isLivePlaying ? ' is-playing' : ''}${runtimeState.exited ? ' is-exited' : ''}`}
              data-testid="sm-live-status"
            >
              <span class="sm-live-dot" aria-hidden="true" />
              {runtimeState.exited
                ? 'Exited'
                : activeTransition
                  ? `${getNodeDisplayName(machine, activeTransition.fromStateId)} → ${getNodeDisplayName(machine, activeTransition.toStateId)} (${Math.round(
                      Math.min(1, activeTransition.durationMs > 0 ? activeTransition.elapsedMs / activeTransition.durationMs : 1) * 100,
                    )}%)`
                  : getNodeDisplayName(machine, activeStateId ?? machine.defaultStateId)}
            </span>
          )}
        </div>
      </div>

      <div
        class={`sm-graph-scroll${connectFromId ? ' is-connecting' : ''}`}
        onClick={handleCanvasBackgroundClick}
      >
        <div
          class="sm-graph-stage"
          style={{ width: `${layout.width}px`, height: `${layout.height}px` }}
          onClick={handleCanvasBackgroundClick}
        >
          <svg
            class="sm-graph-edges"
            width={layout.width}
            height={layout.height}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            aria-hidden="true"
          >
            <defs>
              <marker
                id="sm-arrow-default"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="currentColor" />
              </marker>
              <marker
                id="sm-arrow-selected"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6.5"
                markerHeight="6.5"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#38bdf8" />
              </marker>
              <marker
                id="sm-arrow-live"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="#f59e0b" />
              </marker>
            </defs>

            {layout.edges.map((edge) => {
              const isSelected = edge.kind === 'transition' && edge.id === selectedTransitionId;
              const isLiveActive =
                edge.kind === 'transition' &&
                activeTransition !== null &&
                activeTransition.transitionId === edge.id;
              const markerId = isLiveActive
                ? 'url(#sm-arrow-live)'
                : isSelected
                  ? 'url(#sm-arrow-selected)'
                  : 'url(#sm-arrow-default)';

              return (
                <g
                  key={edge.id}
                  class={`sm-edge-group${edge.kind === 'entry' ? ' is-entry' : ''}${isSelected ? ' is-selected' : ''}${isLiveActive ? ' is-live-active' : ''}`}
                >
                  {edge.kind === 'transition' && (
                    <path
                      d={edge.pathD}
                      class="sm-edge-hit"
                      onClick={(event) => {
                        event.stopPropagation();
                        onSelect({ kind: 'transition', transitionId: edge.id });
                      }}
                    />
                  )}
                  <path
                    d={edge.pathD}
                    class="sm-edge-stroke"
                    markerEnd={markerId}
                  />
                </g>
              );
            })}
          </svg>

          {/* Accessible clickable condition badges positioned at curve midpoints */}
          {layout.edges
            .filter((e) => e.kind === 'transition' && e.transition)
            .map((edge) => {
              const isSelected = edge.id === selectedTransitionId;
              const isLiveActive =
                activeTransition !== null && activeTransition.transitionId === edge.id;
              const fromLabel = getNodeDisplayName(machine, edge.fromId);
              const toLabel = getNodeDisplayName(machine, edge.toId);
              const summary = summarizeTransitionConditions(machine, edge);
              return (
                <button
                  key={`badge-${edge.id}`}
                  type="button"
                  class={`sm-edge-badge${isSelected ? ' is-selected' : ''}${isLiveActive ? ' is-live-active' : ''}`}
                  data-testid={`sm-edge-${edge.id}`}
                  style={{ left: `${edge.labelX}px`, top: `${edge.labelY}px` }}
                  aria-label={`Transition from ${fromLabel} to ${toLabel}: ${summary}`}
                  aria-pressed={isSelected}
                  onClick={(event) => {
                    event.stopPropagation();
                    onSelect({ kind: 'transition', transitionId: edge.id });
                  }}
                >
                  {summary}
                </button>
              );
            })}

          {/* Graph Nodes */}
          {layout.nodes.map((node) => {
            const targetable = isTargetable(node);

            if (node.kind === 'entry') {
              return (
                <div
                  key={node.id}
                  class="sm-node sm-node-special sm-node-entry"
                  data-testid="sm-node-entry"
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                >
                  <span class="sm-node-special-label">Entry</span>
                </div>
              );
            }

            if (node.kind === 'any') {
              const isConnectSource = connectFromId === STATE_MACHINE_ANY_STATE_ID;
              return (
                <div
                  key={node.id}
                  class={`sm-node sm-node-special sm-node-any${isConnectSource ? ' is-connect-source' : ''}`}
                  data-testid="sm-node-any"
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                >
                  <span class="sm-node-special-label">Any State</span>
                  <button
                    type="button"
                    class="sm-node-connect-btn"
                    data-testid="sm-connect-from-any"
                    aria-label="Connect transition from Any State"
                    title={
                      machine.parameters.length === 0
                        ? 'Add a parameter first to create an Any State transition'
                        : 'Create transition from Any State'
                    }
                    disabled={machine.parameters.length === 0}
                    onClick={(event) => {
                      event.stopPropagation();
                      onStartConnect(STATE_MACHINE_ANY_STATE_ID);
                    }}
                  >
                    →
                  </button>
                </div>
              );
            }

            if (node.kind === 'exit') {
              const isLiveExited = Boolean(runtimeState?.exited);
              return (
                <button
                  key={node.id}
                  type="button"
                  class={`sm-node sm-node-special sm-node-exit${targetable ? ' is-connect-target' : ''}${isLiveExited ? ' is-live-active' : ''}`}
                  data-testid="sm-node-exit"
                  disabled={!targetable}
                  aria-label={targetable ? 'Connect transition to Exit' : 'Exit terminal state'}
                  style={{
                    left: `${node.x}px`,
                    top: `${node.y}px`,
                    width: `${node.width}px`,
                    height: `${node.height}px`,
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (connectFromId && targetable) {
                      onCompleteConnect(connectFromId, STATE_MACHINE_EXIT_STATE_ID);
                    }
                  }}
                >
                  <span class="sm-node-special-label">Exit</span>
                </button>
              );
            }

            // Regular Animation State Node
            const state = node.state!;
            const isSelected = selectedStateId === state.id;
            const isDragging = draggingStateId === state.id;
            const isConnectSource = connectFromId === state.id;
            const isCurrentActive =
              !runtimeState?.exited &&
              ((!activeTransition && activeStateId === state.id) ||
                (activeTransition !== null && activeTransition.fromStateId === state.id));
            const isBlendTarget =
              !runtimeState?.exited &&
              activeTransition !== null &&
              activeTransition.toStateId === state.id;
            const boundClip = state.clipId ? clipById.get(state.clipId) : undefined;
            const blendClips = state.blend1D?.entries
              .map((entry) => clipById.get(entry.clipId))
              .filter((clip): clip is AnimationClip => Boolean(clip)) ?? [];
            const clipDuration = boundClip?.durationMs ??
              blendClips.reduce((duration, clip) => Math.max(duration, clip.durationMs), 0);
            const blendParameter = state.blend1D
              ? machine.parameters.find((parameter) => parameter.id === state.blend1D?.parameterId)
              : undefined;
            const stateClipLabel = state.blend1D
              ? `1D Blend · ${blendParameter?.name ?? 'Number'} · ${state.blend1D.entries.length} clips`
              : boundClip?.name ?? 'Rest Pose';
            const liveProgressPct =
              isCurrentActive && runtimeState && clipDuration > 0
                ? Math.min(100, Math.max(0, ((runtimeState.activeStateTimeMs % clipDuration) / clipDuration) * 100))
                : isBlendTarget && activeTransition && activeTransition.durationMs > 0
                  ? Math.min(100, Math.max(0, (activeTransition.elapsedMs / activeTransition.durationMs) * 100))
                  : 0;

            return (
              <div
                key={node.id}
                class={`sm-node sm-node-state${isSelected ? ' is-selected' : ''}${node.isDefault ? ' is-default' : ''}${isDragging ? ' is-dragging' : ''}${isConnectSource ? ' is-connect-source' : ''}${targetable ? ' is-connect-target' : ''}${isCurrentActive && isLivePlaying ? ' is-live-active' : ''}${isCurrentActive && !isLivePlaying ? ' is-runtime-current' : ''}${isBlendTarget ? ' is-live-blend-target' : ''}`}
                data-testid={`sm-node-state-${state.id}`}
                style={{
                  left: `${node.x}px`,
                  top: `${node.y}px`,
                  width: `${node.width}px`,
                  height: `${node.height}px`,
                }}
                onPointerDown={(event) => handleStatePointerDown(event, node)}
              >
                <div class="sm-node-state-top">
                  <button
                    type="button"
                    class="sm-node-state-select-btn"
                    aria-label={`Select state ${state.name}${node.isDefault ? ' (default)' : ''}`}
                    aria-pressed={isSelected}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (dragMovedRef.current) return;
                      if (connectFromId && targetable) {
                        onCompleteConnect(connectFromId, state.id);
                      } else {
                        onSelect({ kind: 'state', stateId: state.id });
                      }
                    }}
                  >
                    <span class="sm-node-state-title">{state.name}</span>
                  </button>
                  {node.isDefault && (
                    <span class="sm-node-default-tag" title="Default entry state">
                      DEF
                    </span>
                  )}
                  <button
                    type="button"
                    class="sm-node-connect-btn"
                    data-testid={`sm-connect-from-${state.id}`}
                    aria-label={`Connect transition from ${state.name}`}
                    title={`Create transition from ${state.name}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      onStartConnect(state.id);
                    }}
                  >
                    →
                  </button>
                </div>
                <div class="sm-node-state-meta">
                  <StudioIcon name="motion" />
                  <span class="sm-node-state-clip">
                    {stateClipLabel}
                  </span>
                  {state.speed !== 1 && (
                    <span class="sm-node-state-speed">{state.speed}×</span>
                  )}
                </div>
                {(isCurrentActive || isBlendTarget) && isLivePlaying && (
                  <div class="sm-node-progress-track" aria-hidden="true">
                    <div
                      class="sm-node-progress-fill"
                      style={{ width: `${liveProgressPct.toFixed(1)}%` }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
