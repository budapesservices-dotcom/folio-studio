import { describe, expect, it } from 'vitest';
import {
  createLivePreviewSmHandshakeController,
  extractLivePreviewStateMachineMeta,
  type LivePreviewPostMessageTarget,
  type LivePreviewSmHandshakeDiagnostics,
} from '../src/app/workspace/livePreviewSmHandshake';
import { createEmptyDocument, createInitialProject, createRectNode } from '../src/core/document/factory';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type ComponentDefinition,
  type ComponentInstanceNode,
  type FolioProject,
} from '../src/core/document/types';
import {
  buildLivePreviewStateMachineScript,
  type LivePreviewStateMachineSnapshot,
} from '../src/engines/animation';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';

function buildSampleProjectWithTwoComponentInstancesAndPageSm(): {
  project: FolioProject;
  pageHtml: string;
  cleanHtml: string;
} {
  const NOW_ISO = '2026-12-01T00:00:00.000Z';
  const baseProject = createInitialProject('Handshake Test');
  const page = baseProject.pages[0];

  const box = {
    ...createRectNode(0),
    id: 'hero-box',
    name: 'Hero Box',
    x: 40,
    y: 40,
    width: 120,
    height: 80,
  };
  const idleClip: AnimationClip = {
    id: 'clip-idle',
    name: 'Idle',
    pageId: page.id,
    durationMs: 400,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'tr-idle',
        targetNodeId: box.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-1', timeMs: 0, value: 1, easing: 'linear' }],
      },
    ],
  };
  const activeClip: AnimationClip = {
    id: 'clip-active',
    name: 'Active',
    pageId: page.id,
    durationMs: 400,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'tr-active',
        targetNodeId: box.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-2', timeMs: 0, value: 0.4, easing: 'linear' }],
      },
    ],
  };
  const pageSm: AnimationStateMachine = {
    id: 'sm-page-1',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Page Machine',
    pageId: page.id,
    enabled: true,
    defaultStateId: 'st-idle',
    exitBehavior: 'hold-last-pose',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    parameters: [{ id: 'p-on', name: 'isOn', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'st-idle', name: 'Idle', clipId: idleClip.id, playbackMode: 'loop', speed: 1 },
      { id: 'st-active', name: 'Active', clipId: activeClip.id, playbackMode: 'hold', speed: 1 },
    ],
    transitions: [
      {
        id: 't-on',
        fromStateId: 'st-idle',
        toStateId: 'st-active',
        conditions: [{ id: 'c-on', parameterId: 'p-on', op: 'isTrue' }],
        hasExitTime: false,
        durationMs: 100,
        easing: 'linear',
        interruptionPolicy: 'any',
        priority: 10,
      },
    ],
  };

  const compChild = {
    ...createRectNode(1),
    id: 'comp-pill',
    name: 'Pill',
    x: 0,
    y: 0,
    width: 80,
    height: 40,
  };
  const compClipA: AnimationClip = {
    id: 'c-clip-idle',
    name: 'Idle',
    pageId: 'component',
    durationMs: 300,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'c-tr-a',
        targetNodeId: compChild.id,
        property: 'opacity',
        keyframes: [{ id: 'c-kf-a', timeMs: 0, value: 0.5, easing: 'linear' }],
      },
    ],
  };
  const compClipB: AnimationClip = {
    id: 'c-clip-active',
    name: 'Active',
    pageId: 'component',
    durationMs: 300,
    loop: false,
    autoplay: false,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    tracks: [
      {
        id: 'c-tr-b',
        targetNodeId: compChild.id,
        property: 'opacity',
        keyframes: [{ id: 'c-kf-b', timeMs: 0, value: 1, easing: 'linear' }],
      },
    ],
  };
  const compSm: AnimationStateMachine = {
    id: 'sm-comp-1',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Card SM',
    pageId: 'component',
    enabled: true,
    defaultStateId: 'c-idle',
    exitBehavior: 'hold-last-pose',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    parameters: [{ id: 'cp-lit', name: 'lit', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'c-idle', name: 'Idle', clipId: compClipA.id, playbackMode: 'hold', speed: 1 },
      { id: 'c-active', name: 'Active', clipId: compClipB.id, playbackMode: 'hold', speed: 1 },
    ],
    transitions: [
      {
        id: 'ct-1',
        fromStateId: 'c-idle',
        toStateId: 'c-active',
        conditions: [{ id: 'cc-1', parameterId: 'cp-lit', op: 'isTrue' }],
        hasExitTime: false,
        durationMs: 0,
        easing: 'linear',
        interruptionPolicy: 'any',
        priority: 5,
      },
    ],
  };

  const componentDef: ComponentDefinition = {
    id: 'comp-card',
    name: 'Card',
    scope: 'global',
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    document: {
      ...createEmptyDocument('Card Doc'),
      width: 100,
      height: 60,
      nodes: [compChild],
    },
    animations: [compClipA, compClipB],
    stateMachines: [compSm],
  };

  const inst1: ComponentInstanceNode = {
    id: 'inst-1',
    type: 'component-instance',
    name: 'Card 1',
    parentId: null,
    componentId: componentDef.id,
    x: 40,
    y: 160,
    width: 100,
    height: 60,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    overrides: {},
  };
  const inst2: ComponentInstanceNode = {
    ...inst1,
    id: 'inst-2',
    name: 'Card 2',
    x: 180,
  };

  const project: FolioProject = {
    ...baseProject,
    components: [componentDef],
    animations: [idleClip, activeClip],
    stateMachines: [pageSm],
    pages: [
      {
        ...page,
        document: {
          ...page.document,
          nodes: [box, inst1, inst2],
        },
      },
    ],
  };

  const pageHtml = buildLivePreviewHtml(project, { pageId: page.id });
  const cleanProject = createInitialProject('Clean No SM');
  const cleanHtml = buildLivePreviewHtml(cleanProject, { pageId: cleanProject.pages[0].id });
  return { project, pageHtml, cleanHtml };
}

