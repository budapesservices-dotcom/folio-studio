import type { JSX } from 'preact';
import { getUsedSourceReferenceIds } from '../../nodeLogicGraphHelpers';
import { renderLiveProxyTestBox } from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';

export function renderSourceNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const {
    node,
    graph,
    scopedAstNodes,
    components,
    pages,
    themes,
    targetNodeId,
    onChangeTab,
    onUpdateNodeData,
    onToggleComponentNodeLogic,
    runLiveProxyTest,
  } = ctx;

  switch (node.type) {
    case 'source.element': {
      const usedElementIds = graph
        ? getUsedSourceReferenceIds(graph, 'source.element', node.id)
        : new Set<string>();
      const componentId = typeof node.data.componentId === 'string' ? node.data.componentId : '';
      const enabledComponents = components.filter((c) => c.nodeLogicEnabled || c.id === componentId);
      const disabledComponents = components.filter((c) => !c.nodeLogicEnabled);
      const property = typeof node.data.property === 'string' ? node.data.property : 'value';
      return (
        <>
          <label class="nl-field">
            <span>Target layer / form element</span>
            <select
              class="select-field nl-source-select"
              aria-label="Source canvas layer"
              value={targetNodeId}
              onChange={(event) => {
                const nextTargetNodeId = event.currentTarget.value;
                onUpdateNodeData(node.id, {
                  targetNodeId: nextTargetNodeId,
                  ...(nextTargetNodeId && componentId ? { componentId: '' } : {}),
                });
              }}
            >
              <option value="">Select available layer…</option>
              {scopedAstNodes.map((item) => {
                const isUsed = usedElementIds.has(item.id);
                return (
                  <option key={item.id} value={item.id} disabled={isUsed}>
                    {item.name} ({item.type}){isUsed ? ' — In graph' : ''}
                  </option>
                );
              })}
            </select>
          </label>

          {enabledComponents.length > 0 && (
            <label class="nl-field">
              <span>Or target component (optional)</span>
              <select
                class="select-field nl-source-select"
                aria-label="Source sent component"
                value={componentId}
                onChange={(event) => {
                  const nextComponentId = event.currentTarget.value;
                  onUpdateNodeData(node.id, {
                    componentId: nextComponentId,
                    ...(nextComponentId ? { targetNodeId: '' } : {}),
                  });
                }}
              >
                <option value="">None (use layer above)</option>
                {enabledComponents.map((comp) => (
                  <option key={comp.id} value={comp.id}>
                    {comp.name}{!comp.nodeLogicEnabled ? ' — Disabled' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label class="nl-field">
            <span>Property to read</span>
            <select
              class="select-field"
              aria-label="Property to read"
              value={property}
              onChange={(event) => onUpdateNodeData(node.id, { property: event.currentTarget.value })}
            >
              <option value="value">Value / Text</option>
              <option value="text">Text content</option>
              <option value="visible">Visible (boolean)</option>
              <option value="fill">Fill color</option>
              <option value="opacity">Opacity</option>
              <option value="bounds">Bounds (x, y, w, h)</option>
              <option value="checked">Checked (boolean)</option>
              <option value="componentId">Component ID</option>
            </select>
          </label>

          <p class="nl-inspector-hint">
            Connected event outputs listen to this target: click, hover enter/leave, input, keyboard, drag/drop, enter/leave view, and scroll. Wire Property into Condition, Text, or Update State to read its data.
          </p>

          {onToggleComponentNodeLogic && disabledComponents.length > 0 && (
            <div class="nl-quick-enable-box">
              <div class="nl-section-label">Send Component to Node Logic</div>
              <div class="nl-quick-enable-list">
                {disabledComponents.map((comp) => (
                  <div key={comp.id} class="nl-quick-enable-row">
                    <span>{comp.name}</span>
                    <button
                      type="button"
                      class="nl-quick-enable-btn"
                      onClick={() => {
                        onToggleComponentNodeLogic(comp, true);
                        if (!componentId) {
                          onUpdateNodeData(node.id, { componentId: comp.id });
                        }
                      }}
                    >
                      Send to Node
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      );
    }

    case 'source.context': {
      const contextKind = typeof node.data.contextKind === 'string' ? node.data.contextKind : 'page';
      const usedPageIds = graph ? getUsedSourceReferenceIds(graph, 'source.context', node.id) : new Set<string>();
      return (
        <>
          <label class="nl-field">
            <span>App context</span>
            <select
              class="select-field"
              aria-label="App context kind"
              value={contextKind}
              onChange={(event) => onUpdateNodeData(node.id, { contextKind: event.currentTarget.value })}
            >
              <option value="page">Page (route & On Load)</option>
              <option value="theme">Theme (active Design Token theme)</option>
              <option value="url-params">URL / Query Params</option>
              <option value="viewport">Viewport (width / height)</option>
              <option value="user-auth">User / Auth</option>
            </select>
          </label>

          {contextKind === 'page' && (
            <label class="nl-field">
              <span>Project page</span>
              <select
                class="select-field nl-source-select"
                aria-label="Context page"
                value={typeof node.data.pageId === 'string' ? node.data.pageId : ''}
                onChange={(event) => onUpdateNodeData(node.id, { pageId: event.currentTarget.value })}
              >
                <option value="">Active page (automatic)</option>
                {pages.map((page) => {
                  const isUsed = usedPageIds.has(page.id);
                  return (
                    <option key={page.id} value={page.id} disabled={isUsed}>
                      {page.name} ({page.route}){isUsed ? ' — In graph' : ''}
                    </option>
                  );
                })}
              </select>
            </label>
          )}

          {contextKind === 'theme' && (
            <label class="nl-field">
              <span>Reference theme (optional)</span>
              <select
                class="select-field"
                aria-label="Context theme"
                value={typeof node.data.themeId === 'string' ? node.data.themeId : ''}
                onChange={(event) => onUpdateNodeData(node.id, { themeId: event.currentTarget.value })}
              >
                <option value="">Active runtime theme</option>
                {themes.map((theme) => (
                  <option key={theme.id} value={theme.id}>{theme.name}</option>
                ))}
              </select>
            </label>
          )}

          {contextKind === 'url-params' && (
            <label class="nl-field">
              <span>Query parameter key</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. tab, id, ref"
                value={typeof node.data.paramKey === 'string' ? node.data.paramKey : ''}
                onInput={(event) => onUpdateNodeData(node.id, { paramKey: event.currentTarget.value })}
              />
            </label>
          )}

          {contextKind === 'viewport' && (
            <label class="nl-field">
              <span>Viewport metric</span>
              <select
                class="select-field"
                value={node.data.viewportMetric === 'height' ? 'height' : 'width'}
                onChange={(event) => onUpdateNodeData(node.id, { viewportMetric: event.currentTarget.value })}
              >
                <option value="width">Viewport width (px)</option>
                <option value="height">Viewport height (px)</option>
              </select>
            </label>
          )}

          {contextKind === 'user-auth' && (
            <>
              <label class="nl-field">
                <span>Auth field</span>
                <select
                  class="select-field"
                  value={typeof node.data.authField === 'string' ? node.data.authField : 'isSignedIn'}
                  onChange={(event) => onUpdateNodeData(node.id, { authField: event.currentTarget.value })}
                >
                  <option value="isSignedIn">Is Signed In (boolean)</option>
                  <option value="name">Display Name</option>
                  <option value="email">Email</option>
                  <option value="role">Role</option>
                </select>
              </label>
              <p class="nl-hint">
                Returns guest defaults unless your host app supplies an auth context — live user authentication is not connected.
              </p>
            </>
          )}
        </>
      );
    }

    case 'source.external': {
      const sourceKind = node.data.sourceKind === 'cms' ? 'cms' : 'api';
      return (
        <>
          <label class="nl-field">
            <span>Data provider</span>
            <select
              class="select-field"
              value={sourceKind}
              onChange={(event) => onUpdateNodeData(node.id, { sourceKind: event.currentTarget.value })}
            >
              <option value="api">REST API Endpoint</option>
              <option value="cms">CMS Collection</option>
            </select>
          </label>
          {sourceKind === 'api' ? (
            <label class="nl-field">
              <span>Endpoint path or URL</span>
              <input
                class="nl-input"
                type="text"
                placeholder="/items or https://api.example.com/items"
                value={typeof node.data.endpoint === 'string' ? node.data.endpoint : ''}
                onInput={(event) => onUpdateNodeData(node.id, { endpoint: event.currentTarget.value })}
              />
            </label>
          ) : (
            <label class="nl-field">
              <span>CMS collection slug</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. products, blog-posts"
                value={typeof node.data.collection === 'string' ? node.data.collection : ''}
                onInput={(event) => onUpdateNodeData(node.id, { collection: event.currentTarget.value })}
              />
            </label>
          )}
          <label class="nl-field">
            <span>Query / filter (optional)</span>
            <input
              class="nl-input"
              type="text"
              placeholder="e.g. status=published&limit=20"
              value={typeof node.data.query === 'string' ? node.data.query : ''}
              onInput={(event) => onUpdateNodeData(node.id, { query: event.currentTarget.value })}
            />
          </label>
          <label class="nl-field">
            <span>Execution mode</span>
            <select
              class="select-field"
              aria-label="External data execution mode"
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
          {renderLiveProxyTestBox(ctx, () => {
            const rawTarget =
              sourceKind === 'cms'
                ? `/collections/${String(node.data.collection ?? '').trim().replace(/^\/+/, '')}`
                : String(node.data.endpoint ?? '').trim();
            const query = typeof node.data.query === 'string' ? node.data.query.trim().replace(/^\?/, '') : '';
            const targetWithQuery = query && rawTarget ? `${rawTarget}${rawTarget.includes('?') ? '&' : '?'}${query}` : rawTarget;
            void runLiveProxyTest(targetWithQuery, 'GET', undefined, Boolean(node.data.useAuth));
          })}
          <button type="button" class="nl-inline-link" onClick={() => onChangeTab('network')}>
            Configure Base URL & Auth in Network Settings →
          </button>
        </>
      );
    }

    // Legacy v1 source nodes
    case 'source.page': {
      const pageId = typeof node.data.pageId === 'string' ? node.data.pageId : '';
      const usedPageIds = graph ? getUsedSourceReferenceIds(graph, 'source.page', node.id) : new Set<string>();
      return (
        <label class="nl-field">
          <span>Project page (Legacy)</span>
          <select
            class="select-field nl-source-select"
            value={pageId}
            onChange={(event) => onUpdateNodeData(node.id, { pageId: event.currentTarget.value })}
          >
            <option value="">Select available page…</option>
            {pages.map((page) => {
              const isUsed = usedPageIds.has(page.id);
              return (
                <option key={page.id} value={page.id} disabled={isUsed}>
                  {page.name} ({page.route}){isUsed ? ' — In graph' : ''}
                </option>
              );
            })}
          </select>
        </label>
      );
    }

    case 'source.component': {
      const componentId = typeof node.data.componentId === 'string' ? node.data.componentId : '';
      const usedIds = graph ? getUsedSourceReferenceIds(graph, 'source.component', node.id) : new Set<string>();
      return (
        <label class="nl-field">
          <span>Component (Legacy)</span>
          <select
            class="select-field nl-source-select"
            value={componentId}
            onChange={(event) => onUpdateNodeData(node.id, { componentId: event.currentTarget.value })}
          >
            <option value="">Select component…</option>
            {components.map((comp) => {
              const isUsed = usedIds.has(comp.id);
              return (
                <option key={comp.id} value={comp.id} disabled={isUsed}>
                  {comp.name}{isUsed ? ' — In graph' : ''}
                </option>
              );
            })}
          </select>
        </label>
      );
    }

    case 'source.theme': {
      const themeId = typeof node.data.themeId === 'string' ? node.data.themeId : '';
      return (
        <label class="nl-field">
          <span>Theme (Legacy)</span>
          <select
            class="select-field"
            value={themeId}
            onChange={(event) => onUpdateNodeData(node.id, { themeId: event.currentTarget.value })}
          >
            <option value="">Select theme…</option>
            {themes.map((theme) => (
              <option key={theme.id} value={theme.id}>{theme.name}</option>
            ))}
          </select>
        </label>
      );
    }

    default:
      return null;
  }
}
