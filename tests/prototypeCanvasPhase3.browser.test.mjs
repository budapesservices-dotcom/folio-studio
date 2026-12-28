import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { resolve } from 'node:path';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const browserIt = chromium && typeof WebSocket !== 'undefined' ? it : it.skip;

async function startViteApp() {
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
    throw new Error('Vite did not expose an HTTP server address.');
  }
  return { url: 'http://127.0.0.1:' + address.port + '/', close: () => server.close() };
}

async function waitFor(browser, expression, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try {
      if (await browser.evaluate('Boolean(' + expression + ')')) return;
    } catch (error) {
      if (!/Execution context was destroyed|Inspected target navigated or closed|Cannot find context with specified id|No frame with given id/i.test(String(error))) {
        throw new Error('Browser wait failed (' + description + '): ' + String(error));
      }
    }
    await delay(40);
  }
  throw new Error('Timed out waiting for ' + description);
}

async function createFixture(prefix) {
  const vite = await startViteApp();
  let browser;
  try {
    browser = await launchChromiumSession(vite.url, {
      chromiumBin: chromium,
      profilePrefix: prefix,
      matchUrlPrefix: vite.url,
      waitForComplete: true,
      commandTimeoutMs: 30000,
    });
    await browser.navigateToSeedPage();
    await browser.navigate(vite.url);
    await waitFor(
      browser,
      'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
      'FOLIO App hydration',
      45000,
    );
    return { vite, browser };
  } catch (error) {
    await browser?.cleanup?.();
    await vite.close();
    throw error;
  }
}

async function closeFixture(fixture) {
  await fixture?.browser?.cleanup?.();
  await fixture?.vite?.close?.();
}

async function installPreactRenderCounter(browser) {
  return browser.evaluate(`(async () => {
    const urls = performance.getEntriesByType('resource').map((entry) => entry.name);
    const preactUrl = urls.find((url) => /\\/node_modules\\/\\.vite\\/deps\\/preact\\.js(?:\\?|$)/.test(url));
    if (!preactUrl) throw new Error('The Vite-prebundled Preact module was not observed in Chromium.');
    const preact = await import(preactUrl);
    const previous = preact.options._render;
    window.__folioPhase3PreactRenderCount = 0;
    preact.options._render = (vnode) => {
      window.__folioPhase3PreactRenderCount += 1;
      if (typeof previous === 'function') previous(vnode);
    };
    return { preactUrl, initialCount: window.__folioPhase3PreactRenderCount };
  })()`);
}

async function mountPhase3Runtime(browser, options = {}) {
  const settings = JSON.stringify(options);
  return browser.evaluate(`(async () => {
    const ns = 'http://www.w3.org/2000/svg';
    const root = document.createElementNS(ns, 'svg');
    root.setAttribute('viewBox', '0 0 640 360');
    root.setAttribute('width', '640');
    root.setAttribute('height', '360');
    Object.assign(root.style, {
      position: 'absolute', left: '20px', top: '20px',
      width: '640px', height: '360px', overflow: 'visible',
    });
    root.dataset.workspace = 'main';
    document.body.appendChild(root);
    const supplied = ${settings};
    const addNode = (id, x, y, width, height) => {
      const group = document.createElementNS(ns, 'g');
      group.setAttribute('data-node-id', id);
      const rect = document.createElementNS(ns, 'rect');
      for (const [key, value] of Object.entries({ x, y, width, height })) {
        rect.setAttribute(key, String(value));
      }
      group.appendChild(rect);
      root.appendChild(group);
      return group;
    };
    const home = addNode('home-link', 30, 40, 110, 34);
    const about = addNode('about-link', 220, 40, 130, 34);
    const indicator = supplied.followActiveTarget?.indicatorNodeId
      ? addNode(supplied.followActiveTarget.indicatorNodeId, 30, 40, 110, 34)
      : null;
    const { attachPrototypePhase3Runtime } =
      await import('/src/engines/prototype/prototypePhase3Runtime.ts');
    const { subscribeCanvasAnimationFrame } =
      await import('/src/engines/canvas/animationFrameBridge.ts');
    const frames = [];
    const scopeKey = 'main:phase3-browser-document';
    const unsubscribe = subscribeCanvasAnimationFrame(scopeKey, (frame) => {
      frames.push(frame?.nodeOverrides ? { ...frame.nodeOverrides } : null);
    });
    const scope = {
      schemaVersion: 1,
      scopeId: 'page:phase3-browser',
      scopeKind: 'page',
      initialStateId: 'home',
      states: {
        home: {
          id: 'home', name: 'Home', layer: 'base',
          propertyOverrides: {}, addedNodeIds: [],
          activeTargetNodeId: 'home-link', graphPosition: { x: 0, y: 0 },
        },
        about: {
          id: 'about', name: 'About', layer: 'modifier',
          propertyOverrides: {}, addedNodeIds: [],
          activeTargetNodeId: 'about-link', graphPosition: { x: 100, y: 0 },
        },
      },
      transitions: {},
      ...(supplied.followActiveTarget !== undefined
        ? { followActiveTarget: supplied.followActiveTarget }
        : {}),
      ...(supplied.mouseTracking !== undefined
        ? { mouseTracking: supplied.mouseTracking }
        : {}),
      ...(supplied.parentInheritance !== undefined
        ? { parentInheritance: supplied.parentInheritance }
        : {}),
      ...(supplied.animationBindings !== undefined
        ? { animationBindings: supplied.animationBindings }
        : {}),
    };
    window.__folioPhase3Channels = null;
    window.__folioPhase3Contexts = [];
    window.__folioPhase3Errors = [];
    window.addEventListener('error', (event) => window.__folioPhase3Errors.push(String(event.message)));
    window.addEventListener('unhandledrejection', (event) => window.__folioPhase3Errors.push(String(event.reason)));
    const { createEmptyDocument } = await import('/src/core/document/factory.ts');
    const runtimeDocument = {
      ...createEmptyDocument('Prototype Phase 3 Browser'),
      id: 'phase3-browser-document',
      nodes: [],
      rigs: supplied.rigs ?? [],
    };
    const handle = attachPrototypePhase3Runtime({
      scopeId: scope.scopeId,
      scope,
      document: runtimeDocument,
      workspace: 'main',
      root,
      ...(supplied.initialStateId ? { initialStateId: supplied.initialStateId } : {}),
      animations: supplied.animations ?? [],
      stateMachines: supplied.stateMachines ?? [],
      instancePath: supplied.instancePath ?? scope.scopeId,
      ...(supplied.parentContext ? { parentContext: supplied.parentContext } : {}),
      onMouseChannels: (channels) => { window.__folioPhase3Channels = { ...channels }; },
      onRuntimeContext: (context) => { window.__folioPhase3Contexts.push(context); },
    });
    window.__folioPhase3Runtime = {
      handle, root, home, about, indicator, frames, unsubscribe,
    };
    return {
      rootBounds: root.getBoundingClientRect().toJSON(),
      childCount: root.children.length,
      initialFollower: frames.at(-1)?.['nav-indicator'] ?? null,
    };
  })()`);
}

