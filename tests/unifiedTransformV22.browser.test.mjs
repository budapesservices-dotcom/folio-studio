import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer as createViteServer } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  findChromium,
  getBrowserAvailability,
  launchChromiumSession,
} from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const browserAvailability = getBrowserAvailability(chromium);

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
  const url = `http://127.0.0.1:${address.port}/`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const response = await fetch(url);
        if (response.ok) {
          ready = true;
          break;
        }
      } catch {
        // Vite server still starting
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

async function waitForApp(browser, expression, description, timeout = 30000) {
  try {
    await browser.evaluate(
      'new Promise((resolve,reject)=>{const deadline=Date.now()+' +
        timeout +
        ';const check=()=>{let passed=false;try{passed=Boolean(' +
        expression +
        ');}catch(error){reject(error);return;}' +
        'if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for " + ' +
        JSON.stringify(description) +
        '));else setTimeout(check,40);};check();})',
    );
  } catch (error) {
    const diagnostics = await browser.diagnostics().catch((diagnosticError) => ({
      diagnosticsError: String(diagnosticError),
    }));
    throw new Error(
      `Browser wait failed (${description}): ${String(error)}; diagnostics: ${JSON.stringify(diagnostics)}`,
    );
  }
}

async function startDisposableApp() {
  let vite;
  let browser;
  let fixtureDirectory;
  try {
    if (!chromium || typeof WebSocket === 'undefined') {
      throw new Error(`Required Chromium acceptance prerequisite missing: ${browserAvailability}`);
    }
    fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-transform-v22-fixture-'));
    const fixturePath = join(fixtureDirectory, 'browser.html');
    writeFileSync(
      fixturePath,
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    );
    vite = await startViteApp();
    browser = await launchChromiumSession(fixturePath, {
      chromiumBin: chromium,
      profilePrefix: 'folio-transform-v22-chromium-',
      matchUrlPrefix: 'file://',
      waitForStableClick: true,
    });
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await browser.send('Storage.clearDataForOrigin', {
      origin: new URL(vite.url).origin,
      storageTypes: 'all',
    });
    await browser.navigate(vite.url);
    await waitForApp(
      browser,
      'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
      'initial Preact App hydration',
    );
    await waitForApp(
      browser,
      'document.querySelector(".app-shell")?.getAttribute("data-test-save-status")==="saved"',
      'initial Main Canvas project autosave',
    );
    return { vite, browser, fixtureDirectory, origin: vite.url };
  } catch (error) {
    await browser?.close();
    await vite?.close();
    if (fixtureDirectory) {
      rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
    throw error;
  }
}

async function closeDisposableApp(ctx) {
  await ctx?.browser?.close();
  await ctx?.vite?.close();
  if (ctx?.fixtureDirectory) {
    rmSync(ctx.fixtureDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function makeRect(id, name, x, y, width, height, fill, extra = {}) {
  return {
    id,
    type: 'rect',
    name,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: {
      fill,
      stroke: '#0F172A',
      strokeWidth: 1,
      radius: 8,
    },
    ...extra,
  };
}

function makeFreeformFrame(id, name, x, y, width, height) {
  return {
    id,
    type: 'frame',
    name,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    clipContent: true,
    style: {
      fill: '#F8FAFC',
      stroke: '#CBD5E1',
      strokeWidth: 1,
      radius: 12,
    },
  };
}

async function seedProject(browser, patch) {
  await browser.navigateToSeedPage();
  await browser.evaluate(`(async () => {
    const patchData = ${JSON.stringify(patch)};
    const open = indexedDB.open('folio-studio');
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error || new Error('IDB open failed'));
    });
    const stateTx = db.transaction('app-state', 'readonly');
    const activePointer = await new Promise((resolve, reject) => {
      const request = stateTx.objectStore('app-state').get('active-project');
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error || new Error('Active project pointer read failed'));
    });
    const tx = db.transaction(['projects', 'app-state'], 'readwrite');
    const store = tx.objectStore('projects');
    const appStateStore = tx.objectStore('app-state');
    const all = await new Promise((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error('IDB getAll failed'));
    });
    const roots = all.filter(
      (record) =>
        record &&
        record.metadata &&
        typeof record.metadata.id === 'string' &&
        record.metadata.id !== 'folio-component-canvas' &&
        !record.metadata.id.startsWith('folio-page-'),
    );
    const activeProjectId =
      activePointer && typeof activePointer.projectId === 'string' ? activePointer.projectId : null;
    const root = (activeProjectId ? roots.find((record) => record.metadata.id === activeProjectId) : null)
      ?? roots.sort((left, right) =>
        Date.parse(right.metadata.updatedAt || '') - Date.parse(left.metadata.updatedAt || ''),
      )[0];
    if (!root) throw new Error('No active root project found in IndexedDB');
    const activePageId = root.activePageId;
    const updated = {
      ...root,
      // Fixture nodes replace this page's entire node set; discard only clips owned by that page.
      ...(Array.isArray(root.animations)
        ? { animations: root.animations.filter((clip) => clip.pageId !== activePageId) }
        : {}),
      ...(patchData.components !== undefined ? { components: patchData.components } : {}),
      ...(patchData.logicGraphs !== undefined
        ? {
            logicGraphs: patchData.logicGraphs.map((g) => ({
              ...g,
              scope: g.scope || 'page',
              targetId: g.targetId || activePageId,
            })),
          }
        : {}),
      pages: root.pages.map((p) =>
        p.id === activePageId
          ? { ...p, document: { ...p.document, nodes: patchData.nodes } }
          : p,
      ),
    };
    store.put(updated);
    appStateStore.put({ key: 'active-project', projectId: root.metadata.id });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('IDB put failed'));
    });
    db.close();
  })()`);
}

async function readMainNodes(browser) {
  return browser.evaluate(`(async () => {
    const open = indexedDB.open('folio-studio');
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error || new Error('IndexedDB open failed'));
    });
    const tx = db.transaction(['projects', 'app-state'], 'readonly');
    const projectsRequest = tx.objectStore('projects').getAll();
    const activeRequest = tx.objectStore('app-state').get('active-project');
    let records = [];
    let activePointer = null;
    projectsRequest.onsuccess = () => { records = projectsRequest.result || []; };
    activeRequest.onsuccess = () => { activePointer = activeRequest.result ?? null; };
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('IndexedDB read failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
    });
    db.close();
    const roots = records.filter((record) => record?.metadata?.id &&
      record.metadata.id !== 'folio-component-canvas' && !record.metadata.id.startsWith('folio-page-'));
    const activeProjectId = activePointer && typeof activePointer.projectId === 'string'
      ? activePointer.projectId : null;
    const root = (activeProjectId ? roots.find((record) => record.metadata.id === activeProjectId) : null)
      ?? roots.sort((left, right) => Date.parse(right.metadata.updatedAt || '') - Date.parse(left.metadata.updatedAt || ''))[0];
    const page = root?.pages?.find((item) => item.id === root.activePageId) ?? root?.pages?.[0];
    return Array.isArray(page?.document?.nodes) ? page.document.nodes : [];
  })()`);
}

async function waitForNodesInIdb(browser, predicate, description, timeout = 12000) {
  const deadline = Date.now() + timeout;
  let last = [];
  while (Date.now() < deadline) {
    last = await readMainNodes(browser);
    if (predicate(last)) return last;
    await delay(100);
  }
  throw new Error(`Timed out waiting for IndexedDB (${description}). Count=${last.length}`);
}

async function selectLayerRowById(browser, id) {
  await browser.evaluate(`(() => {
    const row = Array.from(document.querySelectorAll('.layer-row')).find((r) =>
      (r.getAttribute('title') || '').includes(${JSON.stringify('(' + id + ')')}),
    );
    if (!row) throw new Error('Layer row not found for id: ' + ${JSON.stringify(id)});
    row.scrollIntoView({ block: 'nearest' });
    row.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  })()`);
}

async function dragLayerRowInsideTarget(browser, sourceId, targetId) {
  await browser.evaluate(`(() => {
    const findRow = (id) =>
      Array.from(document.querySelectorAll('.layer-row')).find((r) =>
        (r.getAttribute('title') || '').includes('(' + id + ')'),
      );
    const srcRow = findRow(${JSON.stringify(sourceId)});
    const dstRow = findRow(${JSON.stringify(targetId)});
    if (!srcRow) throw new Error('Source layer row missing: ' + ${JSON.stringify(sourceId)});
    if (!dstRow) throw new Error('Target layer row missing: ' + ${JSON.stringify(targetId)});
    dstRow.scrollIntoView({ block: 'nearest' });

    const dt = new DataTransfer();
    srcRow.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));

    const dstRect = dstRow.getBoundingClientRect();
    const centerX = dstRect.left + dstRect.width * 0.5;
    const centerY = dstRect.top + dstRect.height * 0.5;

    dstRow.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: centerX,
        clientY: centerY,
        dataTransfer: dt,
      }),
    );
    dstRow.dispatchEvent(
      new DragEvent('drop', {
        bubbles: true,
        cancelable: true,
        clientX: centerX,
        clientY: centerY,
        dataTransfer: dt,
      }),
    );
    srcRow.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
  })()`);
}

describe('FOLIO V2.2 — Real Chromium E2E (Origin, Fit Content, Node Logic Set in Canvas, Layout Integrity)', () => {
  it('verifies 9-point Reference Origin zero-jump switching, legacy Group non-container, H2 incremental drop protection, Component Canvas Fit Content, and Node Logic Set in Canvas direct manipulation', async () => {
    const ctx = await startDisposableApp();
    try {
      const { browser, origin } = ctx;
      const now = new Date().toISOString();

      const originCard = makeRect('origin-card', 'Origin Card', 120, 140, 120, 80, '#3B82F6');
      const rotatedCard = makeRect('rotated-origin-card', 'Rotated Origin Card', 120, 280, 120, 70, '#0EA5E9', {
        rotation: 30,
        transformOrigin: 'center',
      });
      const legacyGroup = {
        id: 'legacy-group',
        type: 'group',
        name: 'Legacy Flex Group',
        x: 320,
        y: 120,
        width: 240,
        height: 120,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        onCanvas: true,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 24,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };
      const legacyChildA = makeRect('lg-a', 'Legacy Child A', 332, 160, 48, 48, '#F97316', { parentId: 'legacy-group' });
      const legacyChildB = makeRect('lg-b', 'Legacy Child B', 480, 140, 48, 48, '#10B981', { parentId: 'legacy-group' });
      const targetFrame = makeFreeformFrame('outside-frame', 'Partial Outside Frame', 620, 120, 260, 180);
      const partialOutExisting = makeRect('partial-existing', 'Existing Partial Out', 580, 150, 80, 60, '#6366F1', {
        parentId: 'outside-frame',
      });
      const enteringOutside = makeRect('entering-outside', 'Entering Outside', 940, 150, 80, 60, '#EC4899');

      const cornerComp = {
        id: 'comp-corner-v22',
        name: 'Corner Badge Master',
        createdAt: now,
        updatedAt: now,
        document: {
          id: 'doc-comp-corner-v22',
          name: 'Corner Badge Master',
          width: 420,
          height: 280,
          background: '#FFFFFF',
          nodes: [
            makeRect('comp-corner-box', 'Corner Rotated Box', 340, 200, 48, 48, '#8B5CF6', {
              rotation: 35,
            }),
          ],
        },
      };

      const logicGraph = {
        id: 'graph-v22-transform',
        name: 'V22 Transform Graph',
        scope: 'page',
        targetId: null,
        createdAt: now,
        updatedAt: now,
        nodes: [
          {
            id: 'nl-act-transform',
            type: 'action.set-layer',
            x: 160,
            y: 120,
            data: {
              targetMode: 'override',
              targetNodeId: 'origin-card',
              property: 'transform',
              transform: 'translate(20px, 10px) rotate(15deg) scale(1.1)',
              transformOrigin: 'center',
            },
          },
        ],
        connections: [],
      };

      await seedProject(browser, {
        nodes: [
          originCard,
          rotatedCard,
          legacyGroup,
          legacyChildA,
          legacyChildB,
          targetFrame,
          partialOutExisting,
          enteringOutside,
        ],
        components: [cornerComp],
        logicGraphs: [logicGraph],
      });

      await browser.navigate(origin);
      await waitForApp(
        browser,
        'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && Array.from(document.querySelectorAll(".layer-row")).some((r)=>(r.getAttribute("title")||"").includes("(origin-card)"))',
        'reloaded app hydration with seeded layers',
      );

      // 1A) Select unrotated Origin Card, switch 9-point Reference Origin to Bottom-Right, verify 0px visual jump & persisted transformOrigin
      await selectLayerRowById(browser, 'origin-card');
      await waitForApp(
        browser,
        'Boolean(document.querySelector(".transform-origin-dot[title*=\\"Bottom-Right\\"]"))',
        'Inspector 9-point Reference Origin selector visible',
      );
      await browser.click('.transform-origin-dot[title*="Bottom-Right"]');
      const nodesAfterOrigin = await waitForNodesInIdb(
        browser,
        (nodes) => nodes.find((n) => n.id === 'origin-card')?.transformOrigin === 'bottom-right',
        'origin-card transformOrigin saved to IndexedDB',
      );
      const persistedCard = nodesAfterOrigin.find((n) => n.id === 'origin-card');
      expect(persistedCard.x).toBe(120); // 0px visual jump!
      expect(persistedCard.y).toBe(140);
      expect(persistedCard.transformOrigin).toBe('bottom-right');

      // 1B) V2.2.1 H2: Select 30-degree ROTATED card, measure real Chromium SVG bounding box,
      // switch Reference Origin Center -> Bottom-Right, verify < 1px visual jump & compensated AST persisted!
      await selectLayerRowById(browser, 'rotated-origin-card');
      await delay(150);
      const rectBeforeSwitch = await browser.evaluate(`(() => {
        const el = document.querySelector('svg.artboard [data-node-id="rotated-origin-card"]');
        if (!el) throw new Error('rotated-origin-card SVG node missing');
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      })()`);
      await browser.click('.transform-origin-dot[title*="Bottom-Right"]');
      const nodesAfterRotOrigin = await waitForNodesInIdb(
        browser,
        (nodes) => nodes.find((n) => n.id === 'rotated-origin-card')?.transformOrigin === 'bottom-right',
        'rotated-origin-card transformOrigin saved to IndexedDB',
      );
      await delay(120);
      const rectAfterSwitch = await browser.evaluate(`(() => {
        const el = document.querySelector('svg.artboard [data-node-id="rotated-origin-card"]');
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      })()`);
      expect(Math.abs(rectAfterSwitch.left - rectBeforeSwitch.left)).toBeLessThan(1);
      expect(Math.abs(rectAfterSwitch.top - rectBeforeSwitch.top)).toBeLessThan(1);
      expect(Math.abs(rectAfterSwitch.width - rectBeforeSwitch.width)).toBeLessThan(1);
      expect(Math.abs(rectAfterSwitch.height - rectBeforeSwitch.height)).toBeLessThan(1);
      const persistedRotCard = nodesAfterRotOrigin.find((n) => n.id === 'rotated-origin-card');
      expect(persistedRotCard.rotation).toBe(30);
      expect(persistedRotCard.transformOrigin).toBe('bottom-right');
      // Coordinates were mathematically compensated (not left raw at 120, 280!)
      expect(persistedRotCard.x).not.toBe(120);

      // 2) Legacy Group with .layout is NOT shown as Auto-Layout container & children keep exact coordinates
      await selectLayerRowById(browser, 'legacy-group');
      await delay(180);
      const legacyGroupCheck = await browser.evaluate(`(() => {
        const inspectorText = document.querySelector(".inspector")?.textContent || "";
        return {
          hasFlexDirectionControl: Boolean(document.querySelector('[aria-label="Flex direction"]')),
          hasLayoutModeToggle: Boolean(document.querySelector('[aria-label="Layout mode"]')),
          inspectorHasAutoLayoutHeading: inspectorText.includes("Auto-Layout & Frame"),
        };
      })()`);
      expect(legacyGroupCheck.hasFlexDirectionControl).toBe(false);
      expect(legacyGroupCheck.hasLayoutModeToggle).toBe(false);
      expect(legacyGroupCheck.inspectorHasAutoLayoutHeading).toBe(false);

      const persistedGroup = nodesAfterOrigin.find((n) => n.id === 'legacy-group');
      const persistedLgA = nodesAfterOrigin.find((n) => n.id === 'lg-a');
      const persistedLgB = nodesAfterOrigin.find((n) => n.id === 'lg-b');
      expect(persistedGroup.layout?.mode).toBe('flex'); // preserved on disk!
      expect(persistedLgA.x).toBe(332);
      expect(persistedLgB.x).toBe(480);

      // 3) H2: Incremental drop of entering-outside into outside-frame MUST NOT shift existing partial-outside child
      await dragLayerRowInsideTarget(browser, 'entering-outside', 'outside-frame');
      const nodesAfterH2Drop = await waitForNodesInIdb(
        browser,
        (nodes) => nodes.find((n) => n.id === 'entering-outside')?.parentId === 'outside-frame',
        'entering-outside reparented into outside-frame',
      );
      const existingAfterDrop = nodesAfterH2Drop.find((n) => n.id === 'partial-existing');
      const enteringAfterDrop = nodesAfterH2Drop.find((n) => n.id === 'entering-outside');
      const frameAfterDrop = nodesAfterH2Drop.find((n) => n.id === 'outside-frame');
      expect(enteringAfterDrop.parentId).toBe('outside-frame');
      expect(existingAfterDrop.x).toBe(580); // 0px shift!
      expect(existingAfterDrop.y).toBe(150);
      expect(frameAfterDrop.layout?.mode ?? 'none').toBe('none');

      // 4) Component Canvas Fit Content vs Fit Artboard (no document mutation)
      await browser.click('button[aria-label="Open Component Rack"]');
      await waitForApp(
        browser,
        'Array.from(document.querySelectorAll("button")).some((b) => (b.textContent || "").trim() === "Edit Master")',
        'Component Rack with Edit Master button visible',
      );
      await browser.evaluate(`(() => {
        const btn = Array.from(document.querySelectorAll("button")).find(
          (b) => (b.textContent || "").trim() === "Edit Master",
        );
        if (!btn) throw new Error("Edit Master button not found");
        btn.click();
      })()`);
      await waitForApp(
        browser,
        'Boolean(document.querySelector("[data-testid=\\"component-fit-content-btn\\"]")) && Boolean(document.querySelector(".component-canvas-window .canvas-stage"))',
        'Component Canvas opened with Fit Content button',
      );

      const beforeFit = await browser.evaluate(`(() => {
        const stage = document.querySelector('.component-canvas-window .canvas-stage');
        const wIn = document.querySelector('[data-testid="component-canvas-width-input"]');
        const hIn = document.querySelector('[data-testid="component-canvas-height-input"]');
        return {
          widthStyle: stage?.style?.width || '',
          transformStyle: stage?.style?.transform || '',
          docW: wIn?.value || '',
          docH: hIn?.value || '',
        };
      })()`);

      await browser.click('[data-testid="component-fit-content-btn"]');
      await delay(250);

      const afterFit = await browser.evaluate(`(() => {
        const stage = document.querySelector('.component-canvas-window .canvas-stage');
        const wIn = document.querySelector('[data-testid="component-canvas-width-input"]');
        const hIn = document.querySelector('[data-testid="component-canvas-height-input"]');
        return {
          widthStyle: stage?.style?.width || '',
          transformStyle: stage?.style?.transform || '',
          docW: wIn?.value || '',
          docH: hIn?.value || '',
        };
      })()`);

      // Fit Content updates viewport zoom & pan while NEVER mutating artboard dimensions!
      expect(afterFit.docW).toBe(beforeFit.docW);
      expect(afterFit.docH).toBe(beforeFit.docH);
      expect(afterFit.transformStyle).not.toBe('translate(0px, 0px)');
      expect(afterFit.widthStyle).not.toBe(beforeFit.widthStyle);

      // Clicking existing Fit Artboard button restores pan to translate(0px, 0px)
      await browser.click('.component-canvas-window .zoom-value');
      await delay(250);
      const afterArtboardFit = await browser.evaluate(
        'document.querySelector(".component-canvas-window .canvas-stage")?.style?.transform || ""',
      );
      expect(afterArtboardFit).toBe('translate(0px, 0px)');

      // 5) Node Logic "Set in Canvas": return to Main Page scope, verify direct Scale/Rotate handles, 9-point Origin selector & live drag
      await browser.evaluate(`(() => {
        const closeComp = document.querySelector('button[aria-label="Close Component Canvas"]');
        if (closeComp) closeComp.click();
      })()`);
      await delay(150);
      await browser.click('button[aria-label="Open Node Logic"]');
      await waitForApp(
        browser,
        'Boolean(document.querySelector("[data-logic-node-id=\\"nl-act-transform\\"]"))',
        'Node Logic workspace opened with transform action node',
      );

      await browser.evaluate(`(() => {
        const card = document.querySelector('[data-logic-node-id="nl-act-transform"]');
        if (!card) throw new Error('Transform logic node card not found');
        card.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1 }));
        card.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      await waitForApp(
        browser,
        'Boolean(document.querySelector("[data-testid=\\"nl-transform-set-in-canvas-btn\\"]"))',
        'Set in Canvas button visible in Node Logic inspector',
      );

      // Switch 9-point origin in Node Logic inspector to Top-Left while rotated+scaled:
      // V2.2.1 zero-jump compensation MUST adjust Move X/Y so the visual box doesn't jump!
      const moveXBeforeOriginSwitch = await browser.evaluate(
        'Number(document.querySelector("[data-testid=\\"nl-transform-move-x\\"]")?.value)',
      );
      expect(moveXBeforeOriginSwitch).toBe(20);
      await browser.click('[data-testid="nl-transform-origin-top-left"]');
      await delay(100);
      const moveXAfterOriginSwitch = await browser.evaluate(
        'Number(document.querySelector("[data-testid=\\"nl-transform-move-x\\"]")?.value)',
      );
      expect(moveXAfterOriginSwitch).not.toBe(20); // Mathematically compensated for zero-jump!

      // Open Set in Canvas preview
      await browser.click('[data-testid="nl-transform-set-in-canvas-btn"]');
      await waitForApp(
        browser,
        'Boolean(document.querySelector("[data-testid=\\"nl-transform-preview-pane\\"]"))',
        'Set in Canvas preview opened',
      );

      const handlesPresent = await browser.evaluate(`(() => ({
        hasTargetBox: Boolean(document.querySelector('[data-testid="nl-transform-target-box"]')),
        hasOriginPin: Boolean(document.querySelector('[data-testid="nl-transform-origin-pin"]')),
        hasRotateHandle: Boolean(document.querySelector('[data-testid="nl-transform-rotate-handle"]')),
        hasScaleSE: Boolean(document.querySelector('[data-testid="nl-transform-scale-handle-se"]')),
        readout: document.querySelector('[data-testid="nl-transform-preview-readout"]')?.textContent || '',
      }))()`);
      expect(handlesPresent.hasTargetBox).toBe(true);
      expect(handlesPresent.hasOriginPin).toBe(true);
      expect(handlesPresent.hasRotateHandle).toBe(true);
      expect(handlesPresent.hasScaleSE).toBe(true);
      expect(handlesPresent.readout).toContain('Rot 15°');
      expect(handlesPresent.readout).toContain('Scale 1.1×');

      // Numerical Inspector edit -> immediately updates Set in Canvas preview readout!
      await browser.evaluate(`(() => {
        const input = document.querySelector('[data-testid="nl-transform-rotate"]');
        if (!input) throw new Error('nl-transform-rotate input missing');
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, '30');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await delay(120);
      const readoutAfterNumericalEdit = await browser.evaluate(
        'document.querySelector("[data-testid=\\"nl-transform-preview-readout\\"]")?.textContent || ""',
      );
      expect(readoutAfterNumericalEdit).toContain('Rot 30°');

      // Direct pointer drag on SE Scale handle -> updates live readout scale!
      await browser.evaluate(`(() => {
        const handle = document.querySelector('[data-testid="nl-transform-scale-handle-se"]');
        const svg = handle.closest('svg');
        const r = handle.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: cx, clientY: cy, pointerId: 1 }));
        svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: cx + 40, clientY: cy + 25, pointerId: 1 }));
        svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: cx + 40, clientY: cy + 25, pointerId: 1 }));
      })()`);
      await delay(150);
      const readoutAfterScaleDrag = await browser.evaluate(
        'document.querySelector("[data-testid=\\"nl-transform-preview-readout\\"]")?.textContent || ""',
      );
      expect(readoutAfterScaleDrag).not.toContain('Scale 1.1×');

      // Direct pointer drag on Rotate handle -> updates live readout rotation!
      await browser.evaluate(`(() => {
        const handle = document.querySelector('[data-testid="nl-transform-rotate-handle"]');
        const svg = handle.closest('svg');
        const r = handle.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        handle.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: cx, clientY: cy, pointerId: 2 }));
        svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: cx + 55, clientY: cy + 30, pointerId: 2 }));
        svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: cx + 55, clientY: cy + 30, pointerId: 2 }));
      })()`);
      await delay(150);
      const readoutAfterRotateDrag = await browser.evaluate(
        'document.querySelector("[data-testid=\\"nl-transform-preview-readout\\"]")?.textContent || ""',
      );
      expect(readoutAfterRotateDrag).not.toContain('Rot 30°');
    } finally {
      await closeDisposableApp(ctx);
    }
  }, 60000);
});
