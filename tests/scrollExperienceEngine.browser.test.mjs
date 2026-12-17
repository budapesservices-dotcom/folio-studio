import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createInitialProject, createFrameNode, createRectNode } from '../src/core/document/factory.ts';
import { getActivePage } from '../src/core/document/project.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';

const chromium = findChromium();
let server;
let baseUrl;
let browser;
let html;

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
  if (!address || typeof address === 'string') throw new Error('Scroll fixture server did not expose a port.');
  return { instance, url: `http://127.0.0.1:${address.port}/` };
}

function createScrollFixtureHtml() {
  const project = createInitialProject('Scroll Driver Browser E2E');
  const page = getActivePage(project);
  const section = { ...createFrameNode(0, 800, 900, 600, { name: 'Pinned scene', isSection: true }), id: 'scroll-section' };
  const target = { ...createRectNode(), id: 'scroll-target', x: 100, y: 900, width: 180, height: 120 };
  const tail = { ...createRectNode(), id: 'scroll-tail', x: 0, y: 1800, width: 10, height: 100 };
  page.document.nodes = [section, target, tail];
  project.animations = [{
    id: 'scroll-e2e',
    name: 'Scroll E2E',
    pageId: page.id,
    durationMs: 1000,
    loop: false,
    autoplay: false,
    scrollTrigger: {
      enabled: true,
      axis: 'vertical',
      triggerNodeId: 'scroll-section',
      start: { triggerEdge: 'start', viewportEdge: 'start' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
      pin: { enabled: true, targetNodeId: 'scroll-section', topPx: 0, releaseSpacing: true },
    },
    tracks: [{
      id: 'scroll-e2e-track',
      targetNodeId: 'scroll-target',
      property: 'x',
      keyframes: [
        { id: 'scroll-e2e-kf-0', timeMs: 0, value: 120, easing: 'linear' },
        { id: 'scroll-e2e-kf-1', timeMs: 1000, value: 0, easing: 'linear' },
      ],
    }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }];
  const generated = buildLivePreviewHtml(project, { pageId: page.id });
  // Keep a real root scroll range in the exported fixture even when page content is viewport-sized.
  return generated.replace('</main>', '</main><div id="scroll-fixture-spacer" style="height:3200px;width:1px;pointer-events:none"></div>');
}


function createElementPinFixtureHtml() {
  const project = createInitialProject('Scroll Individual Element Pin E2E');
  const page = getActivePage(project);
  const section = {
    ...createFrameNode(0, 800, 900, 600, { name: 'Story section', isSection: true }),
    id: 'element-pin-section',
  };
  const target = {
    ...createRectNode(),
    id: 'element-pin-target',
    parentId: section.id,
    x: 120,
    y: 140,
    width: 180,
    height: 120,
  };
  const tail = {
    ...createRectNode(),
    id: 'element-pin-tail',
    x: 0,
    y: 1800,
    width: 10,
    height: 100,
  };
  page.document.nodes = [section, target, tail];
  project.animations = [{
    id: 'element-pin-e2e',
    name: 'Individual element pin',
    pageId: page.id,
    durationMs: 1000,
    loop: false,
    autoplay: false,
    scrollTrigger: {
      enabled: true,
      axis: 'vertical',
      triggerNodeId: section.id,
      start: { triggerEdge: 'start', viewportEdge: 'start' },
      end: { triggerEdge: 'end', viewportEdge: 'start' },
      pin: {
        enabled: true,
        scope: 'element',
        targetNodeId: target.id,
        topPx: 32,
        releaseSpacing: false,
      },
    },
    tracks: [{
      id: 'element-pin-opacity',
      targetNodeId: target.id,
      property: 'opacity',
      keyframes: [
        { id: 'element-pin-opacity-0', timeMs: 0, value: 1, easing: 'linear' },
        { id: 'element-pin-opacity-1', timeMs: 1000, value: 0.65, easing: 'linear' },
      ],
    }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  }];
  const generated = buildLivePreviewHtml(project, { pageId: page.id });
  return generated.replace('</main>', '</main><div id="element-pin-fixture-spacer" style="height:3200px;width:1px;pointer-events:none"></div>');
}

function createNestedScrollContainerFixtureHtml() {
  const project = createInitialProject('Nested Scroll Container E2E');
  const page = getActivePage(project);
  const container = { ...createFrameNode(0, 0, 640, 400, { name: 'Nested scroll container' }), id: 'nested-scroll-container' };
  const trigger = { ...createFrameNode(0, 500, 600, 200, { name: 'Nested trigger' }), id: 'nested-scroll-trigger', parentId: container.id };
  const target = { ...createRectNode(), id: 'nested-scroll-target', parentId: trigger.id, x: 24, y: 24, width: 140, height: 80 };
  const tail = { ...createRectNode(), id: 'nested-scroll-tail', parentId: container.id, x: 0, y: 1200, width: 10, height: 24 };
  page.document.nodes = [container, trigger, target, tail];
  project.animations = [{
    id: 'nested-scroll-e2e', name: 'Nested scroll E2E', pageId: page.id, durationMs: 1000, loop: false, autoplay: false,
    scrollTrigger: { enabled: true, axis: 'vertical', triggerNodeId: trigger.id, scrollContainerNodeId: container.id, start: { triggerEdge: 'start', viewportEdge: 'end' }, end: { triggerEdge: 'end', viewportEdge: 'start' } },
    tracks: [{ id: 'nested-scroll-track', targetNodeId: target.id, property: 'x', keyframes: [
      { id: 'nested-scroll-kf-0', timeMs: 0, value: 120, easing: 'linear' },
      { id: 'nested-scroll-kf-1', timeMs: 1000, value: 0, easing: 'linear' },
    ] }],
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }];
  const generated = buildLivePreviewHtml(project, { pageId: page.id });
  return generated.replace('</head>', '<style>[data-folio-id="nested-scroll-container"]{height:400px!important;overflow-y:auto!important;overflow-x:hidden!important;}</style></head>');
}

describe('FOLIO Scroll Experience Engine — Chromium E2E', () => {
  beforeAll(async () => {
    html = createScrollFixtureHtml();
    const fixture = await startHtmlServer(html);
    server = fixture.instance;
    baseUrl = fixture.url;
  });

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it(
    'scrubs compiled Motion keyframes from scroll progress and reverses when the user scrolls back',
    async () => {
      browser = await launchChromiumSession(baseUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-scroll-runtime-e2e-',
        matchUrlPrefix: baseUrl,
        waitForComplete: true,
        commandTimeoutMs: 15000,
        initialViewport: { width: 1280, height: 800 },
      });

      await delay(100);
      const initialPinGeometry = await browser.evaluate(`(() => {
        const section = document.querySelector('[data-folio-id="scroll-section"]');
        const page = section?.closest('main[data-folio-page]');
        const parent = section?.offsetParent || page;
        if (!section || !page || !parent) throw new Error('Scroll pin fixture geometry is incomplete.');
        const sectionRect = section.getBoundingClientRect();
        const pageRect = page.getBoundingClientRect();
        const pageScaleY = page.offsetHeight > 0 ? pageRect.height / page.offsetHeight : 1;
        const parentRect = parent.getBoundingClientRect();
        const parentScaleY = parent.offsetHeight > 0 ? parentRect.height / parent.offsetHeight : 1;
        return {
          baseTop: Number.parseFloat(getComputedStyle(section).top),
          releaseDistance: sectionRect.height / pageScaleY,
          parentScaleY,
        };
      })()`);
      await browser.evaluate('document.documentElement.style.scrollBehavior = "auto"; document.body.style.scrollBehavior = "auto"; window.scrollTo({ top: 0, behavior: "instant" })');
      await browser.evaluate('window.scrollTo({ top: 1100, behavior: "instant" })');
      await delay(120);
      const middle = await browser.evaluate(`(() => {
        const animation = document.getAnimations().find((entry) =>
          typeof entry.animationName === 'string' &&
          entry.animationName.startsWith('folio-kf-scroll-e2e-scroll-target')
        );
        return {
          scrollY: window.scrollY,
          animationTime: animation?.currentTime ?? null,
          playState: animation?.playState ?? null,
          hasPausedClass: document.documentElement.classList.contains('folio-anim-play-scroll-e2e--paused'),
          pinPosition: getComputedStyle(document.querySelector('[data-folio-id="scroll-section"]')).position,
          pinTop: document.querySelector('[data-folio-id="scroll-section"]').getBoundingClientRect().top,
          pinState: document.querySelector('[data-folio-id="scroll-section"]').getAttribute('data-folio-pin-state'),
        };
      })()`);

      expect(middle.scrollY).toBeGreaterThan(900);
      expect(middle.pinPosition).toBe('fixed');
      expect(middle.pinTop).toBeCloseTo(0, 0);
      expect(middle.pinState).toBe('pinned');
      expect(middle.animationTime).not.toBeNull();
      expect(Number(middle.animationTime)).toBeGreaterThan(300);
      expect(Number(middle.animationTime)).toBeLessThan(900);
      expect(middle.playState).toBe('paused');
      expect(middle.hasPausedClass).toBe(true);

      await browser.evaluate('window.scrollTo({ top: 1600, behavior: "instant" })');
      await delay(100);
      const released = await browser.evaluate(`(() => {
        const section = document.querySelector('[data-folio-id="scroll-section"]');
        return {
          position: getComputedStyle(section).position,
          top: getComputedStyle(section).top,
          pinState: section.getAttribute('data-folio-pin-state'),
          pageMinHeight: getComputedStyle(document.querySelector('main[data-folio-page]')).minHeight,
        };
      })()`);
      expect(released.position).toBe('absolute');
      expect(Number.parseFloat(released.top)).toBeCloseTo(
        initialPinGeometry.baseTop + initialPinGeometry.releaseDistance / initialPinGeometry.parentScaleY,
        0,
      );
      expect(released.pinState).toBe('released');
      expect(Number.parseFloat(released.pageMinHeight)).toBeGreaterThan(2000);

      await browser.evaluate('window.scrollTo({ top: 1000, behavior: "instant" })');
      await delay(100);
      const reversePinned = await browser.evaluate(`(() => {
        const section = document.querySelector('[data-folio-id="scroll-section"]');
        return { position: getComputedStyle(section).position, top: section.getBoundingClientRect().top };
      })()`);
      expect(reversePinned.position).toBe('fixed');
      expect(reversePinned.top).toBeCloseTo(0, 0);

      await browser.evaluate('window.scrollTo({ top: 700, behavior: "instant" })');
      await delay(100);
      const before = await browser.evaluate(`(() => {
        const section = document.querySelector('[data-folio-id="scroll-section"]');
        return { position: getComputedStyle(section).position, top: getComputedStyle(section).top, pinState: section.getAttribute('data-folio-pin-state') };
      })()`);
      expect(before.position).toBe('absolute');
      expect(Number.parseFloat(before.top)).toBeCloseTo(800, 0);
      expect(before.pinState).toBe('before');

      await browser.evaluate('window.scrollTo({ top: 100, behavior: "instant" })');
      await delay(100);
      const earlier = await browser.evaluate(`(() => {
        const animation = document.getAnimations().find((entry) =>
          typeof entry.animationName === 'string' &&
          entry.animationName.startsWith('folio-kf-scroll-e2e-scroll-target')
        );
        return animation?.currentTime ?? null;
      })()`);
      expect(earlier).not.toBeNull();
      expect(Number(earlier)).toBeLessThan(Number(middle.animationTime));
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    },
    30_000,
  );
  it(
    'remeasures scroll geometry after content insertion and trigger resizing',
    async () => {
      let geometryBrowser;
      try {
        geometryBrowser = await launchChromiumSession(baseUrl, {
          chromiumBin: chromium,
          profilePrefix: 'folio-scroll-geometry-remeasure-e2e-',
          matchUrlPrefix: baseUrl,
          waitForComplete: true,
          commandTimeoutMs: 15000,
          initialViewport: { width: 1280, height: 800 },
        });
        await delay(120);
        await geometryBrowser.evaluate('document.documentElement.style.scrollBehavior = "auto"; document.body.style.scrollBehavior = "auto"; document.documentElement.style.overflowAnchor = "none"; document.body.style.overflowAnchor = "none"; window.scrollTo({ top: 0, behavior: "instant" })');
        await geometryBrowser.evaluate('window.scrollTo({ top: 1100, behavior: "instant" })');
        await delay(120);

        const initial = await geometryBrowser.evaluate(`(() => {
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scroll-e2e-scroll-target')
          );
          const section = document.querySelector('[data-folio-id="scroll-section"]');
          const rect = section?.getBoundingClientRect();
          const page = document.querySelector('main[data-folio-page]');
          return {
            time: animation?.currentTime,
            state: section?.getAttribute('data-folio-pin-state'),
            scrollY: window.scrollY,
            rectTop: rect?.top,
            rectHeight: rect?.height,
            pageTop: page?.getBoundingClientRect().top,
            pageHeight: page?.getBoundingClientRect().height,
            viewportHeight: window.innerHeight,
          };
        })()`);
        expect(Number(initial.time), JSON.stringify(initial)).toBeCloseTo(500, 0);
        expect(initial.state).toBe('pinned');

        await geometryBrowser.evaluate(`(() => {
          const spacer = document.createElement('div');
          spacer.id = 'scroll-geometry-dynamic-spacer';
          spacer.style.cssText = 'height:400px;width:1px;pointer-events:none';
          document.querySelector('main[data-folio-page]').before(spacer);
        })()`);
        await delay(180);

        const shiftedBefore = await geometryBrowser.evaluate(`(() => {
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scroll-e2e-scroll-target')
          );
          const section = document.querySelector('[data-folio-id="scroll-section"]');
          return { time: animation?.currentTime, state: section?.getAttribute('data-folio-pin-state') };
        })()`);
        expect(Number(shiftedBefore.time)).toBeCloseTo(0, 0);
        expect(shiftedBefore.state).toBe('before');

        await geometryBrowser.evaluate('window.scrollTo({ top: 1400, behavior: "instant" })');
        await delay(120);
        const shiftedActive = await geometryBrowser.evaluate(`(() => {
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scroll-e2e-scroll-target')
          );
          return animation?.currentTime;
        })()`);
        expect(Number(shiftedActive)).toBeCloseTo(1000 / 3, 0);

        await geometryBrowser.evaluate(`(() => {
          const style = document.createElement('style');
          style.textContent = 'main.geometry-expanded [data-folio-id="scroll-section"] { height: 1200px !important; }';
          document.head.appendChild(style);
          document.querySelector('main[data-folio-page]').classList.add('geometry-expanded');
        })()`);
        await delay(180);

        const resized = await geometryBrowser.evaluate(`(() => {
          const animation = document.getAnimations().find((entry) =>
            typeof entry.animationName === 'string' && entry.animationName.startsWith('folio-kf-scroll-e2e-scroll-target')
          );
          const section = document.querySelector('[data-folio-id="scroll-section"]');
          const page = document.querySelector('main[data-folio-page]');
          const rect = section?.getBoundingClientRect();
          const pageRect = page?.getBoundingClientRect();
          const pageScale = page && page.offsetHeight > 0 ? pageRect.height / page.offsetHeight : 1;
          return {
            time: animation?.currentTime,
            height: rect?.height,
            pageScale,
            layoutHeight: rect && pageScale > 0 ? rect.height / pageScale : rect?.height,
            state: section?.getAttribute('data-folio-pin-state'),
          };
        })()`);
        expect(resized.layoutHeight).toBeCloseTo(1200, 0);
        expect(Number(resized.time)).toBeCloseTo(1000 / 6, 0);
        expect(resized.state).toBe('pinned');
        expect(geometryBrowser.consoleErrors ?? []).toEqual([]);
        expect(geometryBrowser.pageErrors ?? []).toEqual([]);
      } finally {
        await geometryBrowser?.close();
      }
    },
    30_000,
  );
  it(
    'pins one nested Canvas object independently and releases it without changing page height',
    async () => {
      const generated = createElementPinFixtureHtml();
      const fixture = await startHtmlServer(generated);
      let elementBrowser;
      try {
        elementBrowser = await launchChromiumSession(fixture.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-scroll-element-pin-e2e-',
          matchUrlPrefix: fixture.url,
          waitForComplete: true,
          commandTimeoutMs: 15000,
          initialViewport: { width: 1280, height: 800 },
        });
        await delay(100);
        await elementBrowser.evaluate('document.documentElement.style.scrollBehavior = "auto"; document.body.style.scrollBehavior = "auto"; window.scrollTo({ top: 0, behavior: "instant" })');
        const initial = await elementBrowser.evaluate(`(() => {
          const target = document.querySelector('[data-folio-id="element-pin-target"]');
          const page = document.querySelector('main[data-folio-page]');
          return {
            position: getComputedStyle(target).position,
            top: Number.parseFloat(getComputedStyle(target).top),
            pageMinHeight: getComputedStyle(page).minHeight,
            parentId: target.parentElement?.getAttribute('data-folio-id') ?? null,
          };
        })()`);
        expect(initial.position).toBe('absolute');

        await elementBrowser.evaluate('window.scrollTo({ top: 1100, behavior: "instant" })');
        await delay(120);
        const pinned = await elementBrowser.evaluate(`(() => {
          const target = document.querySelector('[data-folio-id="element-pin-target"]');
          return {
            position: getComputedStyle(target).position,
            top: target.getBoundingClientRect().top,
            state: target.getAttribute('data-folio-pin-state'),
            scope: target.getAttribute('data-folio-pin-scope'),
            isPortaledToBody: target.parentElement === document.body,
          };
        })()`);
        expect(pinned.position).toBe('fixed');
        expect(pinned.top).toBeCloseTo(32, 0);
        expect(pinned.state).toBe('pinned');
        expect(pinned.scope).toBe('element');
        expect(pinned.isPortaledToBody).toBe(true);

        await elementBrowser.evaluate('window.scrollTo({ top: 1600, behavior: "instant" })');
        await delay(100);
        const released = await elementBrowser.evaluate(`(() => {
          const target = document.querySelector('[data-folio-id="element-pin-target"]');
          const page = document.querySelector('main[data-folio-page]');
          return {
            position: getComputedStyle(target).position,
            top: Number.parseFloat(getComputedStyle(target).top),
            state: target.getAttribute('data-folio-pin-state'),
            pageMinHeight: getComputedStyle(page).minHeight,
            parentId: target.parentElement?.getAttribute('data-folio-id') ?? null,
          };
        })()`);
        expect(released.position).toBe('absolute');
        expect(released.top).toBeGreaterThan(initial.top + 500);
        expect(released.state).toBe('released');
        expect(released.parentId).toBe('element-pin-section');
        expect(released.pageMinHeight).toBe(initial.pageMinHeight);

        await elementBrowser.evaluate('window.scrollTo({ top: 1000, behavior: "instant" })');
        await delay(100);
        const reversePinned = await elementBrowser.evaluate(`(() => {
          const target = document.querySelector('[data-folio-id="element-pin-target"]');
          return { position: getComputedStyle(target).position, top: target.getBoundingClientRect().top, isPortaledToBody: target.parentElement === document.body };
        })()`);
        expect(reversePinned.position).toBe('fixed');
        expect(reversePinned.top).toBeCloseTo(32, 0);
        expect(reversePinned.isPortaledToBody).toBe(true);
        expect(elementBrowser.consoleErrors ?? []).toEqual([]);
        expect(elementBrowser.pageErrors ?? []).toEqual([]);
      } finally {
        await elementBrowser?.close();
        await new Promise((resolve) => fixture.instance.close(resolve));
      }
    },
    30_000,
  );

  it('scrubs Motion from a nested Frame scroller without moving the document', async () => {
    const fixture = await startHtmlServer(createNestedScrollContainerFixtureHtml());
    let nestedBrowser;
    try {
      nestedBrowser = await launchChromiumSession(fixture.url, { chromiumBin: chromium, profilePrefix: 'folio-nested-scroll-runtime-e2e-', matchUrlPrefix: fixture.url, waitForComplete: true, commandTimeoutMs: 15000, initialViewport: { width: 1280, height: 800 } });
      await delay(120);
      const initial = await nestedBrowser.evaluate("(() => { const el=document.querySelector('[data-folio-id=\"nested-scroll-container\"]'); const a=document.getAnimations().find((x)=>typeof x.animationName==='string'&&x.animationName.startsWith('folio-kf-nested-scroll-e2e-nested-scroll-target')); return {overflow:getComputedStyle(el).overflowY,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,time:a?.currentTime??null}; })()");
      expect(initial.overflow).toBe('auto');
      expect(initial.scrollHeight).toBeGreaterThan(initial.clientHeight);
      expect(initial.time).not.toBeNull();
      await nestedBrowser.evaluate("(() => { const el=document.querySelector('[data-folio-id=\"nested-scroll-container\"]'); el.scrollTop=400; el.dispatchEvent(new Event('scroll')); })()");
      await delay(140);
      const progress = await nestedBrowser.evaluate("(() => { const el=document.querySelector('[data-folio-id=\"nested-scroll-container\"]'); const a=document.getAnimations().find((x)=>typeof x.animationName==='string'&&x.animationName.startsWith('folio-kf-nested-scroll-e2e-nested-scroll-target')); return {scrollTop:el.scrollTop,documentScrollY:window.scrollY,time:a?.currentTime??null}; })()");
      expect(progress.scrollTop).toBeGreaterThan(0);
      expect(progress.documentScrollY).toBe(0);
      expect(Number(progress.time)).toBeGreaterThan(490);
      expect(Number(progress.time)).toBeLessThan(510);
      expect(nestedBrowser.consoleErrors ?? []).toEqual([]);
      expect(nestedBrowser.pageErrors ?? []).toEqual([]);
    } finally {
      await nestedBrowser?.close();
      await new Promise((resolve) => fixture.instance.close(resolve));
    }
  }, 30_000);

});
