import type { JSX } from 'preact';
import type { LogicValueType } from '../../../../core/document/types';
import {
  parsePipelineRef,
  type LogicPortDataType,
} from '../../../../engines/prototype';
import type { NodeLogicFieldContext } from './types';

/**
 * Dynamic Scoped Data Picker: shows only outputs from actively connected
 * upstream nodes (cycle-safe), plus a clear diagnostic state if a saved ref
 * became disconnected after unplugging a wire.
 */
export function renderScopedDataPicker(
  ctx: NodeLogicFieldContext,
  label: string,
  refField: 'pipelineRef' | 'leftRef' | 'rightRef',
  allowedTypes?: readonly LogicPortDataType[],
): JSX.Element {
  const { node, upstreamOutputs, onUpdateNodeData } = ctx;
  const currentRef = typeof node.data[refField] === 'string' ? node.data[refField] : '';
  const filteredOutputs = allowedTypes
    ? upstreamOutputs.filter(
        (opt) =>
          opt.valueType === 'any'
          || allowedTypes.includes(opt.valueType)
          || opt.refKey === currentRef,
      )
    : upstreamOutputs;
  const isDisconnected =
    currentRef !== '' && !upstreamOutputs.some((opt) => opt.refKey === currentRef);
  const parsedSaved = parsePipelineRef(currentRef);

  return (
    <div class="nl-scoped-picker" data-testid={`nl-scoped-picker-${refField}`}>
      <label class="nl-field">
        <span>{label}</span>
        <select
          class={`select-field ${isDisconnected ? 'is-disconnected' : ''}`}
          aria-label={label}
          value={currentRef}
          onChange={(event) =>
            onUpdateNodeData(node.id, { [refField]: event.currentTarget.value })
          }
        >
          <option value="">Manual / Literal (or wired port)</option>
          {filteredOutputs.map((opt) => (
            <option key={opt.refKey} value={opt.refKey}>
              {opt.label} ({opt.valueType})
            </option>
          ))}
          {isDisconnected && (
            <option value={currentRef}>
              ⚠ Disconnected ({parsedSaved ? parsedSaved.field : currentRef})
            </option>
          )}
        </select>
      </label>
      {isDisconnected ? (
        <span class="nl-scoped-disconnected">
          Referenced upstream node is disconnected. Reconnect wire or clear selection — see Node Diagnostics.
        </span>
      ) : filteredOutputs.length === 0 ? (
        <span class="nl-scoped-empty-hint">
          Connect upstream nodes (e.g. Toggle State, Condition) to pick their outputs here.
        </span>
      ) : null}
    </div>
  );
}

export function renderVariablePicker(
  ctx: NodeLogicFieldContext,
  filterType?: LogicValueType,
): JSX.Element {
  const { node, variableId, availableVariables, onUpdateNodeData, onChangeTab } = ctx;
  const candidates = filterType
    ? availableVariables.filter((item) => item.valueType === filterType)
    : availableVariables;
  return (
    <div class="nl-field-group">
      <label class="nl-field">
        <span>Variable{filterType ? ` (${filterType})` : ''}</span>
        <select
          class="select-field"
          value={variableId}
          onChange={(event) => onUpdateNodeData(node.id, { variableId: event.currentTarget.value })}
        >
          <option value="">Select variable…</option>
          {candidates.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.valueType})
            </option>
          ))}
        </select>
      </label>
      {candidates.length === 0 && (
        <button
          type="button"
          class="nl-inline-link"
          onClick={() => onChangeTab('variables')}
        >
          + Declare a {filterType ?? 'state'} variable
        </button>
      )}
    </div>
  );
}

/** Shared live HTTP proxy test button and result readout used by External Data Source and HTTP Request nodes. */
export function renderLiveProxyTestBox(
  ctx: NodeLogicFieldContext,
  onTriggerTest: () => void,
): JSX.Element {
  const { node, liveTestState } = ctx;
  const isTesting = liveTestState?.nodeId === node.id && liveTestState.loading;
  return (
    <div class="nl-live-http-test">
      <button
        type="button"
        class="nl-secondary-btn"
        disabled={isTesting}
        onClick={onTriggerTest}
      >
        {isTesting ? 'Testing via Proxy…' : 'Test Live Request'}
      </button>
      {liveTestState?.nodeId === node.id && !liveTestState.loading && (
        <div class={`nl-live-http-result ${liveTestState.ok ? 'is-ok' : 'is-err'}`} data-testid="nl-live-http-result">
          <div class="nl-live-http-result-head">
            <strong>{liveTestState.ok ? `HTTP ${liveTestState.status ?? 200}` : `Error (${liveTestState.status ?? 'Blocked'})`}</strong>
            {typeof liveTestState.durationMs === 'number' && <span>{liveTestState.durationMs}ms</span>}
          </div>
          {liveTestState.authMode === 'session-token' && (
            <p class="nl-hint">Used Session-Only Local Test Token (in-memory only).</p>
          )}
          {liveTestState.error ? (
            <p class="nl-live-http-result-msg">{liveTestState.error}</p>
          ) : (
            <pre class="nl-live-http-result-pre">{liveTestState.preview || '(empty response)'}</pre>
          )}
        </div>
      )}
    </div>
  );
}
