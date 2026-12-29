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

  it(
    'preserves IK preview on normal pointerup and rolls back cleanly on pointercancel, lostpointercapture, and mid-drag tool switch with zero dangling drag state',
    async () => {
      if (!sharedServer) {
        throw new Error('Shared Vite test server was not initialized.');
      }

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-ik-2d1-cancel-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Folio Studio hydrated for IK cancel test',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2dCancelErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2dCancelErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2dCancelErrors.push(String(e.reason || e)));
        })()`);

        // Enter Page Rig Mode and create a 2-bone chain
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="tool-rack-btn-bone-create"]')`,
          'Rig Mode tool rack ready',
        );
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-tool-options-bar"]')`,
          'Bone Create active',
        );

        const stageCenter = await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          return { x: box.left + box.width * 0.28, y: box.top + box.height * 0.44 };
        })()`);

        await dragMouse(browser, stageCenter.x, stageCenter.y, stageCenter.x + 85, stageCenter.y, 6);
        await waitForApp(browser, `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 1`, 'Bone 0 created');
        await dragMouse(browser, stageCenter.x + 85, stageCenter.y, stageCenter.x + 170, stageCenter.y, 6);
        await waitForApp(browser, `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 2`, 'Bone 1 created');

        const readChainSnapshot = () =>
          browser.evaluate(`(() => {
            const shapes = Array.from(document.querySelectorAll('[data-testid^="bone-shape-"][data-bone-id]'));
            const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
            const badge = document.querySelector('[data-testid="bone-ik-status-badge"]');
            return {
              bones: shapes.map((el) => ({
                id: el.getAttribute('data-bone-id'),
                points: el.getAttribute('points'),
              })),
              endEffectorRestRot: restRotInput ? Number(restRotInput.value) : null,
              hasBadge: Boolean(badge),
              badgeStatus: badge?.getAttribute('data-ik-status') ?? null,
            };
          })()`);

        const initialSnap = await readChainSnapshot();
        expect(initialSnap.bones).toHaveLength(2);
        const endEffectorId = initialSnap.bones[1].id;

        // Activate IK Tool
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-ik"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]')`,
          'IK target visible',
        );

        // 1. Normal pointerdown -> pointermove -> pointerup MUST keep the last live preview
        const handle1 = await browser.evaluate(`(() => {
          const el = document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]');
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await dragMouse(browser, handle1.x, handle1.y, handle1.x - 35, handle1.y + 65, 8);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Normal IK drag preserved live preview after pointerup',
        );
        const committedSnap = await readChainSnapshot();
        expect(committedSnap.bones[0].points).not.toBe(initialSnap.bones[0].points);
        expect(committedSnap.bones[1].points).not.toBe(initialSnap.bones[1].points);
        expect(committedSnap.endEffectorRestRot).toBe(initialSnap.endEffectorRestRot);

        // Helper to read current IK handle center
        const getHandleCenter = () =>
          browser.evaluate(`(() => {
            const el = document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]');
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          })()`);

        // 2. pointerdown -> pointermove -> pointercancel MUST roll back to committedSnap and leave zero dangling drag state
        const handle2 = await getHandleCenter();
        await browser.evaluate(`(() => {
          const target = document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]');
          const svg = document.querySelector('svg.artboard');
          target.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
            button: 0, buttons: 1, clientX: ${handle2.x}, clientY: ${handle2.y},
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
            button: 0, buttons: 1, clientX: ${handle2.x - 45}, clientY: ${handle2.y - 110},
          }));
        })()`);
        await delay(60);
        const duringCancelDrag = await readChainSnapshot();
        expect(duringCancelDrag.bones[1].points).not.toBe(committedSnap.bones[1].points);

        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          svg.dispatchEvent(new PointerEvent('pointercancel', {
            bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
            button: 0, buttons: 0, clientX: ${handle2.x - 45}, clientY: ${handle2.y - 110},
          }));
        })()`);
        await delay(60);
        const afterCancel = await readChainSnapshot();
        expect(afterCancel.bones).toEqual(committedSnap.bones);
        expect(afterCancel.endEffectorRestRot).toBe(initialSnap.endEffectorRestRot);

        // Subsequent pointermove with same pointerId must NOT move bones (no dangling drag state)
        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse',
            button: 0, buttons: 1, clientX: ${handle2.x + 80}, clientY: ${handle2.y - 120},
          }));
        })()`);
        await delay(50);
        expect((await readChainSnapshot()).bones).toEqual(committedSnap.bones);

        // 3. pointerdown -> pointermove -> lostpointercapture MUST roll back to committedSnap
        const handle3 = await getHandleCenter();
        await browser.evaluate(`(() => {
          const target = document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]');
          const svg = document.querySelector('svg.artboard');
          target.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 78, pointerType: 'mouse',
            button: 0, buttons: 1, clientX: ${handle3.x}, clientY: ${handle3.y},
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 78, pointerType: 'mouse',
            button: 0, buttons: 1, clientX: ${handle3.x - 30}, clientY: ${handle3.y - 120},
          }));
        })()`);
        await delay(60);
        expect((await readChainSnapshot()).bones[1].points).not.toBe(committedSnap.bones[1].points);

        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          svg.dispatchEvent(new PointerEvent('lostpointercapture', {
            bubbles: true, cancelable: false, pointerId: 78, pointerType: 'mouse',
          }));
        })()`);
        await delay(60);
        expect((await readChainSnapshot()).bones).toEqual(committedSnap.bones);

        // Subsequent pointermove after lostpointercapture must be ignored
        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 78, pointerType: 'mouse',
            button: 0, buttons: 1, clientX: ${handle3.x + 60}, clientY: ${handle3.y - 90},
          }));
        })()`);
        await delay(50);
        expect((await readChainSnapshot()).bones).toEqual(committedSnap.bones);

        // 4. Mid-drag tool switch (pointer still down -> switch to bone-select) MUST roll back to committedSnap
        const handle4 = await getHandleCenter();
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle4.x, y: handle4.y, button: 'none', buttons: 0 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handle4.x, y: handle4.y, button: 'left', buttons: 1, clickCount: 1 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle4.x - 25, y: handle4.y - 100, button: 'left', buttons: 1 });
        await delay(60);
        expect((await readChainSnapshot()).bones[1].points).not.toBe(committedSnap.bones[1].points);

        // Switch tool mid-drag to bone-select
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-select"]').click()`);
        await delay(80);
        const afterToolSwitch = await readChainSnapshot();
        expect(afterToolSwitch.bones).toEqual(committedSnap.bones);
        expect(afterToolSwitch.hasBadge).toBe(false);
        expect(afterToolSwitch.endEffectorRestRot).toBe(initialSnap.endEffectorRestRot);

        // Release mouse and move again -> zero dangling drag state
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle4.x - 25, y: handle4.y - 100, button: 'left', buttons: 0, clickCount: 1 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle4.x + 50, y: handle4.y - 60, button: 'none', buttons: 0 });
        await delay(50);
        expect((await readChainSnapshot()).bones).toEqual(committedSnap.bones);

        const cancelErrors = await browser.evaluate(`window.__folioPhase2dCancelErrors || []`);
        expect(cancelErrors).toEqual([]);
      } finally {
        if (browser) {
          await browser.close();
        }
      }
    },
    90_000,
  );

  it(
    'runs full Native IK workflow inside Component Master Animation Workspace with keyframe recording, playback, Undo/Redo, real IndexedDB reload persistence, and strict Page Rig isolation',
    async () => {
      if (!sharedServer) {
        throw new Error('Shared Vite test server was not initialized.');
      }

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-ik-2d1-comp-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="animation-workspace-header-toggle"]')`,
          'Folio Studio hydrated for Component Master IK E2E',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2dCompErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2dCompErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2dCompErrors.push(String(e.reason || e)));
        })()`);

        // 1. Open Component Animation Workspace via real UI flow & create a Component Master
        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-create-component-btn"]') || document.querySelector('[data-testid="animation-workspace-timeline"]')`,
          'Component Animation Workspace opened',
        );
        await browser.evaluate(`(() => {
          const btn = document.querySelector('[data-testid="animation-create-component-btn"]');
          if (btn) btn.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard') && document.querySelector('[data-testid="timeline-tab-bones"]')`,
          'Component Master canvas and timeline ready',
        );

        // 2. Switch to Bones tab and draw a 2-bone chain on Component Master Canvas via Bone Create
        await browser.evaluate(`document.querySelector('[data-testid="timeline-tab-bones"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-scope-badge"]')?.textContent?.trim() === 'COMP RIG' && document.querySelector('[data-testid="tool-rack-btn-bone-create"]')`,
          'Component Bones tab active with COMP RIG scope',
        );

        // Verify IK button is disabled before a component rig exists
        const compIkDisabledBefore = await browser.evaluate(
          `Boolean(document.querySelector('[data-testid="tool-rack-btn-bone-ik"]')?.disabled)`,
        );
        expect(compIkDisabledBefore).toBe(true);

        // Capture Component Master design node geometry before rigging/IK
        const compDesignNodesBefore = await browser.evaluate(`(() => {
          const nodes = Array.from(document.querySelectorAll('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id]'));
          return nodes.map((el) => ({
            id: el.getAttribute('data-node-id'),
            transform: el.getAttribute('transform') || '',
            d: el.getAttribute('d') || '',
            x: el.getAttribute('x') || '',
            y: el.getAttribute('y') || '',
            width: el.getAttribute('width') || '',
            height: el.getAttribute('height') || '',
          }));
        })()`);

        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `(() => { const b = document.querySelector('[data-testid="tool-rack-btn-bone-create"]'); return Boolean(b && (b.getAttribute('aria-pressed') === 'true' || b.classList.contains('is-active'))); })()`,
          'Component Bone Create active',
        );

        const compStageOrigin = await browser.evaluate(`(() => {
          const svg = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard');
          const box = svg.getBoundingClientRect();
          return { x: box.left + box.width * 0.28, y: box.top + box.height * 0.45 };
        })()`);

        await dragMouse(browser, compStageOrigin.x, compStageOrigin.y, compStageOrigin.x + 75, compStageOrigin.y, 7);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"]').length === 1`,
          'Component root bone created',
        );
        await dragMouse(browser, compStageOrigin.x + 75, compStageOrigin.y, compStageOrigin.x + 150, compStageOrigin.y, 7);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"]').length === 2`,
          'Component end-effector bone created',
        );

        const compChainBefore = await browser.evaluate(`(() => {
          const shapes = Array.from(document.querySelectorAll('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"][data-bone-id]'));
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
        expect(compChainBefore.ikDisabled).toBe(false);
        expect(compChainBefore.bones).toHaveLength(2);
        const [compRootBone, compEndEffector] = compChainBefore.bones;

        // 3. Activate IK tool on Component Master, record rest keyframe at 0ms, scrub to ~600ms, drag IK target
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-ik"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-ik-target-${compEndEffector.id}"]')`,
          'Component IK target handle visible',
        );

        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 2`,
          'Component rest keyframes recorded at 0ms',
        );

        const compRulerRect = await browser.evaluate(`(() => {
          const r = document.querySelector('.bone-timeline-ruler-track').getBoundingClientRect();
          return { left: r.left, top: r.top, width: r.width, height: r.height };
        })()`);
        await clickAt(browser, compRulerRect.left + compRulerRect.width * 0.5, compRulerRect.top + compRulerRect.height / 2);
        await waitForApp(
          browser,
          `Number(document.querySelector('[data-testid="bone-timeline-ruler"]').getAttribute('aria-valuenow')) >= 500`,
          'Component playhead scrubbed to ~600ms',
        );

        const compIkHandle = await browser.evaluate(`(() => {
          const el = document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-ik-target-${compEndEffector.id}"]');
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
        await dragMouse(browser, compIkHandle.x, compIkHandle.y, compIkHandle.x - 45, compIkHandle.y + 80, 10);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Component IK drag entered Live Preview',
        );

        const compChainAfterIk = await browser.evaluate(`(() => {
          const shapes = Array.from(document.querySelectorAll('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"][data-bone-id]'));
          const badge = document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-ik-status-badge"]');
          const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
          const nodes = Array.from(document.querySelectorAll('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id]'));
          return {
            bones: shapes.map((el) => ({
              id: el.getAttribute('data-bone-id'),
              points: el.getAttribute('points'),
            })),
            status: badge?.getAttribute('data-ik-status') ?? null,
            endEffectorRestRot: restRotInput ? Number(restRotInput.value) : null,
            designNodes: nodes.map((el) => ({
              id: el.getAttribute('data-node-id'),
              transform: el.getAttribute('transform') || '',
              d: el.getAttribute('d') || '',
              x: el.getAttribute('x') || '',
              y: el.getAttribute('y') || '',
              width: el.getAttribute('width') || '',
              height: el.getAttribute('height') || '',
            })),
          };
        })()`);

        // Both bones moved via IK, status reached, Rest Pose and unbound design geometry untouched
        expect(compChainAfterIk.bones[0].points).not.toBe(compRootBone.points);
        expect(compChainAfterIk.bones[1].points).not.toBe(compEndEffector.points);
        expect(compChainAfterIk.status).toBe('reached');
        expect(compChainAfterIk.endEffectorRestRot).toBe(compChainBefore.endEffectorRestRot);
        expect(compChainAfterIk.designNodes).toEqual(compDesignNodesBefore);

        // 4. Record IK-solved chain pose keyframes at ~600ms
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-record-rig-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 4`,
          'Component IK keyframes recorded for both chain bones',
        );

        // 5. Playback briefly & stop
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-play-btn"]').click()`);
        await delay(220);
        await browser.evaluate(`document.querySelector('[data-testid="bone-timeline-stop-btn"]').click()`);

        // 6. Undo -> Redo keyframe recording on Component Master
        const compKfBeforeUndo = await browser.evaluate(
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length`,
        );
        await browser.evaluate(`(document.querySelector('.history-button[title="Undo"]') || document.querySelector('button[aria-label="Undo"]')).click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length < ${compKfBeforeUndo}`,
          'Component Master Undo reverted recorded IK keyframes',
        );
        await browser.evaluate(`(document.querySelector('.history-button[title="Redo"]') || document.querySelector('button[aria-label="Redo"]')).click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-kf-"]').length === ${compKfBeforeUndo}`,
          'Component Master Redo restored recorded IK keyframes',
        );

        // 7. Confirm autosave to real IndexedDB & verify strict Component Master ownership (zero Page Rig leakage)
        await waitForApp(
          browser,
          `document.querySelector('.app-shell')?.getAttribute('data-save-status') === 'saved'`,
          'Component Master IK autosave reached saved state',
        );
        const persistedCompIk = await browser.evaluate(`(async () => {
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
          const deadline = Date.now() + 20000;
          while (Date.now() < deadline) {
            const proj = await readDb();
            const comp = (proj?.components || []).find(
              (c) => (c?.document?.rigs || []).length > 0 && (c?.animations || []).some((a) => (a.boneTracks || []).length >= 2),
            );
            const clip = comp?.animations?.find((a) => (a.boneTracks || []).length >= 2);
            const totalKfs = (clip?.boneTracks || []).reduce((acc, t) => acc + (t.keyframes?.length || 0), 0);
            if (comp && clip && totalKfs >= 4) {
              const activePage = proj.pages.find((p) => p.id === proj.activePageId);
              return {
                ok: true,
                componentId: comp.id,
                boneCount: comp.document.rigs[0].bones.length,
                trackCount: clip.boneTracks.length,
                totalKfs,
                pageRigCount: (activePage?.document?.rigs || []).length,
                pageBoneClipCount: (proj.animations || []).filter((a) => (a.boneTracks || []).length > 0).length,
              };
            }
            await new Promise((r) => setTimeout(r, 80));
          }
          return { ok: false };
        })()`);

        expect(persistedCompIk.ok).toBe(true);
        expect(persistedCompIk.boneCount).toBe(2);
        expect(persistedCompIk.trackCount).toBe(2);
        expect(persistedCompIk.totalKfs).toBeGreaterThanOrEqual(4);
        expect(persistedCompIk.pageRigCount).toBe(0);
        expect(persistedCompIk.pageBoneClipCount).toBe(0);

        // 8. Full reload -> reopen Component Master -> verify persisted 2-bone rig & 4+ IK keyframes
        await browser.evaluate(`(() => {
          window.__folioPhase2dCompPreReload = true;
          window.location.reload();
        })()`);
        await waitForApp(
          browser,
          `!window.__folioPhase2dCompPreReload && ${HYDRATED_SHELL_EXPR} && Boolean(document.querySelector('[data-testid="animation-workspace-header-toggle"]'))`,
          'Folio Studio hydrated after Component Master IK reload',
        );

        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-pick-component-${persistedCompIk.componentId}"]') || document.querySelector('[data-testid="animation-workspace-timeline"]')`,
          'Animation Workspace reopened after reload',
        );
        await browser.evaluate(`(() => {
          const pick = document.querySelector('[data-testid="animation-pick-component-${persistedCompIk.componentId}"]');
          if (pick) pick.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-ruler"]') || document.querySelector('[data-testid="timeline-tab-bones"]')`,
          'Persisted Component Master opened after reload',
        );
        await browser.evaluate(`(() => {
          const tab = document.querySelector('[data-testid="timeline-tab-bones"]');
          if (tab && !document.querySelector('[data-testid="bone-timeline-ruler"]')) tab.click();
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"]').length === 2 && document.querySelectorAll('[data-testid^="bone-kf-"]').length >= 4`,
          'Persisted Component Master 2-bone rig and IK keyframes restored after reload',
        );

        // 9. Return to Main Canvas -> enter Page Rig Mode -> verify Page Rig has ZERO rigs/tracks (strict isolation)
        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `!document.querySelector('[data-testid="animation-workspace-timeline"]') && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]')`,
          'Returned to Main Canvas',
        );
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-timeline-empty-no-rig"]')`,
          'Page Rig Mode remains completely untouched (0 rigs)',
        );
        const pageScopeBadge = await browser.evaluate(
          `document.querySelector('[data-testid="bone-timeline-scope-badge"]').textContent.trim()`,
        );
        expect(pageScopeBadge).toBe('PAGE RIG');

        const compErrorsAfter = await browser.evaluate(`window.__folioPhase2dCompErrors || []`);
        expect(compErrorsAfter).toEqual([]);
      } finally {
        if (browser) {
          await browser.close();
        }
      }
    },
    120_000,
  );

  it(
    'rolls back IK drag cleanly on window blur, clears IK feedback, restores browser focus, and leaves zero dangling drag state',
    async () => {
      if (!sharedServer) {
        throw new Error('Shared Vite test server was not initialized.');
      }

      let browser;
      try {
        browser = await launchChromiumSession(sharedServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-ik-2d1-blur-',
          matchUrlPrefix: sharedServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `${HYDRATED_SHELL_EXPR} && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Folio Studio hydrated for IK window blur E2E',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2dBlurErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2dBlurErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2dBlurErrors.push(String(e.reason || e)));
        })()`);

        // 1. Enter Page Rig Mode and create a 2-bone chain
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="tool-rack-btn-bone-create"]')`,
          'Page Rig Mode active for blur test',
        );
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-tool-options-bar"]')`,
          'Bone Create active for blur test',
        );

        const stageCenter = await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          return { x: box.left + box.width * 0.28, y: box.top + box.height * 0.44 };
        })()`);

        await dragMouse(browser, stageCenter.x, stageCenter.y, stageCenter.x + 85, stageCenter.y, 6);
        await waitForApp(browser, `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 1`, 'Blur test bone 0 created');
        await dragMouse(browser, stageCenter.x + 85, stageCenter.y, stageCenter.x + 170, stageCenter.y, 6);
        await waitForApp(browser, `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 2`, 'Blur test bone 1 created');

        const readState = () =>
          browser.evaluate(`(() => {
            const shapes = Array.from(document.querySelectorAll('[data-testid^="bone-shape-"][data-bone-id]'));
            const restRotInput = document.querySelector('[data-testid="bone-rest-rot"]');
            const badge = document.querySelector('[data-testid="bone-ik-status-badge"]');
            const poseStatus = document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() ?? null;
            return {
              bones: shapes.map((el) => ({
                id: el.getAttribute('data-bone-id'),
                points: el.getAttribute('points'),
              })),
              endEffectorRestRot: restRotInput ? Number(restRotInput.value) : null,
              hasBadge: Boolean(badge),
              badgeStatus: badge?.getAttribute('data-ik-status') ?? null,
              feedbackActive: badge?.getAttribute('data-ik-feedback-active') ?? null,
              poseStatus,
            };
          })()`);

        const restSnap = await readState();
        expect(restSnap.bones).toHaveLength(2);
        const endEffectorId = restSnap.bones[1].id;

        // 2. Activate IK tool and verify initial snapshot before dragging
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-ik"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]')`,
          'IK target visible for window blur test',
        );

        const handlePos = await browser.evaluate(`(() => {
          const el = document.querySelector('[data-testid="bone-ik-target-${endEffectorId}"]');
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);

        // 3. Begin IK Target drag WITHOUT releasing pointer -> verify pose changed & IK feedback is active
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handlePos.x, y: handlePos.y, button: 'none', buttons: 0 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handlePos.x, y: handlePos.y, button: 'left', buttons: 1, clickCount: 1 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handlePos.x + 180, y: handlePos.y + 140, button: 'left', buttons: 1 });
        await delay(80);

        const midDragSnap = await readState();
        expect(midDragSnap.bones[0].points).not.toBe(restSnap.bones[0].points);
        expect(midDragSnap.bones[1].points).not.toBe(restSnap.bones[1].points);
        expect(midDragSnap.poseStatus).toBe('Live Preview');
        expect(midDragSnap.feedbackActive).toBe('true');
        expect(midDragSnap.badgeStatus).toBe('unreachable');

        // 4. Trigger window blur while drag is unfinished -> MUST roll back to initial rest snapshot & clear IK feedback
        await browser.evaluate(`window.dispatchEvent(new Event('blur'))`);
        await delay(80);

        const afterBlurSnap = await readState();
        expect(afterBlurSnap.bones).toEqual(restSnap.bones);
        expect(afterBlurSnap.endEffectorRestRot).toBe(restSnap.endEffectorRestRot);
        expect(afterBlurSnap.poseStatus).not.toBe('Live Preview');
        expect(afterBlurSnap.feedbackActive).toBe('false');
        expect(afterBlurSnap.badgeStatus).not.toBe('unreachable');

        // 5. Restore browser focus & move pointer again -> MUST NOT move bones (zero dangling drag state)
        await browser.evaluate(`window.dispatchEvent(new Event('focus'))`);
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handlePos.x - 75, y: handlePos.y - 95, button: 'left', buttons: 1 });
        await delay(60);
        expect((await readState()).bones).toEqual(restSnap.bones);

        await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handlePos.x - 75, y: handlePos.y - 95, button: 'left', buttons: 0, clickCount: 1 });
        await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handlePos.x + 55, y: handlePos.y + 70, button: 'none', buttons: 0 });
        await delay(60);
        const finalSnap = await readState();
        expect(finalSnap.bones).toEqual(restSnap.bones);
        expect(finalSnap.endEffectorRestRot).toBe(restSnap.endEffectorRestRot);

        const blurErrors = await browser.evaluate(`window.__folioPhase2dBlurErrors || []`);
        expect(blurErrors).toEqual([]);
      } finally {
        if (browser) {
          await browser.close();
        }
      }
    },
    90_000,
  );
});


