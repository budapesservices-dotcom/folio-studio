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

async function mountBoundActiveTargetScene(browser, settings) {
  return browser.evaluate('(' + (async function mount(options) {
    const ns = 'http://www.w3.org/2000/svg';
    const root = document.createElementNS(ns, 'svg');
    root.setAttribute('viewBox', '0 0 900 620');
    root.setAttribute('width', '900');
    root.setAttribute('height', '620');
    Object.assign(root.style, {
      position: 'absolute', left: '0px', top: '0px',
      width: '900px', height: '620px', overflow: 'visible',
    });
    root.dataset.workspace = 'component';
    document.body.appendChild(root);

    const factory = await import('/src/core/document/factory.ts');
    const { attachPrototypePhase3Runtime } = await import('/src/engines/prototype/prototypePhase3Runtime.ts');
    const { subscribeCanvasAnimationFrame, publishCanvasAnimationFrame, getCanvasAnimationFrameScopeKey } =
      await import('/src/engines/canvas/animationFrameBridge.ts');
    const { applyCanvasAnimationFrameToSvg } = await import('/src/engines/canvas/animationFrameDom.ts');
    const { MemoDocumentMaskDefs, buildOutsideMaskElementId } = await import('/src/engines/canvas/artwork.tsx');
    const [eventEvaluator, layerTransition, transitionAnimation, interactionBridge] = await Promise.all([
      import('/src/engines/prototype/scopeEventEvaluator.ts'),
      import('/src/engines/prototype/layerTransition.ts'),
      import('/src/engines/prototype/scopeTransitionAnimation.ts'),
      import('/src/engines/prototype/prototypeInteractionBridge.ts'),
    ]);

    const addNode = (spec) => {
      const node = factory.createRectNode();
      Object.assign(node, {
        id: spec.id,
        name: spec.name || spec.id,
        x: spec.x,
        y: spec.y,
        width: spec.width,
        height: spec.height,
        style: {
          ...node.style,
          fill: spec.fill || '#555555',
          radius: spec.radius || 0,
        },
      });
      const group = document.createElementNS(ns, 'g');
      group.setAttribute('data-node-id', spec.id);
      group.setAttribute('class', 'canvas-node');
      const rect = document.createElementNS(ns, 'rect');
      for (const [key, value] of Object.entries({
        x: spec.x, y: spec.y, width: spec.width, height: spec.height,
        fill: spec.fill || '#555555', rx: spec.radius || 0,
      })) rect.setAttribute(key, String(value));
      rect.setAttribute('data-folio-anim-fill-target', 'true');
      rect.setAttribute('data-folio-anim-stroke-target', 'true');
      rect.setAttribute('data-folio-anim-radius-target', 'true');
      group.appendChild(rect);
      root.appendChild(group);
      return { node, group, rect };
    };

    const records = options.nodes.map(addNode);
    const byId = new Map(records.map((entry) => [entry.node.id, entry]));
    const indicator = byId.get(options.indicator.id);
    if (!indicator) throw new Error('The configured follower node must be in the SVG fixture.');

    // Build the same outside-mask AST contract as a real clipped layer in FOLIO.
    const barNode = factory.createRectNode();
    Object.assign(barNode, {
      id: 'dynamic-notch-bar',
      name: 'Dynamic Notch Bar',
      x: 20, y: 260, width: 840, height: 90,
      clipMaskBaseId: options.indicator.id,
      clipMaskMode: 'outside',
      style: { ...barNode.style, fill: '#334455' },
    });
    const runtimeNodes = [...records.map((entry) => entry.node), barNode];
    const runtimeNodeById = new Map(runtimeNodes.map((node) => [node.id, node]));
    const runtimeDocument = {
      ...factory.createEmptyDocument('Active Target Browser Fixture'),
      id: 'active-target-browser-document',
      nodes: runtimeNodes,
      rigs: [],
    };
    const maskPrefix = 'prototype-dynamic-notch';
    const defs = document.createElementNS(ns, 'defs');
    const resourceUrls = performance.getEntriesByType('resource').map((entry) => entry.name);
    const preactUrl = resourceUrls.find((url) => url.includes('/node_modules/.vite/deps/preact.js'));
    if (!preactUrl) throw new Error('The Vite-prebundled Preact runtime was not observed in Chromium.');
    const preact = await import(preactUrl);
    preact.render(preact.h(MemoDocumentMaskDefs, {
      nodes: runtimeNodes,
      width: runtimeDocument.width,
      height: runtimeDocument.height,
      components: [],
      maskPrefix,
      nodeById: runtimeNodeById,
      includeOffCanvasNodes: true,
    }), defs);
    root.insertBefore(defs, root.firstChild);
    const maskId = buildOutsideMaskElementId(maskPrefix, options.indicator.id);
    const mask = defs.querySelector('#' + maskId);
    const maskIndicator = defs.querySelector(
      '[data-folio-mask-base-shape="true"][data-mask-base-id="' + options.indicator.id + '"]',
    );
    if (!mask || !maskIndicator) {
      throw new Error('DocumentMaskDefs did not emit the expected dynamic outside-mask silhouette.');
    }
    const cutoutBar = document.createElementNS(ns, 'rect');
    cutoutBar.setAttribute('x', '20');
    cutoutBar.setAttribute('y', '260');
    cutoutBar.setAttribute('width', '840');
    cutoutBar.setAttribute('height', '90');
    cutoutBar.setAttribute('fill', '#334455');
    cutoutBar.setAttribute('mask', 'url(#' + maskId + ')');
    root.appendChild(cutoutBar);

    const states = {};
    for (const state of options.states) {
      states[state.id] = {
        id: state.id,
        name: state.name || state.id,
        layer: state.layer,
        propertyOverrides: state.propertyOverrides || {},
        addedNodeIds: [],
        ...(state.activeTargetNodeId ? { activeTargetNodeId: state.activeTargetNodeId } : {}),
        graphPosition: { x: 0, y: 0 },
      };
    }
    const scope = {
      schemaVersion: 1,
      scopeId: 'component:active-target-nav',
      scopeKind: 'component',
      initialStateId: options.initialStateId,
      states,
      transitions: {},
      activeTargetBindings: options.bindings || [],
      ...(options.followActiveTarget ? { followActiveTarget: options.followActiveTarget } : {}),
    };
    const frameScopeKey = getCanvasAnimationFrameScopeKey('component', runtimeDocument.id);
    const patchJobs = [];
    const unsubscribe = subscribeCanvasAnimationFrame(frameScopeKey, (frame) => {
      if (frame) patchJobs.push(applyCanvasAnimationFrameToSvg(root, runtimeDocument, frame));
    });
    let currentStateId = options.initialStateId;
    let handle = null;
    const eventRuntime = {
      evaluateLayerTransitionProgress: layerTransition.evaluateLayerTransitionProgress,
      createPrototypeScopeAnimationTracks: transitionAnimation.createPrototypeScopeAnimationTracks,
      samplePrototypeScopeAnimationTracks: transitionAnimation.samplePrototypeScopeAnimationTracks,
      resolvePrototypeScopeTransition: eventEvaluator.resolvePrototypeScopeTransition,
      resolvePrototypeActiveTargetBinding: eventEvaluator.resolvePrototypeActiveTargetBinding,
      resolvePrototypeScopeAction: eventEvaluator.resolvePrototypeScopeAction,
      resolvePrototypeScrollTransition: eventEvaluator.resolvePrototypeScrollTransition,
    };
    const memory = { mode: 'interact', editPreviewStateId: null, autoRevealNodeIds: [] };
    const hoverOriginsByScopeRef = { current: new Map() };
    const scheduleTransition = (fromStateId, toStateId, transition, activeTargetNodeId) => {
      currentStateId = toStateId;
      handle && handle.setActiveStateId(toStateId, activeTargetNodeId);
      const fromState = scope.states[fromStateId];
      const toState = scope.states[toStateId];
      if (!fromState || !toState) return;
      const tracks = transitionAnimation.createPrototypeScopeAnimationTracks(runtimeDocument, fromState, toState);
      const duration = transition.motion.durationMs;
      const startedAt = performance.now();
      const tick = (now) => {
        const raw = duration <= 0 ? 1 : Math.min(1, (now - startedAt) / duration);
        const eased = layerTransition.evaluateLayerTransitionProgress(raw, transition.motion.easing, transition.motion.spring, duration);
        const overrides = transitionAnimation.samplePrototypeScopeAnimationTracks(tracks, eased, raw);
        publishCanvasAnimationFrame(frameScopeKey, 'prototype', {
          document: runtimeDocument,
          rigs: null,
          nodeOverrides: overrides,
        });
        if (raw < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    };
    const dispatch = (type, nodeId) => {
      interactionBridge.dispatchPrototypeScopeEvent({
        scopeId: scope.scopeId,
        scope,
        document: runtimeDocument,
        workspace: 'component',
        ambientOverrides: {},
        event: { type, nodePath: [nodeId] },
        components: [],
        getMemory: () => memory,
        hoverOriginsByScopeRef,
        loadRuntime: async () => eventRuntime,
        currentStateForScope: () => currentStateId,
        runScopeTransition: (
          _scopeId, _scope, _document, _workspace, _ambient,
          fromStateId, toStateId, transition, _runtime,
          _instancePath, _frameDocument, activeTargetNodeId,
        ) => scheduleTransition(fromStateId, toStateId, transition, activeTargetNodeId),
        setOverlayVisibility: () => undefined,
        closeOverlayVisibility: () => undefined,
      });
    };
    root.addEventListener('click', (event) => {
      const node = event.target instanceof Element ? event.target.closest('[data-node-id]') : null;
      if (node) dispatch('click', node.getAttribute('data-node-id'));
    });
    handle = attachPrototypePhase3Runtime({
      scopeId: scope.scopeId,
      scope,
      document: runtimeDocument,
      workspace: 'component',
      root,
    });
    window.__folioActiveTargetScene = {
      root, scope, runtimeDocument, records, byId, indicator, maskIndicator, cutoutBar, maskId,
      handle, dispatch, get currentStateId() { return currentStateId; },
      async flushPatches() { await Promise.all(patchJobs.splice(0)); },
      dispose() { unsubscribe(); handle && handle.dispose(); },
    };
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(patchJobs.splice(0));
    return {
      rootRect: root.getBoundingClientRect().toJSON(),
      initialStateId: currentStateId,
      indicatorBounds: indicator.group.getBoundingClientRect().toJSON(),
      hasDynamicMask: Boolean(root.querySelector('mask#' + maskId + ' [data-folio-mask-base-shape]')),
    };
  }).toString().replaceAll('__vite_ssr_dynamic_import__', 'import') + ')(' + JSON.stringify(settings) + ')');
}
describe('Prototype Canvas Phase 3 runtime (real Chromium)', () => {
  browserIt('tracks four bound navbar items with a fixed dot and live transparent cutout in one component scope', async () => {
    const fixture = await createFixture('folio-prototype-active-target-navbar-');
    try {
      await installPreactRenderCounter(fixture.browser);
      const result = await mountBoundActiveTargetScene(fixture.browser, {
        indicator: { id: 'nav-indicator', x: 40, y: 180, width: 24, height: 24, radius: 12 },
        nodes: [
          { id: 'nav-home', x: 50, y: 80, width: 100, height: 50, fill: '#555555' },
          { id: 'nav-search', x: 220, y: 80, width: 130, height: 50, fill: '#555555' },
          { id: 'nav-saved', x: 390, y: 80, width: 100, height: 50, fill: '#555555' },
          { id: 'nav-profile', x: 560, y: 80, width: 100, height: 50, fill: '#555555' },
          { id: 'nav-indicator', x: 40, y: 180, width: 24, height: 24, radius: 12, fill: '#ff6b35' },
        ],
        initialStateId: 'home',
        states: [
          { id: 'home', layer: 'base', activeTargetNodeId: 'nav-home', propertyOverrides: {
            'nav-home': { y: 68, fill: '#ff6b35' },
            'nav-search': { y: 80, fill: '#555555' },
          } },
          { id: 'search', layer: 'modifier', activeTargetNodeId: 'nav-search', propertyOverrides: {
            'nav-home': { y: 80, fill: '#555555' },
            'nav-search': { y: 68, fill: '#ff6b35' },
          } },
          { id: 'saved', layer: 'modifier', activeTargetNodeId: 'nav-saved', propertyOverrides: {
            'nav-search': { y: 80, fill: '#555555' },
            'nav-saved': { y: 68, fill: '#ff6b35' },
          } },
          { id: 'profile', layer: 'modifier', activeTargetNodeId: 'nav-profile', propertyOverrides: {
            'nav-saved': { y: 80, fill: '#555555' },
            'nav-profile': { y: 68, fill: '#ff6b35' },
          } },
        ],
        bindings: [
          { itemNodeId: 'nav-home', targetStateId: 'home' },
          { itemNodeId: 'nav-search', targetStateId: 'search' },
          { itemNodeId: 'nav-saved', targetStateId: 'saved' },
          { itemNodeId: 'nav-profile', targetStateId: 'profile' },
        ],
        followActiveTarget: {
          indicatorNodeId: 'nav-indicator',
          followAxis: 'x',
          widthMode: 'fixed',
          heightMode: 'fixed',
          fixedWidth: 24,
          fixedHeight: 24,
          anchorX: 'center',
          matchBorderRadius: false,
          motion: { easing: 'linear', durationMs: 72 },
        },
      });
      expect(result.hasDynamicMask).toBe(true);
      await fixture.browser.evaluate(`(async () => {
        const scene = window.__folioActiveTargetScene;
        const bridge = await import('/src/engines/canvas/animationFrameBridge.ts');
        const key = bridge.getCanvasAnimationFrameScopeKey('component', scene.runtimeDocument.id);
        const frames = [];
        const unsubscribe = bridge.subscribeCanvasAnimationFrame(key, (frame) => frames.push(frame));
        window.__folioActiveTargetFrameBridge = { frames, unsubscribe };
      })()`);
      const initial = await fixture.browser.evaluate('(() => ({'
        + 'childCount: window.__folioActiveTargetScene.root.querySelectorAll("[data-node-id]").length,'
        + 'bindingCount: window.__folioActiveTargetScene.scope.activeTargetBindings.length,'
        + 'transitionCount: Object.keys(window.__folioActiveTargetScene.scope.transitions).length,'
        + 'renderCount: window.__folioPhase3PreactRenderCount'
        + '}))()');
      expect(initial.childCount).toBe(5);
      expect(initial.bindingCount).toBe(4);
      expect(initial.transitionCount).toBe(0);
      const renderCountBeforeClick = initial.renderCount;

      await fixture.browser.evaluate(`(() => {
        window.__folioActiveTargetScene.byId.get('nav-search').group
          .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      await waitFor(fixture.browser,
        'window.__folioActiveTargetScene.currentStateId === "search"',
        'scope-wide search item binding dispatch');
      await waitFor(fixture.browser,
        '(() => { const r = window.__folioActiveTargetScene.indicator.group.getBoundingClientRect(); return Math.abs(r.left - 273) < 1 && Math.abs(r.top - 180) < 1; })()',
        'fixed dot centers on the 130px search target without following Y');
      await delay(110);
      await fixture.browser.evaluate('window.__folioActiveTargetScene.flushPatches()');
      const evidence = await fixture.browser.evaluate(`(() => {
        const scene = window.__folioActiveTargetScene;
        const followerFrame = window.__folioActiveTargetFrameBridge.frames
          .slice().reverse().find((frame) => frame && frame.nodeOverrides && frame.nodeOverrides['nav-indicator']);
        const follower = followerFrame && followerFrame.nodeOverrides['nav-indicator'];
        const dot = scene.indicator.group.getBoundingClientRect();
        const home = scene.byId.get('nav-home');
        const search = scene.byId.get('nav-search');
        return {
          currentStateId: scene.currentStateId,
          follower: follower ? {
            x: follower.x, y: follower.y, width: follower.width, height: follower.height,
            scaleX: follower.transformChannels && follower.transformChannels.scaleX,
            scaleY: follower.transformChannels && follower.transformChannels.scaleY,
            translateY: follower.transformChannels && follower.transformChannels.translateY,
            style: follower.style,
          } : null,
          dot: { left: dot.left, top: dot.top, width: dot.width, height: dot.height },
          home: { top: home.group.getBoundingClientRect().top, fill: home.rect.getAttribute('fill') },
          search: { top: search.group.getBoundingClientRect().top, fill: search.rect.getAttribute('fill') },
          maskTransform: scene.maskIndicator.getAttribute('transform'),
          indicatorTransform: scene.indicator.group.getAttribute('transform'),
          maskRadius: scene.maskIndicator.querySelector('[data-folio-mask-radius-target]')?.getAttribute('rx') ?? null,
          renderCount: window.__folioPhase3PreactRenderCount,
        };
      })()`);
      expect(evidence.currentStateId).toBe('search');
      expect(evidence.follower.width).toBeCloseTo(24, 0);
      expect(evidence.follower.height).toBeCloseTo(24, 0);
      expect(evidence.follower.scaleX).toBeCloseTo(1, 3);
      expect(evidence.follower.scaleY).toBeCloseTo(1, 3);
      expect(evidence.follower.translateY).toBeCloseTo(0, 3);
      expect(evidence.follower.style).toBeUndefined();
      expect(evidence.dot.left).toBeCloseTo(273, 0);
      expect(evidence.dot.top).toBeCloseTo(180, 0);
      expect(evidence.home.top).toBeCloseTo(80, 0);
      expect(evidence.search.top).toBeCloseTo(68, 0);
      expect(evidence.home.fill).toBe('#555555');
      expect(evidence.search.fill).toBe('#ff6b35');
      expect(evidence.maskTransform).toBe(evidence.indicatorTransform);
      expect(evidence.maskRadius).toBe('12');
      expect(evidence.renderCount).toBe(renderCountBeforeClick);
    } finally {
      await fixture.browser.evaluate('window.__folioActiveTargetScene && window.__folioActiveTargetScene.dispose()').catch(() => undefined);
      await fixture.browser.evaluate('window.__folioActiveTargetFrameBridge && window.__folioActiveTargetFrameBridge.unsubscribe()').catch(() => undefined);
      await closeFixture(fixture);
    }
  }, 30_000);

  browserIt('locks X and follows stacked target height in a vertical sidebar', async () => {
    const fixture = await createFixture('folio-prototype-active-target-vertical-');
    try {
      const mounted = await mountBoundActiveTargetScene(fixture.browser, {
        indicator: { id: 'side-indicator', x: 18, y: 45, width: 14, height: 16 },
        nodes: [
          { id: 'side-overview', x: 70, y: 50, width: 90, height: 40 },
          { id: 'side-settings', x: 95, y: 200, width: 110, height: 130 },
          { id: 'side-indicator', x: 18, y: 45, width: 14, height: 16 },
        ],
        initialStateId: 'overview',
        states: [
          { id: 'overview', layer: 'base', activeTargetNodeId: 'side-overview' },
          { id: 'settings', layer: 'modifier', activeTargetNodeId: 'side-settings' },
        ],
        bindings: [
          { itemNodeId: 'side-overview', targetStateId: 'overview' },
          { itemNodeId: 'side-settings', targetStateId: 'settings' },
        ],
        followActiveTarget: {
          indicatorNodeId: 'side-indicator',
          followAxis: 'y',
          widthMode: 'fixed',
          heightMode: 'match',
          fixedWidth: 14,
          anchorX: 'start',
          motion: { easing: 'linear', durationMs: 48 },
        },
      });
      await fixture.browser.evaluate(`(() => {
        window.__folioActiveTargetScene.byId.get('side-settings').group
          .dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      await waitFor(fixture.browser,
        'window.__folioActiveTargetScene.currentStateId === "settings"',
        'vertical sidebar item binding');
      const initialLeft = mounted.indicatorBounds.left;
      await waitFor(fixture.browser,
        `(() => {
          const scene = window.__folioActiveTargetScene;
          const follower = scene.indicator.group.getBoundingClientRect();
          const target = scene.byId.get('side-settings').group.getBoundingClientRect();
          return Math.abs(follower.left - ${initialLeft}) < 0.5 &&
            Math.abs(follower.top - target.top) < 0.5 &&
            Math.abs(follower.height - target.height) < 0.5;
        })()`,
        'vertical follower locks X and matches the rendered target bounds');
      const result = await fixture.browser.evaluate(`(() => {
        const scene = window.__folioActiveTargetScene;
        const dot = scene.indicator.group.getBoundingClientRect();
        const target = scene.byId.get('side-settings').group.getBoundingClientRect();
        return {
          x: dot.left,
          y: dot.top,
          width: dot.width,
          height: dot.height,
          targetTop: target.top,
          targetHeight: target.height,
        };
      })()`);
      expect(Math.abs(result.x - initialLeft)).toBeLessThan(0.5);
      expect(Math.abs(result.y - result.targetTop)).toBeLessThan(0.5);
      expect(Math.abs(result.width - mounted.indicatorBounds.width)).toBeLessThan(0.5);
      expect(Math.abs(result.height - result.targetHeight)).toBeLessThan(0.5);
    } finally {
      await fixture.browser.evaluate('window.__folioActiveTargetScene && window.__folioActiveTargetScene.dispose()').catch(() => undefined);
      await closeFixture(fixture);
    }
  }, 30_000);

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
  }, 15_000);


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
