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

async function ensurePrototypeDockExpanded(browser) {
  await waitFor(browser, '!!document.querySelector("[data-testid=prototype-floating-dock]")', 'Prototype State Dock mount');
  const dockState = await browser.evaluate(
    'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") ?? null',
  );
  if (dockState === 'resting') {
    await browser.click('[data-testid="prototype-dock-expand"]', { preserveViewportPosition: true });
  }
  await waitFor(
    browser,
    'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") === "expanded"',
    'Prototype State Dock expanded',
  );
}

async function createBrowserFixture(prefix) {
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
    return { vite, browser };
  } catch (error) {
    await browser?.cleanup?.();
    await vite.close();
    throw error;
  }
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

async function seedActiveTargetInspectorProject(browser) {
  return browser.evaluate('(' + (async function seed(load) {
    const factory = await load('/src/core/document/factory.ts');
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    const project = factory.createInitialProject('Universal Active Target Inspector Browser');
    const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
    const makeNode = (id, name, x, y, width = 84, height = 48) => {
      const node = factory.createRectNode();
      node.id = id;
      node.name = name;
      node.x = x;
      node.y = y;
      node.width = width;
      node.height = height;
      return node;
    };
    const home = makeNode('nav-item-home', 'Home Item', 520, 90);
    const search = makeNode('nav-item-search', 'Search Item', 630, 90);
    const saved = makeNode('nav-item-saved', 'Saved Item', 740, 90);
    const profile = makeNode('nav-item-profile', 'Profile Item', 850, 90);
    const indicatorA = makeNode('nav-indicator-a', 'Indicator A', 520, 150, 24, 24);
    const indicatorB = makeNode('nav-indicator-b', 'Indicator B', 520, 150, 24, 24);
    page.document.nodes = [home, search, saved, profile, indicatorA, indicatorB];
    const makeState = (id, name, layer, activeTargetNodeId, graphPosition) => ({
      id, name, layer, activeTargetNodeId,
      propertyOverrides: {},
      addedNodeIds: [],
      graphPosition,
    });
    page.prototypeScope = {
      schemaVersion: 1,
      scopeId: 'page:' + page.id,
      scopeKind: 'page',
      initialStateId: 'base',
      states: {
        base: makeState('base', 'Base', 'base', home.id, { x: 40, y: 60 }),
        alpha: makeState('alpha', 'Alpha', 'modifier', home.id, { x: 360, y: 60 }),
        beta: makeState('beta', 'Beta', 'modifier', search.id, { x: 360, y: 220 }),
        gamma: makeState('gamma', 'Gamma', 'modifier', saved.id, { x: 40, y: 260 }),
      },
      transitions: {
        'manual-edge': {
          id: 'manual-edge',
          sourceStateId: 'base',
          sourceNodeId: home.id,
          targetStateId: 'alpha',
          trigger: { type: 'click' },
          action: { type: 'setState', targetStateId: 'alpha' },
          motion: { easing: 'ease-out', durationMs: 120 },
        },
      },
      followActiveTarget: {
        indicatorNodeId: indicatorA.id,
        fallbackTargetNodeId: home.id,
        motion: { easing: 'ease-out', durationMs: 180 },
      },
      activeTargetBindings: [
        { itemNodeId: home.id, targetStateId: 'alpha', trigger: 'click' },
        { itemNodeId: search.id, targetStateId: 'beta', trigger: 'click' },
      ],
    };
    await persistence.saveProjectAndActivate(project);
    return { pageId: page.id, itemIds: [home.id, search.id, saved.id, profile.id], indicatorIds: [indicatorA.id, indicatorB.id] };
  }).toString() + ')(async (path) => import(new URL(path, location.origin).href))');
}

async function readSavedProject(browser, phase = 'unspecified') {
  console.info('[Active Target Inspector] IndexedDB read start: ' + phase);
  const project = await browser.evaluate('(' + (async function read(load) {
    const persistence = await load('/src/core/persistence/indexedDb.ts');
    return persistence.loadMostRecentProject();
  }).toString() + ')(async (path) => import(new URL(path, location.origin).href))');
  console.info('[Active Target Inspector] IndexedDB read complete: ' + phase);
  return project;
}

