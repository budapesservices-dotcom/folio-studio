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
    fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-structured-group-fixture-'));
    const fixturePath = join(fixtureDirectory, 'browser.html');
    writeFileSync(
      fixturePath,
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    );
    vite = await startViteApp();
    browser = await launchChromiumSession(fixturePath, {
      chromiumBin: chromium,
      profilePrefix: 'folio-structured-group-chromium-',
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

function buildSeedNodes() {
  const rect = (id, name, x, y, width, height, fill) => ({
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

  return [
    // Case 1: Horizontal Flex pair
    rect('e2e-h-1', 'Btn Left', 40, 40, 120, 40, '#3B82F6'),
    rect('e2e-h-2', 'Btn Right', 176, 40, 120, 40, '#10B981'),

    // Case 2: Nested Flex card (Title + Body + 2 side-by-side actions)
    text('e2e-n-title', 'Card Title', 40, 140, 260, 28, 'Upgrade Plan', 20),
    text('e2e-n-body', 'Card Body', 40, 184, 260, 36, 'Unlock all features now', 14),
    rect('e2e-n-act1', 'Card Cancel', 40, 236, 120, 40, '#E2E8F0'),
    rect('e2e-n-act2', 'Card Confirm', 176, 236, 120, 40, '#6366F1'),

    // Case 3: Overlay composition (Headline on top of Hero Photo)
    rect('e2e-ov-bg', 'Hero Photo', 420, 40, 300, 180, '#1E293B'),
    text('e2e-ov-head', 'Hero Headline', 448, 136, 220, 32, 'New Collection', 22),

    // Case 4: Ambiguous diagonal Freeform pair (with 560x100 unconfigured text box)
    text('e2e-ff-1', 'Diag Alpha', 420, 280, 560, 100, 'Loose Note', 16),
    rect('e2e-ff-2', 'Diag Beta', 1020, 440, 110, 56, '#F59E0B'),
  ];
}

async function seedMainPageNodes(browser, nodes) {
  await browser.evaluate(`(async () => {
    const seededNodes = ${JSON.stringify(nodes)};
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
      pages: root.pages.map((p) =>
        p.id === root.activePageId
          ? { ...p, document: { ...p.document, nodes: seededNodes } }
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

describe('Freeform-to-Structured Group UI Flow (Chromium E2E)', () => {
  it(
    'groups Horizontal Flex, Nested Flex, Overlay, and Ambiguous Freeform via real UI paths (Ctrl+G, Edit Menu, Layer Context Menu) with idempotency, 0px jump, and 1-step Undo/Redo',
    async () => {
      const ctx = await startDisposableApp();
      const { browser, origin } = ctx;
      try {
        const seedNodes = buildSeedNodes();
        await seedMainPageNodes(browser, seedNodes);
        await browser.navigate(origin);
        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          'App re-hydrated with seeded Freeform canvas',
        );
        await waitForApp(
          browser,
          'document.querySelectorAll(".layer-row").length >= 10',
          'All 10 seeded layers rendered in Layers panel',
        );

        // --- CASE 1: Horizontal Flex via Keyboard Shortcut (Ctrl+G) ---
        await selectLayerRowsByIds(browser, ['e2e-h-1', 'e2e-h-2']);
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);

        await waitForApp(
          browser,
          'document.querySelector("[data-accordion-id=\\"layout-frame\\"] .inspector-accordion-badge")?.textContent?.trim()==="STACK"',
          'Inspector shows STACK layout badge for Horizontal Flex Group',
        );

        const afterCase1 = await waitForMainNodes(
          browser,
          (nodes) => {
            const b1 = nodes.find((n) => n.id === 'e2e-h-1');
            const b2 = nodes.find((n) => n.id === 'e2e-h-2');
            return Boolean(b1?.parentId && b1.parentId === b2?.parentId);
          },
          'Horizontal Flex Group persisted in IndexedDB',
        );
        const hGroupId = afterCase1.find((n) => n.id === 'e2e-h-1').parentId;
        const hGroup = afterCase1.find((n) => n.id === hGroupId);
        expect(hGroup.type).toBe('group');
        expect(hGroup.layout?.mode).toBe('flex');
        expect(hGroup.layout?.direction).toBe('row');
        expect(hGroup.layout?.gap).toBe(16);
        expect(hGroup.layout?.structuredOrigin).toBe('flex');
        expect(afterCase1.find((n) => n.id === 'e2e-h-1').x).toBe(40);
        expect(afterCase1.find((n) => n.id === 'e2e-h-2').x).toBe(176);

        // Repeat Ctrl+G on the selected Horizontal Flex Group -> idempotent (zero duplicate wrapper!)
        const countAfterCase1 = afterCase1.length;
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await delay(250);
        const afterRepeatCase1 = await readMainNodes(browser);
        expect(afterRepeatCase1.length).toBe(countAfterCase1);

        // 1-step Undo restores ungrouped state, 1-step Redo restores the exact Flex Group
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => !nodes.find((n) => n.id === 'e2e-h-1')?.parentId,
          '1-step Undo ungrouped Horizontal Flex Group',
        );
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForMainNodes(
          browser,
          (nodes) => nodes.find((n) => n.id === 'e2e-h-1')?.parentId === hGroupId,
          '1-step Redo restored Horizontal Flex Group',
        );

        // --- CASE 2: Nested Flex via Global Toolbar Menu (Edit -> Group Layers) ---
        await selectLayerRowsByIds(browser, [
          'e2e-n-title',
          'e2e-n-body',
          'e2e-n-act1',
          'e2e-n-act2',
        ]);
        await browser.evaluate(`(() => {
          const editBtn = Array.from(document.querySelectorAll('button.global-menu-item.menu-trigger'))
            .find((b) => b.textContent?.trim() === 'Edit');
          if (!editBtn) throw new Error('Global Edit menu trigger missing');
          editBtn.click();
        })()`);
        await waitForApp(
          browser,
          'Array.from(document.querySelectorAll(".global-menu-dropdown button[role=\\"menuitem\\"]")).some((b)=>b.textContent?.includes("Group Layers"))',
          'Edit menu Group Layers item visible',
        );
        await browser.evaluate(`(() => {
          const groupBtn = Array.from(document.querySelectorAll('.global-menu-dropdown button[role="menuitem"]'))
            .find((b) => b.textContent?.includes('Group Layers'));
          if (!groupBtn) throw new Error('Group Layers menu item missing');
          groupBtn.click();
        })()`);

        const afterCase2 = await waitForMainNodes(
          browser,
          (nodes) => {
            const t = nodes.find((n) => n.id === 'e2e-n-title');
            const a1 = nodes.find((n) => n.id === 'e2e-n-act1');
            const a2 = nodes.find((n) => n.id === 'e2e-n-act2');
            return Boolean(t?.parentId && a1?.parentId && a1.parentId === a2?.parentId && a1.parentId !== t.parentId);
          },
          'Nested Flex hierarchy persisted in IndexedDB',
        );
        const outerCardGroup = afterCase2.find(
          (n) => n.id === afterCase2.find((x) => x.id === 'e2e-n-title').parentId,
        );
        const innerBtnRow = afterCase2.find(
          (n) => n.id === afterCase2.find((x) => x.id === 'e2e-n-act1').parentId,
        );
        expect(outerCardGroup.type).toBe('group');
        expect(outerCardGroup.layout?.mode).toBe('flex');
        expect(outerCardGroup.layout?.direction).toBe('column');
        expect(innerBtnRow.type).toBe('group');
        expect(innerBtnRow.parentId).toBe(outerCardGroup.id);
        expect(innerBtnRow.layout?.mode).toBe('flex');
        expect(innerBtnRow.layout?.direction).toBe('row');
        expect(afterCase2.find((n) => n.id === 'e2e-n-act1').x).toBe(40);
        expect(afterCase2.find((n) => n.id === 'e2e-n-act2').x).toBe(176);

        // --- CASE 3: Overlay via Layer Context Menu (Right-click -> Group) ---
        await selectLayerRowsByIds(browser, ['e2e-ov-bg', 'e2e-ov-head']);
        await browser.evaluate(`(() => {
          const row = Array.from(document.querySelectorAll('.layer-row')).find((r) =>
            (r.getAttribute('title') || '').includes('(e2e-ov-head)'),
          );
          if (!row) throw new Error('Hero Headline layer row missing');
          const rect = row.getBoundingClientRect();
          row.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: Math.round(rect.left + 40),
              clientY: Math.round(rect.top + 10),
            }),
          );
        })()`);
        await waitForApp(
          browser,
          'Array.from(document.querySelectorAll(".studio-context-menu-item")).some((b)=>b.querySelector(".studio-context-menu-label")?.textContent?.trim()==="Group")',
          'Layer context menu Group item visible',
        );
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.studio-context-menu-item'))
            .find((b) => b.querySelector('.studio-context-menu-label')?.textContent?.trim() === 'Group');
          if (!btn) throw new Error('Context menu Group item missing');
          btn.click();
        })()`);

        const afterCase3 = await waitForMainNodes(
          browser,
          (nodes) => {
            const bg = nodes.find((n) => n.id === 'e2e-ov-bg');
            const head = nodes.find((n) => n.id === 'e2e-ov-head');
            return Boolean(bg?.parentId && bg.parentId === head?.parentId);
          },
          'Overlay Group persisted in IndexedDB',
        );
        const ovGroupId = afterCase3.find((n) => n.id === 'e2e-ov-bg').parentId;
        const ovGroup = afterCase3.find((n) => n.id === ovGroupId);
        expect(ovGroup.type).toBe('group');
        expect(ovGroup.layout?.mode).toBe('none');
        expect(ovGroup.layout?.structuredOrigin).toBe('overlay');
        // Z-order preserved: Hero Photo remains painted before Hero Headline
        expect(afterCase3.findIndex((n) => n.id === 'e2e-ov-bg')).toBeLessThan(
          afterCase3.findIndex((n) => n.id === 'e2e-ov-head'),
        );
        expect(afterCase3.find((n) => n.id === 'e2e-ov-head').x).toBe(448);
        expect(afterCase3.find((n) => n.id === 'e2e-ov-head').y).toBe(136);

        // Repeat Ctrl+G on Overlay Group -> ZERO duplicate wrapper!
        const countAfterCase3 = afterCase3.length;
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await delay(250);
        expect((await readMainNodes(browser)).length).toBe(countAfterCase3);

        // --- CASE 4: Ambiguous Freeform Fallback via Keyboard Shortcut (Ctrl+G) ---
        await selectLayerRowsByIds(browser, ['e2e-ff-1', 'e2e-ff-2']);
        await browser.evaluate(`(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);

        const afterCase4 = await waitForMainNodes(
          browser,
          (nodes) => {
            const a = nodes.find((n) => n.id === 'e2e-ff-1');
            const b = nodes.find((n) => n.id === 'e2e-ff-2');
            return Boolean(a?.parentId && a.parentId === b?.parentId);
          },
          'Ambiguous Freeform Group persisted in IndexedDB',
        );
        const ffGroupId = afterCase4.find((n) => n.id === 'e2e-ff-1').parentId;
        const ffGroup = afterCase4.find((n) => n.id === ffGroupId);
        const ffText = afterCase4.find((n) => n.id === 'e2e-ff-1');
        expect(ffGroup.type).toBe('group');
        expect(ffGroup.layout?.mode).toBe('none');
        expect(ffGroup.layout?.structuredOrigin).toBe('freeform');
        // Exact Freeform fallback bounds consistency (560x100 text NOT shrunk, wrapper spans 420..1130 = 710px)
        expect(ffText.width).toBe(560);
        expect(ffText.height).toBe(100);
        expect(ffGroup.x).toBe(420);
        expect(ffGroup.y).toBe(280);
        expect(ffGroup.width).toBe(710);
        expect(ffGroup.height).toBe(216);

        // Repeat Ctrl+G on Freeform Group -> ZERO duplicate wrapper!
        const countAfterCase4 = afterCase4.length;
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await delay(250);
        expect((await readMainNodes(browser)).length).toBe(countAfterCase4);

        // Zero console/page errors across all 4 UI Group workflows
        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await closeDisposableApp(ctx);
      }
    },
    120000,
  );
});
