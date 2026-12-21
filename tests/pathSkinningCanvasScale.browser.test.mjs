import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { resolve } from 'node:path';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const FIXTURE_PATH = '/tests/fixtures/pathSkinningCanvasScaleHarness.html';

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
    throw new Error('Path Skinning Canvas scale fixture did not become available through Vite.');
  }

  return { url, close: () => server.close() };
}

async function waitForCanvasFixture(browser) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const ready = await browser.evaluate(
        'Boolean(window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__ && document.querySelector(".artboard [data-node-id=\'skin-path-47\'] path"))'
      );
      if (ready) return;
    } catch {
      // Ignore transient Vite navigation/module startup errors.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  let debugState = 'unavailable';
  try {
    debugState = await browser.evaluate(`(() => JSON.stringify({
      harnessReady: Boolean(window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__),
      artboardCount: document.querySelectorAll('.artboard').length,
      skinNodeCount: document.querySelectorAll('.artboard [data-node-id^="skin-path-"]').length,
      skinPathCount: document.querySelectorAll('.artboard [data-node-id^="skin-path-"] path').length,
      firstNode: Boolean(document.querySelector('.artboard [data-node-id="skin-path-0"]')),
      lastNode: Boolean(document.querySelector('.artboard [data-node-id="skin-path-47"]')),
    }))()`);
  } catch (error) {
    debugState = String(error);
  }
  throw new Error(
    'Timed out waiting for all skinned PathNodes to render in the production Canvas.' +
    ' DOM=' + debugState +
    ' consoleErrors=' + JSON.stringify(browser.consoleErrors ?? []) +
    ' pageErrors=' + JSON.stringify(browser.pageErrors ?? []),
  );
}

