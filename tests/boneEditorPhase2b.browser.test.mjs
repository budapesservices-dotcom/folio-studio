import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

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

describe('Phase 2B — Visual Bone Editor & Contextual Animation Tool Rack (Chromium E2E)', () => {
  it(
    'switches Tool Rack automatically, authors bones visually, validates Joint Types, binds & poses a Canvas object live, resets deterministically, and restores Design Mode cleanly',
    async () => {
      if (!chromium) {
        throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
      }
      if (typeof WebSocket === 'undefined') {
        throw new Error('Node WebSocket API is unavailable.');
      }

      const appServer = await startViteApp();
      let browser;
      try {
        browser = await launchChromiumSession(appServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-phase2b-chromium-',
          matchUrlPrefix: appServer.url,
          waitForComplete: true,
          commandTimeoutMs: 20000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]') && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Folio Studio initial shell, Tool Rail, Rig button, and Canvas artwork',
        );

        // Attach runtime error collector
        await browser.evaluate(`(() => {
          window.__folioPhase2bErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2bErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2bErrors.push(String(e.reason || e)));
        })()`);

        // 1. Verify initial Design Mode state & pick an existing Canvas object to bind later
        const initialDesignState = await browser.evaluate(`(() => {
          const rail = document.querySelector('[data-testid="studio-tool-rail"]');
          const nodeEl = document.querySelector('svg.artboard [data-node-id]');
          const nodeId = nodeEl?.getAttribute('data-node-id') || null;
          // Select the first layer in the Layers panel so it is ready to bind
          const layerRow = document.querySelector('.layers-panel [data-layer-id], .layers-panel .layer-row');
          if (layerRow) layerRow.click();
          const rect = nodeEl?.getBoundingClientRect();
          return {
            toolMode: rail?.getAttribute('data-tool-mode'),
            hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
            hasSwatchDock: Boolean(document.querySelector('[data-testid="tool-rail-swatch-dock"]')),
            hasBoneOverlay: Boolean(document.querySelector('[data-testid="canvas-bone-rig-overlay"]')),
            targetNodeId: nodeId,
            targetBox: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
          };
        })()`);

        expect(initialDesignState.toolMode).toBe('design');
        expect(initialDesignState.hasRectTool).toBe(true);
        expect(initialDesignState.hasSwatchDock).toBe(true);
        expect(initialDesignState.hasBoneOverlay).toBe(false);
        expect(initialDesignState.targetNodeId).toBeTruthy();

        // 2. Toggle Page Rig Mode -> Tool Rack switches automatically to Animation Mode
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'animation' && document.querySelector('[data-testid="bone-hierarchy-panel"]')`,
          'Animation Tool Rack & Bone Hierarchy panel',
        );

        const animRackState = await browser.evaluate(`(() => {
          const rail = document.querySelector('[data-testid="studio-tool-rail"]');
          const requiredTools = [
            'bone-select', 'bone-create', 'bone-edit', 'bone-joint',
            'bone-reparent', 'bone-bind', 'bone-unbind', 'bone-pose',
            'bone-anchor', 'hand',
          ];
          return {
            toolMode: rail?.getAttribute('data-tool-mode'),
            presentTools: requiredTools.filter((id) => Boolean(document.querySelector('[data-testid="tool-rack-btn-' + id + '"]'))),
            hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
            hasTemplates: Boolean(document.querySelector('[data-testid="tool-rack-btn-templates"]')),
            hasSwatchDock: Boolean(document.querySelector('[data-testid="tool-rail-swatch-dock"]')),
          };
        })()`);

        expect(animRackState.toolMode).toBe('animation');
        expect(animRackState.presentTools).toHaveLength(10);
        expect(animRackState.hasRectTool).toBe(false);
        expect(animRackState.hasTemplates).toBe(false);
        expect(animRackState.hasSwatchDock).toBe(false);

        // 3. Select Bone Create (B) and drag directly on the Canvas SVG to author a root bone
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-tool-options-bar"]')`,
          'Contextual Rig tool options bar',
        );

        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          const startX = box.left + box.width * 0.38;
          const startY = box.top + box.height * 0.45;
          const endX = startX + 120;
          const endY = startY + 20;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1,
            clientX: startX, clientY: startY,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1,
            clientX: endX, clientY: endY,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 0,
            clientX: endX, clientY: endY,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="canvas-bone-rig-overlay"]') && document.querySelector('[data-testid^="bone-shape-"]') && document.querySelector('[data-testid="bone-inspector-section"]')`,
          'Authored bone SVG overlay and Bone Inspector section',
        );

        // 4. Add a Child Bone via Hierarchy panel and verify tree + SVG overlay both show 2 bones
        await browser.evaluate(`document.querySelector('[data-testid="bone-add-child-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-tree-row-"]').length === 2 && document.querySelectorAll('[data-testid^="bone-shape-"]').length === 2`,
          'Two bones in Hierarchy and Canvas overlay',
        );

        // 5. Verify Contextual Joint Type Inspector controls (Slider, Fixed, Hinge) and absence of roadmap physics
        const jointInspectorCheck = await browser.evaluate(`(async () => {
          const select = document.querySelector('[data-testid="bone-inspector-joint-type"]');
          const setSelect = (val) => {
            select.value = val;
            select.dispatchEvent(new Event('change', { bubbles: true }));
          };
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

          setSelect('slider');
          await raf();
          const sliderHasLimits = Boolean(document.querySelector('[data-testid="bone-limits-slider"]'));
          const sliderHasSlideInput = Boolean(document.querySelector('[data-testid="bone-pose-slider-distance"]'));
          const sliderHasRotInput = Boolean(document.querySelector('[data-testid="bone-pose-rotation-slider"]'));

          setSelect('fixed');
          await raf();
          const fixedHasNotice = Boolean(document.querySelector('[data-testid="bone-pose-fixed-notice"]'));
          const fixedHasRotInput = Boolean(document.querySelector('[data-testid="bone-pose-rotation-slider"]'));

          setSelect('hinge');
          await raf();
          const hingeHasLimits = Boolean(document.querySelector('[data-testid="bone-limits-hinge"]'));
          const hingeHasRotInput = Boolean(document.querySelector('[data-testid="bone-pose-rotation-slider"]'));
          const inspectorText = (document.querySelector('[data-testid="bone-inspector-section"]')?.textContent || '').toLowerCase();

          return {
            sliderHasLimits,
            sliderHasSlideInput,
            sliderHasRotInput,
            fixedHasNotice,
            fixedHasRotInput,
            hingeHasLimits,
            hingeHasRotInput,
            hasRoadmapLeak: inspectorText.includes('elastic') || inspectorText.includes('segmented'),
          };
        })()`);

        expect(jointInspectorCheck.sliderHasLimits).toBe(true);
        expect(jointInspectorCheck.sliderHasSlideInput).toBe(true);
        expect(jointInspectorCheck.sliderHasRotInput).toBe(false);
        expect(jointInspectorCheck.fixedHasNotice).toBe(true);
        expect(jointInspectorCheck.fixedHasRotInput).toBe(false);
        expect(jointInspectorCheck.hingeHasLimits).toBe(true);
        expect(jointInspectorCheck.hingeHasRotInput).toBe(true);
        expect(jointInspectorCheck.hasRoadmapLeak).toBe(false);

        // 6. Bind the selected Canvas object using the Bind (G) tool click directly on the SVG object
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-bind"]').click()`);
        await browser.evaluate(`(() => {
          const nodeEl = document.querySelector('svg.artboard [data-node-id="${initialDesignState.targetNodeId}"]');
          const box = nodeEl.getBoundingClientRect();
          const cx = box.left + box.width / 2;
          const cy = box.top + box.height / 2;
          nodeEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 2, button: 0, buttons: 1,
            clientX: cx, clientY: cy,
          }));
          nodeEl.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 2, button: 0, buttons: 0,
            clientX: cx, clientY: cy,
          }));
        })()`);

        // Fallback to Bind Layer button if the target node was overlapped by another node
        const hasBindingAfterCanvasClick = await browser.evaluate(
          `Boolean(document.querySelector('[data-testid^="bone-binding-row-"]'))`,
        );
        if (!hasBindingAfterCanvasClick) {
          await browser.evaluate(
            `(document.querySelector('[data-testid="bone-bind-selected-btn"]') || document.querySelector('[data-testid="bone-inspector-bind-selected"]'))?.click()`,
          );
        }

        await waitForApp(
          browser,
          `document.querySelector('[data-testid^="bone-binding-row-"]')`,
          'Bound object row in Bone Hierarchy',
        );

        const boundNodeId = await browser.evaluate(`(() => {
          const row = document.querySelector('[data-testid^="bone-binding-row-"]');
          return row ? row.getAttribute('data-testid').replace('bone-binding-row-', '') : null;
        })()`);
        expect(boundNodeId).toBeTruthy();

        const restBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            status: document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim(),
          };
        })()`);
        expect(restBox.status).toBe('Rest Pose');

        // 7. Pose the bone live via Inspector slider -> verify status becomes Live Preview & bound SVG node actually moves!
        await browser.evaluate(`(() => {
          const slider = document.querySelector('[data-testid="bone-pose-rotation-slider"]');
          const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          nativeSetter.call(slider, '55');
          slider.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Live Preview pose status',
        );

        const posedBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);

        const movedDelta =
          Math.abs(posedBox.x - restBox.x) +
          Math.abs(posedBox.y - restBox.y) +
          Math.abs(posedBox.w - restBox.w) +
          Math.abs(posedBox.h - restBox.h);
        expect(movedDelta).toBeGreaterThan(2);

        // 8. Reset Pose -> verify deterministic return to Rest Pose & exact rest coordinates
        await browser.evaluate(`document.querySelector('[data-testid="rig-reset-pose-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Rest Pose'`,
          'Reset back to Rest Pose',
        );

        const afterResetBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);
        expect(afterResetBox.x).toBeCloseTo(restBox.x, 1);
        expect(afterResetBox.y).toBeCloseTo(restBox.y, 1);
        expect(afterResetBox.w).toBeCloseTo(restBox.w, 1);
        expect(afterResetBox.h).toBeCloseTo(restBox.h, 1);

        // 9. Exit Rig Mode -> Tool Rack restores Design Mode cleanly & Bone Overlay hides
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'design'`,
          'Design Mode restored after exiting Rig Mode',
        );

        const restoredDesignState = await browser.evaluate(`(() => ({
          toolMode: document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode'),
          hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
          hasSwatchDock: Boolean(document.querySelector('[data-testid="tool-rail-swatch-dock"]')),
          hasBoneOverlay: Boolean(document.querySelector('[data-testid="canvas-bone-rig-overlay"]')),
          errors: window.__folioPhase2bErrors || [],
        }))()`);

        expect(restoredDesignState.toolMode).toBe('design');
        expect(restoredDesignState.hasRectTool).toBe(true);
        expect(restoredDesignState.hasSwatchDock).toBe(true);
        expect(restoredDesignState.hasBoneOverlay).toBe(false);
        expect(restoredDesignState.errors).toEqual([]);
      } finally {
        if (browser) await browser.close();
        await appServer.close();
      }
    },
    90000,
  );
});
