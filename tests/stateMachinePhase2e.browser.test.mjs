import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const HYDRATED_SHELL_EXPR =
  `!document.querySelector('.project-hydration-overlay') && !document.querySelector('.app-shell.is-hydrating')`;

async function startViteApp() {
  const server = await createViteServer({
    configFile: resolve(process.cwd(), 'vite.config.ts'),
    base: '/',
    mode: 'test',
    logLevel: 'error',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
  });
  await server.listen();

  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Vite did not expose its HTTP server address.');
  }

  const url = `http://127.0.0.1:${address.port}/`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Vite still booting
      }
      await delay(50);
    }
    if (!ready) throw new Error('Vite-served Folio App did not become ready.');
    return { url, close: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function waitForApp(browser, expression, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastNavigationError = null;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    try {
      await browser.evaluate(
        `new Promise((resolve,reject)=>{const deadline=Date.now()+${remaining};` +
          `const check=()=>{let passed=false;try{passed=Boolean(${expression});}catch(error){reject(error);return;}` +
          `if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for "+${JSON.stringify(description)}));` +
          `else setTimeout(check,40);};check();})`,
      );
      return;
    } catch (error) {
      const message = String(error);
      if (
        /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id|No frame with given id/i.test(
          message,
        )
      ) {
        lastNavigationError = message;
        await delay(40);
        continue;
      }
      throw new Error(`Browser wait failed (${description}): ${message}`);
    }
  }
  throw new Error(
    `Browser wait failed (${description}): timed out after ${timeout}ms` +
      (lastNavigationError ? `; last transient navigation error: ${lastNavigationError}` : ''),
  );
}



/**
 * Drives a real Chromium mouse gesture through CDP so native Pointer Events,
 * pointer capture, and modifier keys behave exactly as they do for a user.
 * Synthetic PointerEvent dispatches do not create an active browser pointer
 * and therefore cannot faithfully exercise setPointerCapture().
 */
async function dragPhonemeTimeline(browser, tokenId, deltaMs, { edge = 'move', altKey = false } = {}) {
  const tokenSelector = `[data-testid="sm-phoneme-lane-token-${tokenId}"]`;
  const handleSelector = edge === 'move' ? null : `[data-phoneme-resize="${edge}"]`;
  const points = await browser.evaluate(`(async () => {
    const token = document.querySelector(${JSON.stringify(tokenSelector)});
    const track = token?.closest('.sm-phoneme-lane-track');
    const target = ${JSON.stringify(edge)} === 'move'
      ? token
      : token?.querySelector(${JSON.stringify(handleSelector)});
    if (!token || !track || !target) {
      throw new Error('Phoneme drag target is missing: ' + ${JSON.stringify(edge)});
    }

    // The facial controls live in a vertically scrollable Inspector. Make the
    // target physically visible before asking Chromium to synthesize real input.
    target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

    const durationMs = Number.parseFloat(
      track.parentElement?.querySelector('.sm-phoneme-lane-ruler span:last-child')?.textContent ?? '',
    );
    const trackRect = track.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (!(durationMs > 0 && trackRect.width > 0 && targetRect.width > 0 && targetRect.height > 0)) {
      throw new Error('Invalid phoneme drag geometry');
    }
    const start = {
      x: targetRect.left + targetRect.width / 2,
      y: targetRect.top + targetRect.height / 2,
    };
    const end = {
      x: start.x + trackRect.width * (${Number(deltaMs)} / durationMs),
      y: start.y,
    };
    const viewportVisible =
      start.x >= 0 && start.x < innerWidth && start.y >= 0 && start.y < innerHeight;
    const hit = viewportVisible ? document.elementFromPoint(start.x, start.y) : null;
    if (!hit || !(hit === target || target.contains(hit))) {
      const blocker = hit instanceof Element
        ? { tag: hit.tagName, className: String(hit.className ?? ''), testId: hit.getAttribute('data-testid') }
        : null;
      throw new Error('Phoneme drag target is not hit-testable after scrolling: ' + JSON.stringify({
        edge: ${JSON.stringify(edge)},
        start,
        viewport: { width: innerWidth, height: innerHeight },
        targetRect: targetRect.toJSON(),
        trackRect: trackRect.toJSON(),
        blocker,
      }));
    }
    return { start, end };
  })()`);

  // Capture the actual browser-generated pointer stream at the track so a
  // failed assertion distinguishes missing native events from a rejected edit.
  await browser.evaluate(`(() => {
    const track = document.querySelector(${JSON.stringify(tokenSelector)})?.closest('.sm-phoneme-lane-track');
    if (!track) throw new Error('Phoneme lane track missing before gesture instrumentation');
    const trace = [];
    window.__folioPhonemeDragTrace = trace;
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture']) {
      track.addEventListener(type, (event) => {
        const target = event.target instanceof Element ? event.target : null;
        trace.push({
          type: event.type,
          pointerId: event.pointerId,
          pointerType: event.pointerType,
          button: event.button,
          buttons: event.buttons,
          clientX: event.clientX,
          altKey: event.altKey,
          targetTokenId: target?.closest('[data-phoneme-token-id]')?.getAttribute('data-phoneme-token-id') ?? null,
          targetTag: target?.tagName ?? null,
        });
      }, true);
    }
  })()`);

  const modifiers = altKey ? 1 : 0;
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: points.start.x,
    y: points.start.y,
    modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: points.start.x,
    y: points.start.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
    modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: points.end.x,
    y: points.end.y,
    button: 'left',
    buttons: 1,
    modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: points.end.x,
    y: points.end.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
    modifiers,
  });

  await browser.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  const diagnostics = await browser.evaluate(`(() => {
    const token = document.querySelector(${JSON.stringify(tokenSelector)});
    const track = token?.closest('.sm-phoneme-lane-track');
    const trace = window.__folioPhonemeDragTrace ?? [];
    const details = {
      edge: ${JSON.stringify(edge)},
      altKey: ${Boolean(altKey)},
      trace,
      tokenLeft: token?.style.left ?? null,
      tokenWidth: token?.style.width ?? null,
      tokenDragging: token?.classList.contains('is-dragging') ?? false,
      startValue: document.querySelector('[aria-label="Phoneme start ' + ${JSON.stringify(tokenId)} + '"]')?.value ?? null,
      endValue: document.querySelector('[aria-label="Phoneme end ' + ${JSON.stringify(tokenId)} + '"]')?.value ?? null,
      trackPointerCapture: trace.length ? track?.hasPointerCapture(trace.find((entry) => entry.type === 'pointerdown')?.pointerId ?? -1) ?? false : false,
    };
    window.__folioLastPhonemeDrag = details;
    return details;
  })()`);
  if (!diagnostics.trace.some((event) => event.type === 'pointerdown') ||
      !diagnostics.trace.some((event) => event.type === 'pointermove') ||
      !diagnostics.trace.some((event) => event.type === 'pointerup')) {
    throw new Error('Native phoneme pointer stream incomplete: ' + JSON.stringify(diagnostics));
  }
  return diagnostics;
}