describe('Bone Rig Path Skinning — production Canvas scale (Chromium)', () => {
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
    browser = await launchChromiumSession(viteServer.url + FIXTURE_PATH, {
      chromiumBin: chromium,
      profilePrefix: 'folio-path-skinning-canvas-scale-',
      matchUrlPrefix: viteServer.url,
      waitForComplete: true,
      commandTimeoutMs: 30000,
      initialViewport: { width: 1920, height: 1200 },
    });
    await waitForCanvasFixture(browser);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await viteServer?.close();
    viteServer = null;
  });

  it(
    'deforms and renders 48 weighted PathNodes / 24,576 anchors in the real SVG DOM Canvas',
    async () => {
      if (!browser) throw new Error('Chromium fixture was not initialized.');

      const rest = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__.getSnapshot()',
      );
      const posed = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__.setPose(13)',
      );

      expect(rest.pathCount).toBe(48);
      expect(rest.renderedPathCount).toBe(48);
      expect(rest.mainGeometryPathCount).toBe(48);
      expect(posed.mainGeometryPathCount).toBe(48);
      expect(rest.frameClippedPathCount).toBe(48);
      expect(posed.frameClippedPathCount).toBe(48);
      expect(rest.totalAnchors).toBe(24_576);
      expect(posed.renderedPathCount).toBe(48);
      expect(posed.changedAnchorCount).toBeGreaterThan(12_000);
      expect(posed.firstPathD).not.toBe(rest.firstPathD);
      expect(posed.lastPathD).not.toBe(rest.lastPathD);
      expect(posed.firstPathFill).toBe('#E85D3C');
      expect(posed.bounds.width).toBeGreaterThan(0);
      expect(posed.bounds.height).toBeGreaterThan(0);
      expect(posed.rigValid).toBe(true);
      expect(posed.diagnostics).toEqual([]);
      expect(posed.sourceUnchanged).toBe(true);
      expect(rest.sourceUnchanged).toBe(true);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);

      // Collect enough in-browser samples to reduce noise from a single
      // unusually busy frame on shared CI runners.
      const evaluationSamples = [];
      const renderSamples = [];
      const totalSamples = [];
      for (let frame = 14; frame < 44; frame += 1) {
        const sample = await browser.evaluate(
          'window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__.setPose(' + frame + ')',
        );
        evaluationSamples.push(sample.evaluationMs);
        renderSamples.push(sample.renderMs);
        totalSamples.push(sample.renderEvaluationMs);
      }
      const summarize = (values) => {
        const sorted = [...values].sort((a, b) => a - b);
        return {
          average: values.reduce((sum, value) => sum + value, 0) / values.length,
          p50: sorted[Math.floor(sorted.length / 2)],
          p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        };
      };
      const evaluation = summarize(evaluationSamples);
      const render = summarize(renderSamples);
      const total = summarize(totalSamples);
      const domProfile = await browser.evaluate(`(() => {
        const queryCounts = { wrappers: 0, mainPaths: 0, hitPaths: 0 };
        const originalQuerySelectorAll = Element.prototype.querySelectorAll;
        const originalSetAttribute = Element.prototype.setAttribute;
        const pathDWriteSamples = [];
        const pathDWriteCalls = [];
        let currentPathDWriteMs = 0;
        let currentPathDWriteCalls = 0;

        Element.prototype.querySelectorAll = function(selector) {
          if (selector === '[data-node-id]') queryCounts.wrappers++;
          else if (selector === '[data-folio-path-main-geometry="true"]') queryCounts.mainPaths++;
          else if (selector === '[data-folio-path-hit-geometry="true"]') queryCounts.hitPaths++;
          return originalQuerySelectorAll.call(this, selector);
        };
        Element.prototype.setAttribute = function(name, value) {
          if (name === 'd' && this instanceof SVGPathElement) {
            const started = performance.now();
            try {
              return originalSetAttribute.call(this, name, value);
            } finally {
              currentPathDWriteMs += performance.now() - started;
              currentPathDWriteCalls++;
            }
          }
          return originalSetAttribute.call(this, name, value);
        };

        try {
          for (let frame = 44; frame < 56; frame++) {
            currentPathDWriteMs = 0;
            currentPathDWriteCalls = 0;
            window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__.setPose(frame);
            pathDWriteSamples.push(currentPathDWriteMs);
            pathDWriteCalls.push(currentPathDWriteCalls);
          }
        } finally {
          Element.prototype.querySelectorAll = originalQuerySelectorAll;
          Element.prototype.setAttribute = originalSetAttribute;
        }

        const summarize = (values) => {
          const sorted = [...values].sort((a, b) => a - b);
          return {
            average: values.reduce((sum, value) => sum + value, 0) / values.length,
            p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
          };
        };
        const writes = summarize(pathDWriteSamples);
        return {
          queryCounts,
          pathDWriteAvgMs: writes.average,
          pathDWriteP95Ms: writes.p95,
          pathDWriteAvgCalls: pathDWriteCalls.reduce((sum, value) => sum + value, 0) / pathDWriteCalls.length,
        };
      })()`);
      const domQueryCounts = domProfile.queryCounts;
      console.log(
        '[PathSkinningCanvasDomQueries] frames=12 wrappers=' + domQueryCounts.wrappers +
        ' mainPaths=' + domQueryCounts.mainPaths +
        ' hitPaths=' + domQueryCounts.hitPaths +
        ' pathDWriteAvgMs=' + domProfile.pathDWriteAvgMs.toFixed(3) +
        ' pathDWriteP95Ms=' + domProfile.pathDWriteP95Ms.toFixed(3) +
        ' pathDWriteAvgCalls=' + domProfile.pathDWriteAvgCalls.toFixed(1),
      );
      expect(domQueryCounts.wrappers).toBe(0);
      expect(domQueryCounts.mainPaths).toBe(0);
      expect(domQueryCounts.hitPaths).toBe(0);
      expect([
        domProfile.pathDWriteAvgMs,
        domProfile.pathDWriteP95Ms,
        domProfile.pathDWriteAvgCalls,
      ].every((value) => Number.isFinite(value) && value > 0)).toBe(true);
      console.log(
        '[PathSkinningCanvasScale] paths=48 anchors=24576 samples=' +
        totalSamples.length +
        ' evaluationAvgMs=' + evaluation.average.toFixed(3) +
        ' evaluationP95Ms=' + evaluation.p95.toFixed(3) +
        ' renderAvgMs=' + render.average.toFixed(3) +
        ' renderP95Ms=' + render.p95.toFixed(3) +
        ' totalAvgMs=' + total.average.toFixed(3) +
        ' totalP95Ms=' + total.p95.toFixed(3),
      );
      expect([...evaluationSamples, ...renderSamples, ...totalSamples]
        .every((value) => Number.isFinite(value) && value > 0)).toBe(true);

      const serializer = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__.benchmarkSerializer()',
      );
      console.log(
        '[PathSerializationAB] paths=48 anchors=24576 samples=12' +
        ' transientAvgMs=' + serializer.transientAvgMs.toFixed(3) +
        ' transientP95Ms=' + serializer.transientP95Ms.toFixed(3) +
        ' reusableAvgMs=' + serializer.reusableAvgMs.toFixed(3) +
        ' reusableP95Ms=' + serializer.reusableP95Ms.toFixed(3) +
        ' checksum=' + serializer.transientChecksum +
        ' outputLength=' + serializer.transientOutputLength,
      );
      expect(serializer.transientChecksum).toBe(serializer.reusableChecksum);
      expect(serializer.transientOutputLength).toBe(serializer.reusableOutputLength);
      expect(serializer.firstOutputMatches).toBe(true);
      expect(serializer.lastOutputMatches).toBe(true);
      expect([
        serializer.transientAvgMs,
        serializer.transientP95Ms,
        serializer.reusableAvgMs,
        serializer.reusableP95Ms,
      ].every((value) => Number.isFinite(value) && value > 0)).toBe(true);

      const compactSerializer = await browser.evaluate(
        'window.__FOLIO_PATH_SKINNING_CANVAS_SCALE__.benchmarkCompactSerializer()',
      );
      console.log(
        '[PathSkinningCompactSerialization] paths=48 anchors=24576 samples=12' +
        ' legacyAvgMs=' + compactSerializer.legacyAvgMs.toFixed(3) +
        ' legacyP95Ms=' + compactSerializer.legacyP95Ms.toFixed(3) +
        ' compactAvgMs=' + compactSerializer.compactAvgMs.toFixed(3) +
        ' compactP95Ms=' + compactSerializer.compactP95Ms.toFixed(3) +
        ' legacyOutputLength=' + compactSerializer.legacyOutputLength +
        ' compactOutputLength=' + compactSerializer.compactOutputLength +
        ' geometryMatches=' + compactSerializer.geometryMatches,
      );
      expect(compactSerializer.geometryMatches).toBe(true);
      expect(compactSerializer.compactOutputLength).toBeLessThan(compactSerializer.legacyOutputLength);
      expect([
        compactSerializer.legacyAvgMs,
        compactSerializer.legacyP95Ms,
        compactSerializer.compactAvgMs,
        compactSerializer.compactP95Ms,
      ].every((value) => Number.isFinite(value) && value > 0)).toBe(true);
    },
    45_000,
  );
});