describe('Prototype Canvas Phase 3 runtime (real Chromium)', () => {
  browserIt('follows the active stable nodeId through state changes, reorder, resize, and safe deletion fallback', async () => {
    const fixture = await createFixture('folio-prototype-phase3-follow-');
    try {
      const installed = await mountPhase3Runtime(fixture.browser, {
        followActiveTarget: {
          indicatorNodeId: 'nav-indicator',
          fallbackTargetNodeId: 'home-link',
          motion: { easing: 'linear', durationMs: 0 },
        },
      });
      expect(installed.initialFollower?.x).toBeCloseTo(30, 0);

      await fixture.browser.evaluate(`(() => {
        const runtime = window.__folioPhase3Runtime;
        runtime.handle.setActiveStateId('about');
      })()`);
      await waitFor(fixture.browser,
        'window.__folioPhase3Runtime.frames.at(-1)?.["nav-indicator"]?.x > 200',
        'indicator follows the About nodeId');
      const aboutFollower = await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.frames.at(-1)["nav-indicator"]',
      );
      expect(aboutFollower.x).toBeCloseTo(220, 0);
      expect(aboutFollower.width).toBeCloseTo(130, 0);

      await fixture.browser.evaluate(`(() => {
        const runtime = window.__folioPhase3Runtime;
        const rect = runtime.about.querySelector('rect');
        rect.setAttribute('x', '270');
        rect.setAttribute('width', '170');
        runtime.root.insertBefore(runtime.about, runtime.home);
      })()`);
      await waitFor(fixture.browser,
        'Math.abs(window.__folioPhase3Runtime.frames.at(-1)?.["nav-indicator"]?.x - 270) < 2',
        'indicator follows reordered and resized target');
      const resizedFollower = await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.frames.at(-1)["nav-indicator"]',
      );
      expect(resizedFollower.width).toBeCloseTo(170, 0);

      await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.about.remove()',
      );
      await waitFor(fixture.browser,
        'Math.abs(window.__folioPhase3Runtime.frames.at(-1)?.["nav-indicator"]?.x - 30) < 2',
        'deleted target falls back to initial target');
      const fallback = await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.frames.at(-1)["nav-indicator"]',
      );
      expect(fallback.x).toBeCloseTo(30, 0);
    } finally {
      await closeFixture(fixture);
    }
  });

  browserIt('supports pill-less active-target groups without injecting wrapper or indicator nodes', async () => {
    const fixture = await createFixture('folio-prototype-phase3-pillless-');
    try {
      const result = await mountPhase3Runtime(fixture.browser, {
        followActiveTarget: {
          fallbackTargetNodeId: 'home-link',
          motion: { easing: 'ease-out', durationMs: 120 },
        },
      });
      expect(result.childCount).toBe(2);
      await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.handle.setActiveStateId("about")',
      );
      await delay(80);
      const after = await fixture.browser.evaluate(`({
        childCount: window.__folioPhase3Runtime.root.children.length,
        indicatorExists: Boolean(window.__folioPhase3Runtime.root.querySelector('[data-node-id="nav-indicator"]')),
        frameCount: window.__folioPhase3Runtime.frames.length
      })`);
      expect(after.childCount).toBe(2);
      expect(after.indicatorExists).toBe(false);
      expect(after.frameCount).toBe(1);
    } finally {
      await closeFixture(fixture);
    }
  });

  browserIt('publishes numeric pointer channels with hysteresis and auto-idle without causing Preact renders', async () => {
    const fixture = await createFixture('folio-prototype-phase3-mouse-');
    try {
      await installPreactRenderCounter(fixture.browser);
      await mountPhase3Runtime(fixture.browser, {
        mouseTracking: {
          coordinateSpace: 'container',
          normalization: 'signed',
          deadzone: 0.04,
          hysteresis: { enter: 0.2, exit: 0.1 },
          idleTimeoutMs: 80,
          idleDecayMs: 180,
          smoothing: 1,
        },
      });
      const before = await fixture.browser.evaluate('window.__folioPhase3PreactRenderCount');
      const zones = await fixture.browser.evaluate(`(async () => {
        const runtime = window.__folioPhase3Runtime;
        const bounds = runtime.root.getBoundingClientRect();
        const send = async (signedX) => {
          const clientX = bounds.left + ((signedX + 1) / 2) * bounds.width;
          const clientY = bounds.top + bounds.height / 2;
          window.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY }));
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return window.__folioPhase3Channels;
        };
        const values = [];
        values.push((await send(0.19))['pointer.zoneX']);
        values.push((await send(0.21))['pointer.zoneX']);
        values.push((await send(0.15))['pointer.zoneX']);
        values.push((await send(0.09))['pointer.zoneX']);
        return values;
      })()`);
      expect(zones).toEqual([0, 1, 1, 0]);

      await delay(340);
      const final = await fixture.browser.evaluate(`({
        channels: window.__folioPhase3Channels,
        renderCount: window.__folioPhase3PreactRenderCount
      })`);
      expect(Math.abs(final.channels['pointer.nx'])).toBeLessThan(0.02);
      expect(final.channels['pointer.idleMs']).toBeGreaterThan(80);
      expect(final.channels['pointer.zoneX']).toBe(0);
      expect(final.renderCount).toBe(before);
    } finally {
      await closeFixture(fixture);
    }
  });

  browserIt('resolves parent state and allowlisted numeric channels into isolated sibling instance snapshots', async () => {
    const fixture = await createFixture('folio-prototype-phase3-inheritance-');
    try {
      const result = await fixture.browser.evaluate(`(async () => {
        const { resolvePrototypeParentScopeInheritance } =
          await import('/src/engines/prototype/prototypeScopeInheritance.ts');
        const inheritance = {
          source: 'immediate-parent',
          inheritActiveState: true,
          stateMap: { expanded: 'open' },
          channels: ['pointer.nx'],
          precedence: 'local-wins',
        };
        const parent = {
          instancePath: 'page:home',
          activeStateId: 'expanded',
          channels: { 'pointer.nx': 0.6, secret: 99 },
          ancestry: [],
        };
        const first = resolvePrototypeParentScopeInheritance({
          childInstancePath: 'page:home/heroA',
          childStateIds: new Set(['closed', 'open']),
          defaultStateId: 'closed',
          localChannels: {},
          parent,
          inheritance,
        });
        const second = resolvePrototypeParentScopeInheritance({
          childInstancePath: 'page:home/heroB',
          childStateIds: new Set(['closed', 'open']),
          defaultStateId: 'closed',
          localActiveStateId: 'closed',
          localChannels: { 'pointer.nx': -0.4 },
          parent,
          inheritance,
        });
        return {
          first: { activeStateId: first.activeStateId, channels: first.channels },
          second: { activeStateId: second.activeStateId, channels: second.channels },
          shared: first.channels === second.channels,
        };
      })()`);
      expect(result.first.activeStateId).toBe('open');
      expect(result.first.channels).toEqual({ 'pointer.nx': 0.6 });
      expect(result.second.activeStateId).toBe('closed');
      expect(result.second.channels).toEqual({ 'pointer.nx': -0.4 });
      expect(result.shared).toBe(false);
    } finally {
      await closeFixture(fixture);
    }
  });


  browserIt('subscribes to parent runtime context per instance and lets a local child state override later parent updates', async () => {
    const fixture = await createFixture('folio-prototype-phase3-parent-runtime-');
    try {
      await mountPhase3Runtime(fixture.browser, {
        instancePath: 'page:home/instance:heroA',
        parentInheritance: {
          source: 'immediate-parent',
          inheritActiveState: true,
          stateMap: { expanded: 'about', collapsed: 'home' },
          channels: ['pointer.nx'],
          precedence: 'local-wins',
        },
        parentContext: {
          instancePath: 'page:home',
          activeStateId: 'expanded',
          channels: { 'pointer.nx': 0.6, privateChannel: 99 },
          ancestry: [],
        },
      });
      await waitFor(fixture.browser,
        'window.__folioPhase3Contexts.at(-1)?.activeStateId === "about" && window.__folioPhase3Channels?.["pointer.nx"] === 0.6',
        'parent state and allowlisted channel are inherited');
      const first = await fixture.browser.evaluate('window.__folioPhase3Runtime.handle.getRuntimeContext()');
      expect(first.instancePath).toBe('page:home/instance:heroA');
      expect(first.activeStateId).toBe('about');
      expect(first.channels['pointer.nx']).toBe(0.6);
      expect(first.channels.privateChannel).toBeUndefined();

      await fixture.browser.evaluate(`window.__folioPhase3Runtime.handle.setParentContext({
        instancePath: 'page:home',
        activeStateId: 'collapsed',
        channels: { 'pointer.nx': 0.8, privateChannel: -1 },
        ancestry: []
      })`);
      await waitFor(fixture.browser,
        'window.__folioPhase3Runtime.handle.getRuntimeContext().activeStateId === "home" && window.__folioPhase3Channels["pointer.nx"] === 0.8',
        'parent updates propagate state and allowlisted channels');

      await fixture.browser.evaluate(`window.__folioPhase3Runtime.handle.setActiveStateId('about');
        window.__folioPhase3Runtime.handle.setParentContext({
          instancePath: 'page:home',
          activeStateId: 'collapsed',
          channels: { 'pointer.nx': -0.25 },
          ancestry: []
        })`);
      await waitFor(fixture.browser,
        'window.__folioPhase3Runtime.handle.getRuntimeContext().channels["pointer.nx"] === -0.25',
        'parent numeric channel continues to propagate after local state override');
      const final = await fixture.browser.evaluate('window.__folioPhase3Runtime.handle.getRuntimeContext()');
      expect(final.activeStateId).toBe('about');
      expect(final.channels['pointer.nx']).toBe(-0.25);
    } finally {
      await closeFixture(fixture);
    }
  }, 15000);

  browserIt('honors live prefers-reduced-motion changes for a follower-only scope', async () => {
    const fixture = await createFixture('folio-prototype-phase3-reduced-motion-');
    try {
      await fixture.browser.evaluate(`(() => {
        const listeners = new Set();
        const media = {
          matches: false,
          media: '(prefers-reduced-motion: reduce)',
          addEventListener(type, listener) { if (type === 'change') listeners.add(listener); },
          removeEventListener(type, listener) { if (type === 'change') listeners.delete(listener); },
          addListener(listener) { listeners.add(listener); },
          removeListener(listener) { listeners.delete(listener); },
        };
        window.matchMedia = () => media;
        window.__folioPhase3SetReducedMotion = (matches) => {
          media.matches = matches;
          for (const listener of [...listeners]) listener({ matches, media: media.media });
        };
      })()`);
      await mountPhase3Runtime(fixture.browser, {
        followActiveTarget: {
          indicatorNodeId: 'nav-indicator',
          fallbackTargetNodeId: 'home-link',
          motion: { easing: 'linear', durationMs: 600 },
        },
      });
      await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.handle.setActiveStateId("about")',
      );
      await delay(40);
      await fixture.browser.evaluate('window.__folioPhase3SetReducedMotion(true)');
      await waitFor(fixture.browser,
        'window.__folioPhase3Runtime.frames.at(-1)?.["nav-indicator"]?.x > 218',
        'live reduced-motion preference snaps the follower to its target');
      const follower = await fixture.browser.evaluate(
        'window.__folioPhase3Runtime.frames.at(-1)["nav-indicator"]',
      );
      expect(follower.x).toBeCloseTo(220, 0);
    } finally {
      await closeFixture(fixture);
    }
  });

  browserIt('stops the pointer listener and cancels the active RAF loop when the runtime render gate disposes', async () => {
    const fixture = await createFixture('folio-prototype-phase3-cleanup-');
    try {
      await fixture.browser.evaluate(`(() => {
        const originalAdd = window.addEventListener.bind(window);
        const originalRemove = window.removeEventListener.bind(window);
        const originalRaf = window.requestAnimationFrame.bind(window);
        const originalCancel = window.cancelAnimationFrame.bind(window);
        const activeRafs = new Set();
        const listenerWrappers = new WeakMap();
        const audit = {
          added: [], removed: [], activeRafs,
          pointerMoveEvents: 0, lastPointer: null,
          rafRequests: 0, rafExecutions: 0, rafCancellations: 0,
        };
        window.__folioPhase3ListenerAudit = audit;
        window.addEventListener = (type, listener, options) => {
          if (type === 'pointermove') {
            audit.added.push(type);
            const wrapped = function (event) {
              audit.pointerMoveEvents += 1;
              audit.lastPointer = { clientX: event.clientX, clientY: event.clientY };
              return listener.call(this, event);
            };
            listenerWrappers.set(listener, wrapped);
            return originalAdd(type, wrapped, options);
          }
          if (type === 'blur') audit.added.push(type);
          return originalAdd(type, listener, options);
        };
        window.removeEventListener = (type, listener, options) => {
          if (type === 'pointermove' || type === 'blur') audit.removed.push(type);
          return originalRemove(type, listenerWrappers.get(listener) ?? listener, options);
        };
        window.requestAnimationFrame = (callback) => {
          audit.rafRequests += 1;
          let id = 0;
          id = originalRaf((time) => {
            activeRafs.delete(id);
            audit.rafExecutions += 1;
            callback(time);
          });
          activeRafs.add(id);
          return id;
        };
        window.cancelAnimationFrame = (id) => {
          if (activeRafs.delete(id)) audit.rafCancellations += 1;
          return originalCancel(id);
        };
      })()`);
      await mountPhase3Runtime(fixture.browser, {
        mouseTracking: {
          coordinateSpace: 'container',
          normalization: 'signed',
          deadzone: 0.04,
          hysteresis: { enter: 0.2, exit: 0.1 },
          // Keep the pending frame alive long enough to inspect and dispose it deterministically.
          idleTimeoutMs: 5000,
          idleDecayMs: 1000,
          smoothing: 0.5,
        },
      });
      const pointerDispatch = await fixture.browser.evaluate(`(() => {
        const bounds = window.__folioPhase3Runtime.root.getBoundingClientRect();
        window.dispatchEvent(new PointerEvent('pointermove', {
          clientX: bounds.left + bounds.width * 0.9,
          clientY: bounds.top + bounds.height * 0.5,
        }));
        // RAF callbacks cannot run until this synchronous evaluation yields, so
        // this captures the real pending request without polling between frames.
        return {
          pointerMoveEvents: window.__folioPhase3ListenerAudit.pointerMoveEvents,
          rafRequests: window.__folioPhase3ListenerAudit.rafRequests,
          activeRafCount: window.__folioPhase3ListenerAudit.activeRafs.size,
        };
      })()`);
      expect(pointerDispatch.pointerMoveEvents).toBe(1);
      expect(pointerDispatch.rafRequests).toBeGreaterThan(0);
      expect(pointerDispatch.activeRafCount).toBeGreaterThan(0);
      await fixture.browser.evaluate(`(() => {
        window.__folioPhase3Runtime.handle.dispose();
      })()`);
      const audit = await fixture.browser.evaluate(`({
        added: window.__folioPhase3ListenerAudit.added,
        removed: window.__folioPhase3ListenerAudit.removed,
        pointerMoveEvents: window.__folioPhase3ListenerAudit.pointerMoveEvents,
        rafRequests: window.__folioPhase3ListenerAudit.rafRequests,
        rafCancellations: window.__folioPhase3ListenerAudit.rafCancellations,
        activeRafCount: window.__folioPhase3ListenerAudit.activeRafs.size
      })`);
      expect(audit.added).toContain('pointermove');
      expect(audit.removed).toContain('pointermove');
      expect(audit.pointerMoveEvents).toBe(1);
      expect(audit.rafRequests).toBeGreaterThan(0);
      expect(audit.rafCancellations).toBeGreaterThan(0);
      expect(audit.activeRafCount).toBe(0);
    } finally {
      await closeFixture(fixture);
    }
  }, 30_000);
});