function makeFakeSnapshot(machineId: string, stateName = 'Idle'): LivePreviewStateMachineSnapshot {
  return {
    scopeKey: `page:${machineId}`,
    machineId,
    machineName: machineId,
    scopeKind: 'page',
    instanceId: null,
    instanceName: null,
    activeStateId: 'st-idle',
    activeStateName: stateName,
    activeBlendMode: 'override',
    activeStateTimeMs: 0,
    transition: null,
    exited: false,
    parameters: [{ id: 'p-1', name: 'isActive', type: 'boolean', value: false }],
    states: [{ id: 'st-idle', name: stateName }],
  };
}

function createFakeTimerDriver() {
  let nextId = 1;
  const tasks = new Map<number, { delayMs: number; fn: () => void }>();
  return {
    scheduleTimeout: (fn: () => void, ms: number): ReturnType<typeof setTimeout> => {
      const id = nextId++;
      tasks.set(id, { delayMs: ms, fn });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    cancelTimeout: (id: ReturnType<typeof setTimeout>) => {
      tasks.delete(id as unknown as number);
    },
    pendingCount: () => tasks.size,
    flushNext: () => {
      const nextEntry = [...tasks.entries()].sort((a, b) => a[1].delayMs - b[1].delayMs)[0];
      if (!nextEntry) return false;
      tasks.delete(nextEntry[0]);
      nextEntry[1].fn();
      return true;
    },
    flushAll: () => {
      while (tasks.size > 0) {
        const nextEntry = [...tasks.entries()].sort((a, b) => a[1].delayMs - b[1].delayMs)[0];
        if (!nextEntry) break;
        tasks.delete(nextEntry[0]);
        nextEntry[1].fn();
      }
    },
  };
}

describe('Phase 2E.4A — Live Preview State Machine Handshake Protocol', () => {
  it('extracts compiled machine count and docSignature metadata from generated srcDoc', () => {
    const { pageHtml, cleanHtml } = buildSampleProjectWithTwoComponentInstancesAndPageSm();
    const meta = extractLivePreviewStateMachineMeta(pageHtml);
    expect(meta.hasRuntime).toBe(true);
    expect(meta.compiledMachineCount).toBe(3);
    expect(meta.docSignature).toMatch(/^[a-f0-9]{8}$/);

    const cleanMeta = extractLivePreviewStateMachineMeta(cleanHtml);
    expect(cleanMeta.hasRuntime).toBe(false);
    expect(cleanMeta.compiledMachineCount).toBe(0);
    expect(cleanMeta.docSignature).toBeNull();
  });

  it('completes handshake via folio:sm-ready without relying on iframe onLoad and cancels retries', () => {
    const { pageHtml } = buildSampleProjectWithTwoComponentInstancesAndPageSm();
    const meta = extractLivePreviewStateMachineMeta(pageHtml);
    const timers = createFakeTimerDriver();
    const receivedByIframe: unknown[] = [];
    const activeWindow: LivePreviewPostMessageTarget = {
      postMessage: (msg) => receivedByIframe.push(msg),
    };
    const snapshotsLog: Array<readonly LivePreviewStateMachineSnapshot[]> = [];
    let latestDiag: LivePreviewSmHandshakeDiagnostics | null = null;

    const controller = createLivePreviewSmHandshakeController({
      getActiveWindow: () => activeWindow,
      onSnapshots: (snaps) => snapshotsLog.push(snaps),
      onDiagnosticsChange: (d) => {
        latestDiag = d;
      },
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    controller.setListenerReady(true);
    controller.beginSession(pageHtml);
    expect(timers.pendingCount()).toBeGreaterThan(0);

    // Simulate iframe announcing readiness (even if iframe.onload never fires due to slow subresources)
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-ready',
        runtimeId: 'rt-1',
        docSignature: meta.docSignature,
        machineCount: 3,
        hasApi: true,
        receivedRequestCount: 0,
      },
    });

    expect(receivedByIframe).toHaveLength(1);
    const req = receivedByIframe[0] as { type: string; handshakeToken: string };
    expect(req.type).toBe('folio:sm-request-snapshots');
    expect(req.handshakeToken).toBe(latestDiag!.handshakeToken);

    // Iframe responds echoing handshakeToken
    const snap = makeFakeSnapshot('sm-page-1');
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-1',
        docSignature: meta.docSignature,
        machineCount: 1,
        hasApi: true,
        receivedRequestCount: 1,
        handshakeToken: req.handshakeToken,
        snapshots: [snap],
      },
    });

    expect(snapshotsLog.at(-1)).toEqual([snap]);
    expect(timers.pendingCount()).toBe(0);
    expect(latestDiag!.iframeReadyReceived).toBe(true);
    expect(latestDiag!.iframeHasApi).toBe(true);
    expect(latestDiag!.iframeReceivedRequestCount).toBe(1);
    expect(latestDiag!.acceptedSnapshotCount).toBe(1);
    expect(latestDiag!.retryRequestsSent).toBe(0);
  });

  it('recovers via bounded retries if both initial folio:sm-ready and iframe onLoad were missed', () => {
    const { pageHtml } = buildSampleProjectWithTwoComponentInstancesAndPageSm();
    const meta = extractLivePreviewStateMachineMeta(pageHtml);
    const timers = createFakeTimerDriver();
    const receivedByIframe: unknown[] = [];
    const activeWindow: LivePreviewPostMessageTarget = {
      postMessage: (msg) => receivedByIframe.push(msg),
    };
    let currentSnapshots: readonly LivePreviewStateMachineSnapshot[] = [];

    const controller = createLivePreviewSmHandshakeController({
      getActiveWindow: () => activeWindow,
      onSnapshots: (snaps) => {
        currentSnapshots = snaps;
      },
      retryDelaysMs: [50, 150, 300],
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    controller.setListenerReady(true);
    controller.beginSession(pageHtml);
    expect(timers.pendingCount()).toBe(3);

    // First retry fires -> iframe receives request and replies
    expect(timers.flushNext()).toBe(true);
    expect(receivedByIframe).toHaveLength(1);
    const req = receivedByIframe[0] as { type: string; handshakeToken: string };

    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-retry',
        docSignature: meta.docSignature,
        machineCount: 1,
        hasApi: true,
        receivedRequestCount: 1,
        handshakeToken: req.handshakeToken,
        snapshots: [makeFakeSnapshot('sm-page-1')],
      },
    });

    expect(currentSnapshots).toHaveLength(1);
    expect(timers.pendingCount()).toBe(0);
    expect(controller.getDiagnostics().retryRequestsSent).toBe(1);

    // If iframe never responds at all, retries are strictly bounded and stop
    const unresponsiveController = createLivePreviewSmHandshakeController({
      getActiveWindow: () => activeWindow,
      onSnapshots: () => {},
      retryDelaysMs: [50, 150, 300],
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });
    unresponsiveController.setListenerReady(true);
    unresponsiveController.beginSession(pageHtml);
    timers.flushAll();
    expect(unresponsiveController.getDiagnostics().retryRequestsSent).toBe(3);
  });

  it('rejects messages from non-active iframes and prevents stale snapshots from resurrecting HUD after preview/page change', () => {
    const { pageHtml, cleanHtml } = buildSampleProjectWithTwoComponentInstancesAndPageSm();
    const meta = extractLivePreviewStateMachineMeta(pageHtml);
    const timers = createFakeTimerDriver();
    const activeWindow: LivePreviewPostMessageTarget = { postMessage: () => {} };
    const staleOtherWindow: LivePreviewPostMessageTarget = { postMessage: () => {} };
    let currentSnapshots: readonly LivePreviewStateMachineSnapshot[] = [];
    let hudClosedCount = 0;

    const controller = createLivePreviewSmHandshakeController({
      getActiveWindow: () => activeWindow,
      onSnapshots: (snaps) => {
        currentSnapshots = snaps;
      },
      onCloseHud: () => {
        hudClosedCount += 1;
      },
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    controller.setListenerReady(true);
    controller.beginSession(pageHtml);
    const token1 = controller.getDiagnostics().handshakeToken;

    // 1. Wrong source iframe must be rejected
    controller.handleWindowMessage({
      source: staleOtherWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-rogue',
        docSignature: meta.docSignature,
        handshakeToken: token1,
        snapshots: [makeFakeSnapshot('sm-rogue')],
      },
    });
    expect(currentSnapshots).toEqual([]);
    expect(controller.getDiagnostics().ignoredWrongSourceCount).toBe(1);

    // 2. Valid active iframe completes session 1
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-page-a',
        docSignature: meta.docSignature,
        handshakeToken: token1,
        snapshots: [makeFakeSnapshot('sm-page-1')],
      },
    });
    expect(currentSnapshots).toHaveLength(1);

    // 3. Refresh/rotate session on same page -> stale token1 reply from dying doc MUST be rejected
    controller.beginSession(pageHtml);
    expect(currentSnapshots).toEqual([]);
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-page-a',
        docSignature: meta.docSignature,
        handshakeToken: token1,
        snapshots: [makeFakeSnapshot('sm-page-1')],
      },
    });
    expect(currentSnapshots).toEqual([]);
    expect(controller.getDiagnostics().ignoredStaleMessageCount).toBe(1);

    // 4. Stale docSignature from an older previewHtml revision MUST be rejected even with new token
    const token2 = controller.getDiagnostics().handshakeToken;
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-old-doc',
        docSignature: '00000000',
        handshakeToken: token2,
        snapshots: [makeFakeSnapshot('sm-old-doc')],
      },
    });
    expect(currentSnapshots).toEqual([]);
    expect(controller.getDiagnostics().ignoredStaleMessageCount).toBe(2);

    // 5. Switching to a page WITHOUT State Machines resets HUD and ignores late snapshots permanently
    controller.beginSession(cleanHtml);
    expect(currentSnapshots).toEqual([]);
    expect(hudClosedCount).toBe(1);
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-snapshots',
        runtimeId: 'rt-page-a',
        docSignature: meta.docSignature,
        handshakeToken: token2,
        snapshots: [makeFakeSnapshot('sm-page-1')],
      },
    });
    expect(currentSnapshots).toEqual([]);
    expect(controller.getDiagnostics().ignoredStaleMessageCount).toBe(1);
  });

  it('wires real compiled buildLivePreviewStateMachineScript end-to-end with handshake controller and per-instance dispatch', () => {
    const { project, pageHtml } = buildSampleProjectWithTwoComponentInstancesAndPageSm();
    const script = buildLivePreviewStateMachineScript(project, project.pages[0]);
    expect(script).toBeTruthy();

    const timers = createFakeTimerDriver();
    const iframeListeners: Array<(ev: { data: unknown }) => void> = [];
    let currentSnapshots: readonly LivePreviewStateMachineSnapshot[] = [];

    const mockIframeWindow: LivePreviewPostMessageTarget & {
      addEventListener: (type: string, fn: (ev: { data: unknown }) => void) => void;
      matchMedia: () => { matches: boolean };
      parent?: LivePreviewPostMessageTarget;
      __FOLIO_SM__?: unknown;
    } = {
      postMessage: (msg) => {
        for (const fn of iframeListeners) {
          fn({ data: msg });
        }
      },
      addEventListener: (type, fn) => {
        if (type === 'message') iframeListeners.push(fn);
      },
      matchMedia: () => ({ matches: true }),
    };

    const controller = createLivePreviewSmHandshakeController({
      getActiveWindow: () => mockIframeWindow,
      onSnapshots: (snaps) => {
        currentSnapshots = snaps;
      },
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });

    const parentPostTarget: LivePreviewPostMessageTarget = {
      postMessage: (msg) => {
        controller.handleWindowMessage({ source: mockIframeWindow, data: msg });
      },
    };
    mockIframeWindow.parent = parentPostTarget;

    controller.setListenerReady(true);
    controller.beginSession(pageHtml);

    // Execute the compiled runtime script inside our sandboxed mock iframe environment
    const mockDocument = {
      readyState: 'complete',
      querySelectorAll: () => [],
      addEventListener: () => {},
    };
    const runner = new Function('window', 'document', script!);
    runner(mockIframeWindow, mockDocument);

    // Handshake completes immediately on iframe boot via folio:sm-ready -> request -> snapshots!
    expect(currentSnapshots).toHaveLength(3);
    const diag = controller.getDiagnostics();
    expect(diag.hasRuntimeInSrcDoc).toBe(true);
    expect(diag.compiledMachineCount).toBe(3);
    expect(diag.iframeReadyReceived).toBe(true);
    expect(diag.iframeHasApi).toBe(true);
    expect(diag.iframeReceivedRequestCount).toBeGreaterThanOrEqual(1);
    expect(diag.ignoredWrongSourceCount).toBe(0);
    expect(timers.pendingCount()).toBe(0);

    // Verify per-instance dispatch updates ONLY instance 1 while instance 2 remains Idle
    const inst1Snap = currentSnapshots.find((s) => s.instanceId === 'inst-1')!;
    const inst2Snap = currentSnapshots.find((s) => s.instanceId === 'inst-2')!;
    expect(inst1Snap.activeStateName).toBe('Idle');
    expect(inst2Snap.activeStateName).toBe('Idle');

    controller.dispatchCommand({
      scopeKey: inst1Snap.scopeKey,
      action: 'set-param',
      parameterId: 'cp-lit',
      value: true,
    });

    const afterInst1 = currentSnapshots.find((s) => s.instanceId === 'inst-1')!;
    const afterInst2 = currentSnapshots.find((s) => s.instanceId === 'inst-2')!;
    expect(afterInst1.activeStateName).toBe('Active');
    expect(afterInst2.activeStateName).toBe('Idle');
  });

  it('defers external Google Fonts stylesheets after runtime scripts and captures folio:sm-error diagnostics', () => {
    const { project } = buildSampleProjectWithTwoComponentInstancesAndPageSm();
    const page = project.pages[0];
    const withGoogleFont: FolioProject = {
      ...project,
      pages: [
        {
          ...page,
          document: {
            ...page.document,
            nodes: [
              ...page.document.nodes,
              {
                id: 'headline-gf',
                type: 'text',
                name: 'Headline',
                text: 'Hello',
                x: 20,
                y: 20,
                width: 240,
                height: 40,
                rotation: 0,
                opacity: 1,
                visible: true,
                locked: false,
                onCanvas: true,
                style: {
                  fill: '#111111',
                  fontFamily: '"Playfair Display", Georgia, serif',
                  fontSize: 32,
                  fontWeight: 700,
                  letterSpacing: 0,
                  lineHeight: 1.2,
                  textAlign: 'left',
                },
              },
            ],
          },
        },
      ],
    };

    const html = buildLivePreviewHtml(withGoogleFont, { pageId: page.id });
    const smScriptPos = html.indexOf('window.__FOLIO_SM__');
    const googleFontLinkPos = html.indexOf('https://fonts.googleapis.com/css2?');
    expect(smScriptPos).toBeGreaterThan(-1);
    expect(googleFontLinkPos).toBeGreaterThan(-1);
    // External Google Fonts stylesheet MUST come after inline runtime scripts so slow CI font fetches cannot block script boot.
    expect(googleFontLinkPos).toBeGreaterThan(smScriptPos);

    const activeWindow: LivePreviewPostMessageTarget = { postMessage: () => {} };
    const timers = createFakeTimerDriver();
    const controller = createLivePreviewSmHandshakeController({
      getActiveWindow: () => activeWindow,
      onSnapshots: () => {},
      scheduleTimeout: timers.scheduleTimeout,
      cancelTimeout: timers.cancelTimeout,
    });
    controller.setListenerReady(true);
    controller.beginSession(html);
    controller.handleWindowMessage({
      source: activeWindow,
      data: {
        type: 'folio:sm-error',
        runtimeId: 'rt-err',
        docSignature: controller.getDiagnostics().expectedDocSignature,
        error: 'Simulated boot failure',
      },
    });
    expect(controller.getDiagnostics().iframeRuntimeError).toBe('Simulated boot failure');
    controller.dispose();
  });
});

