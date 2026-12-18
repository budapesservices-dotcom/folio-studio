import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';
import { createInitialProject, createRectNode } from '../src/core/document/factory.ts';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset.ts';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler.ts';
import { DEFAULT_CHARACTER_PHYSICS_CONFIG } from '../src/engines/physics/characterPhysics.ts';

const chromium = findChromium();
let fixtureServer = null;
let fixtureUrl = null;

function buildCharacterPhysicsHtml() {
  const base = createInitialProject('Character Physics Runtime Browser E2E');
  const page = base.pages[0];
  const hero = {
    ...createRectNode(0),
    id: 'physics-hero',
    name: 'Physics Hero One',
    x: 220,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 1 },
  };
  const secondHero = {
    ...createRectNode(2),
    id: 'physics-hero-two',
    name: 'Physics Hero Two',
    x: 580,
    y: 168,
    width: 40,
    height: 64,
    style: { fill: '#a78bfa', stroke: '#0f172a', strokeWidth: 1 },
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
  const makeRig = (id, name, rootX, targetNode) => ({
    id,
    name,
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: rootX, y: 200 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
      joint: { type: 'fixed' },
      capabilities: {},
    }],
    bindings: [{
      id: id + '-binding',
      kind: 'rigid',
      boneId: 'root',
      targetNodeId: targetNode.id,
      offsetX: 0,
      offsetY: 0,
      rotationOffsetDeg: 0,
      inheritScale: true,
      bindWidth: targetNode.width,
      bindHeight: targetNode.height,
    }],
  });
  const firstRig = makeRig('physics-browser-rig-one', 'Physics Browser Rig One', 240, hero);
  const secondRig = makeRig('physics-browser-rig-two', 'Physics Browser Rig Two', 600, secondHero);
  const pageWithPhysics = {
    ...page,
    document: {
      ...page.document,
      nodes: [hero, secondHero, platform],
      rigs: [firstRig, secondRig],
    },
  };
  const projectWithoutController = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithPhysics : candidate),
  };
  const controller = createCharacterControllerPresetBundle(projectWithoutController, pageWithPhysics);
  const makeMachine = (id, name, rigId, priority, keyBindings) => ({
    ...controller.stateMachine,
    id,
    name,
    layer: { weight: 1, priority },
    characterPhysics: {
      enabled: true,
      rigId,
      keyBindings,
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
    },
  });
  const firstMachine = makeMachine(
    'physics-controller-one',
    'Character Controller Player One',
    firstRig.id,
    0,
    { left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c', attack: 'f', dash: 'e', hurt: 'h', die: 'x' },
  );
  const secondMachine = makeMachine(
    'physics-controller-two',
    'Character Controller Player Two',
    secondRig.id,
    1,
    { left: 'j', right: 'l', run: 'g', jump: 'i', crouch: 'k', attack: 'o', dash: 'p', hurt: 'u', die: 'y' },
  );
  const project = {
    ...projectWithoutController,
    stateMachines: [firstMachine, secondMachine],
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
        'Boolean(window.__FOLIO_SM__) && window.__FOLIO_SM__.getSnapshots().length === 2',
        'two independent Character Controller State Machines mounted',
      );
      await waitFor(
        browser,
        "document.querySelector('[data-folio-physics-solid=\"true\"]')",
        'authored physics collider emitted into HTML',
      );

      // Step the actual browser runtime; its public step API shares the exact RAF driver.
      const landed = await browser.evaluate(`(() => {
        for (var i = 0; i < 90; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var first = snapshots[0];
        var second = snapshots[1];
        var grounded = first.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var secondGrounded = second.parameters.find((parameter) => parameter.name === "grounded")?.value;
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect();
        return {
          grounded,
          secondGrounded,
          top: rect.top,
          left: rect.left,
          secondTop: secondRect.top,
          secondLeft: secondRect.left,
        };
      })()`);

      expect(landed.grounded).toBe(true);
      expect(landed.secondGrounded).toBe(true);
      expect(typeof landed.top).toBe('number');
      expect(landed.top).toBeGreaterThan(100);
      expect(landed.secondTop).toBeGreaterThan(100);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "d", bubbles: true }));');
      const walking = await browser.evaluate(`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var params = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect();
        return {
          moveSpeed: params.moveSpeed,
          facing: params.facing,
          left: rect.left,
          top: rect.top,
          grounded: params.grounded,
          secondMoveSpeed: secondParams.moveSpeed,
          secondLeft: secondRect.left,
        };
      })()`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');

      expect(walking.moveSpeed).toBe(1);
      expect(walking.facing).toBe(1);
      expect(walking.grounded).toBe(true);
      expect(walking.left).toBeGreaterThan(landed.left);
      expect(walking.secondMoveSpeed).toBe(0);
      expect(walking.secondLeft).toBeCloseTo(landed.secondLeft, 1);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "d", bubbles: true }));');
      const settled = await browser.evaluate(\`(() => {
        for (var i = 0; i < 30; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var firstParams = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          firstMoveSpeed: firstParams.moveSpeed,
          secondMoveSpeed: secondParams.moveSpeed,
          firstLeft: document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect().left,
          secondLeft: document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect().left,
        };
      })()\`);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));');
      const secondWalking = await browser.evaluate(\`(() => {
        for (var i = 0; i < 18; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var firstParams = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        return {
          firstMoveSpeed: firstParams.moveSpeed,
          secondMoveSpeed: secondParams.moveSpeed,
          firstLeft: document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect().left,
          secondLeft: document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect().left,
        };
      })()\`);
      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keyup", { key: "l", bubbles: true }));');

      expect(settled.firstMoveSpeed).toBe(0);
      expect(settled.secondMoveSpeed).toBe(0);
      expect(secondWalking.firstMoveSpeed).toBe(0);
      expect(secondWalking.secondMoveSpeed).toBe(1);
      expect(secondWalking.firstLeft).toBeCloseTo(settled.firstLeft, 1);
      expect(secondWalking.secondLeft).toBeGreaterThan(settled.secondLeft);

      await browser.evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));');
      const jumping = await browser.evaluate(`(() => {
        for (var i = 0; i < 3; i++) window.__FOLIO_SM__.step(16);
        var snapshots = window.__FOLIO_SM__.getSnapshots();
        var params = Object.fromEntries(snapshots[0].parameters.map((parameter) => [parameter.name, parameter.value]));
        var secondParams = Object.fromEntries(snapshots[1].parameters.map((parameter) => [parameter.name, parameter.value]));
        var rect = document.querySelector('[data-folio-id="physics-hero"]').getBoundingClientRect();
        var secondRect = document.querySelector('[data-folio-id="physics-hero-two"]').getBoundingClientRect();
        return {
          grounded: params.grounded,
          top: rect.top,
          secondGrounded: secondParams.grounded,
          secondTop: secondRect.top,
        };
      })()`);

      expect(jumping.grounded).toBe(false);
      expect(jumping.secondGrounded).toBe(true);
      expect(jumping.top).toBeLessThan(walking.top);
      expect(jumping.secondTop).toBeGreaterThan(landed.secondTop);
      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    } finally {
      await browser?.close();
    }
  }, 30_000);
});
