import type { JSX } from 'preact';
import type {
  DesignNode,
  LogicGraph,
  LogicValueType,
} from '../../../../core/document/types';
import {
  getSessionNetworkTestToken,
  parsePipelineRef,
  parseSafeRuntimeHeaders,
  type LogicPortDataType,
  type PipelineOriginChildRef,
} from '../../../../engines/prototype';
import type { LiveProxyTestState, NodeLogicFieldContext } from './types';

export function parseLooseValue(raw: string): string | number {
  const trimmed = raw.trim();
  if (trimmed !== '' && Number.isFinite(Number(trimmed))) {
    return Number(trimmed);
  }
  return raw;
}

export async function executeLiveProxyTest(params: {
  readonly nodeId: string;
  readonly graph: LogicGraph | null;
  readonly rawUrl: string;
  readonly method: string;
  readonly body?: string;
  readonly useAuth?: boolean;
  readonly setLiveTestState: (state: LiveProxyTestState | null) => void;
}): Promise<void> {
  const { nodeId, graph, rawUrl, method, body, useAuth, setLiveTestState } = params;
  const baseUrl = graph?.networkSettings?.baseUrl?.trim() ?? '';
  const trimmed = rawUrl.trim();
  const resolvedUrl =
    /^https?:\/\//i.test(trimmed)
      ? trimmed
      : baseUrl
        ? `${baseUrl.replace(/\/+$/, '')}/${trimmed.replace(/^\/+/, '')}`
        : trimmed;

  const safeGlobalHeaders = parseSafeRuntimeHeaders(graph?.networkSettings?.globalHeaders);
  const authSecretRef = graph?.networkSettings?.authSecretRef?.trim() ?? '';
  const sessionTestToken = graph ? getSessionNetworkTestToken(graph.id, authSecretRef).trim() : '';

  const requestHeaders: Record<string, string> = { ...(safeGlobalHeaders ?? {}) };
  let authMode: 'session-token' | 'server-secret' | 'none' = 'none';
  let effectiveAuthSecretRef: string | undefined;

  if (useAuth && sessionTestToken) {
    // Strictly session-only in-memory token used ONLY for this live test request when auth is enabled.
    requestHeaders.Authorization = /^(?:Bearer|Basic|Token)\s+/i.test(sessionTestToken)
      ? sessionTestToken
      : `Bearer ${sessionTestToken}`;
    authMode = 'session-token';
  } else if (useAuth && authSecretRef) {
    effectiveAuthSecretRef = authSecretRef;
    authMode = 'server-secret';
  }

  setLiveTestState({ nodeId, loading: true, authMode });
  try {
    const response = await fetch('/api/logic/http-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: resolvedUrl,
        method,
        ...(Object.keys(requestHeaders).length > 0 ? { headers: requestHeaders } : {}),
        ...(body && method !== 'GET' && method !== 'HEAD' ? { body } : {}),
        ...(effectiveAuthSecretRef ? { authSecretRef: effectiveAuthSecretRef } : {}),
      }),
    });
    const text = await response.text();
    let json: {
      status?: number;
      ok?: boolean;
      durationMs?: number;
      data?: unknown;
      error?: string;
    };
    try {
      json = JSON.parse(text) as {
        status?: number;
        ok?: boolean;
        durationMs?: number;
        data?: unknown;
        error?: string;
      };
    } catch {
      json = {
        status: response.status,
        ok: false,
        error: `Proxy returned non-JSON HTTP ${response.status}.`,
      };
    }
    const rawPreview =
      json.data !== undefined && json.data !== null
        ? (typeof json.data === 'string' ? json.data : JSON.stringify(json.data, null, 2))
        : '';
    setLiveTestState({
      nodeId,
      loading: false,
      status: json.status ?? response.status,
      ok: Boolean(json.ok),
      durationMs: json.durationMs,
      preview: rawPreview.slice(0, 600),
      error: json.error,
      authMode,
    });
  } catch (err) {
    setLiveTestState({
      nodeId,
      loading: false,
      ok: false,
      error: err instanceof Error ? err.message : 'Proxy request failed.',
      authMode,
    });
  }
}

export function renderAstTargetPicker(
  ctx: NodeLogicFieldContext,
  label: string,
  candidates: readonly DesignNode[],
): JSX.Element {
  const { node, targetNodeId, onUpdateNodeData } = ctx;
  return (
    <label class="nl-field">
      <span>{label}</span>
      <select
        class="select-field"
        value={targetNodeId}
        onChange={(event) => onUpdateNodeData(node.id, { targetNodeId: event.currentTarget.value })}
      >
        <option value="">Select layer…</option>
        {candidates.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name} ({item.type})
          </option>
        ))}
      </select>
    </label>
  );
}

/**
 * Scoped Pipeline target selector: defaults to `Inherit from Pipeline`
 * (allowing Origin or any direct/nested Child of an upstream Group/Component)
 * with an explicit `Override Target` toggle for manual layer selection.
 */
