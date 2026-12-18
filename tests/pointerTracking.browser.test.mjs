import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInitialProject, createFrameNode, createRectNode } from '../src/core/document/factory.ts';
import { getActivePage } from '../src/core/document/project.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';
import {
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
} from '../src/engines/prototype';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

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
  if (!address || typeof address === 'string') throw new Error('Pointer fixture server did not expose a port.');
  return { instance, url: `http://127.0.0.1:${address.port}/` };
}

function createPointerTrackingFixtureHtml() {
  const base = createInitialProject('Pointer Tracking Browser E2E');
  const page = getActivePage(base);
  const parent = {
    ...createFrameNode(100, 80, 460, 360, { name: 'Character Container' }),
    id: 'pointer-parent',
    rotation: 27,
    scaleX: 1.15,
    scaleY: 0.88,
    clipContent: false,
  };
  const tracker = {
    ...createRectNode(0),
    id: 'pointer-tracker',
    name: 'Character Root',
    parentId: parent.id,
    x: 90,
    y: 70,
    width: 240,
    height: 160,
    rotation: -11,
    scaleX: 0.94,
    scaleY: 1.08,
  };
  const indicator = {
    ...createRectNode(1),
    id: 'pointer-indicator',
    name: 'Pointer Output',
    x: 720,
    y: 150,
    width: 100,
    height: 100,
  };
  const pointer = createLogicNode({
    id: 'pointer-global',
    type: 'event.on-pointer-move',
    data: { targetNodeId: tracker.id, debounceMs: 60 },
  });
  const setOpacity = createLogicNode({
    id: 'pointer-set-opacity',
    type: 'action.set-layer',
    data: {
      targetNodeId: indicator.id,
      property: 'opacity',
      opacity: 0.1,
    },
  });
  const graph = createLogicGraph({
    id: 'pointer-e2e-graph',
    name: 'Pointer Tracking Browser E2E',
    scope: 'page',
    targetId: page.id,
    nodes: [
      pointer,
      setOpacity,
      createLogicNode({
        id: 'pointer-set-local-availability',
        type: 'action.set-layer',
        data: { targetNodeId: indicator.id, property: 'disabled', disabled: false },
      }),
    ],
    connections: [
      createLogicConnection({
        id: 'pointer-e2e-exec',
        sourceNodeId: pointer.id,
        sourcePortId: 'exec',
        targetNodeId: setOpacity.id,
        targetPortId: 'exec',
      }),
      createLogicConnection({
        id: 'pointer-e2e-local-x',
        sourceNodeId: pointer.id,
        sourcePortId: 'localNormalizedX',
        targetNodeId: setOpacity.id,
        targetPortId: 'value',
      }),
      createLogicConnection({
        id: 'pointer-e2e-chain-exec',
        sourceNodeId: setOpacity.id,
        sourcePortId: 'next',
        targetNodeId: 'pointer-set-local-availability',
        targetPortId: 'exec',
      }),
      createLogicConnection({
        id: 'pointer-e2e-local-available',
        sourceNodeId: pointer.id,
        sourcePortId: 'localTargetAvailable',
        targetNodeId: 'pointer-set-local-availability',
        targetPortId: 'value',
      }),
    ],
  });
  const project = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id
      ? { ...candidate, document: { ...candidate.document, nodes: [parent, tracker, indicator] } }
      : candidate),
    logicGraphs: [...(base.logicGraphs ?? []), graph],
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