describe('Prototype Active Target Inspector — real Chromium', () => {
  browserIt('edits active target, follower presets, bindings and sourceNodeId from the live Inspector', async () => {
    const fixture = await createBrowserFixture('folio-active-target-inspector-');
    const { vite, browser } = fixture;
    try {
      const seed = await seedActiveTargetInspectorProject(browser);
      console.info('[Active Target Inspector] fixture seeded');
      await openSeededApp(browser, vite);
      console.info('[Active Target Inspector] app hydrated');
      await hidePropertiesInspector(browser);
      await browser.click('[data-testid="prototype-canvas-toggle"]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-artboard-title-alpha]")', 'Prototype Canvas and Alpha artboard');
      await ensurePrototypeDockExpanded(browser);
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-dock-branch-base]")',
        'Base branch in the root Prototype State Dock',
      );
      await browser.click('[data-testid="prototype-dock-branch-base"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-dock-state-card-alpha]")',
        'Alpha child state in the Base branch',
      );
      await browser.click('[data-testid="prototype-dock-state-card-alpha"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector(".prototype-canvas-artboard[data-state-id=alpha]")?.classList.contains("is-selected")',
        'Alpha state promoted from the Dock without depending on its offscreen titlebar',
      );
      // State promotion can restore the global Inspector for an existing selection.
      // Hide that intentional overlay before routing a real pointer click to the source Canvas;
      // the Inspector will reopen automatically after the target layer is selected.
      await hidePropertiesInspector(browser);
      // The source-overlapping artboard is a visual mirror and intentionally click-through.
      // Use the native Main Canvas layer as the real pointer target.
      await browser.click('.main-canvas-window .canvas-stage svg.artboard[data-workspace="main"] [data-node-id="nav-item-home"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector(".layer-row.selected")?.getAttribute("title")?.includes("Home Item")',
        'Prototype artboard selection is reflected in Layers',
      );
      // Selecting a native Canvas layer opens the standard Inspector. Hide it
      // again before clicking the Prototype artboard's own Inspector control.
      await hidePropertiesInspector(browser);
      await browser.click('[data-testid="prototype-artboard-inspector-toggle-alpha"]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-inspector]")', 'State Inspector mount');
      console.info('[Active Target Inspector] State Inspector mounted');

      await browser.evaluate(`(() => {
        const activeTarget = document.querySelector('[data-testid="prototype-active-target-node"]');
        activeTarget.value = 'nav-item-search';
        activeTarget.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await browser.click('[data-testid="prototype-follow-enabled"]');
      await waitFor(browser,
        'document.querySelector("[data-testid=prototype-follow-enabled]")?.checked === false',
        'switch to pill-less mode');
      await browser.click('[data-testid="prototype-follow-enabled"]');
      await waitFor(browser,
        'document.querySelector("[data-testid=prototype-follow-enabled]")?.checked === true',
        're-enable Follow Active Target');

      await browser.evaluate(`(() => {
        const setSelect = (selector, value) => {
          const element = document.querySelector(selector);
          if (!element) throw new Error('Missing Inspector field: ' + selector);
          element.value = value;
          element.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setSelect('[data-testid="prototype-follow-indicator"]', 'nav-indicator-b');
      })()`);
      await browser.click('[data-testid="prototype-follow-preset-underline"]');
      await waitFor(browser,
        'document.querySelector("[data-testid=prototype-follow-axis]")?.value === "x"',
        'apply Underline preset');
      await browser.evaluate(`(() => {
        const setSelect = (selector, value) => {
          const element = document.querySelector(selector);
          if (!element) throw new Error('Missing Inspector field: ' + selector);
          element.value = value;
          element.dispatchEvent(new Event('change', { bubbles: true }));
        };
        setSelect('[data-testid="prototype-active-binding-item"]', 'nav-item-saved');
        setSelect('[data-testid="prototype-active-binding-state"]', 'gamma');
        setSelect('[data-testid="prototype-active-binding-trigger"]', 'click');
      })()`);
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-active-binding-item]")?.value === "nav-item-saved" && document.querySelector("[data-testid=prototype-active-binding-state]")?.value === "gamma" && document.querySelector("[data-testid=prototype-active-binding-trigger]")?.value === "click"',
        'Active Target binding draft reflects all selected values',
      );
      await browser.click('[data-testid="prototype-active-binding-add"]');
      await waitFor(
        browser,
        'Array.from(document.querySelectorAll("[data-testid=prototype-active-binding-row]")).some((row) => row.querySelectorAll("select")[0]?.value === "nav-item-saved" && row.querySelectorAll("select")[1]?.value === "gamma")',
        'new Saved Item to Gamma binding committed to the Inspector',
      );
      await waitFor(browser,
        'document.querySelector("[data-testid=prototype-follow-axis]")?.value === "x" && document.querySelector("[data-testid=prototype-follow-enabled]")?.checked === true',
        'Underline preset is saved in Follow Active Target Inspector');
      console.info('[Active Target Inspector] UI mutations applied');

      const mutationDeadline = Date.now() + 30000;
      let savedProject = null;
      while (Date.now() < mutationDeadline) {
        const latest = await readSavedProject(browser, 'initial Active Target edits');
        const page = latest?.pages?.find((item) => item.id === seed.pageId);
        const scope = page?.prototypeScope;
        if (
          scope?.states?.alpha?.activeTargetNodeId === 'nav-item-search' &&
          scope?.followActiveTarget?.indicatorNodeId === 'nav-indicator-b' &&
          scope?.followActiveTarget?.followAxis === 'x' &&
          scope?.followActiveTarget?.widthMode === 'match' &&
          scope?.followActiveTarget?.heightMode === 'fixed' &&
          scope?.followActiveTarget?.anchorY === 'end' &&
          scope?.activeTargetBindings?.some((binding) => binding.itemNodeId === 'nav-item-saved' && binding.targetStateId === 'gamma')
        ) {
          savedProject = latest;
          break;
        }
        await delay(100);
      }
      if (!savedProject) throw new Error('Active Target Inspector edits did not persist to the .flop project.');
      console.info('[Active Target Inspector] initial scope persistence verified');
      const savedPage = savedProject.pages.find((item) => item.id === seed.pageId);
      expect(savedPage.prototypeScope.activeTargetBindings).toHaveLength(3);
      expect(savedPage.prototypeScope.transitions).toHaveProperty('manual-edge');
      expect(savedPage.prototypeScope.followActiveTarget.indicatorNodeId).toBe('nav-indicator-b');

      // Flow / Graph lives inside the Dock's + menu; open that menu before selecting it.
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-flow-toggle]")',
        'Flow / Graph action available in the Dock menu',
      );
      await browser.click('[data-testid="prototype-flow-toggle"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'Flow graph for sourceNodeId transition test');
      console.info('[Active Target Inspector] Flow Graph mounted');
      await browser.evaluate(`document.querySelector('[data-testid="prototype-graph-edge-inspector-manual-edge"]')?.scrollIntoView({ block: "center", behavior: "instant" })`);
      await browser.click('[data-testid="prototype-graph-edge-inspector-manual-edge"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector] [data-testid=prototype-source-node-id]")', 'Transition Inspector source node selector');
      await browser.evaluate(`(() => {
        const field = document.querySelector('[data-testid="prototype-source-node-id"]');
        field.value = 'nav-item-search';
        field.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      console.info('[Active Target Inspector] sourceNodeId mutation dispatched');

      let savedSourceNode = null;
      const edgeDeadline = Date.now() + 30000;
      while (Date.now() < edgeDeadline) {
        const latest = await readSavedProject(browser, 'sourceNodeId transition edit');
        const page = latest?.pages?.find((item) => item.id === seed.pageId);
        const edge = page?.prototypeScope?.transitions?.['manual-edge'];
        if (edge?.sourceNodeId === 'nav-item-search') {
          savedSourceNode = edge.sourceNodeId;
          break;
        }
        await delay(100);
      }
      expect(savedSourceNode).toBe('nav-item-search');
      console.info('[Active Target Inspector] sourceNodeId persistence verified');
    } finally {
      await browser.cleanup();
      await vite.close();
    }
  }, 60_000);
});