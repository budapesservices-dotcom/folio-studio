import type { LivePreviewStateMachineSnapshot } from '../../engines/animation';

export const LIVE_PREVIEW_SM_RETRY_DELAYS_MS = [60, 180, 400, 800, 1500, 2500, 4500, 7500] as const;

const SM_META_PATTERN = /\/\*\s*FOLIO_SM_META:count=(\d+);sig=([a-f0-9]+)\s*\*\//i;
const MAX_UNSOLICITED_FOLLOWUP_REQUESTS = 4;

export interface LivePreviewStateMachineSrcDocMeta {
  readonly hasRuntime: boolean;
  readonly compiledMachineCount: number;
  readonly docSignature: string | null;
}

export interface LivePreviewSmHandshakeDiagnostics {
  readonly handshakeToken: string;
  readonly hasRuntimeInSrcDoc: boolean;
  readonly compiledMachineCount: number;
  readonly expectedDocSignature: string | null;
  readonly listenerReady: boolean;
  readonly iframeReadyReceived: boolean;
  readonly iframeHasApi: boolean;
  readonly iframeRuntimeId: string | null;
  readonly iframeMachineCount: number | null;
  readonly iframeReceivedRequestCount: number;
  readonly requestsSent: number;
  readonly retryRequestsSent: number;
  readonly snapshotsReceived: number;
  readonly acceptedSnapshotCount: number;
  readonly ignoredWrongSourceCount: number;
  readonly ignoredStaleMessageCount: number;
  readonly lastSnapshotMachineCount: number;
  readonly iframeRuntimeError: string | null;
}

export interface LivePreviewSmDispatchPayload {
  readonly scopeKey: string;
  readonly action: 'set-param' | 'fire-trigger' | 'reset';
  readonly parameterId?: string;
  readonly value?: unknown;
}

export interface LivePreviewPostMessageTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface LivePreviewSmHandshakeOptions {
  readonly getActiveWindow: () => LivePreviewPostMessageTarget | null;
  readonly onSnapshots: (snapshots: readonly LivePreviewStateMachineSnapshot[]) => void;
  readonly onCloseHud?: () => void;
  readonly onDiagnosticsChange?: (diagnostics: LivePreviewSmHandshakeDiagnostics) => void;
  readonly retryDelaysMs?: readonly number[];
  readonly scheduleTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly cancelTimeout?: (id: ReturnType<typeof setTimeout>) => void;
}

export interface LivePreviewSmHandshakeController {
  readonly setListenerReady: (ready: boolean) => void;
  readonly beginSession: (previewHtml: string) => void;
  readonly handleIframeLoad: () => void;
  readonly handleWindowMessage: (event: {
    readonly source: unknown;
    readonly data: unknown;
  }) => boolean;
  readonly dispatchCommand: (payload: LivePreviewSmDispatchPayload) => void;
  readonly getDiagnostics: () => LivePreviewSmHandshakeDiagnostics;
  readonly dispose: () => void;
}

interface RawSmProtocolMessage {
  readonly type?: unknown;
  readonly runtimeId?: unknown;
  readonly docSignature?: unknown;
  readonly machineCount?: unknown;
  readonly hasApi?: unknown;
  readonly receivedRequestCount?: unknown;
  readonly handshakeToken?: unknown;
  readonly snapshots?: unknown;
  readonly error?: unknown;
}

export function extractLivePreviewStateMachineMeta(
  previewHtml: string,
): LivePreviewStateMachineSrcDocMeta {
  if (!previewHtml) {
    return {
      hasRuntime: false,
      compiledMachineCount: 0,
      docSignature: null,
    };
  }
  const hasRuntime =
    previewHtml.includes('window.__FOLIO_SM__') &&
    previewHtml.includes('folio:sm-snapshots');
  const match = SM_META_PATTERN.exec(previewHtml);
  const compiledMachineCount = match ? Number.parseInt(match[1], 10) : 0;
  const docSignature = match ? match[2] : null;
  return {
    hasRuntime,
    compiledMachineCount: Number.isFinite(compiledMachineCount) ? compiledMachineCount : 0,
    docSignature,
  };
}

function isSmProtocolMessageType(
  type: unknown,
): type is 'folio:sm-ready' | 'folio:sm-snapshots' | 'folio:sm-error' {
  return type === 'folio:sm-ready' || type === 'folio:sm-snapshots' || type === 'folio:sm-error';
}

