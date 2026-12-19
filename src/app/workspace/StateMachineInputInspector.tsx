import type {
  AnimationStateMachine,
  StateMachineInputAction,
  StateMachineInputBinding,
  StateMachineInputConfig,
} from '../../core/document/types';
import { NumericTextInput } from './NumericTextInput';
import { updateMachineMeta } from './stateMachineEditorModel';
import {
  createDefaultStateMachineInputConfig,
  STATE_MACHINE_INPUT_ACTIONS,
  updateStateMachineGamepadAxis,
  updateStateMachineGamepadAxisSettings,
  updateStateMachineGamepadButton,
  updateStateMachineGamepadIndex,
  updateStateMachineInputParameter,
  updateStateMachineKeyboardBinding,
} from './stateMachineInputEditorModel';

export interface StateMachineInputInspectorProps {
  readonly machine: AnimationStateMachine;
  readonly onUpdateMachine: (
    nextMachine: AnimationStateMachine,
    description?: string,
    coalesceKey?: string,
  ) => void;
}

function parseOptionalInteger(value: string): number | null {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function getGamepadBinding(
  bindings: readonly StateMachineInputBinding[],
  action: StateMachineInputAction,
) {
  const definition = STATE_MACHINE_INPUT_ACTIONS.find((entry) => entry.id === action);
  return definition?.isAxis
    ? bindings.find(
        (binding): binding is Extract<StateMachineInputBinding, { device: 'gamepad-axis' }> =>
          binding.device === 'gamepad-axis',
      )
    : bindings.find(
        (binding): binding is Extract<StateMachineInputBinding, { device: 'gamepad-button' }> =>
          binding.device === 'gamepad-button',
      );
}

export function StateMachineInputInspector({
  machine,
  onUpdateMachine,
}: StateMachineInputInspectorProps) {
  const inputConfig = machine.input ?? null;
  const inputEnabled = inputConfig?.enabled === true;

  const saveInputConfig = (
    nextConfig: StateMachineInputConfig,
    description: string,
    coalesceKey = `sm-input:${machine.id}`,
  ) => {
    onUpdateMachine(updateMachineMeta(machine, { input: nextConfig }), description, coalesceKey);
  };

  const updateAction = (
    action: StateMachineInputAction,
    update: (config: StateMachineInputConfig) => StateMachineInputConfig,
    description: string,
  ) => {
    const current = inputConfig ?? createDefaultStateMachineInputConfig();
    saveInputConfig(update(current), description, `sm-input:${machine.id}:${action}`);
  };

  return (
    <section class="sm-ik-constraints" data-testid="sm-character-input-settings">
      <div class="sm-ik-constraints-heading">
        <div>
          <span class="sm-field-label">Character Input</span>
          <span class="sm-field-hint">Keyboard and gamepad actions mapped to stable State Machine parameter IDs.</span>
        </div>
        <label class="sm-checkbox-label">
          <input
            type="checkbox"
            aria-label="Enable Character Input"
            data-testid="sm-input-enabled"
            checked={inputEnabled}
            onChange={(event) => {
              const current = inputConfig ?? createDefaultStateMachineInputConfig();
              saveInputConfig(
                { ...current, enabled: event.currentTarget.checked },
                event.currentTarget.checked ? 'Enable Character Input' : 'Disable Character Input',
              );
            }}
          />
          <span>Enabled</span>
        </label>
      </div>
      {inputEnabled && inputConfig && (
        <details class="sm-physics-advanced">
          <summary class="sm-field-label">Action Bindings &amp; Parameter Routing</summary>
          <span class="sm-field-hint">Keyboard fields use KeyboardEvent.code values such as KeyA, Space, or ShiftLeft. Button actions accept comma-separated alternatives. Explicit input bindings take precedence over legacy Physics keys for the same action.</span>
          {STATE_MACHINE_INPUT_ACTIONS.map((action) => {
            const bindings = inputConfig.bindings[action.id] ?? [];
            const keyboardBindings = bindings.filter(
              (binding): binding is Extract<StateMachineInputBinding, { device: 'keyboard' }> =>
                binding.device === 'keyboard',
            );
            const negativeCode = keyboardBindings.find((binding) => binding.value === -1)?.code ?? '';
            const positiveCode = keyboardBindings.find((binding) => (binding.value ?? 1) === 1)?.code ?? '';
            const singleCode = keyboardBindings.map((binding) => binding.code).join(', ');
            const gamepadBinding = getGamepadBinding(bindings, action.id);
            const allowedParameters = machine.parameters.filter((parameter) =>
              action.isAxis
                ? parameter.type === 'number'
                : parameter.type === 'boolean' || parameter.type === 'trigger',
            );
            const mappedParameterId = inputConfig.parameterMap[action.id] ?? '';
            return (
              <div class="sm-input-action" key={action.id} data-testid={`sm-input-action-${action.id}`}>
                <strong class="sm-field-label">{action.label}</strong>
                <div class="sm-input-action-fields">
                  {action.isAxis ? (
                    <>
                      <label class="sm-field">
                        <span class="sm-field-label">Negative Key</span>
                        <input
                          type="text"
                          class="sm-input"
                          aria-label={`${action.label} negative key`}
                          data-testid={`sm-input-key-${action.id}-negative`}
                          maxLength={64}
                          placeholder="e.g. KeyA"
                          value={negativeCode}
                          onInput={(event) => updateAction(
                            action.id,
                            (config) => updateStateMachineKeyboardBinding(config, action.id, 0, event.currentTarget.value),
                            `Update ${action.label} negative key`,
                          )}
                        />
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Positive Key</span>
                        <input
                          type="text"
                          class="sm-input"
                          aria-label={`${action.label} positive key`}
                          data-testid={`sm-input-key-${action.id}-positive`}
                          maxLength={64}
                          placeholder="e.g. KeyD"
                          value={positiveCode}
                          onInput={(event) => updateAction(
                            action.id,
                            (config) => updateStateMachineKeyboardBinding(config, action.id, 1, event.currentTarget.value),
                            `Update ${action.label} positive key`,
                          )}
                        />
                      </label>
                    </>
                  ) : (
                    <label class="sm-field">
                      <span class="sm-field-label">Keyboard Key</span>
                      <input
                        type="text"
                        class="sm-input"
                        aria-label={`${action.label} keyboard key`}
                        data-testid={`sm-input-key-${action.id}`}
                        maxLength={64}
                        placeholder="e.g. Space"
                        value={singleCode}
                        onInput={(event) => updateAction(
                          action.id,
                          (config) => updateStateMachineKeyboardBinding(config, action.id, 0, event.currentTarget.value),
                          `Update ${action.label} keyboard key`,
                        )}
                      />
                    </label>
                  )}
                  <label class="sm-field">
                    <span class="sm-field-label">{action.isAxis ? 'Gamepad Axis' : 'Gamepad Button'}</span>
                    <input
                      type="number"
                      class="sm-input"
                      aria-label={`${action.label} gamepad ${action.isAxis ? 'axis' : 'button'}`}
                      data-testid={`sm-input-gamepad-${action.id}`}
                      min={0}
                      max={action.isAxis ? 31 : 63}
                      step={1}
                      placeholder="None"
                      value={gamepadBinding
                        ? String(action.isAxis && gamepadBinding.device === 'gamepad-axis'
                          ? gamepadBinding.axis
                          : !action.isAxis && gamepadBinding.device === 'gamepad-button'
                            ? gamepadBinding.button
                            : '')
                        : ''}
                      onInput={(event) => {
                        const nextValue = parseOptionalInteger(event.currentTarget.value);
                        updateAction(
                          action.id,
                          (config) => action.isAxis
                            ? updateStateMachineGamepadAxis(config, action.id, nextValue)
                            : updateStateMachineGamepadButton(config, action.id, nextValue),
                          `Update ${action.label} gamepad binding`,
                        );
                      }}
                    />
                  </label>
                  {gamepadBinding && (
                    <label class="sm-field">
                      <span class="sm-field-label">Gamepad Index</span>
                      <input
                        type="number"
                        class="sm-input"
                        aria-label={`${action.label} gamepad index`}
                        data-testid={`sm-input-gamepad-index-${action.id}`}
                        min={0}
                        max={15}
                        step={1}
                        placeholder="Any"
                        value={gamepadBinding.gamepadIndex === undefined ? '' : String(gamepadBinding.gamepadIndex)}
                        onInput={(event) => {
                          const nextValue = parseOptionalInteger(event.currentTarget.value);
                          updateAction(
                            action.id,
                            (config) => updateStateMachineGamepadIndex(config, action.id, nextValue),
                            `Update ${action.label} gamepad index`,
                          );
                        }}
                      />
                    </label>
                  )}
                  {action.isAxis && gamepadBinding?.device === 'gamepad-axis' && (
                    <>
                      <label class="sm-field">
                        <span class="sm-field-label">Deadzone</span>
                        <NumericTextInput
                          class="sm-input"
                          ariaLabel={`${action.label} gamepad deadzone`}
                          testId={`sm-input-deadzone-${action.id}`}
                          min={0}
                          max={0.95}
                          step={0.01}
                          value={gamepadBinding.deadzone ?? 0.16}
                          onValueChange={(value) => {
                            if (value === null) return;
                            updateAction(
                              action.id,
                              (config) => updateStateMachineGamepadAxisSettings(config, action.id, { deadzone: value }),
                              `Update ${action.label} gamepad deadzone`,
                            );
                          }}
                        />
                      </label>
                      <label class="sm-checkbox-label">
                        <input
                          type="checkbox"
                          aria-label={`Invert ${action.label} gamepad axis`}
                          data-testid={`sm-input-invert-${action.id}`}
                          checked={gamepadBinding.invert === true}
                          onChange={(event) => updateAction(
                            action.id,
                            (config) => updateStateMachineGamepadAxisSettings(config, action.id, { invert: event.currentTarget.checked }),
                            `Update ${action.label} gamepad axis direction`,
                          )}
                        />
                        <span>Invert axis</span>
                      </label>
                      <label class="sm-field">
                        <span class="sm-field-label">Axis Direction</span>
                        <select
                          class="sm-select"
                          aria-label={`${action.label} gamepad axis direction`}
                          data-testid={`sm-input-direction-${action.id}`}
                          value={gamepadBinding.direction === -1 ? 'negative' : gamepadBinding.direction === 1 ? 'positive' : 'both'}
                          onChange={(event) => updateAction(
                            action.id,
                            (config) => updateStateMachineGamepadAxisSettings(config, action.id, {
                              direction: event.currentTarget.value === 'negative'
                                ? -1
                                : event.currentTarget.value === 'positive'
                                  ? 1
                                  : null,
                            }),
                            `Update ${action.label} gamepad axis direction`,
                          )}
                        >
                          <option value="both">Both directions</option>
                          <option value="negative">Negative only</option>
                          <option value="positive">Positive only</option>
                        </select>
                      </label>
                    </>
                  )}
                  <label class="sm-field">
                    <span class="sm-field-label">State Machine Parameter</span>
                    <select
                      class="sm-select"
                      aria-label={`${action.label} parameter mapping`}
                      data-testid={`sm-input-parameter-${action.id}`}
                      value={mappedParameterId}
                      onChange={(event) => updateAction(
                        action.id,
                        (config) => updateStateMachineInputParameter(config, action.id, event.currentTarget.value),
                        `Map ${action.label} input`,
                      )}
                    >
                      <option value="">Not mapped</option>
                      {allowedParameters.map((parameter) => (
                        <option key={parameter.id} value={parameter.id}>
                          {parameter.name} ({parameter.type})
                        </option>
                      ))}
                    </select>
                  </label>
                  {allowedParameters.length === 0 && (
                    <span class="sm-field-hint">Add a {action.isAxis ? 'Number' : 'Boolean or Trigger'} parameter before mapping this action.</span>
                  )}
                </div>
              </div>
            );
          })}
        </details>
      )}
    </section>
  );
}
