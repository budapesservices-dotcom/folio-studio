import type { JSX } from 'preact';
import { renderLiveProxyTestBox } from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';

export function renderNetworkNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const { node, onChangeTab, onUpdateNodeData, runLiveProxyTest } = ctx;

  switch (node.type) {
    case 'network.http':
      return (
        <>
          <div class="nl-field-grid nl-field-grid-2">
            <label class="nl-field">
              <span>Method</span>
              <select
                class="select-field"
                value={typeof node.data.method === 'string' ? node.data.method : 'GET'}
                onChange={(event) => onUpdateNodeData(node.id, { method: event.currentTarget.value })}
              >
                <option value="GET">GET</option>
                <option value="POST">POST</option>
                <option value="PUT">PUT</option>
                <option value="PATCH">PATCH</option>
                <option value="DELETE">DELETE</option>
              </select>
            </label>
            <label class="nl-field">
              <span>Cache</span>
              <select
                class="select-field"
                value={typeof node.data.cache === 'string' ? node.data.cache : 'no-store'}
                onChange={(event) => onUpdateNodeData(node.id, { cache: event.currentTarget.value })}
              >
                <option value="no-store">No Store</option>
                <option value="default">Default</option>
                <option value="memory">Memory</option>
              </select>
            </label>
          </div>
          <label class="nl-field">
            <span>Endpoint path or URL</span>
            <input
              class="nl-input"
              type="text"
              placeholder="/api/items or https://…"
              value={typeof node.data.url === 'string' ? node.data.url : '/api/items'}
              onInput={(event) => onUpdateNodeData(node.id, { url: event.currentTarget.value })}
            />
          </label>
          <label class="nl-field">
            <span>Payload format</span>
            <select
              class="select-field"
              value={node.data.bodyType === 'file-upload' ? 'file-upload' : 'json'}
              onChange={(event) => onUpdateNodeData(node.id, { bodyType: event.currentTarget.value })}
            >
              <option value="json">JSON</option>
              <option value="file-upload">File Upload (FormData)</option>
            </select>
          </label>
          {String(node.data.method ?? 'GET') !== 'GET' && (
            <label class="nl-field">
              <span>Fallback body (when Body port is unwired)</span>
              <input
                class="nl-input"
                type="text"
                placeholder='{"name":"Folio"}'
                value={typeof node.data.body === 'string' ? node.data.body : ''}
                onInput={(event) => onUpdateNodeData(node.id, { body: event.currentTarget.value })}
              />
            </label>
          )}
          <label class="nl-field">
            <span>Execution mode</span>
            <select
              class="select-field"
              aria-label="HTTP request execution mode"
              value={node.data.executionMode === 'live' ? 'live' : 'simulated'}
              onChange={(event) => onUpdateNodeData(node.id, { executionMode: event.currentTarget.value })}
            >
              <option value="simulated">Simulated (Deterministic Offline)</option>
              <option value="live">Live HTTP (via /api/logic/http-proxy)</option>
            </select>
          </label>
          <label class="nl-checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(node.data.useAuth)}
              onChange={(event) => onUpdateNodeData(node.id, { useAuth: event.currentTarget.checked })}
            />
            <span>Use Project Auth Secret Ref (server-side)</span>
          </label>
          {renderLiveProxyTestBox(ctx, () =>
            void runLiveProxyTest(
              typeof node.data.url === 'string' ? node.data.url : '',
              typeof node.data.method === 'string' ? node.data.method : 'GET',
              typeof node.data.body === 'string' ? node.data.body : undefined,
              Boolean(node.data.useAuth),
            ),
          )}
          <button type="button" class="nl-inline-link" onClick={() => onChangeTab('network')}>
            Open Project Network Settings →
          </button>
        </>
      );

    case 'network.json': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'get-field';
      return (
        <>
          <label class="nl-field">
            <span>JSON operation</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="get-field">Get Field / Path</option>
              <option value="parse">Parse JSON String</option>
              <option value="stringify">Stringify Value</option>
            </select>
          </label>
          {mode === 'get-field' && (
            <label class="nl-field">
              <span>Dot path</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. data.items.0.title"
                value={typeof node.data.path === 'string' ? node.data.path : ''}
                onInput={(event) => onUpdateNodeData(node.id, { path: event.currentTarget.value })}
              />
            </label>
          )}
        </>
      );
    }

    case 'network.socket':
      return (
        <>
          <label class="nl-field">
            <span>Socket action</span>
            <select
              class="select-field"
              value={typeof node.data.action === 'string' ? node.data.action : 'listen'}
              onChange={(event) => onUpdateNodeData(node.id, { action: event.currentTarget.value })}
            >
              <option value="connect">Connect</option>
              <option value="listen">Listen</option>
              <option value="send">Send Message</option>
            </select>
          </label>
          <label class="nl-field">
            <span>Channel</span>
            <input
              class="nl-input"
              type="text"
              placeholder="e.g. room:lobby, updates"
              value={typeof node.data.channel === 'string' ? node.data.channel : 'updates'}
              onInput={(event) => onUpdateNodeData(node.id, { channel: event.currentTarget.value })}
            />
          </label>
          <label class="nl-field">
            <span>Event name</span>
            <input
              class="nl-input"
              type="text"
              placeholder="message"
              value={typeof node.data.eventName === 'string' ? node.data.eventName : 'message'}
              onInput={(event) => onUpdateNodeData(node.id, { eventName: event.currentTarget.value })}
            />
          </label>
          <p class="nl-hint">
            Simulated offline channel only — live WebSocket transport is not yet available.
          </p>
        </>
      );

    default:
      return null;
  }
}