async function readPersistedStateMachineState(browser, stateId) {
  return browser.evaluate(
    `(async()=> {
      const open=indexedDB.open('folio-studio');
      const db=await new Promise((resolve,reject)=>{
        open.onsuccess=()=>resolve(open.result);
        open.onerror=()=>reject(open.error||new Error('IndexedDB open failed while reading State Machine persistence'));
        open.onblocked=()=>reject(new Error('IndexedDB read was blocked'));
      });
      try {
        if(!db.objectStoreNames.contains('projects'))throw new Error('Native projects object store missing');
        const tx=db.transaction('projects','readonly');
        const request=tx.objectStore('projects').getAll();
        let records=[];
        request.onsuccess=()=>{records=request.result||[];};
        await new Promise((resolve,reject)=>{
          tx.oncomplete=resolve;
          tx.onerror=()=>reject(tx.error||new Error('State Machine persistence read failed'));
          tx.onabort=()=>reject(tx.error||new Error('State Machine persistence read aborted'));
        });
        const roots=records.filter((record)=>record&&record.metadata&&typeof record.metadata.id==='string'&&
          record.metadata.id!=='folio-component-canvas'&&!record.metadata.id.startsWith('folio-page-'));
        if(roots.length!==1)throw new Error('Expected one root project, found '+roots.length);
        const project=roots[0];
        const machine=(project.stateMachines||[]).find((item)=>item.pageId===project.activePageId);
        const state=machine?.states?.find((item)=>item.id===${JSON.stringify(stateId)});
        return {
          projectId:project.metadata.id,
          activePageId:project.activePageId,
          machineId:machine?.id??null,
          stateId:state?.id??null,
          blendMode:state?.blendMode??null,
          inputConfig:machine?.input??null,
        };
      } finally {
        db.close();
      }
    })()`,
  );
}

async function collectLivePreviewSmDiagnostics(browser) {
  try {
    const domDiag = await browser.evaluate(`(() => {
      const pane = document.querySelector('.live-preview-pane');
      const iframe = document.querySelector('iframe.live-preview-iframe');
      const toggle = document.querySelector('[data-testid="live-preview-sm-toggle"]');
      const srcDoc = iframe ? (iframe.getAttribute('srcdoc') || '') : '';
      const metaMatch = /\\/\\*\\s*FOLIO_SM_META:count=(\\d+);sig=([a-f0-9]+)\\s*\\*\\//i.exec(srcDoc);
      let handshake = null;
      if (pane) {
        const rawDiag = pane.getAttribute('data-sm-handshake-diag');
        if (rawDiag) {
          try {
            handshake = JSON.parse(rawDiag);
          } catch {
            handshake = { parseError: true, rawDiag };
          }
        }
      }
      return {
        paneMounted: Boolean(pane),
        iframeMounted: Boolean(iframe),
        iframeSandbox: iframe ? iframe.getAttribute('sandbox') : null,
        srcDocLength: srcDoc.length,
        srcDocHasRuntimeGlobal: srcDoc.includes('window.__FOLIO_SM__'),
        srcDocHasSnapshotBridge: srcDoc.includes('folio:sm-snapshots'),
        srcDocHasBlendPayload: srcDoc.includes('"blend1D"'),
        srcDocCompiledMachineCount: metaMatch ? Number.parseInt(metaMatch[1], 10) : 0,
        srcDocSignature: metaMatch ? metaMatch[2] : null,
        hudTogglePresent: Boolean(toggle),
        hudToggleText: toggle?.textContent?.trim() || '',
        handshake,
        runtimeErrors: window.__folioSmErrors || [],
      };
    })()`);
    return {
      ...domDiag,
      consoleErrors: (browser.consoleErrors ?? []).slice(-20),
      pageErrors: (browser.pageErrors ?? []).slice(-20),
    };
  } catch (error) {
    return {
      diagnosticCollectionError: String(error),
      consoleErrors: (browser.consoleErrors ?? []).slice(-20),
      pageErrors: (browser.pageErrors ?? []).slice(-20),
    };
  }
}

