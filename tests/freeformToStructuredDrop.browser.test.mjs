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
    fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-freeform-v2-fixture-'));
    const fixturePath = join(fixtureDirectory, 'browser.html');
    writeFileSync(
      fixturePath,
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    );
    vite = await startViteApp();
    browser = await launchChromiumSession(fixturePath, {
      chromiumBin: chromium,
      profilePrefix: 'folio-freeform-v2-chromium-',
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

function makeRect(id, name, x, y, width, height, fill, parentId) {
  return {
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
  };
}

function makeText(id, name, x, y, width, height, content, fontSize = 18, parentId) {
  return {
    id,
    type: 'text',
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
    text: content,
    style: {
      fill: '#0F172A',
      fontSize,
      fontFamily: 'Inter, sans-serif',
      fontWeight: 600,
      letterSpacing: 0,
      lineHeight: 1.2,
    },
  };
}

/** Creates a truly FREEFORM Frame (layout === undefined — NOT pre-configured as Stack/Grid!). */
function makeFreeformFrame(id, name, x, y, width, height, parentId) {
  return {
    id,
    type: 'frame',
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
    clipContent: true,
    style: {
      fill: '#F8FAFC',
      stroke: '#CBD5E1',
      strokeWidth: 1,
      radius: 12,
    },
  };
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
      components: patchData.components || [],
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
      row.scrollIntoView({ block: 'nearest' });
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

async function openLayoutAccordion(browser) {
  await browser.evaluate(`(() => {
    const trigger = document.querySelector('[data-accordion-id="layout-frame"] button.inspector-accordion-trigger');
    if (trigger && trigger.getAttribute('aria-expanded') !== 'true') {
      trigger.click();
    }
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

describe('Freeform-to-Structured V2 — Automatic Freeform Frame Inference & Recursive Frame Generation (Chromium E2E)', () => {
  it(
    '7A–7K: infers Stack Row, Stack Column, 2x2 Grid, 4x4 Grid (0 extra Frames), Hero recursive child Frames, Frame-in-Frame, irregular Freeform fallback, plain Group & ComponentInstance safety, live Inspector edits (Gap/Padding/Direction/Grid Columns), Undo/Redo, and reload persistence',
    async () => {
      const ctx = await startDisposableApp();
      const { browser, origin } = ctx;
      try {
        // --- BATCH 1: 7A (Row + Inspector Gap/Padding/Direction), 7B (Column), 7C (2x2 Grid), 7F (Irregular Freeform) ---
        const batch1Nodes = [
          // 7A: Freeform Frame + 3 horizontal items
          makeFreeformFrame('f-row', 'Row Frame', 40, 40, 500, 160),
          makeRect('r-1', 'Row Item 1', 60, 60, 100, 40, '#3B82F6'),
          makeRect('r-2', 'Row Item 2', 176, 60, 100, 40, '#10B981'),
          makeRect('r-3', 'Row Item 3', 292, 60, 100, 40, '#F59E0B'),

          // 7B: Freeform Frame + 3 vertical items
          makeFreeformFrame('f-col', 'Col Frame', 40, 240, 320, 240),
          makeRect('c-1', 'Col Item 1', 60, 260, 220, 40, '#6366F1'),
          makeRect('c-2', 'Col Item 2', 60, 316, 220, 40, '#8B5CF6'),
          makeRect('c-3', 'Col Item 3', 60, 372, 220, 40, '#EC4899'),

          // 7C: Freeform Frame + 2x2 Grid
          makeFreeformFrame('f-g2', 'Grid 2x2 Frame', 580, 40, 256, 212),
          makeRect('g2-1', 'G2 Card 1', 600, 60, 100, 80, '#0EA5E9'),
          makeRect('g2-2', 'G2 Card 2', 716, 60, 100, 80, '#14B8A6'),
          makeRect('g2-3', 'G2 Card 3', 600, 152, 100, 80, '#22C55E'),
          makeRect('g2-4', 'G2 Card 4', 716, 152, 100, 80, '#84CC16'),

          // 7F: Freeform Frame + Irregular scattered boxes
          makeFreeformFrame('f-irr', 'Irregular Frame', 580, 280, 420, 300),
          makeRect('ir-1', 'Scatter 1', 600, 300, 90, 40, '#F97316'),
          makeRect('ir-2', 'Scatter 2', 780, 410, 110, 50, '#EF4444'),
          makeRect('ir-3', 'Scatter 3', 650, 520, 80, 40, '#A855F7'),
        ];

        await seedMainProject(browser, { nodes: batch1Nodes, components: [] });
        await browser.navigate(origin);
        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && document.querySelectorAll(".layer-row").length >= 17',
          'Batch 1 hydrated with Freeform Frames',
        );

        // Confirm f-row genuinely starts as FREEFORM (badge FREE)
        await selectLayerRowsByIds(browser, ['f-row']);
        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="FREE"',
          'Row Frame starts as FREE before drop',
        );

        // 7A: Drop 3 horizontal items inside Freeform f-row -> Stack Row!
        await selectLayerRowsByIds(browser, ['r-1', 'r-2', 'r-3']);
        await dragLayerRowInsideTarget(browser, 'r-1', 'f-row');
        const after7A = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-row')?.layout?.direction === 'row',
          '7A: Freeform Row Frame auto-inferred as Stack Row',
        );
        const fRowOut = after7A.find((n) => n.id === 'f-row');
        expect(fRowOut.layout?.mode).toBe('flex');
        expect(fRowOut.layout?.gap).toBe(16);
        expect(fRowOut.layout?.padding).toEqual({ top: 20, right: 20, bottom: 20, left: 20 });

        // 7J: Inspector live edits on converted Stack Row (Gap, Padding, Direction + 1-step Undo)
        await selectLayerRowsByIds(browser, ['f-row']);
        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="STACK"',
          '7A: Inspector badge updated to STACK',
        );
        await openLayoutAccordion(browser);
        await waitForApp(
          browser,
          'Boolean(document.querySelector("input[aria-label=\\"Stack Gap\\"]")) && Boolean(document.querySelector("input[aria-label=\\"Uniform Padding\\"]"))',
          '7J: Stack Gap and Uniform Padding inputs mounted',
        );

        const r1Before = after7A.find((n) => n.id === 'r-1');
        const r2Before = after7A.find((n) => n.id === 'r-2');

        await setInspectorNumericInput(browser, 'Stack Gap', 32);
        const afterGap = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-row')?.layout?.gap === 32,
          '7J: Stack Gap=32 applied',
        );
        expect(Math.round(afterGap.find((n) => n.id === 'r-2').x - r2Before.x)).toBe(16);

        await setInspectorNumericInput(browser, 'Uniform Padding', 36);
        const afterPad = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-row')?.layout?.padding?.left === 36,
          '7J: Uniform Padding=36 applied',
        );
        expect(Math.round(afterPad.find((n) => n.id === 'r-1').x - r1Before.x)).toBe(16);
        expect(Math.round(afterPad.find((n) => n.id === 'r-1').y - r1Before.y)).toBe(16);

        // Switch Direction from Row -> Column in Inspector
        await browser.evaluate(`(() => {
          const btns = Array.from(document.querySelectorAll('[aria-label="Stack direction"] button'));
          const colBtn = btns.find((b) => (b.textContent || '').includes('Col') || (b.getAttribute('title') || '').toLowerCase().includes('vertical') || (b.getAttribute('title') || '').toLowerCase().includes('column'));
          if (!colBtn) throw new Error('Column direction button not found');
          colBtn.click();
        })()`);
        const afterDir = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-row')?.layout?.direction === 'column',
          '7J: Direction switched to Column',
        );
        expect(Math.round(afterDir.find((n) => n.id === 'r-2').x)).toBe(
          Math.round(afterDir.find((n) => n.id === 'r-1').x),
        );
        expect(afterDir.find((n) => n.id === 'r-2').y).toBeGreaterThan(
          afterDir.find((n) => n.id === 'r-1').y + 40,
        );

        // 1-step Undo reverts Direction back to Row!
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-row')?.layout?.direction === 'row',
          '7J: 1-step Undo reverted Direction to Row',
        );

        // 7B: Drop 3 vertical items inside Freeform f-col -> Stack Column!
        await selectLayerRowsByIds(browser, ['c-1', 'c-2', 'c-3']);
        await dragLayerRowInsideTarget(browser, 'c-1', 'f-col');
        const after7B = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-col')?.layout?.direction === 'column',
          '7B: Freeform Col Frame auto-inferred as Stack Column',
        );
        expect(after7B.find((n) => n.id === 'f-col')?.layout?.gap).toBe(16);

        // 7C: Drop 2x2 cards inside Freeform f-g2 -> Grid 2 Columns!
        await selectLayerRowsByIds(browser, ['g2-1', 'g2-2', 'g2-3', 'g2-4']);
        await dragLayerRowInsideTarget(browser, 'g2-1', 'f-g2');
        const after7C = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-g2')?.layout?.mode === 'grid',
          '7C: Freeform Grid 2x2 Frame auto-inferred as Grid 2 cols',
        );
        expect(after7C.find((n) => n.id === 'f-g2')?.layout?.gridColumns).toBe(2);
        expect(after7C.find((n) => n.id === 'f-g2')?.layout?.gridRows).toBe(2);
        expect(after7C.filter((n) => n.parentId === 'f-g2')).toHaveLength(4);
        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="GRID"',
          '7C: Inspector badge shows GRID',
        );

        // 7F: Drop 3 scattered irregular boxes inside Freeform f-irr -> STAYS Freeform!
        const countBefore7F = after7C.length;
        await selectLayerRowsByIds(browser, ['ir-1', 'ir-2', 'ir-3']);
        await dragLayerRowInsideTarget(browser, 'ir-1', 'f-irr');
        const after7F = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'ir-1')?.parentId === 'f-irr',
          '7F: Irregular boxes reparented into Irregular Frame',
        );
        expect(after7F.length).toBe(countBefore7F); // ZERO wrappers created!
        expect(after7F.find((n) => n.id === 'f-irr')?.layout).toBeUndefined();
        expect(after7F.find((n) => n.id === 'ir-1')?.x).toBe(600);
        expect(after7F.find((n) => n.id === 'ir-2')?.x).toBe(780);

        // --- BATCH 2: 7D (4x4 Grid + Inspector Grid Columns edit), 7E (Hero Recursive Frames + Undo/Redo), 7G (Frame-in-Frame), 7H (Group stays Group), 7I (ComponentInstance stays intact), 7K (Reload Persistence) ---
        const nowIso = new Date().toISOString();
        const components = [
          {
            id: 'comp-v2-card',
            name: 'Freeform Card Master',
            document: {
              id: 'comp-doc-v2',
              name: 'Freeform Card Master',
              width: 200,
              height: 64,
              background: '#FFFFFF',
              nodes: [
                makeRect('master-bg', 'Master BG', 0, 0, 200, 64, '#FFFFFF'),
                makeText('master-lbl', 'Master Label', 12, 16, 160, 24, 'Master Copy', 15),
              ],
            },
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        ];

        const grid4Cards = [];
        for (let r = 0; r < 4; r += 1) {
          for (let c = 0; c < 4; c += 1) {
            grid4Cards.push(
              makeRect(
                `g4-${r}-${c}`,
                `G4 ${r}-${c}`,
                60 + c * 96,
                60 + r * 72,
                80,
                60,
                '#38BDF8',
              ),
            );
          }
        }

        const batch2Nodes = [
          // 7D: Freeform Frame + 4x4 Grid (16 cards)
          makeFreeformFrame('f-g4', 'Grid 4x4 Frame', 40, 40, 408, 316),
          ...grid4Cards,

          // 7E: Freeform Frame + Mixed Hero (Title, Body, 2 Buttons left, Image right)
          makeFreeformFrame('f-hero', 'Hero Frame', 480, 40, 640, 280),
          makeText('h-title', 'Hero Title', 504, 64, 280, 36, 'Build Faster', 26),
          makeText('h-body', 'Hero Body', 504, 112, 280, 48, 'Auto-structure Freeform designs.', 15),
          makeRect('h-b1', 'Hero CTA 1', 504, 188, 132, 40, '#2563EB'),
          makeRect('h-b2', 'Hero CTA 2', 652, 188, 132, 40, '#E2E8F0'),
          makeRect('h-img', 'Hero Image', 816, 64, 280, 224, '#1E293B'),

          // 7G: Frame inside Frame (2 levels)
          makeFreeformFrame('f-outer', 'Outer Frame', 40, 400, 360, 220),
          makeText('f2-title', 'Nested Title', 60, 420, 260, 28, 'Two-Level Frame', 18),
          makeFreeformFrame('f-inner', 'Inner Frame', 60, 464, 288, 72),
          makeRect('f2-b1', 'Inner Btn 1', 76, 480, 120, 40, '#10B981', 'f-inner'),
          makeRect('f2-b2', 'Inner Btn 2', 212, 480, 120, 40, '#059669', 'f-inner'),

          // 7H & 7I: Plain Group (via Ctrl+G) + ComponentInstance dropped into Freeform Frame
          makeFreeformFrame('f-mix', 'Mix Frame', 480, 400, 360, 240),
          makeRect('pg-1', 'Plain G1', 500, 420, 92, 44, '#F59E0B'),
          makeRect('pg-2', 'Plain G2', 608, 420, 92, 44, '#D97706'),
          {
            id: 'inst-v2',
            type: 'component-instance',
            name: 'V2 Component Instance',
            componentId: 'comp-v2-card',
            x: 500,
            y: 480,
            width: 200,
            height: 64,
            rotation: 0,
            opacity: 1,
            visible: true,
            locked: false,
            onCanvas: true,
            overrides: { 'master-lbl': { text: 'Live Instance' } },
          },
        ];

        await seedMainProject(browser, { nodes: batch2Nodes, components });
        await browser.navigate(origin);
        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && document.querySelectorAll(".layer-row").length >= 30',
          'Batch 2 hydrated',
        );

        // 7D: Drop 16 cards (4x4) inside Freeform f-g4 -> Grid 4 cols, ZERO extra wrapper Frames!
        const countBefore7D = batch2Nodes.length;
        await selectLayerRowsByIds(browser, grid4Cards.map((c) => c.id));
        await dragLayerRowInsideTarget(browser, 'g4-0-0', 'f-g4');
        const after7D = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-g4')?.layout?.mode === 'grid',
          '7D: 4x4 Grid auto-inferred',
        );
        expect(after7D.length).toBe(countBefore7D); // STRICT: zero extra child Frames!
        expect(after7D.find((n) => n.id === 'f-g4')?.layout?.gridColumns).toBe(4);
        expect(after7D.find((n) => n.id === 'f-g4')?.layout?.gridRows).toBe(4);
        expect(after7D.filter((n) => n.parentId === 'f-g4')).toHaveLength(16);

        // 7J: Edit Grid Fixed Columns (4 -> 2) in Inspector and verify real canvas reflow!
        await selectLayerRowsByIds(browser, ['f-g4']);
        await openLayoutAccordion(browser);
        await waitForApp(
          browser,
          'Boolean(document.querySelector("input[aria-label=\\"Grid Fixed Columns\\"]"))',
          '7J: Grid Fixed Columns input mounted',
        );
        await setInspectorNumericInput(browser, 'Grid Fixed Columns', 2);
        const afterGridColsEdit = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-g4')?.layout?.gridColumns === 2,
          '7J: Grid Fixed Columns updated to 2',
        );
        const c00 = afterGridColsEdit.find((n) => n.id === 'g4-0-0');
        const c02 = afterGridColsEdit.find((n) => n.id === 'g4-0-2');
        // In 2-column grid, 3rd item (g4-0-2) wraps down to row 1 (y > c00.y)!
        expect(c02.y).toBeGreaterThan(c00.y + 50);

        // 7E: Drop Hero composition inside Freeform f-hero -> Recursive Stack Row -> Stack Column -> Button Row + standalone Image!
        await selectLayerRowsByIds(browser, ['h-title', 'h-body', 'h-b1', 'h-b2', 'h-img']);
        await dragLayerRowInsideTarget(browser, 'h-title', 'f-hero');
        const after7E = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-hero')?.layout?.direction === 'row',
          '7E: Hero auto-inferred as Stack Row with recursive child Frames',
        );
        expect(after7E.find((n) => n.id === 'h-img')?.parentId).toBe('f-hero');
        const heroDirect = after7E.filter((n) => n.parentId === 'f-hero');
        expect(heroDirect).toHaveLength(2);
        const heroLeftCol = heroDirect.find((n) => n.id !== 'h-img');
        expect(heroLeftCol.type).toBe('frame');
        expect(heroLeftCol.layout?.mode).toBe('flex');
        expect(heroLeftCol.layout?.direction).toBe('column');
        const btnRowId = after7E.find((n) => n.id === 'h-b1').parentId;
        expect(after7E.find((n) => n.id === 'h-b2').parentId).toBe(btnRowId);
        const btnRow = after7E.find((n) => n.id === btnRowId);
        expect(btnRow.type).toBe('frame');
        expect(btnRow.layout?.mode).toBe('flex');
        expect(btnRow.layout?.direction).toBe('row');
        expect(btnRow.layout?.gap).toBe(16);

        // 7K: 1-step Undo -> Redo on Hero recursive generation!
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-hero')?.layout === undefined,
          '7K: 1-step Undo reverted Hero Frame to Freeform',
        );
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-hero')?.layout?.direction === 'row',
          '7K: 1-step Redo restored Hero recursive Frames',
        );

        // 7G: Frame inside Frame (2 levels recursive)
        await selectLayerRowsByIds(browser, ['f2-title', 'f-inner']);
        await dragLayerRowInsideTarget(browser, 'f2-title', 'f-outer');
        const after7G = await waitForMainNodes(
          browser,
          (nodes) =>
            nodes.find((n) => n.id === 'f-outer')?.layout?.direction === 'column' &&
            nodes.find((n) => n.id === 'f-inner')?.layout?.direction === 'row',
          '7G: Frame-in-Frame recursively inferred on 2 levels',
        );
        expect(after7G.find((n) => n.id === 'f-inner')?.layout?.padding).toEqual({
          top: 16,
          right: 16,
          bottom: 16,
          left: 16,
        });

        // 7H & 7I: Plain Group (Ctrl+G) stays Group even when dropped with ComponentInstance into Freeform Frame!
        await selectLayerRowsByIds(browser, ['pg-1', 'pg-2']);
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        const afterGroup = await waitForMainNodes(
          browser,
          (nodes) => {
            const p1 = nodes.find((n) => n.id === 'pg-1');
            const p2 = nodes.find((n) => n.id === 'pg-2');
            return Boolean(p1?.parentId && p1.parentId === p2?.parentId);
          },
          '7H: Plain Group created via Ctrl+G',
        );
        const plainGrpId = afterGroup.find((n) => n.id === 'pg-1').parentId;
        expect(afterGroup.find((n) => n.id === plainGrpId)?.layout).toBeUndefined();

        await selectLayerRowsByIds(browser, [plainGrpId, 'inst-v2']);
        await dragLayerRowInsideTarget(browser, plainGrpId, 'f-mix');
        const afterMix = await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'f-mix')?.layout?.direction === 'column',
          '7H/7I: Mix Frame inferred as Stack Column',
        );
        // Group STAYS plain Group (NEVER turned into Flex/Grid!)
        expect(afterMix.find((n) => n.id === plainGrpId)?.type).toBe('group');
        expect(afterMix.find((n) => n.id === plainGrpId)?.layout).toBeUndefined();
        // ComponentInstance STAYS intact (NEVER unpacked!)
        const instOut = afterMix.find((n) => n.id === 'inst-v2');
        expect(instOut.type).toBe('component-instance');
        expect(instOut.componentId).toBe('comp-v2-card');
        expect(instOut.overrides).toEqual({ 'master-lbl': { text: 'Live Instance' } });
        expect(afterMix.some((n) => n.id.startsWith('master-'))).toBe(false);

        // 7K: Reload persistence verification
        await browser.navigate(origin);
        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          '7K: App reloaded from IndexedDB',
        );
        const reloadedNodes = await readMainNodes(browser);
        expect(reloadedNodes.find((n) => n.id === 'f-g4')?.layout?.mode).toBe('grid');
        expect(reloadedNodes.find((n) => n.id === 'f-g4')?.layout?.gridColumns).toBe(2);
        expect(reloadedNodes.find((n) => n.id === 'f-hero')?.layout?.direction).toBe('row');
        expect(reloadedNodes.find((n) => n.id === 'f-outer')?.layout?.direction).toBe('column');
        expect(reloadedNodes.find((n) => n.id === 'f-inner')?.layout?.direction).toBe('row');
        expect(reloadedNodes.find((n) => n.id === plainGrpId)?.layout).toBeUndefined();
        expect(reloadedNodes.find((n) => n.id === 'inst-v2')?.type).toBe('component-instance');

        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await closeDisposableApp(ctx);
      }
    },
    120000,
  );
});
