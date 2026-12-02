import type { LogicGraph } from '../../../../core/document/types';
import {
  getSessionNetworkTestToken,
  parseSafeRuntimeHeaders,
} from '../../../../engines/prototype';
import type { LiveProxyTestState } from '../shared/types';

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
