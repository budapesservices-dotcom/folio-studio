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
  return {
    url: 'http://127.0.0.1:' + address.port + '/',
    warmupModules: async (paths) => {
      // Seeded browser fixtures import these modules before mounting the Studio.
      // Warm their full client module graphs outside CDP Runtime.evaluate so a
      // cold Vite transform cannot consume the browser command timeout.
      for (const path of paths) {
        await server.warmupRequest(path);
      }
      await server.waitForRequestsIdle();
    },
    close: () => server.close(),
  };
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
    await delay(60);
  }
  throw new Error('Timed out waiting for ' + description);
}

async function hidePropertiesInspector(browser) {
  await browser.evaluate(`(() => {
    const panel = document.querySelector('.inspector-panel:not(.is-hidden)');
    const button = document.querySelector('.inspector-header-toggle');
    if (panel && button instanceof HTMLButtonElement) button.click();
  })()`);
  await waitFor(
    browser,
    '!document.querySelector(".inspector-panel:not(.is-hidden)")',
    'global properties Inspector hidden',
  );
}

async function hideLayersSidebar(browser) {
  await browser.evaluate(`(() => {
    const panel = document.querySelector('.layers-panel');
    const button = document.querySelector('.global-panel-toggle[aria-label="Show or hide Layers sidebar"]');
    if (panel && !panel.classList.contains('is-hidden') && button instanceof HTMLButtonElement) {
      button.click();
    }
  })()`);
  await waitFor(
    browser,
    '!document.querySelector(".layers-panel:not(.is-hidden)")',
    'Layers sidebar hidden for unobstructed Canvas hit testing',
  );
}

async function openSeededApp(browser, vite) {
  await browser.navigate(vite.url);
  await waitFor(
    browser,
    'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
    'FOLIO App hydration',
    45000,
  );
}

async function createBrowserFixture(prefix, onTiming = null) {
  const measure = async (label, operation) => {
    const startedAt = Date.now();
    try {
      return await operation();
    } finally {
      onTiming?.(label, Date.now() - startedAt);
    }
  };
  const vite = await measure('Vite dev-server startup', startViteApp);
  let browser;
  try {
    browser = await measure('Chromium process + DevTools startup', () => launchChromiumSession(vite.url, {
      chromiumBin: chromium,
      profilePrefix: prefix,
      matchUrlPrefix: vite.url,
      waitForComplete: true,
      commandTimeoutMs: 30000,
    }));
    await measure('isolated seed-page navigation', () => browser.navigateToSeedPage());
    return { vite, browser };
  } catch (error) {
    await browser?.cleanup?.();
    await vite.close();
    throw error;
  }
}

async function seedMainCanvasActions(browser, vite) {
  await vite.warmupModules([
    '/src/core/document/factory.ts',
    '/src/core/persistence/indexedDb.ts',
  ]);
  return browser.evaluate('(' + (async function seed(load) {
    const factory = await load('/src/core/document/factory.ts');
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    const project = factory.createInitialProject('Prototype Canvas Phase 2 Main Canvas Browser');
    const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
    const makeRect = (id, name, x, y) => {
      const node = factory.createRectNode();
      node.id = id;
      node.name = name;
      node.x = x;
      node.y = y;
      node.width = 132;
      node.height = 54;
      return node;
    };
    const hoverTrigger = makeRect('hover-trigger', 'Hover Trigger', 80, 80);
    const hoverTarget = makeRect('hover-target', 'Hover Target', 245, 80);
    const overlayTrigger = makeRect('overlay-trigger', 'Overlay Trigger', 410, 80);
    const scrollTrigger = makeRect('scroll-trigger', 'Scroll Trigger', 575, 80);
    const navigateTrigger = makeRect('navigate-trigger', 'Navigate Trigger', 575, 1430);
    const overlay = factory.createFrameNode(410, 170, 220, 130, { name: 'Overlay Panel' });
    overlay.id = 'overlay-panel';
    overlay.overlay = true;
    overlay.visible = false;
    const section = factory.createFrameNode(80, 1220, 480, 190, { name: 'Target Section' });
    section.id = 'target-section';
    section.isSection = true;
    page.document.nodes = [
      hoverTrigger,
      hoverTarget,
      overlayTrigger,
      scrollTrigger,
      navigateTrigger,
      overlay,
      section,
    ];
    page.document.height = 2100;

    const destinationMarker = makeRect('destination-marker', 'Destination Marker', 80, 80);
    const destinationPage = {
      ...page,
      id: 'destination-page',
      name: 'Destination Page',
      route: '/destination',
      document: {
        ...page.document,
        id: 'destination-document',
        name: 'Destination Document',
        nodes: [destinationMarker],
      },
      prototypeScope: undefined,
    };
    project.pages = [...project.pages, destinationPage];
    page.prototypeScope = {
      schemaVersion: 1,
      scopeId: 'page:' + page.id,
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: {
          id: 'base',
          name: 'Base',
          layer: 'base',
          propertyOverrides: {},
          addedNodeIds: [],
          graphPosition: { x: 0, y: 0 },
        },
        hovered: {
          id: 'hovered',
          name: 'Hovered',
          layer: 'modifier',
          propertyOverrides: { [hoverTarget.id]: { visible: false } },
          addedNodeIds: [],
          graphPosition: { x: 320, y: 40 },
        },
      },
      transitions: {
        'hover-reversible': {
          id: 'hover-reversible',
          sourceStateId: 'base',
          sourceNodeId: hoverTrigger.id,
          targetStateId: 'hovered',
          trigger: { type: 'hover', reversible: true },
          action: { type: 'setState', targetStateId: 'hovered' },
          motion: { easing: 'linear', durationMs: 100 },
        },
        'open-overlay': {
          id: 'open-overlay',
          sourceStateId: 'base',
          sourceNodeId: overlayTrigger.id,
          trigger: { type: 'click' },
          action: { type: 'openOverlay', overlayNodeId: overlay.id },
          motion: { easing: 'linear', durationMs: 0 },
        },
        'scroll-to-section': {
          id: 'scroll-to-section',
          sourceStateId: 'base',
          sourceNodeId: scrollTrigger.id,
          trigger: { type: 'click' },
          action: { type: 'scrollToSection', sectionId: section.id, behavior: 'instant' },
          motion: { easing: 'linear', durationMs: 0 },
        },
        'navigate-page': {
          id: 'navigate-page',
          sourceStateId: 'base',
          sourceNodeId: navigateTrigger.id,
          trigger: { type: 'click' },
          action: { type: 'navigatePage', targetPageId: destinationPage.id },
          motion: { easing: 'linear', durationMs: 0 },
        },
      },
    };
    await persistence.saveProjectAndActivate(project);
    return { pageId: page.id, destinationPageId: destinationPage.id };
  }).toString() + ')(async (path) => import(new URL(path, location.origin).href))');
}

async function seedCustomLogicProject(browser) {
  return browser.evaluate('(' + (async function seed(load) {
    const factory = await load('/src/core/document/factory.ts');
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    const project = factory.createInitialProject('Prototype Canvas Phase 2 Custom Logic Browser');
    const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
    const source = factory.createRectNode();
    source.id = 'logic-source-button';
    source.name = 'Logic Source Button';
    source.x = 80;
    source.y = 80;
    source.width = 140;
    source.height = 56;
    const target = factory.createRectNode();
    target.id = 'logic-target-layer';
    target.name = 'Logic Target Layer';
    target.x = 260;
    target.y = 80;
    target.width = 140;
    target.height = 56;
    page.document.nodes = [source, target];
    // Keep this browser fixture self-contained. The public Node Logic helper
    // barrel also exports the Character Controller preset and eagerly loads
    // unrelated rig, animation, and physics modules that this two-node fixture
    // does not exercise.
    const guardNodeId = 'logic-guard-node';
    const sideEffectNodeId = 'logic-side-effect-node';
    const graph = {
      nodes: [
        {
          id: guardNodeId,
          type: 'event.on-click',
          x: 48,
          y: 96,
          data: { targetNodeId: source.id, mode: 'click' },
        },
        {
          id: sideEffectNodeId,
          type: 'action.set-layer',
          x: 340,
          y: 96,
          data: {
            targetNodeId: target.id,
            property: 'visible',
            visibleMode: 'toggle',
            transitionMs: 200,
          },
        },
      ],
      connections: [
        {
          id: 'logic-guard-to-side-effect',
          sourceNodeId: guardNodeId,
          sourcePortId: 'exec',
          targetNodeId: sideEffectNodeId,
          targetPortId: 'exec',
        },
      ],
    };
    const patch = {
      guardNodeIds: [guardNodeId],
      sideEffectNodeIds: [sideEffectNodeId],
      preservedRawGraph: true,
      nodes: graph.nodes,
      connections: graph.connections,
    };
    page.prototypeScope = {
      schemaVersion: 1,
      scopeId: 'page:' + page.id,
      scopeKind: 'page',
      initialStateId: 'closed',
      states: {
        closed: {
          id: 'closed',
          name: 'Closed',
          layer: 'base',
          propertyOverrides: {},
          addedNodeIds: [],
          graphPosition: { x: 0, y: 0 },
        },
        open: {
          id: 'open',
          name: 'Open',
          layer: 'modifier',
          propertyOverrides: {},
          addedNodeIds: [],
          graphPosition: { x: 320, y: 40 },
        },
      },
      transitions: {
        'logic-edge': {
          id: 'logic-edge',
          sourceStateId: 'closed',
          sourceNodeId: source.id,
          targetStateId: 'open',
          trigger: { type: 'click' },
          action: { type: 'setState', targetStateId: 'open' },
          motion: { easing: 'linear', durationMs: 100 },
          customLogicPatch: patch,
        },
      },
    };
    project.logicGraphs = [];
    await persistence.saveProjectAndActivate(project);
    return {
      pageId: page.id,
      guardNodeId,
      sideEffectNodeId,
      originalNodeCount: graph.nodes.length,
    };
  }).toString() + ')(async (path) => import(new URL(path, location.origin).href))');
}

