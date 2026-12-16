import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createInitialProject, createFrameNode } from '../src/core/document/factory.ts';
import { getActivePage } from '../src/core/document/project.ts';
import { buildHorizontalSceneTransitionClip } from '../src/engines/animation/scrollSceneTransitions.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';

const chromium = findChromium();
let server;
let baseUrl;
let browser;

async function startHtmlServer(content) {
  const instance = http.createServer((req, res) => {
    if ((req.url || '/').split('?')[0] !== '/') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(content);
  });
  await new Promise((resolve, reject) => {
    instance.once('error', reject);
    instance.listen(0, '127.0.0.1', resolve);
  });
  const address = instance.address();
  if (!address || typeof address === 'string') throw new Error('Scene transition fixture server did not expose a port.');
  return { instance, url: 'http://127.0.0.1:' + address.port + '/' };
}

function createSceneTransitionFixtureHtml(sceneTimingOptions) {
  const project = createInitialProject('Horizontal Scene Transition E2E');
  const page = getActivePage(project);
  const viewport = { ...createFrameNode(0, 800, 800, 600, { name: 'Pinned viewport' }), id: 'scene-viewport' };
  const rail = { ...createFrameNode(0, 0, 2400, 600, { name: 'Horizontal rail' }), id: 'scene-rail', parentId: viewport.id };
  const sceneA = { ...createFrameNode(0, 0, 800, 600, { name: 'Scene A' }), id: 'scene-a', parentId: rail.id };
  const sceneB = { ...createFrameNode(800, 0, 800, 600, { name: 'Scene B' }), id: 'scene-b', parentId: rail.id };
  const sceneC = { ...createFrameNode(1600, 0, 800, 600, { name: 'Scene C' }), id: 'scene-c', parentId: rail.id };
  page.document.nodes = [viewport, rail, sceneA, sceneB, sceneC];

  const clip = {
    id: 'scene-transition-e2e',
    name: 'Horizontal Scene Transition',
    pageId: page.id,
    durationMs: 1200,
    loop: false,
    autoplay: false,
    tracks: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const built = buildHorizontalSceneTransitionClip(clip, page.document.nodes, rail.id, sceneTimingOptions);
  if (!built.ok) throw new Error(built.reason);
  project.animations = [built.clip];
  const generated = buildLivePreviewHtml(project, { pageId: page.id });
  return generated.replace('</main>', '</main><div id="scene-transition-fixture-spacer" style="height:3600px;width:1px;pointer-events:none"></div>');
}

describe('FOLIO horizontal Scene Transition — Chromium E2E', () => {
  beforeAll(async () => {
    const fixture = await startHtmlServer(createSceneTransitionFixtureHtml());
    server = fixture.instance;
    baseUrl = fixture.url;
  });

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it(
    'keeps scene dwell sections still, travels between scenes, and releases after the last scene',
    async () => {
      const scheduledFixture = await startHtmlServer(createSceneTransitionFixtureHtml({
        travelPercent: 20,
        perScene: {
          'scene-a': { dwellPercent: 15 },
          'scene-b': { enterDurationPercent: 10, dwellPercent: 25 },
          'scene-c': { enterDurationPercent: 30, dwellPercent: 20, enterEasing: 'ease-out' },
        },
      }));
      let scheduledBrowser;
      try {
        scheduledBrowser = await launchChromiumSession(scheduledFixture.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-scroll-scene-journey-e2e-',
          matchUrlPrefix: scheduledFixture.url,
          waitForComplete: true,
          commandTimeoutMs: 15000,
          initialViewport: { width: 1280, height: 800 },
        });
        await delay(120);
        const geometry = await scheduledBrowser.evaluate(`(() => {
          const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
          const rail = document.querySelector('[data-folio-id="scene-rail"]');
          const rect = viewport.getBoundingClientRect();
          return { start: rect.top + window.scrollY, travel: rail.getBoundingClientRect().width - rect.width };
        })()`);
        expect(geometry.travel).toBeGreaterThan(1000);

        await scheduledBrowser.evaluate('document.documentElement.style.scrollBehavior = "auto"; document.body.style.scrollBehavior = "auto"; window.scrollTo({ top: 0, behavior: "instant" })');

        await scheduledBrowser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel * 0.1) + ', behavior: "instant" })');
        await delay(100);
        const firstDwell = await scheduledBrowser.evaluate(`(() => {
          const rail = document.querySelector('[data-folio-id="scene-rail"]');
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scene-transition-e2e-scene-rail')
          );
          return { x: new DOMMatrixReadOnly(getComputedStyle(rail).transform).m41, time: animation?.currentTime };
        })()`);
        expect(firstDwell.x).toBeCloseTo(0, 0);
        expect(Number(firstDwell.time)).toBeCloseTo(120, 0);

        await scheduledBrowser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel * 0.2) + ', behavior: "instant" })');
        await delay(100);
        const betweenScenes = await scheduledBrowser.evaluate(`(() => {
          const rail = document.querySelector('[data-folio-id="scene-rail"]');
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scene-transition-e2e-scene-rail')
          );
          return { x: new DOMMatrixReadOnly(getComputedStyle(rail).transform).m41, time: animation?.currentTime };
        })()`);
        expect(Number(betweenScenes.time)).toBeCloseTo(240, 0);
        expect(betweenScenes.x).toBeLessThan(-300);
        expect(betweenScenes.x).toBeGreaterThan(-500);

        await scheduledBrowser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel * 0.65) + ', behavior: "instant" })');
        await delay(120);
        const secondTransition = await scheduledBrowser.evaluate(`() => {
          const rail = document.querySelector('[data-folio-id="scene-rail"]');
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scene-transition-e2e-scene-rail')
          );
          return { x: new DOMMatrixReadOnly(getComputedStyle(rail).transform).m41, time: animation?.currentTime };
        }`);
        expect(Number(secondTransition.time)).toBeCloseTo(780, 0);
        expect(secondTransition.x).toBeLessThan(-1000);
        expect(secondTransition.x).toBeGreaterThan(-1600);

        await scheduledBrowser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel * 0.9) + ', behavior: "instant" })');
        await delay(120);
        const finalScene = await scheduledBrowser.evaluate(`() => {
          const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
          const rail = document.querySelector('[data-folio-id="scene-rail"]');
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scene-transition-e2e-scene-rail')
          );
          return {
            x: new DOMMatrixReadOnly(getComputedStyle(rail).transform).m41,
            time: animation?.currentTime,
            pinState: viewport.getAttribute('data-folio-pin-state'),
          };
        }`);
        expect(Number(finalScene.time)).toBeCloseTo(1080, 0);
        expect(finalScene.x).toBeCloseTo(-1600, 0);
        expect(finalScene.pinState).toBe('pinned');

        await scheduledBrowser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel + 100) + ', behavior: "instant" })');
        await delay(100);
        const released = await scheduledBrowser.evaluate(`(() => {
          const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
          return { position: getComputedStyle(viewport).position, state: viewport.getAttribute('data-folio-pin-state') };
        })()`);
        expect(released.position).toBe('absolute');
        expect(released.state).toBe('released');
        expect(scheduledBrowser.consoleErrors ?? []).toEqual([]);
        expect(scheduledBrowser.pageErrors ?? []).toEqual([]);
      } finally {
        await scheduledBrowser?.close();
        await new Promise((resolve) => scheduledFixture.instance.close(resolve));
      }
    },
    30_000,
  );

  it(
    'measures rendered rail travel, pins the viewport, scrubs horizontal motion, releases and reverses',
    async () => {
      browser = await launchChromiumSession(baseUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-scroll-scene-transition-e2e-',
        matchUrlPrefix: baseUrl,
        waitForComplete: true,
        commandTimeoutMs: 15000,
        initialViewport: { width: 1280, height: 800 },
      });

      await delay(120);
      const geometry = await browser.evaluate(`(() => {
        const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
        const rail = document.querySelector('[data-folio-id="scene-rail"]');
        const page = document.querySelector('main[data-folio-page]');
        const viewportRect = viewport.getBoundingClientRect();
        const railRect = rail.getBoundingClientRect();
        const pageRect = page.getBoundingClientRect();
        const offsetParent = viewport.offsetParent || page;
        const parentRect = offsetParent.getBoundingClientRect();
        return {
          start: viewportRect.top + window.scrollY,
          travel: railRect.width - viewportRect.width,
          baseTop: Number.parseFloat(getComputedStyle(viewport).top),
          pageScaleY: page.offsetHeight > 0 ? pageRect.height / page.offsetHeight : 1,
          parentScaleY: offsetParent.offsetHeight > 0 ? parentRect.height / offsetParent.offsetHeight : 1,
        };
      })()`);
      expect(geometry.travel).toBeGreaterThan(1000);
      expect(Number.isFinite(geometry.start)).toBe(true);

      await browser.evaluate('document.documentElement.style.scrollBehavior = "auto"; document.body.style.scrollBehavior = "auto"; window.scrollTo({ top: 0, behavior: "instant" })');
      await browser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel / 2) + ', behavior: "instant" })');
      await delay(120);

      const middle = await browser.evaluate(`(() => {
        const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
        const rail = document.querySelector('[data-folio-id="scene-rail"]');
        const animation = document.getAnimations().find((entry) =>
          typeof entry.animationName === 'string' &&
          entry.animationName.startsWith('folio-kf-scene-transition-e2e-scene-rail')
        );
        const matrix = new DOMMatrixReadOnly(getComputedStyle(rail).transform);
        return {
          scrollY: window.scrollY,
          pinPosition: getComputedStyle(viewport).position,
          pinTop: viewport.getBoundingClientRect().top,
          pinState: viewport.getAttribute('data-folio-pin-state'),
          animationTime: animation && animation.currentTime,
          railTranslateX: matrix.m41,
        };
      })()`);
      expect(middle.scrollY).toBeCloseTo(geometry.start + geometry.travel / 2, 0);
      expect(middle.pinPosition).toBe('fixed');
      expect(middle.pinTop).toBeCloseTo(0, 0);
      expect(middle.pinState).toBe('pinned');
      expect(Number(middle.animationTime)).toBeGreaterThan(500);
      expect(Number(middle.animationTime)).toBeLessThan(700);
      expect(middle.railTranslateX).toBeLessThan(-700);
      expect(middle.railTranslateX).toBeGreaterThan(-900);

      await browser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel + 100) + ', behavior: "instant" })');
      await delay(120);
      const released = await browser.evaluate(`(() => {
        const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
        return {
          position: getComputedStyle(viewport).position,
          top: Number.parseFloat(getComputedStyle(viewport).top),
          pinState: viewport.getAttribute('data-folio-pin-state'),
          pageMinHeight: Number.parseFloat(getComputedStyle(document.querySelector('main[data-folio-page]')).minHeight),
        };
      })()`);
      expect(released.position).toBe('absolute');
      expect(released.pinState).toBe('released');
      expect(released.top).toBeCloseTo(geometry.baseTop + geometry.travel / geometry.parentScaleY, 0);
      expect(released.pageMinHeight).toBeGreaterThan(geometry.travel / geometry.pageScaleY);

      await browser.evaluate('window.scrollTo({ top: ' + (geometry.start + geometry.travel / 2) + ', behavior: "instant" })');
      await delay(100);
      const reversePinned = await browser.evaluate(`(() => {
        const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
        return { position: getComputedStyle(viewport).position, state: viewport.getAttribute('data-folio-pin-state') };
      })()`);
      expect(reversePinned.position).toBe('fixed');
      expect(reversePinned.state).toBe('pinned');

      await browser.evaluate('window.scrollTo({ top: ' + Math.max(0, geometry.start - 100) + ', behavior: "instant" })');
      await delay(100);
      const before = await browser.evaluate(`(() => {
        const viewport = document.querySelector('[data-folio-id="scene-viewport"]');
        return { position: getComputedStyle(viewport).position, state: viewport.getAttribute('data-folio-pin-state') };
      })()`);
      expect(before.position).toBe('absolute');
      expect(before.state).toBe('before');
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    },
    30_000,
  );
});