describe('FOLIO Global Pointer Tracking — Chromium E2E', () => {
  let server = null;
  let browser = null;
  let baseUrl = '';

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');
    const fixture = await startHtmlServer(createPointerTrackingFixtureHtml());
    server = fixture.instance;
    baseUrl = fixture.url;
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  it(
    'maps a real viewport pointer event into a selected layer and drives a connected Node Logic value',
    async () => {
      browser = await launchChromiumSession(baseUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-pointer-tracking-e2e-',
        matchUrlPrefix: baseUrl,
        waitForComplete: true,
        commandTimeoutMs: 15_000,
        initialViewport: { width: 1280, height: 800 },
      });

      await delay(100);
      const dispatched = await browser.evaluate(`(() => {
        const find = (id) => Array.from(document.querySelectorAll('[data-folio-id]'))
          .find((element) => element.getAttribute('data-folio-id') === id);
        const tracker = find('pointer-tracker');
        const indicator = find('pointer-indicator');
        if (!tracker || !indicator) throw new Error('Pointer tracking fixture anchors were not emitted.');
        const localToViewport = (fx, fy) => {
          let a = 1, b = 0, c = 0, d = 1;
          for (let current = tracker; current && current instanceof Element; current = current.parentElement) {
            const style = getComputedStyle(current);
            const transform = style.transform || 'none';
            let ta = 1, tb = 0, tc = 0, td = 1;
            if (transform !== 'none') {
              const matrix = new DOMMatrix(transform);
              if (!matrix.is2D) throw new Error('Expected a 2D transform in the hierarchy test.');
              ta = matrix.a; tb = matrix.b; tc = matrix.c; td = matrix.d;
            }
            const zoom = Number.parseFloat(style.zoom);
            if (Number.isFinite(zoom) && zoom > 0 && zoom !== 1) {
              ta *= zoom; tb *= zoom; tc *= zoom; td *= zoom;
            }
            const na = ta * a + tc * b;
            const nb = tb * a + td * b;
            const nc = ta * c + tc * d;
            const nd = tb * c + td * d;
            a = na; b = nb; c = nc; d = nd;
          }
          const width = tracker.offsetWidth;
          const height = tracker.offsetHeight;
          const rect = tracker.getBoundingClientRect();
          const minX = Math.min(0, a * width, c * height, a * width + c * height);
          const minY = Math.min(0, b * width, d * height, b * width + d * height);
          return {
            x: rect.left - minX + a * width * fx + c * height * fy,
            y: rect.top - minY + b * width * fx + d * height * fy,
            width: rect.width,
            height: rect.height,
          };
        };
        const first = localToViewport(0.25, 0.25);
        const latest = localToViewport(0.75, 0.25);
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true, clientX: first.x, clientY: first.y,
          pointerType: 'mouse', isPrimary: true, buttons: 0,
        }));
        return {
          first: { x: first.x, y: first.y },
          latest: { x: latest.x, y: latest.y },
          targetWidth: first.width,
          targetHeight: first.height,
          dispatchLatest() {
            window.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true, clientX: latest.x, clientY: latest.y,
              pointerType: 'mouse', isPrimary: true, buttons: 0,
            }));
          },
        };
      })()`);

      expect(dispatched.targetWidth).toBeGreaterThan(0);
      expect(dispatched.targetHeight).toBeGreaterThan(0);
      await delay(25);
      await browser.evaluate(`(() => {
        const tracker = Array.from(document.querySelectorAll('[data-folio-id]'))
          .find((element) => element.getAttribute('data-folio-id') === 'pointer-tracker');
        const indicator = Array.from(document.querySelectorAll('[data-folio-id]'))
          .find((element) => element.getAttribute('data-folio-id') === 'pointer-indicator');
        const matrixChain = [];
        for (let current = tracker; current && current instanceof Element; current = current.parentElement) matrixChain.push(current);
        let a = 1, b = 0, c = 0, d = 1;
        for (const current of matrixChain) {
          const transform = getComputedStyle(current).transform || 'none';
          let ta = 1, tb = 0, tc = 0, td = 1;
          if (transform !== 'none') {
            const matrix = new DOMMatrix(transform);
            if (!matrix.is2D) throw new Error('2D tracker unexpectedly became 3D before fallback test.');
            ta = matrix.a; tb = matrix.b; tc = matrix.c; td = matrix.d;
          }
          const zoom = Number.parseFloat(getComputedStyle(current).zoom);
          if (Number.isFinite(zoom) && zoom > 0 && zoom !== 1) {
            ta *= zoom; tb *= zoom; tc *= zoom; td *= zoom;
          }
          const na = ta * a + tc * b, nb = tb * a + td * b;
          const nc = ta * c + tc * d, nd = tb * c + td * d;
          a = na; b = nb; c = nc; d = nd;
        }
        const width = tracker.offsetWidth, height = tracker.offsetHeight;
        const rect = tracker.getBoundingClientRect();
        const minX = Math.min(0, a * width, c * height, a * width + c * height);
        const minY = Math.min(0, b * width, d * height, b * width + d * height);
        const originX = rect.left - minX, originY = rect.top - minY;
        const x = originX + a * width * 0.75 + c * height * 0.25;
        const y = originY + b * width * 0.75 + d * height * 0.25;
        window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: x, clientY: y, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
      })()`);
      await delay(100);

      const opacity = await browser.evaluate(`(() => {
        const indicator = Array.from(document.querySelectorAll('[data-folio-id]'))
          .find((element) => element.getAttribute('data-folio-id') === 'pointer-indicator');
        return indicator ? Number(getComputedStyle(indicator).opacity) : NaN;
      })()`);

      expect(opacity).toBeCloseTo(0.75, 2);

      const available2d = await browser.evaluate(`(() => {
        const indicator = Array.from(document.querySelectorAll('[data-folio-id]')).find((element) => element.getAttribute('data-folio-id') === 'pointer-indicator');
        return Boolean(indicator && indicator.disabled);
      })()`);
      expect(available2d).toBe(true);

      await browser.evaluate(`(() => {
        const tracker = Array.from(document.querySelectorAll('[data-folio-id]')).find((element) => element.getAttribute('data-folio-id') === 'pointer-tracker');
        const rect = tracker.getBoundingClientRect();
        tracker.style.transform = 'perspective(450px) rotateY(20deg)';
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
          pointerType: 'mouse',
          isPrimary: true,
          buttons: 0,
        }));
      })()`);
      await delay(100);
      const available3d = await browser.evaluate(`(() => {
        const indicator = Array.from(document.querySelectorAll('[data-folio-id]')).find((element) => element.getAttribute('data-folio-id') === 'pointer-indicator');
        return Boolean(indicator && indicator.disabled);
      })()`);
      expect(available3d).toBe(false);
    },
    30_000,
  );
});
