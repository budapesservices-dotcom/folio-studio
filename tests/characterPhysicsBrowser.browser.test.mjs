import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { resolve } from 'node:path';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const FIXTURE_PATH = '/tests/fixtures/characterPhysicsBrowserHarness.html';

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
  const url = 'http://127.0.0.1:' + address.port;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(url + FIXTURE_PATH);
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
    throw new Error('Character Physics browser fixture did not become available.');
  }
  return { url, close: () => server.close() };
}

async function waitForFixture(browser) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const ready = await browser.evaluate(
        'Boolean(window.__FOLIO_CHARACTER_PHYSICS_BROWSER__ && document.querySelector("#character[data-character]"))',
      );
      if (ready) return;
    } catch {
      // Ignore Vite module loading until the harness is ready.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(
    'Timed out waiting for the browser Character Physics harness. ' +
    'consoleErrors=' + JSON.stringify(browser.consoleErrors ?? []) +
    ' pageErrors=' + JSON.stringify(browser.pageErrors ?? []),
  );
}

describe('Character Physics — real browser input and SVG rendering (Chromium)', () => {
  let viteServer = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');
    viteServer = await startViteFixtureServer();
    browser = await launchChromiumSession(viteServer.url + FIXTURE_PATH, {
      chromiumBin: chromium,
      profilePrefix: 'folio-character-physics-browser-',
      matchUrlPrefix: viteServer.url,
      waitForComplete: true,
      commandTimeoutMs: 20000,
      initialViewport: { width: 960, height: 540 },
    });
    await waitForFixture(browser);
  }, 45_000);

  afterAll(async () => {
    await browser?.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__?.dispose()').catch(() => undefined);
    await browser?.close();
    browser = null;
    await viteServer?.close();
    viteServer = null;
  });

  it('detects the floor, consumes keyboard movement/jump, and renders the simulated character into SVG', async () => {
    if (!browser) throw new Error('Chromium fixture was not initialized.');
    const initial = await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.getSnapshot()');
    expect(initial.grounded).toBe(false);
    expect(initial.fill).toBe('rgb(232, 93, 60)');
    expect(initial.visibleWidth).toBeGreaterThan(0);
    expect(initial.visibleHeight).toBeGreaterThan(0);

    let landed = initial;
    for (let frame = 0; frame < 30; frame += 1) {
      landed = await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.step()');
      if (landed.grounded) break;
    }
    expect(landed.grounded).toBe(true);
    expect(landed.y).toBeCloseTo(80, 5);
    expect(landed.transform).toContain('translate(');

    await browser.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }))');
    let moved = landed;
    for (let frame = 0; frame < 6; frame += 1) {
      moved = await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.step()');
    }
    expect(moved.x).toBeGreaterThan(landed.x);
    expect(moved.velocityX).toBeGreaterThan(0);
    expect(moved.transform).not.toBe(landed.transform);

    await browser.evaluate('window.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }))');
    await browser.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }))');
    const jumped = await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.step()');
    expect(jumped.jumped).toBe(true);
    expect(jumped.grounded).toBe(false);
    expect(jumped.y).toBeLessThan(80);
    expect(jumped.transform).not.toBe(moved.transform);
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 30_000);

  it('samples a connected gamepad each frame and applies analog movement to the SVG character', async () => {
    if (!browser) throw new Error('Chromium fixture was not initialized.');
    await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.setGamepads([{ id: "test-pad", axes: [-1, 0], buttons: [] }])');
    const first = await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.step()');
    const second = await browser.evaluate('window.__FOLIO_CHARACTER_PHYSICS_BROWSER__.step()');
    expect(first.gamepadCount).toBe(1);
    expect(second.gamepadCount).toBe(1);
    expect(second.velocityX).toBeLessThan(first.velocityX);
    expect(second.transform).not.toBe(first.transform);
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 20_000);
});
