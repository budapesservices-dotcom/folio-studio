import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
  createComponentSlot,
  createComponentVariantAxis,
} from '../src/core/document/components';
import {
  createFrameNode,
  createInitialProject,
  createLineNode,
  createPolygonNode,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../src/core/transform';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import { buildLivePreviewHtml } from '../src/engines/codegen';
import {
  findChromium,
  launchChromiumHtml,
  launchChromiumSession,
} from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

async function startSharedViteServer() {
  const server = await createViteServer({
    configFile: resolve(process.cwd(), 'vite.config.ts'),
    mode: 'test',
    logLevel: 'silent',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, open: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Failed to bind Vite test server');
  }
  const url = `http://127.0.0.1:${address.port}/folio-studio/`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const res = await fetch(url);
        if (res.ok) {
          ready = true;
          break;
        }
      } catch {
        // Vite still booting
      }
      await delay(50);
    }
    if (!ready) throw new Error('Shared Vite test server did not become ready.');
    return { url, close: () => server.close() };
  } catch (error) {
    await server.close();
    throw error;
  }
}

async function launchChromium(url) {
  return launchChromiumSession(url, {
    chromiumBin: chromium,
    profilePrefix: 'folio-merge-readiness-profile-',
    matchUrlPrefix: url,
    waitForComplete: true,
    commandTimeoutMs: 30000,
    initialViewport: { width: 1440, height: 900 },
  });
}

async function waitForStudioHydrated(browser, requiredSelector = '.app-shell', timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastTransientError = null;
  while (Date.now() < deadline) {
    try {
      const ready = await browser.evalJs(`
        return Boolean(
          document.querySelector(${JSON.stringify(requiredSelector)}) &&
          !document.querySelector('.project-hydration-overlay') &&
          !document.querySelector('.app-shell.is-hydrating')
        );
      `);
      if (ready) return;
    } catch (error) {
      const message = String(error);
      if (
        /Execution context was destroyed|Inspected target navigated or closed|Cannot find context with specified id|No frame with given id/i.test(
          message,
        )
      ) {
        lastTransientError = message;
      } else {
        throw error;
      }
    }
    await delay(60);
  }
  throw new Error(
    `App shell (${requiredSelector}) did not finish hydrating within ${timeoutMs}ms` +
      (lastTransientError ? `; last transient navigation error: ${lastTransientError}` : ''),
  );
}

