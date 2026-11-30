import type { JSX } from 'preact';
import type { LogicValueType } from '../../../../core/document/types';
import { renderVariablePicker } from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';

const UPDATE_OPERATIONS_BY_TYPE: Record<LogicValueType, readonly { value: string; label: string }[]> = {
  number: [
    { value: 'set', label: 'Set' },
    { value: 'increment', label: 'Increment' },
    { value: 'cycle', label: 'Cycle values' },
    { value: 'reset', label: 'Reset to initial' },
  ],
  boolean: [
    { value: 'set', label: 'Set' },
    { value: 'reset', label: 'Reset to initial' },
  ],
  string: [
    { value: 'set', label: 'Set' },
    { value: 'cycle', label: 'Cycle values' },
    { value: 'reset', label: 'Reset to initial' },
  ],
  list: [
    { value: 'push', label: 'Push item' },
    { value: 'remove', label: 'Remove item / index' },
    { value: 'set', label: 'Replace list (JSON)' },
    { value: 'reset', label: 'Reset to initial' },
  ],
  object: [
    { value: 'set-property', label: 'Set property (path)' },
    { value: 'set', label: 'Replace object (JSON)' },
    { value: 'reset', label: 'Reset to initial' },
  ],
};

export function renderStateNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const {
    node,
    variableId,
    availableVariables,
    onChangeTab,
    onUpdateNodeData,
  } = ctx;

  switch (node.type) {
    case 'state.get':
      return renderVariablePicker(ctx);

    case 'state.toggle': {
      const booleanVariables = availableVariables.filter((item) => item.valueType === 'boolean');
      const usingPrivateMemory = variableId.trim() === '';
      return (
        <div class="nl-field-group" data-testid="nl-toggle-state-fields">
          <div class="nl-private-mem-badge">
            <strong>{usingPrivateMemory ? 'Private Node Memory (Boolean)' : 'Shared Global Variable (Boolean)'}</strong>
            <span>
              {usingPrivateMemory
                ? 'Target-bound per origin layer — persists across clicks without declaring a global variable.'
                : 'Synced to a shared boolean variable so separate flows can read the same state.'}
            </span>
          </div>

          {usingPrivateMemory && (
            <label class="nl-field">
              <span>Initial boolean value</span>
              <select
                class="select-field"
                aria-label="Initial boolean value"
                value={String(Boolean(node.data.initialValue))}
                onChange={(event) =>
                  onUpdateNodeData(node.id, { initialValue: event.currentTarget.value === 'true' })
                }
              >
                <option value="false">false (off)</option>
                <option value="true">true (on)</option>
              </select>
            </label>
          )}

          <label class="nl-field">
            <span>Shared boolean variable (optional)</span>
            <select
              class="select-field"
              aria-label="Shared boolean variable (optional)"
              value={variableId}
              onChange={(event) => onUpdateNodeData(node.id, { variableId: event.currentTarget.value })}
            >
              <option value="">None — Private Memory (Default)</option>
              {booleanVariables.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} (boolean)
                </option>
              ))}
            </select>
          </label>
          <p class="nl-inspector-hint">
            Toggle State strictly stores boolean values and publishes <code>value</code> &amp; <code>previous</code> directly to downstream pipeline nodes.
          </p>
        </div>
      );
    }

    case 'state.update': {
      const selectedVar = availableVariables.find((item) => item.id === variableId);
      const varType: LogicValueType = selectedVar?.valueType ?? 'string';
      const allowedOps = UPDATE_OPERATIONS_BY_TYPE[varType];
      const currentOp = typeof node.data.operation === 'string' ? node.data.operation : allowedOps[0].value;
      const effectiveOp = allowedOps.some((op) => op.value === currentOp) ? currentOp : allowedOps[0].value;
      const removeMode: 'value' | 'index' =
        node.data.removeMode === 'index'
          ? 'index'
          : node.data.removeMode === 'value'
            ? 'value'
            : typeof node.data.value === 'number'
              ? 'index'
              : 'value';

      return (
        <>
          <div class="nl-field-group">
            <label class="nl-field">
              <span>Variable</span>
              <select
                class="select-field"
                aria-label="State variable to update"
                value={variableId}
                onChange={(event) => {
                  const nextId = event.currentTarget.value;
                  const nextVar = availableVariables.find((v) => v.id === nextId);
                  const nextAllowed = nextVar ? UPDATE_OPERATIONS_BY_TYPE[nextVar.valueType] : allowedOps;
                  const nextOp = nextAllowed.some((op) => op.value === currentOp)
                    ? currentOp
                    : nextAllowed[0].value;
                  onUpdateNodeData(node.id, { variableId: nextId, operation: nextOp });
                }}
              >
                <option value="">Select variable…</option>
                {availableVariables.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.valueType})
                  </option>
                ))}
              </select>
            </label>
            {availableVariables.length === 0 && (
              <button type="button" class="nl-inline-link" onClick={() => onChangeTab('variables')}>
                + Declare a state variable
              </button>
            )}
          </div>

          <label class="nl-field">
            <span>Operation ({selectedVar ? selectedVar.valueType : 'dynamic'})</span>
            <select
              class="select-field"
              aria-label="Update operation"
              value={effectiveOp}
              onChange={(event) => {
                const nextOp = event.currentTarget.value;
                if (nextOp === 'remove' && varType === 'list') {
                  onUpdateNodeData(node.id, { operation: nextOp, removeMode });
                  return;
                }
                onUpdateNodeData(node.id, { operation: nextOp });
              }}
            >
              {allowedOps.map((op) => (
                <option key={op.value} value={op.value}>{op.label}</option>
              ))}
            </select>
          </label>

          {effectiveOp === 'remove' && varType === 'list' && (
            <label class="nl-field">
              <span>Remove mode</span>
              <select
                class="select-field"
                aria-label="List remove mode"
                value={removeMode}
                onChange={(event) => {
                  const nextMode = event.currentTarget.value === 'index' ? 'index' : 'value';
                  if (nextMode === 'index') {
                    const cur = node.data.value;
                    let nextIndex: number | null = null;
                    if (typeof cur === 'number' && Number.isInteger(cur) && cur >= 0) {
                      nextIndex = cur;
                    } else if (typeof cur === 'string' && /^\d+$/.test(cur.trim())) {
                      const parsed = Number(cur.trim());
                      if (Number.isSafeInteger(parsed) && parsed >= 0) nextIndex = parsed;
                    }
                    onUpdateNodeData(node.id, { removeMode: 'index', value: nextIndex });
                  } else {
                    const cur = node.data.value;
                    onUpdateNodeData(node.id, {
                      removeMode: 'value',
                      value: cur === null || cur === undefined ? '' : String(cur),
                    });
                  }
                }}
              >
                <option value="value">Remove by Value</option>
                <option value="index">Remove by Index</option>
              </select>
            </label>
          )}

          {effectiveOp === 'increment' && (
            <div class="nl-field-grid">
              <label class="nl-field">
                <span>Step</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  value={typeof node.data.step === 'number' ? node.data.step : 1}
                  onInput={(event) => {
                    const next = Number(event.currentTarget.value);
                    onUpdateNodeData(node.id, { step: Number.isFinite(next) ? next : 1 });
                  }}
                />
              </label>
              <label class="nl-field">
                <span>Min</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  placeholder="none"
                  value={typeof node.data.min === 'number' ? node.data.min : ''}
                  onInput={(event) => {
                    const raw = event.currentTarget.value.trim();
                    const parsed = raw === '' ? null : Number(raw);
                    onUpdateNodeData(node.id, { min: parsed !== null && Number.isFinite(parsed) ? parsed : null });
                  }}
                />
              </label>
              <label class="nl-field">
                <span>Max</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  placeholder="none"
                  value={typeof node.data.max === 'number' ? node.data.max : ''}
                  onInput={(event) => {
                    const raw = event.currentTarget.value.trim();
                    const parsed = raw === '' ? null : Number(raw);
                    onUpdateNodeData(node.id, { max: parsed !== null && Number.isFinite(parsed) ? parsed : null });
                  }}
                />
              </label>
            </div>
          )}

          {effectiveOp === 'set-property' && (
            <label class="nl-field">
              <span>Property path</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. user.name or theme"
                value={typeof node.data.propertyPath === 'string' ? node.data.propertyPath : ''}
                onInput={(event) => onUpdateNodeData(node.id, { propertyPath: event.currentTarget.value })}
              />
            </label>
          )}

          {effectiveOp === 'cycle' && (
            <label class="nl-field">
              <span>Cycle list (comma-separated)</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. small, medium, large"
                value={typeof node.data.cycleValues === 'string' ? node.data.cycleValues : ''}
                onInput={(event) => onUpdateNodeData(node.id, { cycleValues: event.currentTarget.value })}
              />
            </label>
          )}

          {(effectiveOp === 'set' || effectiveOp === 'push' || effectiveOp === 'remove' || effectiveOp === 'set-property') && (
            <label class="nl-field">
              <span>
                {effectiveOp === 'push'
                  ? 'Item to push (fallback if Value unwired)'
                  : effectiveOp === 'remove'
                    ? removeMode === 'index'
                      ? 'Index to remove (0-based, fallback if Value unwired)'
                      : 'Value to remove (fallback if Value unwired)'
                    : effectiveOp === 'set-property'
                      ? 'New property value (fallback)'
                      : 'Fallback value (when Value port is unwired)'}
              </span>
              {varType === 'boolean' && effectiveOp === 'set' ? (
                <select
                  class="select-field"
                  value={String(Boolean(node.data.value))}
                  onChange={(event) => onUpdateNodeData(node.id, { value: event.currentTarget.value === 'true' })}
                >
                  <option value="true">true</option>
                  <option value="false">false</option>
                </select>
              ) : varType === 'number' && effectiveOp === 'set' ? (
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  value={typeof node.data.value === 'number' ? node.data.value : 0}
                  onInput={(event) => {
                    const next = Number(event.currentTarget.value);
                    onUpdateNodeData(node.id, { value: Number.isFinite(next) ? next : 0 });
                  }}
                />
              ) : varType === 'list' && effectiveOp === 'remove' && removeMode === 'index' ? (
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  aria-label="Index to remove"
                  placeholder="0"
                  value={typeof node.data.value === 'number' && Number.isFinite(node.data.value) ? node.data.value : ''}
                  onInput={(event) => {
                    const raw = event.currentTarget.value.trim();
                    if (raw === '') {
                      onUpdateNodeData(node.id, { removeMode: 'index', value: null });
                      return;
                    }
                    const next = Number(raw);
                    onUpdateNodeData(node.id, {
                      removeMode: 'index',
                      value: Number.isFinite(next) ? next : null,
                    });
                  }}
                />
              ) : (
                <input
                  class="nl-input"
                  type="text"
                  aria-label={effectiveOp === 'remove' ? 'Value to remove' : undefined}
                  placeholder={varType === 'list' && effectiveOp === 'set' ? '["a","b"]' : varType === 'object' && effectiveOp === 'set' ? '{"key":"val"}' : ''}
                  value={node.data.value === null || node.data.value === undefined ? '' : String(node.data.value)}
                  onInput={(event) =>
                    onUpdateNodeData(
                      node.id,
                      effectiveOp === 'remove' && varType === 'list'
                        ? { removeMode: 'value', value: event.currentTarget.value }
                        : { value: event.currentTarget.value },
                    )
                  }
                />
              )}
            </label>
          )}
        </>
      );
    }

    // Legacy v1 state nodes
    case 'state.set':
      return (
        <>
          {renderVariablePicker(ctx)}
          <label class="nl-field">
            <span>Fallback value</span>
            <input
              class="nl-input"
              type="text"
              value={node.data.value === null || node.data.value === undefined ? '' : String(node.data.value)}
              onInput={(event) => onUpdateNodeData(node.id, { value: event.currentTarget.value })}
            />
          </label>
        </>
      );

    case 'state.increment':
      return (
        <>
          {renderVariablePicker(ctx, 'number')}
          <label class="nl-field">
            <span>Step</span>
            <input
              class="nl-input nl-tabular"
              type="number"
              value={typeof node.data.step === 'number' ? node.data.step : 1}
              onInput={(event) => onUpdateNodeData(node.id, { step: Number(event.currentTarget.value) || 1 })}
            />
          </label>
        </>
      );

    default:
      return null;
  }
}
