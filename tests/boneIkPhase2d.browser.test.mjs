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

async function clickAt(browser, x, y) {
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

async function dragMouse(browser, x1, y1, x2, y2, steps = 12) {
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
    await delay(14);
  }
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', buttons: 0, clickCount: 1 });
}

describe('Phase 2D — Native Inverse Kinematics (Chromium E2E)', () => {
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
    'disables IK without a rig, enables IK on a 2-bone chain, moves the chain via IK target drag, records animation keyframes, plays back, supports Undo/Redo, and persists after reload',
    async () => {
      if (!sharedServer) {
        throw new Error('Shared Vite test server was not initialized.');
      }

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-ik-2d-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Folio Studio hydrated',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2dErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2dErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2dErrors.push(String(e.reason || e)));
        })()`);

        // 1. Verify Design Mode Tool Rack does NOT include bone-ik
        const designHasIk = await browser.evaluate(
          `Boolean(document.querySelector('[data-testid="tool-rack-btn-bone-ik"]'))`,
        );
        expect(designHasIk).toBe(false);

        // 2. Enter Page Rig Mode -> verify IK button exists and is disabled before a rig exists
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'animation' && document.querySelector('[data-testid="tool-rack-btn-bone-ik"]')`,
          'Animation Tool Rack with IK button',
        );

        const ikDisabledBeforeRig = await browser.evaluate(`(() => {
          const btn = document.querySelector('[data-testid="tool-rack-btn-bone-ik"]');
          return { disabled: Boolean(btn?.disabled), ariaDisabled: btn?.getAttribute('aria-disabled') };
        })()`);
        expect(ikDisabledBeforeRig.disabled).toBe(true);
        expect(ikDisabledBeforeRig.ariaDisabled).toBe('true');

        // 3. Draw a 2-bone chain on Canvas using Bone Create
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-tool-options-bar"]')`,
          'Bone Create active',
        );

        const stageCenter = await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          return { x: box.left + box.width * 0.25, y: box.top + box.height * 0.42 };
        })()`);

        // Bone 0 (root): horizontal 90px
        await dragMouse(browser, stageCenter.x, stageCenter.y, stageCenter.x + 90, stageCenter.y, 8);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 1`,
          'Root bone created',
        );

        // Bone 1 (end effector): extends another 90px horizontally
        await dragMouse(browser, stageCenter.x + 90, stageCenter.y, stageCenter.x + 180, stageCenter.y, 8);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 2`,
          'Child end-effector bone created',
        );

        // Capture initial bone IDs, polygon points, and rest pose rotation
        const chainBefore = await browser.evaluate(`(() => {
          const shapes = Array.from(document.querySelectorAll('[data-testid^="bone-shape-"][data-bone-id]'));
          const ikBtn = document.querySelector('[data-testid="tool-rack-btn-bone-ik"]');
          const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
          return {
            ikDisabled: Boolean(ikBtn?.disabled),
            bones: shapes.map((el) => ({
              id: el.getAttribute('data-bone-id'),
              points: el.getAttribute('points'),
            })),
            endEffectorRestRot: restRotInput ? Number(restRotInput.value) : null,
          };
        })()`);

        expect(chainBefore.ikDisabled).toBe(false);
        expect(chainBefore.bones).toHaveLength(2);
        const [rootBone, endEffectorBone] = chainBefore.bones;

        // 4. Activate IK Tool -> verify IK Target handle and status badge appear
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-ik"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-ik-target-${endEffectorBone.id}"]') && document.querySelector('[data-testid="bone-ik-status-badge"]')`,
          'IK Target handle and status badge visible',
        );

        // 5. Record keyframe #1 at 0ms (rest pose) via Record Rig Pose
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 2`,
          'Initial rest keyframes recorded for both chain bones',
        );

        // Scrub playhead to ~67% (~800ms)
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

        // 6. Drag IK Target handle downward & inward (reachable target) -> verify BOTH bones move
        const ikHandleCenter = await browser.evaluate(`(() => {
          const el = document.querySelector('[data-testid="bone-ik-target-${endEffectorBone.id}"]');
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);

        await dragMouse(
          browser,
          ikHandleCenter.x,
          ikHandleCenter.y,
          ikHandleCenter.x - 55,
          ikHandleCenter.y + 95,
          12,
        );

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'IK drag entered Live Preview',
        );

        const chainAfterIkDrag = await browser.evaluate(`(() => {
          const shapes = Array.from(document.querySelectorAll('[data-testid^="bone-shape-"][data-bone-id]'));
          const badge = document.querySelector('[data-testid="bone-ik-status-badge"]');
          const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
          return {
            bones: shapes.map((el) => ({
              id: el.getAttribute('data-bone-id'),
              points: el.getAttribute('points'),
            })),
            status: badge?.getAttribute('data-ik-status') ?? null,
            endEffectorRestRot: restRotInput ? Number(restRotInput.value) : null,
          };
        })()`);

        // Both root AND child bones moved in the IK chain
        expect(chainAfterIkDrag.bones[0].points).not.toBe(rootBone.points);
        expect(chainAfterIkDrag.bones[1].points).not.toBe(endEffectorBone.points);
        expect(chainAfterIkDrag.status).toBe('reached');
        // Rest Pose must NOT be mutated by IK dragging
        expect(chainAfterIkDrag.endEffectorRestRot).toBe(chainBefore.endEffectorRestRot);

        // 7. Record IK-solved chain pose into AnimationClip.boneTracks at ~800ms
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 4`,
          'IK chain pose keyframes recorded at ~800ms for both bones',
        );

        // 8. Play animation briefly & stop
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-play-btn"]').click()`);
        await delay(260);
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-play-btn"]').click()`);

        // 9. Undo -> Redo keyframe recording
        const kfCountBeforeUndo = await browser.evaluate(
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length`,
        );
        await browser.evaluate(`document.querySelector('button[aria-label="Undo"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length < ${kfCountBeforeUndo}`,
          'Undo reverted recorded IK keyframes',
        );
        await browser.evaluate(`document.querySelector('button[aria-label="Redo"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === ${kfCountBeforeUndo}`,
          'Redo restored recorded IK keyframes',
        );

        // 10. Wait for debounced IndexedDB autosave, reload page, and verify rig + keyframes survive
        await delay(900);
        await browser.evaluate(`(() => {
          window.__folioPhase2dPreReload = true;
          window.location.reload();
        })()`);
        await waitForApp(
          browser,
          `!window.__folioPhase2dPreReload && ${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="main-canvas-rig-mode-btn"]'))`,
          'Folio Studio hydrated after reload',
        );
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 2 && document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 4`,
          'Persisted 2-bone rig and IK-recorded bone keyframes recovered after reload',
        );

        const errorsAfter = await browser.evaluate(`window.__folioPhase2dErrors || []`);
        expect(errorsAfter).toEqual([]);
      } finally {
        if (browser) {
          await browser.close();
        }
      }
    },
    90_000,
  );
});