export function createLivePreviewSmHandshakeController(
  options: LivePreviewSmHandshakeOptions,
): LivePreviewSmHandshakeController {
  const retryDelays = options.retryDelaysMs ?? LIVE_PREVIEW_SM_RETRY_DELAYS_MS;
  const scheduleTimeout =
    options.scheduleTimeout ?? ((fn: () => void, ms: number) => globalThis.setTimeout(fn, ms));
  const cancelTimeout =
    options.cancelTimeout ?? ((id: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(id));

  let sessionSeq = 0;
  let disposed = false;
  let listenerReady = false;
  let activeHandshakeToken = 'sm-hs-0';
  let expectsRuntime = false;
  let expectedDocSignature: string | null = null;
  let acceptedRuntimeId: string | null = null;
  let hasAcceptedSnapshotForSession = false;
  let unsolicitedFollowupRequests = 0;
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>();

  let diag: LivePreviewSmHandshakeDiagnostics = {
    handshakeToken: activeHandshakeToken,
    hasRuntimeInSrcDoc: false,
    compiledMachineCount: 0,
    expectedDocSignature: null,
    listenerReady: false,
    iframeReadyReceived: false,
    iframeHasApi: false,
    iframeRuntimeId: null,
    iframeMachineCount: null,
    iframeReceivedRequestCount: 0,
    requestsSent: 0,
    retryRequestsSent: 0,
    snapshotsReceived: 0,
    acceptedSnapshotCount: 0,
    ignoredWrongSourceCount: 0,
    ignoredStaleMessageCount: 0,
    lastSnapshotMachineCount: 0,
    iframeRuntimeError: null,
  };

  const emitDiagnostics = () => {
    options.onDiagnosticsChange?.(diag);
  };

  const updateDiagnostics = (patch: Partial<LivePreviewSmHandshakeDiagnostics>) => {
    diag = { ...diag, ...patch };
    emitDiagnostics();
  };

  const clearPendingTimers = () => {
    for (const timerId of pendingTimers) {
      cancelTimeout(timerId);
    }
    pendingTimers.clear();
  };

  const sendSnapshotRequest = (isRetry: boolean): boolean => {
    if (disposed || !expectsRuntime) return false;
    const activeWin = options.getActiveWindow();
    if (!activeWin) return false;
    activeWin.postMessage(
      {
        type: 'folio:sm-request-snapshots',
        handshakeToken: activeHandshakeToken,
      },
      '*',
    );
    updateDiagnostics({
      requestsSent: diag.requestsSent + 1,
      retryRequestsSent: diag.retryRequestsSent + (isRetry ? 1 : 0),
    });
    return true;
  };

  const scheduleBoundedRetries = (tokenForSession: string) => {
    clearPendingTimers();
    if (disposed || !expectsRuntime) return;
    for (const delayMs of retryDelays) {
      const timerId = scheduleTimeout(() => {
        pendingTimers.delete(timerId);
        if (disposed) return;
        if (activeHandshakeToken !== tokenForSession) return;
        if (hasAcceptedSnapshotForSession) return;
        sendSnapshotRequest(true);
      }, delayMs);
      pendingTimers.add(timerId);
    }
  };

  const setListenerReady = (ready: boolean) => {
    listenerReady = ready;
    updateDiagnostics({ listenerReady: ready });
  };

  const beginSession = (previewHtml: string) => {
    if (disposed) return;
    clearPendingTimers();
    sessionSeq += 1;
    activeHandshakeToken = `sm-hs-${sessionSeq}`;
    const meta = extractLivePreviewStateMachineMeta(previewHtml);
    expectsRuntime = meta.hasRuntime;
    expectedDocSignature = meta.docSignature;
    acceptedRuntimeId = null;
    hasAcceptedSnapshotForSession = false;
    unsolicitedFollowupRequests = 0;

    options.onSnapshots([]);
    if (!expectsRuntime) {
      options.onCloseHud?.();
    }

    diag = {
      handshakeToken: activeHandshakeToken,
      hasRuntimeInSrcDoc: meta.hasRuntime,
      compiledMachineCount: meta.compiledMachineCount,
      expectedDocSignature: meta.docSignature,
      listenerReady,
      iframeReadyReceived: false,
      iframeHasApi: false,
      iframeRuntimeId: null,
      iframeMachineCount: null,
      iframeReceivedRequestCount: 0,
      requestsSent: 0,
      retryRequestsSent: 0,
      snapshotsReceived: 0,
      acceptedSnapshotCount: 0,
      ignoredWrongSourceCount: 0,
      ignoredStaleMessageCount: 0,
      lastSnapshotMachineCount: 0,
      iframeRuntimeError: null,
    };
    emitDiagnostics();

    if (expectsRuntime) {
      scheduleBoundedRetries(activeHandshakeToken);
    }
  };

  const handleIframeLoad = () => {
    if (disposed || !expectsRuntime || hasAcceptedSnapshotForSession) return;
    sendSnapshotRequest(false);
  };

  const handleWindowMessage = (event: {
    readonly source: unknown;
    readonly data: unknown;
  }): boolean => {
    const raw = event.data as RawSmProtocolMessage | null | undefined;
    if (!raw || typeof raw !== 'object' || !isSmProtocolMessageType(raw.type)) {
      return false;
    }

    const activeWin = options.getActiveWindow();
    if (!activeWin || event.source !== activeWin) {
      updateDiagnostics({
        ignoredWrongSourceCount: diag.ignoredWrongSourceCount + 1,
      });
      return true;
    }

    const msgRuntimeId =
      typeof raw.runtimeId === 'string' && raw.runtimeId.length > 0 ? raw.runtimeId : null;
    const msgDocSignature =
      typeof raw.docSignature === 'string' && raw.docSignature.length > 0 ? raw.docSignature : null;
    const msgToken =
      typeof raw.handshakeToken === 'string' && raw.handshakeToken.length > 0
        ? raw.handshakeToken
        : null;
    const msgMachineCount =
      typeof raw.machineCount === 'number' && Number.isFinite(raw.machineCount)
        ? raw.machineCount
        : null;
    const msgHasApi = typeof raw.hasApi === 'boolean' ? raw.hasApi : diag.iframeHasApi;
    const msgReceivedRequestCount =
      typeof raw.receivedRequestCount === 'number' && Number.isFinite(raw.receivedRequestCount)
        ? Math.max(diag.iframeReceivedRequestCount, raw.receivedRequestCount)
        : diag.iframeReceivedRequestCount;

    if (!expectsRuntime) {
      updateDiagnostics({
        ignoredStaleMessageCount: diag.ignoredStaleMessageCount + 1,
      });
      return true;
    }

    if (expectedDocSignature && msgDocSignature && msgDocSignature !== expectedDocSignature) {
      updateDiagnostics({
        ignoredStaleMessageCount: diag.ignoredStaleMessageCount + 1,
      });
      return true;
    }

    if (raw.type === 'folio:sm-error') {
      updateDiagnostics({
        iframeRuntimeId: msgRuntimeId ?? diag.iframeRuntimeId,
        iframeRuntimeError:
          typeof raw.error === 'string' && raw.error.length > 0 ? raw.error : 'Unknown State Machine runtime error',
      });
      return true;
    }

    if (raw.type === 'folio:sm-ready') {
      updateDiagnostics({
        iframeReadyReceived: true,
        iframeHasApi: msgHasApi,
        iframeRuntimeId: msgRuntimeId ?? diag.iframeRuntimeId,
        iframeMachineCount: msgMachineCount ?? diag.iframeMachineCount,
        iframeReceivedRequestCount: msgReceivedRequestCount,
      });
      if (!hasAcceptedSnapshotForSession || (acceptedRuntimeId && msgRuntimeId && acceptedRuntimeId !== msgRuntimeId)) {
        sendSnapshotRequest(false);
      }
      return true;
    }

    // raw.type === 'folio:sm-snapshots'
    if (!Array.isArray(raw.snapshots)) {
      return true;
    }

    const basePatch: Partial<LivePreviewSmHandshakeDiagnostics> = {
      snapshotsReceived: diag.snapshotsReceived + 1,
      iframeHasApi: msgHasApi,
      iframeRuntimeId: msgRuntimeId ?? diag.iframeRuntimeId,
      iframeMachineCount: msgMachineCount ?? diag.iframeMachineCount,
      iframeReceivedRequestCount: msgReceivedRequestCount,
    };

    const tokenMatchesCurrentSession = msgToken === activeHandshakeToken;
    const runtimeMatchesVerifiedSession =
      msgToken === null && acceptedRuntimeId !== null && msgRuntimeId === acceptedRuntimeId;

    if (tokenMatchesCurrentSession || runtimeMatchesVerifiedSession) {
      if (msgRuntimeId) {
        acceptedRuntimeId = msgRuntimeId;
      }
      hasAcceptedSnapshotForSession = true;
      clearPendingTimers();
      const snapshots = raw.snapshots as readonly LivePreviewStateMachineSnapshot[];
      updateDiagnostics({
        ...basePatch,
        acceptedSnapshotCount: diag.acceptedSnapshotCount + 1,
        lastSnapshotMachineCount: snapshots.length,
      });
      options.onSnapshots(snapshots);
      return true;
    }

    // Reject stale token from a prior session, or unverified unsolicited broadcast before handshake completes.
    updateDiagnostics({
      ...basePatch,
      ignoredStaleMessageCount: diag.ignoredStaleMessageCount + 1,
    });

    if (
      msgToken === null &&
      !hasAcceptedSnapshotForSession &&
      unsolicitedFollowupRequests < MAX_UNSOLICITED_FOLLOWUP_REQUESTS
    ) {
      unsolicitedFollowupRequests += 1;
      sendSnapshotRequest(false);
    }
    return true;
  };

  const dispatchCommand = (payload: LivePreviewSmDispatchPayload) => {
    if (disposed) return;
    options.getActiveWindow()?.postMessage({ type: 'folio:sm-dispatch', payload }, '*');
  };

  const dispose = () => {
    disposed = true;
    clearPendingTimers();
  };

  return {
    setListenerReady,
    beginSession,
    handleIframeLoad,
    handleWindowMessage,
    dispatchCommand,
    getDiagnostics: () => diag,
    dispose,
  };
}