async function mountUniversalActiveTargetHarness(browser, settings = {}) {
  const encoded = JSON.stringify(settings);
  return browser.evaluate(`(async () => {
    const settings = ${encoded};
    const ns = 'http://www.w3.org/2000/svg';
    const root = document.createElementNS(ns, 'svg');
    root.setAttribute('viewBox', '0 0 640 360');
    root.setAttribute('width', '640');
    root.setAttribute('height', '360');
    root.setAttribute('data-workspace', 'main');
    Object.assign(root.style, {
      position: 'fixed', left: '0', top: '0', width: '640px', height: '360px',
      overflow: 'visible', zIndex: '99999', pointerEvents: 'auto',
    });
    const nodeDefs = [
      { id: 'bar', x: 0, y: 80, width: 640, height: 60 },
      { id: 'nav-1', x: 40, y: 80, width: 64, height: 32 },
      { id: 'nav-2', x: 200, y: settings.vertical ? 180 : 80, width: 130, height: settings.vertical ? 60 : 32 },
      { id: 'nav-3', x: 360, y: 80, width: 72, height: 32 },
      { id: 'nav-4', x: 500, y: 150, width: 80, height: 32 },
      {
        id: 'indicator',
        x: 40,
        y: settings.vertical ? 100 : 110,
        width: settings.vertical ? 20 : 24,
        height: settings.vertical ? 20 : 24,
      },
    ];
    const makeNode = (item) => ({
      id: item.id,
      name: item.id,
      type: 'rect',
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: {
        fill: item.id === 'indicator' ? '#ffbb22' : item.id === 'bar' ? '#222222' : '#333333',
        stroke: '#00000000',
        strokeWidth: 0,
        radius: item.id === 'indicator' ? 12 : item.id === 'nav-2' ? 8 : 0,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        fillRule: 'nonzero',
      },
      ...(item.id === 'bar'
        ? { clipMaskBaseId: 'indicator', clipMaskMode: 'outside' }
        : {}),
    });

    document.body.appendChild(root);
    const { createEmptyDocument } = await import('/src/core/document/factory.ts');
    const doc = createEmptyDocument('Universal Active Target Browser');
    doc.id = settings.vertical ? 'vertical-active-target-document' : 'horizontal-active-target-document';
    doc.width = 640;
    doc.height = 360;
    doc.nodes = nodeDefs.map(makeNode);
    const resourceUrls = performance.getEntriesByType('resource').map((entry) => entry.name);
    const preactUrl = resourceUrls.find((url) => /\\/node_modules\\/\.vite\\/deps\\/preact\\.js(?:\\?|$)/.test(url));
    if (!preactUrl) throw new Error('The Vite-prebundled Preact module was not observed.');
    const preact = await import(preactUrl);
    const { DocumentArtworkContent } = await import('/src/engines/canvas/artwork.tsx');
    preact.render(preact.h(DocumentArtworkContent, {
      document: doc,
      components: [],
      assets: [],
      maskPrefix: 'universal-active-target-mask',
      includeOffCanvasNodes: true,
    }), root);
    window.__folioUniversalMountRenderCount = window.__folioPhase3PreactRenderCount;
    const wrappers = new Map(nodeDefs.map((item) => {
      const wrapper = root.querySelector('[data-node-id="' + item.id + '"]');
      if (wrapper) wrapper.id = item.id + '-wrapper';
      return [item.id, wrapper];
    }));
    const outsideMask = Array.from(root.querySelectorAll('[mask]'))
      .find((element) => (element.getAttribute('mask') ?? '').includes('outside'));
    if (!outsideMask) throw new Error('DocumentArtworkContent did not emit an outside SVG mask.');
    const scopeId = settings.vertical ? 'page:vertical-active-target' : 'page:horizontal-active-target';
    const state = (id, layer, targetNodeId, propertyOverrides = {}) => ({
      id, name: id, layer, activeTargetNodeId: targetNodeId,
      propertyOverrides, addedNodeIds: [], graphPosition: { x: 0, y: 0 },
    });
    const scope = {
      schemaVersion: 1,
      scopeId,
      scopeKind: 'page',
      initialStateId: 'home',
      states: {
        home: state('home', 'base', 'nav-1', {
          'nav-1': { visualOffset: { x: 0, y: -8 }, fill: '#ff3366' },
        }),
        about: state('about', 'modifier', 'nav-2', {
          'nav-1': { visualOffset: { x: 0, y: 0 }, fill: '#333333' },
          'nav-2': { visualOffset: { x: 0, y: -8 }, fill: '#ff3366' },
        }),
        services: state('services', 'modifier', 'nav-3', {
          'nav-2': { visualOffset: { x: 0, y: 0 }, fill: '#333333' },
          'nav-3': { visualOffset: { x: 0, y: -8 }, fill: '#ff3366' },
        }),
        contact: state('contact', 'modifier', 'nav-4', {
          'nav-3': { visualOffset: { x: 0, y: 0 }, fill: '#333333' },
          'nav-4': { visualOffset: { x: 0, y: -8 }, fill: '#ff3366' },
        }),
      },
      transitions: {},
      activeTargetBindings: [
        { itemNodeId: 'nav-1', targetStateId: 'home', trigger: 'click' },
        { itemNodeId: 'nav-2', targetStateId: 'about', trigger: 'click' },
        { itemNodeId: 'nav-3', targetStateId: 'services', trigger: 'click' },
        { itemNodeId: 'nav-4', targetStateId: 'contact', trigger: 'click' },
      ],
      followActiveTarget: settings.follow ?? {
        indicatorNodeId: 'indicator',
        fallbackTargetNodeId: 'nav-1',
        followAxis: 'x',
        widthMode: 'fixed',
        heightMode: 'fixed',
        fixedWidth: 24,
        fixedHeight: 24,
        anchorX: 'center',
        matchBorderRadius: false,
        motion: { easing: 'linear', durationMs: 0 },
      },
    };
    const {
      attachPrototypePhase3Runtime,
    } = await import('/src/engines/prototype/prototypePhase3Runtime.ts');
    const {
      getCanvasAnimationFrameScopeKey,
      subscribeCanvasAnimationFrame,
    } = await import('/src/engines/canvas/animationFrameBridge.ts');
    const { applyCanvasAnimationFrameToSvg } =
      await import('/src/engines/canvas/animationFrameDom.ts');
    const [eventEvaluator, transitionAnimation, layerTransition, interactionBridge] = await Promise.all([
      import('/src/engines/prototype/scopeEventEvaluator.ts'),
      import('/src/engines/prototype/scopeTransitionAnimation.ts'),
      import('/src/engines/prototype/layerTransition.ts'),
      import('/src/engines/prototype/prototypeInteractionBridge.ts'),
    ]);
    const frameScopeKey = getCanvasAnimationFrameScopeKey('main', doc.id);
    const frameRecords = [];
    let lastPatch = Promise.resolve();
    const unsubscribe = subscribeCanvasAnimationFrame(frameScopeKey, (frame) => {
      if (!frame?.nodeOverrides) return;
      frameRecords.push({ ...frame.nodeOverrides });
      lastPatch = applyCanvasAnimationFrameToSvg(root, doc, frame);
      void lastPatch.catch((error) => { window.__folioUniversalPatchError = String(error); });
    });
    const handle = attachPrototypePhase3Runtime({
      scopeId,
      scope,
      document: doc,
      workspace: 'main',
      root,
    });
    const memory = { mode: 'interact', editPreviewStateId: null, autoRevealNodeIds: [] };
    const currentStateByScopeRef = { current: new Map([[scopeId, 'home']]) };
    const animationFrameIdsByScopeRef = { current: new Map() };
    const hoverOriginsByScopeRef = { current: new Map() };
    const runtime = {
      resolvePrototypeScopeTransition: eventEvaluator.resolvePrototypeScopeTransition,
      resolvePrototypeScopeAction: eventEvaluator.resolvePrototypeScopeAction,
      resolvePrototypeScrollTransition: eventEvaluator.resolvePrototypeScrollTransition,
      createPrototypeScopeAnimationTracks: transitionAnimation.createPrototypeScopeAnimationTracks,
      samplePrototypeScopeAnimationTracks: transitionAnimation.samplePrototypeScopeAnimationTracks,
      evaluateLayerTransitionProgress: layerTransition.evaluateLayerTransitionProgress,
    };
    const runnerOptions = {
      currentStateByScopeRef,
      animationFrameIdsByScopeRef,
      getMemory: () => memory,
      resolveStateOverrides: (activeScope, stateId) => activeScope.states[stateId].propertyOverrides,
      mergeNodeOverrides: (...sources) => Object.assign({}, ...sources.filter(Boolean)),
      cancelScopeAnimation: (id) => {
        const current = animationFrameIdsByScopeRef.current.get(id);
        if (current !== undefined) cancelAnimationFrame(current);
        animationFrameIdsByScopeRef.current.delete(id);
      },
      commitPreviewState: (id, stateId) => currentStateByScopeRef.current.set(id, stateId),
      setScopeAnimationVisibilityOverrides: () => {},
      setScopeRuntimeStateOverrides: () => {},
    };
    const runScopeTransition = (
      id, activeScope, activeDocument, workspace, ambientOverrides,
      fromStateId, toStateId, transition, transitionRuntime, instancePath, frameDocument,
    ) => {
      handle.setActiveStateId(toStateId);
      interactionBridge.runPrototypeScopeTransition(runnerOptions, {
        scopeId: id, scope: activeScope, document: activeDocument, workspace,
        ambientOverrides, fromStateId, toStateId, transition, runtime: transitionRuntime,
        ...(instancePath ? { instancePath } : {}),
        ...(frameDocument ? { frameDocument } : {}),
      });
    };
    const dispatch = (nodeId) => interactionBridge.dispatchPrototypeScopeEvent({
      scopeId,
      scope,
      document: doc,
      workspace: 'main',
      ambientOverrides: {},
      event: { type: 'click', nodePath: [nodeId] },
      components: [],
      getMemory: () => memory,
      hoverOriginsByScopeRef,
      loadRuntime: () => Promise.resolve(runtime),
      currentStateForScope: (id) => currentStateByScopeRef.current.get(id) ?? 'home',
      runScopeTransition,
      setOverlayVisibility: () => {},
      closeOverlayVisibility: () => {},
    });
    for (const nodeId of ['nav-1', 'nav-2', 'nav-3', 'nav-4']) {
      wrappers.get(nodeId).addEventListener('click', () => dispatch(nodeId));
    }
    window.__folioUniversal = {
      root, doc, scope, handle, wrappers, frameRecords, dispatch, outsideMask,
      currentStateByScopeRef, unsubscribe,
      get lastPatch() { return lastPatch; },
    };
    await lastPatch;
    return {
      scopeId,
      activeTargetBindings: scope.activeTargetBindings.length,
      followerBounds: wrappers.get('indicator').getBoundingClientRect().toJSON(),
    };
  })()`);
}

