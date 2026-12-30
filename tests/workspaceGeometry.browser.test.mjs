import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { WINDOW_CHROME, getDefaultWindowLayouts } from '../src/app/windowManager';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const browserIt = it;
const browserTestTitle = 'checks Rack fixture CSS and actual Preact App in one Chromium session';
const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 360, height: 280 },
  { width: 240, height: 180 },
];

const button = (id, label, className = '') =>
  '<button id="' + id + '" type="button" class="' + className + '">' + label + '</button>';

function createFixture(css) {
  const pages = Array.from({ length: 18 }, (_, i) =>
    '<button class="pages-rack-card" type="button">Page ' + (i + 1) + '</button>').join('');
  const components = Array.from({ length: 24 }, (_, i) =>
    '<article class="component-rack-card"><button class="component-rack-preview" type="button">Component ' +
    (i + 1) + '</button></article>').join('');
  return '<!doctype html><html><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><style>' + css +
    '</style></head><body><div id="app"><div class="app-shell" id="shell">' +
    '<header class="global-toolbar-slot">' + button('pages-toggle', 'Pages') +
    button('component-toggle', 'Components') + button('toolbar-end', 'End toolbar') +
    '</header><nav class="tool-rail"></nav><aside class="layers-panel"></aside>' +
    '<main style="grid-area:workspace"></main><aside class="inspector-panel"></aside>' +
    '<div class="workspace canvas-floating" id="floating-window"></div>' +
    '<section id="pages-rack" class="pages-rack-panel" aria-label="Pages Rack">' +
    '<div class="pages-rack-heading"><div class="pages-rack-title"><span class="panel-kicker">PROJECT STRUCTURE</span>' +
    '<strong>Pages</strong><span class="pages-rack-count">18</span></div><div class="pages-rack-actions">' +
    '<input id="pages-input" class="pages-rack-name-input" aria-label="New page name">' +
    button('pages-add', 'Add page', 'pages-rack-add') +
    button('pages-close', 'Close Pages Rack', 'component-rack-close') +
    '</div></div><div class="pages-rack-list">' + pages + '</div></section>' +
    '<section id="component-rack" class="component-rack-panel" aria-label="Component Rack">' +
    '<div class="component-rack-heading"><div class="component-rack-title"><span class="panel-kicker">YOUR LIBRARY</span>' +
    '<strong>Component Rack</strong><span class="component-rack-count">24</span></div><div class="component-rack-actions">' +
    '<input id="component-input" class="component-rack-search" aria-label="Search components">' +
    button('component-new', 'New component', 'component-rack-save') +
    button('component-save', 'Save selection', 'component-rack-save') +
    button('component-close', 'Close Component Rack', 'component-rack-close') +
    '</div></div><div class="component-rack-list">' + components + '</div></section>' +
    '<section id="tokens-rack" class="tokens-rack-panel" aria-label="Design Tokens Rack"></section>' +
    '</div></div></body></html>';
}

async function launchChromium(path) {
  return launchChromiumSession(path, {
    chromiumBin: chromium,
    profilePrefix: 'folio-rack-chromium-profile-',
    matchUrlPrefix: 'file://',
    waitForComplete: true,
    // Keep the CDP transport timeout above waitForApp's 15s predicate deadline
    // so failures report whether the saved snapshot itself stayed stale.
    commandTimeoutMs: 30000,
  });
}
function readCssWithLocalImports(entryPath, seen = new Set()) {
  const absolutePath = resolve(entryPath);
  if (seen.has(absolutePath)) return '';
  seen.add(absolutePath);
  const raw = readFileSync(absolutePath, 'utf8');
  return raw.replace(
    /^@import\s+['"](\.[^'"]+)['"]\s*;\s*$/gm,
    (_, relPath) => readCssWithLocalImports(resolve(dirname(absolutePath), relPath), seen),
  );
}

