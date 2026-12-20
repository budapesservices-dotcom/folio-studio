import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  type AnimationClip,
  type AnimationEasing,
  type AnimationStateMachine,
  type StateConditionOperator,
  type StateExitBehavior,
  type StatePlaybackMode,
  type StateBlendMode,
  type StateTransitionCondition,
  type StateMachineIkConstraint,
  type StateMachineAimConstraint,
  type StateMachineFollowConstraint,
  type StateMachineParameter,
  type StateMachineLayerConfig,
  type StateMachineCharacterPhysicsConfig,
  type StateMachineCharacterPhysicsKeyBindings,
  type RigDefinition,
  type StateTransitionInterruptionPolicy,
} from '../../core/document/types';
import type { StateMachineStepEvent, FacialAnimationInput, FacialAnimationInputsByRigId } from '../../engines/animation';
import { resolvePreferredCharacterAimBone } from '../../engines/rig';
import { NumericTextInput } from './NumericTextInput';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
} from '../../engines/physics';
import {
  addIkConstraintToMachine,
  addAimConstraintToMachine,
  addFollowConstraintToMachine,
  createDefaultConditionForParameter,
  getAllowedOperatorsForParameter,
  isOperatorValidForParameter,
  removeStateFromMachine,
  removeTransitionFromMachine,
  updateMachineMeta,
  updateStateInMachine,
  updateIkConstraintInMachine,
  removeIkConstraintFromMachine,
  updateAimConstraintInMachine,
  removeAimConstraintFromMachine,
  updateFollowConstraintInMachine,
  removeFollowConstraintFromMachine,
  updateTransitionInMachine,
} from './stateMachineEditorModel';
import { StateMachineBlendInspector } from './StateMachineBlendInspector';
import { StateMachineInputInspector } from './StateMachineInputInspector';
import { StateMachineFacialPreviewControls } from './StateMachineFacialPreviewControls';
import type { StateMachineSelection } from './StateMachineGraphCanvas';

export interface StateMachineInspectorProps {
  machine: AnimationStateMachine;
  pageClips: readonly AnimationClip[];
  rigs: readonly RigDefinition[];
  selection: StateMachineSelection;
  recentEvents: readonly StateMachineStepEvent[];
  isLivePlaying?: boolean;
  facialAnimationInputsByRigId?: FacialAnimationInputsByRigId;
  onUpdateFacialAnimationInput?: (rigId: string, input: FacialAnimationInput) => void;
  canRecordFacialKeyframe?: boolean;
  onRecordFacialKeyframe?: (rigId: string) => boolean;
  activeClip?: AnimationClip | null;
  currentTimeMs?: number;
  onUpdateClip?: (clip: AnimationClip, description: string) => boolean;
  onUpdateMachine: (
    nextMachine: AnimationStateMachine,
    description?: string,
    coalesceKey?: string,
  ) => void;
  onSelect: (selection: StateMachineSelection) => void;
  onStartConnect: (fromId: string) => void;
}

const OPERATOR_LABELS: Record<StateConditionOperator, string> = {
  isTrue: 'is true',
  isFalse: 'is false',
  eq: '=',
  neq: '≠',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  fired: 'fired',
};

const EASING_OPTIONS: readonly { value: 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out'; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease-in', label: 'Ease In' },
  { value: 'ease-out', label: 'Ease Out' },
  { value: 'ease-in-out', label: 'Ease In-Out' },
];

const PLAYBACK_MODE_OPTIONS: readonly { value: StatePlaybackMode; label: string }[] = [
  { value: 'clip-default', label: 'Clip Default' },
  { value: 'loop', label: 'Loop' },
  { value: 'once', label: 'Play Once' },
  { value: 'hold', label: 'Hold End' },
];

function resolveRigLeafBone(rig: RigDefinition | undefined): RigDefinition['bones'][number] | undefined {
  if (!rig?.bones.length) return undefined;
  const parentIds = new Set(rig.bones.map((bone) => bone.parentBoneId).filter((id): id is string => Boolean(id)));
  return [...rig.bones].reverse().find((bone) => !parentIds.has(bone.id)) ?? rig.bones[rig.bones.length - 1];
}

function resolveRigAimBone(rig: RigDefinition | undefined): RigDefinition['bones'][number] | undefined {
  if (!rig?.bones.length) return undefined;
  const semanticBone = resolvePreferredCharacterAimBone(rig);
  if (semanticBone) return semanticBone;
  const leaf = resolveRigLeafBone(rig);
  if (leaf && (leaf.joint.type === 'hinge' || leaf.joint.type === 'free')) return leaf;
  return [...rig.bones].reverse().find((bone) => bone.joint.type === 'hinge' || bone.joint.type === 'free');
}

function resolveRigFollowBone(rig: RigDefinition | undefined): RigDefinition['bones'][number] | undefined {
  if (!rig?.bones.length) return undefined;
  const leaf = resolveRigLeafBone(rig);
  if (leaf && leaf.joint.type !== 'fixed') return leaf;
  return [...rig.bones].reverse().find((bone) => bone.joint.type !== 'fixed');
}

const INTERRUPTION_OPTIONS: readonly { value: StateTransitionInterruptionPolicy; label: string }[] = [
  { value: 'none', label: 'None (Wait)' },
  { value: 'source-only', label: 'Source State Only' },
  { value: 'destination-only', label: 'Destination Only' },
  { value: 'any', label: 'Any Transition' },
];

const EXIT_BEHAVIOR_OPTIONS: readonly { value: StateExitBehavior; label: string }[] = [
  { value: 'hold-last-pose', label: 'Hold Last Pose' },
  { value: 'reset-to-rest', label: 'Reset to Rest Pose' },
  { value: 'restart-entry', label: 'Restart from Entry' },
];

const DEFAULT_CHARACTER_PHYSICS_SETTINGS: StateMachineCharacterPhysicsConfig = {
  enabled: true,
  ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
  body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
  keyBindings: { ...DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS },
};

type CharacterPhysicsConfigPatch =
  Partial<Omit<StateMachineCharacterPhysicsConfig, 'enabled' | 'body' | 'keyBindings'>> & {
    body?: Partial<StateMachineCharacterPhysicsConfig['body']>;
    keyBindings?: Partial<StateMachineCharacterPhysicsKeyBindings>;
  };

function isCharacterPhysicsController(machine: AnimationStateMachine): boolean {
  const parameterNames = new Set(machine.parameters.map((parameter) => parameter.name));
  const hasControllerContract = ['moveSpeed', 'facing', 'grounded', 'isCrouching']
    .every((name) => parameterNames.has(name));
  return machine.name.startsWith('Character Controller') || hasControllerContract;
}

function formatNodeName(machine: AnimationStateMachine, id: string): string {
  if (id === STATE_MACHINE_ANY_STATE_ID) return 'Any State';
  if (id === STATE_MACHINE_EXIT_STATE_ID) return 'Exit';
  return machine.states.find((s) => s.id === id)?.name ?? id;
}

