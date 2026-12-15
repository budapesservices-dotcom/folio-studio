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
      const triggerRange = await browser.evaluate(`(() => {
        const trigger = document.querySelector('[data-folio-id="scroll-section"]');
        const rect = trigger.getBoundingClientRect();
        return { start: rect.top + window.scrollY, end: rect.bottom + window.scrollY };
      })()`);
      const middleScroll = (triggerRange.start + triggerRange.end) / 2;
      await browser.evaluate('document.documentElement.style.scrollBehavior = "auto"; document.body.style.scrollBehavior = "auto"; window.scrollTo(0, 0)');
      await browser.evaluate(`window.scrollTo(0, ${middleScroll})`);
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

      expect(middle.scrollY).toBeCloseTo(middleScroll, 0);
      expect(middle.pinPosition).toBe('fixed');
      expect(middle.pinTop).toBeCloseTo(0, 0);
      expect(middle.pinState).toBe('pinned');
      expect(middle.animationTime).not.toBeNull();
      expect(Number(middle.animationTime)).toBeGreaterThan(450);
      expect(Number(middle.animationTime)).toBeLessThan(550);
      expect(middle.playState).toBe('paused');
      expect(middle.hasPausedClass).toBe(true);

      await browser.evaluate(`window.scrollTo(0, ${triggerRange.end + 200})`);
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
      expect(Number.parseFloat(released.top)).toBeCloseTo(1400, 0);
      expect(released.pinState).toBe('released');
      expect(Number.parseFloat(released.pageMinHeight)).toBeGreaterThan(2000);

      await browser.evaluate(`window.scrollTo(0, ${middleScroll})`);
      await delay(100);
      const reversePinned = await browser.evaluate(`(() => {
        const section = document.querySelector('[data-folio-id="scroll-section"]');
        return { position: getComputedStyle(section).position, top: section.getBoundingClientRect().top };
      })()`);
      expect(reversePinned.position).toBe('fixed');
      expect(reversePinned.top).toBeCloseTo(0, 0);

      await browser.evaluate(`window.scrollTo(0, ${Math.max(0, triggerRange.start - 100)})`);
      await delay(100);
      const before = await browser.evaluate(`(() => {
        const section = document.querySelector('[data-folio-id="scroll-section"]');
        return { position: getComputedStyle(section).position, top: getComputedStyle(section).top, pinState: section.getAttribute('data-folio-pin-state') };
      })()`);
      expect(before.position).toBe('absolute');
      expect(Number.parseFloat(before.top)).toBeCloseTo(800, 0);
      expect(before.pinState).toBe('before');

      await browser.evaluate(`window.scrollTo(0, ${Math.max(0, triggerRange.start - 300)})`);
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
});