async function runRackBrowserChecks() {
  if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium in the CI image.');
  if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable; use the supported Node runtime.');
  const css = readCssWithLocalImports(resolve(process.cwd(), 'src/styles/global.css')) +
    readCssWithLocalImports(resolve(process.cwd(), 'src/styles/studioTheme.css'));
  const directory = mkdtempSync(join(tmpdir(), 'folio-rack-fixture-'));
  const path = join(directory, 'workspace.html');
  writeFileSync(path, createFixture(css));
  let browser;
  try {
    browser = await launchChromium(path);
    const geometry = [];
    for (const viewport of VIEWPORTS) {
      await browser.viewport(viewport);
      const expected = getDefaultWindowLayouts(viewport)['main-canvas'];
      const actual = await browser.evaluate(`(async () => {
        const shell = document.getElementById('shell');
        const bounds = shell.getBoundingClientRect();
        const floating = document.getElementById('floating-window');
        const layout = ${JSON.stringify(expected)};
        Object.assign(floating.style, {
          left: layout.position.x + 'px', top: layout.position.y + 'px',
          width: layout.size.width + 'px', height: layout.size.height + 'px', zIndex: '120',
        });
        const panels = [
          [document.getElementById('pages-rack'), '.pages-rack-list'],
          [document.getElementById('component-rack'), '.component-rack-list'],
        ];
        // Fixture verifies production CSS only; Preact focus/inert is tested in the App below.
        panels.forEach(([panel]) => panel.classList.add('is-open'));
        // Wait for the Rack's actual CSS transitions rather than sampling an intermediate transform.
        await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
        await Promise.all(panels.flatMap(([panel]) =>
          panel.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
        ));
        const metrics = panels.map(([panel, listSelector]) => {
          const rect = panel.getBoundingClientRect();
          const list = panel.querySelector(listSelector);
          return {
            left: rect.left - bounds.left, top: rect.top - bounds.top,
            width: rect.width, height: rect.height,
            right: rect.right - bounds.left, bottom: rect.bottom - bounds.top,
            listClientHeight: list.clientHeight, listScrollHeight: list.scrollHeight,
            listOverflowY: getComputedStyle(list).overflowY,
          };
        });
        const rect = floating.getBoundingClientRect();
        const toolRail = shell.querySelector('.tool-rail')?.getBoundingClientRect();
        const workspace = shell.querySelector('main[style*="grid-area:workspace"]')?.getBoundingClientRect();
        const tokensRack = document.getElementById('tokens-rack');
        return {
          shell: { width: bounds.width, height: bounds.height },
          shellGridRowCount: getComputedStyle(shell).gridTemplateRows.split(' ').length,
          toolRailBottom: toolRail ? toolRail.bottom - bounds.top : null,
          workspaceBottom: workspace ? workspace.bottom - bounds.top : null,
          tokensRackBottom: tokensRack ? getComputedStyle(tokensRack).bottom : null,
          bodyMinWidth: getComputedStyle(document.body).minWidth,
          shellMinHeight: getComputedStyle(shell).minHeight,
          window: {
            left: rect.left - bounds.left, top: rect.top - bounds.top,
            width: rect.width, height: rect.height,
            right: rect.right - bounds.left, bottom: rect.bottom - bounds.top,
          },
          pages: metrics[0], components: metrics[1],
        };
      })()`);
      geometry.push({ viewport, expected, actual });
    }

    await browser.viewport({ width: 1280, height: 800 });
    const nodeLogicLayout = await browser.evaluate(`
      (() => {
        const shell = document.createElement('div');
        shell.id = 'node-logic-layout-fixture';
        shell.className = 'app-shell is-node-logic-active';
        Object.assign(shell.style, {
          position: 'relative',
          inset: 'auto',
          width: '1280px',
          height: '800px',
          marginTop: '12px',
          '--layers-panel-width': '240px',
          '--inspector-panel-width': '292px',
        });
        shell.innerHTML =
          '<header class="global-toolbar-slot"></header>' +
          '<nav class="tool-rail"></nav>' +
          '<main class="workspace node-logic-docked" id="node-logic-layout-window">' +
            '<header class="workspace-toolbar"></header>' +
            '<div class="node-logic-workspace" id="node-logic-layout-content"></div>' +
          '</main>' +
          '<aside class="layers-panel" id="node-logic-layout-layers"></aside>' +
          '<aside class="inspector-panel" id="node-logic-layout-inspector"></aside>';
        document.body.append(shell);

        const rect = (selector) => {
          const value = shell.querySelector(selector).getBoundingClientRect();
          return { left: value.left, right: value.right, width: value.width };
        };
        const layout = {
          window: rect('#node-logic-layout-window'),
          content: rect('#node-logic-layout-content'),
          layers: rect('#node-logic-layout-layers'),
          inspector: rect('#node-logic-layout-inspector'),
        };
        shell.remove();

        const backdrop = document.createElement('div');
        backdrop.className = 'nl-transform-preview-backdrop';
        const pane = document.createElement('section');
        pane.className = 'nl-transform-preview-pane';
        const header = document.createElement('header');
        header.className = 'nl-transform-preview-header';
        const meta = document.createElement('div');
        meta.className = 'nl-transform-preview-meta';
        const stage = document.createElement('div');
        stage.className = 'nl-transform-preview-stage';
        const artboard = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        artboard.classList.add('nl-transform-preview-svg');
        artboard.setAttribute('width', '420');
        artboard.setAttribute('height', '280');
        artboard.setAttribute('viewBox', '0 0 420 280');
        artboard.style.width = '420px';
        artboard.style.height = '280px';
        stage.append(artboard);
        pane.append(header, meta, stage);
        backdrop.append(pane);
        document.body.append(backdrop);
        const paneRect = pane.getBoundingClientRect();
        const artboardRect = artboard.getBoundingClientRect();
        const modal = {
          centeredX: Math.abs((paneRect.left + paneRect.right) / 2 - window.innerWidth / 2) < 1,
          centeredY: Math.abs((paneRect.top + paneRect.bottom) / 2 - window.innerHeight / 2) < 1,
          artboardWidth: artboardRect.width,
          artboardHeight: artboardRect.height,
          paneWidth: paneRect.width,
          paneHeight: paneRect.height,
          zIndex: getComputedStyle(backdrop).zIndex,
        };
        backdrop.remove();
        return { layout, modal };
      })()
    `);
    const appAcceptance = await runAppAcceptance(browser);
    return { geometry, nodeLogicLayout, appAcceptance };
  } finally {
    await browser?.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe('Workspace Rack keyboard focus and compact geometry (Chromium)', () => {
  browserIt(browserTestTitle, async () => {
    const result = await runRackBrowserChecks();
    expect(result.geometry).toHaveLength(VIEWPORTS.length);
    const { layout, modal } = result.nodeLogicLayout;
    expect(layout.window.left).toBeCloseTo(0, 0);
    expect(layout.content.left).toBeCloseTo(layout.layers.right, 0);
    expect(layout.content.right).toBeCloseTo(layout.inspector.left, 0);
    expect(layout.content.width).toBeGreaterThan(600);
    expect(modal.centeredX).toBe(true);
    expect(modal.centeredY).toBe(true);
    expect(modal.artboardWidth).toBeCloseTo(420, 0);
    expect(modal.artboardHeight).toBeCloseTo(280, 0);
    expect(modal.paneWidth).toBeGreaterThan(modal.artboardWidth * 2);
    expect(Number(modal.zIndex)).toBeGreaterThan(1000);
    for (const { viewport, expected, actual } of result.geometry) {
      expect(actual.shell).toEqual(viewport);
      expect(actual.shellGridRowCount).toBe(2);
      expect(actual.toolRailBottom).toBeCloseTo(viewport.height, 0);
      expect(actual.workspaceBottom).toBeCloseTo(viewport.height, 0);
      expect(actual.tokensRackBottom).toBe('0px');
      expect(actual.bodyMinWidth).toBe(viewport.width <= 700 ? '0px' : '760px');
      expect(actual.shellMinHeight).toBe('0px');
      expect(actual.window.left).toBeGreaterThanOrEqual(0);
      expect(actual.window.top).toBeGreaterThanOrEqual(WINDOW_CHROME.header);
      expect(actual.window.right).toBeLessThanOrEqual(actual.shell.width);
      expect(actual.window.bottom).toBeLessThanOrEqual(actual.shell.height);
      expect(actual.window.width).toBeCloseTo(expected.size.width, 1);
      expect(actual.window.height).toBeCloseTo(expected.size.height, 1);
      for (const rack of [actual.pages, actual.components]) {
        expect(rack.left).toBeGreaterThanOrEqual(0);
        expect(rack.top).toBeGreaterThanOrEqual(WINDOW_CHROME.header);
        expect(rack.right).toBeLessThanOrEqual(actual.shell.width);
        expect(rack.bottom).toBeLessThanOrEqual(actual.shell.height);
        expect(rack.width).toBeLessThanOrEqual(actual.shell.width);
        expect(rack.height).toBeLessThanOrEqual(
          actual.shell.height - WINDOW_CHROME.header,
        );
        expect(rack.listOverflowY).toBe('auto');
        expect(rack.listScrollHeight).toBeGreaterThan(rack.listClientHeight);
      }
    }

    const compact = result.geometry.find(({ viewport }) => viewport.width === 240);
    expect(compact.actual.shell).toEqual({ width: 240, height: 180 });
    expect(compact.actual.pages.height).toBe(118);
    expect(compact.actual.components.height).toBe(118);
    const medium = result.geometry.find(({ viewport }) => viewport.width === 360);
    expect(medium.actual.shell).toEqual({ width: 360, height: 280 });
    expect(medium.actual.pages.height).toBe(218);
    expect(medium.actual.components.height).toBe(218);

    const appAcceptance = result.appAcceptance;
    expect(appAcceptance.counts.pages).toBeGreaterThanOrEqual(13);
    expect(appAcceptance.counts.components).toBeGreaterThanOrEqual(12);
    expect(appAcceptance.componentRaised.component).toBeGreaterThan(appAcceptance.componentRaised.main);
    expect(appAcceptance.mainRaised.main).toBeGreaterThan(appAcceptance.mainRaised.component);

    for (const size of VIEWPORTS) {
      const actual = appAcceptance.geometry.find((entry) =>
        entry.viewport.width === size.width && entry.viewport.height === size.height,
      );
      expect(actual).toBeDefined();
      expect(actual.body).toEqual(size);
      expect(actual.shell).toEqual(size);
      expect(actual.gridRowCount).toBe(2);
      expect(actual.toolRailBottom).toBeCloseTo(size.height, 0);
      expect(actual.mainCanvasBottom).toBeCloseTo(size.height, 0);
      expect(actual.racks).toHaveLength(2);
      for (const rack of actual.racks) {
        expect(rack.rect.left).toBeGreaterThanOrEqual(0);
        expect(rack.rect.right).toBeLessThanOrEqual(size.width);
        expect(rack.rect.top).toBeGreaterThanOrEqual(WINDOW_CHROME.header);
        expect(rack.rect.bottom).toBeLessThanOrEqual(size.height);
        expect(rack.rect.height).toBeLessThanOrEqual(size.height - WINDOW_CHROME.header);
      }
    }
  }, 180000);
});


// App acceptance is kept in this Chromium test file so it runs sequentially
// with the existing fixture-based browser check, avoiding concurrent Chromium startup.
const appTestTitle = chromium && typeof WebSocket !== 'undefined'
  ? 'runs actual Preact App Rack keyboard, pointer, stacking and geometry acceptance'
  : 'actual App Rack acceptance (SKIPPED: Chromium or Node WebSocket unavailable; set CHROMIUM_BIN)';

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
    throw new Error('Vite did not expose its HTTP server address.');
  }

  const url = 'http://127.0.0.1:' + address.port + '/';
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) { ready = true; break; }
      } catch {
        // Vite is still becoming ready.
      }
      await delay(50);
    }
    if (!ready) throw new Error('Vite-served Folio App did not become ready.');
    return { url, close: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function waitForApp(browser, expression, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastNavigationError = null;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    try {
      await browser.evaluate(
        'new Promise((resolve,reject)=>{const deadline=Date.now()+' + remaining + ';' +
        'const check=()=>{let passed=false;try{passed=Boolean(' + expression + ');}catch(error){reject(error);return;}' +
        'if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for " +' +
        JSON.stringify(description) + '));else setTimeout(check,40);};check();})',
      );
      return;
    } catch (error) {
      const message = String(error);
      if (/Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id|No frame with given id/i.test(message)) {
        lastNavigationError = message;
        await delay(40);
        continue;
      }
      throw new Error('Browser wait failed (' + description + '): ' + message);
    }
  }
  throw new Error(
    'Browser wait failed (' + description + '): timed out after ' + timeout + 'ms' +
    (lastNavigationError ? '; last transient navigation error: ' + lastNavigationError : ''),
  );
}

