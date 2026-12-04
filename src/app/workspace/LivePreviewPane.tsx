import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type {
  BreakpointId,
  DesignThemeDefinition,
  FolioPage,
} from '../../core/document/types';
import type { LivePreviewStateMachineSnapshot } from '../../engines/animation';
import {
  createLivePreviewSmHandshakeController,
  type LivePreviewSmHandshakeController,
} from './livePreviewSmHandshake';
import { StudioIcon } from './StudioIcon';
import { computeAutoPageHeight } from '../../engines/canvas/pageHeight';

export interface LivePreviewPaneProps {
  pages: readonly FolioPage[];
  activePageId: string;
  themes: readonly DesignThemeDefinition[];
  activeThemeId: string;
  breakpoint: BreakpointId;
  previewHtml: string;
  refreshNonce: number;
  onSelectPage: (pageId: string) => void;
  onSelectTheme: (themeId: string) => void;
  onSelectBreakpoint: (breakpoint: BreakpointId) => void;
  onRefresh: () => void;
  onDownloadHtml: () => void;
  isPreviewOnly?: boolean;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

const PREVIEW_BREAKPOINTS: readonly {
  id: BreakpointId;
  label: string;
  widthPx: number | null;
  heightPx: number | null;
  icon: string;
}[] = [
  { id: 'desktop', label: 'Desktop', widthPx: null, heightPx: null, icon: 'desktop' },
  { id: 'tablet', label: 'Tablet', widthPx: 768, heightPx: 1024, icon: 'tablet' },
  { id: 'mobile', label: 'Mobile', widthPx: 390, heightPx: 844, icon: 'mobile' },
];

export function LivePreviewPane({
  pages,
  activePageId,
  themes,
  activeThemeId,
  breakpoint,
  previewHtml,
  refreshNonce,
  onSelectPage,
  onSelectTheme,
  onSelectBreakpoint,
  onRefresh,
  onDownloadHtml,
  isPreviewOnly = false,
  isFullscreen = false,
  onToggleFullscreen,
}: LivePreviewPaneProps) {
  const paneRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 560, height: 520 });
  const [smSnapshots, setSmSnapshots] = useState<readonly LivePreviewStateMachineSnapshot[]>([]);
  const [smHudOpen, setSmHudOpen] = useState(false);

  const isDesktop = breakpoint === 'desktop';
  const isDesktopFullBleed = isDesktop && (isPreviewOnly || isFullscreen);

  const handshakeRef = useRef<LivePreviewSmHandshakeController | null>(null);
  if (!handshakeRef.current) {
    handshakeRef.current = createLivePreviewSmHandshakeController({
      getActiveWindow: () => iframeRef.current?.contentWindow ?? null,
      onSnapshots: (snapshots) => setSmSnapshots(snapshots),
      onCloseHud: () => setSmHudOpen(false),
      onDiagnosticsChange: (diagnostics) => {
        paneRef.current?.setAttribute('data-sm-handshake-diag', JSON.stringify(diagnostics));
      },
    });
  }

  const dispatchSmCommand = (payload: {
    scopeKey: string;
    action: 'set-param' | 'fire-trigger' | 'reset';
    parameterId?: string;
    value?: unknown;
  }) => {
    handshakeRef.current?.dispatchCommand(payload);
  };

  // Register window message listener synchronously during commit (useLayoutEffect)
  // so no postMessage from the newly mounted iframe can arrive before the listener is active.
  useLayoutEffect(() => {
    const controller = handshakeRef.current!;
    const handleMessage = (event: MessageEvent) => {
      if (controller.handleWindowMessage(event)) {
        return;
      }
      const activeWin = iframeRef.current?.contentWindow;
      if (!activeWin || event.source !== activeWin) return;
      const msg = event.data as {
        type?: string;
        requestId?: string;
        payload?: {
          url?: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
          authSecretRef?: string;
        };
      } | null;
      if (!msg) return;
      if (msg.type !== 'folio:http-proxy-request' || typeof msg.requestId !== 'string') return;
      const reqId = msg.requestId;
      const payload = msg.payload ?? {};
      void (async () => {
        try {
          const response = await fetch('/api/logic/http-proxy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: typeof payload.url === 'string' ? payload.url : '',
              method: typeof payload.method === 'string' ? payload.method : 'GET',
              ...(payload.headers && typeof payload.headers === 'object' && !Array.isArray(payload.headers)
                ? { headers: payload.headers }
                : {}),
              ...(typeof payload.body === 'string' ? { body: payload.body } : {}),
              ...(typeof payload.authSecretRef === 'string' && payload.authSecretRef
                ? { authSecretRef: payload.authSecretRef }
                : {}),
            }),
          });
          const text = await response.text();
          let result: Record<string, unknown>;
          try {
            result = JSON.parse(text) as Record<string, unknown>;
          } catch {
            result = {
              status: response.status,
              ok: false,
              contentType: response.headers.get('content-type') ?? 'text/plain',
              data: null,
              error: `Proxy returned non-JSON HTTP ${response.status}.`,
            };
          }
          iframeRef.current?.contentWindow?.postMessage(
            { type: 'folio:http-proxy-response', requestId: reqId, result },
            '*',
          );
        } catch (err) {
          iframeRef.current?.contentWindow?.postMessage(
            {
              type: 'folio:http-proxy-response',
              requestId: reqId,
              result: {
                status: 0,
                ok: false,
                contentType: 'application/json',
                data: null,
                error: err instanceof Error ? err.message : 'Proxy request failed.',
              },
            },
            '*',
          );
        }
      })();
    };

    window.addEventListener('message', handleMessage);
    controller.setListenerReady(true);
    return () => {
      window.removeEventListener('message', handleMessage);
      controller.setListenerReady(false);
      controller.dispose();
      handshakeRef.current = null;
    };
  }, []);

  // Synchronously rotate the handshake session whenever preview HTML, page, refresh nonce,
  // or full-bleed iframe layout changes so stale snapshots cannot resurrect outdated HUD state.
  useLayoutEffect(() => {
    handshakeRef.current?.beginSession(previewHtml);
  }, [refreshNonce, activePageId, previewHtml, isDesktopFullBleed]);


  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    let rafId: number | null = null;
    let disposed = false;

    const commitSize = () => {
      if (disposed) return;
      const rect = el.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || rect.width <= 0) return;
      const nextWidth = Math.round(rect.width);
      const nextHeight = Number.isFinite(rect.height) && rect.height > 0 ? Math.round(rect.height) : 520;
      setStageSize((prev) =>
        Math.abs(prev.width - nextWidth) >= 1 || Math.abs(prev.height - nextHeight) >= 1
          ? { width: nextWidth, height: nextHeight }
          : prev,
      );
    };

    const scheduleMeasure = () => {
      if (disposed) return;
      if (typeof requestAnimationFrame !== 'function') {
        commitSize();
        return;
      }
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        commitSize();
      });
    };

    commitSize();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', scheduleMeasure);
      return () => {
        disposed = true;
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        window.removeEventListener('resize', scheduleMeasure);
      };
    }

    const observer = new ResizeObserver(() => {
      scheduleMeasure();
    });
    observer.observe(el);
    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      observer.disconnect();
    };
  }, []);

  const currentPage = pages.find((page) => page.id === activePageId) ?? pages[0];
  const currentTheme = themes.find((theme) => theme.id === activeThemeId) ?? themes[0];
  const currentPreset =
    PREVIEW_BREAKPOINTS.find((preset) => preset.id === breakpoint) ?? PREVIEW_BREAKPOINTS[0];

  const docWidth = Math.max(320, Math.round(currentPage?.document.width ?? 1440));
  const docHeight = Math.max(
    400,
    Math.round(currentPage ? computeAutoPageHeight(currentPage.document) : 900),
  );
  const targetViewportWidth = currentPreset.widthPx ?? docWidth;
  const targetViewportHeight = currentPreset.heightPx ?? docHeight;
  const availableWidth = Math.max(260, stageSize.width - (isDesktop ? 24 : 28));
  const availableHeight = Math.max(260, stageSize.height - (isDesktop ? 56 : 64));
  const scale = isDesktop
    ? Math.min(1, availableWidth / targetViewportWidth)
    : Math.min(1, availableWidth / targetViewportWidth, availableHeight / targetViewportHeight);
  const scaledWidth = Math.round(targetViewportWidth * scale);
  const scaledHeight = isDesktop
    ? availableHeight
    : Math.round(targetViewportHeight * scale);
  const iframeRenderHeight = isDesktop
    ? Math.max(targetViewportHeight, Math.round(availableHeight / Math.max(0.1, scale)))
    : targetViewportHeight;
  const zoomPercent = Math.round(scale * 100);

  return (
    <section
      ref={paneRef}
      class={`live-preview-pane${isFullscreen ? ' is-fullscreen' : ''}`}
      aria-label="Live Preview"
    >
      <div class="live-preview-toolbar">
        <div class="live-preview-toolbar-left">
          <label class="live-preview-route-picker">
            <span class="sr-only">Preview page</span>
            <select
              class="select-field live-preview-select"
              aria-label="Preview page"
              value={currentPage?.id ?? ''}
              onChange={(event) => onSelectPage(event.currentTarget.value)}
            >
              {pages.map((page) => (
                <option key={page.id} value={page.id}>
                  {page.name} ({page.route})
                </option>
              ))}
            </select>
          </label>

          <div class="code-segmented" role="group" aria-label="Preview viewport">
            {PREVIEW_BREAKPOINTS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                class={`code-segment-btn ${breakpoint === preset.id ? 'is-active' : ''}`}
                aria-pressed={breakpoint === preset.id}
                title={`${preset.label} preview`}
                onClick={() => onSelectBreakpoint(preset.id)}
              >
                <StudioIcon name={preset.icon} />
                <span>{preset.label}</span>
              </button>
            ))}
          </div>
        </div>

        <div class="live-preview-toolbar-right">
          {themes.length > 0 && (
            <div class="code-segmented" role="group" aria-label="Preview theme">
              {themes.map((theme) => (
                <button
                  key={theme.id}
                  type="button"
                  class={`code-segment-btn ${activeThemeId === theme.id ? 'is-active' : ''}`}
                  aria-pressed={activeThemeId === theme.id}
                  onClick={() => onSelectTheme(theme.id)}
                >
                  {theme.name}
                </button>
              ))}
            </div>
          )}

          {smSnapshots.length > 0 && (
            <button
              type="button"
              class={`code-text-action live-preview-sm-toggle-btn${smHudOpen ? ' is-active' : ''}`}
              aria-pressed={smHudOpen}
              data-testid="live-preview-sm-toggle"
              title="Open interactive Animation State Machine controls for this preview"
              onClick={() => setSmHudOpen((open) => !open)}
            >
              <span class="live-preview-sm-dot" aria-hidden="true" />
              <span>State Machines ({smSnapshots.length})</span>
            </button>
          )}

          <button
            type="button"
            class="code-icon-action"
            title="Refresh live preview"
            aria-label="Refresh live preview"
            onClick={onRefresh}
          >
            <StudioIcon name="rotate" />
          </button>
          {onToggleFullscreen && (
            <button
              type="button"
              class={`code-text-action live-preview-fullscreen-btn${isFullscreen ? ' is-active' : ''}`}
              aria-pressed={isFullscreen}
              title={isFullscreen ? 'Exit fullscreen preview (Esc)' : 'Expand live preview to full screen'}
              onClick={onToggleFullscreen}
            >
              <StudioIcon name="fullscreen" />
              <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
            </button>
          )}
          <button
            type="button"
            class="code-text-action"
            title="Download standalone HTML file"
            onClick={onDownloadHtml}
          >
            Export HTML
          </button>
        </div>
      </div>

      <div class={`live-preview-stage${isDesktopFullBleed ? ' is-full-bleed' : ''}`} ref={stageRef}>
        {!previewHtml ? (
          <div class="live-preview-loading" aria-busy="true" />
        ) : isDesktopFullBleed ? (
          <iframe
            ref={iframeRef}
            key={`${refreshNonce}:${activePageId}`}
            class="live-preview-iframe is-full-bleed"
            title="FOLIO Live Preview"
            sandbox="allow-scripts"
            srcDoc={previewHtml}
            onLoad={() => {
              handshakeRef.current?.handleIframeLoad();
            }}
          />
        ) : (
          <div
            class="live-preview-device"
            style={{ width: `${scaledWidth}px` }}
          >
            <div class="live-preview-chrome">
              <span class="live-preview-url">{currentPage?.route ?? '/'}</span>
              <span class="live-preview-meta">
                {currentPreset.label}
                {' · '}
                {targetViewportWidth}×{targetViewportHeight}px
                {' · '}
                {zoomPercent}%
                {currentTheme ? ` · ${currentTheme.name}` : ''}
              </span>
            </div>
            <div
              class="live-preview-viewport"
              style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
            >
              <iframe
                ref={iframeRef}
                key={`${refreshNonce}:${activePageId}`}
                class="live-preview-iframe"
                title="FOLIO Live Preview"
                sandbox="allow-scripts"
                srcDoc={previewHtml}
                onLoad={() => {
                  handshakeRef.current?.handleIframeLoad();
                }}
                style={{
                  width: `${targetViewportWidth}px`,
                  height: `${iframeRenderHeight}px`,
                  transform: `scale(${scale})`,
                }}
              />
            </div>
          </div>
        )}

        {smHudOpen && smSnapshots.length > 0 && (
          <aside
            class="live-preview-sm-hud"
            data-testid="live-preview-sm-hud"
            aria-label="Live Preview State Machine Controls"
          >
            <div class="live-preview-sm-hud-header">
              <div class="live-preview-sm-hud-title">
                <span class="live-preview-sm-dot" aria-hidden="true" />
                <strong>State Machine Live Controls</strong>
                <span class="live-preview-sm-hud-count">{smSnapshots.length} active</span>
              </div>
              <button
                type="button"
                class="code-text-action"
                onClick={() => setSmHudOpen(false)}
                aria-label="Close State Machine Controls"
              >
                Close
              </button>
            </div>
            <div class="live-preview-sm-hud-list">
              {smSnapshots.map((snap) => (
                <div
                  key={snap.scopeKey}
                  class="live-preview-sm-card"
                  data-testid={`live-preview-sm-card-${snap.machineId}`}
                >
                  <div class="live-preview-sm-card-top">
                    <div class="live-preview-sm-card-identity">
                      <span class="live-preview-sm-scope-tag">
                        {snap.scopeKind === 'component-instance'
                          ? snap.instanceName || 'Component'
                          : 'Page'}
                      </span>
                      <span class="live-preview-sm-name">{snap.machineName}</span>
                    </div>
                    <div class="live-preview-sm-card-status">
                      <span
                        class={`live-preview-sm-state-badge${snap.transition ? ' is-blending' : ''}${snap.exited ? ' is-exited' : ''}`}
                        data-testid={`live-preview-sm-state-${snap.machineId}`}
                      >
                        {snap.exited
                          ? 'Exited'
                          : snap.transition
                            ? `${snap.transition.fromStateName} → ${snap.transition.toStateName} (${Math.round(snap.transition.progress * 100)}%)`
                            : snap.activeStateName}
                      </span>
                      <button
                        type="button"
                        class="live-preview-sm-reset-btn"
                        title={`Reset ${snap.machineName}`}
                        onClick={() =>
                          dispatchSmCommand({
                            scopeKey: snap.scopeKey,
                            action: 'reset',
                          })
                        }
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                  {snap.parameters.length > 0 ? (
                    <div class="live-preview-sm-params">
                      {snap.parameters.map((param) => {
                        if (param.type === 'boolean') {
                          const checked = param.value === true;
                          return (
                            <label key={param.id} class="live-preview-sm-param">
                              <span class="live-preview-sm-param-name">{param.name}</span>
                              <button
                                type="button"
                                class={`live-preview-sm-bool-btn${checked ? ' is-on' : ''}`}
                                aria-pressed={checked}
                                data-testid={`live-preview-sm-param-${param.id}`}
                                onClick={() =>
                                  dispatchSmCommand({
                                    scopeKey: snap.scopeKey,
                                    action: 'set-param',
                                    parameterId: param.id,
                                    value: !checked,
                                  })
                                }
                              >
                                {checked ? 'ON' : 'OFF'}
                              </button>
                            </label>
                          );
                        }
                        if (param.type === 'number') {
                          const numVal = typeof param.value === 'number' ? param.value : 0;
                          return (
                            <label key={param.id} class="live-preview-sm-param">
                              <span class="live-preview-sm-param-name">{param.name}</span>
                              <input
                                type="number"
                                step="any"
                                class="live-preview-sm-num-input"
                                data-testid={`live-preview-sm-param-${param.id}`}
                                min={param.min}
                                max={param.max}
                                value={numVal}
                                onInput={(event) => {
                                  const next = Number(event.currentTarget.value);
                                  if (!Number.isFinite(next)) return;
                                  dispatchSmCommand({
                                    scopeKey: snap.scopeKey,
                                    action: 'set-param',
                                    parameterId: param.id,
                                    value: next,
                                  });
                                }}
                              />
                            </label>
                          );
                        }
                        return (
                          <div key={param.id} class="live-preview-sm-param">
                            <span class="live-preview-sm-param-name">{param.name}</span>
                            <button
                              type="button"
                              class="live-preview-sm-trigger-btn"
                              data-testid={`live-preview-sm-param-${param.id}`}
                              onClick={() =>
                                dispatchSmCommand({
                                  scopeKey: snap.scopeKey,
                                  action: 'fire-trigger',
                                  parameterId: param.id,
                                })
                              }
                            >
                              Fire
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div class="live-preview-sm-empty">No interactive parameters defined.</div>
                  )}
                </div>
              ))}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}
