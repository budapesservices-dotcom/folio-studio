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
        // Vite server is still warming up.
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
    fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-surface3d-inspector-fixture-'));
    const fixturePath = join(fixtureDirectory, 'browser.html');
    writeFileSync(
      fixturePath,
      '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>',
    );
    vite = await startViteApp();
    browser = await launchChromiumSession(fixturePath, {
      chromiumBin: chromium,
      profilePrefix: 'folio-surface3d-inspector-chromium-',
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
    await waitForApp(
      browser,
      'document.querySelector(".component-buffer-save")?.classList.contains("component-save-saved")',
      'initial Component Canvas buffer autosave',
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

async function readNativeSurface3DState(browser) {
  return browser.evaluate(
    '(async()=>{const open=indexedDB.open("folio-studio");' +
      'const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);' +
      'open.onerror=()=>reject(open.error||new Error("IndexedDB open failed"));' +
      'open.onblocked=()=>reject(new Error("IndexedDB read blocked"));});' +
      'const tx=db.transaction("projects","readonly");const req=tx.objectStore("projects").getAll();let records=[];' +
      'req.onsuccess=()=>{records=req.result||[];};' +
      'await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("IDB read failed"));});' +
      'db.close();' +
      'const root=records.find((r)=>r&&r.metadata&&typeof r.metadata.id==="string"&&r.metadata.id!=="folio-component-canvas"&&!r.metadata.id.startsWith("folio-page-"))||null;' +
      'const buffer=records.find((r)=>r&&r.metadata?.id==="folio-component-canvas")||null;' +
      'const getNodes=(proj)=>{const page=proj?.pages?.find((p)=>p.id===proj.activePageId)||proj?.pages?.[0];return Array.isArray(page?.document?.nodes)?page.document.nodes:[];};' +
      'return {' +
      'mainNodes:getNodes(root).map((n)=>({id:n.id,name:n.name,type:n.type,surface3d:n.surface3d??null})),' +
      'componentBufferNodes:getNodes(buffer).map((n)=>({id:n.id,name:n.name,type:n.type,surface3d:n.surface3d??null})),' +
      'components:(root?.components||[]).map((c)=>({id:c.id,name:c.name,nodes:(c.document?.nodes||[]).map((n)=>({id:n.id,name:n.name,type:n.type,surface3d:n.surface3d??null}))}))' +
      '};})()',
  );
}

async function waitForNativeSurface3D(browser, predicate, description, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await readNativeSurface3DState(browser);
    if (predicate(last)) return last;
    await delay(80);
  }
  throw new Error(`Timed out waiting for IndexedDB (${description}). Last=${JSON.stringify(last)}`);
}

async function setRangeValue(browser, selector, value) {
  await browser.evaluate(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    if (!input) throw new Error('Range input not found: ' + ${JSON.stringify(selector)});
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    nativeSetter.call(input, ${JSON.stringify(String(value))});
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  })()`);
}

async function ensureModernEffectsOpen(browser) {
  await waitForApp(
    browser,
    'Boolean(document.querySelector("[data-accordion-id=\\"modern-effects\\"] .inspector-accordion-header"))',
    'modern-effects accordion header mounted',
  );
  await browser.evaluate(`(() => {
    const btn = document.querySelector('[data-accordion-id="modern-effects"] .inspector-accordion-header');
    if (btn && btn.getAttribute('aria-expanded') !== 'true') {
      btn.click();
    }
  })()`);
  await waitForApp(
    browser,
    'Boolean(document.querySelector("[data-testid=\\"surface3d-section\\"]"))',
    'Surface3DSection mounted inside modern-effects accordion',
  );
}

async function addQuickRectangle(browser) {
  await waitForApp(
    browser,
    'Array.from(document.querySelectorAll(".inspector-empty .quick-add button")).some((b)=>b.textContent.trim().includes("Rectangle"))',
    'Inspector quick-add Rectangle button mounted',
  );
  await browser.evaluate(`(() => {
    const btn = Array.from(document.querySelectorAll('.inspector-empty .quick-add button'))
      .find((b) => b.textContent.trim().includes('Rectangle'));
    if (!btn) throw new Error('Quick-add Rectangle button missing');
    btn.click();
  })()`);
  await waitForApp(
    browser,
    'Boolean(document.querySelector("[data-accordion-id=\\"modern-effects\\"]"))',
    'Rectangle selected and Inspector sections rendered',
  );
}

describe('3D Inspector Regression Restoration (Chromium E2E)', () => {
  it(
    'restores 3D Inspector controls, Live Preview rendering, Undo/Redo, IndexedDB reload persistence, and Page/Component scope isolation',
    async () => {
      const ctx = await startDisposableApp();
      const { browser, origin } = ctx;
      try {
        // 1. Add a Rectangle on Main Canvas and expand Effects & Masking (modern-effects)
        await addQuickRectangle(browser);
        await ensureModernEffectsOpen(browser);

        // Initially 3D is OFF and modern-effects badge is NOT ACTIVE
        const initialUi = await browser.evaluate(`(() => {
          const toggle = document.querySelector('[data-testid="surface3d-toggle"]');
          const badge = document.querySelector('[data-accordion-id="modern-effects"] .inspector-accordion-badge');
          return {
            hasSection: Boolean(document.querySelector('[data-testid="surface3d-section"]')),
            ariaChecked: toggle?.getAttribute('aria-checked'),
            badgeText: badge?.textContent?.trim() ?? null,
          };
        })()`);
        expect(initialUi.hasSection).toBe(true);
        expect(initialUi.ariaChecked).toBe('false');
        expect(initialUi.badgeText).toBeNull();

        // 2. Toggle 3D ON -> verify switch, ACTIVE badge, and all 3D control groups appear
        await browser.click('[data-testid="surface3d-toggle"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-toggle\\"]")?.getAttribute("aria-checked")==="true"',
          '3D toggle enabled',
        );
        const afterToggleOn = await browser.evaluate(`(() => ({
          badge: document.querySelector('[data-accordion-id="modern-effects"] .inspector-accordion-badge')?.textContent?.trim() ?? null,
          status: document.querySelector('.surface3d-status-badge')?.textContent?.trim() ?? null,
          hasLightDial: Boolean(document.querySelector('[data-testid="surface3d-light-dial"]')),
          hasTiltBlock: Boolean(document.querySelector('[data-testid="surface3d-tilt-block"]')),
          hasExtrusionBlock: Boolean(document.querySelector('[data-testid="surface3d-extrusion-block"]')),
          hasInteractiveBlock: Boolean(document.querySelector('[data-testid="surface3d-interactive-block"]')),
          hasReset: Boolean(document.querySelector('[data-testid="surface3d-reset"]')),
          presetCount: document.querySelectorAll('[data-testid^="surface3d-preset-"]').length,
        }))()`);
        expect(afterToggleOn.badge).toBe('ACTIVE');
        expect(afterToggleOn.status).toBe('Soft Clay');
        expect(afterToggleOn.hasLightDial).toBe(true);
        expect(afterToggleOn.hasTiltBlock).toBe(true);
        expect(afterToggleOn.hasExtrusionBlock).toBe(true);
        expect(afterToggleOn.hasInteractiveBlock).toBe(true);
        expect(afterToggleOn.hasReset).toBe(true);
        expect(afterToggleOn.presetCount).toBeGreaterThanOrEqual(8);

        // 3. Apply a 3D preset (Extruded Badge)
        await browser.click('[data-testid="surface3d-preset-extruded-badge"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-preset-extruded-badge\\"]")?.getAttribute("aria-pressed")==="true"',
          'Extruded Badge preset active',
        );

        // 4. Edit Lighting (dial + intensity), Bevel (style + depth), 3D Tilt (enable + persp + rotateX + rotateY),
        //    3D Extrusion (depth), and Interactive Hover Tilt (enable + Dynamic Glare)
        await browser.evaluate(`(() => {
          const dial = document.querySelector('[data-testid="surface3d-light-dial"]');
          if (!dial) throw new Error('Light direction dial missing');
          dial.focus();
          dial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        })()`);
        await setRangeValue(browser, 'input[aria-label="Light Intensity"]', 82);

        await browser.click('[data-testid="surface3d-bevel-pillow"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-bevel-pillow\\"]")?.getAttribute("aria-pressed")==="true"',
          'Pillow bevel style selected',
        );
        await setRangeValue(browser, 'input[aria-label="Bevel Depth"]', 8);

        // Enable Tilt if not already active and set Perspective, Rotate X, Rotate Y
        const tiltAlreadyOn = await browser.evaluate(
          'document.querySelector("[data-testid=\\"surface3d-tilt-toggle\\"]")?.getAttribute("aria-checked")==="true"',
        );
        if (!tiltAlreadyOn) {
          await browser.click('[data-testid="surface3d-tilt-toggle"]');
          await waitForApp(
            browser,
            'Boolean(document.querySelector("[data-testid=\\"surface3d-tilt-perspective\\"]"))',
            '3D Tilt sliders visible',
          );
        }
        await setRangeValue(browser, '[data-testid="surface3d-tilt-perspective"]', 1100);
        await setRangeValue(browser, '[data-testid="surface3d-tilt-rotate-x"]', 18);
        await setRangeValue(browser, '[data-testid="surface3d-tilt-rotate-y"]', -22);

        // Extrusion depth
        await waitForApp(
          browser,
          'Boolean(document.querySelector("[data-testid=\\"surface3d-extrusion-depth\\"]"))',
          '3D Extrusion depth slider visible',
        );
        await setRangeValue(browser, '[data-testid="surface3d-extrusion-depth"]', 16);

        // Interactive Hover Tilt + Dynamic Glare
        await browser.click('[data-testid="surface3d-interactive-toggle"]');
        await waitForApp(
          browser,
          'Boolean(document.querySelector("[data-testid=\\"surface3d-interactive-glare-toggle\\"]"))',
          'Interactive Hover Tilt controls expanded',
        );
        const glareInitiallyOn = await browser.evaluate(
          'document.querySelector("[data-testid=\\"surface3d-interactive-glare-toggle\\"]")?.getAttribute("aria-pressed")==="true"',
        );
        if (!glareInitiallyOn) {
          await browser.click('[data-testid="surface3d-interactive-glare-toggle"]');
        }
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-interactive-glare-toggle\\"]")?.getAttribute("aria-pressed")==="true"',
          'Dynamic Glare enabled',
        );

        // 5. Verify changes persisted into native IndexedDB project document
        const savedBeforePreview = await waitForNativeSurface3D(
          browser,
          (state) => {
            const rect = state.mainNodes.find((n) => n.name === 'Rectangle');
            return Boolean(
              rect &&
                rect.surface3d?.enabled === true &&
                rect.surface3d?.lighting?.intensity === 82 &&
                rect.surface3d?.bevel?.style === 'pillow' &&
                rect.surface3d?.bevel?.depth === 8 &&
                rect.surface3d?.tilt?.enabled === true &&
                rect.surface3d?.tilt?.perspective === 1100 &&
                rect.surface3d?.tilt?.rotateX === 18 &&
                rect.surface3d?.tilt?.rotateY === -22 &&
                rect.surface3d?.extrusion?.enabled === true &&
                rect.surface3d?.extrusion?.depth === 16 &&
                rect.surface3d?.interactive?.enabled === true &&
                rect.surface3d?.interactive?.glare === true,
            );
          },
          'Main page Rectangle surface3d edits persisted to IndexedDB',
        );
        const mainNodeId = savedBeforePreview.mainNodes.find((n) => n.name === 'Rectangle')?.id;
        expect(mainNodeId).toBeTruthy();
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-node-id="${mainNodeId}"] .canvas-node')?.getAttribute('transform')?.includes('matrix('))`,
          'Main Canvas applies the shared 3D tilt projection to the selected artwork',
        );

        // 6. Verify visible 3D rendering in Live Preview (HTML/CSS + 3D transform + box-shadow + interactive tilt)
        await browser.evaluate(`(() => {
          const btn = document.querySelector('button[aria-label="Open Code & Preview Studio"]');
          if (!btn) throw new Error('Open Code & Preview Studio button missing');
          btn.click();
        })()`);
        await waitForApp(
          browser,
          'Boolean(document.querySelector(".code-studio-header"))',
          'Code & Preview Studio opened',
        );
        await browser.evaluate(`(() => {
          const btn = Array.from(document.querySelectorAll('.code-studio-header button'))
            .find((b) => b.textContent.trim() === 'Split' || b.textContent.trim() === 'Preview');
          if (btn) btn.click();
        })()`);
        await waitForApp(
          browser,
          'Boolean(document.querySelector("iframe[srcdoc]")?.getAttribute("srcdoc")?.includes("perspective(1100px)"))',
          'Live Preview iframe renders 3D perspective transform and 3D styles',
        );
        const previewCheck = await browser.evaluate(`(() => {
          const iframe = document.querySelector('iframe[srcdoc]');
          const doc = iframe?.getAttribute('srcdoc') ?? '';
          return {
            hasPerspective: doc.includes('perspective(1100px)'),
            hasRotateX: doc.includes('rotateX(calc(18deg + var(--f3d-rx, 0deg)))'),
            hasRotateY: doc.includes('rotateY(calc(-22deg + var(--f3d-ry, 0deg)))'),
            hasBoxShadow: doc.includes('box-shadow:'),
            hasInteractiveTiltAttr: doc.includes('data-folio-tilt3d="1"'),
            hasInteractiveGlareAttr: doc.includes('data-folio-tilt3d-glare='),
          };
        })()`);
        expect(previewCheck).toEqual({
          hasPerspective: true,
          hasRotateX: true,
          hasRotateY: true,
          hasBoxShadow: true,
          hasInteractiveTiltAttr: true,
          hasInteractiveGlareAttr: true,
        });

        // Close Code & Preview Studio cleanly
        await browser.evaluate(`(() => {
          const btn = document.querySelector('button[aria-label="Close Code & Preview Studio"]') ||
            document.querySelector('[data-window-id="code-studio"] .window-control-close');
          if (btn) btn.click();
          else document.querySelector('button[aria-label="Open Code & Preview Studio"]')?.click();
        })()`);
        await waitForApp(
          browser,
          'document.querySelector(".code-studio-header")===null',
          'Code & Preview Studio closed',
        );

        // 7. Verify Undo & Redo on 3D edits (Interactive Hover Tilt toggle)
        await browser.evaluate(`(() => {
          // Focus canvas body so global Undo/Redo shortcut routes cleanly
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-interactive-toggle\\"]")?.getAttribute("aria-checked")==="false"',
          'Undo reverted Interactive Hover Tilt toggle',
        );

        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-interactive-toggle\\"]")?.getAttribute("aria-checked")==="true" && document.querySelector("[data-testid=\\"surface3d-interactive-glare-toggle\\"]")?.getAttribute("aria-pressed")==="true"',
          'Redo restored Interactive Hover Tilt toggle and Dynamic Glare',
        );

        // 8. Verify 3D toggle OFF clears ACTIVE badge without wiping config, and toggle ON restores it
        await browser.click('[data-testid="surface3d-toggle"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-toggle\\"]")?.getAttribute("aria-checked")==="false" && document.querySelector("[data-accordion-id=\\"modern-effects\\"] .inspector-accordion-badge")===null',
          '3D toggle OFF cleared ACTIVE badge',
        );
        await browser.click('[data-testid="surface3d-toggle"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-toggle\\"]")?.getAttribute("aria-checked")==="true" && document.querySelector("[data-accordion-id=\\"modern-effects\\"] .inspector-accordion-badge")?.textContent?.trim()==="ACTIVE"',
          '3D toggle back ON restored ACTIVE badge',
        );

        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("data-test-save-status")==="saved"',
          'Main Canvas autosaved before reload',
        );

        // 9. Reload browser and verify 3D settings persist across full reload
        await browser.navigate(origin);
        await waitForApp(
          browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          'App re-hydrated after reload',
        );
        // Select the persisted Rectangle layer from the Layers panel
        await waitForApp(
          browser,
          'Array.from(document.querySelectorAll(".layer-row, .layer-item")).some((el)=>el.textContent?.includes("Rectangle"))',
          'Persisted Rectangle layer visible in Layers panel after reload',
        );
        await browser.evaluate(`(() => {
          const row = Array.from(document.querySelectorAll('.layer-row, .layer-item'))
            .find((el) => el.textContent?.includes('Rectangle'));
          if (!row) throw new Error('Persisted Rectangle layer row not found after reload');
          row.click();
        })()`);
        await ensureModernEffectsOpen(browser);

        const reloadedUi = await browser.evaluate(`(() => ({
          enabled: document.querySelector('[data-testid="surface3d-toggle"]')?.getAttribute('aria-checked'),
          badge: document.querySelector('[data-accordion-id="modern-effects"] .inspector-accordion-badge')?.textContent?.trim() ?? null,
          perspective: document.querySelector('[data-testid="surface3d-tilt-perspective"]')?.value ?? null,
          rotateX: document.querySelector('[data-testid="surface3d-tilt-rotate-x"]')?.value ?? null,
          rotateY: document.querySelector('[data-testid="surface3d-tilt-rotate-y"]')?.value ?? null,
          extrusionDepth: document.querySelector('[data-testid="surface3d-extrusion-depth"]')?.value ?? null,
          glarePressed: document.querySelector('[data-testid="surface3d-interactive-glare-toggle"]')?.getAttribute('aria-pressed') ?? null,
        }))()`);
        expect(reloadedUi).toEqual({
          enabled: 'true',
          badge: 'ACTIVE',
          perspective: '1100',
          rotateX: '18',
          rotateY: '-22',
          extrusionDepth: '16',
          glarePressed: 'true',
        });

        // 10. Scope isolation: Create a Component Master and apply a DIFFERENT 3D preset inside Component Canvas
        const isCompRackOpen = await browser.evaluate(
          'document.querySelector(".component-rack-panel")?.classList.contains("is-open")===true',
        );
        if (!isCompRackOpen) {
          await browser.click('button.component-rack-header-toggle');
          await waitForApp(
            browser,
            'document.querySelector(".component-rack-panel")?.classList.contains("is-open")===true',
            'Component Rack opened',
          );
        }
        await browser.evaluate(`(() => {
          const btn = document.querySelector('button[title="Create a new master component"]');
          if (!btn) throw new Error('Create master component button missing');
          btn.click();
        })()`);
        await waitForApp(
          browser,
          'document.querySelector("[data-window-id=\\"component-canvas\\"]")!==null',
          'Component Canvas opened for new master',
        );

        await addQuickRectangle(browser);
        await ensureModernEffectsOpen(browser);
        await browser.click('[data-testid="surface3d-toggle"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-toggle\\"]")?.getAttribute("aria-checked")==="true"',
          'Component Canvas 3D enabled',
        );
        await browser.click('[data-testid="surface3d-preset-soft-clay"]');
        await waitForApp(
          browser,
          'document.querySelector("[data-testid=\\"surface3d-preset-soft-clay\\"]")?.getAttribute("aria-pressed")==="true"',
          'Component Canvas soft-clay preset applied',
        );
        const componentTiltAlreadyOn = await browser.evaluate(
          'document.querySelector("[data-testid=\\"surface3d-tilt-toggle\\"]")?.getAttribute("aria-checked")==="true"',
        );
        if (!componentTiltAlreadyOn) {
          await browser.click('[data-testid="surface3d-tilt-toggle"]');
          await waitForApp(
            browser,
            'Boolean(document.querySelector("[data-testid=\\"surface3d-tilt-rotate-x\\"]"))',
            'Component Canvas 3D Tilt controls visible',
          );
        }
        await setRangeValue(browser, '[data-testid="surface3d-tilt-rotate-x"]', 16);
        await setRangeValue(browser, '[data-testid="surface3d-tilt-rotate-y"]', -14);
        await waitForApp(
          browser,
          'Boolean(document.querySelector("[data-window-id=\\"component-canvas\\"] .canvas-node[transform]")?.getAttribute("transform")?.includes("matrix("))',
          'Component Canvas applies the shared 3D tilt projection to the selected artwork',
        );
        await waitForApp(
          browser,
          'document.querySelector(".component-buffer-save")?.classList.contains("component-save-saved")===true',
          'Component Canvas buffer autosaved',
        );

        const isolatedState = await waitForNativeSurface3D(
          browser,
          (state) =>
            state.mainNodes.some((n) => n.id === mainNodeId) &&
            state.componentBufferNodes.length === 1 &&
            state.componentBufferNodes[0].surface3d?.enabled === true &&
            state.componentBufferNodes[0].surface3d?.preset === 'custom' &&
            state.componentBufferNodes[0].surface3d?.tilt?.enabled === true &&
            state.componentBufferNodes[0].surface3d?.tilt?.rotateX === 16 &&
            state.componentBufferNodes[0].surface3d?.tilt?.rotateY === -14,
          'Page and Component 3D scopes persisted independently',
        );

        // Main Page node MUST remain strictly isolated with its original custom 3D settings
        const mainNode = isolatedState.mainNodes.find((n) => n.id === mainNodeId);
        const compNode = isolatedState.componentBufferNodes[0];
        expect(mainNode).toBeTruthy();
        expect(mainNode.id).toBe(mainNodeId);
        expect(mainNode.surface3d?.enabled).toBe(true);
        expect(mainNode.surface3d?.tilt?.rotateX).toBe(18);
        expect(mainNode.surface3d?.tilt?.rotateY).toBe(-22);
        expect(mainNode.surface3d?.extrusion?.depth).toBe(16);
        expect(mainNode.surface3d?.bevel?.style).toBe('pillow');

        // Component buffer node retains its own preset-derived custom 3D settings after Tilt edits
        expect(compNode.id).not.toBe(mainNode.id);
        expect(compNode.surface3d?.enabled).toBe(true);
        expect(compNode.surface3d?.preset).toBe('custom');
        expect(compNode.surface3d?.tilt?.enabled).toBe(true);
        expect(compNode.surface3d?.tilt?.rotateX).toBe(16);
        expect(compNode.surface3d?.tilt?.rotateY).toBe(-14);
        expect(compNode.surface3d?.extrusion?.enabled).not.toBe(true);

        // 11. Zero runtime / console errors throughout the entire flow
        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await closeDisposableApp(ctx);
      }
    },
    120000,
  );
});
