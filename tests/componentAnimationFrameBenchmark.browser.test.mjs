import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const FIXTURE_PATH = '/tests/fixtures/componentAnimationFrameBenchmark.html';

async function startFixtureServer() {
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
    throw new Error('Component animation benchmark Vite server did not expose a port.');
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
    throw new Error('Component animation benchmark fixture did not become available.');
  }
  return { url, close: () => server.close() };
}

async function waitForSamples(browser, minimumFrames = 75) {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    const report = await browser.evaluate(
      'window.__FOLIO_COMPONENT_ANIMATION_BENCH__?.getReport?.() ?? null',
    );
    if (report && report.frameCount >= minimumFrames) return report;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  const report = await browser.evaluate(
    'window.__FOLIO_COMPONENT_ANIMATION_BENCH__?.getReport?.() ?? null',
  );
  throw new Error('Component animation benchmark timed out: ' + JSON.stringify(report));
}

describe('Animation Canvas — imperative Component Instance frame benchmark (Chromium)', () => {
  let server = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');
    server = await startFixtureServer();
    browser = await launchChromiumSession(server.url + FIXTURE_PATH, {
      chromiumBin: chromium,
      profilePrefix: 'folio-component-animation-frame-benchmark-',
      matchUrlPrefix: server.url,
      waitForComplete: true,
      commandTimeoutMs: 30000,
      initialViewport: { width: 1920, height: 1200 },
    });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const ready = await browser.evaluate(
        'Boolean(window.__FOLIO_COMPONENT_ANIMATION_BENCH__?.isReady?.())',
      );
      if (ready) return;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
    }
    throw new Error('Component animation benchmark fixture did not initialize.');
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await server?.close();
    server = null;
  });

  it('measures frame cost and Preact render count at 1, 8, and 32 Component Instances', async () => {
    if (!browser) throw new Error('Chromium benchmark was not initialized.');
    const results = [];

    for (const instanceCount of [1, 8, 32]) {
      await browser.evaluate(
        'window.__FOLIO_COMPONENT_ANIMATION_BENCH__.startScenario(' + instanceCount + ')',
      );
      const report = await waitForSamples(browser, 75);
      const stopped = await browser.evaluate(
        'window.__FOLIO_COMPONENT_ANIMATION_BENCH__.stopScenario()',
      );
      results.push(report);
      console.log(
        '[ComponentAnimationFrameBenchmark]' +
        ' instances=' + report.instanceCount +
        ' frames=' + report.frameCount +
        ' fps=' + report.effectiveFps.toFixed(1) +
        ' patchAvgMs=' + report.patchAvgMs.toFixed(3) +
        ' patchP95Ms=' + report.patchP95Ms.toFixed(3) +
        ' patchMaxMs=' + report.patchMaxMs.toFixed(3) +
        ' frameIntervalAvgMs=' + report.frameIntervalAvgMs.toFixed(2) +
        ' frameIntervalP95Ms=' + report.frameIntervalP95Ms.toFixed(2) +
        ' preactRenders=' + report.renderCount +
        ' changedTargetsAvg=' + report.changedTargetAvg.toFixed(1),
      );
      expect(report.frameCount).toBeGreaterThanOrEqual(75);
      expect(report.renderCount).toBeLessThanOrEqual(2);
      expect(report.renderCount / report.frameCount).toBeLessThan(0.03);
      expect(report.changedTargetAvg).toBe(report.expectedTargetCount);
      expect(Number.isFinite(report.patchAvgMs)).toBe(true);
      expect(Number.isFinite(report.patchP95Ms)).toBe(true);
      expect(report.lastAnimationTimeMs).toBeGreaterThan(0);
      expect(stopped?.instanceCount).toBe(instanceCount);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    }

    expect(results.map((result) => result.instanceCount)).toEqual([1, 8, 32]);
    expect(results.every((result) => result.renderCount <= 2)).toBe(true);
    expect(results.every((result) => result.frameCount >= 75)).toBe(true);
  }, 30_000);
});
