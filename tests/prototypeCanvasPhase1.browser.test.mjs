import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { resolve } from 'node:path';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const browserIt = chromium && typeof WebSocket !== 'undefined' ? it : it.skip;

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
    throw new Error('Vite did not expose an HTTP server address.');
  }
  return { url: 'http://127.0.0.1:' + address.port + '/', close: () => server.close() };
}

async function waitFor(browser, expression, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await browser.evaluate('Boolean(' + expression + ')')) return;
    } catch (error) {
      if (!/Execution context was destroyed|Inspected target navigated or closed|Cannot find context with specified id|No frame with given id/i.test(String(error))) {
        throw new Error('Browser wait failed (' + description + '): ' + String(error));
      }
    }
    await delay(60);
  }
  throw new Error('Timed out waiting for ' + description);
}

describe('Prototype Canvas Phase 1 render gate and state freeze (Chromium)', () => {
  browserIt('lazy-loads, unmounts, restores scoped memory and freezes a selected state in Edit Mode', async () => {
    const vite = await startViteApp();
    let browser;
    try {
      browser = await launchChromiumSession(vite.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-prototype-phase1-',
        matchUrlPrefix: vite.url,
        waitForComplete: true,
        commandTimeoutMs: 30000,
      });

      await waitFor(
        browser,
        'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
        'FOLIO App hydration',
        45000,
      );

      const initial = await browser.evaluate(
        '({toggle:!!document.querySelector("[data-testid=prototype-canvas-toggle]"),' +
        'mode:!!document.querySelector("[data-testid=main-prototype-edit-mode]"),' +
        'interact:!!document.querySelector("[data-testid=main-prototype-interact-mode]"),' +
        'panel:!!document.querySelector("[data-testid=prototype-canvas-panel]")})',
      );
      expect(initial).toEqual({ toggle: true, mode: true, interact: true, panel: false });

      const chunksBefore = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>name.includes("PrototypeCanvasWorkspace"))',
      );
      expect(chunksBefore).toEqual([]);

      await browser.click('[data-testid="prototype-canvas-toggle"]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-canvas-panel]")', 'Prototype Canvas mount');
      const chunksAfter = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>name.includes("PrototypeCanvasWorkspace"))',
      );
      expect(chunksAfter.length).toBeGreaterThan(0);

      await browser.click('.prototype-canvas-toolbar button');
      await waitFor(browser, 'document.querySelectorAll("[data-testid=prototype-state-card]").length === 1', 'first state creation');
      await browser.click('.prototype-canvas-toolbar button');
      await waitFor(browser, 'document.querySelectorAll("[data-testid=prototype-state-card]").length === 2', 'second state creation');
      await waitFor(browser, 'JSON.parse(localStorage.getItem("folio.prototype-canvas.editor-memory.v1") || "{}")[document.querySelector(".prototype-canvas-panel small").textContent]?.editPreviewStateId', 'scoped state preview memory');

      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(browser, 'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"', 'Interact Mode');
      await browser.click('[data-testid="main-prototype-edit-mode"]');
      await waitFor(browser, 'document.querySelector("[data-testid=main-prototype-edit-mode]")?.getAttribute("aria-pressed") === "true"', 'return to Edit Mode');
      await waitFor(browser, 'document.querySelector("[data-testid=main-editing-state]")?.textContent.includes("State 2")', 'frozen selected state');
      const initialMarkers = await browser.evaluate(
        'Array.from(document.querySelectorAll(".prototype-state-card em")).map((node)=>node.textContent)',
      );
      expect(initialMarkers).toEqual(['Initial']);

      await browser.click('[data-testid="main-reset-prototype-state"]');
      await waitFor(browser, '!document.querySelector("[data-testid=main-editing-state]")', 'reset to initial preview');
      const initialAfterReset = await browser.evaluate(
        'document.querySelector(".prototype-canvas-panel small")?.textContent',
      );
      expect(initialAfterReset).toMatch(/^(page|component):/);

      await browser.click('[data-testid="prototype-canvas-toggle"]');
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-canvas-panel]")', 'Prototype Canvas unmount on hide');
      const hiddenState = await browser.evaluate(
        '({panel:!!document.querySelector("[data-testid=prototype-canvas-panel]"),cards:document.querySelectorAll("[data-testid=prototype-state-card]").length,' +
        'toggle:document.querySelector("[data-testid=prototype-canvas-toggle]")?.getAttribute("aria-pressed")})',
      );
      expect(hiddenState).toEqual({ panel: false, cards: 0, toggle: 'false' });

      await browser.click('[data-testid="prototype-canvas-toggle"]');
      await waitFor(browser, 'document.querySelectorAll("[data-testid=prototype-state-card]").length === 2', 'scoped card memory restore');
      const memoryAfterRemount = await browser.evaluate(
        'JSON.parse(localStorage.getItem("folio.prototype-canvas.v1:" + document.querySelector(".prototype-canvas-panel small").textContent) || "{}")',
      );
      expect(memoryAfterRemount.selectedStateId).toBeTruthy();
    } finally {
      await browser?.close();
      await vite.close();
    }
  }, 180000);
});