async function waitForAppRackAnimation(browser, selector) {
  await waitForApp(
    browser,
    '(() => { const panel = document.querySelector(' + JSON.stringify(selector) + '); ' +
    'return panel && panel.classList.contains("is-open") && !panel.inert; })()',
    selector + ' opened',
  );
  await browser.evaluate(
    'Promise.all(Array.from(document.querySelector(' + JSON.stringify(selector) + ').getAnimations())' +
    '.map((animation) => animation.finished.catch(() => undefined)))',
  );
}

async function runAppAcceptance(browser) {
  let vite;
  try {
    vite = await startViteApp();
    await browser.viewport({ width: 1280, height: 800 });
    await browser.send('Storage.clearDataForOrigin', {
      origin: new URL(vite.url).origin,
      storageTypes: 'all',
    });
    await browser.navigate(vite.url);

    await waitForApp(
      browser,
      'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
      'real Preact App hydration',
      30000,
    );

    const ready = await browser.evaluate(
      '({appRoot:!!document.querySelector("#app .app-shell"),module:!!document.querySelector("script[type=module]"),' +
      'hydrationOverlay:!!document.querySelector(".project-hydration-overlay"),indexedDb:("indexedDB" in window)})',
    );
    expect(ready.appRoot).toBe(true);
    expect(ready.module).toBe(true);
    expect(ready.hydrationOverlay).toBe(false);
    expect(ready.indexedDb).toBe(true);

    const initial = await browser.evaluate(
      '(() => { const p=document.querySelector(".pages-rack-panel"); const c=document.querySelector(".component-rack-panel"); ' +
      'return {pagesClosed:p.inert && p.getAttribute("aria-hidden")==="true",' +
      'componentsClosed:c.inert && c.getAttribute("aria-hidden")==="true",' +
      'pagesPointer:getComputedStyle(p).pointerEvents,componentsPointer:getComputedStyle(c).pointerEvents}; })()',
    );
    expect(initial).toEqual({
      pagesClosed: true,
      componentsClosed: true,
      pagesPointer: 'none',
      componentsPointer: 'none',
    });

    await waitForApp(
      browser,
      '(() => { try { const saved=JSON.parse(localStorage.getItem("folio.workspace-layout.v1")||"null"); return saved?.schemaVersion===1 && saved.windows?.some((record)=>record.workspace==="main-canvas" && record.visibility==="open"); } catch { return false; } })()',
      'clean startup creates one complete Workspace Preferences V1 snapshot',
    );
    const initialWorkspacePreferences = await browser.evaluate(
      '(() => { const saved=JSON.parse(localStorage.getItem("folio.workspace-layout.v1")); ' +
      'const find=(workspace)=>saved.windows.find((record)=>record.workspace===workspace); ' +
      'return {schemaVersion:saved.schemaVersion,mainVisibility:find("main-canvas").visibility,' +
      'componentVisibility:find("component-canvas").visibility,nodeLogicVisibility:find("node-logic").visibility,' +
      'pagesRack:saved.panelVisibility["pages-rack"],componentRack:saved.panelVisibility["component-rack"],' +
      'layers:saved.panelVisibility.layers}; })()',
    );
    expect(initialWorkspacePreferences).toEqual({
      schemaVersion: 1,
      mainVisibility: 'open',
      componentVisibility: 'closed',
      nodeLogicVisibility: 'closed',
      pagesRack: false,
      componentRack: false,
      layers: true,
    });

    // Real Tab key events and focusin observations prove both closed Rack subtrees are skipped.
    await browser.evaluate(
      '(() => { const p=document.querySelector(".pages-rack-panel"); const c=document.querySelector(".component-rack-panel"); ' +
      'window.__rackTabViolations=[]; document.addEventListener("focusin",e=>{' +
      'if(p.contains(e.target)||c.contains(e.target)) window.__rackTabViolations.push(e.target.className||e.target.tagName);' +
      '},true); })()',
    );
    await browser.focus('.pages-rack-header-toggle');
    await browser.pressTabs(100);
    const pagesTabs = await browser.evaluate(
      '({violations:window.__rackTabViolations.slice(),inert:document.querySelector(".pages-rack-panel").inert})',
    );
    expect(pagesTabs.violations).toEqual([]);
    expect(pagesTabs.inert).toBe(true);

    await browser.evaluate('window.__rackTabViolations=[]');
    await browser.focus('.component-rack-header-toggle');
    await browser.pressTabs(100);
    const componentTabs = await browser.evaluate(
      '({violations:window.__rackTabViolations.slice(),inert:document.querySelector(".component-rack-panel").inert})',
    );
    expect(componentTabs.violations).toEqual([]);
    expect(componentTabs.inert).toBe(true);

    await browser.focus('.pages-rack-header-toggle');
    expect(await browser.evaluate(
      '(() => { const p=document.querySelector(".pages-rack-panel"); p.querySelector(".pages-rack-name-input").focus(); return p.contains(document.activeElement); })()',
    )).toBe(false);
    await browser.focus('.component-rack-header-toggle');
    expect(await browser.evaluate(
      '(() => { const p=document.querySelector(".component-rack-panel"); p.querySelector(".component-rack-search").focus(); return p.contains(document.activeElement); })()',
    )).toBe(false);

    // Click each closed Rack's would-be open rectangle and observe real pointerdown targets.
    await browser.evaluate(
      '(() => { const p=document.querySelector(".pages-rack-panel"); const c=document.querySelector(".component-rack-panel"); ' +
      'window.__closedRackPointerHits={pages:0,components:0}; document.addEventListener("pointerdown",e=>{' +
      'if(p.contains(e.target)) window.__closedRackPointerHits.pages++; if(c.contains(e.target)) window.__closedRackPointerHits.components++;' +
      '},true); })()',
    );
    const pointerPoints = await browser.evaluate(
      '(() => { const s=document.querySelector(".app-shell"); const r=s.getBoundingClientRect(); ' +
      'const point=p=>({x:r.left+p.offsetLeft+p.offsetWidth/2,y:r.top+p.offsetTop+p.offsetHeight/2}); ' +
      'return {pages:point(document.querySelector(".pages-rack-panel")),' +
      'components:point(document.querySelector(".component-rack-panel"))}; })()',
    );
    for (const point of [pointerPoints.pages, pointerPoints.components]) {
      await browser.send('Input.dispatchMouseEvent', { type:'mouseMoved', x:point.x, y:point.y });
      await browser.send('Input.dispatchMouseEvent', {
        type:'mousePressed', x:point.x, y:point.y, button:'left', clickCount:1,
      });
      await browser.send('Input.dispatchMouseEvent', {
        type:'mouseReleased', x:point.x, y:point.y, button:'left', clickCount:1,
      });
    }
    expect(await browser.evaluate('window.__closedRackPointerHits')).toEqual({ pages:0, components:0 });

    // Pages Rack opens in the real App; its input and subsequent close control participate in Tab order.
    await browser.click('.pages-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.pages-rack-panel');
    await browser.focus('.pages-rack-name-input');
    await browser.pressTab();
    expect(await browser.evaluate(
      'document.activeElement === document.querySelector(".pages-rack-panel .component-rack-close")',
    )).toBe(true);

    await browser.click('.pages-rack-panel .component-rack-close');
    await waitForApp(browser, 'document.querySelector(".pages-rack-panel").inert', 'Pages close button');
    expect(await browser.evaluate(
      'document.activeElement === document.querySelector(".pages-rack-header-toggle")',
    )).toBe(true);

    // Closing through the Pages toolbar toggle keeps focus on that toggle.
    await browser.click('.pages-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.pages-rack-panel');
    await browser.click('.pages-rack-header-toggle');
    await waitForApp(browser, 'document.querySelector(".pages-rack-panel").inert', 'Pages toolbar close');
    expect(await browser.evaluate(
      'document.activeElement === document.querySelector(".pages-rack-header-toggle")',
    )).toBe(true);

    // Component Rack opens and its first enabled action is reached by sequential Tab.
    await browser.click('.component-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.component-rack-panel');
    await browser.focus('.component-rack-search');
    await browser.pressTab();
    expect(await browser.evaluate(
      'document.activeElement === document.querySelector(".component-rack-panel .component-rack-save")',
    )).toBe(true);

    await browser.click('.component-rack-panel .component-rack-close');
    await waitForApp(browser, 'document.querySelector(".component-rack-panel").inert', 'Component close button');
    expect(await browser.evaluate(
      'document.activeElement === document.querySelector(".component-rack-header-toggle")',
    )).toBe(true);

    await browser.click('.component-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.component-rack-panel');
    await browser.click('.component-rack-header-toggle');
    await waitForApp(browser, 'document.querySelector(".component-rack-panel").inert', 'Component toolbar close');
    expect(await browser.evaluate(
      'document.activeElement === document.querySelector(".component-rack-header-toggle")',
    )).toBe(true);

    // Switching the visible Rack in either direction inerts the previous one.
    await browser.click('.pages-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.pages-rack-panel');
    await browser.click('.component-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.component-rack-panel');
    expect(await browser.evaluate(
      '(() => ({active:document.activeElement===document.querySelector(".component-rack-header-toggle"),' +
      'oldInert:document.querySelector(".pages-rack-panel").inert,oldAria:document.querySelector(".pages-rack-panel").getAttribute("aria-hidden"),' +
      'newInert:document.querySelector(".component-rack-panel").inert,newAria:document.querySelector(".component-rack-panel").getAttribute("aria-hidden")}))()',
    )).toEqual({ active:true, oldInert:true, oldAria:'true', newInert:false, newAria:'false' });

    await browser.click('.pages-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.pages-rack-panel');
    expect(await browser.evaluate(
      '(() => ({active:document.activeElement===document.querySelector(".pages-rack-header-toggle"),' +
      'oldInert:document.querySelector(".component-rack-panel").inert,oldAria:document.querySelector(".component-rack-panel").getAttribute("aria-hidden"),' +
      'newInert:document.querySelector(".pages-rack-panel").inert,newAria:document.querySelector(".pages-rack-panel").getAttribute("aria-hidden")}))()',
    )).toEqual({ active:true, oldInert:true, oldAria:'true', newInert:false, newAria:'false' });
    await browser.click('.pages-rack-header-toggle');
    await waitForApp(browser, 'document.querySelector(".pages-rack-panel").inert', 'close Pages before test data');

    // Create enough Pages through the App Add Page control so the actual list must scroll.
    for (let index=0; index<12; index+=1) {
      await browser.click('.pages-rack-header-toggle');
      await waitForAppRackAnimation(browser, '.pages-rack-panel');
      await browser.focus('.pages-rack-name-input');
      await browser.insertText('Browser Acceptance Page ' + (index+1));
      await waitForApp(browser, '!document.querySelector(".pages-rack-add").disabled', 'Add Page enabled');
      await browser.click('.pages-rack-add');
      await waitForApp(browser, 'document.querySelector(".pages-rack-panel").inert', 'App Add Page handler');
    }

    // Create one real Component through the App's New Component handler.
    // Duplicate that real record through the Rack's own Preact handler to populate
    // the rendered list without repeatedly opening and rebuilding Component Canvas.
    await browser.click('.component-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.component-rack-panel');
    await browser.click('.component-rack-panel button[title="Create a new master component"]');
    await waitForApp(
      browser,
      'document.querySelector(".component-rack-panel").inert',
      'App New Component closes Component Rack',
      30000,
    );
    const componentCanvasOpened = await browser.evaluate('!!document.querySelector("[data-window-id=component-canvas]")');
    expect(componentCanvasOpened).toBe(true);

    await browser.click('.component-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.component-rack-panel');
    for (let index=0; index<11; index+=1) {
      await browser.click('.component-rack-card-actions button[title^="Duplicate"]');
      await waitForApp(
        browser,
        'document.querySelectorAll(".component-rack-card").length >= ' + (index + 2),
        'App Duplicate Component handler ' + (index + 1),
        30000,
      );
    }
    await waitForApp(
      browser,
      'document.querySelectorAll(".component-rack-card").length === 12',
      'all real Component Rack duplicates remain rendered',
    );

    const counts = await browser.evaluate(
      '({pages:document.querySelectorAll(".pages-rack-card").length,' +
      'components:document.querySelectorAll(".component-rack-card").length,' +
      'main:!!document.querySelector("[data-window-id=main-canvas]"),componentCanvas:!!document.querySelector("[data-window-id=component-canvas]")})',
    );
    expect(counts.pages).toBeGreaterThanOrEqual(13);
    expect(counts.components).toBeGreaterThanOrEqual(12);
    expect(counts.main).toBe(true);
    expect(counts.componentCanvas).toBe(true);

    // Component Rack intentionally sits above floating workspace windows.
    // Close it before testing pointer access to the workspace resize handles.
    await browser.click('.component-rack-header-toggle');
    await waitForApp(
      browser,
      'document.querySelector(".component-rack-panel")?.inert===true',
      'Component Rack closes before floating-window pointer acceptance',
    );

    // Clicking the real FloatingWindow title bars must continue to update shared window stacking.
    const stackBefore = await browser.evaluate(
      '({main:Number(getComputedStyle(document.querySelector("[data-window-id=main-canvas]")).zIndex),' +
      'component:Number(getComputedStyle(document.querySelector("[data-window-id=component-canvas]")).zIndex)})',
    );
    await browser.click('[data-window-id=component-canvas] .workspace-toolbar');
    const componentRaised = await browser.evaluate(
      '({main:Number(getComputedStyle(document.querySelector("[data-window-id=main-canvas]")).zIndex),' +
      'component:Number(getComputedStyle(document.querySelector("[data-window-id=component-canvas]")).zIndex)})',
    );
    expect(componentRaised.component).toBeGreaterThan(componentRaised.main);

    await browser.click('[data-window-id=main-canvas] .workspace-toolbar');
    const mainRaised = await browser.evaluate(
      '({main:Number(getComputedStyle(document.querySelector("[data-window-id=main-canvas]")).zIndex),' +
      'component:Number(getComputedStyle(document.querySelector("[data-window-id=component-canvas]")).zIndex)})',
    );
    expect(mainRaised.main).toBeGreaterThan(mainRaised.component);
    expect(Number.isFinite(stackBefore.main)).toBe(true);
    expect(Number.isFinite(stackBefore.component)).toBe(true);

    // Keyboard focus entering an actual child control must raise its owning window.
    await browser.focus('[data-window-id="component-canvas"] .window-control-close');
    const componentRaisedByKeyboard = await browser.evaluate(
      '({main:Number(getComputedStyle(document.querySelector("[data-window-id=main-canvas]")).zIndex),' +
      'component:Number(getComputedStyle(document.querySelector("[data-window-id=component-canvas]")).zIndex),' +
      'focused:document.activeElement?.getAttribute("aria-label")})',
    );
    expect(componentRaisedByKeyboard.component).toBeGreaterThan(componentRaisedByKeyboard.main);
    expect(componentRaisedByKeyboard.focused).toBe('Close Component Canvas window');

    // Exercise the real App FloatingWindow pointer handlers, not a CSS fixture.
    const floatingWindowReady = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'return {floating:w?.getAttribute("data-window-floating"),' +
      'handles:w?.querySelectorAll("[data-window-resize]").length ?? 0,' +
      'shell:!!w?.closest(".app-shell")}; })()',
    );
    expect(floatingWindowReady).toEqual({ floating: 'true', handles: 8, shell: true });
    const floatingChromeGeometry = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const shell=document.querySelector(".app-shell"); ' +
      'return {maxHeight:getComputedStyle(w).maxHeight,height:w.getBoundingClientRect().height,shellHeight:shell.clientHeight}; })()',
    );
    expect(floatingChromeGeometry.maxHeight).not.toBe('none');
    expect(floatingChromeGeometry.height).toBeLessThanOrEqual(
      floatingChromeGeometry.shellHeight - WINDOW_CHROME.header + 1,
    );
    expect(await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=main-canvas]"); ' +
      'return {floating:w?.getAttribute("data-window-floating"),handles:w?.querySelectorAll("[data-window-resize]").length ?? 0}; })()',
    )).toEqual({ floating: 'false', handles: 0 });

    const dragStart = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const toolbar=w?.querySelector(".workspace-toolbar-draggable"); ' +
      'if(!w || !toolbar) throw new Error("Floating Component Canvas drag handle is missing"); ' +
      'const r=w.getBoundingClientRect(), t=toolbar.getBoundingClientRect(); ' +
      'const blocked="button,a,input,select,textarea,[role=button],[contenteditable=true],[data-window-no-drag]"; ' +
      'let point=null; ' +
      'for(const yf of [0.35,0.5,0.65]) for(const xf of [0.12,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.88]) { ' +
      'if(point) continue; const x=t.left+t.width*xf,y=t.top+t.height*yf; ' +
      'if(x<0 || y<0 || x>=innerWidth || y>=innerHeight) continue; ' +
      'const hit=document.elementFromPoint(x,y); ' +
      'if(hit && toolbar.contains(hit) && !hit.closest(blocked)) point={x,y}; } ' +
      'if(!point) throw new Error("No visible non-interactive titlebar point is available for dragging"); ' +
      'return {before:{x:r.left,y:r.top,width:r.width,height:r.height},point}; })()',
    );
    const dispatchMouseDrag = async (point, dx, dy) => {
      const target = { x: point.x + dx, y: point.y + dy };
      await browser.send('Input.dispatchMouseEvent', { type:'mouseMoved', x:point.x, y:point.y });
      await browser.send('Input.dispatchMouseEvent', {
        type:'mousePressed', x:point.x, y:point.y, button:'left', buttons:1, clickCount:1,
      });
      await browser.send('Input.dispatchMouseEvent', {
        type:'mouseMoved', x:target.x, y:target.y, button:'left', buttons:1,
      });
      await browser.send('Input.dispatchMouseEvent', {
        type:'mouseReleased', x:target.x, y:target.y, button:'left', buttons:0, clickCount:1,
      });
      await browser.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    };
    await dispatchMouseDrag(dragStart.point, -100, 60);
    const afterDrag = await browser.evaluate(
      '(() => { const r=document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect(); ' +
      'return {x:r.left,y:r.top,width:r.width,height:r.height}; })()',
    );
    expect(afterDrag.x).toBeCloseTo(Math.max(0, dragStart.before.x - 100), 0);
    expect(afterDrag.y).toBeCloseTo(dragStart.before.y + 60, 0);
    expect(afterDrag.x).toBeGreaterThanOrEqual(0);

    // The Tool Rail intentionally overlays floating windows at the viewport's
    // left edge. Move the test window into the unobstructed workspace before
    // asserting that every resize handle is pointer-accessible.
    const clearRailDragStart = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const t=w?.querySelector(".workspace-toolbar-draggable"); ' +
      'if(!w || !t) throw new Error("Floating Component Canvas titlebar is missing"); ' +
      'const blocked="button,a,input,select,textarea,[role=button],[contenteditable=true],[data-window-no-drag]"; ' +
      'const rect=t.getBoundingClientRect(); ' +
      'if(!Number.isFinite(rect.left) || !Number.isFinite(rect.top) || rect.width<=0 || rect.height<=0) ' +
      'throw new Error("Floating Component Canvas titlebar has invalid screen bounds: "+JSON.stringify(rect.toJSON())); ' +
      'let point=null; ' +
      'for(const yf of [0.35,0.5,0.65]) for(const xf of [0.94,0.88,0.82,0.76,0.68,0.55,0.4]) { ' +
      'if(point) continue; const x=rect.left+rect.width*xf,y=rect.top+rect.height*yf; ' +
      'if(!Number.isFinite(x) || !Number.isFinite(y) || x<0 || y<0 || x>=innerWidth || y>=innerHeight) continue; ' +
      'const hit=document.elementFromPoint(x,y); ' +
      'if(hit && t.contains(hit) && !hit.closest(blocked)) point={x,y}; } ' +
      'if(!point) throw new Error("No unobstructed titlebar point exists beyond the Tool Rail"); ' +
      'return point; })()',
    );
    await dispatchMouseDrag(clearRailDragStart, 80, 0);
    const clearRailPosition = await browser.evaluate(
      'document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect().left',
    );
    expect(clearRailPosition).toBeCloseTo(afterDrag.x + 80, 0);
    expect(clearRailPosition).toBeGreaterThan(58);

    // Sidebars intentionally sit above floating windows. Remove those legitimate
    // occluders while this section verifies the real window resize hit targets.
    await browser.evaluate(`(() => {
      const layers = document.querySelector('.layers-panel');
      const layersToggle = document.querySelector('.global-panel-toggle[aria-label="Show or hide Layers sidebar"]');
      if (layers && !layers.classList.contains('is-hidden')) {
        if (!(layersToggle instanceof HTMLButtonElement)) throw new Error('Layers sidebar toggle is missing');
        layersToggle.click();
      }
      const inspector = document.querySelector('.inspector-panel');
      const inspectorToggle = document.querySelector('.inspector-header-toggle');
      if (inspector && !inspector.classList.contains('is-hidden')) {
        if (!(inspectorToggle instanceof HTMLButtonElement)) throw new Error('Inspector sidebar toggle is missing');
        inspectorToggle.click();
      }
    })()`);
    await waitForApp(
      browser,
      'document.querySelector(".layers-panel")?.classList.contains("is-hidden") === true && document.querySelector(".inspector-panel")?.classList.contains("is-hidden") === true',
      'sidebars hidden before floating-window resize hit testing',
    );

    const resizeStart = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const h=w?.querySelector("[data-window-resize=se]"); ' +
      'if(!w || !h) throw new Error("South-east resize handle is missing"); ' +
      'const r=w.getBoundingClientRect(), p=h.getBoundingClientRect(); ' +
      'const point={x:p.left+p.width/2,y:p.top+p.height/2}; ' +
      'const hit=document.elementFromPoint(point.x,point.y); ' +
      'if(!hit || !(hit===h || h.contains(hit))) throw new Error("South-east resize handle is occluded: "+JSON.stringify({' +
      'point,hit:hit?.outerHTML?.slice(0,240)||null,hitStyle:hit?{position:getComputedStyle(hit).position,zIndex:getComputedStyle(hit).zIndex,pointerEvents:getComputedStyle(hit).pointerEvents}:null,' +
      'handleRect:{left:p.left,top:p.top,width:p.width,height:p.height},handleStyle:{position:getComputedStyle(h).position,zIndex:getComputedStyle(h).zIndex,pointerEvents:getComputedStyle(h).pointerEvents},windowRect:{left:r.left,top:r.top,width:r.width,height:r.height}})); ' +
      'return {before:{x:r.left,y:r.top,width:r.width,height:r.height},point}; })()',
    );
    await dispatchMouseDrag(resizeStart.point, 45, 35);
    const afterResize = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const r=w.getBoundingClientRect(), s=document.querySelector(".app-shell").getBoundingClientRect(); ' +
      'return {x:r.left,y:r.top,width:r.width,height:r.height,right:r.right-s.left,bottom:r.bottom-s.top}; })()',
    );
    expect(afterResize.x).toBeCloseTo(resizeStart.before.x, 0);
    expect(afterResize.y).toBeCloseTo(resizeStart.before.y, 0);
    expect(afterResize.width).toBeCloseTo(resizeStart.before.width + 45, 0);
    expect(afterResize.height).toBeCloseTo(resizeStart.before.height + 35, 0);
    expect(afterResize.x).toBeGreaterThanOrEqual(0);
    expect(afterResize.y).toBeGreaterThanOrEqual(WINDOW_CHROME.header);
    expect(afterResize.right).toBeLessThanOrEqual(1280);
    expect(afterResize.bottom).toBeLessThanOrEqual(800);

    // Exercise every remaining resize edge/corner in the real App. The
    // south-east corner was checked above; each other handle must preserve its
    // opposite edge while changing only the requested axes.
    const directionalResizeAcceptance = [];
    for (const direction of ['n', 's', 'e', 'w', 'ne', 'nw', 'sw']) {
      const start = await browser.evaluate(
        '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
        'const h=w?.querySelector("[data-window-resize=' + direction + ']"); ' +
        'if(!w || !h) throw new Error("Resize handle is missing: ' + direction + '"); ' +
        'const r=w.getBoundingClientRect(), p=h.getBoundingClientRect(); ' +
        'const point={x:' + JSON.stringify(direction) + '==="s"?p.left+Math.min(90,p.width/2):p.left+p.width/2,y:p.top+p.height/2}; ' +
        'const hit=document.elementFromPoint(point.x,point.y); ' +
        'if(!hit || !(hit===h || h.contains(hit))) throw new Error("Resize handle is occluded: ' + direction + ' " + JSON.stringify({' +
        'hit:hit?.outerHTML?.slice(0,240)||null,point,handleRect:{left:p.left,top:p.top,width:p.width,height:p.height},' +
        'handleStyle:{position:getComputedStyle(h).position,zIndex:getComputedStyle(h).zIndex,pointerEvents:getComputedStyle(h).pointerEvents}})); ' +
        'return {before:{x:r.left,y:r.top,width:r.width,height:r.height},point}; })()',
      );
      const dx = direction.includes('w') ? -4 : direction.includes('e') ? 4 : 0;
      const dy = direction.includes('n') ? -4 : direction.includes('s') ? 4 : 0;
      await dispatchMouseDrag(start.point, dx, dy);
      const after = await browser.evaluate(
        '(() => { const r=document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect(); ' +
        'return {x:r.left,y:r.top,width:r.width,height:r.height}; })()',
      );
      const expected = {
        x: start.before.x + (direction.includes('w') ? -4 : 0),
        y: start.before.y + (direction.includes('n') ? -4 : 0),
        width: start.before.width + (direction.includes('e') || direction.includes('w') ? 4 : 0),
        height: start.before.height + (direction.includes('n') || direction.includes('s') ? 4 : 0),
      };
      expect(after.x, direction + ' left edge').toBeCloseTo(expected.x, 0);
      expect(after.y, direction + ' top edge').toBeCloseTo(expected.y, 0);
      expect(after.width, direction + ' width').toBeCloseTo(expected.width, 0);
      expect(after.height, direction + ' height').toBeCloseTo(expected.height, 0);
      directionalResizeAcceptance.push({ direction, before: start.before, after, expected });
    }
    const afterEastResize = directionalResizeAcceptance.find((entry) => entry.direction === 'e').after;

    // Resizing the viewport during a live drag must re-clamp the actual App
    // window to the new shell and leave the pointer interaction recoverable.
    const viewportDragStart = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const t=w.querySelector(".workspace-toolbar-draggable"), r=t.getBoundingClientRect(); ' +
      'return {x:r.left+Math.min(90,r.width/3),y:r.top+r.height/2}; })()',
    );
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseMoved', x:viewportDragStart.x, y:viewportDragStart.y,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type:'mousePressed', x:viewportDragStart.x, y:viewportDragStart.y, button:'left', buttons:1, clickCount:1,
    });
    await browser.setViewport({ width: 1120, height: 740 });
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseMoved', x:viewportDragStart.x+30, y:viewportDragStart.y+20, button:'left', buttons:1,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseReleased', x:viewportDragStart.x+30, y:viewportDragStart.y+20, button:'left', buttons:0, clickCount:1,
    });
    const afterViewportResize = await browser.evaluate(
      '(() => { const r=document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect(); ' +
      'const s=document.querySelector(".app-shell").getBoundingClientRect(); ' +
      'return {x:r.left,y:r.top,right:r.right-s.left,bottom:r.bottom-s.top,width:r.width,height:r.height}; })()',
    );
    expect(afterViewportResize.x).toBeGreaterThanOrEqual(0);
    expect(afterViewportResize.y).toBeGreaterThanOrEqual(WINDOW_CHROME.header);
    expect(afterViewportResize.right).toBeLessThanOrEqual(1120);
    expect(afterViewportResize.bottom).toBeLessThanOrEqual(740);
    await browser.setViewport({ width: 1280, height: 800 });
    const restoredDesktopWidth = await browser.evaluate(
      'document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect().width',
    );
    expect(restoredDesktopWidth).toBeGreaterThanOrEqual(520);

    // A browser blur during an active drag must end the pointer session; later
    // mouse movement must not continue moving the window.
    const blurDragStart = await browser.evaluate(
      '(() => { const w=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const t=w.querySelector(".workspace-toolbar-draggable"), r=t.getBoundingClientRect(); ' +
      'return {x:r.left+Math.min(90,r.width/3),y:r.top+r.height/2}; })()',
    );
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseMoved', x:blurDragStart.x, y:blurDragStart.y,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type:'mousePressed', x:blurDragStart.x, y:blurDragStart.y, button:'left', buttons:1, clickCount:1,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseMoved', x:blurDragStart.x+20, y:blurDragStart.y+15, button:'left', buttons:1,
    });
    await browser.evaluate('window.dispatchEvent(new Event("blur"))');
    const afterBlurCleanup = await browser.evaluate(
      '(() => { const r=document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect(); ' +
      'return {x:r.left,y:r.top}; })()',
    );
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseMoved', x:blurDragStart.x+80, y:blurDragStart.y+60, button:'left', buttons:1,
    });
    await browser.send('Input.dispatchMouseEvent', {
      type:'mouseReleased', x:blurDragStart.x+80, y:blurDragStart.y+60, button:'left', buttons:0, clickCount:1,
    });
    const afterPostBlurMove = await browser.evaluate(
      '(() => { const r=document.querySelector("[data-window-id=component-canvas]").getBoundingClientRect(); ' +
      'return {x:r.left,y:r.top}; })()',
    );
    expect(afterPostBlurMove).toEqual(afterBlurCleanup);

    const floatingWindowAcceptance = {
      componentRaisedByKeyboard,
      beforeDrag: dragStart.before,
      afterDrag,
      beforeResize: resizeStart.before,
      afterResize,
      afterEastResize,
      directionalResizeAcceptance,
      afterViewportResize,
      afterBlurCleanup,
      afterPostBlurMove,
    };

    // Open each Rack through the real App toolbar toggle at desktop width,
    // then retain that live panel while measuring it at every required viewport.
    // This avoids clicking a compact toolbar toggle whose horizontal overflow is
    // independently constrained by the app's 240px chrome layout.
    const geometry = VIEWPORTS.map((viewport) => ({
      viewport,
      body: null,
      shell: null,
      bodyMinWidth: null,
      shellMinHeight: null,
      gridRowCount: null,
      toolRailBottom: null,
      mainCanvasBottom: null,
      racks: [],
    }));

    const definitions = [
      { toggle:'.pages-rack-header-toggle', panel:'.pages-rack-panel', list:'.pages-rack-list' },
      { toggle:'.component-rack-header-toggle', panel:'.component-rack-panel', list:'.component-rack-list' },
    ];

    for (const rack of definitions) {
      await browser.setViewport({ width: 1280, height: 800 });
      await browser.click(rack.toggle);
      await waitForAppRackAnimation(browser, rack.panel);

      for (const viewport of VIEWPORTS) {
        await browser.setViewport(viewport);
        const shell = await browser.evaluate(
          '(() => { const b=document.body.getBoundingClientRect(); const e=document.querySelector(".app-shell"); const r=e.getBoundingClientRect(); ' +
          'const rail=document.querySelector(".app-shell > .tool-rail"); const canvas=document.querySelector(".app-shell > [data-window-id=main-canvas]"); ' +
          'const rr=rail?.getBoundingClientRect(); const cr=canvas?.getBoundingClientRect(); ' +
          'return {body:{width:b.width,height:b.height},shell:{width:r.width,height:r.height},' +
          'gridRowCount:getComputedStyle(e).gridTemplateRows.split(" ").length,' +
          'toolRailBottom:rr?rr.bottom-r.top:null,mainCanvasBottom:cr?cr.bottom-r.top:null,' +
          'bodyMinWidth:getComputedStyle(document.body).minWidth,shellMinHeight:getComputedStyle(e).minHeight,' +
          'viewport:{width:innerWidth,height:innerHeight}}; })()',
        );

        expect(shell.viewport).toEqual(viewport);
        expect(shell.body).toEqual(viewport);
        expect(shell.shell).toEqual(viewport);
        if (viewport.width <= 700) {
          expect(shell.bodyMinWidth).toBe('0px');
          expect(shell.shellMinHeight).toBe('0px');
        }

        const entry = geometry.find((item) =>
          item.viewport.width === viewport.width && item.viewport.height === viewport.height,
        );
        entry.body = shell.body;
        entry.shell = shell.shell;
        entry.bodyMinWidth = shell.bodyMinWidth;
        entry.shellMinHeight = shell.shellMinHeight;
        entry.gridRowCount = shell.gridRowCount;
        entry.toolRailBottom = shell.toolRailBottom;
        entry.mainCanvasBottom = shell.mainCanvasBottom;

        const metrics = await browser.evaluate(
          '(() => { const s=document.querySelector(".app-shell").getBoundingClientRect(); ' +
          'const p=document.querySelector(' + JSON.stringify(rack.panel) + '); const r=p.getBoundingClientRect(); ' +
          'const l=p.querySelector(' + JSON.stringify(rack.list) + '); ' +
          'return {rect:{left:r.left-s.left,top:r.top-s.top,width:r.width,height:r.height,right:r.right-s.left,bottom:r.bottom-s.top},' +
          'minHeight:getComputedStyle(p).minHeight,maxHeight:getComputedStyle(p).maxHeight,' +
          'overflowY:getComputedStyle(l).overflowY,clientHeight:l.clientHeight,scrollHeight:l.scrollHeight}; })()',
        );
        entry.racks.push({ panel:rack.panel, ...metrics });

        expect(metrics.rect.left).toBeGreaterThanOrEqual(0);
        expect(metrics.rect.top).toBeGreaterThanOrEqual(WINDOW_CHROME.header);
        expect(metrics.rect.right).toBeLessThanOrEqual(viewport.width);
        expect(metrics.rect.bottom).toBeLessThanOrEqual(viewport.height);
        expect(metrics.rect.width).toBeLessThanOrEqual(viewport.width);
        expect(metrics.rect.height).toBeLessThanOrEqual(viewport.height - WINDOW_CHROME.header);
        expect(metrics.minHeight).toBe('0px');
        expect(metrics.overflowY).toBe('auto');
        expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);

        await browser.wheel(rack.list, 200);
        await waitForApp(
          browser,
          'document.querySelector(' + JSON.stringify(rack.list) + ').scrollTop > 0',
          rack.panel + ' list scrolls after real wheel input',
          5000,
        );
        const scrollTop = await browser.evaluate(
          'document.querySelector(' + JSON.stringify(rack.list) + ').scrollTop',
        );
        expect(scrollTop).toBeGreaterThan(0);
      }

      await browser.setViewport({ width: 1280, height: 800 });
      await browser.click(rack.toggle);
      await waitForApp(
        browser,
        'document.querySelector(' + JSON.stringify(rack.panel) + ').inert',
        rack.panel + ' closed after geometry',
      );
    }

    try {
      await waitForApp(
        browser,
        '(() => { try { const saved=JSON.parse(localStorage.getItem("folio.workspace-layout.v1")||"null"); ' +
        'const component=saved?.windows?.find((record)=>record.workspace==="component-canvas"); ' +
        'const window=document.querySelector("[data-window-id=component-canvas]"); ' +
        'const shell=document.querySelector(".app-shell"); if(!saved || !component || !window || !shell) return false; ' +
        'const r=window.getBoundingClientRect(), s=shell.getBoundingClientRect(); ' +
        'return saved.schemaVersion===1 && component.visibility==="open" && ' +
        'Math.abs(component.geometry.x-(r.left-s.left))<1 && Math.abs(component.geometry.y-(r.top-s.top))<1 && ' +
        'Math.abs(component.geometry.width-r.width)<1 && Math.abs(component.geometry.height-r.height)<1 && ' +
        'saved.panelVisibility["pages-rack"]===false && saved.panelVisibility["component-rack"]===false; ' +
        '} catch { return false; } })()',
        'V1 snapshot matches actual window geometry, visibility and panel state',
        15000,
      );
    } catch (error) {
      const snapshotDiagnostic = await browser.evaluate(
        '(() => { const raw=localStorage.getItem("folio.workspace-layout.v1"); let saved=null; ' +
        'try { saved=raw ? JSON.parse(raw) : null; } catch {} ' +
        'const component=saved?.windows?.find((record)=>record.workspace==="component-canvas"); ' +
        'const window=document.querySelector("[data-window-id=component-canvas]"); ' +
        'const shell=document.querySelector(".app-shell"); const r=window?.getBoundingClientRect(); ' +
        'const s=shell?.getBoundingClientRect(); const actual=r&&s?{x:r.left-s.left,y:r.top-s.top,width:r.width,height:r.height}:null; ' +
        'return {storagePresent:raw!==null,storageLength:raw?.length??0,schemaVersion:saved?.schemaVersion??null,' +
        'componentVisibility:component?.visibility??null,savedGeometry:component?.geometry??null,actualGeometry:actual,' +
        'panelVisibility:saved?.panelVisibility??null,updatedAt:saved?.updatedAt??null}; })()',
      );
      throw new Error(
        'Workspace V1 snapshot did not reconcile: ' + String(error) +
        '; diagnostics=' + JSON.stringify(snapshotDiagnostic),
      );
    }
    const savedWorkspaceBeforeReload = await browser.evaluate(
      'JSON.parse(localStorage.getItem("folio.workspace-layout.v1"))',
    );
    const workspaceTimeOriginBeforeReload = await browser.evaluate('performance.timeOrigin');
    await browser.send('Page.reload', { ignoreCache: true });
    await waitForApp(
      browser,
      'performance.timeOrigin !== ' + workspaceTimeOriginBeforeReload + ' && ' +
      'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && ' +
      '!!document.querySelector("[data-window-id=component-canvas]")',
      'actual Preact App restores its open Component Canvas from Workspace Preferences V1',
      30000,
    );
    const restoredWorkspace = await browser.evaluate(
      '(() => { const saved=JSON.parse(localStorage.getItem("folio.workspace-layout.v1")); ' +
      'const component=saved.windows.find((record)=>record.workspace==="component-canvas"); ' +
      'const window=document.querySelector("[data-window-id=component-canvas]"); ' +
      'const shell=document.querySelector(".app-shell"); const r=window.getBoundingClientRect(), s=shell.getBoundingClientRect(); ' +
      'return {visibility:component.visibility,presentation:component.presentation,' +
      'geometry:{x:r.left-s.left,y:r.top-s.top,width:r.width,height:r.height},' +
      'savedGeometry:component.geometry,pagesClosed:document.querySelector(".pages-rack-panel").inert,' +
      'componentsClosed:document.querySelector(".component-rack-panel").inert}; })()',
    );
    expect(restoredWorkspace.visibility).toBe('open');
    expect(restoredWorkspace.presentation).toBe('floating');
    expect(restoredWorkspace.geometry.x).toBeCloseTo(savedWorkspaceBeforeReload.windows.find((record) => record.workspace === 'component-canvas').geometry.x, 0);
    expect(restoredWorkspace.geometry.y).toBeCloseTo(savedWorkspaceBeforeReload.windows.find((record) => record.workspace === 'component-canvas').geometry.y, 0);
    expect(restoredWorkspace.geometry.width).toBeCloseTo(savedWorkspaceBeforeReload.windows.find((record) => record.workspace === 'component-canvas').geometry.width, 0);
    expect(restoredWorkspace.geometry.height).toBeCloseTo(savedWorkspaceBeforeReload.windows.find((record) => record.workspace === 'component-canvas').geometry.height, 0);
    expect(restoredWorkspace.pagesClosed).toBe(true);
    expect(restoredWorkspace.componentsClosed).toBe(true);

    // Legacy layout settings are imported only after an explicit user action.
    const legacyRecords = {
      'main-canvas': {
        mode: 'floating',
        position: { x: 31, y: 88 },
        size: { width: 600, height: 400 },
      },
      'component-canvas': {
        mode: 'floating',
        position: { x: 130, y: 112 },
        size: { width: 500, height: 360 },
      },
      'node-logic': {
        mode: 'docked',
        position: { x: 180, y: 150 },
        size: { width: 620, height: 430 },
      },
    };
    await browser.evaluate(
      '(() => { localStorage.removeItem("folio.workspace-layout.v1"); ' +
      'const records=' + JSON.stringify(legacyRecords) + '; ' +
      'for (const [workspace,record] of Object.entries(records)) ' +
      'localStorage.setItem("folio."+workspace.replace(/-/g,"-").replace("main-canvas","canvas").replace("component-canvas","component-canvas").replace("node-logic","node-logic")+"-window",JSON.stringify(record)); ' +
      'return true; })()',
    );
    const legacyTimeOriginBeforeReload = await browser.evaluate('performance.timeOrigin');
    await browser.send('Page.reload', { ignoreCache: true });
    await waitForApp(
      browser,
      'performance.timeOrigin !== ' + legacyTimeOriginBeforeReload + ' && ' +
      'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && ' +
      'document.querySelector(".workspace-preferences-recovery")?.textContent.includes("Legacy window settings")',
      'legacy layout is restored but awaits user confirmation',
      30000,
    );
    const legacyBeforeApproval = await browser.evaluate(
      '(() => { const main=document.querySelector("[data-window-id=main-canvas]"); ' +
      'const shell=document.querySelector(".app-shell"); const r=main.getBoundingClientRect(), s=shell.getBoundingClientRect(); ' +
      'return {v1:localStorage.getItem("folio.workspace-layout.v1"),' +
      'main:{x:r.left-s.left,y:r.top-s.top,width:r.width,height:r.height},' +
      'mode:main.classList.contains("canvas-floating"),' +
      'legacyMain:localStorage.getItem("folio.canvas-window"),' +
      'approvalButton:document.querySelector(".workspace-preferences-recovery button")?.textContent.trim()}; })()',
    );
    expect(legacyBeforeApproval.v1).toBe(null);
    expect(legacyBeforeApproval.main.x).toBeCloseTo(31, 0);
    expect(legacyBeforeApproval.main.y).toBeCloseTo(88, 0);
    expect(legacyBeforeApproval.main.width).toBeCloseTo(600, 0);
    expect(legacyBeforeApproval.main.height).toBeCloseTo(400, 0);
    expect(legacyBeforeApproval.mode).toBe(true);
    expect(legacyBeforeApproval.legacyMain).not.toBe(null);
    expect(legacyBeforeApproval.approvalButton).toBe('Migrate saved layout');

    await browser.click('.workspace-preferences-recovery button');
    await waitForApp(
      browser,
      '(() => { try { const saved=JSON.parse(localStorage.getItem("folio.workspace-layout.v1")||"null"); ' +
      'return saved?.schemaVersion===1 && saved.windows?.some((record)=>record.workspace==="main-canvas"); ' +
      '} catch { return false; } })()',
      'explicit approval writes migrated Workspace Preferences V1',
    );
    const legacyAfterApproval = await browser.evaluate(
      '(() => { const saved=JSON.parse(localStorage.getItem("folio.workspace-layout.v1")); ' +
      'const main=saved.windows.find((record)=>record.workspace==="main-canvas"); ' +
      'return {geometry:main.geometry,presentation:main.presentation,legacyMain:localStorage.getItem("folio.canvas-window"),' +
      'legacyComponent:localStorage.getItem("folio.component-canvas-window"),' +
      'legacyNodeLogic:localStorage.getItem("folio.node-logic-window")}; })()',
    );
    expect(legacyAfterApproval.geometry).toEqual({ x:31, y:88, width:600, height:400 });
    expect(legacyAfterApproval.presentation).toBe('floating');
    expect(legacyAfterApproval.legacyMain).not.toBe(null);
    expect(legacyAfterApproval.legacyComponent).not.toBe(null);
    expect(legacyAfterApproval.legacyNodeLogic).not.toBe(null);

    // A record written by a future schema version is strictly read-only here.
    const newerSchemaRecord = JSON.stringify({ schemaVersion: 3, marker: 'preserve-future-layout' });
    await browser.evaluate(
      'localStorage.setItem("folio.workspace-layout.v1",' + JSON.stringify(newerSchemaRecord) + ')',
    );
    const newerSchemaTimeOriginBeforeReload = await browser.evaluate('performance.timeOrigin');
    await browser.send('Page.reload', { ignoreCache: true });
    await waitForApp(
      browser,
      'performance.timeOrigin !== ' + newerSchemaTimeOriginBeforeReload + ' && ' +
      'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && ' +
      'document.querySelector(".workspace-preferences-recovery")?.textContent.includes("newer Folio version")',
      'newer schema shows a read-only compatibility warning',
      30000,
    );
    const newerSchemaBeforeInteraction = await browser.evaluate(
      '({record:localStorage.getItem("folio.workspace-layout.v1"),' +
      'button:!!document.querySelector(".workspace-preferences-recovery button")})',
    );
    expect(newerSchemaBeforeInteraction).toEqual({ record:newerSchemaRecord, button:false });
    await browser.click('.component-rack-header-toggle');
    await waitForAppRackAnimation(browser, '.component-rack-panel');
    const newerSchemaAfterInteraction = await browser.evaluate(
      'localStorage.getItem("folio.workspace-layout.v1")',
    );
    expect(newerSchemaAfterInteraction).toBe(newerSchemaRecord);

    const migrationAcceptance = {
      legacyBeforeApproval,
      legacyAfterApproval,
      newerSchemaBeforeInteraction,
      newerSchemaAfterInteraction,
    };
    return {
      counts, stackBefore, componentRaised, mainRaised, floatingWindowAcceptance, geometry,
      initialWorkspacePreferences, savedWorkspaceBeforeReload, restoredWorkspace, migrationAcceptance,
    };
  } finally {
    await vite?.close();
  }
}