async function seedComponentInstanceScrollProject(browser) {
  return browser.evaluate('(' + (async function seed(load) {
    const factory = await load('/src/core/document/factory.ts');
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    const project = factory.createInitialProject('Prototype Canvas Phase 2 Component Scroll Browser');
    const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
    const section = factory.createTextNode();
    section.id = 'component-scroll-section';
    section.name = 'Component Scroll Section';
    section.text = 'INSTANCE SCROLL MARKER';
    section.x = 20;
    section.y = 60;
    const componentId = 'scrollable-component';
    const component = {
      id: componentId,
      name: 'Scrollable Component',
      createdAt: '2026-12-23T00:00:00.000Z',
      updatedAt: '2026-12-23T00:00:00.000Z',
      document: {
        ...page.document,
        id: 'scrollable-component-document',
        name: 'Scrollable Component',
        width: 220,
        height: 140,
        nodes: [section],
      },
      animations: [{
        id: 'component-scroll-progress',
        name: 'Component Scroll Progress',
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
        },
        tracks: [{
          id: 'component-scroll-progress-track',
          targetNodeId: section.id,
          property: 'opacity',
          keyframes: [
            { id: 'component-scroll-progress-kf-start', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'component-scroll-progress-kf-end', timeMs: 1000, value: 0.5, easing: 'linear' },
          ],
        }],
        createdAt: '2026-12-23T00:00:00.000Z',
        updatedAt: '2026-12-23T00:00:00.000Z',
      }],
      prototypeScope: {
        schemaVersion: 1,
        scopeId: 'component:' + componentId,
        scopeKind: 'component',
        initialStateId: 'before-scroll',
        states: {
          'before-scroll': {
            id: 'before-scroll',
            name: 'Before Scroll',
            layer: 'base',
            propertyOverrides: {},
            addedNodeIds: [],
            graphPosition: { x: 0, y: 0 },
          },
          'after-scroll': {
            id: 'after-scroll',
            name: 'After Scroll',
            layer: 'modifier',
            propertyOverrides: { [section.id]: { visible: false } },
            addedNodeIds: [],
            graphPosition: { x: 320, y: 40 },
          },
        },
        transitions: {
          'instance-scroll-trigger': {
            id: 'instance-scroll-trigger',
            sourceStateId: 'before-scroll',
            trigger: {
              type: 'scrollTrigger',
              sectionId: section.id,
              start: 0.4,
              end: 0.6,
              targetInstanceId: 'scroll-instance-a',
            },
            action: { type: 'setState', targetStateId: 'after-scroll' },
            motion: { easing: 'linear', durationMs: 0 },
          },
        },
      },
    };
    const makeInstance = (id, x) => ({
      type: 'component-instance',
      id,
      name: id,
      componentId,
      x,
      y: 160,
      width: 220,
      height: 140,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
    });
    page.document.nodes = [
      makeInstance('scroll-instance-a', 80),
      makeInstance('scroll-instance-b', 380),
    ];
    page.document.height = 2400;
    page.prototypeScope = {
      schemaVersion: 1,
      scopeId: 'page:' + page.id,
      scopeKind: 'page',
      initialStateId: 'page-base',
      states: {
        'page-base': {
          id: 'page-base',
          name: 'Page Base',
          layer: 'base',
          propertyOverrides: {},
          addedNodeIds: [],
          graphPosition: { x: 0, y: 0 },
        },
      },
      transitions: {},
    };
    project.components = [component];
    await persistence.saveProjectAndActivate(project);
    return { pageId: page.id, componentId, sectionId: section.id };
  }).toString() + ')(async (path) => import(new URL(path, location.origin).href))');
}

async function readSavedProject(browser) {
  return browser.evaluate('(' + (async function read(load) {
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    return persistence.loadMostRecentProject();
  }).toString() + ')(async (path) => import(new URL(path, location.origin).href))');
}

async function buildSavedProjectLivePreviewHtml(browser, pageId) {
  return browser.evaluate('(' + (async function build(load, requestedPageId) {
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    const compiler = await load('/src/engines/codegen/htmlCssCompiler.ts');
    const project = await persistence.loadMostRecentProject();
    return compiler.buildLivePreviewHtml(project, { pageId: requestedPageId });
  }).toString() + ')(' +
    'async (path) => import(new URL(path, location.origin).href), ' +
    JSON.stringify(pageId) + ')');
}

