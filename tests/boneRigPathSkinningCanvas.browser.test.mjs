import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { resolve } from 'node:path';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const FIXTURE_PATH = '/tests/fixtures/boneRigPathSkinningCanvasHarness.html';

async function startViteFixtureServer() {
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

  const url = `http://127.0.0.1:${address.port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(`${url}${FIXTURE_PATH}`);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Vite is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  if (!ready) {
    await server.close();
    throw new Error('Path Skinning Canvas fixture did not become available through Vite.');
  }

  return { url, close: () => server.close() };
}

async function waitForCanvasFixture(browser) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const ready = await browser.evaluate(
        'Boolean(window.__FOLIO_PATH_SKINNING_CANVAS__ && document.querySelector(".artboard [data-node-id=\\\"character-path\\\"] path[fill]"))',
      );
      if (ready) return;
    } catch {
      // Ignore transient module/HMR navigation while Chromium loads the Vite fixture.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error('Timed out waiting for the real Canvas Path Skinning fixture to render.');
}

describe('Bone Rig Path Skinning — real Canvas SVG DOM (Chromium)', () => {
  let viteServer = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) {
      throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    }
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node WebSocket API is unavailable.');
    }

    viteServer = await startViteFixtureServer();
    browser = await launchChromiumSession(`${viteServer.url}${FIXTURE_PATH}`, {
      chromiumBin: chromium,
      profilePrefix: 'folio-path-skinning-canvas-',
      matchUrlPrefix: viteServer.url,
      waitForComplete: true,
      commandTimeoutMs: 20000,
      initialViewport: { width: 1440, height: 900 },
    });
    await waitForCanvasFixture(browser);
  }, 45_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await viteServer?.close();
    viteServer = null;
  });

  it(
    'renders a weighted two-bone character deformation into the actual Canvas SVG without mutating the .flop source geometry',
    async () => {
      if (!browser) throw new Error('Chromium fixture was not initialized.');

      const rest = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS__.getSnapshot()',
      );
      const posed = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS__.setPose(70)',
      );

      expect(rest.renderer).toBe('svg-dom');
      expect(posed.renderer).toBe('svg-dom');
      expect(rest.pathD).toContain('M ');
      expect(posed.pathD).toContain('M ');
      expect(posed.pathD).not.toBe(rest.pathD);
      expect(posed.fill).toBe('#E85D3C');
      expect(posed.rigValid).toBe(true);
      expect(posed.diagnostics).toEqual([]);
      expect(posed.changedPointCount).toBeGreaterThanOrEqual(3);
      expect(posed.forearmTip).not.toEqual(rest.forearmTip);
      expect(posed.sourceUnchanged).toBe(true);
      expect(rest.sourceUnchanged).toBe(true);
      expect(posed.bounds.width).toBeGreaterThan(0);
      expect(posed.bounds.height).toBeGreaterThan(0);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    },
    30_000,
  );
  it(
    'applies Morph before weighted bone deformation inside a rotated, non-uniformly scaled Frame and renders the result in Canvas',
    async () => {
      if (!browser) throw new Error('Chromium fixture was not initialized.');

      const rest = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS__.getSnapshot()',
      );
      const morphOnly = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS__.setPose(0, 500)',
      );
      const combined = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS__.setPose(70, 500)',
      );

      expect(rest.renderer).toBe('svg-dom');
      expect(morphOnly.pathD).not.toBe(rest.pathD);
      expect(combined.pathD).not.toBe(morphOnly.pathD);
      expect(combined.fill).toBe('#E85D3C');
      expect(combined.rigValid).toBe(true);
      expect(combined.diagnostics).toEqual([]);
      expect(combined.changedPointCount).toBeGreaterThanOrEqual(3);
      expect(combined.forearmTip).not.toEqual(morphOnly.forearmTip);
      expect(combined.parentId).toBe('character-frame');
      expect(combined.frameTransform.length).toBeGreaterThan(0);
      expect(combined.sourceUnchanged).toBe(true);
      expect(combined.bounds.width).toBeGreaterThan(0);
      expect(combined.bounds.height).toBeGreaterThan(0);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    },
    30_000,
  );

});