describe('Prototype Phase 3 universal Active Target integration (real Chromium)', () => {
  browserIt('routes four horizontal navigation items, animates both icons, and moves the real outside mask with a fixed-size follower', async () => {
    const fixture = await createFixture('folio-universal-active-target-horizontal-');
    try {
      await installPreactRenderCounter(fixture.browser);
      await mountUniversalActiveTargetHarness(fixture.browser);
      await fixture.browser.evaluate(`document.querySelector('[data-node-id="nav-2"]').dispatchEvent(
        new MouseEvent('click', { bubbles: true })
      )`);
      await waitFor(
        fixture.browser,
        'window.__folioUniversal.currentStateByScopeRef.current.get("page:horizontal-active-target") === "about"',
        'active item binding selects the About state',
      );
      await waitFor(
        fixture.browser,
        'Math.abs(document.getElementById("indicator-wrapper").getBoundingClientRect().left - 253) < 1',
        'fixed indicator is horizontally centered on the 130px About item',
      );
      await waitFor(
        fixture.browser,
        'window.__folioUniversal.frameRecords.some((frame) => frame["nav-1"]?.transformChannels && frame["nav-2"]?.transformChannels && frame["nav-1"]?.fill && frame["nav-2"]?.fill)',
        'one animation frame contains old and new active icon tracks',
      );
      const result = await fixture.browser.evaluate(`(() => {
        const stage = window.__folioUniversal;
        const indicator = stage.wrappers.get('indicator');
        const bounds = indicator.getBoundingClientRect();
        const visibleTransform = indicator.querySelector('.canvas-node').getAttribute('transform');
        const maskTransform = stage.root.querySelector('mask [data-mask-base-id="indicator"]')?.getAttribute('transform') ?? null;
        const sample = stage.frameRecords.find((frame) =>
          frame['nav-1']?.transformChannels && frame['nav-2']?.transformChannels &&
          frame['nav-1']?.fill && frame['nav-2']?.fill
        );
        return {
          bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
          indicatorRadius: indicator.querySelector('[data-folio-anim-radius-target="true"]')?.getAttribute('rx') ?? null,
          visibleTransform,
          maskTransform,
          barMask: stage.outsideMask?.getAttribute('mask'),
          simultaneous: {
            old: sample?.['nav-1']?.transformChannels?.translateY,
            next: sample?.['nav-2']?.transformChannels?.translateY,
            oldFill: sample?.['nav-1']?.fill,
            nextFill: sample?.['nav-2']?.fill,
          },
          preactRenders: window.__folioPhase3PreactRenderCount,
          patchError: window.__folioUniversalPatchError ?? null,
        };
      })()`);
      expect(result.bounds.x).toBeCloseTo(253, 0);
      expect(result.bounds.y).toBeCloseTo(110, 0);
      expect(result.bounds.width).toBeCloseTo(24, 0);
      expect(result.bounds.height).toBeCloseTo(24, 0);
      expect(result.indicatorRadius).toBe('12');
      expect(result.visibleTransform).toBe(result.maskTransform);
      expect(result.barMask).toContain('outside');
      expect(result.simultaneous.old).toBeDefined();
      expect(result.simultaneous.next).toBeDefined();
      expect(result.simultaneous.oldFill).toBeDefined();
      expect(result.simultaneous.nextFill).toBeDefined();
      expect(result.patchError).toBeNull();
      expect(result.preactRenders).toBe(result.mountRenderCount);
    } finally {
      await fixture.browser.evaluate('window.__folioUniversal?.handle.dispose(); window.__folioUniversal?.unsubscribe();').catch(() => {});
      await closeFixture(fixture);
    }
  }, 30000);

  browserIt('locks the X axis and fixed width for a vertical sidebar while height follows the stacked target', async () => {
    const fixture = await createFixture('folio-universal-active-target-vertical-');
    try {
      const config = {
        indicatorNodeId: 'indicator',
        fallbackTargetNodeId: 'nav-1',
        followAxis: 'y',
        widthMode: 'fixed',
        heightMode: 'match',
        fixedWidth: 20,
        anchorX: 'start',
        matchBorderRadius: true,
        motion: { easing: 'linear', durationMs: 0 },
      };
      await mountUniversalActiveTargetHarness(fixture.browser, { vertical: true, follow: config });
      await fixture.browser.evaluate('window.__folioUniversal.handle.setActiveStateId("about")');
      await waitFor(
        fixture.browser,
        'Math.abs(document.getElementById("indicator-wrapper").getBoundingClientRect().top - 180) < 1',
        'sidebar follower reaches the About row on the Y axis',
      );
      const result = await fixture.browser.evaluate(`(() => {
        const stage = window.__folioUniversal;
        const indicator = stage.wrappers.get('indicator');
        const bounds = indicator.getBoundingClientRect();
        const visibleRadius = indicator.querySelector('[data-folio-anim-radius-target="true"]')?.getAttribute('rx');
        const maskRadius = stage.root.querySelector('mask [data-mask-base-id="indicator"] [data-folio-anim-radius-target="true"]')?.getAttribute('rx');
        const maskTransform = stage.root.querySelector('[data-mask-base-id="indicator"]')?.getAttribute('transform');
        const visibleTransform = indicator.querySelector('.canvas-node')?.getAttribute('transform');
        return {
          x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
          visibleRadius, maskRadius, visibleTransform, maskTransform,
        };
      })()`);
      expect(result.x).toBeCloseTo(40, 0);
      expect(result.y).toBeCloseTo(180, 0);
      expect(result.width).toBeCloseTo(20, 0);
      expect(result.height).toBeCloseTo(60, 0);
      expect(result.visibleRadius).toBe('8');
      expect(result.maskRadius).toBe('8');
      expect(result.maskTransform).toBe(result.visibleTransform);
    } finally {
      await fixture.browser.evaluate('window.__folioUniversal?.handle.dispose(); window.__folioUniversal?.unsubscribe();').catch(() => {});
      await closeFixture(fixture);
    }
  }, 30000);
});

