import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
    throw new Error('Vite did not expose its HTTP server address.');
  }
  return { url: 'http://127.0.0.1:' + address.port + '/', close: () => server.close() };
}

async function waitFor(browser, expression, description, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      if (await browser.evaluate('Boolean(' + expression + ')')) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
  }
  throw new Error(
    'Timed out waiting for ' + description +
    (lastError ? ': ' + String(lastError) : '') +
    '; console=' + JSON.stringify(browser.consoleErrors ?? []) +
    '; page=' + JSON.stringify(browser.pageErrors ?? []),
  );
}

async function key(browser, keyName, code, virtualKeyCode) {
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: keyName,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
  await browser.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: keyName,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
  });
}

async function artboardPoint(browser, selector, x, y) {
  return browser.evaluate(`(() => {
    const svg = document.querySelector(${JSON.stringify(selector)});
    if (!(svg instanceof SVGSVGElement)) throw new Error('Missing artboard: ' + ${JSON.stringify(selector)});
    const point = svg.createSVGPoint();
    point.x = ${Number(0)};
    point.y = ${Number(0)};
    const screen = (sx, sy) => {
      point.x = sx;
      point.y = sy;
      const matrix = svg.getScreenCTM();
      if (!matrix) throw new Error('Artboard has no screen CTM.');
      const mapped = point.matrixTransform(matrix);
      return { x: mapped.x, y: mapped.y };
    };
    return screen(${Number(x)}, ${Number(y)});
  })()`);
}

async function clickArtboard(browser, selector, x, y, modifiers = 0) {
  const point = await artboardPoint(browser, selector, x, y);
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: point.x,
    y: point.y,
    modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
    modifiers,
  });
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: point.x,
    y: point.y,
    button: 'left',
    clickCount: 1,
    modifiers,
  });
}

async function moveArtboardPointer(browser, selector, x, y, modifiers = 0) {
  const point = await artboardPoint(browser, selector, x, y);
  await browser.send('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: point.x,
    y: point.y,
    modifiers,
  });
}

async function focusCanvas(browser, selector) {
  const focused = await browser.evaluate(`(() => {
    const svg = document.querySelector(${JSON.stringify(selector)});
    if (!(svg instanceof SVGSVGElement)) throw new Error('Missing artboard to focus: ' + ${JSON.stringify(selector)});
    // SVG roots are not keyboard-focusable by default. Give this test surface a temporary
    // tabindex so Chromium delivers real key events through the production window listener.
    svg.setAttribute('tabindex', '0');
    svg.focus({ preventScroll: true });
    return document.activeElement === svg;
  })()`);
  if (!focused) throw new Error('Chromium could not focus ' + selector);
}