export function StateMachineInspector({
  machine,
  pageClips,
  rigs,
  selection,
  recentEvents,
  isLivePlaying = false,
  facialAnimationInputsByRigId = {},
  onUpdateFacialAnimationInput,
  canRecordFacialKeyframe = false,
  onRecordFacialKeyframe,
  activeClip = null,
  currentTimeMs = 0,
  onUpdateClip,
  onUpdateMachine,
  onSelect,
  onStartConnect,
}: StateMachineInspectorProps) {
  const selectedState =
    selection?.kind === 'state'
      ? machine.states.find((s) => s.id === selection.stateId) ?? null
      : null;

  const selectedTransition =
    selection?.kind === 'transition'
      ? machine.transitions.find((t) => t.id === selection.transitionId) ?? null
      : null;

  if (selectedState) {
    const isDefault = machine.defaultStateId === selectedState.id;
    const canDelete = machine.states.length > 1;
    return (
      <aside class="sm-inspector-pane" aria-label="State Inspector" data-testid="sm-state-inspector">
        <div class="sm-pane-header">
          <span class="sm-pane-title">State</span>
          {isDefault && <span class="sm-node-default-tag">DEFAULT</span>}
        </div>
        <div class="sm-inspector-body">
          <label class="sm-field">
            <span class="sm-field-label">Name</span>
            <input
              type="text"
              class="sm-input"
              aria-label="State name"
              data-testid="sm-state-name-input"
              value={selectedState.name}
              onInput={(e) => {
                const next = updateStateInMachine(machine, selectedState.id, {
                  name: e.currentTarget.value,
                });
                onUpdateMachine(next, `Rename state "${selectedState.name}"`, `sm-state-name:${selectedState.id}`);
              }}
            />
          </label>

          <StateMachineBlendInspector
            machine={machine}
            state={selectedState}
            pageClips={pageClips}
            onUpdateMachine={onUpdateMachine}
          />

          <label class="sm-field">
            <span class="sm-field-label">Pose Blend</span>
            <select
              class="sm-select"
              aria-label="State pose blend mode"
              data-testid="sm-state-blend-mode-select"
              value={selectedState.blendMode ?? 'override'}
              onChange={(e) => {
                const next = updateStateInMachine(machine, selectedState.id, {
                  blendMode: e.currentTarget.value as StateBlendMode,
                });
                onUpdateMachine(next, `Update pose blend mode for "${selectedState.name}"`);
              }}
            >
              <option value="override">Override</option>
              <option value="additive">Additive</option>
            </select>
            <span class="sm-empty-hint">
              Additive layers numeric pose deltas on the base; fill and stroke stay unchanged.
            </span>
          </label>

          <div class="sm-field-row">
            <label class="sm-field">
              <span class="sm-field-label">Playback</span>
              <select
                class="sm-select"
                aria-label="State playback mode"
                value={selectedState.playbackMode}
                onChange={(e) => {
                  const next = updateStateInMachine(machine, selectedState.id, {
                    playbackMode: e.currentTarget.value as StatePlaybackMode,
                  });
                  onUpdateMachine(next, `Update playback mode for "${selectedState.name}"`);
                }}
              >
                {PLAYBACK_MODE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label class="sm-field sm-field-narrow">
              <span class="sm-field-label">Speed</span>
              <NumericTextInput
                class="sm-input sm-input-num"
                ariaLabel="State playback speed"
                min={0.1}
                max={4}
                step={0.1}
                value={selectedState.speed}
                onValueChange={(parsed) => {
                  if (parsed === null) return;
                  const next = updateStateInMachine(machine, selectedState.id, { speed: parsed });
                  onUpdateMachine(next, `Update speed for "${selectedState.name}"`);
                }}
              />
            </label>
          </div>

          <div class="sm-inspector-actions">
            <button
              type="button"
              class="mt-btn"
              disabled={isDefault}
              onClick={() => {
                const next = updateMachineMeta(machine, { defaultStateId: selectedState.id });
                onUpdateMachine(next, `Set "${selectedState.name}" as default state`);
              }}
            >
              Set Default
            </button>
            <button
              type="button"
              class="mt-btn"
              onClick={() => onStartConnect(selectedState.id)}
            >
              Connect →
            </button>
            <button
              type="button"
              class="mt-btn sm-btn-danger"
              data-testid="sm-delete-state-btn"
              disabled={!canDelete}
              title={canDelete ? 'Delete state and its connected transitions' : 'At least one state is required'}
              onClick={() => {
                const next = removeStateFromMachine(machine, selectedState.id);
                if (!next) return;
                onSelect(null);
                onUpdateMachine(next, `Delete state "${selectedState.name}"`);
              }}
            >
              Delete State
            </button>
          </div>
        </div>
      </aside>
    );
  }

  if (selectedTransition) {
    const isAnySource = selectedTransition.fromStateId === STATE_MACHINE_ANY_STATE_ID;
    const mustHaveExitTime = !isAnySource && selectedTransition.conditions.length === 0;

    const patchTransition = (
      patch: Parameters<typeof updateTransitionInMachine>[2],
      description: string,
    ) => {
      const next = updateTransitionInMachine(machine, selectedTransition.id, patch);
      onUpdateMachine(next, description);
    };

    const handleAddCondition = () => {
      const firstParam = machine.parameters[0];
      if (!firstParam) return;
      const existingIds = new Set(selectedTransition.conditions.map((c) => c.id));
      const newCond = createDefaultConditionForParameter(firstParam, existingIds);
      patchTransition(
        { conditions: [...selectedTransition.conditions, newCond] },
        'Add transition condition',
      );
    };

    const handleUpdateCondition = (
      condId: string,
      updater: (cond: StateTransitionCondition) => StateTransitionCondition,
    ) => {
      const nextConditions = selectedTransition.conditions.map((c) =>
        c.id === condId ? updater(c) : c,
      );
      patchTransition({ conditions: nextConditions }, 'Update transition condition');
    };

    const handleRemoveCondition = (condId: string) => {
      if (isAnySource && selectedTransition.conditions.length <= 1) return;
      const nextConditions = selectedTransition.conditions.filter((c) => c.id !== condId);
      patchTransition({ conditions: nextConditions }, 'Remove transition condition');
    };

    return (
      <aside class="sm-inspector-pane" aria-label="Transition Inspector" data-testid="sm-transition-inspector">
        <div class="sm-pane-header">
          <span class="sm-pane-title">Transition</span>
          <span class="sm-pane-subtitle">
            {formatNodeName(machine, selectedTransition.fromStateId)} → {formatNodeName(machine, selectedTransition.toStateId)}
          </span>
        </div>

        <div class="sm-inspector-body">
          <div class="sm-field-row">
            <label class="sm-field">
              <span class="sm-field-label">Blend (ms)</span>
              <input
                type="number"
                class="sm-input sm-input-num"
                aria-label="Transition blend duration ms"
                data-testid="sm-transition-duration-input"
                min={0}
                max={5000}
                step={50}
                value={selectedTransition.durationMs}
                onChange={(e) => {
                  const parsed = Number.parseInt(e.currentTarget.value, 10);
                  if (!Number.isFinite(parsed)) return;
                  patchTransition({ durationMs: parsed }, 'Update transition blend duration');
                }}
              />
            </label>

            <label class="sm-field sm-field-narrow">
              <span class="sm-field-label">Priority</span>
              <input
                type="number"
                class="sm-input sm-input-num"
                aria-label="Transition priority"
                min={-100}
                max={100}
                step={1}
                value={selectedTransition.priority}
                onChange={(e) => {
                  const parsed = Number.parseInt(e.currentTarget.value, 10);
                  if (!Number.isFinite(parsed)) return;
                  patchTransition({ priority: parsed }, 'Update transition priority');
                }}
              />
            </label>
          </div>

          <div class="sm-field-row">
            <label class="sm-field">
              <span class="sm-field-label">Easing</span>
              <select
                class="sm-select"
                aria-label="Transition easing"
                value={typeof selectedTransition.easing === 'string' ? selectedTransition.easing : 'ease-in-out'}
                onChange={(e) =>
                  patchTransition(
                    { easing: e.currentTarget.value as AnimationEasing },
                    'Update transition easing',
                  )
                }
              >
                {EASING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label class="sm-field">
              <span class="sm-field-label">Interrupt</span>
              <select
                class="sm-select"
                aria-label="Transition interruption policy"
                value={selectedTransition.interruptionPolicy}
                onChange={(e) =>
                  patchTransition(
                    {
                      interruptionPolicy: e.currentTarget.value as StateTransitionInterruptionPolicy,
                    },
                    'Update transition interruption policy',
                  )
                }
              >
                {INTERRUPTION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {!isAnySource ? (
            <div class="sm-field-row sm-checkbox-row">
              <label class="sm-checkbox-label">
                <input
                  type="checkbox"
                  checked={selectedTransition.hasExitTime}
                  disabled={mustHaveExitTime}
                  onChange={(e) =>
                    patchTransition(
                      {
                        hasExitTime: e.currentTarget.checked,
                        exitTimeNormalized: e.currentTarget.checked
                          ? (selectedTransition.exitTimeNormalized ?? 1)
                          : undefined,
                      },
                      'Toggle transition exit time',
                    )
                  }
                />
                <span>Has Exit Time</span>
              </label>
              {selectedTransition.hasExitTime && (
                <NumericTextInput
                  class="sm-input sm-input-num sm-exit-input"
                  ariaLabel="Exit time normalized"
                  min={0}
                  max={1}
                  step={0.05}
                  value={selectedTransition.exitTimeNormalized ?? 1}
                  onValueChange={(parsed) => {
                    if (parsed === null) return;
                    patchTransition({ exitTimeNormalized: parsed }, 'Update exit time');
                  }}
                />
              )}
            </div>
          ) : (
            <label class="sm-checkbox-label">
              <input
                type="checkbox"
                checked={Boolean(selectedTransition.canTransitionToSelf)}
                onChange={(e) =>
                  patchTransition(
                    { canTransitionToSelf: e.currentTarget.checked },
                    'Toggle transition to self',
                  )
                }
              />
              <span>Can Transition to Self</span>
            </label>
          )}

          <div class="sm-conditions-block">
            <div class="sm-conditions-header">
              <span class="sm-field-label">Conditions (AND)</span>
              <button
                type="button"
                class="mt-btn sm-btn-compact"
                data-testid="sm-add-condition-btn"
                disabled={machine.parameters.length === 0}
                onClick={handleAddCondition}
              >
                + Condition
              </button>
            </div>
            {selectedTransition.conditions.length === 0 ? (
              <p class="sm-empty-hint">
                No parameter conditions — triggers on Exit Time ({Math.round((selectedTransition.exitTimeNormalized ?? 1) * 100)}%).
              </p>
            ) : (
              <div class="sm-conditions-list">
                {selectedTransition.conditions.map((cond) => {
                  const param = machine.parameters.find((p) => p.id === cond.parameterId);
                  const allowedOps = getAllowedOperatorsForParameter(param);
                  return (
                    <div key={cond.id} class="sm-condition-row">
                      <select
                        class="sm-select sm-cond-param"
                        aria-label="Condition parameter"
                        value={cond.parameterId}
                        onChange={(e) => {
                          const nextParam = machine.parameters.find((p) => p.id === e.currentTarget.value);
                          if (!nextParam) return;
                          handleUpdateCondition(cond.id, (prev) => {
                            const nextOp = isOperatorValidForParameter(nextParam, prev.op)
                              ? prev.op
                              : getAllowedOperatorsForParameter(nextParam)[0];
                            if (nextParam.type === 'number') {
                              return {
                                id: prev.id,
                                parameterId: nextParam.id,
                                op: nextOp,
                                value: prev.value ?? 0,
                              };
                            }
                            return {
                              id: prev.id,
                              parameterId: nextParam.id,
                              op: nextOp,
                            };
                          });
                        }}
                      >
                        {machine.parameters.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>

                      <select
                        class="sm-select sm-cond-op"
                        aria-label="Condition operator"
                        value={cond.op}
                        onChange={(e) => {
                          const nextOp = e.currentTarget.value as StateConditionOperator;
                          handleUpdateCondition(cond.id, (prev) => ({ ...prev, op: nextOp }));
                        }}
                      >
                        {allowedOps.map((op) => (
                          <option key={op} value={op}>
                            {OPERATOR_LABELS[op]}
                          </option>
                        ))}
                      </select>

                      {param?.type === 'number' && (
                        <NumericTextInput
                          class="sm-input sm-input-num sm-cond-val"
                          ariaLabel="Condition threshold value"
                          value={cond.value ?? 0}
                          onValueChange={(parsed) => {
                            if (parsed === null) return;
                            handleUpdateCondition(cond.id, (prev) => ({ ...prev, value: parsed }));
                          }}
                        />
                      )}

                      <button
                        type="button"
                        class="sm-icon-btn"
                        aria-label="Remove condition"
                        disabled={isAnySource && selectedTransition.conditions.length <= 1}
                        title={
                          isAnySource && selectedTransition.conditions.length <= 1
                            ? 'Any State transitions require at least one condition'
                            : 'Remove condition'
                        }
                        onClick={() => handleRemoveCondition(cond.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div class="sm-inspector-actions">
            <button
              type="button"
              class="mt-btn sm-btn-danger"
              data-testid="sm-delete-transition-btn"
              onClick={() => {
                const next = removeTransitionFromMachine(machine, selectedTransition.id);
                onSelect(null);
                onUpdateMachine(next, 'Delete transition');
              }}
            >
              Delete Transition
            </button>
          </div>
        </div>
      </aside>
    );
  }

  // Default: Machine settings & recent runtime events
  const characterPhysicsBody = { ...DEFAULT_CHARACTER_PHYSICS_SETTINGS.body, ...machine.characterPhysics?.body };
  const legacyCrouchHeight = Math.max(4, Math.min(
    DEFAULT_CHARACTER_PHYSICS_CONFIG.crouchHeight ?? 40,
    characterPhysicsBody.height * 0.625,
  ));
  const characterPhysicsSettings: StateMachineCharacterPhysicsConfig = {
    ...DEFAULT_CHARACTER_PHYSICS_SETTINGS,
    ...machine.characterPhysics,
    body: characterPhysicsBody,
    crouchHeight: Math.min(machine.characterPhysics?.crouchHeight ?? legacyCrouchHeight, characterPhysicsBody.height),
    keyBindings: {
      ...DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
      ...machine.characterPhysics?.keyBindings,
    },
  };
  const characterPhysicsEnabled = machine.characterPhysics?.enabled ?? isCharacterPhysicsController(machine);
  const updateCharacterPhysics = (
    patch: CharacterPhysicsConfigPatch,
    description: string,
    coalesceKey?: string,
  ) => {
    const nextBody = { ...characterPhysicsSettings.body, ...patch.body };
    const requestedCrouchHeight = patch.crouchHeight ?? characterPhysicsSettings.crouchHeight ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.crouchHeight ?? 40;
    const nextConfig: StateMachineCharacterPhysicsConfig = {
      ...characterPhysicsSettings,
      ...patch,
      body: nextBody,
      crouchHeight: Math.max(4, Math.min(requestedCrouchHeight, nextBody.height)),
      keyBindings: { ...DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS, ...characterPhysicsSettings.keyBindings, ...patch.keyBindings },
      enabled: true,
    };
    onUpdateMachine(
      updateMachineMeta(machine, { characterPhysics: nextConfig }),
      description,
      coalesceKey,
    );
  };
  const renderPhysicsKeyField = (
    action: keyof StateMachineCharacterPhysicsKeyBindings,
    label: string,
  ) => (
    <label class="sm-field">
      <span class="sm-field-label">{label}</span>
      <input
        type="text"
        class="sm-input"
        aria-label={`Character Physics ${label} key`}
        data-testid={`sm-physics-key-${action}`}
        maxLength={32}
        placeholder="e.g. a, space, shift, arrowleft"
        value={characterPhysicsSettings.keyBindings?.[action] ?? DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS[action]}
        onInput={(e) => updateCharacterPhysics({
          keyBindings: { [action]: e.currentTarget.value.trim().toLowerCase() },
        }, `Update Character Physics ${label} key binding`, `sm-physics-key-${action}:${machine.id}`)}
      />
    </label>
  );
  const renderPhysicsNumberField = (
    label: string,
    testId: string,
    value: number,
    min: number,
    max: number,
    step: number,
    onValueChange: (nextValue: number) => void,
  ) => (
    <label class="sm-field">
      <span class="sm-field-label">{label}</span>
      <NumericTextInput
        class="sm-input"
        ariaLabel={label}
        testId={testId}
        min={min}
        max={max}
        step={step}
        value={value}
        onValueChange={(nextValue) => {
          if (nextValue !== null) onValueChange(nextValue);
        }}
      />
    </label>
  );
  return (
    <aside class="sm-inspector-pane" aria-label="State Machine Settings" data-testid="sm-machine-inspector">
      <div class="sm-pane-header">
        <span class="sm-pane-title">Machine</span>
        <span class="sm-pane-subtitle">{machine.states.length} states · {machine.transitions.length} edges</span>
      </div>
      <div class="sm-inspector-body">
        <label class="sm-field">
          <span class="sm-field-label">Name</span>
          <input
            type="text"
            class="sm-input"
            aria-label="State machine name"
            data-testid="sm-machine-name-input"
            value={machine.name}
            onInput={(e) => {
              const next = updateMachineMeta(machine, { name: e.currentTarget.value });
              onUpdateMachine(next, 'Rename state machine', `sm-name:${machine.id}`);
            }}
          />
        </label>

        <label class="sm-checkbox-label">
          <input
            type="checkbox"
            checked={machine.enabled}
            onChange={(e) => {
              const next = updateMachineMeta(machine, { enabled: e.currentTarget.checked });
              onUpdateMachine(next, e.currentTarget.checked ? 'Enable state machine' : 'Disable state machine');
            }}
          />
          <span>Enabled in Runtime &amp; Export</span>
        </label>

        <label class="sm-field">
          <span class="sm-field-label">Default Entry State</span>
          <select
            class="sm-select"
            aria-label="Default entry state"
            value={machine.defaultStateId}
            onChange={(e) => {
              const next = updateMachineMeta(machine, { defaultStateId: e.currentTarget.value });
              onUpdateMachine(next, 'Change default entry state');
            }}
          >
            {machine.states.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </label>

        <label class="sm-field">
          <span class="sm-field-label">Exit Behavior</span>
          <select
            class="sm-select"
            aria-label="Exit behavior"
            value={machine.exitBehavior}
            onChange={(e) => {
              const next = updateMachineMeta(machine, {
                exitBehavior: e.currentTarget.value as StateExitBehavior,
              });
              onUpdateMachine(next, 'Update state machine exit behavior');
            }}
          >
            {EXIT_BEHAVIOR_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <StateMachineInputInspector machine={machine} onUpdateMachine={onUpdateMachine} />

        <StateMachineFacialPreviewControls
          rigs={rigs}
          inputsByRigId={facialAnimationInputsByRigId}
          isLivePlaying={isLivePlaying}
          onChange={onUpdateFacialAnimationInput ?? (() => undefined)}
          canRecordKeyframes={canRecordFacialKeyframe}
          onRecordKeyframes={onRecordFacialKeyframe ?? (() => false)}
          activeClip={activeClip}
          currentTimeMs={currentTimeMs}
          onUpdateClip={onUpdateClip}
        />

        <section class="sm-ik-constraints" data-testid="sm-character-physics-settings">
            <div class="sm-ik-constraints-heading">
              <div>
                <span class="sm-field-label">Character Physics</span>
                <span class="sm-field-hint">Per-controller movement and collision tuning. Values are saved in the owning .flop State Machine.</span>
              </div>
              <label class="sm-checkbox-label">
                <input
                  type="checkbox"
                  aria-label="Enable Character Physics"
                  data-testid="sm-character-physics-enabled"
                  checked={characterPhysicsEnabled}
                  onChange={(e) => {
                    const nextConfig = {
                      ...characterPhysicsSettings,
                      enabled: e.currentTarget.checked,
                    };
                    onUpdateMachine(
                      updateMachineMeta(machine, { characterPhysics: nextConfig }),
                      e.currentTarget.checked ? 'Enable Character Physics' : 'Disable Character Physics',
                    );
                  }}
                />
                <span>Enabled</span>
              </label>
            </div>
            {characterPhysicsEnabled && (
              <>
                <label class="sm-field">
                  <span class="sm-field-label">Controlled Rig</span>
                  <select
                    class="sm-select"
                    aria-label="Character Physics rig"
                    data-testid="sm-physics-rig"
                    value={characterPhysicsSettings.rigId ?? ''}
                    onChange={(e) => updateCharacterPhysics({
                      rigId: e.currentTarget.value || undefined,
                    }, 'Assign Character Physics rig')}
                  >
                    <option value="">Auto select compatible rig</option>
                    {rigs.map((rig) => (
                      <option key={rig.id} value={rig.id}>{rig.name}</option>
                    ))}
                  </select>
                  <span class="sm-field-hint">Each controller should own one rig. Assign a different rig to each character.</span>
                </label>
                <label class="sm-checkbox-label">
                  <input
                    type="checkbox"
                    aria-label="Collide with Other Characters"
                    data-testid="sm-physics-character-collision"
                    checked={characterPhysicsSettings.characterCollisionEnabled === true}
                    onChange={(e) => updateCharacterPhysics(
                      { characterCollisionEnabled: e.currentTarget.checked },
                      'Update Character Physics character collision',
                    )}
                  />
                  <span>Collide with other characters</span>
                </label>
                <span class="sm-field-hint">Both controllers must enable this option. Opted-in characters block one another on the same page.</span>
                <div class="sm-field-label">Character Body (document px)</div>
                {renderPhysicsNumberField('Body Width', 'sm-physics-body-width', characterPhysicsSettings.body.width, 4, 2000, 1,
                  (value) => updateCharacterPhysics({ body: { width: value } }, 'Update Character Physics body width', `sm-physics-body-width:${machine.id}`))}
                {renderPhysicsNumberField('Body Height', 'sm-physics-body-height', characterPhysicsSettings.body.height, 4, 2000, 1,
                  (value) => updateCharacterPhysics({ body: { height: value } }, 'Update Character Physics body height', `sm-physics-body-height:${machine.id}`))}
                {renderPhysicsNumberField('Crouch Height', 'sm-physics-crouch-height', characterPhysicsSettings.crouchHeight ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.crouchHeight ?? 40, 4, characterPhysicsSettings.body.height, 1,
                  (value) => updateCharacterPhysics({ crouchHeight: value }, 'Update Character Physics crouch hitbox height', `sm-physics-crouch-height:${machine.id}`))}
                {renderPhysicsNumberField('Walk Speed', 'sm-physics-walk-speed', characterPhysicsSettings.walkSpeed, 0, 2000, 5,
                  (value) => updateCharacterPhysics({ walkSpeed: value }, 'Update Character Physics walk speed', `sm-physics-walk:${machine.id}`))}
                {renderPhysicsNumberField('Run Speed', 'sm-physics-run-speed', characterPhysicsSettings.runSpeed, 0, 4000, 5,
                  (value) => updateCharacterPhysics({ runSpeed: value }, 'Update Character Physics run speed', `sm-physics-run:${machine.id}`))}
                {renderPhysicsNumberField('Jump Speed', 'sm-physics-jump-speed', characterPhysicsSettings.jumpSpeed, 0, 5000, 5,
                  (value) => updateCharacterPhysics({ jumpSpeed: value }, 'Update Character Physics jump speed', `sm-physics-jump:${machine.id}`))}
                {renderPhysicsNumberField('Gravity', 'sm-physics-gravity', characterPhysicsSettings.gravity, 0, 20000, 25,
                  (value) => updateCharacterPhysics({ gravity: value }, 'Update Character Physics gravity', `sm-physics-gravity:${machine.id}`))}
                <details class="sm-physics-advanced">
                  <summary class="sm-field-label">Keyboard Bindings</summary>
                  <span class="sm-field-hint">Bindings are local to this character controller. Use values such as space, shift, arrowleft, or a single letter. Leave a binding empty to disable it.</span>
                  {renderPhysicsKeyField('left', 'Move Left')}
                  {renderPhysicsKeyField('right', 'Move Right')}
                  {renderPhysicsKeyField('run', 'Run')}
                  {renderPhysicsKeyField('jump', 'Jump')}
                  {renderPhysicsKeyField('crouch', 'Crouch')}
                  {renderPhysicsKeyField('attack', 'Attack')}
                  {renderPhysicsKeyField('dash', 'Dash')}
                  {renderPhysicsKeyField('hurt', 'Hurt')}
                  {renderPhysicsKeyField('die', 'Die')}
                </details>
                <details class="sm-physics-advanced">
                  <summary class="sm-field-label">Advanced Physics Settings</summary>
                  {renderPhysicsNumberField('Maximum Fall Speed', 'sm-physics-max-fall-speed', characterPhysicsSettings.maxFallSpeed, 0, 10000, 25,
                    (value) => updateCharacterPhysics({ maxFallSpeed: value }, 'Update Character Physics maximum fall speed', `sm-physics-max-fall:${machine.id}`))}
                  {renderPhysicsNumberField('Ground Acceleration', 'sm-physics-ground-acceleration', characterPhysicsSettings.groundAcceleration, 0, 100000, 25,
                    (value) => updateCharacterPhysics({ groundAcceleration: value }, 'Update Character Physics ground acceleration', `sm-physics-ground-acceleration:${machine.id}`))}
                  {renderPhysicsNumberField('Air Acceleration', 'sm-physics-air-acceleration', characterPhysicsSettings.airAcceleration, 0, 100000, 25,
                    (value) => updateCharacterPhysics({ airAcceleration: value }, 'Update Character Physics air acceleration', `sm-physics-air-acceleration:${machine.id}`))}
                  {renderPhysicsNumberField('Ground Deceleration', 'sm-physics-ground-deceleration', characterPhysicsSettings.groundDeceleration, 0, 100000, 25,
                    (value) => updateCharacterPhysics({ groundDeceleration: value }, 'Update Character Physics ground deceleration', `sm-physics-ground-deceleration:${machine.id}`))}
                  {renderPhysicsNumberField('Coyote Time (ms)', 'sm-physics-coyote-time', characterPhysicsSettings.coyoteTimeMs, 0, 1000, 5,
                    (value) => updateCharacterPhysics({ coyoteTimeMs: value }, 'Update Character Physics coyote time', `sm-physics-coyote:${machine.id}`))}
                  {renderPhysicsNumberField('Jump Buffer (ms)', 'sm-physics-jump-buffer', characterPhysicsSettings.jumpBufferMs, 0, 1000, 5,
                    (value) => updateCharacterPhysics({ jumpBufferMs: value }, 'Update Character Physics jump buffer', `sm-physics-buffer:${machine.id}`))}
                  <div class="sm-field-hint">Variable Jump Height</div>
                  {renderPhysicsNumberField('Jump Hold Window (ms)', 'sm-physics-jump-hold-duration', characterPhysicsSettings.jumpHoldDurationMs ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpHoldDurationMs, 0, 1000, 5,
                    (value) => updateCharacterPhysics({ jumpHoldDurationMs: value }, 'Update Character Physics jump hold window', `sm-physics-jump-hold-duration:${machine.id}`))}
                  {renderPhysicsNumberField('Held Jump Gravity Multiplier', 'sm-physics-jump-hold-gravity', characterPhysicsSettings.jumpHoldGravityMultiplier ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpHoldGravityMultiplier, 0, 1, 0.05,
                    (value) => updateCharacterPhysics({ jumpHoldGravityMultiplier: value }, 'Update Character Physics held jump gravity', `sm-physics-jump-hold-gravity:${machine.id}`))}
                  {renderPhysicsNumberField('Early Release Velocity Multiplier', 'sm-physics-jump-release-velocity', characterPhysicsSettings.jumpReleaseVelocityMultiplier ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.jumpReleaseVelocityMultiplier, 0, 1, 0.05,
                    (value) => updateCharacterPhysics({ jumpReleaseVelocityMultiplier: value }, 'Update Character Physics early jump release velocity', `sm-physics-jump-release-velocity:${machine.id}`))}
                  <div class="sm-field-hint">Dash Movement</div>
                  {renderPhysicsNumberField('Dash Speed (px/s)', 'sm-physics-dash-speed', characterPhysicsSettings.dashSpeed ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.dashSpeed, 0, 5000, 10,
                    (value) => updateCharacterPhysics({ dashSpeed: value }, 'Update Character Physics dash speed', 'sm-physics-dash-speed:' + machine.id))}
                  {renderPhysicsNumberField('Dash Duration (ms)', 'sm-physics-dash-duration', characterPhysicsSettings.dashDurationMs ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.dashDurationMs, 0, 1000, 5,
                    (value) => updateCharacterPhysics({ dashDurationMs: value }, 'Update Character Physics dash duration', 'sm-physics-dash-duration:' + machine.id))}
                  {renderPhysicsNumberField('Dash Cooldown (ms)', 'sm-physics-dash-cooldown', characterPhysicsSettings.dashCooldownMs ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.dashCooldownMs, 0, 5000, 10,
                    (value) => updateCharacterPhysics({ dashCooldownMs: value }, 'Update Character Physics dash cooldown', 'sm-physics-dash-cooldown:' + machine.id))}
                  <span class="sm-field-hint">Dash locks to the current movement direction (or facing), uses normal collision checks, and can be retriggered after cooldown.</span>
                  <div class="sm-field-hint">Wall Interaction</div>
                  <label class="sm-checkbox-label">
                    <input type="checkbox" aria-label="Enable Wall Slide" data-testid="sm-physics-wall-slide-enabled"
                      checked={characterPhysicsSettings.wallSlideEnabled ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.wallSlideEnabled}
                      onChange={(e) => updateCharacterPhysics({ wallSlideEnabled: e.currentTarget.checked }, 'Update Character Physics wall slide')} />
                    <span>Wall Slide</span>
                  </label>
                  <label class="sm-checkbox-label">
                    <input type="checkbox" aria-label="Enable Wall Jump" data-testid="sm-physics-wall-jump-enabled"
                      checked={characterPhysicsSettings.wallJumpEnabled ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.wallJumpEnabled}
                      onChange={(e) => updateCharacterPhysics({ wallJumpEnabled: e.currentTarget.checked }, 'Update Character Physics wall jump')} />
                    <span>Wall Jump</span>
                  </label>
                  {renderPhysicsNumberField('Wall Slide Speed (px/s)', 'sm-physics-wall-slide-speed', characterPhysicsSettings.wallSlideSpeed ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.wallSlideSpeed, 0, 5000, 5,
                    (value) => updateCharacterPhysics({ wallSlideSpeed: value }, 'Update Character Physics wall slide speed', `sm-physics-wall-slide-speed:${machine.id}`))}
                  {renderPhysicsNumberField('Wall Jump Upward Speed (px/s)', 'sm-physics-wall-jump-speed', characterPhysicsSettings.wallJumpSpeed ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.wallJumpSpeed, 0, 5000, 5,
                    (value) => updateCharacterPhysics({ wallJumpSpeed: value }, 'Update Character Physics wall jump speed', `sm-physics-wall-jump-speed:${machine.id}`))}
                  {renderPhysicsNumberField('Wall Jump Horizontal Speed (px/s)', 'sm-physics-wall-jump-horizontal-speed', characterPhysicsSettings.wallJumpHorizontalSpeed ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.wallJumpHorizontalSpeed, 0, 5000, 5,
                    (value) => updateCharacterPhysics({ wallJumpHorizontalSpeed: value }, 'Update Character Physics wall jump horizontal speed', `sm-physics-wall-jump-horizontal-speed:${machine.id}`))}
                  {renderPhysicsNumberField('Wall Jump Control Lock (ms)', 'sm-physics-wall-jump-lock', characterPhysicsSettings.wallJumpControlLockMs ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.wallJumpControlLockMs, 0, 1000, 5,
                    (value) => updateCharacterPhysics({ wallJumpControlLockMs: value }, 'Update Character Physics wall jump control lock', `sm-physics-wall-jump-lock:${machine.id}`))}
                  <span class="sm-field-hint">Wall Slide caps downward speed while you hold toward a wall. Jump beside a wall to launch away from it; horizontal input is briefly locked to preserve the launch.</span>
                  <div class="sm-field-hint">Step Navigation</div>
                  {renderPhysicsNumberField('Maximum Step-Up Height (px)', 'sm-physics-step-up-height', characterPhysicsSettings.maxStepHeight ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.maxStepHeight, 0, 200, 1,
                    (value) => updateCharacterPhysics({ maxStepHeight: value }, 'Update Character Physics maximum step-up height', `sm-physics-step-up:${machine.id}`))}
                  {renderPhysicsNumberField('Maximum Step-Down Distance (px)', 'sm-physics-step-down-distance', characterPhysicsSettings.stepDownDistance ?? DEFAULT_CHARACTER_PHYSICS_CONFIG.stepDownDistance, 0, 200, 1,
                    (value) => updateCharacterPhysics({ stepDownDistance: value }, 'Update Character Physics maximum step-down distance', `sm-physics-step-down:${machine.id}`))}
                  {renderPhysicsNumberField('Fixed Step (ms)', 'sm-physics-fixed-step', characterPhysicsSettings.fixedStepMs, 2, 50, 0.1,
                    (value) => updateCharacterPhysics({ fixedStepMs: value }, 'Update Character Physics fixed timestep', `sm-physics-fixed-step:${machine.id}`))}
                  {renderPhysicsNumberField('Maximum Substeps', 'sm-physics-max-substeps', characterPhysicsSettings.maxSubSteps, 1, 32, 1,
                    (value) => updateCharacterPhysics({ maxSubSteps: Math.round(value) }, 'Update Character Physics maximum substeps', `sm-physics-substeps:${machine.id}`))}
                  {renderPhysicsNumberField('Ground Probe Distance', 'sm-physics-ground-probe', characterPhysicsSettings.groundProbeDistance, 0, 100, 1,
                    (value) => updateCharacterPhysics({ groundProbeDistance: value }, 'Update Character Physics ground probe distance', `sm-physics-probe:${machine.id}`))}
                  {renderPhysicsNumberField('Crouch Speed Multiplier', 'sm-physics-crouch-speed', characterPhysicsSettings.crouchSpeedMultiplier, 0, 1, 0.05,
                    (value) => updateCharacterPhysics({ crouchSpeedMultiplier: value }, 'Update Character Physics crouch speed', `sm-physics-crouch:${machine.id}`))}
                </details>
              </>
            )}
        </section>

        <section class="sm-ik-constraints" data-testid="sm-animation-layer-settings">
          <div class="sm-ik-constraints-heading">
            <div>
              <span class="sm-field-label">Animation Layer</span>
              <span class="sm-field-hint">Blend this machine with other enabled layers in the same Page or Component Instance.</span>
            </div>
            <label class="sm-checkbox-label">
              <input
                type="checkbox"
                aria-label="Enable Animation Layer"
                data-testid="sm-layer-enabled"
                checked={machine.layer !== undefined}
                onChange={(e) => {
                  const layer: StateMachineLayerConfig | undefined = e.currentTarget.checked
                    ? (machine.layer ?? { weight: 1, priority: 0 })
                    : undefined;
                  onUpdateMachine(updateMachineMeta(machine, { layer }), e.currentTarget.checked ? 'Enable Animation Layer' : 'Disable Animation Layer');
                }}
              />
              <span>Layer Mode</span>
            </label>
          </div>
          {machine.layer !== undefined && (
            <>
              <label class="sm-field">
                <span class="sm-field-label">Layer Weight</span>
                <NumericTextInput
                  class="sm-input"
                  ariaLabel="Animation layer weight"
                  testId="sm-layer-weight"
                  min={0}
                  max={1}
                  step={0.01}
                  value={machine.layer.weight ?? 1}
                  onValueChange={(value) => {
                    if (value === null) return;
                    const layer = { ...machine.layer!, weight: Math.max(0, Math.min(1, value)) };
                    onUpdateMachine(updateMachineMeta(machine, { layer }), 'Update Animation Layer weight', `sm-layer-weight:${machine.id}`);
                  }}
                />
              </label>
              <label class="sm-field">
                <span class="sm-field-label">Drive Weight With Parameter</span>
                <select
                  class="sm-select"
                  aria-label="Animation layer weight parameter"
                  data-testid="sm-layer-weight-parameter"
                  value={machine.layer.weightParameterId ?? ''}
                  onChange={(e) => {
                    const { weightParameterId: _previous, ...withoutWeightParameter } = machine.layer!;
                    const layer = e.currentTarget.value
                      ? { ...withoutWeightParameter, weightParameterId: e.currentTarget.value }
                      : withoutWeightParameter;
                    onUpdateMachine(updateMachineMeta(machine, { layer }), 'Bind Animation Layer weight parameter');
                  }}
                >
                  <option value="">Static Weight</option>
                  {machine.parameters.filter((parameter) => parameter.type !== 'trigger').map((parameter) => (
                    <option key={parameter.id} value={parameter.id}>
                      {parameter.name} ({parameter.type === 'boolean' ? 'Boolean' : parameter.type === 'number' ? `Number · ${parameter.min ?? 0}–${parameter.max ?? 1}` : 'Trigger'})
                    </option>
                  ))}
                </select>
                <span class="sm-field-hint">Boolean maps Off/On to 0/100%. Number maps its Min–Max range to 0–100% (default 0–1).</span>
              </label>
              {machine.layer.weightParameterId && (
                <>
                  <label class="sm-field">
                    <span class="sm-field-label">Weight Transition Duration (ms)</span>
                    <input
                      type="number"
                      class="sm-input"
                      aria-label="Animation layer weight transition duration"
                      data-testid="sm-layer-weight-transition-ms"
                      min="0"
                      max="10000"
                      step="10"
                      value={machine.layer.weightTransitionMs ?? 180}
                      onChange={(e) => {
                        const value = Number.parseInt(e.currentTarget.value, 10);
                        if (!Number.isFinite(value)) return;
                        const layer = { ...machine.layer!, weightTransitionMs: Math.max(0, Math.min(10000, value)) };
                        onUpdateMachine(updateMachineMeta(machine, { layer }), 'Update Animation Layer weight transition duration', `sm-layer-weight-transition:${machine.id}`);
                      }}
                    />
                  </label>
                  <label class="sm-field">
                    <span class="sm-field-label">Weight Transition Easing</span>
                    <select
                      class="sm-select"
                      aria-label="Animation layer weight transition easing"
                      data-testid="sm-layer-weight-easing"
                      value={typeof machine.layer.weightEasing === 'string' ? machine.layer.weightEasing : 'ease-in-out'}
                      onChange={(e) => {
                        const layer = { ...machine.layer!, weightEasing: e.currentTarget.value as AnimationEasing };
                        onUpdateMachine(updateMachineMeta(machine, { layer }), 'Update Animation Layer weight transition easing');
                      }}
                    >
                      {EASING_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <label class="sm-field">
                <span class="sm-field-label">Layer Priority</span>
                <input
                  type="number"
                  class="sm-input"
                  aria-label="Animation layer priority"
                  data-testid="sm-layer-priority"
                  min="-1000"
                  max="1000"
                  step="1"
                  value={machine.layer.priority ?? 0}
                  onChange={(e) => {
                    const value = Number.parseInt(e.currentTarget.value, 10);
                    if (!Number.isFinite(value)) return;
                    const layer = { ...machine.layer!, priority: Math.max(-1000, Math.min(1000, value)) };
                    onUpdateMachine(updateMachineMeta(machine, { layer }), 'Update Animation Layer priority', `sm-layer-priority:${machine.id}`);
                  }}
                />
              </label>
              <label class="sm-field">
                <span class="sm-field-label">Layer Blend Mode</span>
                <select
                  class="sm-select"
                  aria-label="Animation layer blend mode"
                  data-testid="sm-layer-blend-mode"
                  value={machine.layer.blendMode ?? 'state'}
                  onChange={(e) => {
                    const { blendMode: _previous, ...withoutBlendMode } = machine.layer!;
                    const layer = e.currentTarget.value === 'state'
                      ? withoutBlendMode
                      : { ...withoutBlendMode, blendMode: e.currentTarget.value as StateBlendMode };
                    onUpdateMachine(updateMachineMeta(machine, { layer }), 'Update Animation Layer blend mode');
                  }}
                >
                  <option value="state">Follow State</option>
                  <option value="override">Override</option>
                  <option value="additive">Additive</option>
                </select>
              </label>
              <label class="sm-checkbox-label">
                <input
                  type="checkbox"
                  aria-label="Restrict Animation Layer to selected bones"
                  data-testid="sm-layer-mask-enabled"
                  checked={machine.layer.boneMask !== undefined}
                  onChange={(e) => {
                    const boneMask = e.currentTarget.checked
                      ? Object.fromEntries(rigs.map((rig) => [rig.id, rig.bones.map((bone) => bone.id)]))
                      : undefined;
                    const layer = { ...machine.layer!, ...(boneMask ? { boneMask } : { boneMask: undefined }) };
                    onUpdateMachine(updateMachineMeta(machine, { layer }), e.currentTarget.checked ? 'Enable Animation Layer bone mask' : 'Clear Animation Layer bone mask');
                  }}
                />
                <span>Restrict Bone Influence</span>
              </label>
              {machine.layer.boneMask !== undefined && (
                <div class="sm-layer-bone-mask" data-testid="sm-layer-bone-mask">
                  {rigs.map((rig) => (
                    <div class="sm-layer-bone-rig" key={rig.id}>
                      <strong>{rig.name}</strong>
                      {rig.bones.map((bone) => {
                        const selected = machine.layer?.boneMask?.[rig.id]?.includes(bone.id) ?? false;
                        return (
                          <label class="sm-checkbox-label" key={bone.id}>
                            <input
                              type="checkbox"
                              aria-label={`Layer bone ${bone.name}`}
                              data-testid={`sm-layer-bone-${rig.id}-${bone.id}`}
                              checked={selected}
                              onChange={(e) => {
                                const currentMask = machine.layer?.boneMask ?? {};
                                const currentBones = currentMask[rig.id] ?? [];
                                const nextBones = e.currentTarget.checked
                                  ? [...currentBones, bone.id]
                                  : currentBones.filter((id) => id !== bone.id);
                                const layer = {
                                  ...machine.layer!,
                                  boneMask: { ...currentMask, [rig.id]: nextBones },
                                };
                                onUpdateMachine(updateMachineMeta(machine, { layer }), `Update Animation Layer bone mask for ${rig.name}`);
                              }}
                            />
                            <span>{bone.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </section>

        <section class="sm-ik-constraints" data-testid="sm-ik-constraints">
          <div class="sm-ik-constraints-heading">
            <div>
              <span class="sm-field-label">Procedural IK</span>
              <span class="sm-field-hint">Solved after state blending and before FK.</span>
            </div>
            <button
              type="button"
              class="mt-btn sm-btn-compact"
              data-testid="sm-add-ik-constraint"
              disabled={rigs.length === 0 ||
                machine.parameters.filter((parameter) => parameter.type === 'number').length < 2 ||
                (machine.ikConstraints?.length ?? 0) >= 16}
              onClick={() => {
                const rig = rigs[0];
                const endEffector = resolveRigLeafBone(rig);
                const numberParameters = machine.parameters.filter(
                  (parameter): parameter is Extract<StateMachineParameter, { type: 'number' }> => parameter.type === 'number',
                );
                if (!rig || !endEffector || numberParameters.length < 2) return;
                const targetX = numberParameters[numberParameters.length - 2];
                const targetY = numberParameters[numberParameters.length - 1];
                const created = addIkConstraintToMachine(machine, {
                  rigId: rig.id,
                  endEffectorBoneId: endEffector.id,
                  targetXParameterId: targetX.id,
                  targetYParameterId: targetY.id,
                });
                if (!created) return;
                onUpdateMachine(created.machine, `Add IK constraint "${created.createdConstraint.name}"`);
              }}
            >
              + Add IK
            </button>
          </div>
          {(machine.ikConstraints?.length ?? 0) === 0 ? (
            <p class="sm-empty-hint">Add two Number parameters to drive the target X and Y coordinates.</p>
          ) : (
            <div class="sm-ik-constraint-list">
              {(machine.ikConstraints ?? []).map((constraint) => {
                const selectedRig = rigs.find((rig) => rig.id === constraint.rigId);
                const numberParameters = machine.parameters.filter(
                  (parameter): parameter is Extract<StateMachineParameter, { type: 'number' }> => parameter.type === 'number',
                );
                const patchConstraint = (patch: Partial<Omit<StateMachineIkConstraint, 'id'>>) => {
                  const next = updateIkConstraintInMachine(machine, constraint.id, patch);
                  onUpdateMachine(next, `Update IK constraint "${constraint.name}"`);
                };
                return (
                  <div class="sm-ik-constraint-card" key={constraint.id} data-testid={`sm-ik-constraint-${constraint.id}`}>
                    <div class="sm-ik-constraint-title">
                      <strong>{constraint.name}</strong>
                      <label class="sm-checkbox-label">
                        <input
                          type="checkbox"
                          aria-label={`Enable IK constraint ${constraint.name}`}
                          checked={constraint.enabled !== false}
                          onChange={(event) => patchConstraint({ enabled: event.currentTarget.checked })}
                        />
                        <span>On</span>
                      </label>
                    </div>
                    <label class="sm-field">
                      <span class="sm-field-label">Rig</span>
                      <select
                        class="sm-select"
                        aria-label={`IK rig ${constraint.name}`}
                        value={constraint.rigId}
                        onChange={(event) => {
                          const rig = rigs.find((item) => item.id === event.currentTarget.value);
                          const effector = resolveRigLeafBone(rig);
                          patchConstraint({
                            rigId: event.currentTarget.value,
                            ...(effector ? { endEffectorBoneId: effector.id } : {}),
                          });
                        }}
                      >
                        {rigs.map((rig) => <option value={rig.id} key={rig.id}>{rig.name}</option>)}
                      </select>
                    </label>
                    <label class="sm-field">
                      <span class="sm-field-label">End Effector</span>
                      <select
                        class="sm-select"
                        aria-label={`IK end effector ${constraint.name}`}
                        value={constraint.endEffectorBoneId}
                        onChange={(event) => patchConstraint({ endEffectorBoneId: event.currentTarget.value })}
                        disabled={!selectedRig}
                      >
                        {(selectedRig?.bones ?? []).map((bone) => <option value={bone.id} key={bone.id}>{bone.name}</option>)}
                      </select>
                    </label>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Target X</span>
                        <select class="sm-select" aria-label={`IK target X parameter ${constraint.name}`}
                          value={constraint.targetXParameterId}
                          onChange={(event) => patchConstraint({ targetXParameterId: event.currentTarget.value })}>
                          {numberParameters.map((parameter) => <option value={parameter.id} key={parameter.id}>{parameter.name}</option>)}
                        </select>
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Target Y</span>
                        <select class="sm-select" aria-label={`IK target Y parameter ${constraint.name}`}
                          value={constraint.targetYParameterId}
                          onChange={(event) => patchConstraint({ targetYParameterId: event.currentTarget.value })}>
                          {numberParameters.map((parameter) => <option value={parameter.id} key={parameter.id}>{parameter.name}</option>)}
                        </select>
                      </label>
                    </div>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Chain length</span>
                        <input type="number" class="sm-input sm-input-num" min={1} max={256} step={1}
                          aria-label={`IK chain length ${constraint.name}`} value={constraint.chainLength ?? 0}
                          onChange={(event) => {
                            const value = Number.parseInt(event.currentTarget.value, 10);
                            if (Number.isFinite(value)) patchConstraint({ chainLength: value > 0 ? Math.max(1, Math.min(256, value)) : undefined });
                          }} />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Iterations</span>
                        <input type="number" class="sm-input sm-input-num" min={1} max={128} step={1}
                          aria-label={`IK iterations ${constraint.name}`} value={constraint.maxIterations ?? 24}
                          onChange={(event) => {
                            const value = Number.parseInt(event.currentTarget.value, 10);
                            if (Number.isFinite(value)) patchConstraint({ maxIterations: Math.max(1, Math.min(128, value)) });
                          }} />
                      </label>
                    </div>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Weight</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0} max={1} step={0.05}
                          ariaLabel={`IK weight ${constraint.name}`} value={constraint.weight ?? 1}
                          onValueChange={(value) => {
                            if (value !== null) patchConstraint({ weight: Math.max(0, Math.min(1, value)) });
                          }} />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Damping</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0.05} max={1} step={0.05}
                          ariaLabel={`IK damping ${constraint.name}`} value={constraint.damping ?? 0.85}
                          onValueChange={(value) => {
                            if (value !== null) patchConstraint({ damping: Math.max(0.05, Math.min(1, value)) });
                          }} />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Tolerance (px)</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0.0001} max={10000} step={0.1}
                          ariaLabel={`IK tolerance ${constraint.name}`} value={constraint.tolerancePx ?? 0.5}
                          onValueChange={(value) => {
                            if (value !== null) patchConstraint({ tolerancePx: Math.max(0.0001, Math.min(10000, value)) });
                          }} />
                      </label>
                    </div>
                    <button type="button" class="mt-btn sm-btn-danger"
                      aria-label={`Delete IK constraint ${constraint.name}`}
                      onClick={() => onUpdateMachine(
                        removeIkConstraintFromMachine(machine, constraint.id),
                        `Remove IK constraint "${constraint.name}"`,
                      )}>
                      Remove IK
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section class="sm-ik-constraints" data-testid="sm-aim-constraints">
          <div class="sm-ik-constraints-heading">
            <div>
              <span class="sm-field-label">Aim Constraints</span>
              <span class="sm-field-hint">Rotate a hinge/free bone toward a target from its head pivot.</span>
            </div>
            <button type="button" class="mt-btn sm-btn-compact" data-testid="sm-add-aim-constraint"
              disabled={rigs.length === 0 || machine.parameters.filter((p) => p.type === 'number').length < 2 ||
                (machine.aimConstraints?.length ?? 0) >= 16 || !resolveRigAimBone(rigs[0])}
              onClick={() => {
                const rig = rigs.find((candidate) => resolveRigAimBone(candidate));
                const bone = resolveRigAimBone(rig);
                const parameters = machine.parameters.filter(
                  (p): p is Extract<StateMachineParameter, { type: 'number' }> => p.type === 'number',
                );
                if (!rig || !bone || parameters.length < 2) return;
                const x = parameters[parameters.length - 2], y = parameters[parameters.length - 1];
                const created = addAimConstraintToMachine(machine, {
                  rigId: rig.id, boneId: bone.id, targetXParameterId: x.id, targetYParameterId: y.id,
                });
                if (created) onUpdateMachine(created.machine, `Add Aim constraint "${created.createdConstraint.name}"`);
              }}>
              + Add Aim
            </button>
          </div>
          {(machine.aimConstraints?.length ?? 0) === 0 ? (
            <p class="sm-empty-hint">Aim rotates a hinge/free bone toward the X/Y target parameters.</p>
          ) : (
            <div class="sm-ik-constraint-list">
              {(machine.aimConstraints ?? []).map((constraint) => {
                const selectedRig = rigs.find((rig) => rig.id === constraint.rigId);
                const aimBones = (selectedRig?.bones ?? []).filter((bone) => bone.joint.type === 'hinge' || bone.joint.type === 'free');
                const parameters = machine.parameters.filter(
                  (p): p is Extract<StateMachineParameter, { type: 'number' }> => p.type === 'number',
                );
                const patch = (values: Partial<Omit<StateMachineAimConstraint, 'id'>>) =>
                  onUpdateMachine(updateAimConstraintInMachine(machine, constraint.id, values), `Update Aim "${constraint.name}"`);
                return (
                  <div class="sm-ik-constraint-card" key={constraint.id} data-testid={`sm-aim-constraint-${constraint.id}`}>
                    <div class="sm-ik-constraint-title">
                      <strong>{constraint.name}</strong>
                      <label class="sm-checkbox-label">
                        <input type="checkbox" aria-label={`Enable Aim ${constraint.name}`}
                          checked={constraint.enabled !== false} onChange={(event) => patch({ enabled: event.currentTarget.checked })} />
                        <span>On</span>
                      </label>
                    </div>
                    <label class="sm-field">
                      <span class="sm-field-label">Rig</span>
                      <select class="sm-select" aria-label={`Aim rig ${constraint.name}`} value={constraint.rigId}
                        onChange={(event) => {
                          const rig = rigs.find((item) => item.id === event.currentTarget.value);
                          const bone = resolveRigAimBone(rig);
                          patch({ rigId: event.currentTarget.value, ...(bone ? { boneId: bone.id } : {}) });
                        }}>
                        {rigs.map((rig) => <option value={rig.id} key={rig.id}>{rig.name}</option>)}
                      </select>
                    </label>
                    <label class="sm-field">
                      <span class="sm-field-label">Aim Bone</span>
                      <select class="sm-select" aria-label={`Aim bone ${constraint.name}`} value={constraint.boneId}
                        onChange={(event) => patch({ boneId: event.currentTarget.value })} disabled={!selectedRig}>
                        {aimBones.map((bone) => <option value={bone.id} key={bone.id}>{bone.name}</option>)}
                      </select>
                    </label>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Target X</span>
                        <select class="sm-select" aria-label={`Aim target X ${constraint.name}`} value={constraint.targetXParameterId}
                          onChange={(event) => patch({ targetXParameterId: event.currentTarget.value })}>
                          {parameters.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
                        </select>
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Target Y</span>
                        <select class="sm-select" aria-label={`Aim target Y ${constraint.name}`} value={constraint.targetYParameterId}
                          onChange={(event) => patch({ targetYParameterId: event.currentTarget.value })}>
                          {parameters.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
                        </select>
                      </label>
                    </div>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Offset (deg)</span>
                        <NumericTextInput class="sm-input sm-input-num" min={-3600} max={3600} step={0.1}
                          ariaLabel={`Aim offset ${constraint.name}`} value={constraint.offsetDeg ?? 0}
                          onValueChange={(value) => {
                            if (value !== null) patch({ offsetDeg: Math.max(-3600, Math.min(3600, value)) });
                          }} />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Weight</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0} max={1} step={0.05}
                          ariaLabel={`Aim weight ${constraint.name}`} value={constraint.weight ?? 1}
                          onValueChange={(value) => {
                            if (value !== null) patch({ weight: Math.max(0, Math.min(1, value)) });
                          }} />
                      </label>
                    </div>
                    <button type="button" class="mt-btn sm-btn-danger" aria-label={`Delete Aim ${constraint.name}`}
                      onClick={() => onUpdateMachine(removeAimConstraintFromMachine(machine, constraint.id), `Remove Aim "${constraint.name}"`)}>
                      Remove Aim
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section class="sm-ik-constraints" data-testid="sm-follow-constraints">
          <div class="sm-ik-constraints-heading">
            <div>
              <span class="sm-field-label">Follow Constraints</span>
              <span class="sm-field-hint">Drive one bone tail to a target with a one-bone solve.</span>
            </div>
            <button type="button" class="mt-btn sm-btn-compact" data-testid="sm-add-follow-constraint"
              disabled={rigs.length === 0 || machine.parameters.filter((p) => p.type === 'number').length < 2 ||
                (machine.followConstraints?.length ?? 0) >= 16 || !resolveRigFollowBone(rigs[0])}
              onClick={() => {
                const rig = rigs.find((candidate) => resolveRigFollowBone(candidate));
                const bone = resolveRigFollowBone(rig);
                const parameters = machine.parameters.filter(
                  (p): p is Extract<StateMachineParameter, { type: 'number' }> => p.type === 'number',
                );
                if (!rig || !bone || parameters.length < 2) return;
                const x = parameters[parameters.length - 2], y = parameters[parameters.length - 1];
                const created = addFollowConstraintToMachine(machine, {
                  rigId: rig.id, boneId: bone.id, targetXParameterId: x.id, targetYParameterId: y.id,
                });
                if (created) onUpdateMachine(created.machine, `Add Follow constraint "${created.createdConstraint.name}"`);
              }}>
              + Add Follow
            </button>
          </div>
          {(machine.followConstraints?.length ?? 0) === 0 ? (
            <p class="sm-empty-hint">Follow drives a selected bone endpoint to the X/Y target parameters.</p>
          ) : (
            <div class="sm-ik-constraint-list">
              {(machine.followConstraints ?? []).map((constraint) => {
                const selectedRig = rigs.find((rig) => rig.id === constraint.rigId);
                const followBones = (selectedRig?.bones ?? []).filter((bone) => bone.joint.type !== 'fixed');
                const parameters = machine.parameters.filter(
                  (p): p is Extract<StateMachineParameter, { type: 'number' }> => p.type === 'number',
                );
                const patch = (values: Partial<Omit<StateMachineFollowConstraint, 'id'>>) =>
                  onUpdateMachine(updateFollowConstraintInMachine(machine, constraint.id, values), `Update Follow "${constraint.name}"`);
                return (
                  <div class="sm-ik-constraint-card" key={constraint.id} data-testid={`sm-follow-constraint-${constraint.id}`}>
                    <div class="sm-ik-constraint-title">
                      <strong>{constraint.name}</strong>
                      <label class="sm-checkbox-label">
                        <input type="checkbox" aria-label={`Enable Follow ${constraint.name}`}
                          checked={constraint.enabled !== false} onChange={(event) => patch({ enabled: event.currentTarget.checked })} />
                        <span>On</span>
                      </label>
                    </div>
                    <label class="sm-field">
                      <span class="sm-field-label">Rig</span>
                      <select class="sm-select" aria-label={`Follow rig ${constraint.name}`} value={constraint.rigId}
                        onChange={(event) => {
                          const rig = rigs.find((item) => item.id === event.currentTarget.value);
                          const bone = resolveRigFollowBone(rig);
                          patch({ rigId: event.currentTarget.value, ...(bone ? { boneId: bone.id } : {}) });
                        }}>
                        {rigs.map((rig) => <option value={rig.id} key={rig.id}>{rig.name}</option>)}
                      </select>
                    </label>
                    <label class="sm-field">
                      <span class="sm-field-label">Follow Bone</span>
                      <select class="sm-select" aria-label={`Follow bone ${constraint.name}`} value={constraint.boneId}
                        onChange={(event) => patch({ boneId: event.currentTarget.value })} disabled={!selectedRig}>
                        {followBones.map((bone) => <option value={bone.id} key={bone.id}>{bone.name}</option>)}
                      </select>
                    </label>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Target X</span>
                        <select class="sm-select" aria-label={`Follow target X ${constraint.name}`} value={constraint.targetXParameterId}
                          onChange={(event) => patch({ targetXParameterId: event.currentTarget.value })}>
                          {parameters.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
                        </select>
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Target Y</span>
                        <select class="sm-select" aria-label={`Follow target Y ${constraint.name}`} value={constraint.targetYParameterId}
                          onChange={(event) => patch({ targetYParameterId: event.currentTarget.value })}>
                          {parameters.map((p) => <option value={p.id} key={p.id}>{p.name}</option>)}
                        </select>
                      </label>
                    </div>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Weight</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0} max={1} step={0.05}
                          ariaLabel={`Follow weight ${constraint.name}`} value={constraint.weight ?? 1}
                          onValueChange={(value) => {
                            if (value !== null) patch({ weight: Math.max(0, Math.min(1, value)) });
                          }} />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Iterations</span>
                        <input type="number" class="sm-input sm-input-num" min={1} max={128} step={1}
                          aria-label={`Follow iterations ${constraint.name}`} value={constraint.maxIterations ?? 24}
                          onChange={(event) => {
                            const value = Number.parseInt(event.currentTarget.value, 10);
                            if (Number.isFinite(value)) patch({ maxIterations: Math.max(1, Math.min(128, value)) });
                          }} />
                      </label>
                    </div>
                    <div class="sm-field-row">
                      <label class="sm-field">
                        <span class="sm-field-label">Tolerance (px)</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0.0001} max={10000} step={0.1}
                          ariaLabel={`Follow tolerance ${constraint.name}`} value={constraint.tolerancePx ?? 0.5}
                          onValueChange={(value) => {
                            if (value !== null) patch({ tolerancePx: Math.max(0.0001, Math.min(10000, value)) });
                          }} />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Damping</span>
                        <NumericTextInput class="sm-input sm-input-num" min={0.05} max={1} step={0.05}
                          ariaLabel={`Follow damping ${constraint.name}`} value={constraint.damping ?? 0.85}
                          onValueChange={(value) => {
                            if (value !== null) patch({ damping: Math.max(0.05, Math.min(1, value)) });
                          }} />
                      </label>
                    </div>
                    <button type="button" class="mt-btn sm-btn-danger" aria-label={`Delete Follow ${constraint.name}`}
                      onClick={() => onUpdateMachine(removeFollowConstraintFromMachine(machine, constraint.id), `Remove Follow "${constraint.name}"`)}>
                      Remove Follow
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {recentEvents.length > 0 && (
          <div class="sm-events-block">
            <span class="sm-field-label">Recent Runtime Events</span>
            <ul class="sm-events-list" data-testid="sm-events-list">
              {recentEvents.slice(0, 5).map((evt, idx) => (
                <li key={`${evt.type}-${idx}`} class="sm-event-item">
                  {evt.type === 'transition-start' &&
                    `→ ${formatNodeName(machine, evt.toStateId)}`}
                  {evt.type === 'transition-complete' &&
                    `✓ ${formatNodeName(machine, evt.toStateId)}`}
                  {evt.type === 'state-enter' &&
                    `Enter ${formatNodeName(machine, evt.stateId)}`}
                  {evt.type === 'state-exit' &&
                    `Exit ${formatNodeName(machine, evt.stateId)}`}
                  {evt.type === 'machine-exit' && 'Machine Exited'}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </aside>
  );
}
