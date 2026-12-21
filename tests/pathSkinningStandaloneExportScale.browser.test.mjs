import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createInitialProject } from '../src/core/document/factory.ts';
import { getActivePage } from '../src/core/document/project.ts';
import {
  createAnimationClip,
  recordRigPoseSnapshotInClip,
} from '../src/engines/animation/index.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';
import { createPathSkinningBenchmarkScene } from '../scripts/pathSkinningBenchmark.ts';

const chromium = findChromium();
const PATH_COUNT = 48;
const ANCHORS_PER_PATH = 512;
const WARMUP_SAMPLES = 5;
const MEASURED_SAMPLES = 24;

function buildPathSkinningExportScaleHtml() {
  const baseProject = createInitialProject('FOLIO Browser Path Skinning Scale');
  const page = getActivePage(baseProject);
  const scene = createPathSkinningBenchmarkScene(
    PATH_COUNT,
    ANCHORS_PER_PATH,
    'Standalone Export Scale',
  );
  const rig = scene.document.rigs?.[0];
  if (!rig) throw new Error('Path Skinning benchmark scene did not produce a rig.');

  let clip = createAnimationClip({
    id: 'browser-path-skinning-scale-clip',
    pageId: page.id,
    name: 'Browser Path Skinning Scale',
    durationMs: 1000,
    autoplay: false,
    loop: false,
  });
  clip = recordRigPoseSnapshotInClip(clip, rig, 0, {});
  clip = recordRigPoseSnapshotInClip(
    clip,
    rig,
    500,
    {
      [rig.id]: {
        [scene.rootBoneId]: { rotationDeg: 14 },
        [scene.childBoneId]: { rotationDeg: 68, stretch: 1.04 },
      },
    },
    { easing: 'linear' },
  );

  const project = {
    ...baseProject,
    animations: [clip],
    pages: baseProject.pages.map((entry) =>
      entry.id === page.id
        ? { ...entry, document: scene.document }
        : entry,
    ),
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

async function startFixtureServer(html) {
  const server = http.createServer((req, res) => {
    if ((req.url || '/').split('?')[0] !== '/path-skinning-scale.html') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', resolveListen);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Path Skinning export fixture did not expose an HTTP port.');
  }
  return {
    url: 'http://127.0.0.1:' + address.port + '/path-skinning-scale.html',
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

async function waitForRuntime(browser) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const ready = await browser.evaluate(`Boolean(
        window.__FOLIO_BONE_RIG__ &&
        window.__FOLIO_BONE_RIG__.getActiveScopeCount() === 1 &&
        document.querySelectorAll('[data-folio-path-skin-main]').length === ${PATH_COUNT}
      )`);
      if (ready) return;
    } catch {
      // Ignore transient navigation and script initialization errors.
    }
    await delay(100);
  }

  const debug = await browser.evaluate(`() => ({
    readyState: document.readyState,
    hasRuntime: Boolean(window.__FOLIO_BONE_RIG__),
    scopeCount: window.__FOLIO_BONE_RIG__?.getActiveScopeCount?.() ?? 0,
    skinPathCount: document.querySelectorAll('[data-folio-path-skin-main]').length,
    pathNodeCount: document.querySelectorAll('[data-folio-id^="skin-path-"]').length,
  })()`);
  throw new Error('Timed out waiting for the exported Path Skin runtime: ' + JSON.stringify(debug));
}

describe('Bone Rig Path Skinning — standalone browser export performance (Chromium)', () => {
  let fixtureServer = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) {
      throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    }
    if (typeof WebSocket === 'undefined') {
      throw new Error('Node WebSocket API is unavailable.');
    }

    fixtureServer = await startFixtureServer(buildPathSkinningExportScaleHtml());
    browser = await launchChromiumSession(fixtureServer.url, {
      chromiumBin: chromium,
      profilePrefix: 'folio-path-skinning-export-scale-',
      matchUrlPrefix: 'http://127.0.0.1:',
      waitForComplete: true,
      commandTimeoutMs: 30000,
      initialViewport: { width: 1600, height: 1200 },
    });
    await waitForRuntime(browser);
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await fixtureServer?.close();
    fixtureServer = null;
  });

  it(
    'measures the generated HTML path-skinning runtime with 48 paths and 24,576 anchors',
    async () => {
      if (!browser) throw new Error('Chromium fixture was not initialized.');

      await browser.send('HeapProfiler.enable');
      const warmup = await browser.evaluate(`(() => {
        const paths = Array.from(document.querySelectorAll('[data-folio-path-skin-main]'));
        const before = paths[0]?.getAttribute('d') || '';
        const runtime = window.__FOLIO_BONE_RIG__;
        for (let i = 0; i < ${WARMUP_SAMPLES}; i++) runtime.setTime(420 + i * 11);
        return { changed: (paths[0]?.getAttribute('d') || '') !== before };
      })()`);
      await browser.send('HeapProfiler.collectGarbage');
      const measured = await browser.evaluate(`(() => {
        const paths = Array.from(document.querySelectorAll('[data-folio-path-skin-main]'));
        const before = paths.map((path) => path.getAttribute('d') || '');
        const runtime = window.__FOLIO_BONE_RIG__;
        const timings = [];
        const page = document.querySelector('main[data-folio-page]');
        if (!page) throw new Error('Path Skinning export page root was not found.');
        const originalGetBoundingClientRect = page.getBoundingClientRect.bind(page);
        let pageRectReadCount = 0;
        page.getBoundingClientRect = () => {
          pageRectReadCount += 1;
          return originalGetBoundingClientRect();
        };


        const originalQuerySelectorAll = Element.prototype.querySelectorAll;
        const selectorReads = { main: 0, contour: 0 };
        Element.prototype.querySelectorAll = function(selector) {
          if (selector === '[data-folio-path-skin-main]') selectorReads.main += 1;
          if (selector === '[data-folio-path-skin-contour]') selectorReads.contour += 1;
          return originalQuerySelectorAll.call(this, selector);
        };

        pageRectReadCount = 0;
        const memoryBefore = performance.memory?.usedJSHeapSize ?? null;

        for (let i = 0; i < ${MEASURED_SAMPLES}; i++) {
          const started = performance.now();
          runtime.setTime(500 + i * 13);
          timings.push(performance.now() - started);
        }

        Element.prototype.querySelectorAll = originalQuerySelectorAll;
        const after = paths.map((path) => path.getAttribute('d') || '');
        const sorted = [...timings].sort((a, b) => a - b);
        const average = timings.reduce((sum, value) => sum + value, 0) / timings.length;
        const p50 = sorted[Math.floor(sorted.length * 0.5)];
        const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
        const memoryAfter = performance.memory?.usedJSHeapSize ?? null;

        return {
          pathCount: paths.length,
          totalAnchors: paths.length * ${ANCHORS_PER_PATH},
          changedPathCount: after.filter((value, index) => value !== before[index]).length,
          warmupChangedFirstPath: true,
          sampleCount: timings.length,
          averageMs: average,
          p50Ms: p50,
          p95Ms: p95,
          maxMs: sorted[sorted.length - 1],
          memoryBefore,
          memoryAfter,
          memoryDelta: memoryBefore === null || memoryAfter === null ? null : memoryAfter - memoryBefore,
          pageRectReadCount,
          mainSelectorReads: selectorReads.main,
          contourSelectorReads: selectorReads.contour,
          scopeCount: runtime.getActiveScopeCount(),
        };
      })()`);
      await browser.send('HeapProfiler.collectGarbage');
      const memoryAfterGc = await browser.evaluate('performance.memory?.usedJSHeapSize ?? null');
      const result = {
        ...measured,
        warmupChangedFirstPath: warmup.changed,
        memoryAfterGc,
        retainedMemoryDelta: measured.memoryBefore === null || memoryAfterGc === null
          ? null
          : memoryAfterGc - measured.memoryBefore,
      };

      console.log(
        '[PathSkinningStandaloneExport] paths=' + result.pathCount +
        ' anchors=' + result.totalAnchors +
        ' samples=' + result.sampleCount +
        ' avgMs=' + result.averageMs.toFixed(3) +
        ' p50Ms=' + result.p50Ms.toFixed(3) +
        ' p95Ms=' + result.p95Ms.toFixed(3) +
        ' maxMs=' + result.maxMs.toFixed(3) +
        ' rawHeapDelta=' + (result.memoryDelta === null ? 'unavailable' : result.memoryDelta) +
        ' retainedHeapDelta=' + (result.retainedMemoryDelta === null ? 'unavailable' : result.retainedMemoryDelta) +
        ' pageRectReads=' + result.pageRectReadCount,
      );

      expect(result.pathCount).toBe(PATH_COUNT);
      expect(result.totalAnchors).toBe(PATH_COUNT * ANCHORS_PER_PATH);
      expect(result.changedPathCount).toBe(PATH_COUNT);
      expect(result.warmupChangedFirstPath).toBe(true);
      expect(result.scopeCount).toBe(1);
      expect(result.sampleCount).toBe(MEASURED_SAMPLES);
      expect(result.pageRectReadCount).toBe(MEASURED_SAMPLES);
      expect(result.mainSelectorReads).toBeLessThanOrEqual(PATH_COUNT);
      expect(result.contourSelectorReads).toBeLessThanOrEqual(PATH_COUNT);
      expect([result.averageMs, result.p50Ms, result.p95Ms, result.maxMs]
        .every((value) => Number.isFinite(value) && value > 0)).toBe(true);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    },
    90_000,
  );
});