async function ensureCurvatureToolByShortcut(browser, selector) {
  await focusCanvas(browser, selector);
  await key(browser, 'u', 'KeyU', 85);
  const trigger = '[data-testid="tool-rack-btn-pen"]';
  await waitFor(
    browser,
    'Boolean(document.querySelector(' + JSON.stringify(trigger) + '))',
    'Vector Tool Rack button',
  );
  await browser.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(trigger)});
    if (button?.getAttribute('aria-expanded') !== 'true') button?.click();
  })()`);
  await waitFor(
    browser,
    'document.querySelector("[data-testid=tool-rack-item-curvature]")?.getAttribute("aria-checked") === "true"',
    'Curvature activated by U in ' + selector,
  );
  await browser.evaluate(`document.querySelector(${JSON.stringify(trigger)})?.click()`);
  await waitFor(
    browser,
    '!document.querySelector("[data-testid=tool-rack-item-curvature]")',
    'Curvature Tool Rack menu closed',
  );
  await focusCanvas(browser, selector);
}

async function assertDraftCleared(browser, selector, description) {
  await waitFor(
    browser,
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-draft") === null',
    description,
  );
}

async function runWorkspaceCurvatureChecks(browser, workspace, width, height) {
  const selector = 'svg.artboard[data-workspace="' + workspace + '"]';
  await waitFor(browser, 'Boolean(document.querySelector(' + JSON.stringify(selector) + '))', workspace + ' artboard');
  await waitFor(browser, 'document.querySelector(' + JSON.stringify(selector) + ')?.getAttribute("aria-busy") !== "true"', workspace + ' tools ready');
  await ensureCurvatureToolByShortcut(browser, selector);

  const points = {
    first: { x: width * 0.20, y: height * 0.20 },
    second: { x: width * 0.42, y: height * 0.22 },
    third: { x: width * 0.54, y: height * 0.52 },
    preview: { x: width * 0.68, y: height * 0.56 },
    corner: { x: width * 0.74, y: height * 0.30 },
    snapped: { x: width * 0.80, y: height * 0.42 },
  };

  const initialPathCount = await browser.evaluate(
    'document.querySelector(' + JSON.stringify(selector) + ').querySelectorAll(".canvas-pen-draft-path").length',
  );
  await clickArtboard(browser, selector, points.first.x, points.first.y);
  await clickArtboard(browser, selector, points.second.x, points.second.y);
  await clickArtboard(browser, selector, points.third.x, points.third.y);
  await moveArtboardPointer(browser, selector, points.preview.x, points.preview.y);
  await waitFor(
    browser,
    'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-rubberband"))',
    workspace + ' Curvature pointer preview',
  );

  const previewBeforeSnap = await browser.evaluate(
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-rubberband")?.getAttribute("d") ?? ""',
  );
  expect(previewBeforeSnap).toContain('C ');

  await moveArtboardPointer(browser, selector, points.snapped.x, points.snapped.y, 8);
  await waitFor(
    browser,
    'Boolean(document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-rubberband"))',
    workspace + ' snapped Curvature preview',
  );
  const previewAfterSnap = await browser.evaluate(
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-rubberband")?.getAttribute("d") ?? ""',
  );
  expect(previewAfterSnap).toContain('C ');
  expect(previewAfterSnap).not.toBe(previewBeforeSnap);

  // Alt+Click adds an unsmoothed corner anchor.
  await clickArtboard(browser, selector, points.corner.x, points.corner.y, 1);
  const cornerState = await browser.evaluate(`(() => {
    const svg = document.querySelector(${JSON.stringify(selector)});
    const overlay = svg?.querySelector('.canvas-pen-draft');
    const anchors = [...(overlay?.querySelectorAll('rect.canvas-vector-anchor') ?? [])];
    const anchor = anchors[anchors.length - 1];
    const group = anchor?.parentElement;
    return {
      count: anchors.length,
      handleCount: group?.querySelectorAll('.canvas-bezier-handle').length ?? -1,
    };
  })()`);
  expect(cornerState.count).toBe(4);
  expect(cornerState.handleCount).toBe(0);

  // Shift+Click stores a snapped final anchor; the unit test checks its exact 45° coordinates.
  await clickArtboard(browser, selector, points.snapped.x, points.snapped.y, 8);
  const beforeUndo = await browser.evaluate(
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-draft")?.querySelectorAll(".canvas-vector-anchor").length ?? 0',
  );
  expect(beforeUndo).toBe(5);

  await focusCanvas(browser, selector);
  await key(browser, 'Backspace', 'Backspace', 8);
  await waitFor(
    browser,
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelectorAll(".canvas-vector-anchor").length === 4',
    workspace + ' Backspace removes final Curvature anchor',
  );
  await focusCanvas(browser, selector);
  await key(browser, 'Delete', 'Delete', 46);
  await waitFor(
    browser,
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelectorAll(".canvas-vector-anchor").length === 3',
    workspace + ' Delete removes final Curvature anchor',
  );
  await focusCanvas(browser, selector);
  await key(browser, 'Escape', 'Escape', 27);
  await assertDraftCleared(browser, selector, workspace + ' Escape clears Curvature draft');

  // Closed curve: three anchors then click close to the first anchor.
  const beforeClosed = await browser.evaluate(
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelectorAll(".canvas-pen-draft-path").length ?? 0',
  );
  await clickArtboard(browser, selector, points.first.x, points.first.y);
  await clickArtboard(browser, selector, points.second.x, points.second.y);
  await clickArtboard(browser, selector, points.third.x, points.third.y);
  await moveArtboardPointer(browser, selector, points.first.x + 1, points.first.y + 1);
  await waitFor(
    browser,
    'document.querySelector(' + JSON.stringify(selector) + ')?.querySelector(".canvas-pen-close-ring")',
    workspace + ' close-ring preview',
  );
  await clickArtboard(browser, selector, points.first.x + 1, points.first.y + 1);
  await assertDraftCleared(browser, selector, workspace + ' closed Curvature path committed');

  // Open curve via Enter.
  await clickArtboard(browser, selector, points.first.x, points.first.y);
  await clickArtboard(browser, selector, points.second.x, points.second.y);
  await clickArtboard(browser, selector, points.third.x, points.third.y);
  await focusCanvas(browser, selector);
  await key(browser, 'Enter', 'Enter', 13);
  await assertDraftCleared(browser, selector, workspace + ' Enter commits Curvature open path');

  // A native pointercancel routed through the real SVG event listener must clear only this draft.
  await clickArtboard(browser, selector, points.first.x, points.first.y);
  await browser.evaluate(`(() => {
    const svg = document.querySelector(${JSON.stringify(selector)});
    svg?.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: 'mouse',
      button: 0,
    }));
  })()`);
  await assertDraftCleared(browser, selector, workspace + ' pointercancel clears Curvature draft');
  expect(initialPathCount).toBe(0);
  expect(beforeClosed).toBe(0);
}

describe('Curvature Tool — real Chromium Main and Component Canvas', () => {
  let server = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');
    server = await startViteApp();
    browser = await launchChromiumSession(server.url, {
      chromiumBin: chromium,
      profilePrefix: 'folio-curvature-main-component-',
      matchUrlPrefix: server.url,
      waitForComplete: true,
      initialViewport: { width: 1800, height: 1200 },
      waitForStableClick: true,
      commandTimeoutMs: 30000,
    });
    await waitFor(
      browser,
      'Boolean(document.querySelector("svg.artboard[data-workspace=main]"))',
      'Main Canvas artboard',
    );
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await server?.close();
    server = null;
  });

  browserIt(
    'activates Curvature with U and verifies drawing, modifiers, cleanup and previews in both workspaces',
    async () => {
      if (!browser) throw new Error('Chromium browser was not initialized.');
      await runWorkspaceCurvatureChecks(browser, 'main', 1440, 900);

      await browser.click('button[aria-label="Open Component Rack"]');
      await waitFor(browser, 'Boolean(document.querySelector(".component-rack-panel.is-open"))', 'Component Rack opened');
      await browser.click('button[data-testid="component-rack-new-btn"]');
      try {
        await waitFor(
          browser,
          'Boolean(document.querySelector("svg.artboard[data-workspace=component]"))',
          'Component Canvas opened',
          45_000,
        );
      } catch (error) {
        const componentOpenState = await browser.evaluate(`() => {
          const rack = document.querySelector('.component-rack-panel');
          const button = document.querySelector('button[data-testid="component-rack-new-btn"]');
          const componentSvg = document.querySelector('svg.artboard[data-workspace="component"]');
          return {
            rackClass: rack?.className ?? null,
            newButton: button ? {
              disabled: button.disabled,
              text: button.textContent?.trim() ?? '',
              rect: button.getBoundingClientRect().toJSON(),
              connected: button.isConnected,
            } : null,
            componentCanvas: Boolean(componentSvg),
            artboards: [...document.querySelectorAll('svg.artboard')].map((svg) => ({
              workspace: svg.getAttribute('data-workspace'),
              tool: svg.getAttribute('data-tool'),
            })),
            appTextTail: document.querySelector('.app-shell')?.textContent?.slice(-500) ?? '',
          };
        }`);
        throw new Error(`${String(error)}; Component Canvas open state: ${JSON.stringify(componentOpenState)}`);
      }
      await runWorkspaceCurvatureChecks(browser, 'component', 420, 280);

      expect(browser.consoleErrors ?? []).toEqual([]);
      expect(browser.pageErrors ?? []).toEqual([]);
    },
    120_000,
  );
});
