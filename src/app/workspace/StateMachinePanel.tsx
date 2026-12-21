import { useEffect, useLayoutEffect, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type { AnimationClip, RigDefinition, StateMachineParameter } from '../../core/document/types';
import type { BoneTimelineModeSwitcherProps } from './BoneAnimationTimeline';
import {
  addParameterToMachine,
  addStateToMachine,
  addTransitionToMachine,
  removeParameterFromMachine,
  removeStateFromMachine,
  removeTransitionFromMachine,
  resolveStateMachineEditorClip,
  updateParameterInMachine,
  updateStateInMachine,
} from './stateMachineEditorModel';
import {
  StateMachineGraphCanvas,
  type StateMachineSelection,
} from './StateMachineGraphCanvas';
import { StateMachineInspector } from './StateMachineInspector';
import { StudioIcon } from './StudioIcon';
import type { StateMachinePlaybackController } from './useStateMachinePlayback';

export interface StateMachinePanelProps {
  workspaceScope: 'main' | 'component';
  pageClips: readonly AnimationClip[];
  rigs?: readonly RigDefinition[];
  controller: StateMachinePlaybackController;
  modeSwitcher?: BoneTimelineModeSwitcherProps;
  onBeforeStartLivePlay?: () => void;
  onFocusStudio?: () => void;
  onClose?: () => void;
}

export function StateMachinePanel({
  workspaceScope,
  pageClips,
  rigs = [],
  controller,
  modeSwitcher,
  onBeforeStartLivePlay,
  onFocusStudio,
  onClose,
}: StateMachinePanelProps) {
  const {
    scopeMachines,
    activeMachine,
    isLivePlaying,
    runtimeState,
    recentEvents,
    recoveryWarnings,
    selectMachine,
    createMachine,
    updateMachine,
    deleteActiveMachine,
    toggleLivePlay,
    resetLiveRuntime,
    setLiveParameter,
    fireLiveTrigger,
    facialAnimationInputsByRigId,
    setFacialAnimationInput,
    canRecordFacialKeyframe,
    recordFacialKeyframe,
    updateAnimationClip,
  } = controller;

  const [selection, setSelection] = useState<StateMachineSelection>(null);
  const [connectFromId, setConnectFromId] = useState<string | null>(null);

  // Clear stale selection/connect state before a newly active machine is
  // painted as interactive. A passive effect can race with immediate clicks
  // after hydration or reload and erase the user's fresh selection.
  useLayoutEffect(() => {
    setSelection(null);
    setConnectFromId(null);
  }, [activeMachine?.id]);

  // Escape cancels connect mode
  useEffect(() => {
    if (!connectFromId) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setConnectFromId(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [connectFromId]);

  const handleToggleLivePlay = () => {
    if (!isLivePlaying) {
      onBeforeStartLivePlay?.();
    }
    toggleLivePlay();
  };

  const handleAddParameter = (type: StateMachineParameter['type']) => {
    if (!activeMachine) return;
    const res = addParameterToMachine(activeMachine, type);
    if (!res) return;
    updateMachine(res.machine, `Add ${type} parameter "${res.createdParameter.name}"`);
  };

  const handleAddState = () => {
    if (!activeMachine) return;
    const res = addStateToMachine(activeMachine, pageClips[0]?.id ?? null);
    if (!res) return;
    updateMachine(res.machine, `Add state "${res.createdState.name}"`);
    setSelection({ kind: 'state', stateId: res.createdState.id });
  };

  const handleCompleteConnect = (fromId: string, toId: string) => {
    if (!activeMachine) return;
    const res = addTransitionToMachine(activeMachine, fromId, toId);
    setConnectFromId(null);
    if (!res) return;
    updateMachine(res.machine, 'Create state transition');
    setSelection({ kind: 'transition', transitionId: res.createdTransition.id });
  };

  const handleMoveState = (stateId: string, x: number, y: number, commit?: boolean) => {
    if (!activeMachine) return;
    const next = updateStateInMachine(activeMachine, stateId, {
      editorPosition: { x, y },
    });
    updateMachine(
      next,
      'Move state node',
      commit ? undefined : `sm-drag-state:${activeMachine.id}:${stateId}`,
    );
  };

  const handleResetLayout = () => {
    if (!activeMachine) return;
    const hasCustomPos = activeMachine.states.some((s) => s.editorPosition !== undefined);
    if (!hasCustomPos) return;
    const next = {
      ...activeMachine,
      states: activeMachine.states.map(({ editorPosition: _discard, ...rest }) => rest),
    };
    updateMachine(next, 'Auto-layout State Machine graph');
  };

  const handlePanelKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'SELECT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable)
    ) {
      return;
    }
    if (event.key === 'Escape') {
      if (connectFromId) {
        event.preventDefault();
        setConnectFromId(null);
      } else if (selection) {
        event.preventDefault();
        setSelection(null);
      }
      return;
    }
    if (event.key === ' ' && activeMachine) {
      event.preventDefault();
      handleToggleLivePlay();
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && activeMachine && selection) {
      if (selection.kind === 'transition') {
        event.preventDefault();
        const next = removeTransitionFromMachine(activeMachine, selection.transitionId);
        updateMachine(next, 'Delete state transition');
        setSelection(null);
      } else if (selection.kind === 'state' && activeMachine.states.length > 1) {
        event.preventDefault();
        const next = removeStateFromMachine(activeMachine, selection.stateId);
        if (next) {
          updateMachine(next, 'Delete state node');
          setSelection(null);
        }
      }
    }
  };

  // The authoring inspector must remain usable before the playback runtime is
  // initialized (for example immediately after reopening a saved Component).
  // A matching live state wins; otherwise resolve the machine's default state.
  const runtimeActiveStateId = runtimeState && runtimeState.machineId === activeMachine?.id
    ? runtimeState.activeStateId
    : null
    ? runtimeState.activeStateId
    : null;
  const activeFacialClip = resolveStateMachineEditorClip(
    activeMachine,
    runtimeActiveStateId,
    pageClips,
  );
  const scopeBadgeLabel = workspaceScope === 'component' ? 'COMP SM' : 'PAGE SM';

  const renderModeSwitcher = () => {
    if (!modeSwitcher) return null;
    return (
      <div class="mt-mode-switch" role="tablist" aria-label="Timeline mode">
        {!modeSwitcher.hideMotionTab && (
          <button
            type="button"
            role="tab"
            aria-selected={modeSwitcher.activeMode === 'motion'}
            class={`mt-mode-tab${modeSwitcher.activeMode === 'motion' ? ' is-active' : ''}`}
            data-testid="timeline-tab-motion"
            onClick={() => modeSwitcher.onChangeMode('motion')}
          >
            Motion
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={modeSwitcher.activeMode === 'bones'}
          class={`mt-mode-tab${modeSwitcher.activeMode === 'bones' ? ' is-active' : ''}`}
          data-testid="timeline-tab-bones"
          onClick={() => modeSwitcher.onChangeMode('bones')}
        >
          Bones{modeSwitcher.rigCount > 0 ? ` (${modeSwitcher.rigCount})` : ''}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={modeSwitcher.activeMode === 'state-machine'}
          class={`mt-mode-tab${modeSwitcher.activeMode === 'state-machine' ? ' is-active' : ''}`}
          data-testid="timeline-tab-state-machine"
          onClick={() => modeSwitcher.onChangeMode('state-machine')}
        >
          State Machine{modeSwitcher.stateMachineCount ? ` (${modeSwitcher.stateMachineCount})` : ''}
        </button>
      </div>
    );
  };

  return (
    <div
      class="sm-panel"
      data-testid="state-machine-panel"
      data-scope={workspaceScope}
      tabIndex={-1}
      onKeyDown={handlePanelKeyDown}
      onPointerDown={() => onFocusStudio?.()}
      onFocus={() => onFocusStudio?.()}
    >
      <header class="sm-header">
        <div class="sm-header-group">
          {renderModeSwitcher()}
          <span class="sm-scope-badge" title={workspaceScope === 'component' ? 'Component State Machine' : 'Page State Machine'}>
            {scopeBadgeLabel}
          </span>

          {scopeMachines.length > 0 && (
            <select
              class="mt-select sm-machine-select"
              aria-label="Active state machine"
              data-testid="sm-machine-select"
              value={activeMachine?.id ?? ''}
              onChange={(e) => selectMachine(e.currentTarget.value)}
            >
              {scopeMachines.map((sm) => (
                <option key={sm.id} value={sm.id}>
                  {sm.name} ({sm.states.length})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            class="mt-btn"
            data-testid="sm-new-machine-btn"
            onClick={() => createMachine()}
            title="Create a new Animation State Machine for this scope"
          >
            + New
          </button>

          {activeMachine && (
            <button
              type="button"
              class="mt-btn sm-btn-danger"
              data-testid="sm-delete-machine-btn"
              onClick={deleteActiveMachine}
              title={`Delete state machine "${activeMachine.name}"`}
            >
              Delete
            </button>
          )}
        </div>

        <div class="sm-header-group">
          {activeMachine && (
            <>
              <button
                type="button"
                class={`mt-btn sm-play-btn${isLivePlaying ? ' is-playing' : ''}`}
                data-testid="sm-live-play-btn"
                aria-pressed={isLivePlaying}
                onClick={handleToggleLivePlay}
                title={isLivePlaying ? 'Stop live state machine preview' : 'Play state machine live on stage'}
              >
                <StudioIcon name={isLivePlaying ? 'stop' : 'play'} />
                <span>{isLivePlaying ? 'Stop' : 'Play Live'}</span>
              </button>

              <button
                type="button"
                class="mt-btn"
                data-testid="sm-reset-btn"
                onClick={resetLiveRuntime}
                title="Reset state machine runtime to default state and parameters"
              >
                <StudioIcon name="rigReset" />
                <span>Reset</span>
              </button>
            </>
          )}

          {onClose && (
            <button
              type="button"
              class="mt-icon-btn"
              aria-label="Close Animation Studio"
              title="Close"
              onClick={onClose}
            >
              <StudioIcon name="close" />
            </button>
          )}
        </div>
      </header>

      {recoveryWarnings.length > 0 && (
        <div class="sm-warning-strip" role="status" data-testid="sm-recovery-warning">
          Recovery: {recoveryWarnings[0].message}
        </div>
      )}

      {!activeMachine ? (
        <div class="sm-empty-state" data-testid="sm-empty-state">
          <div class="sm-empty-icon">
            <StudioIcon name="logicNodes" />
          </div>
          <h3 class="sm-empty-title">Native Animation State Machine</h3>
          <p class="sm-empty-copy">
            Connect Animation Clips and Bone Rigs into deterministic interactive states driven by Boolean, Number, and Trigger parameters with real-time cross-fade blending.
          </p>
          <button
            type="button"
            class="animation-primary-btn is-compact"
            data-testid="sm-create-first-btn"
            onClick={() => createMachine()}
          >
            <StudioIcon name="plus" />
            <span>Create State Machine</span>
          </button>
        </div>
      ) : (
        <div class="sm-body">
          {/* Left Pane: Parameters & Live Input Tester */}
          <aside class="sm-params-pane" aria-label="State Machine Parameters" data-testid="sm-params-pane">
            <div class="sm-pane-header">
              <span class="sm-pane-title">
                Params{isLivePlaying ? ' · Live' : ''}
              </span>
              <div class="sm-param-add-group">
                <button
                  type="button"
                  class="mt-btn sm-btn-compact"
                  data-testid="sm-add-bool-btn"
                  aria-label="Add Boolean parameter"
                  onClick={() => handleAddParameter('boolean')}
                  title="Add Boolean parameter"
                >
                  +B
                </button>
                <button
                  type="button"
                  class="mt-btn sm-btn-compact"
                  data-testid="sm-add-num-btn"
                  aria-label="Add Number parameter"
                  onClick={() => handleAddParameter('number')}
                  title="Add Number parameter"
                >
                  +N
                </button>
                <button
                  type="button"
                  class="mt-btn sm-btn-compact"
                  data-testid="sm-add-trig-btn"
                  aria-label="Add Trigger parameter"
                  onClick={() => handleAddParameter('trigger')}
                  title="Add Trigger parameter"
                >
                  +T
                </button>
              </div>
            </div>

            <div class="sm-params-list">
              {activeMachine.parameters.length === 0 ? (
                <p class="sm-empty-hint">
                  Add a Boolean, Number, or Trigger parameter to drive state transitions.
                </p>
              ) : (
                activeMachine.parameters.map((param) => {
                  const liveVal = runtimeState?.parameters[param.id];

                  if (param.type === 'boolean') {
                    const checked = isLivePlaying
                      ? Boolean(liveVal ?? param.defaultValue)
                      : param.defaultValue;
                    return (
                      <div key={param.id} class="sm-param-row" data-testid={`sm-param-${param.id}`}>
                        <span class="sm-param-type-tag is-bool" title="Boolean">B</span>
                        <input
                          type="text"
                          class="sm-param-name-input"
                          aria-label={`Parameter ${param.name} name`}
                          value={param.name}
                          onChange={(e) => {
                            const next = updateParameterInMachine(activeMachine, param.id, {
                              name: e.currentTarget.value,
                            });
                            updateMachine(next, `Rename parameter "${param.name}"`);
                          }}
                        />
                        <label class="sm-param-bool-toggle" title={isLivePlaying ? 'Toggle live value' : 'Default value'}>
                          <input
                            type="checkbox"
                            aria-label={`${param.name} ${isLivePlaying ? 'live' : 'default'} value`}
                            data-testid={`sm-param-input-${param.id}`}
                            checked={checked}
                            onChange={(e) => {
                              const val = e.currentTarget.checked;
                              if (isLivePlaying) {
                                setLiveParameter(param.id, val);
                              } else {
                                const next = updateParameterInMachine(activeMachine, param.id, {
                                  defaultValue: val,
                                });
                                updateMachine(next, `Update default for "${param.name}"`);
                                setLiveParameter(param.id, val);
                              }
                            }}
                          />
                          <span>{checked ? 'ON' : 'OFF'}</span>
                        </label>
                        <button
                          type="button"
                          class="sm-icon-btn"
                          aria-label={`Delete parameter ${param.name}`}
                          onClick={() => {
                            const next = removeParameterFromMachine(activeMachine, param.id);
                            updateMachine(next, `Delete parameter "${param.name}"`);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  }

                  if (param.type === 'number') {
                    const numVal = isLivePlaying
                      ? (typeof liveVal === 'number' ? liveVal : param.defaultValue)
                      : param.defaultValue;
                    return (
                      <div key={param.id} class="sm-param-row" data-testid={`sm-param-${param.id}`}>
                        <span class="sm-param-type-tag is-num" title="Number">N</span>
                        <input
                          type="text"
                          class="sm-param-name-input"
                          aria-label={`Parameter ${param.name} name`}
                          value={param.name}
                          onChange={(e) => {
                            const next = updateParameterInMachine(activeMachine, param.id, {
                              name: e.currentTarget.value,
                            });
                            updateMachine(next, `Rename parameter "${param.name}"`);
                          }}
                        />
                        <input
                          type="number"
                          class="sm-input sm-input-num sm-param-num-input"
                          aria-label={`${param.name} ${isLivePlaying ? 'live' : 'default'} value`}
                          data-testid={`sm-param-input-${param.id}`}
                          value={numVal}
                          min={param.min}
                          max={param.max}
                          onChange={(e) => {
                            const parsed = Number.parseFloat(e.currentTarget.value);
                            if (!Number.isFinite(parsed)) return;
                            if (isLivePlaying) {
                              setLiveParameter(param.id, parsed);
                            } else {
                              const next = updateParameterInMachine(activeMachine, param.id, {
                                defaultValue: parsed,
                              });
                              updateMachine(next, `Update default for "${param.name}"`);
                              setLiveParameter(param.id, parsed);
                            }
                          }}
                        />
                        <button
                          type="button"
                          class="sm-icon-btn"
                          aria-label={`Delete parameter ${param.name}`}
                          onClick={() => {
                            const next = removeParameterFromMachine(activeMachine, param.id);
                            updateMachine(next, `Delete parameter "${param.name}"`);
                          }}
                        >
                          ×
                        </button>
                      </div>
                    );
                  }

                  // Trigger parameter
                  return (
                    <div key={param.id} class="sm-param-row" data-testid={`sm-param-${param.id}`}>
                      <span class="sm-param-type-tag is-trig" title="Trigger">T</span>
                      <input
                        type="text"
                        class="sm-param-name-input"
                        aria-label={`Parameter ${param.name} name`}
                        value={param.name}
                        onChange={(e) => {
                          const next = updateParameterInMachine(activeMachine, param.id, {
                            name: e.currentTarget.value,
                          });
                          updateMachine(next, `Rename parameter "${param.name}"`);
                        }}
                      />
                      <button
                        type="button"
                        class="mt-btn sm-btn-compact sm-trigger-fire-btn"
                        data-testid={`sm-param-fire-${param.id}`}
                        aria-label={`Fire trigger ${param.name}`}
                        onClick={() => fireLiveTrigger(param.id)}
                      >
                        Fire
                      </button>
                      <button
                        type="button"
                        class="sm-icon-btn"
                        aria-label={`Delete parameter ${param.name}`}
                        onClick={() => {
                          const next = removeParameterFromMachine(activeMachine, param.id);
                          updateMachine(next, `Delete parameter "${param.name}"`);
                        }}
                      >
                        ×
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>

          {/* Center Pane: Interactive State Graph */}
          <StateMachineGraphCanvas
            machine={activeMachine}
            pageClips={pageClips}
            selection={selection}
            connectFromId={connectFromId}
            isLivePlaying={isLivePlaying}
            runtimeState={runtimeState}
            onSelect={setSelection}
            onStartConnect={setConnectFromId}
            onCancelConnect={() => setConnectFromId(null)}
            onCompleteConnect={handleCompleteConnect}
            onAddState={handleAddState}
            onMoveState={handleMoveState}
            onResetLayout={handleResetLayout}
          />

          {/* Right Pane: Selection Inspector */}
          <StateMachineInspector
            machine={activeMachine}
            pageClips={pageClips}
            rigs={rigs}
            selection={selection}
            recentEvents={recentEvents}
            isLivePlaying={isLivePlaying}
            facialAnimationInputsByRigId={facialAnimationInputsByRigId}
            onUpdateFacialAnimationInput={setFacialAnimationInput}
            canRecordFacialKeyframe={canRecordFacialKeyframe}
            onRecordFacialKeyframe={recordFacialKeyframe}
            activeClip={activeFacialClip}
            currentTimeMs={runtimeState?.activeStateTimeMs ?? 0}
            onUpdateClip={updateAnimationClip}
            onUpdateMachine={updateMachine}
            onSelect={setSelection}
            onStartConnect={setConnectFromId}
          />
        </div>
      )}
    </div>
  );
}
