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
  let diag = '';
  try {
    const snapshot = await browser.evaluate(`(() => ({
      isHydrating: Boolean(document.querySelector('.app-shell.is-hydrating')),
      hasOverlay: Boolean(document.querySelector('.project-hydration-overlay')),
      hasAnimWorkspace: Boolean(document.querySelector('[data-testid="animation-workspace-active"], [data-testid="animation-create-component-btn"]')),
      hasCreateCompBtn: Boolean(document.querySelector('[data-testid="animation-create-component-btn"]')),
      hasAnimTimeline: Boolean(document.querySelector('[data-testid="animation-workspace-timeline"]')),
      hasBonesTab: Boolean(document.querySelector('[data-testid="timeline-tab-bones"]')),
      hasBoneRuler: Boolean(document.querySelector('[data-testid="bone-timeline-ruler"]')),
      pageErrors: (window.__folioPhase2cErrors || []).concat(window.__folioPhase2cCompErrors || []),
    }))()`);
    diag = `; domState=${JSON.stringify(snapshot)}`;
  } catch {
    // Best-effort diagnostic snapshot only
  }
  throw new Error(
    `Browser wait failed (${description}): timed out after ${timeout}ms` +
      (lastNavigationError ? `; last transient navigation error: ${lastNavigationError}` : '') +
      diag,
  );
}

async function clickAt(browser, x, y) {
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

async function dragMouse(browser, x1, y1, x2, y2, steps = 10) {
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, button: 'none', buttons: 0 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await browser.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: x1 + (x2 - x1) * t,
      y: y1 + (y2 - y1) * t,
      button: 'left',
      buttons: 1,
    });
    await delay(12);
  }
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
}

