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
    throw new Error(`Browser wait failed (${description}): ${String(error)}`);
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
    fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-flex-drop-fixture-'));
    const fixturePath = join(fixtureDirectory, 'browser.html');
    writeFileSync(
      fixturePath,
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    );
    vite = await startViteApp();
    browser = await launchChromiumSession(fixturePath, {
      chromiumBin: chromium,
      profilePrefix: 'folio-flex-drop-chromium-',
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
      'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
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

function buildSeedProjectPatch() {
  const rect = (id, name, x, y, width, height, fill, parentId) => ({
    id,
    type: 'rect',
    name,
    ...(parentId ? { parentId } : {}),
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
  });

  const text = (id, name, x, y, width, height, content, fontSize = 18) => ({
    id,
    type: 'text',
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
    text: content,
    style: {
      fill: '#0F172A',
      fontSize,
      fontFamily: 'Inter, sans-serif',
      fontWeight: 600,
      letterSpacing: 0,
      lineHeight: 1.2,
    },
  });

  const mainFlex = {
    id: 'flex-main',
    type: 'frame',
    name: 'Main Flex Stack',
    x: 40,
    y: 40,
    width: 520,
    height: 620,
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
    layout: {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap: 16,
      padding: { top: 20, right: 20, bottom: 20, left: 20 },
    },
  };

  const nowIso = new Date().toISOString();
  const components = [
    {
      id: 'comp-freeform-card',
      name: 'Freeform Card Master',
      document: {
        id: 'comp-doc-freeform',
        name: 'Freeform Card Master',
        width: 180,
        height: 88,
        background: '#FFFFFF',
        nodes: [
          rect('master-bg', 'Master BG', 0, 0, 180, 88, '#FFFFFF'),
          text('master-title', 'Master Title', 16, 14, 148, 22, 'Card Title', 15),
          rect('master-cta', 'Master CTA', 16, 48, 88, 26, '#2563EB'),
        ],
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];

  const nodes = [
    mainFlex,
    rect('existing-hdr', 'Existing Header', 60, 60, 320, 40, '#E2E8F0', 'flex-main'),

    // Scenario A: Plain Group pair (must stay plain Group on Ctrl+G, then convert when dragged into Flex!)
    rect('grp-a', 'Box Alpha', 620, 40, 110, 40, '#3B82F6'),
    rect('grp-b', 'Box Beta', 746, 40, 110, 40, '#10B981'),

    // Scenario B: Loose multi-layer Freeform (Title + 2 side-by-side buttons)
    text('ff-title', 'Card Title', 620, 120, 240, 28, 'Upgrade Plan', 20),
    rect('ff-btn-l', 'Btn Left', 620, 164, 110, 40, '#6366F1'),
    rect('ff-btn-r', 'Btn Right', 746, 164, 110, 40, '#EC4899'),

    // Scenario C: ComponentInstanceNode referencing a Freeform master
    {
      id: 'inst-card',
      type: 'component-instance',
      name: 'Pricing Card',
      componentId: 'comp-freeform-card',
      x: 620,
      y: 240,
      width: 180,
      height: 88,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      overrides: { 'master-title': { text: 'Pro Plan' } },
    },
  ];

  return { nodes, components };
}

async function seedMainProject(browser, patch) {
  await browser.evaluate(`(async () => {
    const patchData = ${JSON.stringify(patch)};
    const open = indexedDB.open('folio-studio');
    const db = await new Promise((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error || new Error('IDB open failed'));
    });
    const tx = db.transaction('projects', 'readwrite');
    const store = tx.objectStore('projects');
    const all = await new Promise((resolve, reject) => {
      const req = store.getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error('IDB getAll failed'));
    });
    const root = all.find(
      (r) =>
        r &&
        r.metadata &&
        typeof r.metadata.id === 'string' &&
        r.metadata.id !== 'folio-component-canvas' &&
        !r.metadata.id.startsWith('folio-page-'),
    );
    if (!root) throw new Error('Main project record missing in IndexedDB');
    const updated = {
      ...root,
      components: patchData.components,
      pages: root.pages.map((p) =>
        p.id === root.activePageId
          ? { ...p, document: { ...p.document, nodes: patchData.nodes } }
          : p,
      ),
    };
    store.put(updated);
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
      open.onerror = () => reject(open.error || new Error('IDB open failed'));
    });
    const tx = db.transaction('projects', 'readonly');
    const req = tx.objectStore('projects').getAll();
    let records = [];
    req.onsuccess = () => { records = req.result || []; };
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('IDB read failed'));
    });
    db.close();
    const root = records.find(
      (r) =>
        r &&
        r.metadata &&
        typeof r.metadata.id === 'string' &&
        r.metadata.id !== 'folio-component-canvas' &&
        !r.metadata.id.startsWith('folio-page-'),
    );
    const page = root?.pages?.find((p) => p.id === root.activePageId) || root?.pages?.[0];
    return Array.isArray(page?.document?.nodes) ? page.document.nodes : [];
  })()`);
}

async function waitForMainNodes(browser, predicate, description, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last = [];
  while (Date.now() < deadline) {
    last = await readMainNodes(browser);
    if (predicate(last)) return last;
    await delay(80);
  }
  throw new Error(`Timed out waiting for IndexedDB (${description}). Count=${last.length}`);
}

async function selectLayerRowsByIds(browser, ids) {
  for (let idx = 0; idx < ids.length; idx += 1) {
    const id = ids[idx];
    const ctrlKey = idx > 0;
    await browser.evaluate(`(() => {
      const row = Array.from(document.querySelectorAll('.layer-row')).find((r) =>
        (r.getAttribute('title') || '').includes(${JSON.stringify('(' + id + ')')}),
      );
      if (!row) throw new Error('Layer row not found for id: ' + ${JSON.stringify(id)});
      row.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          ctrlKey: ${ctrlKey ? 'true' : 'false'},
        }),
      );
    })()`);
    await waitForApp(
      browser,
      `document.querySelectorAll('.layer-row.selected').length === ${idx + 1}`,
      `Layer ${id} selected (${idx + 1}/${ids.length})`,
    );
  }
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

async function setInspectorNumericInput(browser, ariaLabel, nextValue) {
  await browser.evaluate(`(async () => {
    const input = document.querySelector(${JSON.stringify(`input[aria-label="${ariaLabel}"]`)});
    if (!input) throw new Error('Inspector input not found: ' + ${JSON.stringify(ariaLabel)});
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) {
      setter.call(input, ${JSON.stringify(String(nextValue))});
    } else {
      input.value = ${JSON.stringify(String(nextValue))};
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  })()`);
}

describe('Freeform-to-Structured Layer Panel Drag-and-Drop & Plain Group (Chromium E2E)', () => {
  it(
    'keeps Ctrl+G as plain Group (FREE), triggers Freeform-to-Structured on Layers Panel Drag-and-Drop into Flex (multi-layer, plain Group, ComponentInstance), and proves live Inspector Gap & Padding editing with Undo/Redo',
    async () => {
      const ctx = await startDisposableApp();
      const { browser, origin } = ctx;
      try {
        await seedMainProject(browser, buildSeedProjectPatch());
        await browser.navigate(origin);
        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          'App re-hydrated with seeded Flex + Freeform + Component canvas',
        );
        await waitForApp(
          browser,
          'document.querySelectorAll(".layer-row").length >= 8',
          'All seeded layers rendered in Layers panel',
        );

        // --- SCENARIO A: Plain Group via Ctrl+G (MUST NOT infer Flex/Grid/Overlay!) ---
        await selectLayerRowsByIds(browser, ['grp-a', 'grp-b']);
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);

        const afterPlainGroup = await waitForMainNodes(
          browser,
          (nodes) => {
            const a = nodes.find((n) => n.id === 'grp-a');
            const b = nodes.find((n) => n.id === 'grp-b');
            return Boolean(a?.parentId && a.parentId === b?.parentId);
          },
          'Plain Group persisted in IndexedDB',
        );
        const plainGroupId = afterPlainGroup.find((n) => n.id === 'grp-a').parentId;
        const plainGroup = afterPlainGroup.find((n) => n.id === plainGroupId);
        expect(plainGroup.type).toBe('group');
        expect(plainGroup.layout).toBeUndefined();
        expect(afterPlainGroup.length).toBe(9); // 8 seed + 1 plain group, ZERO extra wrappers
        expect(afterPlainGroup.find((n) => n.id === 'grp-a').x).toBe(620);
        expect(afterPlainGroup.find((n) => n.id === 'grp-b').x).toBe(746);

        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="FREE"',
          'Inspector shows FREE badge for plain Group',
        );

        // --- SCENARIO B1: Multi-layer Freeform Drag-and-Drop into Main Flex Stack via Layers Panel ---
        await selectLayerRowsByIds(browser, ['ff-title', 'ff-btn-l', 'ff-btn-r']);
        await dragLayerRowInsideTarget(browser, 'ff-title', 'flex-main');

        const afterMultiDrop = await waitForMainNodes(
          browser,
          (nodes) => {
            const t = nodes.find((n) => n.id === 'ff-title');
            const l = nodes.find((n) => n.id === 'ff-btn-l');
            const r = nodes.find((n) => n.id === 'ff-btn-r');
            return Boolean(
              t?.parentId === 'flex-main' &&
                l?.parentId &&
                l.parentId === r?.parentId &&
                l.parentId !== 'flex-main',
            );
          },
          'Multi-layer Freeform drop structured into nested Row Flex inside Main Flex Stack',
        );

        expect(afterMultiDrop.some((n) => n.layoutChild?.position === 'absolute')).toBe(false);
        expect(afterMultiDrop.find((n) => n.id === 'existing-hdr')?.parentId).toBe('flex-main');
        const nestedRowId = afterMultiDrop.find((n) => n.id === 'ff-btn-l').parentId;
        const nestedRow = afterMultiDrop.find((n) => n.id === nestedRowId);
        expect(nestedRow.parentId).toBe('flex-main');
        expect(nestedRow.layout?.mode).toBe('flex');
        expect(nestedRow.layout?.direction).toBe('row');
        expect(nestedRow.layout?.gap).toBe(16);

        // 1-step Undo -> Redo proof on multi-layer drop
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => !nodes.find((n) => n.id === 'ff-title')?.parentId,
          '1-step Undo restored loose Freeform layers',
        );
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'ff-btn-l')?.parentId === nestedRowId,
          '1-step Redo restored nested Row Flex inside Main Flex Stack',
        );

        // --- SCENARIO B2: Drag plain Group (created by Ctrl+G in A) into Main Flex Stack ---
        await selectLayerRowsByIds(browser, [plainGroupId]);
        await dragLayerRowInsideTarget(browser, plainGroupId, 'flex-main');

        const afterGroupDrop = await waitForMainNodes(
          browser,
          (nodes) => {
            const g = nodes.find((n) => n.id === plainGroupId);
            return Boolean(g?.parentId === 'flex-main' && g.layout?.mode === 'flex');
          },
          'Plain Group converted to active Flex Row on drop into Main Flex Stack',
        );
        const convertedGroup = afterGroupDrop.find((n) => n.id === plainGroupId);
        expect(convertedGroup.layout?.mode).toBe('flex');
        expect(convertedGroup.layout?.direction).toBe('row');
        expect(convertedGroup.layout?.gap).toBe(16);

        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="STACK"',
          'Inspector shows STACK badge for converted Group inside Flex',
        );

        // --- SCENARIO C: Drag ComponentInstanceNode (with Freeform master) into Main Flex Stack ---
        await selectLayerRowsByIds(browser, ['inst-card']);
        await dragLayerRowInsideTarget(browser, 'inst-card', 'flex-main');

        const afterCompDrop = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'inst-card')?.parentId === 'flex-main',
          'ComponentInstanceNode moved into Main Flex Stack',
        );
        const movedComp = afterCompDrop.find((n) => n.id === 'inst-card');
        expect(movedComp.type).toBe('component-instance');
        expect(movedComp.componentId).toBe('comp-freeform-card');
        expect(movedComp.overrides).toEqual({ 'master-title': { text: 'Pro Plan' } });
        expect(afterCompDrop.some((n) => n.id.startsWith('master-'))).toBe(false);
        expect(Math.round(movedComp.x)).toBe(60); // 40 + 20px left padding

        // --- SCENARIO D: Inspector displays & live-edits Gap & Padding with real canvas updates + Undo ---
        await selectLayerRowsByIds(browser, ['flex-main']);
        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="STACK"',
          'Inspector shows STACK badge for Main Flex Stack',
        );
        // Ensure Layout accordion is open so Gap & Padding inputs are mounted
        await browser.evaluate(`(() => {
          const trigger = document.querySelector('[data-accordion-id="layout-frame"] button.inspector-accordion-trigger');
          if (trigger && trigger.getAttribute('aria-expanded') !== 'true') {
            trigger.click();
          }
        })()`);
        await waitForApp(
          browser,
          'Boolean(document.querySelector("input[aria-label=\\"Stack Gap\\"]")) && Boolean(document.querySelector("input[aria-label=\\"Uniform Padding\\"]"))',
          'Stack Gap and Uniform Padding inputs visible in Inspector',
        );

        const initialGapInput = await browser.evaluate(
          'document.querySelector("input[aria-label=\\"Stack Gap\\"]")?.value',
        );
        const initialPadInput = await browser.evaluate(
          'document.querySelector("input[aria-label=\\"Uniform Padding\\"]")?.value',
        );
        expect(initialGapInput).toBe('16');
        expect(initialPadInput).toBe('20');

        const hdrBefore = afterCompDrop.find((n) => n.id === 'existing-hdr');
        const titleBefore = afterCompDrop.find((n) => n.id === 'ff-title');

        // Edit Stack Gap: 16 -> 32
        await setInspectorNumericInput(browser, 'Stack Gap', 32);
        const afterGapEdit = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'flex-main')?.layout?.gap === 32,
          'Inspector Stack Gap=32 persisted and applied to Main Flex Stack',
        );
        const titleAfterGap = afterGapEdit.find((n) => n.id === 'ff-title');
        expect(Math.round(titleAfterGap.y - titleBefore.y)).toBe(16);

        // Edit Uniform Padding: 20 -> 36
        await setInspectorNumericInput(browser, 'Uniform Padding', 36);
        const afterPadEdit = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'flex-main')?.layout?.padding?.left === 36,
          'Inspector Uniform Padding=36 persisted and applied to Main Flex Stack',
        );
        const hdrAfterPad = afterPadEdit.find((n) => n.id === 'existing-hdr');
        expect(Math.round(hdrAfterPad.x - hdrBefore.x)).toBe(16);
        expect(Math.round(hdrAfterPad.y - hdrBefore.y)).toBe(16);

        // Undo Padding edit via Ctrl+Z -> coordinates revert!
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        const afterPadUndo = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'flex-main')?.layout?.padding?.left === 20,
          'Ctrl+Z reverted Uniform Padding edit',
        );
        expect(Math.round(afterPadUndo.find((n) => n.id === 'existing-hdr').x)).toBe(
          Math.round(hdrBefore.x),
        );

        // Redo Padding edit via Ctrl+Shift+Z -> coordinates re-apply!
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        const afterPadRedo = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'flex-main')?.layout?.padding?.left === 36,
          'Ctrl+Shift+Z re-applied Uniform Padding edit',
        );
        expect(Math.round(afterPadRedo.find((n) => n.id === 'existing-hdr').x)).toBe(
          Math.round(hdrBefore.x + 16),
        );

        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await closeDisposableApp(ctx);
      }
    },
    90000,
  );
});