export function renderPipelineTargetField(
  ctx: NodeLogicFieldContext,
  label: string,
  overrideCandidates: readonly DesignNode[],
): JSX.Element {
  const { node, targetMode, pipelineChildId, upstreamOrigins, onUpdateNodeData } = ctx;
  const primaryOrigin = upstreamOrigins[0] ?? null;
  const allChildren: PipelineOriginChildRef[] = [];
  const seenChildIds = new Set<string>();
  for (const origin of upstreamOrigins) {
    for (const child of origin.children ?? []) {
      if (seenChildIds.has(child.id)) continue;
      seenChildIds.add(child.id);
      allChildren.push(child);
    }
  }
  const missingSavedChild =
    pipelineChildId !== '' && !seenChildIds.has(pipelineChildId);

  return (
    <div class="nl-pipeline-target-box" data-testid="nl-pipeline-target-box">
      <div class="nl-field">
        <span>Target resolution</span>
        <div class="nl-target-mode-toggle" role="group" aria-label="Target resolution mode">
          <button
            type="button"
            class={`nl-target-mode-btn ${targetMode === 'pipeline' ? 'is-active' : ''}`}
            aria-pressed={targetMode === 'pipeline'}
            title="Inherit from Pipeline"
            onClick={() => onUpdateNodeData(node.id, { targetMode: 'pipeline' })}
          >
            Inherit Pipeline
          </button>
          <button
            type="button"
            class={`nl-target-mode-btn ${targetMode === 'override' ? 'is-active' : ''}`}
            aria-pressed={targetMode === 'override'}
            title="Override Target"
            onClick={() => onUpdateNodeData(node.id, { targetMode: 'override' })}
          >
            Override Target
          </button>
        </div>
      </div>

      {targetMode === 'pipeline' ? (
        primaryOrigin ? (
          <>
            <div class="nl-pipeline-origin-chip">
              <strong>Origin: {primaryOrigin.name}</strong>
              <span>
                {primaryOrigin.type}
                {allChildren.length > 0 ? ` · ${allChildren.length} children` : ''}
                {upstreamOrigins.length > 1 ? ` · +${upstreamOrigins.length - 1} more` : ''}
              </span>
            </div>
            <label class="nl-field">
              <span>Pipeline layer (Origin or Child)</span>
              <select
                class={`select-field ${missingSavedChild ? 'is-disconnected' : ''}`}
                aria-label="Pipeline target layer"
                value={pipelineChildId}
                onChange={(event) =>
                  onUpdateNodeData(node.id, { pipelineChildId: event.currentTarget.value })
                }
              >
                <option value="">
                  Origin · {primaryOrigin.name} ({primaryOrigin.type})
                </option>
                {allChildren.map((child) => (
                  <option key={child.id} value={child.id}>
                    Child · {child.name} ({child.type})
                  </option>
                ))}
                {missingSavedChild && (
                  <option value={pipelineChildId}>
                    ⚠ Missing child ({pipelineChildId})
                  </option>
                )}
              </select>
            </label>
          </>
        ) : (
          <div class="nl-pipeline-origin-chip is-disconnected">
            <strong>No upstream pipeline origin</strong>
            <span>
              Connect an upstream Event (e.g. On Click) or switch to Override Target.
            </span>
          </div>
        )
      ) : (
        renderAstTargetPicker(ctx, label, overrideCandidates)
      )}
    </div>
  );
}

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

/** Built-in controls shared across all 8 Event nodes (+ legacy On Page Load): Once, Debounce (ms), Throttle (ms). */
export function renderEventControls(ctx: NodeLogicFieldContext): JSX.Element {
  const { node, onUpdateNodeData } = ctx;
  return (
    <div class="nl-event-common-box" data-testid="nl-event-common-controls">
      <div class="nl-section-label">Event Controls</div>
      <label class="nl-checkbox-row">
        <input
          type="checkbox"
          checked={Boolean(node.data.once)}
          onChange={(event) => onUpdateNodeData(node.id, { once: event.currentTarget.checked })}
        />
        <span>Once (fire only on first trigger)</span>
      </label>
      <div class="nl-field-grid nl-field-grid-2">
        <label class="nl-field">
          <span>Debounce (ms)</span>
          <input
            class="nl-input nl-tabular"
            type="number"
            min={0}
            step={50}
            aria-label="Debounce milliseconds"
            value={typeof node.data.debounceMs === 'number' ? node.data.debounceMs : 0}
            onInput={(event) => {
              const next = Math.max(0, Number(event.currentTarget.value));
              onUpdateNodeData(node.id, { debounceMs: Number.isFinite(next) ? next : 0 });
            }}
          />
        </label>
        <label class="nl-field">
          <span>Throttle (ms)</span>
          <input
            class="nl-input nl-tabular"
            type="number"
            min={0}
            step={50}
            aria-label="Throttle milliseconds"
            value={typeof node.data.throttleMs === 'number' ? node.data.throttleMs : 0}
            onInput={(event) => {
              const next = Math.max(0, Number(event.currentTarget.value));
              onUpdateNodeData(node.id, { throttleMs: Number.isFinite(next) ? next : 0 });
            }}
          />
        </label>
      </div>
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