describe('Phase 2C — Bone Animation Timeline (Chromium E2E)', () => {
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
    'creates a rig, binds an object, records keyframes without mutating restPose, interpolates & plays back smoothly, moves/deletes keyframes with Undo/Redo, and persists across reload',
    async () => {
      if (!sharedServer) {
        throw new Error('Shared Vite test server was not initialized.');
      }

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-timeline-2c-page-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Folio Studio initial shell hydrated with artwork',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2cErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2cErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2cErrors.push(String(e.reason || e)));
        })()`);

        // 1. Enter Page Rig Mode -> verify 90:10 split and empty state before creating a rig
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="page-rig-workspace-split"]') && document.querySelector('[data-testid="bone-timeline-empty-no-rig"]')`,
          'Page Rig Mode 90:10 split and empty state without rig',
        );

        const layoutRatios = await browser.evaluate(`(() => {
          const split = document.querySelector('[data-testid="page-rig-workspace-split"]').getBoundingClientRect();
          const pane = document.querySelector('[data-testid="page-rig-timeline-pane"]').getBoundingClientRect();
          return { splitH: split.height, paneH: pane.height, ratio: pane.height / Math.max(1, split.height) };
        })()`);
        expect(layoutRatios.ratio).toBeGreaterThan(0.06);
        expect(layoutRatios.ratio).toBeLessThan(0.22);

        // 2. Create Rig from empty state button -> timeline switches to live bone track
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-create-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-ruler"]') && document.querySelector('[data-testid^="bone-track-lane-"]') && document.querySelector('[data-testid^="bone-shape-"][data-bone-id]')`,
          'Bone timeline tracks and Canvas rig after creating rig',
        );
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-rest-rot"]')`,
          'Lazy Bone Inspector mounted before capturing the initial Rest Pose value',
        );

        const rigIds = await browser.evaluate(`(() => {
          const boneEl = document.querySelector('[data-testid^="bone-shape-"][data-bone-id]');
          const boneId = boneEl.getAttribute('data-bone-id');
          const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
          return { boneId, restRotBefore: restRotInput ? Number(restRotInput.value) : null };
        })()`);
        expect(rigIds.boneId).toBeTruthy();

        // 3. Pick a visible compact Canvas object inside Page Rig Mode and bind it via Canvas Bind tool
        const targetInfo = await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const pane = document.querySelector('[data-testid="page-rig-canvas-pane"]') || svg.parentElement;
          const vp = pane.getBoundingClientRect();
          const candidates = Array.from(svg.querySelectorAll('[data-node-id]')).filter((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.width >= 24 &&
              r.height >= 16 &&
              r.width <= 500 &&
              r.left >= vp.left + 8 &&
              r.right <= vp.right - 8 &&
              r.top >= vp.top + 8 &&
              r.bottom <= vp.bottom - 8
            );
          });
          const el = candidates[candidates.length - 1] || svg.querySelector('[data-node-id]');
          const r = el.getBoundingClientRect();
          return {
            nodeId: el.getAttribute('data-node-id'),
            cx: r.left + r.width / 2,
            cy: r.top + r.height / 2,
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
          };
        })()`);
        expect(targetInfo.nodeId).toBeTruthy();

        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-bind"]').click()`);
        await delay(60);
        await clickAt(browser, targetInfo.cx, targetInfo.cy);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid^="bone-binding-row-"]')`,
          'Object bound to bone via Canvas click',
        );

        // Re-measure restBox inside Page Rig Mode right after binding
        const boundNodeId = await browser.evaluate(`(() => {
          const row = document.querySelector('[data-testid^="bone-binding-row-"]');
          return row ? row.getAttribute('data-testid').replace('bone-binding-row-', '') : null;
        })()`);
        expect(boundNodeId).toBeTruthy();

        const restBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);

        // 4. Record keyframe #1 at 0ms (rest pose)
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-bone-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 1`,
          'First bone keyframe recorded at 0ms',
        );

        // 5. Scrub ruler to ~67% (~800ms)
        const rulerRect = await browser.evaluate(`(() => {
          const r = document.querySelector('.bone-timeline-ruler-track').getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);
        await clickAt(browser, rulerRect.left + rulerRect.width * 0.67, rulerRect.top + rulerRect.height / 2);
        await waitForApp(
          browser,
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow')) >= 700`,
          'Playhead scrubbed to ~800ms',
        );

        // 6. Pose the bone directly on Canvas using Pose Tool
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-pose"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-rotate-${rigIds.boneId}"]')`,
          'Pose tool rotation handle visible',
        );
        const rotHandle = await browser.evaluate(`(() => {
          const h = document.querySelector('[data-testid="bone-rotate-${rigIds.boneId}"]');
          const r = h.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await dragMouse(browser, rotHandle.x, rotHandle.y, rotHandle.x - 50, rotHandle.y + 95, 10);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Pose Tool entered Live Preview',
        );

        const posedState = await browser.evaluate(`(() => {
          const target = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = target.getBoundingClientRect();
          const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
          return {
            left: r.left,
            top: r.top,
            width: r.width,
            height: r.height,
            restRotAfterPose: restRotInput ? Number(restRotInput.value) : null,
          };
        })()`);
        const posedDelta =
          Math.abs(posedState.left - restBox.left) +
          Math.abs(posedState.top - restBox.top) +
          Math.abs(posedState.width - restBox.width) +
          Math.abs(posedState.height - restBox.height);
        expect(posedDelta).toBeGreaterThan(3);

        // 7. Record keyframe #2 at ~800ms and verify Rest Pose is NEVER mutated
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-bone-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 2`,
          'Second bone keyframe recorded at ~800ms',
        );

        const restAfterRecord = await browser.evaluate(`(() => {
          const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
          const kfs = Array.from(document.querySelectorAll('[data-testid^="bone-kf-"]'));
          return {
            restRot: restRotInput ? Number(restRotInput.value) : null,
            kfTitles: kfs.map((el) => el.getAttribute('title')),
          };
        })()`);
        expect(restAfterRecord.restRot).toBe(rigIds.restRotBefore);
        expect(restAfterRecord.kfTitles[1]).not.toContain('rot 0.0°');

        // 8. Scrub to midpoint (~33%, ~400ms) -> verify bone & bound object interpolate between 0ms and 800ms
        const midpointRulerRect = await browser.evaluate(`(() => {
          const r = document.querySelector('.bone-timeline-ruler-track').getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);
        await clickAt(browser, midpointRulerRect.left + midpointRulerRect.width * 0.33, midpointRulerRect.top + midpointRulerRect.height / 2);
        await waitForApp(
          browser,
          `(() => { const v = Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow')); return v >= 300 && v <= 520; })()`,
          'Playhead scrubbed to midpoint (~400ms)',
        );
        const midState = await browser.evaluate(`(() => {
          const target = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = target.getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);
        const distFromStart =
          Math.abs(midState.left - restBox.left) +
          Math.abs(midState.top - restBox.top) +
          Math.abs(midState.width - restBox.width) +
          Math.abs(midState.height - restBox.height);
        const distFromEnd =
          Math.abs(midState.left - posedState.left) +
          Math.abs(midState.top - posedState.top) +
          Math.abs(midState.width - posedState.width) +
          Math.abs(midState.height - posedState.height);
        expect(distFromStart).toBeGreaterThan(1);
        expect(distFromEnd).toBeGreaterThan(1);

        // 9. Playback: Go to Start -> Play -> verify playhead advances -> Stop restores exact restBox
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-start-btn"]').click()`);
        await delay(40);
        const atStartMs = await browser.evaluate(
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow'))`,
        );
        expect(atStartMs).toBe(0);

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-play-btn"]').click()`);
        await delay(260);
        const duringPlayMs = await browser.evaluate(
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow'))`,
        );
        expect(duringPlayMs).toBeGreaterThan(40);

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-stop-btn"]').click()`);
        await delay(60);
        const afterStop = await browser.evaluate(`(() => {
          const ms = Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow'));
          const target = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = target.getBoundingClientRect();
          return { ms, left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);
        expect(afterStop.ms).toBe(0);
        expect(Math.hypot(afterStop.left - restBox.left, afterStop.top - restBox.top)).toBeLessThan(2);

        // 11. Test Timeline Zoom & Duration control
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-zoom-in"]').click()`);
        const zoomLabel = await browser.evaluate(
          `document.querySelector('[data-testid="bone-timeline-zoom-label"]').textContent.trim()`,
        );
        expect(zoomLabel).toBe('150%');

        await browser.evaluate(`(() => {
          const input = document.querySelector('[data-testid="bone-timeline-duration"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, '1600');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuemax')) === 1600`,
          'Duration updated to 1600ms',
        );

        // 12. Select keyframe #2 -> move its time -> Delete -> Undo restores -> Redo deletes -> Undo restores!
        const kf2Selector = await browser.evaluate(`(() => {
          const kfs = Array.from(document.querySelectorAll('[data-testid^="bone-kf-"]'));
          return kfs[1]?.getAttribute('data-testid') ?? null;
        })()`);
        expect(kf2Selector).toBeTruthy();

        const kf2Pt = await browser.evaluate(`(() => {
          const el = document.querySelector('[data-testid="${kf2Selector}"]');
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await clickAt(browser, kf2Pt.x, kf2Pt.y);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-kf-time"]')`,
          'Selected keyframe inline controls visible',
        );

        // Move keyframe #2 to 1000ms
        await browser.evaluate(`(() => {
          const input = document.querySelector('[data-testid="bone-timeline-kf-time"]');
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
          setter.call(input, '1000');
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          `Number(document.querySelector('[data-testid="bone-timeline-kf-time"]')?.value) === 1000`,
          'Keyframe moved to 1000ms',
        );

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-delete-kf-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 1`,
          'Second keyframe deleted',
        );

        // Undo via real Ctrl+Z keyboard shortcut restores the deleted keyframe!
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 2`,
          'Undo restored deleted bone keyframe',
        );

        // Redo via Ctrl+Y re-deletes it, and Undo via Ctrl+Z restores it again for persistence check
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 1`,
          'Redo re-deleted bone keyframe',
        );
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 2`,
          'Undo restored deleted bone keyframe again',
        );

        const errorsBeforeReload = await browser.evaluate(`window.__folioPhase2cErrors || []`);
        expect(errorsBeforeReload).toEqual([]);

        // 13. Wait for confirmed IndexedDB autosave completion (UI saved state + direct IndexedDB inspection)
        await waitForApp(
          browser,
          `Boolean(document.querySelector('.status-right.save-saved'))`,
          'Autosave UI indicator reached saved state for Page Rig',
        );
        const persistedPageDb = await browser.evaluate(`(async () => {
          const readDb = () => new Promise((resolve, reject) => {
            const req = indexedDB.open('folio-studio');
            req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction(['projects', 'app-state'], 'readonly');
              const stateReq = tx.objectStore('app-state').get('active-project');
              const allReq = tx.objectStore('projects').getAll();
              tx.oncomplete = () => {
                const activeId = stateReq.result?.projectId;
                const projects = (allReq.result || []).filter(
                  (p) => p?.metadata?.id && p.metadata.id !== 'folio-component-canvas',
                );
                const active =
                  projects.find((p) => p.metadata.id === activeId) ||
                  projects.sort((a, b) =>
                    String(b.metadata?.updatedAt || '').localeCompare(String(a.metadata?.updatedAt || '')),
                  )[0] ||
                  null;
                db.close();
                resolve(active);
              };
              tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB read failed')); };
            };
          });
          const deadline = Date.now() + 8000;
          let lastProj = null;
          while (Date.now() < deadline) {
            const proj = await readDb();
            lastProj = proj;
            const page = proj?.pages?.find((p) => p.id === proj.activePageId);
            const clip = (proj?.animations || []).find((c) => c.pageId === page?.id && (c.boneTracks || []).length > 0);
            const kfs = clip?.boneTracks?.[0]?.keyframes || [];
            if ((page?.document?.rigs || []).length >= 1 && clip?.durationMs === 1600 && kfs.length === 2) {
              return {
                ok: true,
                rigCount: page.document.rigs.length,
                rigId: page.document.rigs[0].id,
                clipId: clip.id,
                durationMs: clip.durationMs,
                kfTimes: kfs.map((k) => k.timeMs),
                kfIds: kfs.map((k) => k.id),
                kfPoses: kfs.map((k) => k.pose),
              };
            }
            await new Promise((r) => setTimeout(r, 80));
          }
          return {
            ok: false,
            statusClass: document.querySelector('.status-right')?.className ?? null,
            statusText: document.querySelector('.status-right')?.textContent ?? null,
            activeId: lastProj?.metadata?.id ?? null,
            pageRigs: lastProj?.pages?.find((p) => p.id === lastProj?.activePageId)?.document?.rigs?.length ?? null,
            animations: (lastProj?.animations || []).map((a) => ({
              id: a.id,
              pageId: a.pageId,
              durationMs: a.durationMs,
              boneTrackCount: (a.boneTracks || []).length,
              kfTimes: (a.boneTracks?.[0]?.keyframes || []).map((k) => k.timeMs),
            })),
          };
        })()`);
        if (!persistedPageDb?.ok) {
          throw new Error(`Page Rig IndexedDB persistence check failed: ${JSON.stringify(persistedPageDb)}`);
        }
        expect(persistedPageDb.rigCount).toBe(1);
        expect(persistedPageDb.durationMs).toBe(1600);
        expect(persistedPageDb.kfTimes).toEqual([0, 1000]);
        expect(new Set(persistedPageDb.kfTimes).size).toBe(2);

        await browser.evaluate(`(() => {
          window.__folioPhase2cPreReload = true;
          window.location.reload();
        })()`);
        await waitForApp(
          browser,
          `!window.__folioPhase2cPreReload && ${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Studio reloaded and hydrated after Page Rig autosave',
        );
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 2 && Number(document.querySelector('[data-testid="bone-timeline-ruler"]')?.getAttribute('aria-valuemax')) === 1600`,
          'Page bone keyframes and duration persisted across full browser reload',
        );

        // Verify restored keyframes & playback still animate after reload
        const restoredKfTestIds = await browser.evaluate(`(() => {
          return Array.from(document.querySelectorAll('[data-testid^="bone-kf-"]')).map((el) =>
            el.getAttribute('data-testid'),
          );
        })()`);
        expect(restoredKfTestIds).toEqual(
          persistedPageDb.kfIds.map((id) => `bone-kf-${rigIds.boneId}-${id}`),
        );

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-play-btn"]').click()`);
        await delay(200);
        const postReloadPlayMs = await browser.evaluate(
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow'))`,
        );
        expect(postReloadPlayMs).toBeGreaterThan(30);
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-stop-btn"]').click()`);
      } finally {
        if (browser) await browser.close();
      }
    },
    90_000,
  );

  it(
    'integrates Bone Animation Timeline into Component Master Animation Workspace with multi-keyframe recording, real IndexedDB reload persistence, and strict Page isolation',
    async () => {
      if (!sharedServer) {
        throw new Error('Shared Vite test server was not initialized.');
      }

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-timeline-2c-comp-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="studio-tool-rail"]') && document.querySelector('[data-testid="animation-workspace-header-toggle"]')`,
          'Folio Studio initial shell hydrated with Animation Workspace button',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2cCompErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2cCompErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2cCompErrors.push(String(e.reason || e)));
        })()`);

        // 1. Open Component Animation Workspace -> create a new Component
        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-create-component-btn"]') || document.querySelector('[data-testid="animation-workspace-timeline"]')`,
          'Animation Workspace opened',
        );
        await browser.evaluate(`(() => {
          const btn = document.querySelector('[data-testid="animation-create-component-btn"]');
          if (btn) btn.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-workspace-timeline"] [data-testid="motion-timeline"]') && document.querySelector('[data-testid="timeline-tab-bones"]')`,
          'Component Animation Workspace timeline with Motion | Bones switcher',
        );

        // 2. Verify 90:10 split ratio on Component Animation Workspace
        const splitStats = await browser.evaluate(`(() => {
          const split = document.querySelector('.animation-workspace-split').getBoundingClientRect();
          const timeline = document.querySelector('[data-testid="animation-workspace-timeline"]').getBoundingClientRect();
          return { ratio: timeline.height / Math.max(1, split.height) };
        })()`);
        expect(splitStats.ratio).toBeGreaterThan(0.06);
        expect(splitStats.ratio).toBeLessThan(0.22);

        // 3. Switch to Bones tab -> verify empty state before component rig exists
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-bones"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-empty-no-rig"]')`,
          'Component Bones tab empty state',
        );
        const scopeBadge = await browser.evaluate(
          `document.querySelector('[data-testid="bone-timeline-scope-badge"]').textContent.trim()`,
        );
        expect(scopeBadge).toBe('COMP RIG');

        // 4. Create Component Rig and record keyframe #1 at 0ms
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-create-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-record-rig-btn"]') && document.querySelector('[data-testid^="bone-track-lane-"]') && document.querySelector('[data-testid^="bone-shape-"][data-bone-id]')`,
          'Component Rig bone tracks and Canvas bone created',
        );

        const compBoneId = await browser.evaluate(`(() => {
          const el = document.querySelector('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"][data-bone-id]')
            || document.querySelector('[data-testid^="bone-shape-"][data-bone-id]');
          return el ? el.getAttribute('data-bone-id') : null;
        })()`);
        expect(compBoneId).toBeTruthy();

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 1`,
          'Component rig keyframe #1 recorded at 0ms',
        );

        // 5. Scrub playhead to ~50% (~600ms), pose bone via Pose Tool, and record keyframe #2
        const compRulerRect = await browser.evaluate(`(() => {
          const r = document.querySelector('.bone-timeline-ruler-track').getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);
        await clickAt(
          browser,
          compRulerRect.left + compRulerRect.width * 0.5,
          compRulerRect.top + compRulerRect.height / 2,
        );
        await waitForApp(
          browser,
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow')) >= 500`,
          'Component playhead scrubbed to ~600ms',
        );

        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-pose"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-rotate-${compBoneId}"]')`,
          'Component Pose tool rotation handle visible',
        );
        const compRotHandle = await browser.evaluate(`(() => {
          const h = document.querySelector('[data-testid="bone-rotate-${compBoneId}"]');
          const r = h.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await dragMouse(browser, compRotHandle.x, compRotHandle.y, compRotHandle.x - 45, compRotHandle.y + 85, 10);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Component Pose Tool entered Live Preview',
        );

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-bone-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === 2`,
          'Component bone keyframe #2 recorded at ~600ms',
        );

        // 6. Wait for confirmed autosave completion AND verify Component Master animation data in real IndexedDB
        await waitForApp(
          browser,
          `Boolean(document.querySelector('.status-right.save-saved'))`,
          'Autosave UI indicator reached saved state for Component Master',
        );
        const persistedCompDb = await browser.evaluate(`(async () => {
          const readDb = () => new Promise((resolve, reject) => {
            const req = indexedDB.open('folio-studio');
            req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction(['projects', 'app-state'], 'readonly');
              const stateReq = tx.objectStore('app-state').get('active-project');
              const allReq = tx.objectStore('projects').getAll();
              tx.oncomplete = () => {
                const activeId = stateReq.result?.projectId;
                const projects = (allReq.result || []).filter(
                  (p) => p?.metadata?.id && p.metadata.id !== 'folio-component-canvas',
                );
                const active =
                  projects.find((p) => p.metadata.id === activeId) ||
                  projects.sort((a, b) =>
                    String(b.metadata?.updatedAt || '').localeCompare(String(a.metadata?.updatedAt || '')),
                  )[0] ||
                  null;
                db.close();
                resolve(active);
              };
              tx.onerror = () => { db.close(); reject(tx.error || new Error('IndexedDB read failed')); };
            };
          });
          const deadline = Date.now() + 8000;
          let lastProj = null;
          while (Date.now() < deadline) {
            const proj = await readDb();
            lastProj = proj;
            const comp = (proj?.components || []).find(
              (c) => (c?.document?.rigs || []).length > 0 && (c?.animations || []).some((a) => (a.boneTracks || []).length > 0),
            );
            const clip = comp?.animations?.find((a) => (a.boneTracks || []).length > 0);
            const kfs = clip?.boneTracks?.[0]?.keyframes || [];
            if (comp && clip && kfs.length === 2) {
              const activePage = proj.pages.find((p) => p.id === proj.activePageId);
              return {
                ok: true,
                componentId: comp.id,
                componentName: comp.name,
                compRigCount: comp.document.rigs.length,
                compRigId: comp.document.rigs[0].id,
                compBoneId: comp.document.rigs[0].bones[0].id,
                clipId: clip.id,
                kfIds: kfs.map((k) => k.id),
                kfTimes: kfs.map((k) => k.timeMs),
                kfRotations: kfs.map((k) => Number(k.pose?.rotationDeg ?? 0)),
                pageRigCount: (activePage?.document?.rigs || []).length,
                pageBoneClipCount: (proj.animations || []).filter((a) => (a.boneTracks || []).length > 0).length,
              };
            }
            await new Promise((r) => setTimeout(r, 80));
          }
          return {
            ok: false,
            statusClass: document.querySelector('.status-right')?.className ?? null,
            statusText: document.querySelector('.status-right')?.textContent ?? null,
            activeId: lastProj?.metadata?.id ?? null,
            components: (lastProj?.components || []).map((c) => ({
              id: c.id,
              rigs: (c.document?.rigs || []).length,
              anims: (c.animations || []).map((a) => ({
                id: a.id,
                boneTracks: (a.boneTracks || []).length,
                kfs: (a.boneTracks?.[0]?.keyframes || []).length,
              })),
            })),
          };
        })()`);

        if (!persistedCompDb?.ok) {
          throw new Error(`Component Master IndexedDB persistence check failed: ${JSON.stringify(persistedCompDb)}`);
        }
        expect(persistedCompDb.compRigCount).toBe(1);
        expect(persistedCompDb.kfTimes.length).toBe(2);
        expect(persistedCompDb.kfTimes[0]).toBe(0);
        expect(persistedCompDb.kfTimes[1]).toBeGreaterThanOrEqual(500);
        expect(Math.abs(persistedCompDb.kfRotations[1] - persistedCompDb.kfRotations[0])).toBeGreaterThan(5);
        // Verify zero leakage into Page inside persisted IndexedDB record
        expect(persistedCompDb.pageRigCount).toBe(0);
        expect(persistedCompDb.pageBoneClipCount).toBe(0);

        const compErrorsBeforeReload = await browser.evaluate(`window.__folioPhase2cCompErrors || []`);
        expect(compErrorsBeforeReload).toEqual([]);

        // 7. Full browser reload -> reopen Component Master in Animation Workspace -> verify ALL animation data survived!
        await browser.evaluate(`(() => {
          window.__folioPhase2cCompPreReload = true;
          window.location.reload();
        })()`);
        await waitForApp(
          browser,
          `!window.__folioPhase2cCompPreReload && ${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="animation-workspace-header-toggle"]')`,
          'Studio reloaded and hydrated after Component Master autosave',
        );

        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-pick-component-${persistedCompDb.componentId}"]') || document.querySelector('[data-testid="animation-workspace-timeline"]')`,
          'Animation Workspace reopened after reload',
        );
        await browser.evaluate(`(() => {
          const pick = document.querySelector('[data-testid="animation-pick-component-${persistedCompDb.componentId}"]');
          if (pick) pick.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-ruler"]') || document.querySelector('[data-testid="timeline-tab-bones"]')`,
          'Persisted Component Master opened in Animation Workspace',
        );
        await browser.evaluate(`(() => {
          const tab = document.querySelector('[data-testid="timeline-tab-bones"]');
          if (tab && !document.querySelector('[data-testid="bone-timeline-ruler"]')) tab.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-ruler"]') && document.querySelectorAll('[data-testid^="bone-kf-"]').length === 2`,
          'Component Master bone rig, clip, and both keyframes restored after full browser reload',
        );

        const restoredCompState = await browser.evaluate(`(() => {
          const badge = document.querySelector('[data-testid="bone-timeline-scope-badge"]')?.textContent?.trim();
          const kfs = Array.from(document.querySelectorAll('[data-testid^="bone-kf-"]'));
          return {
            badge,
            kfTestIds: kfs.map((el) => el.getAttribute('data-testid')),
            kfTitles: kfs.map((el) => el.getAttribute('title') || ''),
          };
        })()`);
        expect(restoredCompState.badge).toBe('COMP RIG');
        expect(restoredCompState.kfTestIds).toEqual(
          persistedCompDb.kfIds.map((id) => `bone-kf-${persistedCompDb.compBoneId}-${id}`),
        );
        expect(restoredCompState.kfTitles[1]).not.toContain('rot 0.0°');

        // Verify Component playback runs cleanly after reload
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-play-btn"]').click()`);
        await delay(200);
        const compPostReloadPlayMs = await browser.evaluate(
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow'))`,
        );
        expect(compPostReloadPlayMs).toBeGreaterThan(30);
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-stop-btn"]').click()`);

        // 8. Exit Animation Workspace and enter Page Rig Mode -> verify Page remains strictly isolated (0 rigs & 0 keyframes)
        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `!document.querySelector('[data-testid="animation-workspace-timeline"]') && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]')`,
          'Returned to Main Canvas after Component persistence check',
        );

        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-empty-no-rig"]')`,
          'Page Rig Mode remains completely isolated with 0 rigs after reload',
        );
        const pageBadge = await browser.evaluate(
          `document.querySelector('[data-testid="bone-timeline-scope-badge"]').textContent.trim()`,
        );
        expect(pageBadge).toBe('PAGE RIG');
      } finally {
        if (browser) await browser.close();
      }
    },
    120_000,
  );
});
