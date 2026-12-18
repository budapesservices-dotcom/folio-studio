import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory.ts';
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
  const tracker = {
    ...createRectNode(0),
    id: 'pointer-tracker',
    name: 'Character Root',
    x: 120,
    y: 110,
    width: 240,
    height: 160,
    rotation: 0,
  };
  const indicator = {
    ...createRectNode(1),
    id: 'pointer-indicator',
    name: 'Pointer Output',
    x: 460,
    y: 110,
    width: 100,
    height: 100,
  };
  const pointer = createLogicNode({
    id: 'pointer-global',
    type: 'event.on-pointer-move',
    data: { targetNodeId: tracker.id },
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
    nodes: [pointer, setOpacity],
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
    ],
  });
  const project = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id
      ? { ...candidate, document: { ...candidate.document, nodes: [tracker, indicator] } }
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
        const rect = tracker.getBoundingClientRect();
        const clientX = rect.left + rect.width * 0.75;
        const clientY = rect.top + rect.height * 0.25;
        window.dispatchEvent(new PointerEvent('pointermove', {
          bubbles: true,
          clientX,
          clientY,
          pointerType: 'mouse',
          isPrimary: true,
          buttons: 0,
        }));
        return { clientX, clientY, targetWidth: rect.width, targetHeight: rect.height };
      })()`);

      expect(dispatched.targetWidth).toBeGreaterThan(0);
      expect(dispatched.targetHeight).toBeGreaterThan(0);
      await delay(100);

      const opacity = await browser.evaluate(`(() => {
        const indicator = Array.from(document.querySelectorAll('[data-folio-id]'))
          .find((element) => element.getAttribute('data-folio-id') === 'pointer-indicator');
        return indicator ? Number(getComputedStyle(indicator).opacity) : NaN;
      })()`);

      expect(opacity).toBeCloseTo(0.75, 2);
    },
    30_000,
  );
});