async function waitForLivePreviewSmHud(browser, expression, description, timeout = 15000) {
  try {
    await waitForApp(browser, expression, description, timeout);
  } catch (error) {
    const diagnostics = await collectLivePreviewSmDiagnostics(browser);
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nLive Preview State Machine Handshake Diagnostics: ${JSON.stringify(diagnostics, null, 2)}`,
    );
  }
}

describe('Phase 2E — Native Animation State Machine V1 (Chromium E2E)', () => {
  let sharedServer = null;

  beforeAll(async () => {
    if (!chromium) {
      throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    }
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node WebSocket API is unavailable.');
    }
    sharedServer = await startViteApp();
  }, 30_000);

  afterAll(async () => {
    if (sharedServer) {
      await sharedServer.close();
      sharedServer = null;
    }
  });

  it(
    'authors a Page State Machine on Main Canvas, runs live transitions, supports Undo/Redo, and persists across IndexedDB reload',
    async () => {
      if (!sharedServer) throw new Error('Shared Vite test server was not initialized.');

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-sm-page-2e-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="main-canvas-rig-mode-btn"]'))`,
          'Folio Studio hydrated',
        );

        await browser.evaluate(`(() => {
          window.__folioSmErrors = [];
          window.addEventListener('error', (e) => window.__folioSmErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioSmErrors.push(String(e.reason || e)));
        })()`);

        // 1. Open Page Rig Mode -> switch to State Machine tab
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="timeline-tab-state-machine"]'))`,
          'State Machine tab visible in Main Canvas dock',
        );
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-state-machine"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="state-machine-panel"]')?.getAttribute('data-scope') === 'main'`,
          'Main Canvas State Machine panel open with main scope',
        );

        // 2. Create starter Page State Machine and add Trigger parameter
        await browser.evaluate(`document.querySelector('[data-testid="sm-new-machine-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-auto-layout-btn"]')) && document.querySelectorAll('[data-testid^="sm-node-state-"]').length === 2`,
          'Starter Page State Machine created with 2 states',
        );

        await browser.evaluate(`document.querySelector('[data-testid="sm-add-trig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-param-fire-"]').length === 1`,
          'Trigger parameter added',
        );
        // State pose blend is an editable AST property and must survive reload.
        await browser.evaluate(`document.querySelector('.sm-node-state-select-btn').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-state-blend-mode-select"]'))`,
          'State Inspector exposes Pose Blend mode',
        );
        const selectedStateId = await browser.evaluate(`(() => {
          const button = document.querySelector('.sm-node-state-select-btn');
          const node = button?.closest('[data-testid^="sm-node-state-"]');
          return node?.getAttribute('data-testid')?.slice('sm-node-state-'.length) ?? null;
        })()`);
        expect(selectedStateId).toBeTruthy();
        const initialBlendMode = await browser.evaluate(
          `document.querySelector('[data-testid="sm-state-blend-mode-select"]').value`,
        );
        expect(initialBlendMode).toBe('override');
        await browser.evaluate(`(() => {
          const select = document.querySelector('[data-testid="sm-state-blend-mode-select"]');
          select.value = 'additive';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-state-blend-mode-select"]')?.value === 'additive'`,
          'State pose blend changed to Additive',
        );

        // 3. Start Live Play, verify initial state, toggle Boolean -> transitions to Active
        await browser.evaluate(`document.querySelector('[data-testid="sm-live-play-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-live-status"]')?.textContent?.trim())`,
          'Live status badge visible',
        );
        const initialLiveState = await browser.evaluate(
          `document.querySelector('[data-testid="sm-live-status"]').textContent.trim()`,
        );
        expect(initialLiveState).toBe('Hero Entrance');

        await browser.evaluate(`document.querySelector('[data-testid^="sm-param-input-"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-live-status"]')?.textContent?.trim() === 'Active'`,
          'Live Page State Machine transitioned to Active',
        );

        // Stop Live Play
        await browser.evaluate(`document.querySelector('[data-testid="sm-live-play-btn"]').click()`);
        await waitForApp(
          browser,
          `!document.querySelector('[data-testid="sm-live-status"]') || document.querySelector('[data-testid="sm-live-play-btn"]')?.textContent?.includes('Play')`,
          'Live Play stopped',
        );

        // 4. Undo follows chronological AST edits: revert Blend Mode first, then Trigger.
        await browser.evaluate(`document.querySelector('button[aria-label="Undo"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-state-blend-mode-select"]')?.value === 'override' && document.querySelectorAll('[data-testid^="sm-param-fire-"]').length === 1`,
          'Undo reverted State Pose Blend without removing Trigger',
        );
        await browser.evaluate(`document.querySelector('button[aria-label="Undo"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-param-fire-"]').length === 0`,
          'Undo removed Trigger parameter',
        );
        await browser.evaluate(`document.querySelector('button[aria-label="Redo"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-param-fire-"]').length === 1 && document.querySelector('[data-testid="sm-state-blend-mode-select"]')?.value === 'override'`,
          'Redo restored Trigger parameter',
        );
        await browser.evaluate(`document.querySelector('button[aria-label="Redo"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-state-blend-mode-select"]')?.value === 'additive'`,
          'Redo restored Additive State Pose Blend',
        );

        // 4a. Test Character Input only after the Undo/Redo history assertions.
        // This keeps input-authoring edits from changing the chronological undo sequence above.
        await browser.evaluate(`document.querySelector('.sm-graph-scroll').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-machine-inspector"]') && document.querySelector('[data-testid="sm-input-enabled"]'))`,
          'Machine settings restored after Undo/Redo assertions',
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-input-enabled"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-input-enabled"]')?.checked === true && Boolean(document.querySelector('[data-testid="sm-input-key-moveX-positive"]'))`,
          'Character Input enabled with default bindings',
        );
        await browser.evaluate(`(() => {
          const details = document.querySelector('[data-testid="sm-character-input-settings"] details');
          if (details) details.open = true;
          const input = document.querySelector('[data-testid="sm-input-key-moveX-positive"]');
          if (!input) throw new Error('Move Horizontal positive key editor was not rendered');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'KeyL');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-input-key-moveX-positive"]')?.value === 'KeyL'`,
          'Move Horizontal positive keyboard key remapped',
        );

        const mappedJumpParameterId = await browser.evaluate(`(() => {
          const select = document.querySelector('[data-testid="sm-input-parameter-jump"]');
          if (!select) throw new Error('Jump parameter mapping selector was not rendered');
          const option = [...select.options].find((entry) =>
            entry.value && entry.textContent.includes('(trigger)'),
          );
          if (!option) throw new Error('Trigger parameter option is missing from Jump mapping');
          select.value = option.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          return option.value;
        })()`);
        expect(mappedJumpParameterId).toBeTruthy();
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-input-parameter-jump"]')?.value === ${JSON.stringify(mappedJumpParameterId)}`,
          'Jump input mapped to the State Machine Trigger parameter',
        );

        // 5. Wait for the final canonical revision to be durably committed before reload.
        // The status transitions are revision-fenced; save-saved is published only after the IndexedDB transaction completes.
        await waitForApp(
          browser,
          `document.querySelector('.app-shell')?.getAttribute('data-save-status')==='saving'`,
          'Final State Machine revision entered autosave',
        );
        await waitForApp(
          browser,
          `document.querySelector('.app-shell')?.getAttribute('data-save-status')==='saved'`,
          'Final State Machine revision committed to IndexedDB',
        );
        const persistedStateBeforeReload = await readPersistedStateMachineState(browser, selectedStateId);
        expect(persistedStateBeforeReload).toMatchObject({
          stateId: selectedStateId,
          blendMode: 'additive',
          inputConfig: {
            enabled: true,
            bindings: {
              moveX: expect.arrayContaining([
                { device: 'keyboard', code: 'KeyL', value: 1 },
              ]),
            },
            parameterMap: { jump: mappedJumpParameterId },
          },
        });
        await browser.evaluate(`(() => {
          window.__folioSmPreReload = true;
          window.location.reload();
        })()`);
        await waitForApp(
          browser,
          `!window.__folioSmPreReload && ${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="main-canvas-rig-mode-btn"]'))`,
          'Folio Studio hydrated after reload',
        );

        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="timeline-tab-state-machine"]'))`,
          'State Machine tab visible after reload',
        );
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-state-machine"]').click()`);
        await waitForApp(
          browser,
          `(() => {
            const panel = document.querySelector('[data-testid="state-machine-panel"][data-scope="main"]');
            return panel?.querySelectorAll('[data-testid^="sm-node-state-"]').length === 2
              && panel?.querySelectorAll('[data-testid^="sm-param-fire-"]').length === 1;
          })()`,
          'Page State Machine states and Trigger parameter persisted across IndexedDB reload',
        );

        // Confirm that hydration/recovery did not rewrite the persisted state after reload.
        const persistedStateAfterReload = await readPersistedStateMachineState(browser, selectedStateId);
        expect(persistedStateAfterReload).toMatchObject({ stateId: selectedStateId, blendMode: 'additive' });

        // Scope selection and inspector assertions to the Main Canvas State Machine panel.
        await browser.evaluate(`(() => {
          const panel = document.querySelector('[data-testid="state-machine-panel"][data-scope="main"]');
          const node = panel?.querySelector('[data-testid="sm-node-state-${selectedStateId}"]');
          const button = node?.querySelector('.sm-node-state-select-btn');
          if (!button) throw new Error('Reloaded State Machine state selection button is missing.');
          button.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-node-state-${selectedStateId}"] .sm-node-state-select-btn')?.getAttribute('aria-pressed') === 'true'`,
          'Reloaded State Machine node selection applied',
        );
        await waitForApp(
          browser,
          `(() => {
            const panel = document.querySelector('[data-testid="state-machine-panel"][data-scope="main"]');
            const selectedNode = panel?.querySelector('.sm-node-state.is-selected');
            const selectedId = selectedNode?.getAttribute('data-testid')?.slice('sm-node-state-'.length);
            const blendMode = panel?.querySelector('[data-testid="sm-state-blend-mode-select"]')?.value;
            return selectedId === '${selectedStateId}' && blendMode === 'additive';
          })()`,
          'Main State Machine Inspector restores Additive pose blend for the selected State ID after reload',
        );

        // Character Input must rehydrate into the authoring Inspector, not only remain in IndexedDB.
        await browser.evaluate(`document.querySelector('.sm-graph-scroll').click()`);
        await waitForApp(
          browser,
          `(() => {
            const panel = document.querySelector('[data-testid="sm-machine-inspector"]');
            return panel?.querySelector('[data-testid="sm-input-enabled"]')?.checked === true
              && panel?.querySelector('[data-testid="sm-input-key-moveX-positive"]')?.value === 'KeyL'
              && panel?.querySelector('[data-testid="sm-input-parameter-jump"]')?.value === ${JSON.stringify(mappedJumpParameterId)};
          })()`,
          'Character Input keyboard and Trigger parameter mappings restore in the Inspector after reload',
        );

        const runtimeErrors = await browser.evaluate(`window.__folioSmErrors || []`);
        expect(runtimeErrors).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    60_000,
  );

  it(
    'bridges Node Logic to Page State Machine, compiles React TSX useFolioStateMachine, and drives Live Preview Interactive HUD',
    async () => {
      if (!sharedServer) throw new Error('Shared Vite test server was not initialized.');

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-sm-fullstack-2e-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="main-canvas-rig-mode-btn"]'))`,
          'Folio Studio hydrated',
        );

        await browser.evaluate(`(() => {
          window.__folioSmErrors = [];
          window.addEventListener('error', (e) => window.__folioSmErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioSmErrors.push(String(e.reason || e)));
        })()`);

        // 1. Page Rig Mode requires a rig before Bone Timeline exposes clip controls.
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="bone-timeline-empty-no-rig"]')) && Boolean(document.querySelector('[data-testid="bone-timeline-create-rig-btn"]'))`,
          'Page Bone Timeline empty state and Create Rig action ready',
        );
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-create-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="bone-timeline-create-clip-btn"]')) && Boolean(document.querySelector('[data-testid="timeline-tab-state-machine"]'))`,
          'Page Rig created and Bone Timeline clip controls ready',
        );
        const initialClipCount = await browser.evaluate(`
          Array.from(document.querySelector('[data-testid="bone-timeline-clip-select"]').options)
            .filter((option) => option.value).length
        `);
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-create-clip-btn"]').click()`);
        await waitForApp(
          browser,
          `Array.from(document.querySelector('[data-testid="bone-timeline-clip-select"]').options)
            .filter((option) => option.value).length === ${initialClipCount + 1}`,
          'First new Animation Clip created in Bone Timeline',
        );
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-create-clip-btn"]').click()`);
        await waitForApp(
          browser,
          `Array.from(document.querySelector('[data-testid="bone-timeline-clip-select"]').options)
            .filter((option) => option.value).length === ${initialClipCount + 2}`,
          'Second new Animation Clip created in Bone Timeline',
        );
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-state-machine"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-new-machine-btn"]'))`,
          'New State Machine button ready after clips exist',
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-new-machine-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-node-state-"]').length === 2`,
          'Page State Machine created',
        );

        // Author a 1D Blend state from the active Page clips.
        await browser.evaluate(`document.querySelector('[data-testid="sm-add-num-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('.sm-param-num-input').length === 1`,
          'First Number parameter added',
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-add-num-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('.sm-param-num-input').length === 2`,
          'Second Number parameter added',
        );
        await browser.evaluate(`(() => {
          const stateButton = Array.from(document.querySelectorAll('.sm-node-state-select-btn'))
            .find((button) => button.textContent.trim() === 'Hero Entrance');
          if (!stateButton) throw new Error('Hero Entrance state button not found.');
          stateButton.click();
        })()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-state-type-select"]'))`,
          'State Inspector opened for Hero Entrance',
        );
        await browser.evaluate(`(() => {
          const select = document.querySelector('[data-testid="sm-state-type-select"]');
          select.value = 'blend1D';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid="sm-blend-entry"]').length === 2`,
          '1D Blend State authored with two clip entries',
        );
        const blendAuthoring = await browser.evaluate(`(() => {
          const selector = document.querySelector('[data-testid="sm-blend-parameter-select"]');
          const entries = Array.from(document.querySelectorAll('[data-testid="sm-blend-entry"]'));
          return {
            parameterOptions: selector?.options.length ?? 0,
            selectedParameter: selector?.value ?? '',
            entryCount: entries.length,
            thresholds: entries.map((entry) => Number(entry.querySelector('[data-testid^="sm-blend-threshold-"]')?.value)),
            graphLabel: document.querySelector('.sm-node-state-clip')?.textContent?.trim() ?? '',
          };
        })()`);
        expect(blendAuthoring.parameterOptions).toBe(2);
        expect(blendAuthoring.entryCount).toBe(2);
        expect(blendAuthoring.thresholds).toHaveLength(2);
        expect(blendAuthoring.thresholds.every(Number.isFinite)).toBe(true);
        expect(blendAuthoring.thresholds[0]).toBeLessThan(blendAuthoring.thresholds[1]);
        expect(blendAuthoring.graphLabel).toContain('1D Blend');
        await browser.evaluate(`(() => {
          const selector = document.querySelector('[data-testid="sm-blend-parameter-select"]');
          selector.value = selector.options[1].value;
          selector.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-blend-parameter-select"]')?.selectedIndex === 1 && document.querySelectorAll('[data-testid="sm-blend-entry"]').length === 2`,
          'Blend thresholds remain valid after switching Number parameters',
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-live-play-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-live-status"]')?.textContent?.trim() === 'Hero Entrance'`,
          'Blend State entered in Live Play',
        );
        const liveNumberId = await browser.evaluate(
          `document.querySelector('[data-testid="sm-blend-parameter-select"]').value`,
        );
        const liveNumberTestId = `sm-param-input-${liveNumberId}`;
        await browser.evaluate(`(() => {
          const input = document.querySelector('[data-testid="${liveNumberTestId}"]');
          if (!input) throw new Error('Selected Blend Number input not found in Live Play.');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, '50');
          // The Live Preview Number control publishes parameters from its onInput handler.
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="${liveNumberTestId}"]')?.value === '50'`,
          'Live Blend parameter updated to 50',
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-live-play-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-live-play-btn"]')?.textContent?.includes('Play Live')`,
          'Live Play stopped after Blend validation',
        );

        // 2. Open Node Logic -> add Media & Animation -> bind to Page State Machine & inspect parameters
        await browser.evaluate(`document.querySelector('button[aria-label="Open Node Logic"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="node-logic-studio"]'))`,
          'Node Logic studio opened',
        );
        await waitForApp(
          browser,
          `Boolean(document.querySelector('aside[aria-label="Node catalog"] input'))`,
          'Node Logic catalog search input mounted',
        );
        await browser.evaluate(`(() => {
          const input = document.querySelector('aside[aria-label="Node catalog"] input');
          if (!input) throw new Error('Node Logic catalog search input was not mounted.');
          input.value = 'Media';
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('.nl-palette-item')?.textContent?.includes('Media'))`,
          'Media & Animation palette item filtered',
        );
        await browser.evaluate(`document.querySelector('.nl-palette-item').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="nl-media-anim-target-kind"]'))`,
          'Media & Animation target kind dropdown visible',
        );
        await browser.evaluate(`(() => {
          const sel = document.querySelector('[data-testid="nl-media-anim-target-kind"]');
          sel.value = 'state-machine';
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid="nl-sm-machine-select"] option').length >= 2`,
          'State Machine selector populated in Node Logic',
        );
        await browser.evaluate(`(() => {
          const sel = document.querySelector('[data-testid="nl-sm-machine-select"]');
          sel.value = sel.options[1].value;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `Array.from(document.querySelectorAll('[data-testid="nl-sm-param-select"] option')).some((o) => o.textContent.includes('isActive'))`,
          'State Machine parameters populated in Node Logic inspector',
        );

        // 3. Open Code & Preview Studio -> check React TSX hook output
        await browser.evaluate(`document.querySelector('button[aria-label="Open Code & Preview Studio"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('.code-studio-header'))`,
          'Code & Preview Studio opened',
        );
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.code-studio-header button')).find((b) => b.textContent.trim() === 'React TSX');
          btn.click();
        })()`);
        await waitForApp(
          browser,
          `document.body.textContent.includes('useFolioStateMachine.ts') && document.body.textContent.includes('useFolioStateMachine(FOLIO_STATE_MACHINES)')`,
          'React TSX compiler emitted useFolioStateMachine hook and page integration',
        );

        // 4. Switch to Split view -> verify Live Preview HTML5 runtime & Interactive State Machine HUD
        await browser.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
        });
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.code-studio-header button')).find((b) => b.textContent.trim() === 'Split');
          btn.click();
        })()`);
        await waitForLivePreviewSmHud(
          browser,
          `Boolean(document.querySelector('[data-testid="live-preview-sm-toggle"]'))`,
          'Live Preview State Machine HUD toggle appeared after iframe snapshot handshake',
        );

        const previewMeta = await collectLivePreviewSmDiagnostics(browser);
        expect(previewMeta.hudToggleText).toContain('State Machines (1)');
        expect(previewMeta.iframeSandbox).toBe('allow-scripts');
        expect(previewMeta.srcDocHasRuntimeGlobal).toBe(true);
        expect(previewMeta.srcDocHasSnapshotBridge).toBe(true);
        expect(previewMeta.srcDocHasBlendPayload).toBe(true);
        expect(previewMeta.srcDocCompiledMachineCount).toBe(1);
        expect(previewMeta.handshake?.listenerReady).toBe(true);
        expect(previewMeta.handshake?.iframeReadyReceived).toBe(true);
        expect(previewMeta.handshake?.iframeHasApi).toBe(true);
        expect(previewMeta.handshake?.iframeReceivedRequestCount).toBeGreaterThanOrEqual(1);
        expect(previewMeta.handshake?.acceptedSnapshotCount).toBeGreaterThanOrEqual(1);
        expect(previewMeta.handshake?.ignoredWrongSourceCount).toBe(0);

        // Open HUD and drive live transition via Boolean parameter button + Reset
        await browser.evaluate(`document.querySelector('[data-testid="live-preview-sm-toggle"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="live-preview-sm-hud"]')) && document.querySelector('[data-testid^="live-preview-sm-state-"]')?.textContent?.trim() === 'Hero Entrance'`,
          'Live Preview SM HUD opened showing initial Hero Entrance state',
        );

        const previewReducedMotion = await browser.evaluate(`
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        `);
        expect(previewReducedMotion).toBe(true);
        const exportedBooleanParam = await browser.evaluate(`
          (() => {
            const input = document.querySelector('[data-testid="live-preview-sm-param-param-active"]');
            return input ? {
              pressed: input.getAttribute('aria-pressed'),
              label: input.closest('.live-preview-sm-param')?.querySelector('.live-preview-sm-param-name')?.textContent?.trim(),
            } : null;
          })()
        `);
        expect(exportedBooleanParam?.label).toBe('isActive');
        expect(exportedBooleanParam?.pressed).toBe('false');
        await browser.evaluate(`document.querySelector('[data-testid="live-preview-sm-param-param-active"]').click()`);
        try {
          await waitForApp(
            browser,
            `document.querySelector('[data-testid^="live-preview-sm-state-"]')?.textContent?.trim() !== 'Hero Entrance' &&
              document.querySelector('[data-testid="live-preview-sm-param-param-active"]')?.getAttribute('aria-pressed') === 'true'`,
            'Reduced-motion Live Preview State Machine transitioned away from Hero Entrance with isActive=true',
          );
        } catch (error) {
          const diagnostics = await collectLivePreviewSmDiagnostics(browser);
          const hudState = await browser.evaluate(`(() => ({
            state: document.querySelector('[data-testid^="live-preview-sm-state-"]')?.textContent?.trim() ?? null,
            parameters: Array.from(document.querySelectorAll('.live-preview-sm-param')).map((row) => ({
              name: row.querySelector('.live-preview-sm-param-name')?.textContent?.trim() ?? '',
              testId: row.querySelector('[data-testid]')?.getAttribute('data-testid') ?? '',
              value: row.querySelector('input')?.value ?? null,
              pressed: row.querySelector('button[aria-pressed]')?.getAttribute('aria-pressed') ?? null,
            })),
          }))()`);
          throw new Error(`Reduced-motion Preview transition failed: ${error instanceof Error ? error.message : String(error)}; diagnostics=${JSON.stringify({ diagnostics, hudState })}`);
        }

        await browser.evaluate(`(() => {
          const hud = document.querySelector('[data-testid="live-preview-sm-hud"]');
          const resetBtn = Array.from(hud.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Reset');
          resetBtn.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid^="live-preview-sm-state-"]')?.textContent?.trim() === 'Hero Entrance'`,
          'Live Preview SM HUD Reset restored Hero Entrance state',
        );
        const exportedBlendTestId = `live-preview-sm-param-${liveNumberId}`;
        await browser.evaluate(`(() => {
          const input = document.querySelector('[data-testid="${exportedBlendTestId}"]');
          if (!input) throw new Error('Exported Blend Number input not found in Preview HUD.');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, '50');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="${exportedBlendTestId}"]')?.value === '50'`,
          'Exported Live Preview Blend Number parameter updated to 50',
        );

        const runtimeErrors = await browser.evaluate(`window.__folioSmErrors || []`);
        expect(runtimeErrors).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    60_000,
  );

  it(
    'authors a Component Master State Machine, saves it, inserts 2 instances on Main Canvas, and verifies per-instance isolation in Live Preview HUD',
    async () => {
      if (!sharedServer) throw new Error('Shared Vite test server was not initialized.');

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-sm-component-2e-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('button[aria-label="Open Component Rack"]'))`,
          'Folio Studio hydrated',
        );

        await browser.evaluate(`(() => {
          window.__folioSmErrors = [];
          window.addEventListener('error', (e) => window.__folioSmErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioSmErrors.push(String(e.reason || e)));
        })()`);

        // 1. Open Component Rack and create a new Component Master
        await browser.evaluate(`document.querySelector('button[aria-label="Open Component Rack"]').click()`);
        await waitForApp(
          browser,
          `Array.from(document.querySelectorAll('button')).some((b) => b.textContent.includes('New component') && !b.disabled)`,
          'Component Rack New component button ready',
        );
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('New component'));
          btn.click();
        })()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('button[aria-label="Open Animation Workspace"]'))`,
          'Component Canvas opened',
        );


        // 2. Create a real Component facial rig with a semantic, rotatable Jaw bone.
        await browser.evaluate(`document.querySelector('button[aria-label="Open Animation Workspace"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="timeline-tab-bones"]')) && Boolean(document.querySelector('[data-testid="timeline-tab-state-machine"]'))`,
          'Animation Workspace Bone and State Machine tabs ready',
        );
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-bones"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="bone-timeline-empty-no-rig"]'))`,
          'Component Bone Timeline starts without a rig',
        );
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-create-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="bone-add-child-btn"]')) && Boolean(document.querySelector('[data-testid="bone-timeline-create-clip-btn"]'))`,
          'Component Rig and hierarchy controls created',
        );
        await browser.evaluate(`document.querySelector('[data-testid="bone-add-child-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="bone-inspector-name"]')) && Boolean(document.querySelector('[data-testid="bone-inspector-joint-type"]'))`,
          'New child bone selected in Component Rig Inspector',
        );
        const facialRigSelection = await browser.evaluate(`(() => {
          const selectedRow = document.querySelector('.bone-tree-row.is-selected');
          const rowId = selectedRow?.getAttribute('data-testid') || '';
          const jawBoneId = rowId.startsWith('bone-tree-row-') ? rowId.slice('bone-tree-row-'.length) : null;
          const nameInput = document.querySelector('[data-testid="bone-inspector-name"]');
          if (!jawBoneId || !nameInput) throw new Error('Selected child bone Inspector is incomplete');
          const shape = document.querySelector('[data-testid="bone-shape-' + jawBoneId + '"]');
          const rigId = shape?.getAttribute('data-rig-id') || null;
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(nameInput, 'Jaw');
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
          return { jawBoneId, rigId };
        })()`);
        expect(facialRigSelection.jawBoneId).toBeTruthy();
        expect(facialRigSelection.rigId).toBeTruthy();
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-inspector-name"]')?.value === 'Jaw'`,
          'Component Jaw bone rename committed before editing its joint',
        );
        await browser.evaluate(`(() => {
          const jointSelect = document.querySelector('[data-testid="bone-inspector-joint-type"]');
          if (!jointSelect) throw new Error('Bone joint type selector is missing');
          jointSelect.value = 'hinge';
          jointSelect.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-inspector-joint-type"]')?.value === 'hinge'`,
          'Component Jaw hinge joint committed',
        );
        const facialRig = {
          ...facialRigSelection,
          boneName: 'Jaw',
          jointType: 'hinge',
        };

        // 3. Create a Component clip before its State Machine so its default state owns that clip.
        await browser.evaluate(`(() => {
          const clips = document.querySelector('[data-testid="bone-timeline-clip-select"]');
          const hasRealClip = clips && Array.from(clips.options).some((option) => Boolean(option.value));
          if (!hasRealClip) {
            const create = document.querySelector('[data-testid="bone-timeline-create-clip-btn"]');
            if (!create) throw new Error('Component Bone Timeline cannot create an animation clip');
            create.click();
          }
        })()`);
        await waitForApp(
          browser,
          `Array.from(document.querySelector('[data-testid="bone-timeline-clip-select"]')?.options ?? []).some((option) => Boolean(option.value))`,
          'Component animation clip created',
        );
        const componentClipId = await browser.evaluate(`(() => {
          const select = document.querySelector('[data-testid="bone-timeline-clip-select"]');
          const firstRealClip = Array.from(select?.options ?? []).find((option) => Boolean(option.value));
          if (!select || !firstRealClip) throw new Error('Component animation clip option was not created');
          if (!select.value) {
            select.value = firstRealClip.value;
            select.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return select.value;
        })()`);
        expect(componentClipId).toBeTruthy();

        // 4. Open Component State Machine and author timed phoneme intervals on its active clip.
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-state-machine"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="state-machine-panel"]')?.getAttribute('data-scope') === 'component'`,
          'Component Master State Machine panel open with component scope',
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-new-machine-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-node-state-"]').length === 2`,
          'Component State Machine created with the animation clip',
        );
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-facial-preview-controls"]'))`,
          'Component Facial Live Preview controls rendered',
        );
        await browser.evaluate(`(() => {
          const details = document.querySelector('[data-testid="sm-facial-preview-controls"]');
          if (!details) throw new Error('Facial Live Preview controls are missing');
          details.open = true;
        })()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-phoneme-add-${facialRig.rigId}"]'))`,
          'Phoneme Timeline editor is connected to the Component Jaw rig',
        );

        await browser.evaluate(`(() => {
          const select = document.querySelector('[data-testid="sm-phoneme-add-${facialRig.rigId}"]');
          if (!select) throw new Error('Phoneme add selector is missing');
          select.value = 'AA';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-phoneme-token-"]').length === 1`,
          'AA phoneme interval authored at the Component State Machine playhead',
        );
        const firstPhonemeId = await browser.evaluate(`document.querySelector('[data-testid^="sm-phoneme-token-"]')?.getAttribute('data-testid')?.slice('sm-phoneme-token-'.length) ?? null`);
        expect(firstPhonemeId).toBeTruthy();
        await browser.evaluate(`(() => {
          const input = document.querySelector('[aria-label="Phoneme end ${firstPhonemeId}"]');
          if (!input) throw new Error('AA phoneme end field is missing');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '1200');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme end ${firstPhonemeId}"]')?.value === '1200'`,
          'AA phoneme interval extended across the authored clip',
        );

        await browser.evaluate(`(() => {
          const select = document.querySelector('[data-testid="sm-phoneme-add-${facialRig.rigId}"]');
          if (!select) throw new Error('Phoneme add selector is missing');
          select.value = 'M';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-phoneme-token-"]').length === 2`,
          'M phoneme interval added to the same Component facial track',
        );
        const phonemeRows = await browser.evaluate(`Array.from(document.querySelectorAll('[data-testid^="sm-phoneme-token-"]')).map((row) => row.getAttribute('data-testid').slice('sm-phoneme-token-'.length))`);
        const secondPhonemeId = phonemeRows.find((id) => id !== firstPhonemeId);
        expect(secondPhonemeId).toBeTruthy();
        // Commit each controlled input separately so Preact has rendered the
        // updated token before the next handler reads its end/start constraints.
        await browser.evaluate(`(() => {
          const end = document.querySelector('[aria-label="Phoneme end ${secondPhonemeId}"]');
          if (!end) throw new Error('M phoneme end field is missing');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(end, '500');
          end.dispatchEvent(new Event('input', { bubbles: true }));
          end.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme end ${secondPhonemeId}"]')?.value === '500'`,
          'M phoneme end time updated before changing its start',
        );

        await browser.evaluate(`(() => {
          const start = document.querySelector('[aria-label="Phoneme start ${secondPhonemeId}"]');
          if (!start) throw new Error('M phoneme start field is missing');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(start, '200');
          start.dispatchEvent(new Event('input', { bubbles: true }));
          start.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme start ${secondPhonemeId}"]')?.value === '200'`,
          'M phoneme start time updated after its end time',
        );

        await browser.evaluate(`(() => {
          const coarticulation = document.querySelector('[data-testid="sm-phoneme-coarticulation-${facialRig.rigId}"]');
          if (!coarticulation) throw new Error('Co-articulation control is missing');
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(coarticulation, '85');
          coarticulation.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="sm-phoneme-coarticulation-${facialRig.rigId}"]')?.value === '85'`,
          '85ms co-articulation saved in the editor',
        );

        // The global Bone Properties Inspector overlays the State Machine's
        // right inspector column while the docked Animation Workspace is open.
        // Hide that independent sidebar so native pointer input reaches the
        // State Machine's own phoneme lane, as it does in the focused workspace.
        await browser.evaluate(`(() => {
          const hideInspector = document.querySelector('button[aria-label="Hide Inspector"]');
          hideInspector?.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('.inspector-panel')?.getAttribute('aria-hidden') === 'true'`,
          'Global Properties Inspector hidden before phoneme pointer interactions',
        );

        const visualPhonemeLane = await browser.evaluate(`(() => {
          const aa = document.querySelector('[data-testid="sm-phoneme-lane-token-${firstPhonemeId}"]');
          const m = document.querySelector('[data-testid="sm-phoneme-lane-token-${secondPhonemeId}"]');
          const playhead = document.querySelector('[data-testid="sm-phoneme-lane-playhead-${facialRig.rigId}"]');
          return {
            laneReady: Boolean(document.querySelector('[data-testid="sm-phoneme-lane-${facialRig.rigId}"]')),
            tokenCount: document.querySelectorAll('[data-testid^="sm-phoneme-lane-token-"]').length,
            aaLeft: aa?.style.left ?? null,
            aaTop: aa?.style.top ?? null,
            mLeft: m?.style.left ?? null,
            mTop: m?.style.top ?? null,
            playheadLeft: playhead?.style.left ?? null,
          };
        })()`);
        expect(visualPhonemeLane).toMatchObject({
          laneReady: true,
          tokenCount: 2,
          aaLeft: '0%',
          playheadLeft: '0%',
        });
        expect(visualPhonemeLane.mLeft).not.toBe('0%');
        expect(visualPhonemeLane.aaTop).not.toBe(visualPhonemeLane.mTop);

        // Drag the M interval on the lane. The pointer gesture must update both
        // numeric fields while preserving its 300ms duration and a single timing edit.
        const firstPhonemeDrag = await dragPhonemeTimeline(browser, secondPhonemeId, 24);
        if (firstPhonemeDrag.startValue !== '220' || firstPhonemeDrag.endValue !== '520') {
          throw new Error('Phoneme move was not committed: ' + JSON.stringify(firstPhonemeDrag));
        }
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme start ${secondPhonemeId}"]')?.value === '220' && document.querySelector('[aria-label="Phoneme end ${secondPhonemeId}"]')?.value === '520'`,
          'Dragging the phoneme lane moves the interval as one snapped 300ms block',
        );

        // Alt temporarily disables snapping; retain half-step precision in both ends.
        await dragPhonemeTimeline(browser, secondPhonemeId, 13.5, { altKey: true });
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme start ${secondPhonemeId}"]')?.value === '233.5' && document.querySelector('[aria-label="Phoneme end ${secondPhonemeId}"]')?.value === '533.5'`,
          'Alt drag preserves 13.5ms unsnapped precision while moving the full interval',
        );

        // Resize the left edge: the end remains fixed and the start snaps to 10ms.
        await dragPhonemeTimeline(browser, secondPhonemeId, 17, { edge: 'start' });
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme start ${secondPhonemeId}"]')?.value === '250' && document.querySelector('[aria-label="Phoneme end ${secondPhonemeId}"]')?.value === '533.5'`,
          'Resizing the phoneme start edge changes only the start and applies 10ms snapping',
        );

        // Resize the right edge: the start remains fixed while the end is extended.
        await dragPhonemeTimeline(browser, secondPhonemeId, 26, { edge: 'end' });
        await waitForApp(
          browser,
          `document.querySelector('[aria-label="Phoneme start ${secondPhonemeId}"]')?.value === '250' && document.querySelector('[aria-label="Phoneme end ${secondPhonemeId}"]')?.value === '560'`,
          'Resizing the phoneme end edge changes only the end and applies 10ms snapping',
        );

        // 5. Persist the real Component Master, including rig, clip, phonemes and State Machine.
        await browser.evaluate(`document.querySelector('.component-master-save-button').click()`);
        const persistedFacialComponent = await browser.evaluate(`(async () => {
          const deadline = Date.now() + 12000;
          let last = null;
          while (Date.now() < deadline) {
            const open = indexedDB.open('folio-studio');
            const db = await new Promise((resolve, reject) => {
              open.onsuccess = () => resolve(open.result);
              open.onerror = () => reject(open.error || new Error('IndexedDB open failed'));
              open.onblocked = () => reject(new Error('IndexedDB read was blocked'));
            });
            const tx = db.transaction('projects', 'readonly');
            const request = tx.objectStore('projects').getAll();
            const records = await new Promise((resolve, reject) => {
              request.onsuccess = () => resolve(request.result || []);
              request.onerror = () => reject(request.error || new Error('Project read failed'));
              tx.onabort = () => reject(tx.error || new Error('Project read aborted'));
            });
            db.close();
            const roots = records.filter((record) =>
              record?.metadata?.id &&
              record.metadata.id !== 'folio-component-canvas' &&
              !record.metadata.id.startsWith('folio-page-'),
            );
            const project = roots[0];
            const component = project?.components?.find((entry) => entry.id && entry.document?.rigs?.some((rig) => rig.id === ${JSON.stringify(facialRig.rigId)}));
            const rig = component?.document?.rigs?.find((entry) => entry.id === ${JSON.stringify(facialRig.rigId)});
            const jaw = rig?.bones?.find((bone) => bone.id === ${JSON.stringify(facialRig.jawBoneId)});
            const clip = component?.animations?.find((entry) => entry.id === ${JSON.stringify(componentClipId)});
            const track = clip?.facialPhonemeTracks?.find((entry) => entry.rigId === ${JSON.stringify(facialRig.rigId)});
            const machine = component?.stateMachines?.[0] ?? null;
            last = {
              componentId: component?.id ?? null,
              rigId: rig?.id ?? null,
              jawName: jaw?.name ?? null,
              jawJoint: jaw?.joint?.type ?? null,
              clipId: clip?.id ?? null,
              machineId: machine?.id ?? null,
              machinePageId: machine?.pageId ?? null,
              machineCount: component?.stateMachines?.length ?? 0,
              track,
            };
            if (component && jaw?.name === 'Jaw' && jaw?.joint?.type === 'hinge' && clip && machine && track?.tokens?.length === 2) {
              return {
                componentId: component.id,
                rigId: rig.id,
                jawBoneId: jaw.id,
                clipId: clip.id,
                machineId: machine.id,
                tokens: track.tokens.map((token) => ({ phoneme: token.phoneme, startMs: token.startMs, endMs: token.endMs })),
                coarticulationMs: track.coarticulationMs,
              };
            }
            await new Promise((resolve) => setTimeout(resolve, 80));
          }
          throw new Error('Component facial persistence did not converge: ' + JSON.stringify(last));
        })()`);
        expect(persistedFacialComponent).toMatchObject({
          componentId: expect.any(String),
          rigId: facialRig.rigId,
          jawBoneId: facialRig.jawBoneId,
          clipId: componentClipId,
          machineId: expect.any(String),
          tokens: [
            { phoneme: 'AA', startMs: 0, endMs: 1200 },
            { phoneme: 'M', startMs: 250, endMs: 560 },
          ],
          coarticulationMs: 85,
        });

        // 6. Full reload: reopen this Component Master and prove the exact authored data is restored.
        await browser.evaluate(`(() => { window.__folioSmPhonemePreReload = true; window.location.reload(); })()`);
        await waitForApp(
          browser,
          `!window.__folioSmPhonemePreReload && ${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="animation-workspace-header-toggle"]'))`,
          'FOLIO rehydrated after Component phoneme persistence reload',
        );
        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="animation-pick-component-${persistedFacialComponent.componentId}"]')) || Boolean(document.querySelector('[data-testid="animation-workspace-timeline"]'))`,
          'Animation Workspace reopened with persisted Component selection',
        );
        await browser.evaluate(`(() => {
          const picker = document.querySelector('[data-testid="animation-pick-component-${persistedFacialComponent.componentId}"]');
          if (picker) picker.click();
        })()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="animation-workspace-active"]')) && Boolean(document.querySelector('[data-testid="timeline-tab-state-machine"]'))`,
          'Persisted Component Master reopened in Animation Workspace',
        );
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-state-machine"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="state-machine-panel"]')?.getAttribute('data-scope') === 'component'`,
          'Persisted Component State Machine reopened',
        );
        await browser.evaluate(`(() => {
          const details = document.querySelector('[data-testid="sm-facial-preview-controls"]');
          if (!details) throw new Error('Facial Live Preview controls were not restored');
          details.open = true;
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="sm-phoneme-token-"]').length === 2 && document.querySelectorAll('[data-testid^="sm-phoneme-lane-token-"]').length === 2 && document.querySelector('[data-testid="sm-phoneme-coarticulation-${facialRig.rigId}"]')?.value === '85'`,
          'Two Component phoneme intervals and co-articulation restored after reload',
        );
        const restoredFacialTokens = await browser.evaluate(`Array.from(document.querySelectorAll('[data-testid^="sm-phoneme-token-"]')).map((row) => {
          const id = row.getAttribute('data-testid').slice('sm-phoneme-token-'.length);
          return {
            id,
            phoneme: row.querySelector('select')?.value,
            startMs: Number(document.querySelector('[aria-label="Phoneme start ' + id + '"]')?.value),
            endMs: Number(document.querySelector('[aria-label="Phoneme end ' + id + '"]')?.value),
          };
        })`);
        expect(restoredFacialTokens).toEqual([
          expect.objectContaining({ phoneme: 'AA', startMs: 0, endMs: 1200 }),
          expect.objectContaining({ phoneme: 'M', startMs: 250, endMs: 560 }),
        ]);
        const aaLaneTokenId = restoredFacialTokens.find((token) => token.phoneme === 'AA')?.id;
        const mLaneTokenId = restoredFacialTokens.find((token) => token.phoneme === 'M')?.id;
        const restoredVisualLane = await browser.evaluate(`(() => {
          const aa = document.querySelector('[data-testid="sm-phoneme-lane-token-${aaLaneTokenId}"]');
          const m = document.querySelector('[data-testid="sm-phoneme-lane-token-${mLaneTokenId}"]');
          const playhead = document.querySelector('[data-testid="sm-phoneme-lane-playhead-${facialRig.rigId}"]');
          return {
            tokenCount: document.querySelectorAll('[data-testid^="sm-phoneme-lane-token-"]').length,
            aaTop: aa?.style.top ?? null,
            mTop: m?.style.top ?? null,
            playheadLeft: playhead?.style.left ?? null,
          };
        })()`);
        expect(restoredVisualLane).toMatchObject({ tokenCount: 2, playheadLeft: '0%' });
        expect(restoredVisualLane.aaTop).not.toBe(restoredVisualLane.mTop);

        // 7. Play the reloaded Component State Machine and verify its phoneme timeline drives the actual Jaw rig pose.
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="bone-shape-${persistedFacialComponent.jawBoneId}"]'))`,
          'Restored Component Jaw bone is visible on the animation stage',
        );
        const jawRestGeometry = await browser.evaluate(`(() => {
          const shape = document.querySelector('[data-testid="bone-shape-${persistedFacialComponent.jawBoneId}"]');
          const line = shape?.closest('[data-bone-group]')?.querySelector('line.canvas-bone-spine');
          if (!line) throw new Error('Component Jaw spine geometry is missing');
          return { x2: Number(line.getAttribute('x2')), y2: Number(line.getAttribute('y2')) };
        })()`);
        await browser.evaluate(`document.querySelector('[data-testid="sm-live-play-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="sm-live-status"]')?.textContent?.trim())`,
          'Reloaded Component facial State Machine started playing',
        );
        await waitForApp(
          browser,
          `(() => {
            const shape = document.querySelector('[data-testid="bone-shape-${persistedFacialComponent.jawBoneId}"]');
            const line = shape?.closest('[data-bone-group]')?.querySelector('line.canvas-bone-spine');
            if (!line) return false;
            const dx = Number(line.getAttribute('x2')) - ${jawRestGeometry.x2};
            const dy = Number(line.getAttribute('y2')) - ${jawRestGeometry.y2};
            return Math.hypot(dx, dy) > 0.5;
          })()`,
          'Authored AA phoneme changes the live Component Jaw bone pose',
          12000,
        );
        await browser.evaluate(`document.querySelector('[data-testid="sm-live-play-btn"]').click()`);

        // 8. Save Component Master, insert 2 linked instances onto Main Canvas, and verify isolated per-instance HUD execution.
        await browser.evaluate(`document.querySelector('.component-master-save-button').click()`);
        await delay(200);
        await browser.evaluate(`document.querySelector('[data-testid="animation-open-component-rack-btn"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('.component-rack-card .component-rack-preview'))`,
          'Component Rack card visible for instance insertion',
        );
        await browser.evaluate(`(() => {
          const card = document.querySelector('.component-rack-card .component-rack-preview');
          card.click();
          card.click();
        })()`);
        await delay(250);

        await browser.evaluate(`document.querySelector('button[aria-label="Open Code & Preview Studio"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('.code-studio-header'))`,
          'Code & Preview Studio opened',
        );
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.code-studio-header button')).find((b) => b.textContent.trim() === 'Split');
          btn.click();
        })()`);
        await waitForLivePreviewSmHud(
          browser,
          `document.querySelector('[data-testid="live-preview-sm-toggle"]')?.textContent?.includes('State Machines (2)')`,
          'Live Preview State Machine HUD reports 2 isolated Component Instance State Machines',
        );

        const compPreviewDiag = await collectLivePreviewSmDiagnostics(browser);
        expect(compPreviewDiag.iframeSandbox).toBe('allow-scripts');
        expect(compPreviewDiag.srcDocCompiledMachineCount).toBe(2);
        expect(compPreviewDiag.handshake?.listenerReady).toBe(true);
        expect(compPreviewDiag.handshake?.iframeReadyReceived).toBe(true);
        expect(compPreviewDiag.handshake?.iframeHasApi).toBe(true);
        expect(compPreviewDiag.handshake?.iframeReceivedRequestCount).toBeGreaterThanOrEqual(1);
        expect(compPreviewDiag.handshake?.acceptedSnapshotCount).toBeGreaterThanOrEqual(1);
        expect(compPreviewDiag.handshake?.ignoredWrongSourceCount).toBe(0);

        await browser.evaluate(`document.querySelector('[data-testid="live-preview-sm-toggle"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="live-preview-sm-state-"]').length === 2`,
          'Live Preview SM HUD renders both Component Instance cards',
        );

        const initialInstanceStates = await browser.evaluate(
          `Array.from(document.querySelectorAll('[data-testid^="live-preview-sm-state-"]')).map((el) => el.textContent.trim())`,
        );
        expect(initialInstanceStates).toHaveLength(2);
        expect(initialInstanceStates[0]).toBe(initialInstanceStates[1]);
        expect(initialInstanceStates[0]).not.toBe('Active');

        // Toggle ONLY the first component instance -> Instance 1 transitions to Active while Instance 2 remains unchanged.
        await browser.evaluate(`document.querySelectorAll('[data-testid^="live-preview-sm-param-"]')[0].click()`);
        await waitForApp(
          browser,
          `(() => {
            const states = Array.from(document.querySelectorAll('[data-testid^="live-preview-sm-state-"]')).map((el) => el.textContent.trim());
            return states.length === 2 && states[0] === 'Active' && states[1] === ${JSON.stringify('Clip 1')};
          })()`,
          'Instance 1 transitioned to Active while Instance 2 stayed in its initial Component state',
        );

        const runtimeErrors = await browser.evaluate(`window.__folioSmErrors || []`);
        expect(runtimeErrors).toEqual([]);
      } finally {
        await browser?.close();
      }
    },
    180_000,
  );
});