describe('Folio Merge Readiness browser QA regressions (WEB-01..WEB-14 + SVG)', () => {
  let sharedServer = null;

  beforeAll(async () => {
    expect(chromium, 'Chromium binary is required to run browser acceptance tests').toBeTruthy();
    sharedServer = await startSharedViteServer();
  }, 30000);

  afterAll(async () => {
    if (sharedServer) {
      await sharedServer.close();
      sharedServer = null;
    }
  });

  it(
    'verifies stacking, menus, tool rack, SVG typography, component workflow, thumbnails, masks, and zero console errors',
    async () => {
      expect(chromium, 'Chromium binary is required to run browser acceptance tests').toBeTruthy();
      expect(sharedServer, 'Shared Vite server must be running').toBeTruthy();

      const browser = await launchChromium(sharedServer.url);

      try {
        // Wait for initial app hydration (resilient to Vite optimizeDeps context resets)
        await waitForStudioHydrated(browser, '.app-shell');

        // 1. Preact SVG Typography & Multiline Text + WEB-05 dark surround + WEB-08 no canvas-hint + WEB-06 grouped right toolbar
        const baseline = await browser.evalJs(`
          const heroText = Array.from(document.querySelectorAll('.canvas-stage svg text'))
            .find((el) => el.textContent && el.textContent.includes('Ideas become'));
          const heroStyle = heroText ? getComputedStyle(heroText) : null;
          const heroTspans = heroText ? Array.from(heroText.querySelectorAll('tspan')).map((t) => t.textContent) : [];

          const canvasWorkspace = document.querySelector('.canvas-workspace');
          const canvasBg = canvasWorkspace ? getComputedStyle(canvasWorkspace).backgroundColor : '';

          const hints = document.querySelectorAll('.canvas-hint').length;

          // WEB-02: All 6 top-bar menus (File, Edit, View, Tools, Option, Help) active & aligned
          const menuButtons = Array.from(document.querySelectorAll('.global-menu-item.menu-trigger'));
          const menuLabels = menuButtons.map((b) => b.textContent?.trim());
          const menuRects = menuButtons.map((b) => {
            const r = b.getBoundingClientRect();
            return { top: r.top, height: r.height };
          });
          const disabledPlaceholders = Array.from(document.querySelectorAll('.global-menu-item.is-disabled'))
            .map((el) => ({ text: el.textContent?.trim(), ariaDisabled: el.getAttribute('aria-disabled') }));

          // WEB-06: Right-side panel toggle groups
          const panelGroups = Array.from(document.querySelectorAll('.global-panel-toggles .global-panel-group'))
            .map((g) => g.getAttribute('aria-label'));
          const panelDividers = document.querySelectorAll('.global-panel-toggles .global-panel-group-divider').length;

          return {
            heroFontSize: heroStyle?.fontSize,
            heroFontWeight: heroStyle?.fontWeight,
            heroTspans,
            canvasBg,
            hints,
            menuLabels,
            menuRects,
            disabledPlaceholders,
            panelGroups,
            panelDividers,
          };
        `);

        expect(baseline.heroFontSize).toBe('92px');
        expect(baseline.heroFontWeight).toBe('700');
        expect(baseline.heroTspans).toEqual(['Ideas become', 'interfaces.']);
        expect(baseline.canvasBg).not.toBe('rgb(255, 255, 255)');
        expect(baseline.hints).toBe(0);
        expect(baseline.menuLabels).toEqual(['File', 'Edit', 'View', 'Tools', 'Option', 'Help']);
        for (const rect of baseline.menuRects) {
          expect(Math.abs(rect.top - baseline.menuRects[0].top)).toBeLessThanOrEqual(1);
          expect(Math.abs(rect.height - baseline.menuRects[0].height)).toBeLessThanOrEqual(1);
        }
        expect(baseline.disabledPlaceholders).toEqual([]);
        expect(baseline.panelGroups).toEqual(['Racks', 'Side panels', 'Workspace windows', 'Utilities']);
        expect(baseline.panelDividers).toBe(3);

        // 2. WEB-02 Menu open, above-tool-rail stacking, & Escape / outside-click dismissal
        const menuDismissal = await browser.evalJs(`
          const fileBtn = Array.from(document.querySelectorAll('.global-menu-item.menu-trigger')).find((b) => b.textContent?.trim() === 'File');
          fileBtn.click();
          await new Promise((r) => setTimeout(r, 40));
          const exportItem = Array.from(document.querySelectorAll('.global-menu-dropdown [role="menuitem"]')).find((b) => b.textContent?.trim().startsWith('Export Project'));
          const exportRect = exportItem?.getBoundingClientRect();
          const exportLeftHit = exportRect
            ? document.elementFromPoint(exportRect.left + 8, exportRect.top + exportRect.height / 2)
            : null;
          const fileDropdownAboveToolRail = Boolean(exportItem && exportLeftHit && exportItem.contains(exportLeftHit));
          const toolbarZOpen = Number(getComputedStyle(document.querySelector('.global-toolbar-slot')).zIndex);
          const toolRailZ = Number(getComputedStyle(document.querySelector('.tool-rail')).zIndex);

          const viewBtn = Array.from(document.querySelectorAll('.global-menu-item.menu-trigger')).find((b) => b.textContent?.trim() === 'View');
          viewBtn.click();
          await new Promise((r) => setTimeout(r, 40));
          const opened = Boolean(document.querySelector('.global-menu-dropdown'));
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));
          const closedAfterEsc = !document.querySelector('.global-menu-dropdown');

          viewBtn.click();
          await new Promise((r) => setTimeout(r, 40));
          const reopened = Boolean(document.querySelector('.global-menu-dropdown'));
          document.querySelector('.canvas-workspace').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));
          const closedAfterOutside = !document.querySelector('.global-menu-dropdown');
          return {
            fileDropdownAboveToolRail,
            toolbarAboveToolRailWhenOpen: toolbarZOpen > toolRailZ,
            opened,
            closedAfterEsc,
            reopened,
            closedAfterOutside,
          };
        `);
        expect(menuDismissal).toEqual({
          fileDropdownAboveToolRail: true,
          toolbarAboveToolRailWhenOpen: true,
          opened: true,
          closedAfterEsc: true,
          reopened: true,
          closedAfterOutside: true,
        });

        // 3. WEB-03 Pages Rack stays above Main Canvas even after clicking Main Canvas + Inspector-hidden expansion
        const pagesRackCheck = await browser.evalJs(`
          const pagesToggle = document.querySelector('.pages-rack-header-toggle');
          pagesToggle.click();
          await new Promise((r) => setTimeout(r, 80));
          const rack = document.querySelector('.pages-rack-panel');
          await Promise.race([
            Promise.all(rack.getAnimations().map((a) => a.finished.catch(() => {}))),
            new Promise((r) => setTimeout(r, 400)),
          ]);
          await new Promise((r) => setTimeout(r, 40));

          const mainToolbar = document.querySelector('[data-window-id="main-canvas"] .workspace-toolbar');
          mainToolbar.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 500, clientY: 80 }));
          await new Promise((r) => setTimeout(r, 80));

          const rackRect = rack.getBoundingClientRect();
          const hitAtCenter = document.elementFromPoint(rackRect.left + rackRect.width / 2, rackRect.top + rackRect.height / 2);
          const rackAboveCanvas = Boolean(hitAtCenter && rack.contains(hitAtCenter));

          // Hide inspector and verify Pages Rack right edge expands closer to viewport right
          const rightBefore = rackRect.right;
          const inspectorToggle = document.querySelector('button[aria-label="Hide Inspector"], button[title="Hide Inspector"]');
          inspectorToggle.click();
          await new Promise((r) => setTimeout(r, 80));
          const rightAfter = rack.getBoundingClientRect().right;
          // Restore inspector and close Pages Rack
          const showInspector = document.querySelector('button[aria-label="Show Inspector"], button[title="Show Inspector"]');
          showInspector.click();
          pagesToggle.click();
          await new Promise((r) => setTimeout(r, 60));

          return { rackAboveCanvas, rightBefore, rightAfter };
        `);
        expect(pagesRackCheck.rackAboveCanvas).toBe(true);
        expect(pagesRackCheck.rightAfter).toBeGreaterThan(pagesRackCheck.rightBefore + 200);

        // 4. WEB-07 Tool Rack Template Library popover remains strictly above Main Canvas when
        //    Layers sidebar is hidden and renders the empty custom-template state cleanly
        const toolRackCheck = await browser.evalJs(`
          const layersToggle = document.querySelector('button[aria-label="Show or hide Layers sidebar"]');
          layersToggle.click();
          await new Promise((r) => setTimeout(r, 60));

          const templatesBtn = document.querySelector('button[aria-label="Template library"]');
          templatesBtn.click();
          let menu = null;
          let emptyState = null;
          for (let attempt = 0; attempt < 50; attempt += 1) {
            menu = document.querySelector('.template-library-popover');
            emptyState = menu?.querySelector('[data-testid="template-library-empty-state"]') ?? null;
            if (menu && emptyState) break;
            await new Promise((r) => setTimeout(r, 40));
          }

          const countLabel = menu?.querySelector('.template-library-count')?.textContent?.trim() ?? '';
          const emptyTitle = emptyState?.querySelector('.template-library-empty-title')?.textContent?.trim() ?? '';
          const createBtn = menu?.querySelector('[data-testid="template-popover-create-btn"]') ?? null;
          const manageBtn = menu?.querySelector('[data-testid="template-popover-manage-btn"]') ?? null;
          const templateCardCount = menu ? menu.querySelectorAll('.template-card').length : -1;
          const hasSearchInput = Boolean(menu?.querySelector('input.template-library-search'));

          const isElementClickableInPopover = (el) => {
            if (!menu || !el) return false;
            const rect = el.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return false;
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            return Boolean(hit && menu.contains(hit) && (el === hit || el.contains(hit)));
          };

          const popoverRect = menu?.getBoundingClientRect();
          const popoverCenterHit = popoverRect
            ? document.elementFromPoint(
                popoverRect.left + popoverRect.width / 2,
                popoverRect.top + popoverRect.height / 2,
              )
            : null;
          const popoverAboveCanvas = Boolean(menu && popoverCenterHit && menu.contains(popoverCenterHit));
          const createBtnClickable = isElementClickableInPopover(createBtn);
          const manageBtnClickable = isElementClickableInPopover(manageBtn);

          // Escape dismisses Template Library popover
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));
          const dismissed = !document.querySelector('.template-library-popover');

          // Restore Layers sidebar and confirm it is visible again
          layersToggle.click();
          await new Promise((r) => setTimeout(r, 60));
          const layersRestored = Boolean(document.querySelector('.layers-panel'));

          return {
            popoverVisible: Boolean(menu),
            countLabel,
            emptyStateVisible: Boolean(emptyState),
            emptyTitle,
            createBtnLabel: createBtn?.textContent?.trim() ?? '',
            manageBtnLabel: manageBtn?.textContent?.trim() ?? '',
            templateCardCount,
            hasSearchInput,
            popoverAboveCanvas,
            createBtnClickable,
            manageBtnClickable,
            dismissed,
            layersRestored,
          };
        `);
        expect(toolRackCheck).toEqual({
          popoverVisible: true,
          countLabel: '0 saved',
          emptyStateVisible: true,
          emptyTitle: 'No custom templates yet',
          createBtnLabel: '+ Save as Template',
          manageBtnLabel: 'Open Template Studio',
          templateCardCount: 0,
          hasSearchInput: false,
          popoverAboveCanvas: true,
          createBtnClickable: true,
          manageBtnClickable: true,
          dismissed: true,
          layersRestored: true,
        });

        // 5. Layer Context Menu & Layer Color Palette root stacking (not clipped by Layers sidebar)
        const layerPopoversCheck = await browser.evalJs(`
          const layerRow = document.querySelector('.layer-row');
          layerRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 250, clientY: 220 }));
          await new Promise((r) => setTimeout(r, 50));

          const ctxMenu = document.querySelector('.layer-context-menu');
          const ctxParentClass = ctxMenu?.parentElement?.className || '';
          const ctxRect = ctxMenu?.getBoundingClientRect();
          // Check right side of context menu extending over Main Canvas (x > 298)
          const probeX = ctxRect ? Math.min(ctxRect.right - 10, Math.max(ctxRect.left + 10, 320)) : 0;
          const probeY = ctxRect ? ctxRect.top + 20 : 0;
          const hitCtx = ctxRect ? document.elementFromPoint(probeX, probeY) : null;
          const ctxHitOk = Boolean(hitCtx && ctxMenu.contains(hitCtx));
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));

          const colorDot = document.querySelector('.layer-color-control');
          colorDot.click();
          await new Promise((r) => setTimeout(r, 50));
          const palette = document.querySelector('.layer-color-palette');
          const paletteParentClass = palette?.parentElement?.className || '';
          const pRect = palette?.getBoundingClientRect();
          const hitPalette = pRect ? document.elementFromPoint(pRect.left + pRect.width / 2, pRect.top + pRect.height / 2) : null;
          const paletteHitOk = Boolean(hitPalette && palette.contains(hitPalette));
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));

          return { ctxParentClass, ctxHitOk, paletteParentClass, paletteHitOk };
        `);
        expect(layerPopoversCheck.ctxParentClass).toContain('app-shell');
        expect(layerPopoversCheck.ctxHitOk).toBe(true);
        expect(layerPopoversCheck.paletteParentClass).toContain('app-shell');
        expect(layerPopoversCheck.paletteHitOk).toBe(true);

        // 6. WEB-01 Component Rack above Main Canvas + WEB-09 + WEB-10 + WEB-11 + WEB-12 end-to-end
        const componentWorkflow = await browser.evalJs(`
          const compToggle = document.querySelector('.component-rack-header-toggle');
          compToggle.click();
          await new Promise((r) => setTimeout(r, 80));

          const rack = document.querySelector('.component-rack-panel');
          await Promise.race([
            Promise.all(rack.getAnimations().map((a) => a.finished.catch(() => {}))),
            new Promise((r) => setTimeout(r, 400)),
          ]);
          await new Promise((r) => setTimeout(r, 40));
          const searchInput = rack.querySelector('.component-rack-search');
          const newBtn = Array.from(rack.querySelectorAll('.component-rack-save')).find((b) => b.textContent?.includes('New component'));
          const sRect = searchInput.getBoundingClientRect();
          const bRect = newBtn.getBoundingClientRect();
          const searchHit = rack.contains(document.elementFromPoint(sRect.left + sRect.width / 2, sRect.top + sRect.height / 2));
          const newBtnHit = rack.contains(document.elementFromPoint(bRect.left + bRect.width / 2, bRect.top + bRect.height / 2));

          // Create a new master component -> opens Component Canvas
          newBtn.click();
          await new Promise((r) => setTimeout(r, 120));

          const countAfterCreate = Number(document.querySelector('.component-rack-count')?.textContent || '0');
          // Close Component Rack while drawing on Component Canvas
          compToggle.click();
          await new Promise((r) => setTimeout(r, 60));

          // WEB-10: Create Rect, Ellipse, and Text inside Component Canvas (420x280) using real Studio Shape/Text tools
          const drawOnComponentCanvas = async (groupAriaLabel, toolName, x1Frac, y1Frac, x2Frac, y2Frac) => {
            const trigger = document.querySelector('button[aria-label="' + groupAriaLabel + '"]');
            trigger.click();
            await new Promise((r) => setTimeout(r, 40));
            if (toolName) {
              const item = Array.from(document.querySelectorAll('.tool-rack-menu .tool-rack-item'))
                .find((el) => el.textContent?.includes(toolName));
              item.click();
              await new Promise((r) => setTimeout(r, 40));
            }
            const svgEl = document.querySelector('[data-window-id="component-canvas"] .canvas-stage svg');
            const sr = svgEl.getBoundingClientRect();
            const startX = sr.left + sr.width * x1Frac;
            const startY = sr.top + sr.height * y1Frac;
            const endX = sr.left + sr.width * x2Frac;
            const endY = sr.top + sr.height * y2Frac;
            svgEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, clientX: startX, clientY: startY }));
            svgEl.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerId: 1, clientX: endX, clientY: endY }));
            svgEl.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, buttons: 0, pointerId: 1, clientX: endX, clientY: endY }));
            await new Promise((r) => setTimeout(r, 70));
          };

          await drawOnComponentCanvas('Shape tools', 'Rectangle', 0.12, 0.14, 0.56, 0.58);
          await drawOnComponentCanvas('Shape tools', 'Ellipse', 0.24, 0.22, 0.68, 0.66);
          await drawOnComponentCanvas('Text tools', null, 0.16, 0.72, 0.58, 0.86);
          // Commit inline text editing if opened
          const inlineEditor = document.querySelector('.canvas-inline-text-editor');
          if (inlineEditor) inlineEditor.blur();
          await new Promise((r) => setTimeout(r, 60));

          const compSvg = document.querySelector('[data-window-id="component-canvas"] .canvas-stage svg');
          const compHints = document.querySelectorAll('[data-window-id="component-canvas"] .canvas-hint').length;
          const rects = Array.from(compSvg.querySelectorAll('g.canvas-node rect')).map((el) => ({
            x: Number(el.getAttribute('x')),
            y: Number(el.getAttribute('y')),
            w: Number(el.getAttribute('width')),
            h: Number(el.getAttribute('height')),
          }));
          const ellipses = Array.from(compSvg.querySelectorAll('g.canvas-node ellipse')).map((el) => ({
            cx: Number(el.getAttribute('cx')),
            cy: Number(el.getAttribute('cy')),
            rx: Number(el.getAttribute('rx')),
            ry: Number(el.getAttribute('ry')),
          }));
          const texts = Array.from(compSvg.querySelectorAll('g.canvas-node text')).map((el) => ({
            x: Number(el.getAttribute('x')),
            y: Number(el.getAttribute('y')),
            fontSize: getComputedStyle(el).fontSize,
          }));

          const allInside420x280 =
            rects.length >= 1 &&
            ellipses.length >= 1 &&
            texts.length >= 1 &&
            rects.every((r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= 420 && r.y + r.h <= 280) &&
            ellipses.every((e) => e.cx - e.rx >= 0 && e.cy - e.ry >= 0 && e.cx + e.rx <= 420 && e.cy + e.ry <= 280) &&
            texts.every((t) => t.x >= 0 && t.y >= 0 && t.x < 420 && t.y < 280);

          // WEB-12: Create a clipping mask inside the Component Master (clip Ellipse to Rectangle below it)
          const layerRows = Array.from(document.querySelectorAll('.layers-panel .layer-row'));
          // Layers panel is top-to-bottom (Text, Ellipse, Rectangle); right-click Ellipse (index 1) -> Create clipping mask
          layerRows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 200 }));
          await new Promise((r) => setTimeout(r, 50));
          const maskBtn = Array.from(document.querySelectorAll('.layer-context-menu button')).find((b) =>
            b.textContent?.includes('Create Clipping Mask')
          );
          maskBtn.click();
          await new Promise((r) => setTimeout(r, 80));

          const compMaskCount = compSvg.querySelectorAll('defs mask').length;

          // WEB-09: Clicking Save/Update Master updates in place without duplicating component count
          const saveMasterBtn = document.querySelector('.component-master-save-button');
          saveMasterBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const countAfterMasterSave = Number(document.querySelector('.component-rack-count')?.textContent || '0');

          // Reopen Component Rack and check WEB-11 live SVG thumbnail + insert linked instance onto Main Canvas
          compToggle.click();
          await new Promise((r) => setTimeout(r, 80));

          const thumbSvg = document.querySelector('.component-rack-card .component-rack-thumbnail-svg');
          const thumbHasShapes = Boolean(thumbSvg && thumbSvg.querySelector('rect, ellipse, text'));
          const thumbMaskCount = thumbSvg ? thumbSvg.querySelectorAll('defs mask').length : 0;

          // Insert linked instance onto Main Canvas
          document.querySelector('.component-rack-card .component-rack-preview').click();
          await new Promise((r) => setTimeout(r, 100));

          // Check WEB-12 instance artwork contains its own namespaced <mask> and ZERO duplicate DOM IDs across entire page
          const instanceMasks = document.querySelectorAll('[data-window-id="main-canvas"] .component-instance-artwork defs mask').length;
          const allIds = Array.from(document.querySelectorAll('[id]')).map((el) => el.id);
          const duplicateIds = allIds.filter((id, idx) => allIds.indexOf(id) !== idx);

          // Regression: clicking and dragging a child <rect> inside a Component Instance must select & move the instance normally
          const instanceArtwork = document.querySelector('[data-window-id="main-canvas"] .component-instance-artwork');
          const nestedNodeIdCount = instanceArtwork ? instanceArtwork.querySelectorAll('[data-node-id]').length : -1;
          const mainSvg = document.querySelector('[data-window-id="main-canvas"] svg.artboard');
          const instanceTransformGroup = instanceArtwork?.querySelector(':scope > g[transform]');
          const parseTranslate = (el) => {
            const raw = el?.getAttribute('transform') || '';
            const m = raw.match(/translate\\(([-0-9.]+)[ ,]+([-0-9.]+)\\)/);
            return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
          };
          const beforeDragPos = parseTranslate(instanceTransformGroup);
          const innerShapeRect = instanceArtwork?.querySelector('g.canvas-node rect');
          const innerRectBox = innerShapeRect?.getBoundingClientRect();
          let afterDragPos = null;
          let instanceSelectedAfterDrag = false;
          if (innerShapeRect && innerRectBox && mainSvg) {
            const startX = innerRectBox.left + innerRectBox.width / 2;
            const startY = innerRectBox.top + innerRectBox.height / 2;
            innerShapeRect.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: startX, clientY: startY,
            }));
            await new Promise((r) => setTimeout(r, 30));
            mainSvg.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: startX + 90, clientY: startY + 55,
            }));
            await new Promise((r) => setTimeout(r, 30));
            mainSvg.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 0, clientX: startX + 90, clientY: startY + 55,
            }));
            await new Promise((r) => setTimeout(r, 80));
            const updatedGroup = document.querySelector('[data-window-id="main-canvas"] .component-instance-artwork > g[transform]');
            afterDragPos = parseTranslate(updatedGroup);
            instanceSelectedAfterDrag = Boolean(document.querySelector('[data-window-id="main-canvas"] .canvas-selection-outline'));
          }

          // WEB-09 secondary action: explicitly save selected layer on Component Canvas as a NEW component
          compToggle.click();
          await new Promise((r) => setTimeout(r, 60));
          document.querySelector('[data-window-id="component-canvas"] .workspace-toolbar').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));
          document.querySelector('.layers-panel .layer-row').click();
          await new Promise((r) => setTimeout(r, 50));
          const saveNewBtn = document.querySelector('.component-save-new-button');
          saveNewBtn.click();
          await new Promise((r) => setTimeout(r, 80));
          const countAfterSaveAsNew = Number(document.querySelector('.component-rack-count')?.textContent || '0');

          return {
            searchHit,
            newBtnHit,
            countAfterCreate,
            compHints,
            allInside420x280,
            compMaskCount,
            countAfterMasterSave,
            thumbHasShapes,
            thumbMaskCount,
            instanceMasks,
            duplicateIds,
            nestedNodeIdCount,
            beforeDragPos,
            afterDragPos,
            instanceSelectedAfterDrag,
            countAfterSaveAsNew,
          };
        `);

        expect(componentWorkflow.searchHit).toBe(true);
        expect(componentWorkflow.newBtnHit).toBe(true);
        expect(componentWorkflow.countAfterCreate).toBe(1);
        expect(componentWorkflow.compHints).toBe(0);
        expect(componentWorkflow.allInside420x280).toBe(true);
        expect(componentWorkflow.compMaskCount).toBeGreaterThanOrEqual(1);
        expect(componentWorkflow.countAfterMasterSave).toBe(1);
        expect(componentWorkflow.thumbHasShapes).toBe(true);
        expect(componentWorkflow.thumbMaskCount).toBeGreaterThanOrEqual(1);
        expect(componentWorkflow.instanceMasks).toBeGreaterThanOrEqual(1);
        expect(componentWorkflow.duplicateIds).toEqual([]);
        expect(componentWorkflow.nestedNodeIdCount).toBe(0);
        expect(componentWorkflow.beforeDragPos).not.toBeNull();
        expect(componentWorkflow.afterDragPos).not.toBeNull();
        expect(componentWorkflow.afterDragPos.x).toBeGreaterThan(componentWorkflow.beforeDragPos.x + 20);
        expect(componentWorkflow.afterDragPos.y).toBeGreaterThan(componentWorkflow.beforeDragPos.y + 15);
        expect(componentWorkflow.instanceSelectedAfterDrag).toBe(true);
        expect(componentWorkflow.countAfterSaveAsNew).toBe(2);

        // 7. Throttled mousemove resizing handles for Layers sidebar & Inspector panel
        const resizeCheck = await browser.evalJs(`
          // Close floating Component Canvas opened in section 6 so docked side-panel handles are unobstructed
          const closeCompCanvas = document.querySelector('[data-window-id="component-canvas"] .window-control-close');
          if (closeCompCanvas) {
            closeCompCanvas.click();
            await new Promise((r) => setTimeout(r, 60));
          }
          const layersPanel = document.querySelector('.layers-panel');
          const inspectorPanel = document.querySelector('.inspector-panel');
          const layersHandle = document.querySelector('[data-resize-panel="layers"]');
          const inspectorHandle = document.querySelector('[data-resize-panel="inspector"]');

          const initialLayersW = Math.round(layersPanel.getBoundingClientRect().width);
          const initialInspectorW = Math.round(inspectorPanel.getBoundingClientRect().width);

          // Verify neither handle is occluded by .workspace at center or either horizontal edge
          const lRect = layersHandle.getBoundingClientRect();
          const iRect = inspectorHandle.getBoundingClientRect();
          const lMidY = lRect.top + lRect.height / 2;
          const iMidY = iRect.top + iRect.height / 2;
          const layersHandleHit =
            document.elementFromPoint(lRect.left + 1, lMidY) === layersHandle &&
            document.elementFromPoint(lRect.left + lRect.width / 2, lMidY) === layersHandle &&
            document.elementFromPoint(lRect.right - 1, lMidY) === layersHandle;
          const inspectorHandleHit =
            document.elementFromPoint(iRect.left + 1, iMidY) === inspectorHandle &&
            document.elementFromPoint(iRect.left + iRect.width / 2, iMidY) === inspectorHandle &&
            document.elementFromPoint(iRect.right - 1, iMidY) === inspectorHandle;

          // Track active window mousemove/mouseup listeners via AbortSignal (and removeEventListener fallback)
          const activeMouseListeners = new Set();
          let mouseMoveAdds = 0;
          let mouseMoveDetaches = 0;
          let allMouseListenersUseAbortSignal = true;
          let listenerSeq = 0;
          const origAdd = window.addEventListener.bind(window);
          const origRemove = window.removeEventListener.bind(window);
          window.addEventListener = function(type, listener, options) {
            const capture = typeof options === 'boolean' ? options : Boolean(options && options.capture);
            const signal = typeof options === 'object' && options !== null ? options.signal : undefined;
            if (type === 'mousemove' || type === 'mouseup') {
              if (!(signal instanceof AbortSignal)) {
                allMouseListenersUseAbortSignal = false;
              }
              if (!signal || !signal.aborted) {
                const token = type + ':' + capture + ':' + (++listenerSeq);
                activeMouseListeners.add(token);
                if (type === 'mousemove') mouseMoveAdds += 1;
                if (signal instanceof AbortSignal) {
                  signal.addEventListener('abort', () => {
                    if (activeMouseListeners.delete(token) && type === 'mousemove') {
                      mouseMoveDetaches += 1;
                    }
                  }, { once: true });
                }
              }
            }
            return origAdd(type, listener, options);
          };
          window.removeEventListener = function(type, listener, options) {
            return origRemove(type, listener, options);
          };

          try {
            // Burst 25 rapid mousemove events dragging Layers handle +90px right
            const lStartX = lRect.left + lRect.width / 2;
            layersHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: lStartX, clientY: 300 }));
            const resizingClassActive = document.querySelector('.app-shell').classList.contains('is-resizing-panel');
            const listenersAttachedDuringDrag = activeMouseListeners.size;
            for (let i = 1; i <= 25; i++) {
              window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: lStartX + (90 * i) / 25, clientY: 300 }));
            }
            window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: lStartX + 90, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 40));
            const resizedLayersW = Math.round(layersPanel.getBoundingClientRect().width);
            const resizingClassCleared = !document.querySelector('.app-shell').classList.contains('is-resizing-panel');
            // Moving mouse after mouseup must NOT affect width
            window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: lStartX + 240, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 30));
            const layersAfterPostUpMoveW = Math.round(layersPanel.getBoundingClientRect().width);

            // Burst 25 rapid mousemove events dragging Inspector handle -80px left (widens Inspector by 80px)
            const iStartX = iRect.left + iRect.width / 2;
            inspectorHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: iStartX, clientY: 300 }));
            for (let i = 1; i <= 25; i++) {
              window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: iStartX - (80 * i) / 25, clientY: 300 }));
            }
            window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: iStartX - 80, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 40));
            const resizedInspectorW = Math.round(inspectorPanel.getBoundingClientRect().width);
            window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: iStartX - 240, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 30));
            const inspectorAfterPostUpMoveW = Math.round(inspectorPanel.getBoundingClientRect().width);

            // Verify Pages Rack right edge tracks the widened Inspector panel without overlapping
            const pagesToggle = document.querySelector('.pages-rack-header-toggle');
            pagesToggle.click();
            await new Promise((r) => setTimeout(r, 60));
            const pagesRack = document.querySelector('.pages-rack-panel');
            const rackRight = Math.round(pagesRack.getBoundingClientRect().right);
            const inspectorLeft = Math.round(inspectorPanel.getBoundingClientRect().left);
            pagesToggle.click();
            await new Promise((r) => setTimeout(r, 40));

            // Escape mid-drag cancels, reverts width, and aborts mousemove/mouseup listeners
            const beforeCancelX = layersHandle.getBoundingClientRect().left + 4;
            layersHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: beforeCancelX, clientY: 300 }));
            window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: beforeCancelX + 120, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 25));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await new Promise((r) => setTimeout(r, 40));
            const layersAfterEscapeW = Math.round(layersPanel.getBoundingClientRect().width);

            // Window blur mid-drag interrupts the session and aborts mousemove/mouseup listeners cleanly
            const beforeBlurX = layersHandle.getBoundingClientRect().left + 4;
            layersHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: beforeBlurX, clientY: 300 }));
            window.dispatchEvent(new Event('blur'));
            await new Promise((r) => setTimeout(r, 30));
            window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: beforeBlurX + 150, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 30));
            const layersAfterBlurInterruptW = Math.round(layersPanel.getBoundingClientRect().width);
            const resizingClearedAfterBlur = !document.querySelector('.app-shell').classList.contains('is-resizing-panel');

            // Removing the resize handle DOM element mid-drag immediately aborts the AbortController
            const beforeRemoveX = layersHandle.getBoundingClientRect().left + 4;
            const handleParent = layersHandle.parentNode;
            const handleNextSibling = layersHandle.nextSibling;
            layersHandle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: beforeRemoveX, clientY: 300 }));
            const listenersBeforeDomRemove = activeMouseListeners.size;
            layersHandle.remove();
            await new Promise((r) => setTimeout(r, 30));
            const listenersAfterDomRemove = activeMouseListeners.size;
            const resizingClearedAfterDomRemove = !document.querySelector('.app-shell').classList.contains('is-resizing-panel');
            window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: beforeRemoveX + 150, clientY: 300 }));
            await new Promise((r) => setTimeout(r, 30));
            const layersAfterDomRemoveW = Math.round(layersPanel.getBoundingClientRect().width);
            handleParent.insertBefore(layersHandle, handleNextSibling);

            // Keyboard ArrowLeft narrows Layers by 16px
            layersHandle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
            await new Promise((r) => setTimeout(r, 40));
            const layersAfterKeyW = Math.round(layersPanel.getBoundingClientRect().width);

            // Full realistic double-click sequence resets both panels to PANEL_RESIZE_CONSTRAINTS defaults
            const dispatchDoubleClick = (handleEl) => {
              const box = handleEl.getBoundingClientRect();
              const x = box.left + box.width / 2;
              const y = box.top + box.height / 2;
              handleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 1, clientX: x, clientY: y }));
              window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail: 1, clientX: x, clientY: y }));
              handleEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: x, clientY: y }));
              const listenersDuringSecondClick = activeMouseListeners.size;
              window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail: 2, clientX: x, clientY: y }));
              handleEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0, detail: 2, clientX: x, clientY: y }));
              return listenersDuringSecondClick;
            };
            const listenersDuringLayersSecondClick = dispatchDoubleClick(layersHandle);
            const listenersDuringInspectorSecondClick = dispatchDoubleClick(inspectorHandle);
            await new Promise((r) => setTimeout(r, 40));
            const resetLayersW = Math.round(layersPanel.getBoundingClientRect().width);
            const resetInspectorW = Math.round(inspectorPanel.getBoundingClientRect().width);
            const resetLayersAria = layersHandle.getAttribute('aria-valuenow');
            const resetInspectorAria = inspectorHandle.getAttribute('aria-valuenow');
            const persistedWidthsAfterReset = JSON.parse(window.localStorage.getItem('folio.panel-widths.v1') || 'null');

            return {
              initialLayersW,
              initialInspectorW,
              layersHandleHit,
              inspectorHandleHit,
              resizingClassActive,
              resizingClassCleared,
              resizingClearedAfterBlur,
              listenersAttachedDuringDrag,
              listenersBeforeDomRemove,
              listenersAfterDomRemove,
              resizingClearedAfterDomRemove,
              layersAfterDomRemoveW,
              listenersDuringLayersSecondClick,
              listenersDuringInspectorSecondClick,
              allMouseListenersUseAbortSignal,
              leakedMouseListeners: activeMouseListeners.size,
              mouseMoveAdds,
              mouseMoveDetaches,
              resizedLayersW,
              layersAfterPostUpMoveW,
              resizedInspectorW,
              inspectorAfterPostUpMoveW,
              rackAlignedToInspector: Math.abs(rackRight - inspectorLeft) <= 2,
              layersAfterEscapeW,
              layersAfterBlurInterruptW,
              layersAfterKeyW,
              resetLayersW,
              resetInspectorW,
              resetLayersAria,
              resetInspectorAria,
              persistedWidthsAfterReset,
            };
          } finally {
            window.addEventListener = origAdd;
            window.removeEventListener = origRemove;
          }
        `);

        expect(resizeCheck.initialLayersW).toBe(240);
        expect(resizeCheck.initialInspectorW).toBe(292);
        expect(resizeCheck.layersHandleHit).toBe(true);
        expect(resizeCheck.inspectorHandleHit).toBe(true);
        expect(resizeCheck.resizingClassActive).toBe(true);
        expect(resizeCheck.resizingClassCleared).toBe(true);
        expect(resizeCheck.resizingClearedAfterBlur).toBe(true);
        expect(resizeCheck.listenersAttachedDuringDrag).toBe(2);
        expect(resizeCheck.listenersBeforeDomRemove).toBe(2);
        expect(resizeCheck.listenersAfterDomRemove).toBe(0);
        expect(resizeCheck.resizingClearedAfterDomRemove).toBe(true);
        expect(resizeCheck.layersAfterDomRemoveW).toBe(330);
        expect(resizeCheck.listenersDuringLayersSecondClick).toBe(0);
        expect(resizeCheck.listenersDuringInspectorSecondClick).toBe(0);
        expect(resizeCheck.allMouseListenersUseAbortSignal).toBe(true);
        expect(resizeCheck.leakedMouseListeners).toBe(0);
        expect(resizeCheck.mouseMoveAdds).toBe(7);
        expect(resizeCheck.mouseMoveDetaches).toBe(7);
        expect(resizeCheck.layersAfterBlurInterruptW).toBe(330);
        expect(resizeCheck.resizedLayersW).toBe(330);
        expect(resizeCheck.layersAfterPostUpMoveW).toBe(330);
        expect(resizeCheck.resizedInspectorW).toBe(372);
        expect(resizeCheck.inspectorAfterPostUpMoveW).toBe(372);
        expect(resizeCheck.rackAlignedToInspector).toBe(true);
        expect(resizeCheck.layersAfterEscapeW).toBe(330);
        expect(resizeCheck.layersAfterKeyW).toBe(314);
        expect(resizeCheck.resetLayersW).toBe(240);
        expect(resizeCheck.resetInspectorW).toBe(292);
        expect(resizeCheck.resetLayersAria).toBe('240');
        expect(resizeCheck.resetInspectorAria).toBe('292');
        expect(resizeCheck.persistedWidthsAfterReset).toEqual({ layers: 240, inspector: 292 });

        // 8. Isolated ToolbarHintBar hover updates accurately on pointer enter/leave
        const hintCheck = await browser.evalJs(`
          const hintPanelEl = () => document.querySelector('.hint-panel-label')?.textContent?.trim() || '';
          const hintDescEl = () => document.querySelector('.hint-panel-description')?.textContent?.trim() || '';
          const appShell = document.querySelector('.app-shell');
          const menuTriggers = [...document.querySelectorAll('.global-menu-item.menu-trigger')];
          const fileBtn = menuTriggers.find((el) => el.textContent?.trim() === 'File');
          const viewBtn = menuTriggers.find((el) => el.textContent?.trim() === 'View');
          if (!appShell || !fileBtn || !viewBtn) {
            return { found: false };
          }
          fileBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
          await new Promise((r) => setTimeout(r, 25));
          const filePanel = hintPanelEl();
          const fileDesc = hintDescEl();

          viewBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }));
          await new Promise((r) => setTimeout(r, 25));
          const viewPanel = hintPanelEl();
          const viewDesc = hintDescEl();

          appShell.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
          await new Promise((r) => setTimeout(r, 25));
          const afterLeavePanel = hintPanelEl();

          return {
            found: true,
            filePanel,
            fileDesc,
            viewPanel,
            viewDesc,
            afterLeavePanel,
          };
        `);

        expect(hintCheck.found).toBe(true);
        expect(hintCheck.filePanel).toBe('FILE');
        expect(hintCheck.fileDesc).toContain('.flop');
        expect(hintCheck.viewPanel).toBe('VIEW');
        expect(hintCheck.viewDesc.length).toBeGreaterThan(10);
        expect(hintCheck.afterLeavePanel).toBe('WORKSPACE');

        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await browser.cleanup();
      }
    },
    90000,
  );

  it(
    'renders compiled HTML/CSS Live Preview in real Chromium with verified DOM structure, semantic tags, SVG arrowheads, Auto-Layout, scaling, and Master->Variants->Slots->Overrides->Tokens computed styles',
    async () => {
      const project = createInitialProject('Rendered Code Fidelity');
      project.designTokens = createDefaultDesignTokens();
      const page = getActivePage(project);

      const heroSection = {
        ...createFrameNode(0),
        id: 'sec-hero',
        name: 'Hero',
        semanticTag: 'section',
        ariaLabel: 'Hero Landmark',
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 16,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
        tokenBindings: {
          fill: 'tok-sem-surface-card',
          radius: 'tok-radius-md',
        },
      };

      const safeLink = {
        ...createTextNode(1),
        id: 'cta-safe',
        parentId: 'sec-hero',
        name: 'Docs Link',
        text: 'Read Docs',
        semanticTag: 'a',
        href: 'https://folio.dev/docs',
      };

      const blockedLink = {
        ...createTextNode(2),
        id: 'cta-unsafe',
        parentId: 'sec-hero',
        name: 'Blocked Link',
        text: 'Blocked',
        semanticTag: 'a',
        href: 'javascript:alert(1)',
      };

      const arrowPath = {
        id: 'vec-arrow',
        type: 'path',
        name: 'Connector',
        x: 20,
        y: 360,
        width: 80,
        height: 24,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        onCanvas: true,
        points: [
          { id: 'p1', x: 0, y: 12, pointType: 'corner' },
          { id: 'p2', x: 80, y: 12, pointType: 'corner' },
        ],
        closed: false,
        style: {
          fill: 'none',
          stroke: '#7C6CF6',
          strokeWidth: 3,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          arrowEnd: true,
        },
      };

      const compBg = {
        ...createRectNode(0),
        id: 'c-bg',
        name: 'Surface',
        x: 0,
        y: 0,
        width: 160,
        height: 44,
        style: { fill: '#7C6CF6', stroke: '#00000000', strokeWidth: 0, radius: 10 },
      };
      const compBadge = {
        ...createRectNode(1),
        id: 'c-badge',
        name: 'Badge',
        x: 132,
        y: 12,
        width: 16,
        height: 16,
        style: { fill: '#222222', stroke: '#00000000', strokeWidth: 0, radius: 4 },
        tokenBindings: { fill: 'tok-sem-accent-primary' },
      };
      const compLabel = {
        ...createTextNode(2),
        id: 'c-label',
        name: 'Label',
        x: 16,
        y: 12,
        width: 108,
        height: 20,
        text: 'Base Label',
      };
      const master = buildComponentDefinitionFromNodes(
        [compBg, compBadge, compLabel],
        ['c-bg', 'c-badge', 'c-label'],
        'Pill CTA',
        { id: 'comp-pill', now: '2026-01-01T00:00:00.000Z' },
      );
      const toneAxis = createComponentVariantAxis('Tone', { id: 'axis-tone', optionLabels: ['Primary', 'Danger'] });
      toneAxis.options[1].overrides['c-bg'] = { fill: '#E0485A' };
      toneAxis.options[1].overrides['c-badge'] = { fill: '#FF0000' };
      const labelSlot = createComponentSlot('Label', 'c-label', { id: 'slot-label', defaultText: 'Default Slot' });
      const bgSlot = createComponentSlot('Surface', 'c-bg', { id: 'slot-bg' });
      master.variants = [toneAxis];
      master.slots = [labelSlot, bgSlot];
      project.components = [master];

      const instance = createComponentInstance(master, 40, 420, 'inst-pill');
      instance.width = master.document.width * 2;
      instance.height = master.document.height * 2;
      instance.variantSelection = { 'axis-tone': toneAxis.options[1].id };
      instance.slotAssignments = {
        'slot-label': { text: 'Slot Label' },
        'slot-bg': { fill: '#059669' },
      };
      instance.overrides = {
        'c-bg': { fill: '#F59E0B' },
        'c-label': { text: 'Override Final' },
        'c-badge': { fill: '#000000' },
      };

      page.document.nodes = [heroSection, safeLink, blockedLink, arrowPath, instance];

      const html = buildLivePreviewHtml(project, { pageId: page.id, themeId: 'theme-dark' });
      const browser = await launchChromiumHtml(html, {
        chromiumBin: chromium,
        profilePrefix: 'folio-merge-readiness-preview-',
        initialViewport: { width: 1440, height: 900 },
      });

      try {
        const rendered = await browser.evalJs(`
          const sec = document.querySelector('section[data-folio-id="sec-hero"]');
          const secStyle = sec ? getComputedStyle(sec) : null;
          const safeA = document.querySelector('a[data-folio-id="cta-safe"]');
          const blockedA = document.querySelector('a[data-folio-id="cta-unsafe"]');
          const arrowSvg = document.querySelector('[data-folio-id="vec-arrow"] svg');
          const arrowPathEl = arrowSvg?.querySelector('path');
          const arrowPolyEl = arrowSvg?.querySelector('polygon');
          const inst = document.querySelector('[data-folio-id="inst-pill"]');
          const inner = inst?.querySelector('[class$="__inner"]');
          const bgEl = document.querySelector('[data-folio-id="inst-pill__c-bg"]');
          const badgeEl = document.querySelector('[data-folio-id="inst-pill__c-badge"]');
          const labelEl = document.querySelector('[data-folio-id="inst-pill__c-label"]');

          return {
            themeAttr: document.documentElement.getAttribute('data-theme'),
            secTag: sec?.tagName,
            secAria: sec?.getAttribute('aria-label'),
            secDisplay: secStyle?.display,
            secBg: secStyle?.backgroundColor,
            secRadius: secStyle?.borderRadius,
            safeHref: safeA?.getAttribute('href'),
            blockedHref: blockedA?.getAttribute('href'),
            hasArrowPath: Boolean(arrowPathEl && arrowPathEl.getBoundingClientRect().width > 50),
            hasArrowPoly: Boolean(arrowPolyEl && arrowPolyEl.getBoundingClientRect().width > 4),
            innerTransform: inner ? getComputedStyle(inner).transform : null,
            bgColor: bgEl ? getComputedStyle(bgEl).backgroundColor : null,
            badgeColor: badgeEl ? getComputedStyle(badgeEl).backgroundColor : null,
            labelText: labelEl?.textContent,
          };
        `);

        expect(rendered.themeAttr).toBe('dark');
        expect(rendered.secTag).toBe('SECTION');
        expect(rendered.secAria).toBe('Hero Landmark');
        expect(rendered.secDisplay).toBe('flex');
        // Dark theme --surface-card (#2B2E3B -> rgb(43, 46, 59)) & --radius-md (16px)
        expect(rendered.secBg).toBe('rgb(43, 46, 59)');
        expect(rendered.secRadius).toBe('16px');
        expect(rendered.safeHref).toBe('https://folio.dev/docs');
        expect(rendered.blockedHref).toBe('#');
        expect(rendered.hasArrowPath).toBe(true);
        expect(rendered.hasArrowPoly).toBe(true);
        expect(rendered.innerTransform).toBe('matrix(2, 0, 0, 2, 0, 0)');
        // Unbound bg -> Local Override (#F59E0B -> rgb(245, 158, 11)) beats Slot & Variant
        expect(rendered.bgColor).toBe('rgb(245, 158, 11)');
        // Label -> Local Override beats Slot & Variant
        expect(rendered.labelText).toBe('Override Final');
        // Token-bound badge -> Dark theme --accent-primary (#9B8CFF -> rgb(155, 140, 255)) wins last (Step 5: Tokens)
        expect(rendered.badgeColor).toBe('rgb(155, 140, 255)');
        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await browser.cleanup();
      }
    },
    30000,
  );

  it(
    'Visual Node Logic Editor renders starter graph, simulates interactions, and launches interactive Live Preview',
    async () => {
      expect(chromium, 'Chromium binary is required to run browser acceptance tests').toBeTruthy();
      expect(sharedServer, 'Shared Vite server must be running').toBeTruthy();

      const browser = await launchChromium(sharedServer.url);
      try {
        await waitForStudioHydrated(browser, '.app-shell');

        const result = await browser.evalJs(`
          // 1. Open Edit, Tools, and Option menus to verify live interactive dropdowns
          const openMenuItems = async (label) => {
            const btn = Array.from(document.querySelectorAll('.global-menu-item.menu-trigger')).find((b) => b.textContent?.trim() === label);
            btn?.click();
            await new Promise((r) => setTimeout(r, 40));
            return Array.from(document.querySelectorAll('.global-menu-dropdown [role="menuitem"]')).map((el) => el.textContent?.trim());
          };
          const editItems = await openMenuItems('Edit');
          const toolsItems = await openMenuItems('Tools');
          const optionItems = await openMenuItems('Option');
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise((r) => setTimeout(r, 40));

          // Opening Node Logic must dismiss the transient Toolrack menu, not its shared sidebars.
          const toolRackTrigger = Array.from(document.querySelectorAll('.tool-rack-group-trigger[aria-expanded]'))
            .find((button) => button.getAttribute('aria-expanded') === 'false');
          toolRackTrigger?.click();
          await new Promise((r) => setTimeout(r, 40));
          const toolRackOpenBeforeNodeLogic = Boolean(document.querySelector('.tool-rack-menu'));

          // 2. Open Node Logic Workspace
          document.querySelector('.node-logic-header-toggle')?.click();
          await new Promise((r) => setTimeout(r, 40));
          const toolRackClosedOnNodeLogic = !document.querySelector('.tool-rack-menu');
          const deadline = Date.now() + 5000;
          while (
            Date.now() < deadline &&
            (
              !document.querySelector('.nl-studio') ||
              !document.querySelector('.layers-panel.is-node-logic-sidebar .nl-palette') ||
              !document.querySelector('.inspector-panel.is-node-logic-sidebar .nl-inspector')
            )
          ) {
            await new Promise((r) => setTimeout(r, 40));
          }

          const initialNodeCount = document.querySelectorAll('.nl-node-card').length;
          const initialWireCount = document.querySelectorAll('.nl-wire-group').length;

          // Node Logic owns the existing shared sidebar slots; its palette and inspector
          // must not remain duplicated inside the docked workspace body.
          const sharedLeftPalette = document.querySelector('.layers-panel .nl-palette');
          const sharedRightInspector = document.querySelector('.inspector-panel .nl-inspector');
          const paletteStillInsideWindow = Boolean(document.querySelector('.node-logic-window .nl-palette'));
          const inspectorStillInsideWindow = Boolean(document.querySelector('.node-logic-window .nl-inspector'));
          const nodeLogicSidebarHosts = {
            left: Boolean(document.querySelector('.layers-panel.is-node-logic-sidebar [data-testid="node-logic-left-sidebar-host"] .nl-palette')),
            right: Boolean(document.querySelector('.inspector-panel.is-node-logic-sidebar [data-testid="node-logic-right-sidebar-host"] .nl-inspector')),
            // Canvas-owned panel content must be absent, not merely hidden behind the Node Logic portal.
            leftTitleHidden: !document.querySelector('.layers-panel.is-node-logic-sidebar > .panel-heading'),
            rightTitleHidden: !document.querySelector('.inspector-panel.is-node-logic-sidebar > .panel-heading'),
            canvasLayerListAbsent: !document.querySelector('.layers-panel.is-node-logic-sidebar > .layer-list'),
            canvasInspectorBodyAbsent: !document.querySelector('.inspector-panel.is-node-logic-sidebar > .inspector-content'),
          };

          // Expanding and collapsing the shared slots must preserve Node Logic ownership.
          const verifySharedSidebarToggle = async (toggle, panelSelector, contentSelector) => {
            const panel = document.querySelector(panelSelector);
            const initiallyVisible = Boolean(
              panel && !panel.classList.contains('is-hidden') && panel.querySelector(contentSelector),
            );
            toggle?.click();
            await new Promise((r) => setTimeout(r, 50));
            const hiddenAfterToggle = Boolean(panel?.classList.contains('is-hidden'));
            toggle?.click();
            const deadline = Date.now() + 1500;
            while (
              Date.now() < deadline &&
              (!panel || panel.classList.contains('is-hidden') || !panel.querySelector(contentSelector))
            ) {
              await new Promise((r) => setTimeout(r, 30));
            }
            const restoredWithNodeLogicContent = Boolean(
              panel && !panel.classList.contains('is-hidden') && panel.querySelector(contentSelector),
            );
            return { initiallyVisible, hiddenAfterToggle, restoredWithNodeLogicContent };
          };
          const nodeLogicSidebarVisibility = {
            left: await verifySharedSidebarToggle(
              document.querySelector('button[aria-label="Show or hide Layers sidebar"]'),
              '.layers-panel',
              '.nl-palette',
            ),
            right: await verifySharedSidebarToggle(
              document.querySelector('.inspector-header-toggle'),
              '.inspector-panel',
              '.nl-inspector',
            ),
          };

          // 3. Add a node from the categorized palette
          const firstPaletteItem = document.querySelector('.nl-palette-item');
          firstPaletteItem?.click();
          await new Promise((r) => setTimeout(r, 60));
          const afterAddNodeCount = document.querySelectorAll('.nl-node-card').length;

          // 4. Switch to Simulate tab and trigger starter Visual card click
          const simTab = Array.from(document.querySelectorAll('.nl-tab-btn')).find((b) => b.textContent?.trim() === 'Simulate');
          simTab?.click();
          await new Promise((r) => setTimeout(r, 50));
          const triggerBtn = document.querySelector('.nl-trigger-btn');
          triggerBtn?.click();
          await new Promise((r) => setTimeout(r, 60));
          const simValues = Array.from(document.querySelectorAll('.nl-sim-kv')).map((row) => row.textContent?.trim());
          const traceCount = document.querySelectorAll('.nl-trace-row').length;

          // 5. Launch Live Preview directly from Node Logic CTA and verify real DOM interaction
          document.querySelector('.nl-preview-cta')?.click();
          const previewDeadline = Date.now() + 5000;
          while (Date.now() < previewDeadline && !document.querySelector('.live-preview-iframe')) {
            await new Promise((r) => setTimeout(r, 50));
          }
          const iframe = document.querySelector('.live-preview-iframe');
          const previewOpen = Boolean(iframe);
          const previewSrcdoc = iframe?.getAttribute('srcdoc') ?? '';

          return {
            editCount: editItems.length,
            toolsCount: toolsItems.length,
            optionCount: optionItems.length,
            toolRackOpenBeforeNodeLogic,
            toolRackClosedOnNodeLogic,
            initialNodeCount,
            initialWireCount,
            sharedLeftPalette: Boolean(sharedLeftPalette),
            sharedRightInspector: Boolean(sharedRightInspector),
            paletteStillInsideWindow,
            inspectorStillInsideWindow,
            nodeLogicSidebarHosts,
            nodeLogicSidebarVisibility,
            afterAddNodeCount,
            simValues,
            traceCount,
            previewOpen,
            previewSrcdoc,
          };
        `);

        expect(result.editCount).toBeGreaterThanOrEqual(10);
        expect(result.toolsCount).toBeGreaterThanOrEqual(14);
        expect(result.optionCount).toBeGreaterThanOrEqual(5);
        expect(result.toolRackOpenBeforeNodeLogic).toBe(true);
        expect(result.toolRackClosedOnNodeLogic).toBe(true);
        expect(result.initialNodeCount).toBe(9);
        expect(result.initialWireCount).toBe(8);
        expect(result.sharedLeftPalette).toBe(true);
        expect(result.sharedRightInspector).toBe(true);
        expect(result.paletteStillInsideWindow).toBe(false);
        expect(result.inspectorStillInsideWindow).toBe(false);
        expect(result.nodeLogicSidebarHosts).toEqual({
          left: true,
          right: true,
          leftTitleHidden: true,
          rightTitleHidden: true,
          canvasLayerListAbsent: true,
          canvasInspectorBodyAbsent: true,
        });
        expect(result.nodeLogicSidebarVisibility).toEqual({
          left: {
            initiallyVisible: true,
            hiddenAfterToggle: true,
            restoredWithNodeLogicContent: true,
          },
          right: {
            initiallyVisible: true,
            hiddenAfterToggle: true,
            restoredWithNodeLogicContent: true,
          },
        });
        expect(result.afterAddNodeCount).toBe(10);
        expect(result.simValues.some((v) => v.includes('clickCount') && v.includes('1'))).toBe(true);
        expect(result.simValues.some((v) => v.includes('accentActive') && v.includes('true'))).toBe(true);
        expect(result.traceCount).toBeGreaterThan(0);
        expect(result.previewOpen).toBe(true);
        expect(result.previewSrcdoc).toContain('INTERACTIONS');
        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);

        // 6. Execute the exact Live Preview HTML in Chromium and click Visual card
        const previewBrowser = await launchChromiumHtml(result.previewSrcdoc, {
          chromiumBin: chromium,
          profilePrefix: 'folio-merge-readiness-logic-preview-',
          initialViewport: { width: 1440, height: 900 },
        });
        try {
          const domInteraction = await previewBrowser.evalJs(`
            const visibleText = () => Array.from(document.querySelectorAll('[data-folio-id]')).map((el) => el.textContent ?? '').join(' | ');
            const clickable = document.querySelector('[data-folio-interactive="true"]');
            const beforeText = visibleText();
            clickable?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 40));
            const afterText1 = visibleText();
            clickable?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            await new Promise((r) => setTimeout(r, 40));
            const afterText2 = visibleText();
            return {
              hasClickable: Boolean(clickable),
              updated1: !beforeText.includes('INTERACTIONS') && afterText1.includes('INTERACTIONS') && afterText1.includes('1'),
              updated2: afterText2.includes('INTERACTIONS') && afterText2.includes('2'),
            };
          `);
          expect(domInteraction).toEqual({
            hasClickable: true,
            updated1: true,
            updated2: true,
          });
          expect(previewBrowser.consoleErrors).toEqual([]);
          expect(previewBrowser.pageErrors).toEqual([]);
        } finally {
          await previewBrowser.cleanup();
        }
      } finally {
        await browser.cleanup();
      }
    },
    30000,
  );

  it(
    'docks Stage 8 Motion Timeline Studio, scrubs live canvas poses, inspects keyframes, and compiles @keyframes into Live Preview',
    async () => {
      expect(chromium, 'Chromium binary is required to run browser acceptance tests').toBeTruthy();
      expect(sharedServer, 'Shared Vite server must be running').toBeTruthy();

      const browser = await launchChromium(sharedServer.url);
      try {
        await waitForStudioHydrated(browser, '[data-testid="animation-workspace-header-toggle"]');
        const motionResult = await browser.evalJs(`
          const legacyToggleExists = Boolean(document.querySelector('.motion-timeline-header-toggle'));
          const animToggleExists = Boolean(document.querySelector('[data-testid="animation-workspace-header-toggle"]'));
          const timelineInDesignMode = Boolean(document.querySelector('[data-testid="motion-timeline"]'));
          const shellHasLegacyClassInitial = Boolean(document.querySelector('.app-shell')?.classList.contains('has-motion-timeline'));

          // Select all starter layers on Main Canvas via Edit -> Select All
          const editTrigger = Array.from(document.querySelectorAll('.menu-trigger')).find((el) => el.textContent?.trim() === 'Edit');
          editTrigger?.click();
          await new Promise((r) => setTimeout(r, 40));
          const selectAllItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent?.includes('Select All'));
          selectAllItem?.click();
          await new Promise((r) => setTimeout(r, 60));

          // Open Component Rack and save selection as a Component (carries starter Hero Entrance animation)
          const rackToggle = document.querySelector('[aria-label="Open Component Rack"]');
          rackToggle?.click();
          const saveBtnDeadline = Date.now() + 3000;
          while (Date.now() < saveBtnDeadline && !document.querySelector('[data-testid="component-rack-save-selection-btn"]:not(:disabled)')) {
            await new Promise((r) => setTimeout(r, 40));
          }
          document.querySelector('[data-testid="component-rack-save-selection-btn"]')?.click();
          const animateBtnDeadline = Date.now() + 4000;
          while (Date.now() < animateBtnDeadline && !document.querySelector('[data-testid^="component-rack-animate-"]')) {
            await new Promise((r) => setTimeout(r, 40));
          }
          document.querySelector('[data-testid^="component-rack-animate-"]')?.click();

          const dockDeadline = Date.now() + 6000;
          while (Date.now() < dockDeadline && !document.querySelector('[data-testid="animation-workspace-timeline"] [data-testid="motion-timeline"]')) {
            await new Promise((r) => setTimeout(r, 40));
          }
          await new Promise((r) => setTimeout(r, 80));

          const timelineContainer = document.querySelector('[data-testid="animation-workspace-timeline"]');
          const stageContainer = document.querySelector('[data-testid="animation-workspace-stage"]');
          const splitContainer = document.querySelector('[data-testid="animation-workspace-active"]');
          const dock = timelineContainer?.querySelector('[data-testid="motion-timeline"]') ?? null;
          const totalTimelineInstances = document.querySelectorAll('[data-testid="motion-timeline"]').length;
          const shellHasLegacyClassInAnim = Boolean(document.querySelector('.app-shell')?.classList.contains('has-motion-timeline'));

          // Verify default ~90:10 Stage:Timeline split ratio
          const splitRect = splitContainer.getBoundingClientRect();
          const stageRectBefore = stageContainer.getBoundingClientRect();
          const timelineRectBefore = timelineContainer.getBoundingClientRect();
          const defaultStageShare = stageRectBefore.height / splitRect.height;
          const defaultTimelineShare = timelineRectBefore.height / splitRect.height;

          // Drag the splitter upward to expand Timeline to ~45% for comfortable keyframe inspection
          const resizer = document.querySelector('[data-testid="animation-split-resizer"]');
          const resizerRect = resizer.getBoundingClientRect();
          const targetClientY = splitRect.bottom - splitRect.height * 0.45;
          resizer.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true,
            button: 0,
            clientX: resizerRect.left + resizerRect.width / 2,
            clientY: resizerRect.top + resizerRect.height / 2,
            pointerId: 11,
          }));
          window.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true,
            clientX: resizerRect.left + resizerRect.width / 2,
            clientY: targetClientY,
            pointerId: 11,
          }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 11 }));
          await new Promise((r) => setTimeout(r, 80));
          const timelineHeightAfterDrag = timelineContainer.getBoundingClientRect().height;

          // If the saved Component starts without clips (State C), apply the Entrance preset right from the stage banner
          const emptyPresetBtn = document.querySelector('[data-testid="animation-empty-preset-btn"]');
          if (emptyPresetBtn) {
            emptyPresetBtn.click();
            const presetDeadline = Date.now() + 4000;
            while (Date.now() < presetDeadline && document.querySelectorAll('.mt-track-grid-row').length < 4) {
              await new Promise((r) => setTimeout(r, 40));
            }
          }

          const trackCount = document.querySelectorAll('.mt-track-grid-row').length;
          const initialKeyframes = document.querySelectorAll('.mt-keyframe').length;
          const clipLabel = document.querySelector('.mt-clip-select')?.selectedOptions?.[0]?.textContent?.trim() ?? '';

          // Scrub ruler to midpoint via keyboard ArrowRight (Shift+ArrowRight = +100ms)
          const ruler = document.querySelector('.mt-ruler');
          ruler.focus();
          for (let i = 0; i < 4; i += 1) {
            ruler.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
            await new Promise((r) => setTimeout(r, 25));
          }
          await new Promise((r) => setTimeout(r, 60));
          const timecodeAfterScrub = document.querySelector('[data-testid="motion-timecode"]')?.textContent?.trim() ?? '';
          const playheadPctAfterKeyboard = parseFloat(
            document.querySelector('.mt-playhead-cap')?.style?.left ?? 'NaN',
          );

          const scrubTrackRatio = async (ratio) => {
            const trackEl = document.querySelector('.mt-ruler-track');
            const rect = trackEl.getBoundingClientRect();
            const clientX = rect.left + rect.width * ratio;
            const clientY = rect.top + rect.height / 2;
            ruler.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true,
              clientX,
              clientY,
              pointerId: 7,
            }));
            window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 7 }));
            await new Promise((r) => setTimeout(r, 40));
            return {
              timecode: document.querySelector('[data-testid="motion-timecode"]')?.textContent?.trim() ?? '',
              playheadPct: parseFloat(document.querySelector('.mt-playhead-cap')?.style?.left ?? 'NaN'),
            };
          };

          const scrubStart = await scrubTrackRatio(0);
          const scrubMid = await scrubTrackRatio(0.5);
          const scrubEnd = await scrubTrackRatio(1);

          // Verify scrub accuracy when ruler has asymmetric/extra padding
          const prevRulerPadding = ruler.style.padding;
          ruler.style.padding = '0 40px';
          await new Promise((r) => setTimeout(r, 30));
          const scrubPaddedMid = await scrubTrackRatio(0.5);
          ruler.style.padding = prevRulerPadding;

          // Verify scrub accuracy after timeline dock resizes
          const prevDockWidth = dock.style.width;
          dock.style.width = '760px';
          await new Promise((r) => setTimeout(r, 30));
          const scrubResizedMid = await scrubTrackRatio(0.5);
          dock.style.width = prevDockWidth;
          await new Promise((r) => setTimeout(r, 30));

          // Select first keyframe to open inspector strip
          const firstKf = document.querySelector('.mt-keyframe');
          firstKf?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 400, clientY: 720, pointerId: 1 }));
          window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
          await new Promise((r) => setTimeout(r, 40));
          const hasEasingSelect = Boolean(document.querySelector('[aria-label="Keyframe easing curve"]'));

          // Launch Live Preview from Motion Timeline More menu and confirm @keyframes CSS
          const moreBtn = document.querySelector('[data-testid="motion-more-btn"]');
          moreBtn?.click();
          const moreMenuDeadline = Date.now() + 2000;
          while (Date.now() < moreMenuDeadline && !document.querySelector('[data-testid="motion-more-menu"]')) {
            await new Promise((r) => setTimeout(r, 25));
          }
          const previewItem = Array.from(
            document.querySelectorAll('[data-testid="motion-more-menu"] [role="menuitem"]'),
          ).find((el) => el.textContent?.includes('Test in Live Preview'));
          previewItem?.click();
          const previewDeadline = Date.now() + 5000;
          while (Date.now() < previewDeadline && !document.querySelector('.live-preview-iframe')) {
            await new Promise((r) => setTimeout(r, 50));
          }
          const srcdoc = document.querySelector('.live-preview-iframe')?.getAttribute('srcdoc') ?? '';

          return {
            legacyToggleExists,
            animToggleExists,
            timelineInDesignMode,
            shellHasLegacyClassInitial,
            shellHasLegacyClassInAnim,
            dockedInsideAnimationWorkspace: Boolean(dock),
            totalTimelineInstances,
            defaultStageShare,
            defaultTimelineShare,
            timelineHeightBefore: timelineRectBefore.height,
            timelineHeightAfterDrag,
            trackCount,
            initialKeyframes,
            clipLabel,
            timecodeAfterScrub,
            playheadPctAfterKeyboard,
            scrubStart,
            scrubMid,
            scrubEnd,
            scrubPaddedMid,
            scrubResizedMid,
            hasEasingSelect,
            hasKeyframesCss: srcdoc.includes('@keyframes folio-kf-'),
            hasReducedMotionGuard: srcdoc.includes('prefers-reduced-motion: reduce'),
          };
        `);

        expect(motionResult.legacyToggleExists).toBe(false);
        expect(motionResult.animToggleExists).toBe(true);
        expect(motionResult.timelineInDesignMode).toBe(false);
        expect(motionResult.shellHasLegacyClassInitial).toBe(false);
        expect(motionResult.shellHasLegacyClassInAnim).toBe(false);
        expect(motionResult.dockedInsideAnimationWorkspace).toBe(true);
        expect(motionResult.totalTimelineInstances).toBe(1);
        expect(motionResult.defaultStageShare).toBeGreaterThanOrEqual(0.80);
        expect(motionResult.defaultStageShare).toBeLessThanOrEqual(0.94);
        expect(motionResult.defaultTimelineShare).toBeGreaterThanOrEqual(0.06);
        expect(motionResult.defaultTimelineShare).toBeLessThanOrEqual(0.18);
        expect(motionResult.timelineHeightAfterDrag).toBeGreaterThan(motionResult.timelineHeightBefore * 2);
        expect(motionResult.trackCount).toBeGreaterThanOrEqual(4);
        expect(motionResult.initialKeyframes).toBeGreaterThanOrEqual(8);
        expect(motionResult.clipLabel).toContain('Hero Entrance');
        expect(motionResult.timecodeAfterScrub).toContain('0.40s');
        expect(motionResult.playheadPctAfterKeyboard).toBeCloseTo((400 / 1200) * 100, 1);
        expect(motionResult.scrubStart.timecode).toContain('0.00s');
        expect(motionResult.scrubStart.playheadPct).toBeCloseTo(0, 1);
        expect(motionResult.scrubMid.timecode).toContain('0.60s');
        expect(motionResult.scrubMid.playheadPct).toBeCloseTo(50, 1);
        expect(motionResult.scrubEnd.timecode).toContain('1.20s');
        expect(motionResult.scrubEnd.playheadPct).toBeCloseTo(100, 1);
        expect(motionResult.scrubPaddedMid.timecode).toContain('0.60s');
        expect(motionResult.scrubPaddedMid.playheadPct).toBeCloseTo(50, 1);
        expect(motionResult.scrubResizedMid.timecode).toContain('0.60s');
        expect(motionResult.scrubResizedMid.playheadPct).toBeCloseTo(50, 1);
        expect(motionResult.hasEasingSelect).toBe(true);
        expect(motionResult.hasKeyframesCss).toBe(true);
        expect(motionResult.hasReducedMotionGuard).toBe(true);
        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await browser.cleanup();
      }
    },
    30000,
  );


  it(
    'drags a child in a nested rotated/sheared Grid and emits its diagonal fractional snap guide',
    async () => {
      expect(chromium, 'Chromium binary is required for browser acceptance').toBeTruthy();
      expect(sharedServer, 'Shared Vite server must be running').toBeTruthy();
      const browser = await launchChromium(sharedServer.url);
      try {
        const result = await browser.evalJs(`
          const [
            factory,
            layers,
            canvasHelpers,
            snappingGeometry,
            selectTools,
            toolTypes,
          ] = await Promise.all([
            import('./src/core/document/factory.ts'),
            import('./src/core/document/layers.ts'),
            import('./src/engines/canvas/canvasHelpers.ts'),
            import('./src/engines/canvas/snapping/snappingGeometry.ts'),
            import('./src/engines/canvas/tools/select.ts'),
            import('./src/engines/canvas/tools/types.ts'),
          ]);

          const outer = {
            ...factory.createFrameNode(40, 30, 520, 380),
            id: 'browser-rotated-outer',
            scaleX: 1.6,
            scaleY: 0.8,
          };
          const grid = {
            ...factory.createFrameNode(150, 120, 260, 200),
            id: 'browser-rotated-grid',
            parentId: outer.id,
            rotation: 30,
            layout: {
              mode: 'grid',
              direction: 'row',
              gap: 20,
              columnGap: 20,
              rowGap: 16,
              gridColumns: 2,
              padding: { top: 10, right: 10, bottom: 10, left: 10 },
            },
          };
          const firstColumnWidth = (grid.width - 20 - 20) / 2;
          const fractionalX = grid.x + 10 + firstColumnWidth / 4;
          const moving = {
            ...factory.createRectNode(),
            id: 'browser-rotated-moving',
            parentId: grid.id,
            x: fractionalX + 2,
            y: grid.y + 14,
            width: 30,
            height: 24,
            layoutChild: { position: 'absolute' },
          };
          const nodes = [outer, grid, moving];
          const nodeById = new Map(nodes.map((node) => [node.id, node]));
          const geometry = snappingGeometry.getNodeWorldGeometry(moving, nodeById);
          const pointer = geometry.center;
          const doc = {
            id: 'browser-frame-snap-doc',
            name: 'Browser Frame Snap',
            width: 1200,
            height: 900,
            background: '#fff',
            nodes,
          };
          const layerStates = layers.getEffectiveLayerStates(nodes);
          const spatialIndex = canvasHelpers.buildSpatialIndexForNodes(nodes, nodeById);
          const context = {
            document: doc,
            canvasNodes: nodes,
            selectableNodes: nodes,
            otherNodes: nodes,
            selectedNodeIds: [],
            selectedNodes: [],
            selectionBounds: null,
            zoom: 1,
            pan: { x: 0, y: 0 },
            viewportWidth: 1200,
            effectiveDocWidth: 1200,
            canvasUnitsPerPixel: 1,
            spatialIndex,
            staticNodeById: nodeById,
            layerStates,
            session: null,
            workspace: 'main',
            toolOptions: toolTypes.DEFAULT_CANVAS_TOOL_OPTIONS,
          };
          const makePointer = (point, targetNodeId = null) => ({
            pointerId: 1,
            button: 0,
            point,
            clientX: point.x,
            clientY: point.y,
            viewportAnchor: point,
            targetNodeId,
            resizeHandle: null,
            rotateHandle: false,
            anchorHit: null,
            smartHandleHit: null,
            detail: 1,
            shiftKey: false,
            altKey: false,
            ctrlKey: false,
            metaKey: false,
          });

          const down = selectTools.selectTool.onPointerDown(
            makePointer(pointer, moving.id),
            context,
          );
          if (!down.session) throw new Error('Select Tool did not begin a drag session');
          const moved = selectTools.selectTool.onPointerMove(
            makePointer({ x: pointer.x + 0.5, y: pointer.y }),
            { ...context, session: down.session },
          );
          const guide = moved.guides?.find(
            (item) => item.axis === 'diagonal' &&
              item.kind === 'fractional' &&
              item.label?.startsWith('Grid C1 ·'),
          );
          if (!guide) {
            return {
              guideFound: false,
              availableGuides: moved.guides?.map((item) => ({
                axis: item.axis, kind: item.kind, label: item.label,
              })) ?? [],
            };
          }
          return {
            guideFound: true,
            guideAxis: guide.axis,
            guideLabel: guide.label,
            x1: guide.x1,
            y1: guide.y1,
            x2: guide.x2,
            y2: guide.y2,
            markerX: guide.marker?.x,
            markerY: guide.marker?.y,
          };
        `);

        expect(result.guideFound, JSON.stringify(result)).toBe(true);
        expect(result.guideAxis).toBe('diagonal');
        expect(result.guideLabel.startsWith('Grid C1 ·')).toBe(true);
        expect(Number.isFinite(result.x1)).toBe(true);
        expect(Number.isFinite(result.y1)).toBe(true);
        expect(Number.isFinite(result.x2)).toBe(true);
        expect(Number.isFinite(result.y2)).toBe(true);
        expect(Math.hypot(result.x2 - result.x1, result.y2 - result.y1)).toBeGreaterThan(100);
        expect(Number.isFinite(result.markerX)).toBe(true);
        expect(Number.isFinite(result.markerY)).toBe(true);
      } finally {
        await browser.cleanup();
      }
    },
    30000,
  );



  it(
    'verifies real mouse resize and whole-object Path/Line drag snapping in nested Frames with IndexedDB persistence',
    async () => {
      expect(chromium, 'Chromium binary is required for resize snapping acceptance').toBeTruthy();
      expect(sharedServer, 'Shared Vite server must be running').toBeTruthy();
      const browser = await launchChromium(sharedServer.url);

      const zeroPadding = { top: 0, right: 0, bottom: 0, left: 0 };
      const makeScope = (id, x, transform = {}, y = 80, width = 600, height = 420) => ({
        ...createFrameNode(x, y, width, height),
        id,
        name: id,
        ...transform,
        layout: { mode: 'none', direction: 'row', gap: 0, padding: zeroPadding },
      });
      const makeGrid = (id, parentId, x = 120, y = 110, width = 360, height = 220) => ({
        ...createFrameNode(x, y, width, height),
        id,
        name: id,
        parentId,
        layoutChild: { position: 'absolute' },
        layout: {
          mode: 'grid',
          direction: 'row',
          gap: 20,
          columnGap: 20,
          rowGap: 20,
          gridColumns: 2,
          padding: zeroPadding,
        },
      });
      const makeMovingFrame = (id, parentId) => ({
        ...createFrameNode(220, 150, 68, 50),
        id,
        name: id,
        parentId,
        layoutChild: { position: 'absolute' },
        layout: { mode: 'none', direction: 'row', gap: 0, padding: zeroPadding },
      });

      const standardScope = makeScope('e2e-resize-standard-scope', 60);
      const standardGrid = makeGrid('e2e-resize-standard-grid', standardScope.id);
      const standardMoving = makeMovingFrame('e2e-resize-standard-moving', standardScope.id);
      // Each drag case uses its own wide nested Grid and a separate vertical
      // lane. The 1080px Grid keeps neighboring fractional marks (1/4 vs 1/3,
      // 2/3 vs 3/4) far enough apart that the subject's opposite edge cannot
      // steal the snap. Non-overlapping lanes also preserve real pointer hit tests.
      const shapeScope = makeScope('e2e-grid-shape-outer-scope', 60, {}, 520, 1120, 110);
      const shapeGrid = makeGrid('e2e-grid-shape-scope', shapeScope.id, 80, 530, 1080, 90);
      const pathScope = makeScope('e2e-grid-path-outer-scope', 60, {}, 650, 1120, 110);
      const pathGrid = makeGrid('e2e-grid-path-scope', pathScope.id, 80, 660, 1080, 90);
      const lineScope = makeScope('e2e-grid-line-outer-scope', 60, {}, 780, 1120, 110);
      const lineGrid = makeGrid('e2e-grid-line-scope', lineScope.id, 80, 790, 1080, 90);
      const affineScope = makeScope('e2e-resize-affine-scope', 720, {
        rotation: 14,
        scaleX: 1.1,
        scaleY: 0.9,
      });
      const affineGrid = makeGrid('e2e-resize-affine-grid', affineScope.id);
      const affineMoving = makeMovingFrame('e2e-resize-affine-moving', affineScope.id);
      // Nested Frame children store document/canvas coordinates, not parent-local offsets.
      const shapeColumnWidth = (shapeGrid.width - shapeGrid.layout.columnGap) / 2;
      const shapeQuarterX = shapeGrid.x + shapeColumnWidth / 4;
      const pathColumnWidth = (pathGrid.width - pathGrid.layout.columnGap) / 2;
      const pathThreeQuarterX = pathGrid.x + pathColumnWidth + pathGrid.layout.columnGap + (pathColumnWidth * 3) / 4;
      const lineColumnWidth = (lineGrid.width - lineGrid.layout.columnGap) / 2;
      const lineHalfX = lineGrid.x + lineColumnWidth / 2;
      const standardDragShape = {
        ...createRectNode(9001),
        id: 'e2e-grid-drag-snap-shape',
        name: 'E2E Grid Drag Snap Shape',
        parentId: shapeGrid.id,
        x: shapeQuarterX - 24 / 2 + 60,
        y: shapeGrid.y + 14,
        width: 24,
        height: 24,
        layoutChild: { position: 'absolute' },
      };
      const standardDragPath = {
        ...createPolygonNode(0, 0, 36, 34, 3),
        id: 'e2e-grid-drag-snap-path',
        name: 'E2E Grid Drag Snap Path',
        parentId: pathGrid.id,
        x: pathThreeQuarterX - 36 / 2 + 60,
        y: pathGrid.y + 14,
        layoutChild: { position: 'absolute' },
      };
      // Fractional Grid guides snap the selection's horizontal center. Place each
      // whole-object fixture so a -10 world-unit drag lands that center on its target
      // fraction; comparing the node's left edge directly to the guide was incorrect.
      const standardDragLine = {
        ...createLineNode(0, 0, 42, 28, { stroke: '#111111', strokeWidth: 6 }),
        id: 'e2e-grid-drag-snap-line',
        name: 'E2E Grid Drag Snap Line',
        parentId: lineGrid.id,
        x: lineHalfX - 42 / 2 + 60,
        y: lineGrid.y + 14,
        layoutChild: { position: 'absolute' },
      };
      const sceneNodes = [
        standardScope,
        standardGrid,
        standardMoving,
        shapeScope,
        shapeGrid,
        pathScope,
        pathGrid,
        lineScope,
        lineGrid,
        standardDragShape,
        standardDragPath,
        standardDragLine,
        affineScope,
        affineGrid,
        affineMoving,
      ];
      const nodeById = new Map(sceneNodes.map((node) => [node.id, node]));
      // The 1/4 point of Grid gap C1 is local x=295. The frame starts at x=288;
      // the affine drag lands on that quarter point so 1/4 is the nearest fractional guide.
      const standardTarget = applyMatrixToPoint(
        computeNodeWorldMatrix(standardMoving, nodeById),
        { x: 296, y: 175 },
      );
      const affineTarget = applyMatrixToPoint(
        computeNodeWorldMatrix(affineMoving, nodeById),
        { x: 295, y: 175 },
      );

      const readPersistedNodes = () => browser.evaluate(`(async () => {
        const open = indexedDB.open('folio-studio');
        const db = await new Promise((resolve, reject) => {
          open.onsuccess = () => resolve(open.result);
          open.onerror = () => reject(open.error || new Error('IndexedDB open failed'));
        });
        const tx = db.transaction(['projects', 'app-state'], 'readonly');
        const projectsRequest = tx.objectStore('projects').getAll();
        const activeRequest = tx.objectStore('app-state').get('active-project');
        let all = [];
        let activePointer = null;
        projectsRequest.onsuccess = () => { all = projectsRequest.result || []; };
        activeRequest.onsuccess = () => { activePointer = activeRequest.result ?? null; };
        await new Promise((resolve, reject) => {
          tx.oncomplete = resolve;
          tx.onerror = () => reject(tx.error || new Error('IndexedDB read failed'));
          tx.onabort = () => reject(tx.error || new Error('IndexedDB read aborted'));
        });
        db.close();
        const roots = all.filter((item) => item?.metadata?.id &&
          item.metadata.id !== 'folio-component-canvas' && !item.metadata.id.startsWith('folio-page-'));
        const activeProjectId = activePointer && typeof activePointer.projectId === 'string'
          ? activePointer.projectId : null;
        const root = (activeProjectId ? roots.find((item) => item.metadata.id === activeProjectId) : null)
          ?? roots.sort((left, right) => Date.parse(right.metadata.updatedAt || '') - Date.parse(left.metadata.updatedAt || ''))[0];
        return root?.pages?.find((page) => page.id === root.activePageId)?.document?.nodes ?? [];
      })()`);


      const waitUntil = async (description, read, predicate, timeoutMs = 12000) => {
        const deadline = Date.now() + timeoutMs;
        let latest;
        while (Date.now() < deadline) {
          latest = await read();
          if (predicate(latest)) return latest;
          await delay(60);
        }
        const diagnostics = await browser.diagnostics().catch((diagnosticError) => ({
          diagnosticsError: String(diagnosticError),
        }));
        throw new Error(
          `Timed out waiting for ${description}; last value: ${JSON.stringify(latest)}; diagnostics: ${JSON.stringify(diagnostics)}`,
        );
      };

      const dragEastHandle = async (nodeId, targetWorld) => {
        await browser.evaluate(`(() => {
          const id = ${JSON.stringify(nodeId)};
          const rows = Array.from(document.querySelectorAll('.layer-row'));
          const row = rows.find((item) => {
            const title = item.getAttribute('title') || '';
            return title.includes('(' + id + ')');
          });
          if (!row) throw new Error('Layer row not found for resize target: ' + id);
          row.click();
        })()`);
        await waitUntil(
          `Frame ${nodeId} selected in Layers with resize handles`,
          () => browser.evaluate(`(() => {
            const id = ${JSON.stringify(nodeId)};
            const selectedRows = Array.from(document.querySelectorAll('.layer-row.selected'));
            const selected = selectedRows.some((item) => {
              const title = item.getAttribute('title') || '';
              return title.includes('(' + id + ')');
            });
            const eastHandle = Boolean(document.querySelector('svg.artboard [data-resize-handle="e"]'));
            return selected && eastHandle;
          })()`),
          Boolean,
        );
        const handle = await waitUntil(
          `east resize handle for ${nodeId}`,
          () => browser.evaluate(`(() => {
            const element = document.querySelector('svg.artboard [data-resize-handle="e"]');
            if (!element) return null;
            const rect = element.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            const topElement = document.elementFromPoint(x, y);
            const stack = document.elementsFromPoint(x, y).slice(0, 6).map((item) => ({
              tag: item.tagName.toLowerCase(),
              className: typeof item.className === 'string' ? item.className : item.getAttribute('class'),
              resizeHandle: item.getAttribute('data-resize-handle'),
              nodeId: item.getAttribute('data-node-id'),
              pointerEvents: getComputedStyle(item).pointerEvents,
            }));
            const hit = topElement?.closest('[data-resize-handle]')?.getAttribute('data-resize-handle') ?? null;
            const svg = element.ownerSVGElement;
            const svgRect = svg?.getBoundingClientRect();
            return {
              x, y, hit,
              handleRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height },
              handlePointerEvents: getComputedStyle(element).pointerEvents,
              svgRect: svgRect ? { left: svgRect.left, top: svgRect.top, right: svgRect.right, bottom: svgRect.bottom } : null,
              scroll: (() => {
                const area = svg?.closest('.canvas-scroll-area');
                return area ? { left: area.scrollLeft, top: area.scrollTop, rect: (() => {
                  const r = area.getBoundingClientRect();
                  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
                })() } : null;
              })(),
              stack,
            };
          })()`),
          (value) => Boolean(value?.x && value?.y && value.hit === 'e'),
        );
        const end = await browser.evaluate(`((world) => {
          const svg = document.querySelector('svg.artboard');
          const matrix = svg?.getScreenCTM();
          if (!svg || !matrix) throw new Error('Canvas SVG screen matrix unavailable');
          const point = svg.createSVGPoint();
          point.x = world.x;
          point.y = world.y;
          const screen = point.matrixTransform(matrix);
          return { x: screen.x, y: screen.y };
        })(${JSON.stringify(targetWorld)})`);

        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: handle.x, y: handle.y, button: 'none', buttons: 0,
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: handle.x, y: handle.y, button: 'left', buttons: 1, clickCount: 1,
        });
        for (let step = 1; step <= 6; step += 1) {
          const t = step / 6;
          await browser.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: handle.x + (end.x - handle.x) * t,
            y: handle.y + (end.y - handle.y) * t,
            button: 'left',
            buttons: 1,
          });
          await delay(24);
        }
        await browser.evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
        const guides = await waitUntil(
          `fractional Grid gap guide during resize of ${nodeId}`,
          () => browser.evaluate(`(() => ({
            labels: Array.from(document.querySelectorAll('svg.artboard .canvas-guide-chip.is-fractional'))
              .map((chip) => chip.textContent?.trim() ?? ''),
            diagonal: Boolean(document.querySelector('svg.artboard .canvas-guide[data-guide-axis="diagonal"][data-guide-kind="fractional"]')),
            axial: Boolean(document.querySelector('svg.artboard .canvas-guide[data-guide-axis="x"][data-guide-kind="fractional"]')),
            selectedOutline: Boolean(document.querySelector('svg.artboard .canvas-selection-outline')),
            resizeHandles: Array.from(document.querySelectorAll('svg.artboard [data-resize-handle]'))
              .map((element) => element.getAttribute('data-resize-handle')),
            activeEastHandle: (() => {
              const element = document.querySelector('svg.artboard [data-resize-handle="e"]');
              if (!element) return null;
              const rect = element.getBoundingClientRect();
              return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
            })(),
            liveNode: (() => {
              const id = "e2e-resize-affine-moving";
              const element = Array.from(document.querySelectorAll('svg.artboard [data-node-id]'))
                .find((item) => item.getAttribute('data-node-id') === id);
              if (!element) return null;
              const box = typeof element.getBBox === 'function' ? element.getBBox() : null;
              return {
                tag: element.tagName.toLowerCase(),
                className: element.getAttribute('class'),
                transform: element.getAttribute('transform'),
                box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
                outer: element.outerHTML.slice(0, 500),
              };
            })(),
            allGuideLines: Array.from(document.querySelectorAll('svg.artboard .canvas-guide'))
              .map((element) => ({
                axis: element.getAttribute('data-guide-axis'),
                kind: element.getAttribute('data-guide-kind'),
                label: element.parentElement?.querySelector('.canvas-guide-chip')?.textContent?.trim() ?? '',
              })),
          }))()`),
          (value) => value?.labels?.includes('Grid gap C1 · 1/4') ?? false,
          1800,
        );
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: end.x, y: end.y, button: 'left', buttons: 0, clickCount: 1,
        });
        return guides;
      };

      const dragObjectToSnap = async (nodeId, worldDx, expectedGuideLabel) => {
        // Bring the intended object into the Canvas scroll viewport before
        // hit-testing. Native screen coordinates outside the viewport cannot
        // be dragged, even when the corresponding SVG node is mounted.
        await browser.evaluate(\`(() => {
          const id = \${JSON.stringify(nodeId)};
          const element = Array.from(document.querySelectorAll('svg.artboard [data-node-id]'))
            .find((item) => item.getAttribute('data-node-id') === id);
          const svg = element?.ownerSVGElement ?? null;
          const scroll = svg?.closest('.canvas-scroll-area');
          if (!element || !scroll) throw new Error('Canvas node or scroll viewport is missing for ' + id);
          const rect = element.getBoundingClientRect();
          const bounds = scroll.getBoundingClientRect();
          const visibleTop = bounds.top + scroll.clientTop;
          const visibleBottom = visibleTop + scroll.clientHeight;
          const visibleLeft = bounds.left + scroll.clientLeft;
          const visibleRight = visibleLeft + scroll.clientWidth;
          let deltaY = 0;
          let deltaX = 0;
          if (rect.top < visibleTop) deltaY = rect.top - visibleTop;
          else if (rect.bottom > visibleBottom) deltaY = rect.bottom - visibleBottom;
          if (rect.left < visibleLeft) deltaX = rect.left - visibleLeft;
          else if (rect.right > visibleRight) deltaX = rect.right - visibleRight;
          if (Math.abs(deltaY) > 0.1 || Math.abs(deltaX) > 0.1) {
            scroll.scrollTop = Math.max(0, Math.min(
              scroll.scrollHeight - scroll.clientHeight,
              scroll.scrollTop + deltaY,
            ));
            scroll.scrollLeft = Math.max(0, Math.min(
              scroll.scrollWidth - scroll.clientWidth,
              scroll.scrollLeft + deltaX,
            ));
            scroll.dispatchEvent(new Event('scroll'));
          }
        })()\`);
        await waitUntil(
          \`canvas node \${nodeId} is inside the visible scroll viewport\`,
          () => browser.evaluate(\`(() => {
            const id = \${JSON.stringify(nodeId)};
            const element = Array.from(document.querySelectorAll('svg.artboard [data-node-id]'))
              .find((item) => item.getAttribute('data-node-id') === id);
            const svg = element?.ownerSVGElement ?? null;
            const scroll = svg?.closest('.canvas-scroll-area');
            if (!element || !scroll) return false;
            const rect = element.getBoundingClientRect();
            const bounds = scroll.getBoundingClientRect();
            const top = bounds.top + scroll.clientTop;
            const bottom = top + scroll.clientHeight;
            const left = bounds.left + scroll.clientLeft;
            const right = left + scroll.clientWidth;
            return rect.width > 0 && rect.height > 0
              && rect.top >= top - 1 && rect.bottom <= bottom + 1
              && rect.left >= left - 1 && rect.right <= right + 1;
          })()\`),
          Boolean,
          3000,
        );
        // Start from an unselected object so its fixed-size resize handles do not cover
        // the entire hit area at test zoom. Pointerdown selects and starts the move session.
        // Shift is held only during movement to isolate horizontal fractional snapping.
        let previousRect = null;
        let stableRectSamples = 0;
        const start = await waitUntil(
          `stable visible canvas node ${nodeId} and screen hit target`,
          () => browser.evaluate(`(() => {
            const id = ${JSON.stringify(nodeId)};
            const element = Array.from(document.querySelectorAll('svg.artboard [data-node-id]'))
              .find((item) => item.getAttribute('data-node-id') === id);
            const svg = element?.ownerSVGElement ?? document.querySelector('svg.artboard');
            const matrix = svg?.getScreenCTM();
            if (!element || !matrix) return null;
            const rect = element.getBoundingClientRect();
            // Use the actual painted shape hit, not just its SVG group's AABB center:
            // thin diagonal Lines and non-rectangular Paths may not occupy that center.
            const ratios = [0.5, 0.35, 0.65, 0.2, 0.8, 0.125, 0.875];
            let hitPoint = null;
            let samplesChecked = 0;
            for (const ry of ratios) {
              for (const rx of ratios) {
                samplesChecked += 1;
                const x = rect.left + rect.width * rx;
                const y = rect.top + rect.height * ry;
                const hit = document.elementFromPoint(x, y);
                if (hit?.closest('[data-node-id]')?.getAttribute('data-node-id') === id) {
                  hitPoint = { x, y, ratioX: rx, ratioY: ry };
                  break;
                }
              }
              if (hitPoint) break;
            }
            const centerX = rect.left + rect.width / 2;
            const centerY = rect.top + rect.height / 2;
            const centerStack = document.elementsFromPoint(centerX, centerY).slice(0, 6).map((item) => ({
              tag: item.tagName?.toLowerCase() ?? '',
              nodeId: item.closest?.('[data-node-id]')?.getAttribute('data-node-id') ?? null,
              className: item.getAttribute?.('class') ?? '',
              pointerEvents: getComputedStyle(item).pointerEvents,
            }));
            return {
              x: hitPoint?.x ?? centerX,
              y: hitPoint?.y ?? centerY,
              worldXToScreen: matrix.a,
              screenMatrix: { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f },
              hitNodeId: hitPoint ? id : null,
              hitPoint,
              samplesChecked,
              centerStack,
              rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
            };
          })()`),
          (value) => {
            if (!value || !Number.isFinite(value.x) || !Number.isFinite(value.y) ||
                Math.abs(value.worldXToScreen) <= 0.001 || value.hitNodeId !== nodeId) {
              previousRect = null;
              stableRectSamples = 0;
              return false;
            }
            const rect = value.rect;
            const same = previousRect &&
              Math.abs(previousRect.left - rect.left) < 0.1 &&
              Math.abs(previousRect.top - rect.top) < 0.1 &&
              Math.abs(previousRect.width - rect.width) < 0.1 &&
              Math.abs(previousRect.height - rect.height) < 0.1;
            stableRectSamples = same ? stableRectSamples + 1 : 0;
            previousRect = rect;
            return stableRectSamples >= 2;
          },
          4000,
        );
        await browser.evaluate(`(() => {
          window.__folioDragEvents = [];
          const svg = document.querySelector('svg.artboard');
          if (!svg || window.__folioDragRecorderInstalled) return;
          window.__folioDragRecorderInstalled = true;
          for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
            svg.addEventListener(type, (event) => {
              window.__folioDragEvents.push({
                type,
                pointerId: event.pointerId,
                buttons: event.buttons,
                button: event.button,
                clientX: event.clientX,
                clientY: event.clientY,
                targetNodeId: event.target?.closest?.('[data-node-id]')?.getAttribute('data-node-id') ?? null,
                targetTag: event.target?.tagName?.toLowerCase() ?? '',
              });
            }, true);
          }
        })()`);
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: start.x, y: start.y, button: 'none', buttons: 0,
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1,
        });
        await waitUntil(
          `real mouse hit-test selects ${nodeId}`,
          () => browser.evaluate(`(() => Array.from(document.querySelectorAll('.layer-row.selected'))
            .some((row) => (row.getAttribute('title') || '').includes('(' + ${JSON.stringify(nodeId)} + ')')) )()`),
          Boolean,
          2500,
        );
        // Keep a real hit-tested Canvas drag. Shift is held during movement so the
        // intended horizontal snap test cannot be contaminated by viewport reflow on
        // pointerdown; use a 60-unit move so the horizontal axis is unambiguously dominant.
        const endX = start.x + worldDx * start.worldXToScreen;
        for (let step = 1; step <= 6; step += 1) {
          const t = step / 6;
          await browser.send('Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: start.x + (endX - start.x) * t,
            y: start.y,
            button: 'left',
            buttons: 1,
            modifiers: 8,
          });
          await delay(24);
        }

        let guides;
        try {
          guides = await waitUntil(
          `Frame-local fractional Grid guide ${expectedGuideLabel} during real mouse drag of ${nodeId}`,
          () => browser.evaluate(`(() => {
            const svg = document.querySelector('svg.artboard');
            const element = Array.from(document.querySelectorAll('svg.artboard [data-node-id]'))
              .find((item) => item.getAttribute('data-node-id') === ${JSON.stringify(nodeId)});
            const rect = element?.getBoundingClientRect();
            const matrix = svg?.getScreenCTM();
            const selectedRows = Array.from(document.querySelectorAll('.layer-row.selected'))
              .map((row) => row.getAttribute('title') || '');
            const outline = svg?.querySelector('.canvas-selection-outline');
            const outlineBox = outline?.getBBox?.();
            return {
              labels: Array.from(document.querySelectorAll('svg.artboard .canvas-guide-chip.is-fractional'))
                .map((chip) => chip.textContent?.trim() ?? ''),
              fractionalGuideCount: document.querySelectorAll('svg.artboard .canvas-guide[data-guide-kind="fractional"]').length,
              guideDetails: Array.from(document.querySelectorAll('svg.artboard .canvas-guides-layer .canvas-guide')).map((guide) => ({
                kind: guide.getAttribute('data-guide-kind'),
                axis: guide.getAttribute('data-guide-axis'),
                position: guide.getAttribute('data-guide-axis') === 'x' ? guide.getAttribute('x1') : guide.getAttribute('y1'),
                label: guide.parentElement?.querySelector('.canvas-guide-chip text')?.textContent?.trim() ?? null,
              })),
              guideChips: Array.from(document.querySelectorAll('svg.artboard .canvas-guides-layer .canvas-guide-chip')).map((chip) => ({
                className: chip.getAttribute('class'),
                label: chip.querySelector('text')?.textContent?.trim() ?? null,
              })),
              toolSession: svg ? {
                kind: svg.getAttribute('data-tool-session-kind'),
                mode: svg.getAttribute('data-tool-session-mode'),
                nodeIds: svg.getAttribute('data-tool-session-node-ids'),
                previewNodeIds: svg.getAttribute('data-preview-node-ids'),
                guideCount: svg.getAttribute('data-guide-count'),
                pointerCaptured: svg.getAttribute('data-pointer-captured'),
              } : null,
              pointerEvents: (window.__folioDragEvents || []).slice(-16),
              selectedRows,
              node: element ? {
                tag: element.tagName.toLowerCase(),
                transform: element.getAttribute('transform'),
                rect: rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : null,
                box: (() => { const b = element.getBBox?.(); return b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null; })(),
                outerHTML: element.outerHTML.slice(0, 280),
              } : null,
              svgMatrix: matrix ? { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f } : null,
              outline: outlineBox ? { x: outlineBox.x, y: outlineBox.y, width: outlineBox.width, height: outlineBox.height } : null,
            };
          })()`),
          (value) => value?.labels?.includes(expectedGuideLabel) ?? false,
          2500,
          );
        } catch (error) {
          const diagnostic = await browser.evaluate(`(() => {
            const svg = document.querySelector('svg.artboard');
            const describeNode = (id) => {
              const element = Array.from(document.querySelectorAll('svg.artboard [data-node-id]'))
                .find((item) => item.getAttribute('data-node-id') === id);
              if (!element) return null;
              const rect = element.getBoundingClientRect();
              const box = element.getBBox?.();
              const matrix = element.getScreenCTM?.();
              return {
                id,
                tag: element.tagName.toLowerCase(),
                parentNodeId: element.parentElement?.closest?.('[data-node-id]')?.getAttribute('data-node-id') ?? null,
                rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
                box: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null,
                screenMatrix: matrix ? { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f } : null,
                outerHTML: element.outerHTML.slice(0, 700),
              };
            };
            return {
              pointerEvents: (window.__folioDragEvents || []).slice(-30),
              selectedRows: Array.from(document.querySelectorAll('.layer-row.selected'))
                .map((row) => row.getAttribute('title') || ''),
              toolSession: svg ? {
                kind: svg.getAttribute('data-tool-session-kind'),
                mode: svg.getAttribute('data-tool-session-mode'),
                nodeIds: svg.getAttribute('data-tool-session-node-ids'),
                previewNodeIds: svg.getAttribute('data-preview-node-ids'),
                guideCount: svg.getAttribute('data-guide-count'),
                pointerCaptured: svg.getAttribute('data-pointer-captured'),
              } : null,
              node: describeNode(${JSON.stringify(nodeId)}),
              grid: describeNode('e2e-resize-standard-grid'),
              scope: describeNode('e2e-resize-standard-scope'),
              guideDetails: Array.from(document.querySelectorAll('svg.artboard .canvas-guides-layer .canvas-guide')).map((guide) => ({
                kind: guide.getAttribute('data-guide-kind'),
                axis: guide.getAttribute('data-guide-axis'),
                label: guide.parentElement?.querySelector('.canvas-guide-chip text')?.textContent?.trim() ?? null,
              })),
              guideLabels: Array.from(document.querySelectorAll('svg.artboard .canvas-guide-chip'))
                .map((chip) => chip.textContent?.trim() ?? ''),
              svgMatrix: (() => {
                const matrix = svg?.getScreenCTM();
                return matrix ? { a: matrix.a, b: matrix.b, c: matrix.c, d: matrix.d, e: matrix.e, f: matrix.f } : null;
              })(),
            };
          })()`);
          const persisted = await readPersistedNodes();
          const persistedFocus = persisted
            .filter((node) => [
              nodeId,
              'e2e-resize-standard-grid',
              'e2e-resize-standard-scope',
            ].includes(node.id))
            .map((node) => ({
              id: node.id,
              parentId: node.parentId ?? null,
              x: node.x,
              y: node.y,
              width: node.width,
              height: node.height,
              layout: node.layout ?? null,
              layoutChild: node.layoutChild ?? null,
            }));
          throw new Error(`${error instanceof Error ? error.message : String(error)}; drag diagnostics: ${JSON.stringify({
            expected: {
              nodeId,
              expectedGuideLabel,
              worldDx,
              shapeQuarterX,
              pathThreeQuarterX,
              lineHalfX,
            },
            diagnostic,
            persistedFocus,
          })}`);
        }
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: endX, y: start.y, button: 'left', buttons: 0, clickCount: 1, modifiers: 8,
        });
        return guides;
      };

      try {
        await waitForStudioHydrated(browser, '.app-shell');
        await waitUntil(
          'initial project autosave',
          () => browser.evaluate(`Boolean(document.querySelector('.app-shell')?.getAttribute('data-save-status')==='saved')`),
          Boolean,
        );

        await browser.navigateToSeedPage();
        await browser.evaluate(`(async () => {
          const nodes = ${JSON.stringify(sceneNodes)};
          const open = indexedDB.open('folio-studio');
          const db = await new Promise((resolve, reject) => {
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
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
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
          });
          const roots = all.filter((item) => item?.metadata?.id &&
            item.metadata.id !== 'folio-component-canvas' && !item.metadata.id.startsWith('folio-page-'));
          const activeProjectId = activePointer && typeof activePointer.projectId === 'string'
            ? activePointer.projectId : null;
          const root = (activeProjectId ? roots.find((item) => item.metadata.id === activeProjectId) : null)
            ?? roots.sort((left, right) => Date.parse(right.metadata.updatedAt || '') - Date.parse(left.metadata.updatedAt || ''))[0];
          if (!root) throw new Error('No active root project found for resize E2E fixture');
          store.put({
            ...root,
            // The fixture replaces every node on this page, so starter-page clips are no longer valid.
            ...(Array.isArray(root.animations)
              ? { animations: root.animations.filter((clip) => clip.pageId !== root.activePageId) }
              : {}),
            pages: root.pages.map((page) => page.id === root.activePageId
              ? { ...page, document: { ...page.document, nodes } }
              : page),
          });
          appStateStore.put({ key: 'active-project', projectId: root.metadata.id });
          await new Promise((resolve, reject) => {
            tx.oncomplete = resolve;
            tx.onerror = () => reject(tx.error);
          });
          db.close();
        })()`);

        await browser.navigate(sharedServer.url);
        await waitForStudioHydrated(browser, '.app-shell');
        await waitUntil(
          'seeded resize Frames rendered',
          () => browser.evaluate(`[\n            'e2e-resize-standard-moving',\n            'e2e-resize-affine-moving',\n          ].every((id) => Boolean(document.querySelector('svg.artboard [data-node-id="' + id + '"]')))`),
          Boolean,
        );

        const standardGuides = await dragEastHandle(standardMoving.id, standardTarget);
        expect(standardGuides.labels, JSON.stringify(standardGuides)).toContain('Grid gap C1 · 1/4');
        expect(standardGuides.axial || standardGuides.diagonal, JSON.stringify(standardGuides)).toBe(true);
        const standardSaved = await waitUntil(
          'standard Frame snapped width persisted',
          async () => (await readPersistedNodes()).find((node) => node.id === standardMoving.id)?.width,
          (width) => Number.isFinite(width) && Math.abs(width - 75) < 0.02,
        );
        expect(standardSaved).toBeCloseTo(75, 2);

        const affineGuides = await dragEastHandle(affineMoving.id, affineTarget);
        expect(affineGuides.labels, JSON.stringify(affineGuides)).toContain('Grid gap C1 · 1/4');
        expect(affineGuides.diagonal, JSON.stringify(affineGuides)).toBe(true);
        const affineSaved = await waitUntil(
          'affine Frame snapped width persisted',
          async () => (await readPersistedNodes()).find((node) => node.id === affineMoving.id)?.width,
          (width) => Number.isFinite(width) && Math.abs(width - 75) < 0.02,
        );
        expect(affineSaved).toBeCloseTo(75, 2);

        const dragGuides = await dragObjectToSnap(standardDragShape.id, -60, 'Grid C1 · 1/4');
        expect(dragGuides.labels).toContain('Grid C1 · 1/4');
        expect(dragGuides.fractionalGuideCount).toBeGreaterThan(0);
        const dragSaved = await waitUntil(
          'real mouse drag snapped the Grid child position into IndexedDB',
          async () => (await readPersistedNodes()).find((node) => node.id === standardDragShape.id)?.x,
          (x) => Number.isFinite(x) && Math.abs(x - (shapeQuarterX - standardDragShape.width / 2)) < 0.02,
        );
        expect(dragSaved).toBeCloseTo(shapeQuarterX - standardDragShape.width / 2, 2);

        const pathSavedBefore = (await readPersistedNodes()).find((node) => node.id === standardDragPath.id);
        expect(pathSavedBefore?.type).toBe('path');
        const pathGeometryBefore = JSON.stringify(pathSavedBefore?.points);
        const pathGuides = await dragObjectToSnap(standardDragPath.id, -60, 'Grid C2 · 3/4');
        expect(pathGuides.labels).toContain('Grid C2 · 3/4');
        expect(pathGuides.fractionalGuideCount).toBeGreaterThan(0);
        const pathSaved = await waitUntil(
          'whole Path object drag snapped position persisted',
          async () => (await readPersistedNodes()).find((node) => node.id === standardDragPath.id),
          (node) => Number.isFinite(node?.x) && Math.abs(node.x - (pathThreeQuarterX - standardDragPath.width / 2)) < 0.02,
        );
        expect(pathSaved.x).toBeCloseTo(pathThreeQuarterX - standardDragPath.width / 2, 2);
        const pathPersistedScene = await readPersistedNodes();
        const pathDragDiagnostic = {
          original: { x: standardDragPath.x, y: standardDragPath.y, width: standardDragPath.width, height: standardDragPath.height },
          beforeDrag: { x: pathSavedBefore?.x ?? null, y: pathSavedBefore?.y ?? null },
          saved: { x: pathSaved.x, y: pathSaved.y, width: pathSaved.width, height: pathSaved.height },
          guides: pathGuides,
          grid: pathPersistedScene.find((node) => node.id === pathGrid.id) ?? null,
          scope: pathPersistedScene.find((node) => node.id === pathScope.id) ?? null,
        };
        expect(pathSaved.y, JSON.stringify(pathDragDiagnostic)).toBeCloseTo(standardDragPath.y, 2);
        expect(JSON.stringify(pathSaved.points)).toBe(pathGeometryBefore);

        const lineSavedBefore = (await readPersistedNodes()).find((node) => node.id === standardDragLine.id);
        expect(lineSavedBefore?.type).toBe('path');
        expect(lineSavedBefore?.closed).toBe(false);
        const lineGeometryBefore = JSON.stringify(lineSavedBefore?.points);
        const lineGuides = await dragObjectToSnap(standardDragLine.id, -60, 'Grid C1 · 1/2');
        expect(lineGuides.labels).toContain('Grid C1 · 1/2');
        expect(lineGuides.fractionalGuideCount).toBeGreaterThan(0);
        const lineSaved = await waitUntil(
          'whole Line object drag snapped position persisted',
          async () => (await readPersistedNodes()).find((node) => node.id === standardDragLine.id),
          (node) => Number.isFinite(node?.x) && Math.abs(node.x - (lineHalfX - standardDragLine.width / 2)) < 0.02,
        );
        expect(lineSaved.x).toBeCloseTo(lineHalfX - standardDragLine.width / 2, 2);
        expect(lineSaved.y).toBeCloseTo(standardDragLine.y, 2);
        expect(lineSaved.closed).toBe(false);
        expect(JSON.stringify(lineSaved.points)).toBe(lineGeometryBefore);

        expect(browser.consoleErrors).toEqual([]);
        expect(browser.pageErrors).toEqual([]);
      } finally {
        await browser.cleanup();
      }
    },
    60000,
  );

});