describe('Prototype Workspace active-target Inspector (real Chromium)', () => {
  browserIt('edits active target, follower preset, indicator, item bindings, and transition sourceNodeId from the actual Inspector', async () => {
    const fixture = await createFixture('folio-universal-active-target-inspector-');
    try {
      const renderAudit = await installPreactRenderCounter(fixture.browser);
      await fixture.browser.evaluate(`(async () => {
        const urls = performance.getEntriesByType('resource').map((entry) => entry.name);
        const preactUrl = urls.find((url) => /\\/node_modules\\/\.vite\\/deps\\/preact\\.js(?:\\?|$)/.test(url));
        if (!preactUrl) throw new Error('The Vite-prebundled Preact module was not observed.');
        const preact = await import(preactUrl);
        const workspaceModule = await import('/src/app/workspace/PrototypeCanvasWorkspace.tsx');
        const { createEmptyDocument } = await import('/src/core/document/factory.ts');
        const { DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY } = await import('/src/app/workspace/prototypeScopeUiMemory.ts');
        const host = document.createElement('div');
        host.id = 'folio-universal-inspector-test-host';
        document.querySelector('.app-shell')?.appendChild(host);

        const node = (id, x, y) => ({
          id, name: id, type: 'rect', x, y, width: 48, height: 32, rotation: 0,
          opacity: 1, visible: true, locked: false,
          style: { fill: '#333333', stroke: 'none', strokeWidth: 0, radius: 0 },
        });
        const doc = createEmptyDocument('Inspector smoke');
        doc.id = 'inspector-smoke-document';
        doc.nodes = [
          node('nav-1', 20, 20),
          node('nav-2', 100, 20),
          node('indicator', 20, 60),
        ];
        const makeState = (id, layer) => ({
          id, name: id, layer, propertyOverrides: {}, addedNodeIds: [],
          graphPosition: { x: 0, y: 0 },
        });
        let scope = {
          schemaVersion: 1,
          scopeId: 'page:inspector-smoke',
          scopeKind: 'page',
          initialStateId: 'home',
          states: {
            home: makeState('home', 'base'),
            about: makeState('about', 'modifier'),
          },
          transitions: {
            edge: {
              id: 'edge',
              sourceStateId: 'home',
              sourceNodeId: 'nav-1',
              targetStateId: 'about',
              trigger: { type: 'click' },
              action: { type: 'setState', targetStateId: 'about' },
              motion: { easing: 'ease-out', durationMs: 180 },
            },
          },
        };
        let memory = {
          ...DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
          selectedStateId: 'about',
          selectedEdgeId: 'edge',
          inspectorOpen: true,
          dockExpanded: false,
        };
        const mutationLog = [];
        const applyMutation = (mutation) => {
          if (mutation.type === 'state.active-target.set') {
            const current = scope.states[mutation.stateId];
            const nextState = { ...current };
            if (mutation.nodeId === null) delete nextState.activeTargetNodeId;
            else nextState.activeTargetNodeId = mutation.nodeId;
            scope = { ...scope, states: { ...scope.states, [mutation.stateId]: nextState } };
          } else if (mutation.type === 'scope.follow-active-target.set') {
            const next = { ...scope };
            if (mutation.config) next.followActiveTarget = mutation.config;
            else delete next.followActiveTarget;
            scope = next;
          } else if (mutation.type === 'scope.active-target-bindings.set') {
            const states = { ...scope.states };
            for (const previous of scope.activeTargetBindings ?? []) {
              const state = states[previous.targetStateId];
              if (state?.activeTargetNodeId === previous.itemNodeId &&
                  !mutation.bindings.some((binding) => binding.targetStateId === previous.targetStateId)) {
                const cleaned = { ...state };
                delete cleaned.activeTargetNodeId;
                states[previous.targetStateId] = cleaned;
              }
            }
            for (const binding of mutation.bindings) {
              states[binding.targetStateId] = {
                ...states[binding.targetStateId],
                activeTargetNodeId: binding.itemNodeId,
              };
            }
            const next = { ...scope, states };
            if (mutation.bindings.length) next.activeTargetBindings = mutation.bindings;
            else delete next.activeTargetBindings;
            scope = next;
          } else if (mutation.type === 'transition.update') {
            scope = {
              ...scope,
              transitions: {
                ...scope.transitions,
                [mutation.transitionId]: { ...scope.transitions[mutation.transitionId], ...mutation.patch },
              },
            };
          }
        };
        const commandClient = {
          updatePrototypeScope: (_kind, _ownerId, mutation, description) => {
            mutationLog.push({ mutation, description });
            applyMutation(mutation);
            window.__folioInspectorHarness.render();
            return { status: 'applied' };
          },
        };
        const pages = [{ id: 'inspector-smoke-page', name: 'Home' }];
        const nodes = doc.nodes.map((item) => ({
          id: item.id, name: item.name, type: item.type,
          x: item.x, y: item.y, width: item.width, height: item.height,
          rotation: item.rotation, opacity: item.opacity,
          supportsFill: true, overlay: false,
        }));
        const props = () => ({
          scopeId: scope.scopeId,
          scopeKind: 'page',
          ownerId: 'inspector-smoke-page',
          activePageId: 'inspector-smoke-page',
          pages,
          document: doc,
          workspace: 'main',
          components: [],
          assets: [],
          scope,
          sharedViewport: { x: 0, y: 0, zoom: 1 },
          onSharedViewportChange: () => {},
          uiMemory: memory,
          onUiMemoryChange: (patch) => {
            memory = { ...memory, ...patch };
            window.__folioInspectorHarness.render();
          },
          nodes,
          commandClient,
          onClose: () => {},
          onNotice: () => {},
          zoom: 1,
          pan: { x: 0, y: 0 },
          onPanChange: () => {},
          onZoomChange: () => {},
        });
        const renderWorkspace = () => preact.render(
          preact.h(workspaceModule.PrototypeCanvasWorkspace, props()),
          host,
        );
        window.__folioInspectorHarness = {
          get scope() { return scope; },
          get memory() { return memory; },
          get mutations() { return mutationLog; },
          render: renderWorkspace,
          setSelectedEdge: (edgeId) => {
            memory = { ...memory, selectedEdgeId: edgeId, inspectorOpen: true };
            renderWorkspace();
          },
          cleanup: () => {
            preact.render(null, host);
            host.remove();
          },
        };
        renderWorkspace();
      })()`);
      await waitFor(fixture.browser,
        'document.querySelector("[data-testid=prototype-transition-source-node]")',
        'actual Prototype Transition Inspector mounts');
      await fixture.browser.evaluate(`(() => {
        const select = document.querySelector('[data-testid="prototype-transition-source-node"]');
        select.value = 'nav-2';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      const sourceMutation = await fixture.browser.evaluate(
        'window.__folioInspectorHarness.mutations.at(-1)',
      );
      expect(sourceMutation.mutation).toMatchObject({
        type: 'transition.update',
        transitionId: 'edge',
        patch: { sourceNodeId: 'nav-2' },
      });

      await fixture.browser.evaluate(
        'window.__folioInspectorHarness.setSelectedEdge(null)',
      );
      await waitFor(fixture.browser,
        'document.querySelector("[data-testid=prototype-active-target-inspector]")',
        'lazy Active Target Inspector mounts');
      await fixture.browser.evaluate(`(() => {
        const target = document.querySelector('[data-testid="prototype-active-target-state-node"]');
        target.value = 'nav-2';
        target.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(fixture.browser,
        'window.__folioInspectorHarness.scope.states.about.activeTargetNodeId === "nav-2"',
        'per-state active target is updated from Inspector');
      await fixture.browser.evaluate(`(() => {
        document.querySelector('[data-testid="prototype-follow-active-target-enabled"]').click();
      })()`);
      await waitFor(fixture.browser,
        'Boolean(window.__folioInspectorHarness.scope.followActiveTarget)',
        'follower is enabled from Inspector');
      await fixture.browser.evaluate(`(() => {
        document.querySelector('[data-testid="prototype-follow-preset-underline"]').click();
      })()`);
      await waitFor(fixture.browser,
        'window.__folioInspectorHarness.scope.followActiveTarget?.followAxis === "x" && window.__folioInspectorHarness.scope.followActiveTarget?.heightMode === "fixed"',
        'Underline preset updates the real scope');
      await fixture.browser.evaluate(`(() => {
        const indicator = document.querySelector('[data-testid="prototype-follow-indicator-node"]');
        indicator.value = 'indicator';
        indicator.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(fixture.browser,
        'window.__folioInspectorHarness.scope.followActiveTarget?.indicatorNodeId === "indicator"',
        'indicator node selection persists');
      await fixture.browser.evaluate(`(() => {
        document.querySelector('[data-testid="prototype-active-binding-add"]').click();
      })()`);
      await waitFor(fixture.browser,
        'window.__folioInspectorHarness.scope.activeTargetBindings?.length === 1',
        'an item binding is added from the Inspector');
      await fixture.browser.evaluate(`(() => {
        const item = document.querySelector('[data-testid="prototype-active-binding-item-0"]');
        item.value = 'indicator';
        item.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(fixture.browser,
        'window.__folioInspectorHarness.scope.activeTargetBindings[0]?.itemNodeId === "indicator"',
        'item binding can be reassigned in the Inspector');
      await fixture.browser.evaluate(`(() => {
        const trigger = document.querySelector('[data-testid="prototype-active-binding-trigger-0"]');
        trigger.value = 'hover';
        trigger.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      const result = await fixture.browser.evaluate(`(() => ({
        sourceNodeId: window.__folioInspectorHarness.scope.transitions.edge.sourceNodeId,
        activeTargetNodeId: window.__folioInspectorHarness.scope.states.about.activeTargetNodeId,
        follow: window.__folioInspectorHarness.scope.followActiveTarget,
        bindings: window.__folioInspectorHarness.scope.activeTargetBindings,
        renderCount: window.__folioPhase3PreactRenderCount,
      }))()`);
      expect(result.sourceNodeId).toBe('nav-2');
      expect(result.activeTargetNodeId).toBe('nav-2');
      expect(result.follow.indicatorNodeId).toBe('indicator');
      expect(result.follow.followAxis).toBe('x');
      expect(result.follow.widthMode).toBe('match');
      expect(result.follow.heightMode).toBe('fixed');
      expect(result.follow.anchorY).toBe('end');
      expect(result.bindings).toHaveLength(1);
      expect(result.bindings[0].itemNodeId).toBe('indicator');
      expect(result.bindings[0].trigger).toBe('hover');
      expect(result.renderCount).toBeGreaterThan(renderAudit.initialCount);
    } finally {
      await fixture.browser.evaluate('window.__folioInspectorHarness?.cleanup();').catch(() => {});
      await closeFixture(fixture);
    }
  }, 30000);
});
