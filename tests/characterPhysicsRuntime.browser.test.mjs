import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createInitialProject, createRectNode } from '../src/core/document/factory.ts';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';

const chromium = findChromium();
let fixtureServer = null;
let fixtureUrl = null;

function buildCharacterPhysicsHtml() {
  const base = createInitialProject('Character Physics Runtime Browser E2E');
  const page = base.pages[0];
  const hero = {
    ...createRectNode(0),
    id: 'physics-hero',
    name: 'Physics Hero',
    x: 220,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const platform = {
    ...createRectNode(1),
    id: 'physics-platform',
    name: 'Physics Platform',
    x: 0,
    y: 400,
    width: page.document.width,
    height: 40,
    physicsCollider: true,
    style: { fill: '#475569', stroke: '#0f172a', strokeWidth: 1 },
  };
  const rig = {
    id: 'physics-browser-rig',
    name: 'Physics Browser Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 240, y: 200 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
      joint: { type: 'fixed' },
      capabilities: {},
    }],
    bindings: [{
      id: 'physics-hero-binding',
      kind: 'rigid',
      boneId: 'root',
      targetNodeId: hero.id,
      offsetX: 0,
      offsetY: 0,
      rotationOffsetDeg: 0,
      inheritScale: true,
      bindWidth: hero.width,
      bindHeight: hero.height,
    }],
  };
  const pageWithPhysics = {
    ...page,
    document: {
      ...page.document,
      nodes: [hero, platform],
      rigs: [rig],
    },
  };
  const projectWithoutController = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithPhysics : candidate),
  };
  const controller = createCharacterControllerPresetBundle(projectWithoutController, pageWithPhysics);
  const project = {
    ...projectWithoutController,
    stateMachines: [controller.stateMachine],
  };
  return buildLivePreviewHtml(project, { pageId: page.id });
}

async function startHtmlFixtureServer(html) {
  const server = http.createServer((req, res) => {
    if ((req.url || '/').split('?')[0] !== '/') {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    await new Promise((resolve) => server.close(resolve));
    throw new Error('Character Physics fixture server did not expose a port.');
  }
  return {
    server,
    url: `http://127.0.0.1:${address.port}/`,
  };
}

async function waitFor(browser, expression, description, timeout = 12000) {
  const remaining = timeout;
  await browser.evaluate(
    `new Promise((resolve,reject)=>{const deadline=Date.now()+${remaining};const check=()=>{let ready=false;try{ready=Boolean(${expression});}catch(error){reject(error);return;}if(ready)resolve(true);else if(Date.now()>deadline)reject(new Error("Timed out: "+${JSON.stringify(description)}));else setTimeout(check,35);};check();})`,
  );
}

describe('Character Physics runtime — browser integration', () => {
  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    fixtureServer = await startHtmlFixtureServer(buildCharacterPhysicsHtml());
    fixtureUrl = fixtureServer.url;
  }, 30_000);

  afterAll(async () => {
    if (fixtureServer?.server) {
      await new Promise((resolve) => fixtureServer.server.close(resolve));
      fixtureServer = null;
      fixtureUrl = null;
    }
  });

  it('lands on authored colliders, updates locomotion parameters, and applies jump root motion', async () => {
    let browser;
    try {
      browser = await launchChromiumSession(fixtureUrl, {
        chromiumBin: chromium,
        profilePrefix: 'folio-character-physics-runtime-',
        matchUrlPrefix: fixtureUrl,
        waitForComplete: true,
        commandTimeoutMs: 20_000,
        initialViewport: { width: 1280, height: 900 },
      });

      await waitFor(
        browser,
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 1',
        'Character Controller State Machine runtime mounted',
      );
      await waitFor(
        browser,
        'document.querySelector("[data-folio-physics-solid=\\"true\\"]")',
        'authored physics collider emitted into HTML',
      );

      // Step the actual browser runtime; its public step API shares the exact RAF driver.
      const landed = await browser.evaluate(`(() => {
        for (var i = 0; i < 90; i++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var grounded = snapshot.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var hero = document.querySelector('[data-folio-id="physics-hero"]');
        var rect = hero ? hero.getBoundingClientRect() : null;
        return { grounded, top: rect ? rect.top : null, left: rect ? rect.left : null };
      })()`);

      expect(landed.grounded).toBe(true);
      expect(typeof landed.top).toBe('number');
      expect(landed.top).toBeGreaterThan(100);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const walking = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var params = Object.fromEntries(snapshot.parameters.map((parameter) => [parameter.name, parameter.value]));
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        return { moveSpeed: params.moveSpeed, facing: params.facing, left: rect.left, grounded: params.grounded };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      expect(walking.moveSpeed).toBe(1);
      expect(walking.facing).toBe(1);
      expect(walking.grounded).toBe(true);
      expect(walking.left).toBeGreaterThan(landed.left);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));');
      const jumping = await browser.evaluate(`(() => {
        for (var i = 0; i < 3; i++) window.__FOLIO_SM__.step(16);
        var snapshot = window.__FOLIO_SM__.getSnapshots()[0];
        var params = Object.fromEntries(snapshot.parameters.map((parameter) => [parameter.name, parameter.value]));
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        return { grounded: params.grounded, top: rect.top };
      })()`);

      expect(jumping.grounded).toBe(false);
      expect(jumping.top).toBeLessThan(walking.left === null ? landed.top : landed.top + 1);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);
});