describe('Prototype Canvas Phase 2 — real Chromium end-to-end', () => {
  browserIt('connects states by dragging the SVG noodle, opens the quick edge inspector, and unmounts when hidden', async () => {
    const fixture = await createBrowserFixture('folio-prototype-phase2-svg-connect-');
    const { vite, browser } = fixture;
    try {
      await seedMainCanvasActions(browser, vite);
      await openSeededApp(browser, vite);
      await browser.click('[data-testid="prototype-canvas-workspace-checkbox"]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-dock-add]")', 'Prototype Dock plus actions');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-dock-map]")', 'direct Dock Map handle');
      const mapHandleEvidence = await browser.evaluate(`(() => {
        const button = document.querySelector('[data-testid="prototype-dock-map"]');
        return { exists: Boolean(button), disabled: button?.disabled ?? true, label: button?.getAttribute('aria-label') ?? null };
      })()`);
      expect(mapHandleEvidence).toEqual({
        exists: true,
        disabled: false,
        label: 'Open full-screen Prototype Map',
      });
      await browser.click('[data-testid="prototype-dock-map"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'open full-screen Map from Dock handle');
      await waitFor(browser, 'document.querySelector("[data-testid=prototype-dock-map]")?.getAttribute("aria-expanded") === "true"', 'Dock Map handle reflects the open Map');
      await browser.click('[data-testid="prototype-graph-return-to-dock"]', { preserveViewportPosition: true });
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-state-graph]")', 'return from Map to Prototype Dock');
      await waitFor(browser, 'document.querySelector("[data-testid=prototype-dock-map]")?.getAttribute("aria-expanded") === "false"', 'Dock Map handle reflects the closed Map');
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-flow-toggle]")', 'Prototype Dock Flow / Graph menu item');
      await waitFor(browser, 'getComputedStyle(document.querySelector("[data-testid=prototype-floating-dock]")).position === "absolute" && document.querySelector("[data-testid=prototype-floating-dock]")?.parentElement?.classList.contains("app-shell")', 'Prototype State Dock mounted inside app shell');
      const dockViewportEvidence = await browser.evaluate(`(() => {
        const dock = document.querySelector("[data-testid=prototype-floating-dock]");
        const appShell = dock?.parentElement?.classList.contains("app-shell") ? dock.parentElement : null;
        const workspace = document.querySelector(".main-canvas-window.workspace") ?? document.querySelector(".component-canvas-window.workspace");
        const toolRail = appShell?.querySelector(".tool-rail");
        if (!dock || !appShell || !workspace) return null;
        const dockRect = dock.getBoundingClientRect();
        const shellRect = appShell.getBoundingClientRect();
        const workspaceRect = workspace.getBoundingClientRect();
        const toolRailRect = toolRail?.getBoundingClientRect();
        const visibleLeft = Math.max(0, workspaceRect.left);
        const visibleRight = Math.min(window.innerWidth, workspaceRect.right);
        return {
          position: getComputedStyle(dock).position,
          parentIsAppShell: dock.parentElement === appShell,
          leftMargin: dockRect.left - visibleLeft,
          rightMargin: visibleRight - dockRect.right,
          centerOffset: (dockRect.left + dockRect.right) / 2 - (workspaceRect.left + workspaceRect.width / 2),
          bottomGap: shellRect.bottom - dockRect.bottom,
          toolRailBottomGap: toolRailRect ? shellRect.bottom - toolRailRect.bottom : null,
          fullscreenAncestorContainsDock: !document.fullscreenElement || document.fullscreenElement.contains(dock),
        };
      })()`);
      if (!dockViewportEvidence
        || dockViewportEvidence.position !== 'absolute'
        || !dockViewportEvidence.parentIsAppShell
        || dockViewportEvidence.leftMargin < 22
        || dockViewportEvidence.rightMargin < 22
        || Math.abs(dockViewportEvidence.centerOffset) > 1
        || Math.abs(dockViewportEvidence.bottomGap) > 1
        || (dockViewportEvidence.toolRailBottomGap !== null && Math.abs(dockViewportEvidence.toolRailBottomGap) > 1)
        || !dockViewportEvidence.fullscreenAncestorContainsDock) {
        throw new Error('Prototype State Dock must be attached to the app bottom and centered within the active workspace: ' + JSON.stringify(dockViewportEvidence));
      }
      console.info('[Prototype Dock viewport anchor] ' + JSON.stringify(dockViewportEvidence));
      await browser.evaluate(`(() => {
        const target = document.querySelector('[data-testid="prototype-flow-toggle"]');
        window.__prototypeFlowInputTrace = [];
        const describe = (event, phase) => {
          const path = event.composedPath().filter((entry) => entry instanceof Element).slice(0, 10)
            .map((entry) => ({
              tag: entry.tagName,
              testId: entry.getAttribute('data-testid'),
              className: typeof entry.className === 'string' ? entry.className : '',
            }));
          window.__prototypeFlowInputTrace.push({
            type: event.type, phase, defaultPrevented: event.defaultPrevented,
            clientX: event.clientX ?? null, clientY: event.clientY ?? null,
            targetTag: event.target?.tagName ?? null,
            targetTestId: event.target?.closest?.('[data-testid]')?.getAttribute('data-testid') ?? null,
            path,
          });
        };
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          document.addEventListener(type, (event) => describe(event, 'capture'), true);
          document.addEventListener(type, (event) => describe(event, 'bubble'), false);
        }
        target?.addEventListener('click', (event) => describe(event, 'target-observer'));
        return { targetPresent: Boolean(target), preactClickHandler: typeof target?._listeners?.click === 'function' };
      })()`);
      console.info('[PRECLICK] ' + JSON.stringify(await browser.evaluate(`(() => {
        const button = document.querySelector('[data-testid="prototype-flow-toggle"]');
        const dock = button?.closest('.prototype-floating-dock');
        const panel = document.querySelector('.prototype-canvas-panel');
        const artboard = panel?.querySelector('.prototype-dock-active-artboard');
        const rect = button?.getBoundingClientRect();
        const point = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
        const describe = (element) => element ? {
          tag: element.tagName,
          testId: element.getAttribute('data-testid'),
          className: typeof element.className === 'string' ? element.className : '',
          rect: element.getBoundingClientRect().toJSON(),
          pointerEvents: getComputedStyle(element).pointerEvents,
          position: getComputedStyle(element).position,
          zIndex: getComputedStyle(element).zIndex,
          transform: getComputedStyle(element).transform,
        } : null;
        return {
          button: describe(button), dock: describe(dock), panel: describe(panel), artboard: describe(artboard),
          point,
          hit: point ? describe(document.elementFromPoint(point.x, point.y)) : null,
          stack: point ? document.elementsFromPoint(point.x, point.y).slice(0, 8).map(describe) : [],
        };
      })()`)));
      await browser.click('[data-testid="prototype-flow-toggle"]', { preserveViewportPosition: true });
      console.info('[Prototype Flow button input trace] ' + JSON.stringify(await browser.evaluate('window.__prototypeFlowInputTrace ?? []')));
      const flowToggleEvidence = await browser.evaluate(`(() => ({
        plusMenuClosed: !document.querySelector('.prototype-dock-add-menu'),
        graphMounted: Boolean(document.querySelector('[data-testid="prototype-state-graph"]')),
        panelScope: document.querySelector('.prototype-canvas-scope-identity')?.textContent ?? null,
      }))()`);
      console.info('[Prototype Flow Graph click evidence] ' + JSON.stringify(flowToggleEvidence));
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'Flow / Graph menu activation');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'lazy Prototype SVG state graph');
      await waitFor(
        browser,
        '(() => { const handle = document.querySelector("[data-resize-panel=inspector]"); const stage = document.querySelector(".prototype-graph-stage"); if (!stage) return false; if (!handle) return true; const h = handle.getBoundingClientRect(), s = stage.getBoundingClientRect(); const style = getComputedStyle(handle); return style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none" || h.width <= 0 || s.right <= h.left - 4; })()',
        'shared Graph viewport to reserve the Inspector resize hit target',
      );
      const readConnectionHitGeometry = () => browser.evaluate(`(() => {
        const stage = document.querySelector('.prototype-graph-stage');
        const source = document.querySelector('[data-prototype-connect-source="base"]');
        const target = document.querySelector('[data-prototype-connect-target="hovered"]');
        if (!stage || !source || !target) return null;
        const s = stage.getBoundingClientRect();
        const sourceRect = source.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const center = (rect) => ({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
        const sourcePoint = center(sourceRect);
        const targetPoint = center(targetRect);
        const inside = (point) => point.x >= s.left && point.x <= s.right && point.y >= s.top && point.y <= s.bottom;
        const sourceHit = document.elementFromPoint(sourcePoint.x, sourcePoint.y);
        const targetHit = document.elementFromPoint(targetPoint.x, targetPoint.y);
        return {
          sourceInside: inside(sourcePoint),
          targetInside: inside(targetPoint),
          sourceHit: sourceHit?.closest('[data-prototype-connect-source="base"]') === source,
          targetHit: targetHit?.closest('[data-prototype-connect-target="hovered"]') === target,
          distinctStates: source.dataset.prototypeConnectSource !== target.dataset.prototypeConnectTarget,
          stageRight: s.right,
          resizeHandleLeft: document.querySelector('[data-resize-panel="inspector"]')?.getBoundingClientRect().left ?? null,
        };
      })()`);
      let connectionHitGeometry = await readConnectionHitGeometry();
      for (let attempt = 0; attempt < 12 && !(
        connectionHitGeometry?.sourceInside
        && connectionHitGeometry?.targetInside
        && connectionHitGeometry?.sourceHit
        && connectionHitGeometry?.targetHit
      ); attempt += 1) {
        await browser.click('[aria-label="Zoom out prototype graph"]', { preserveViewportPosition: true });
        connectionHitGeometry = await readConnectionHitGeometry();
      }
      expect(connectionHitGeometry, 'both graph connector buttons must exist').not.toBeNull();
      expect(connectionHitGeometry).toMatchObject({
        sourceInside: true,
        targetInside: true,
        sourceHit: true,
        targetHit: true,
        distinctStates: true,
      });
      // Synthetic middle-button panning is not supported by the shared-camera graph.
      await browser.drag(
        '[data-prototype-connect-source="base"]',
        '[data-prototype-connect-target="hovered"]',
        { preserveViewportPosition: true },
      );

      let saved = null;
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const project = await readSavedProject(browser);
        const page = project?.pages?.find((item) => item.id === project.activePageId) ?? project?.pages?.[0];
        const transitions = Object.values(page?.prototypeScope?.transitions ?? {});
        const created = transitions.find((edge) =>
          edge.sourceStateId === 'base' && edge.targetStateId === 'hovered' &&
          edge.trigger?.type === 'click' && edge.action?.type === 'setState',
        );
        if (created) {
          const originalEdgeIds = new Set(['hover-reversible', 'open-overlay', 'scroll-to-section', 'navigate-page']);
          if (!originalEdgeIds.has(created.id)) {
            saved = { edgeId: created.id, transitionCount: transitions.length };
            break;
          }
        }
        await delay(100);
      }
      if (!saved) {
        const graphFailureEvidence = await browser.evaluate(`(() => ({
          graphInputTrace: window.__folioPrototypeGraphInputTrace ?? [],
          source: (() => {
            const element = document.querySelector('[data-prototype-connect-source="base"]');
            const rect = element?.getBoundingClientRect();
            const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
            return { exists: Boolean(element), rect: rect?.toJSON() ?? null, hitSource: hit?.closest('[data-prototype-connect-source]')?.dataset.prototypeConnectSource ?? null };
          })(),
          target: (() => {
            const element = document.querySelector('[data-prototype-connect-target="hovered"]');
            const rect = element?.getBoundingClientRect();
            const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
            return { exists: Boolean(element), rect: rect?.toJSON() ?? null, hitTarget: hit?.closest('[data-prototype-connect-target]')?.dataset.prototypeConnectTarget ?? null };
          })(),
          graphStage: document.querySelector('.prototype-graph-stage')?.getBoundingClientRect().toJSON() ?? null,
          renderedEdges: Array.from(document.querySelectorAll('[data-edge-id]')).map((edge) => edge.getAttribute('data-edge-id')),
        }))()`);
        throw new Error('Graph drag did not persist base -> hovered transition: ' + JSON.stringify(graphFailureEvidence));
      }
      await waitFor(
        browser,
        '!!document.querySelector("[data-edge-id=' + saved.edgeId + ']")',
        'new SVG edge rendered from the persisted Prototype AST',
      );
      expect(await browser.evaluate('!document.querySelector("[data-testid=prototype-edge-inspector]")')).toBe(true);
      await browser.click('[data-testid="prototype-graph-edge-inspector-' + saved.edgeId + '"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-edge-inspector]") && document.querySelector("[data-testid=prototype-custom-logic-badge]") === null',
        'midpoint triangle opens the newly connected transition inspector',
      );
      const triggerValue = await browser.evaluate(`(() => {
        const fields = Array.from(document.querySelectorAll('[data-testid="prototype-edge-inspector"] .prototype-field'));
        const triggerField = fields.find((field) => field.querySelector('span')?.textContent?.trim() === 'Trigger');
        return triggerField?.querySelector('select')?.value ?? null;
      })()`);
      expect(triggerValue).toBe('click');


      await browser.click('[data-state-id="base"]');
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-edge-inspector]") && !document.querySelector("[data-testid=prototype-state-inspector]")',
        'select a state without opening the inspector',
      );
      const edgeInspectorSelector = '[data-testid="prototype-graph-edge-inspector-' + saved.edgeId + '"]';
      await browser.evaluate('document.querySelector(' + JSON.stringify(edgeInspectorSelector) + ')?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })');
      const midpointButton = await browser.evaluate('(() => {'
        + 'const button = document.querySelector(' + JSON.stringify(edgeInspectorSelector) + ');'
        + 'if (!button) throw new Error("Transition midpoint triangle is missing.");'
        + 'const rect = button.getBoundingClientRect();'
        + 'const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;'
        + 'return { x, y, width: rect.width, height: rect.height, pointerEvents: getComputedStyle(button).pointerEvents, '
        + 'isHitTarget: document.elementFromPoint(x, y)?.closest("button") === button, tagName: button.tagName, '
        + 'isKeyboardAccessible: button.tabIndex === 0 && Boolean(button.getAttribute("aria-label")) };'
        + '})()');
      expect(midpointButton.width).toBeGreaterThan(0);
      expect(midpointButton.height).toBeGreaterThan(0);
      expect(midpointButton.pointerEvents).toBe('auto');
      expect(midpointButton.isHitTarget).toBe(true);
      expect(midpointButton.tagName).toBe('BUTTON');
      expect(midpointButton.isKeyboardAccessible).toBe(true);
      await browser.evaluate(`(() => {
        window.__folioPhase2EdgeMouseClicks = [];
        document.addEventListener('click', (event) => {
          const target = event.target instanceof Element
            ? event.target.closest('.prototype-graph-edge-inspector-trigger')
            : null;
          if (target) window.__folioPhase2EdgeMouseClicks.push(target.getAttribute('data-edge-id'));
        }, true);
      })()`);
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: midpointButton.x, y: midpointButton.y });
      await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: midpointButton.x, y: midpointButton.y, button: 'left', buttons: 1, clickCount: 1 });
      // The edge Inspector must not appear until the native click completes.
      expect(await browser.evaluate('!document.querySelector("[data-testid=prototype-edge-inspector]")')).toBe(true);
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: midpointButton.x, y: midpointButton.y, button: 'left', buttons: 0, clickCount: 1 });
      await waitFor(
        browser,
        'window.__folioPhase2EdgeMouseClicks.includes(' + JSON.stringify(saved.edgeId) + ')',
        'Chromium click on the midpoint triangle button',
        5_000,
      );
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-edge-inspector]") && Array.from(document.querySelectorAll("[data-testid=prototype-graph-edge-visual]")).some((path) => path.getAttribute("data-edge-visual-id") === ' + JSON.stringify(saved.edgeId) + ' && path.classList.contains("is-selected"))',
        'selected transition visual and inspector match the midpoint triangle',
        5_000,
      );
      const prototypeCanvasToggleChecked = await browser.evaluate(
        'document.querySelector(\'[data-testid="prototype-canvas-toggle"]\')?.checked === true',
      );
      expect(prototypeCanvasToggleChecked).toBe(true);
      await browser.click('[data-testid="prototype-canvas-workspace-checkbox"]');
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-canvas-panel]") && !document.querySelector("[data-testid=prototype-state-graph]")',
        'Prototype Render Gate to unmount the full editor tree when hidden',
      );
    } finally {
      await browser.cleanup();
      await vite.close();
    }
  }, 45_000);

  browserIt('reverses a fast Hover modifier on pointer leave without leaving the preview state active', async () => {
    const measure = async (label, operation) => {
      const startedAt = Date.now();
      try {
        return await operation();
      } finally {
        console.info('[PrototypeCanvasPhase2HoverTiming] ' + label + '=' + (Date.now() - startedAt) + 'ms');
      }
    };
    const fixture = await createBrowserFixture(
      'folio-prototype-phase2-hover-',
      (label, durationMs) => console.info('[PrototypeCanvasPhase2HoverTiming] ' + label + '=' + durationMs + 'ms'),
    );
    const { vite, browser } = fixture;
    try {
      await measure('IndexedDB project seeding', () => seedMainCanvasActions(browser, vite));
      await measure('FOLIO app startup + hydration', () => openSeededApp(browser, vite));
      await hidePropertiesInspector(browser);
      await hideLayersSidebar(browser);
      await measure('Prototype Canvas lazy mount', async () => {
        await browser.click('[data-testid="prototype-canvas-workspace-checkbox"]');
        await waitFor(browser, '!!document.querySelector("[data-testid=prototype-canvas-panel]")', 'Prototype Canvas mount');
      });
      await measure('Interact Mode activation', async () => {
        await browser.click('[data-testid="main-prototype-interact-mode"]');
        await waitFor(
          browser,
          'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"',
          'Main Canvas Interact Mode',
        );
        await waitFor(
          browser,
          'document.querySelector("[data-testid=prototype-canvas-panel]")?.classList.contains("is-source-interacting")',
          'Prototype artboard releases pointer hits to the source Canvas',
        );
      });

      // Opening Prototype Canvas can trigger the shared camera's CSS transform.
      // Wait for that fit/pan transition to finish before measuring a real pointer target;
      // otherwise CDP may dispatch to the element's previous screen position.
      await waitFor(
        browser,
        '(() => { const stage = document.querySelector(".canvas-stage"); return Boolean(stage) && !stage.getAnimations().some((animation) => animation.playState === "running"); })()',
        'shared Canvas camera transition to settle before Hover hit testing',
        5_000,
      );
      await browser.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');

      const hoverPoint = await browser.evaluate(`(() => {
        const artboard = document.querySelector('svg.artboard[data-prototype-mode="interact"]');
        const element = artboard?.querySelector('[data-node-id="hover-trigger"]');
        if (!artboard || !element) throw new Error("Interact artboard or Hover trigger is missing.");
        const rect = element.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const hit = document.elementFromPoint(x, y);
        const hitNode = hit?.closest('[data-node-id]');
        return {
          x, y,
          eventHandler: artboard.getAttribute('data-prototype-event-handler'),
          hitNodeId: hitNode?.getAttribute('data-node-id') ?? null,
          prototypeInteractionClass: document.querySelector('[data-testid="prototype-canvas-panel"]')?.className ?? null,
          hitTag: hit?.tagName ?? null,
          hitClass: hit instanceof Element ? String(hit.className?.baseVal ?? hit.className ?? '') : null,
          hitTestId: hit instanceof Element ? hit.getAttribute('data-testid') : null,
          hitHtml: hit instanceof Element ? hit.outerHTML.slice(0, 220) : null,
        };
      })()`);
      expect(hoverPoint.eventHandler).toBe('connected');
      expect(hoverPoint.hitNodeId, JSON.stringify(hoverPoint)).toBe('hover-trigger');
      await browser.evaluate(`(() => {
        window.__folioHoverPointerTrace = [];
        for (const type of ['pointerover', 'pointermove', 'mousemove', 'pointerout', 'mouseout']) {
          document.addEventListener(type, (event) => {
            const target = event.target instanceof Element ? event.target : null;
            const artboard = document.querySelector('svg.artboard[data-prototype-mode="interact"]');
            const hit = typeof event.clientX === 'number'
              ? document.elementFromPoint(event.clientX, event.clientY)
              : null;
            window.__folioHoverPointerTrace.push({
              type: event.type,
              targetNodeId: target?.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null,
              targetTag: target?.tagName ?? null,
              targetClass: target?.getAttribute('class') ?? null,
              hitNodeId: hit?.closest?.('[data-node-id]')?.getAttribute('data-node-id') ?? null,
              hitInsideArtboard: Boolean(artboard && hit && artboard.contains(hit)),
              x: event.clientX,
              y: event.clientY,
            });
          }, true);
        }
      })()`);
      await measure('hover pointer dispatch', () => browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverPoint.x, y: hoverPoint.y }));
      try {
        await measure('pointerEnter event delivery', () => waitFor(
          browser,
          'document.querySelector("svg.artboard[data-prototype-mode=interact]")?.getAttribute("data-prototype-last-event-type") === "pointerEnter" && document.querySelector("svg.artboard")?.getAttribute("data-prototype-last-node-path")?.split(",").includes("hover-trigger")',
          'Canvas to deliver pointerEnter for the actual Hover trigger node',
          5_000,
        ));
      } catch (error) {
        const evidence = await browser.evaluate(`(() => {
          const artboard = document.querySelector('svg.artboard[data-prototype-mode="interact"]');
          const hit = document.elementFromPoint(${JSON.stringify(hoverPoint.x)}, ${JSON.stringify(hoverPoint.y)});
          const node = hit?.closest?.('[data-node-id]');
          return {
            pointerTrace: window.__folioHoverPointerTrace?.slice(-30) ?? [],
            artboardBounds: artboard?.getBoundingClientRect().toJSON() ?? null,
            artboardPointerEvents: artboard ? getComputedStyle(artboard).pointerEvents : null,
            hitNodeId: node?.getAttribute('data-node-id') ?? null,
            hitTag: hit?.tagName ?? null,
            hitClass: hit?.getAttribute?.('class') ?? null,
            hitInsideArtboard: Boolean(artboard && hit && artboard.contains(hit)),
            lastEventType: artboard?.getAttribute('data-prototype-last-event-type') ?? null,
            lastNodePath: artboard?.getAttribute('data-prototype-last-node-path') ?? null,
          };
        })()`);
        throw new Error('Hover pointer input evidence: ' + JSON.stringify(evidence) + '; original=' + String(error));
      }
      try {
        await measure('hover runtime response (max 5s)', () => waitFor(
          browser,
          '!document.querySelector(".artboard [data-node-id=hover-target]")',
          'reversible Hover modifier to hide the rendered target layer',
          5_000,
        ));
      } catch (error) {
        const evidence = await browser.evaluate(`(() => {
          const artboard = document.querySelector('svg.artboard[data-prototype-mode="interact"]');
          const target = document.querySelector('.artboard [data-node-id="hover-target"]');
          return {
            bridgeDebug: window.__folioPrototypeBridgeDebug?.slice(-24) ?? [],
            lastEventType: artboard?.getAttribute('data-prototype-last-event-type') ?? null,
            lastNodePath: artboard?.getAttribute('data-prototype-last-node-path') ?? null,
            visibleOverrideIds: artboard?.getAttribute('data-test-visible-override-ids') ?? null,
            target: target ? {
              html: target.outerHTML,
              style: target.getAttribute('style'),
              computed: {
                display: getComputedStyle(target).display,
                visibility: getComputedStyle(target).visibility,
                opacity: getComputedStyle(target).opacity,
              },
            } : null,
          };
        })()`);
        throw new Error('Hover runtime evidence: ' + JSON.stringify(evidence) + '; original=' + String(error));
      }

      const leavePoint = await browser.evaluate('(() => { const element = document.querySelector("[data-testid=main-prototype-edit-mode]"); if (!element) throw new Error("Edit Mode control is missing"); const rect = element.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()');
      await measure('pointer-leave dispatch', () => browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: leavePoint.x, y: leavePoint.y }));
      await measure('hover reversal response (max 5s)', () => waitFor(
        browser,
        '!!document.querySelector(".artboard [data-node-id=hover-target]")',
        'pointer leave to reverse the Hover modifier back to Base',
        5_000,
      ));
      expect(await browser.evaluate('document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed")')).toBe('true');
    } finally {
      await browser.cleanup();
      await vite.close();
    }
  }, 90_000);

  browserIt('executes openOverlay, scrollToSection and navigatePage from Main Canvas click actions', async () => {
    const fixture = await createBrowserFixture('folio-prototype-phase2-main-actions-');
    const { vite, browser } = fixture;
    try {
      await seedMainCanvasActions(browser, vite);
      await openSeededApp(browser, vite);
      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"',
        'Main Canvas Interact Mode',
      );

      await browser.click('[data-node-id="overlay-trigger"]');
      await waitFor(browser, '!!document.querySelector("[data-node-id=overlay-panel]")', 'openOverlay action to reveal the overlay layer');

      await browser.click('[data-node-id="scroll-trigger"]');
      await waitFor(
        browser,
        'document.querySelector(".canvas-scroll-area")?.scrollTop > 0',
        'scrollToSection action to move the existing Main Canvas scroll container',
      );

      await browser.click('[data-node-id="navigate-trigger"]');
      await waitFor(
        browser,
        '!!document.querySelector("[data-node-id=destination-marker]")',
        'navigatePage action to switch to the target page',
        45000,
      );
      expect(await browser.evaluate('document.querySelector("[data-node-id=destination-marker]")?.getAttribute("data-node-id")')).toBe('destination-marker');
    } finally {
      await browser.cleanup();
      await vite.close();
    }
  }, 90_000);

  browserIt('round-trips an edge-owned raw Logic fragment through Custom Logic X-Ray and back to Prototype Canvas', async () => {
    const fixture = await createBrowserFixture('folio-prototype-phase2-custom-logic-');
    const { vite, browser } = fixture;
    const traceSlowOperation = (label, original) => async (...args) => {
      const startedAt = Date.now();
      try {
        return await original(...args);
      } catch (error) {
        const detail = typeof args[0] === 'string' ? args[0].slice(0, 360) : JSON.stringify(args[0] ?? null);
        console.error('[PrototypeCanvasPhase2XRayTrace] ' + label + ' failed after ' + (Date.now() - startedAt) + 'ms; detail=' + detail + '; error=' + String(error));
        throw error;
      } finally {
        const elapsedMs = Date.now() - startedAt;
        if (elapsedMs >= 1500) {
          const detail = typeof args[0] === 'string' ? args[0].slice(0, 240) : JSON.stringify(args[0] ?? null);
          console.info('[PrototypeCanvasPhase2XRayTrace] ' + label + ' took ' + elapsedMs + 'ms; detail=' + detail);
        }
      }
    };
    browser.evaluate = traceSlowOperation('Runtime.evaluate', browser.evaluate.bind(browser));
    browser.click = traceSlowOperation('click', browser.click.bind(browser));
    browser.focus = traceSlowOperation('focus', browser.focus.bind(browser));
    browser.send = traceSlowOperation('DevTools input', browser.send.bind(browser));
    try {
      const seed = await seedCustomLogicProject(browser);
      await openSeededApp(browser, vite);
      await hidePropertiesInspector(browser);
      await browser.click('[data-testid="prototype-canvas-workspace-checkbox"]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-dock-add]")', 'Prototype Dock plus actions');
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-flow-toggle]")', 'Prototype Dock Flow / Graph menu item');
      await browser.click('[data-testid="prototype-flow-toggle"]', { preserveViewportPosition: true });
      const logicFlowToggleEvidence = await browser.evaluate(`(() => ({
        plusMenuClosed: !document.querySelector('.prototype-dock-add-menu'),
        graphMounted: Boolean(document.querySelector('[data-testid="prototype-state-graph"]')),
        edgeMounted: Boolean(document.querySelector('[data-edge-id="logic-edge"]')),
      }))()`);
      console.info('[Prototype Flow Graph X-Ray click evidence] ' + JSON.stringify(logicFlowToggleEvidence));
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'Flow / Graph menu activation for Custom Logic');
      await waitFor(browser, '!!document.querySelector("[data-edge-id=logic-edge]")', 'seeded Prototype transition edge');
      const edgeHitSelector = '[data-testid="prototype-graph-edge-inspector-logic-edge"]';
      await browser.evaluate('document.querySelector(' + JSON.stringify(edgeHitSelector) + ')?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" })');
      const edgeHitPoint = await browser.evaluate('(() => {'
        + 'const button = document.querySelector(' + JSON.stringify(edgeHitSelector) + ');'
        + 'if (!button) throw new Error("Transition midpoint triangle is missing.");'
        + 'const rect = button.getBoundingClientRect();'
        + 'const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;'
        + 'const hit = document.elementFromPoint(x, y); '
        + 'return { x, y, receivesMouse: hit?.closest("button") === button, '
        + 'hitTag: hit?.tagName ?? null, hitClass: hit instanceof Element ? String(hit.className?.baseVal ?? hit.className ?? "") : null, '
        + 'hitTestId: hit instanceof Element ? hit.getAttribute("data-testid") : null, hitHtml: hit instanceof Element ? hit.outerHTML.slice(0, 220) : null, '
        + 'pointerEvents: getComputedStyle(button).pointerEvents, tagName: button.tagName, '
        + 'tabIndex: button.tabIndex, ariaLabel: button.getAttribute("aria-label") };'
        + '})()');
      expect(edgeHitPoint.receivesMouse, JSON.stringify(edgeHitPoint)).toBe(true);
      expect(edgeHitPoint.pointerEvents).toBe('auto');
      expect(edgeHitPoint.tagName).toBe('BUTTON');
      expect(edgeHitPoint.tabIndex).toBe(0);
      expect(edgeHitPoint.ariaLabel).toContain('Open settings');
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: edgeHitPoint.x, y: edgeHitPoint.y });
      await browser.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: edgeHitPoint.x, y: edgeHitPoint.y, button: 'left', buttons: 1, clickCount: 1 });
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: edgeHitPoint.x, y: edgeHitPoint.y, button: 'left', buttons: 0, clickCount: 1 });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector]")', 'mouse click on the midpoint triangle opens its transition inspector');
      await browser.focus(edgeHitSelector);
      expect(await browser.evaluate('document.activeElement === document.querySelector(' + JSON.stringify(edgeHitSelector) + ')')).toBe(true);
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-custom-logic-badge]")', 'Custom Logic badge on the selected edge');
      // Let Chromium reveal the floating inspector's real hit target inside the
      // shared scroll viewport before dispatching the user-equivalent click.
      await browser.click('[data-testid="prototype-custom-logic-badge"]');
      await waitFor(browser, '!!document.querySelector(".prototype-edge-logic-overlay [data-testid=node-logic-palette]")', 'Node Logic X-Ray projection');

      await waitFor(
        browser,
        'document.querySelector(".prototype-edge-logic-overlay [data-logic-node-id=' + seed.guardNodeId + '].is-selected") && document.querySelector(".prototype-edge-logic-overlay [data-logic-node-id=' + seed.sideEffectNodeId + '].is-selected")',
        'X-Ray to focus the guard and side-effect Logic nodes',
      );

      await browser.evaluate(`(() => {
        const overlay = document.querySelector('.prototype-edge-logic-overlay');
        const item = overlay?.querySelector('[data-testid="node-logic-palette"] .nl-palette-item');
        item?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
        return null;
      })()`);
      const xrayPaletteHit = await browser.evaluate(`(() => {
        const overlay = document.querySelector('.prototype-edge-logic-overlay');
        const item = overlay?.querySelector('[data-testid="node-logic-palette"] .nl-palette-item');
        const rect = item?.getBoundingClientRect();
        const x = rect ? rect.left + rect.width / 2 : 0;
        const y = rect ? rect.top + rect.height / 2 : 0;
        const hit = rect ? document.elementFromPoint(x, y) : null;
        return {
          overlayExists: Boolean(overlay),
          overlayPointerEvents: overlay ? getComputedStyle(overlay).pointerEvents : null,
          itemExists: Boolean(item),
          itemSize: rect ? { width: rect.width, height: rect.height } : null,
          hitWithinOverlay: Boolean(hit && overlay?.contains(hit)),
          hitClosestItem: hit?.closest('.nl-palette-item') === item,
          hitTag: hit?.tagName ?? null,
        };
      })()`);
      expect(xrayPaletteHit.overlayExists).toBe(true);
      expect(xrayPaletteHit.overlayPointerEvents).toBe('auto');
      expect(xrayPaletteHit.itemExists).toBe(true);
      expect(xrayPaletteHit.itemSize?.width).toBeGreaterThan(0);
      expect(xrayPaletteHit.itemSize?.height).toBeGreaterThan(0);
      expect(xrayPaletteHit.hitWithinOverlay).toBe(true);
      expect(xrayPaletteHit.hitClosestItem).toBe(true);
      await browser.click('.prototype-edge-logic-overlay [data-testid="node-logic-palette"] .nl-palette-item', { preserveViewportPosition: true });
      const deadline = Date.now() + 45000;
      let persisted = null;
      while (Date.now() < deadline) {
        const saved = await readSavedProject(browser);
        const page = saved?.pages?.find((item) => item.id === seed.pageId);
        const patch = page?.prototypeScope?.transitions?.['logic-edge']?.customLogicPatch;
        if (patch && patch.nodes.length > seed.originalNodeCount) {
          persisted = {
            nodeCount: patch.nodes.length,
            newNodeId: patch.nodes[patch.nodes.length - 1].id,
            nodeIds: patch.nodes.map((node) => node.id),
            logicGraphCount: saved.logicGraphs.length,
          };
          break;
        }
        await delay(120);
      }
      expect(persisted).not.toBeNull();
      expect(persisted.logicGraphCount).toBe(0);
      const activeProjectionEvidence = await browser.evaluate(`(() => {
        const projection = document.querySelector('[data-testid="prototype-edge-logic-projection"]');
        return {
          mounted: Boolean(projection),
          projectedNodeIds: (projection?.getAttribute('data-projection-node-ids') ?? '').split(',').filter(Boolean),
          projectedNodeCount: Number(projection?.getAttribute('data-projection-node-count') ?? 0),
          projectionSession: Number(projection?.getAttribute('data-projection-session') ?? 0),
          transitionId: projection?.querySelector('.prototype-edge-logic-header small')?.textContent ?? null,
        };
      })()`);
      console.info('[Prototype Custom Logic active projection evidence] ' + JSON.stringify({
        persistedNodeIds: persisted.nodeIds,
        ...activeProjectionEvidence,
      }));
      expect(activeProjectionEvidence.mounted).toBe(true);
      expect(activeProjectionEvidence.projectedNodeIds).toEqual(persisted.nodeIds);

      await browser.evaluate('document.querySelector("[data-testid=prototype-edge-logic-close]")?.scrollIntoView({ block: "center", behavior: "instant" })');
      await browser.click('[data-testid="prototype-edge-logic-close"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-custom-logic-badge]")', 'return to the Prototype Edge inspector');
      await browser.click('[data-testid="prototype-custom-logic-badge"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-edge-logic-projection]")',
        'Custom Logic projection remounted from the current edge-owned AST',
      );
      const reopenedProjectionEvidence = await browser.evaluate(`(() => {
        const projection = document.querySelector('[data-testid="prototype-edge-logic-projection"]');
        const nodeIds = (projection?.getAttribute('data-projection-node-ids') ?? '')
          .split(',')
          .filter(Boolean);
        const visibleNodeIds = Array.from(projection?.querySelectorAll('[data-logic-node-id]') ?? [])
          .map((node) => node.getAttribute('data-logic-node-id'));
        return {
          projectedNodeCount: Number(projection?.getAttribute('data-projection-node-count') ?? 0),
          projectionSession: Number(projection?.getAttribute('data-projection-session') ?? 0),
          projectedNodeIds: nodeIds,
          visibleNodeIds,
          newNodeIncludedInProjection: nodeIds.includes(${JSON.stringify(persisted.newNodeId)}),
          newNodeRendered: visibleNodeIds.includes(${JSON.stringify(persisted.newNodeId)}),
        };
      })()`);
      console.info('[Prototype Custom Logic reopen evidence] ' + JSON.stringify(reopenedProjectionEvidence));
      expect(reopenedProjectionEvidence.projectedNodeCount).toBe(persisted.nodeCount);
      expect(reopenedProjectionEvidence.projectionSession).toBeGreaterThan(activeProjectionEvidence.projectionSession);
      expect(reopenedProjectionEvidence.newNodeIncludedInProjection).toBe(true);
      await waitFor(
        browser,
        '!!document.querySelector("[data-logic-node-id=' + persisted.newNodeId + ']")',
        'Prototype AST projection to restore the newly authored Logic node',
      );
      await waitFor(
        browser,
        'document.querySelector("[data-logic-node-id=' + seed.guardNodeId + '].is-selected")',
        'X-Ray selection to remain anchored on the guard node after round-trip',
      );
      const finalProject = await readSavedProject(browser);
      const finalPage = finalProject.pages.find((item) => item.id === seed.pageId);
      const finalPatch = finalPage.prototypeScope.transitions['logic-edge'].customLogicPatch;
      expect(finalPatch.nodes).toHaveLength(persisted.nodeCount);
      expect(finalProject.logicGraphs).toHaveLength(0);
      expect(finalPatch.guardNodeIds).toContain(seed.guardNodeId);
      expect(finalPatch.sideEffectNodeIds).toContain(seed.sideEffectNodeId);
      const expectedPatch = JSON.stringify(finalPatch);

      await browser.evaluate('document.querySelector("[data-testid=prototype-edge-logic-close]")?.scrollIntoView({ block: "center", behavior: "instant" })');
      await browser.click('[data-testid="prototype-edge-logic-close"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector]")', 'return to the editable Prototype Edge inspector');

      await browser.evaluate(`(() => {
        const trigger = document.querySelector('[data-testid="prototype-edge-trigger-type"]');
        if (!(trigger instanceof HTMLSelectElement)) throw new Error('Prototype edge trigger control is missing.');
        const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        if (!setValue) throw new Error('Native select value setter is unavailable.');
        setValue.call(trigger, 'doubleClick');
        trigger.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-edge-trigger-type]")?.value === "doubleClick"',
        'double-click trigger update to reach the selected Prototype edge',
      );
      await browser.evaluate(`(() => {
        const duration = document.querySelector('[data-testid=prototype-edge-inspector] input[role=spinbutton]');
        if (!duration) throw new Error('Prototype edge motion control is missing.');
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setValue) throw new Error('Native numeric-input value setter is unavailable.');
        setValue.call(duration, '640');
        duration.dispatchEvent(new Event('input', { bubbles: true }));
        duration.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-edge-trigger-type]")?.value === "doubleClick" && document.querySelector("[data-testid=prototype-edge-inspector] input[role=spinbutton]")?.value === "640"',
        'trigger and motion updates to reach the selected Prototype edge',
      );

      // The selected-edge inspector is a floating interactive panel. Close it
      // explicitly before targeting the graph node beneath its overlay.
      await browser.click('[data-testid="prototype-edge-inspector-close"]');
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-edge-inspector]")',
        'close the selected-edge inspector before selecting another Flow state',
      );
      await browser.click('[data-state-id="open"]');
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-state-inspector]")',
        'select the state without auto-opening its inspector in Flow view',
      );
      await browser.click('[data-testid="prototype-graph-return-to-dock"]', { preserveViewportPosition: true });
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-state-graph]")', 'return to the Artboards workspace');
      // The v1 migration promotes the unique Closed → Open transition
      // into the Dock's organization tree. Return to the root and explicitly
      // enter Closed's branch before selecting its Open child.
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-dock-state-card-closed]")',
        'Closed initial state visible from the root State Dock',
      );
      await browser.click('[data-testid="prototype-dock-branch-closed"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-dock-state-card-open]")',
        'Open child state visible inside the Closed branch',
      );
      await browser.click('[data-testid="prototype-dock-state-card-open"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector(".prototype-canvas-artboard[data-state-id=open]")?.classList.contains("is-selected")',
        'promote Open state from the persistent Dock',
      );
      const inspectorSettingsSelector = '[data-testid="prototype-dock-state-settings-open"]';
      const inspectorCardPoint = await browser.evaluate(`(() => {
        const card = document.querySelector('[data-testid="prototype-dock-state-card-open"]');
        const rect = card?.getBoundingClientRect();
        if (!rect) throw new Error('Open Dock card is missing.');
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...inspectorCardPoint });
      await waitFor(
        browser,
        'getComputedStyle(document.querySelector(' + JSON.stringify(inspectorSettingsSelector) + ')).display !== "none"',
        'Open state Inspector control to reveal from its Dock card',
      );
      await browser.click(inspectorSettingsSelector, { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-state-inspector] h3")?.textContent?.includes("Open")',
        'explicitly open the selected state inspector for visual override editing',
      );
      const visibilityControlEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-state-inspector"]');
        const visibility = panel?.querySelector('[data-testid="prototype-override-visible"]');
        const followActiveTarget = panel?.querySelector('[data-testid="prototype-follow-enabled"]');
        return {
          visibilityControlLabel: visibility?.closest('label')?.textContent?.trim() ?? null,
          visibilityInitiallyChecked: visibility?.checked ?? null,
          followActiveTargetLabel: followActiveTarget?.closest('label')?.textContent?.trim() ?? null,
          followActiveTargetInitiallyChecked: followActiveTarget?.checked ?? null,
        };
      })()`);
      expect(visibilityControlEvidence.visibilityControlLabel).toBe('Visible in this state');
      expect(visibilityControlEvidence.visibilityInitiallyChecked).toBe(true);
      expect(visibilityControlEvidence.followActiveTargetLabel).toContain('Enable visual follower');
      expect(visibilityControlEvidence.followActiveTargetInitiallyChecked).toBe(false);
      await browser.click('[data-testid="prototype-override-visible"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-override-visible]")?.checked === false && document.querySelector("[data-testid=prototype-follow-enabled]")?.checked === false',
        'the selected layer is hidden without enabling Follow Active Target',
      );
      const mutationDeadline = Date.now() + 30000;
      let postEditProject = null;
      while (Date.now() < mutationDeadline) {
        const saved = await readSavedProject(browser);
        const savedPage = saved?.pages?.find((item) => item.id === seed.pageId);
        const savedEdge = savedPage?.prototypeScope?.transitions?.['logic-edge'];
        const openState = savedPage?.prototypeScope?.states?.open;
        const visualOverride = openState?.propertyOverrides?.['logic-source-button'];
        if (savedEdge?.trigger?.type === 'doubleClick' && savedEdge?.motion?.durationMs === 640 && visualOverride?.visible === false) {
          postEditProject = saved;
          break;
        }
        await delay(120);
      }
      if (!postEditProject) {
        const postEditFailureEvidence = await browser.evaluate(`(() => {
          const panel = document.querySelector('[data-testid="prototype-state-inspector"]');
          const visibilityCheckbox = panel?.querySelector('[data-testid="prototype-override-visible"]');
          const followActiveTargetCheckbox = panel?.querySelector('[data-testid="prototype-follow-enabled"]');
          const scopeId = document.querySelector('.prototype-canvas-scope-identity')?.textContent ?? '';
          const memory = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v1') || '{}')[scopeId] ?? null;
          return {
            inspectorHeading: panel?.querySelector('h3')?.textContent ?? null,
            visibilityCheckbox: visibilityCheckbox ? { checked: visibilityCheckbox.checked, outerHTML: visibilityCheckbox.outerHTML } : null,
            followActiveTargetCheckbox: followActiveTargetCheckbox ? { checked: followActiveTargetCheckbox.checked, outerHTML: followActiveTargetCheckbox.outerHTML } : null,
            memory,
            graphInputTrace: window.__folioPrototypeGraphInputTrace ?? [],
          };
        })()`);
        const latest = await readSavedProject(browser);
        const savedPage = latest?.pages?.find((item) => item.id === seed.pageId);
        throw new Error('Prototype state visibility override did not persist: ' + JSON.stringify({
          evidence: postEditFailureEvidence,
          savedTransition: savedPage?.prototypeScope?.transitions?.['logic-edge'] ?? null,
          savedOpenState: savedPage?.prototypeScope?.states?.open ?? null,
        }));
      }
      const postEditPage = postEditProject.pages.find((item) => item.id === seed.pageId);
      expect(postEditPage.prototypeScope.followActiveTarget).toBeUndefined();
      const postEditEdge = postEditPage.prototypeScope.transitions['logic-edge'];
      expect(JSON.stringify(postEditEdge.customLogicPatch)).toBe(expectedPatch);
      expect(postEditEdge.customLogicPatch.nodes).toEqual(finalPatch.nodes);
      expect(postEditEdge.customLogicPatch.connections).toEqual(finalPatch.connections);
      expect(postEditEdge.customLogicPatch.guardNodeIds).toEqual(finalPatch.guardNodeIds);
      expect(postEditEdge.customLogicPatch.sideEffectNodeIds).toEqual(finalPatch.sideEffectNodeIds);
      expect(postEditEdge.trigger.type).toBe('doubleClick');
      expect(postEditEdge.motion.durationMs).toBe(640);
      expect(postEditPage.prototypeScope.states.open.propertyOverrides['logic-source-button'].visible).toBe(false);
    } finally {
      await browser.cleanup();
      await vite.close();
    }
  }, 90_000);

  browserIt('routes Scroll Experience progress to one targeted Component Instance without mutating its sibling instance', async () => {
    const fixture = await createBrowserFixture('folio-prototype-phase2-component-scroll-');
    const { vite, browser } = fixture;
    try {
      const seed = await seedComponentInstanceScrollProject(browser);
      await openSeededApp(browser, vite);
      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"',
        'Main Canvas Interact Mode',
      );
      const before = await browser.evaluate('(() => { const count = (id) => { const instance = document.querySelector("[data-node-id=" + JSON.stringify(id) + "].component-instance-artwork"); const artwork = Array.from(instance?.children ?? []).find((child) => child.tagName.toLowerCase() === "g" && child.hasAttribute("transform")); return artwork?.querySelectorAll("text").length ?? -1; }; return { a: count("scroll-instance-a"), b: count("scroll-instance-b") }; })()');
      expect(before).toEqual({ a: 1, b: 1 });

      const previewHtml = await buildSavedProjectLivePreviewHtml(browser, seed.pageId);
      expect(previewHtml).toContain('folio-scroll-progress');
      await browser.evaluate(`(() => {
        window.__folioPhase2PreviewReady = false;
        window.__folioPhase2ScrollEvents = [];
        window.__folioPhase2ScrollSources = [];
        window.__folioPhase2ScrollGeometry = null;
        window.__folioPhase2ScrollApplied = [];
        window.__folioPhase2ScrollDriverErrors = [];
        window.addEventListener('message', (event) => {
          if (!event.data || typeof event.data !== 'object') return;
          if (event.data.type === 'FOLIO_PHASE2_PREVIEW_READY') window.__folioPhase2PreviewReady = true;
          if (event.data.type === 'FOLIO_PHASE2_SCROLL_GEOMETRY') window.__folioPhase2ScrollGeometry = event.data;
          if (event.data.type === 'FOLIO_PHASE2_SCROLL_APPLIED') window.__folioPhase2ScrollApplied.push(event.data);
          if (event.data.type === 'FOLIO_PHASE2_SCROLL_DRIVER_ERROR') window.__folioPhase2ScrollDriverErrors.push(event.data);
          if (event.data.type === 'folio-scroll-progress') {
            window.__folioPhase2ScrollEvents.push(event.data.detail);
            const frame = document.querySelector('[data-testid="phase2-scroll-experience-preview"]');
            window.__folioPhase2ScrollSources.push({
              ownedFrame: Boolean(frame && event.source === frame.contentWindow),
              opaqueSandboxOrigin: event.origin === 'null',
            });
          }
        });
      })()`);
      const previewFrame = await browser.evaluate(`(() => {
        const frame = document.createElement('iframe');
        frame.setAttribute('data-testid', 'phase2-scroll-experience-preview');
        frame.setAttribute('sandbox', 'allow-scripts');
        frame.style.cssText = 'position:fixed;left:0;top:0;width:640px;height:480px;opacity:0.01;pointer-events:none;border:0;z-index:-1';
        const html = ${JSON.stringify(previewHtml)};
        const driver = '<script>(function(){var triggerId="scroll-instance-a__component-scroll-section";window.addEventListener("message",function(event){var data=event.data;if(!data||typeof data!=="object")return;if(data.type==="FOLIO_PHASE2_TEST_REQUEST_GEOMETRY"){var attempts=0;var measure=function(){var all=Array.prototype.slice.call(document.querySelectorAll("[data-folio-id]"));var target=all.find(function(node){return node.getAttribute("data-folio-id")===triggerId;});if(!target){if(++attempts<80){window.setTimeout(measure,25);return;}window.parent.postMessage({type:"FOLIO_PHASE2_SCROLL_DRIVER_ERROR",message:"Scoped component trigger element was not rendered",availableNodeIds:all.map(function(node){return node.getAttribute("data-folio-id");}).slice(0,40)},"*");return;}var rect=target.getBoundingClientRect();var scroller=document.scrollingElement||document.documentElement;var offset=window.pageYOffset||scroller.scrollTop||0;var page=target.closest?target.closest("main[data-folio-page]"):null;var pageRect=page?page.getBoundingClientRect():null;var axisScale=page&&page.offsetHeight>0?pageRect.height/page.offsetHeight:1;if(!Number.isFinite(axisScale)||axisScale<=0)axisScale=1;var triggerStart=page?offset+pageRect.top+(rect.top-pageRect.top)/axisScale:offset+rect.top;var triggerSize=rect.height/axisScale;window.parent.postMessage({type:"FOLIO_PHASE2_SCROLL_GEOMETRY",triggerStart:triggerStart,triggerSize:triggerSize,viewportHeight:scroller.clientHeight,contentHeight:scroller.scrollHeight},"*");};measure();}if(data.type==="FOLIO_PHASE2_TEST_SCROLL"){var scroller=document.scrollingElement||document.documentElement||document.body;var requested=Number(data.top);if(!Number.isFinite(requested)){window.parent.postMessage({type:"FOLIO_PHASE2_SCROLL_DRIVER_ERROR",message:"Requested scroll offset is not finite",requestedTop:data.top},"*");return;}var maxScroll=Math.max(0,scroller.scrollHeight-scroller.clientHeight);var target=Math.max(0,Math.min(requested,maxScroll));scroller.scrollTop=target;if(Math.abs(scroller.scrollTop-target)>1){document.documentElement.scrollTop=target;if(document.body)document.body.scrollTop=target;}window.requestAnimationFrame(function(){window.requestAnimationFrame(function(){var root=document.scrollingElement||document.documentElement||document.body;window.parent.postMessage({type:"FOLIO_PHASE2_SCROLL_APPLIED",requestedTop:requested,clampedTop:target,pageYOffset:window.pageYOffset||0,scrollTop:root.scrollTop||0,scrollHeight:root.scrollHeight||0,clientHeight:root.clientHeight||0,maxScroll:Math.max(0,(root.scrollHeight||0)-(root.clientHeight||0)),scrollRoot:root.tagName,documentElementScrollTop:document.documentElement.scrollTop||0,bodyScrollTop:document.body?.scrollTop||0},"*");});});}});window.parent.postMessage({type:"FOLIO_PHASE2_PREVIEW_READY"},"*");})();<\\/script>';
        frame.srcdoc = html.replace(/<head([^>]*)>/i, (match) => match + driver);
        document.body.appendChild(frame);
        return true;
      })()`);
      expect(previewFrame).toBe(true);
      expect(previewHtml).toContain('scroll-instance-a__component-scroll-section');
      expect(previewHtml).toContain('scroll-instance-a__component-scroll-progress');
      expect(previewHtml).toContain('"componentId":"' + seed.componentId + '" '.trim());
      expect(previewHtml).toContain('"instanceId":"scroll-instance-a"');
      await waitFor(browser, 'window.__folioPhase2PreviewReady === true', 'sandboxed Live Preview iframe to load');
      await browser.evaluate(`(() => {
        const frame = document.querySelector('[data-testid="phase2-scroll-experience-preview"]');
        if (!frame?.contentWindow) throw new Error('Sandboxed Live Preview frame is unavailable.');
        frame.contentWindow.postMessage({type:'FOLIO_PHASE2_TEST_REQUEST_GEOMETRY'}, '*');
      })()`);
      await waitFor(browser,'Boolean(window.__folioPhase2ScrollGeometry) || window.__folioPhase2ScrollDriverErrors.length > 0','Live Preview driver to resolve trigger geometry',5_000);
      const scrollGeometry = await browser.evaluate('window.__folioPhase2ScrollGeometry');
      const scrollDriverErrors = await browser.evaluate('window.__folioPhase2ScrollDriverErrors');
      expect(scrollDriverErrors).toEqual([]);
      expect(scrollGeometry.triggerSize).toBeGreaterThan(0);
      expect(scrollGeometry.contentHeight).toBeGreaterThan(scrollGeometry.viewportHeight);
      await browser.evaluate(`(() => {
        const frame = document.querySelector('[data-testid="phase2-scroll-experience-preview"]');
        if (!frame?.contentWindow) throw new Error('Sandboxed Live Preview frame is unavailable.');
        const targetTop = window.__folioPhase2ScrollGeometry.triggerStart + window.__folioPhase2ScrollGeometry.triggerSize * 0.5;
        // One deterministic scroll reaches the midpoint. A repeating timer adds
        // no coverage here and can starve Chromium while the iframe dispatches
        // scroll progress back into the live app.
        frame.contentWindow.postMessage({type:'FOLIO_PHASE2_TEST_SCROLL',top:targetTop}, '*');
      })()`);
      await waitFor(browser,'window.__folioPhase2ScrollApplied.some((entry) => Math.abs(entry.scrollTop - Math.max(0, Math.min(window.__folioPhase2ScrollGeometry.triggerStart + window.__folioPhase2ScrollGeometry.triggerSize * 0.5, entry.maxScroll))) < 2)','sandboxed preview scrolling root to apply the measured midpoint scroll offset',5_000);
      await waitFor(
        browser,
        'window.__folioPhase2ScrollEvents.some((detail) => detail?.componentId === ' + JSON.stringify(seed.componentId) + ' && detail?.instanceId === "scroll-instance-a" && detail?.progress > 0.4 && detail?.progress < 0.6)',
        'Scroll Experience Engine to publish the targeted Component Instance midpoint progress after actual iframe scrolling',
        5_000,
      );
      const scrollProgressEvents = await browser.evaluate('window.__folioPhase2ScrollEvents');
      expect(scrollProgressEvents.some((detail) => detail?.componentId === seed.componentId && detail?.instanceId === "scroll-instance-a" && detail?.progress > 0.4 && detail?.progress < 0.6)).toBe(true);
      const scrollSources = await browser.evaluate('window.__folioPhase2ScrollSources');
      expect(scrollSources.some((source) => source.ownedFrame && source.opaqueSandboxOrigin)).toBe(true);
      await waitFor(
        browser,
        'window.__folioPrototypeBridgeDebug?.some((entry) => entry.stage === "transient-node-overrides-committed" && entry.overrideIds?.includes("scroll-instance-a__component-scroll-section"))',
        'targeted Component Instance override to commit into workspace state',
        5_000,
      );
      try {
        await waitFor(
          browser,
          'document.querySelector("[data-node-id=scroll-instance-a]")?.textContent?.includes("INSTANCE SCROLL MARKER") === false && document.querySelector("[data-node-id=scroll-instance-b]")?.textContent?.includes("INSTANCE SCROLL MARKER") === true',
          'forwarded scrollTrigger to affect only scroll-instance-a while preserving scroll-instance-b',
          30000,
        );
      } catch (error) {
        const bridgeDiagnostics = await browser.evaluate(
          'window.__folioPrototypeBridgeDebug?.filter((entry) => String(entry.stage ?? "").startsWith("scroll-") || entry.stage === "transient-node-overrides-committed") ?? []',
        );
        const currentArtwork = await browser.evaluate('(() => ({ aHasMarker: document.querySelector("[data-node-id=scroll-instance-a]")?.textContent?.includes("INSTANCE SCROLL MARKER") ?? null, bHasMarker: document.querySelector("[data-node-id=scroll-instance-b]")?.textContent?.includes("INSTANCE SCROLL MARKER") ?? null, aText: document.querySelector("[data-node-id=scroll-instance-a]")?.textContent ?? null, bText: document.querySelector("[data-node-id=scroll-instance-b]")?.textContent ?? null }))()');
        throw new Error(String(error) + '; bridgeDiagnostics=' + JSON.stringify(bridgeDiagnostics) + '; currentArtwork=' + JSON.stringify(currentArtwork));
      }
      await browser.evaluate('if (window.__folioPhase2ScrollPump) clearInterval(window.__folioPhase2ScrollPump)');
      expect(await browser.evaluate('window.__folioPhase2ScrollSources.some((source) => source.ownedFrame && source.opaqueSandboxOrigin)')).toBe(true);
      const after = await browser.evaluate('(() => ({ a: document.querySelector("[data-node-id=scroll-instance-a]")?.textContent ?? "", b: document.querySelector("[data-node-id=scroll-instance-b]")?.textContent ?? "" }))()');
      const normalizedAfter = {
        a: after.a.replace(/\s+/g, ''),
        b: after.b.replace(/\s+/g, ''),
      };
      expect(normalizedAfter.a).not.toContain('INSTANCESCROLLMARKER');
      expect(normalizedAfter.b).toContain('INSTANCESCROLLMARKER');
    } finally {
      await browser.evaluate('if (window.__folioPhase2ScrollPump) clearInterval(window.__folioPhase2ScrollPump)');
      await browser.cleanup();
      await vite.close();
    }
  }, 75_000);
});
