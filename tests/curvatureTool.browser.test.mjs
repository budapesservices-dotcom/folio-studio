import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();
const HYDRATED_APP = `!document.querySelector('.project-hydration-overlay') && !document.querySelector('.app-shell.is-hydrating')`;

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
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        ready = true;
        break;
      }
    } catch {
      // Vite is still booting.
    }
    await delay(50);
  }
  if (!ready) {
    await server.close();
    throw new Error('Folio Studio did not become available through Vite.');
  }
  return { url, close: () => server.close() };
}

async function waitFor(browser, expression, description, timeout = 15000) {
  await browser.evaluate(
    `new Promise((resolve,reject)=>{const deadline=Date.now()+${timeout};const check=()=>{let ok=false;try{ok=Boolean(${expression});}catch(error){reject(error);return;}if(ok)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for ${description}"));else setTimeout(check,40);};check();})`,
  );
}

async function sendDevTools(browser, method, params) {
  try {
    return await browser.send(method, params);
  } catch (error) {
    throw new Error(
      `Chromium DevTools ${method} rejected ${JSON.stringify(params)}: ${String(error)}`,
    );
  }
}

async function pressKey(browser, key, code, virtualKeyCode, modifiers = 0) {
  // Mirror the established Chromium harness Tab sequence, adding the modifier
  // bit only when a test genuinely needs it.
  const payload = {
    key,
    code,
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    ...(modifiers === 0 ? {} : { modifiers }),
  };
  await sendDevTools(browser, 'Input.dispatchKeyEvent', { type: 'keyDown', ...payload });
  await sendDevTools(browser, 'Input.dispatchKeyEvent', { type: 'keyUp', ...payload });
}

async function worldToScreen(browser, workspace, point) {
  return browser.evaluate(`(() => {
    const svg = document.querySelector('svg.artboard[data-workspace="${workspace}"]');
    if (!svg) throw new Error('Missing ${workspace} artboard');
    const rect = svg.getBoundingClientRect();
    const vb = svg.viewBox.baseVal;
    const scale = Math.min(rect.width / vb.width, rect.height / vb.height);
    const offsetX = rect.left + (rect.width - vb.width * scale) / 2;
    const offsetY = rect.top + (rect.height - vb.height * scale) / 2;
    return { x: offsetX + ${point.x} * scale, y: offsetY + ${point.y} * scale };
  })()`);
}

async function pointerMoveWorld(browser, workspace, point, modifiers = 0) {
  const screen = await worldToScreen(browser, workspace, point);
  await sendDevTools(browser, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x: screen.x,
    y: screen.y,
    button: 'none',
    buttons: 0,
    modifiers,
  });
  await delay(45);
  return screen;
}

async function clickWorld(browser, workspace, point, options = {}) {
  const screen = await worldToScreen(browser, workspace, point);
  const modifiers = (options.alt ? 1 : 0) | (options.shift ? 8 : 0);
  const clickCount = options.clickCount ?? 1;
  await sendDevTools(browser, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: screen.x, y: screen.y, button: 'none', buttons: 0, modifiers,
  });
  await sendDevTools(browser, 'Input.dispatchMouseEvent', {
    type: 'mousePressed', x: screen.x, y: screen.y, button: 'left', buttons: 1, clickCount, modifiers,
  });
  await sendDevTools(browser, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: screen.x, y: screen.y, button: 'left', buttons: 0, clickCount, modifiers,
  });
  await delay(60);
  return screen;
}

async function activateCurvature(browser, workspace) {
  const selector = `svg.artboard[data-workspace="${workspace}"]`;
  await waitFor(browser, `Boolean(document.querySelector('${selector}')?.getAttribute('data-tool-ready') === 'true')`, `${workspace} Canvas tool runtime ready`);
  await pressKey(browser, 'u', 'KeyU', 85);
  await waitFor(
    browser,
    `document.querySelector('${selector}')?.getAttribute('data-tool') === 'curvature' && document.querySelector('${selector}')?.getAttribute('data-tool-ready') === 'true'`,
    `${workspace} Curvature activated by U`,
  );
}

async function workspacePoints(browser, workspace) {
  const bounds = await browser.evaluate(`() => {
    const svg = document.querySelector('svg.artboard[data-workspace="${workspace}"]');
    const vb = svg.viewBox.baseVal;
    return { width: vb.width, height: vb.height };
  }`);
  return {
    first: { x: bounds.width * 0.16, y: bounds.height * 0.17 },
    second: { x: bounds.width * 0.44, y: bounds.height * 0.20 },
    corner: { x: bounds.width * 0.63, y: bounds.height * 0.46 },
    shifted: { x: bounds.width * 0.80, y: bounds.height * 0.63 },
    close: { x: bounds.width * 0.16 + 1, y: bounds.height * 0.17 + 1 },
    openEnd: { x: bounds.width * 0.72, y: bounds.height * 0.78 },
  };
}

async function runCurvatureInteractions(browser, workspace) {
  const selector = `svg.artboard[data-workspace="${workspace}"]`;
  await activateCurvature(browser, workspace);
  const points = await workspacePoints(browser, workspace);

  // Pointer movement must render the actual live Bezier rubber-band before any commit.
  await clickWorld(browser, workspace, points.first);
  await pointerMoveWorld(browser, workspace, points.second);
  const initialPreview = await browser.evaluate(`(() => {
    const svg = document.querySelector('${selector}');
    const rubber = svg.querySelector('.canvas-pen-rubberband');
    return {
      session: svg.getAttribute('data-tool-session-kind'),
      mode: svg.getAttribute('data-tool-session-mode'),
      d: rubber?.getAttribute('d') ?? '',
    };
  })()`);
  expect(initialPreview.session).toBe('pen-draft');
  expect(initialPreview.mode).toBe('curvature');
  expect(initialPreview.d).toMatch(/^M /);

  await clickWorld(browser, workspace, points.second);
  await clickWorld(browser, workspace, points.corner, { alt: true });
  const cornerState = await browser.evaluate(`(() => {
    const svg = document.querySelector('${selector}');
    return {
      anchorCount: svg.querySelectorAll('.canvas-vector-anchor').length,
      tangentCount: svg.querySelectorAll('.canvas-bezier-tangent').length,
    };
  })()`);
  expect(cornerState.anchorCount).toBe(3);
  // First smooth anchor has an outgoing tangent, the Alt-click corner has none,
  // and the final smooth anchor has an incoming tangent.
  expect(cornerState.tangentCount).toBe(2);

  // Shift-modified pointer movement should snap the live preview endpoint onto 45°.
  await pointerMoveWorld(browser, workspace, points.shifted, 8);
  const snappedPreview = await browser.evaluate(`(() => {
    const d = document.querySelector('${selector} .canvas-pen-rubberband')?.getAttribute('d') ?? '';
    const values = (d.match(/-?\\d+(?:\\.\\d+)?/g) || []).map(Number);
    return { d, end: values.length >= 2 ? values.slice(-2) : [] };
  })()`);
  expect(snappedPreview.d).toMatch(/C /);
  expect(snappedPreview.end).toHaveLength(2);
  const lastAnchor = points.corner;
  const snapAngle = Math.atan2(snappedPreview.end[1] - lastAnchor.y, snappedPreview.end[0] - lastAnchor.x) / (Math.PI / 4);
  expect(snapAngle).toBeCloseTo(Math.round(snapAngle), 1);

  // Backspace and Delete each remove only the latest anchor.
  await pressKey(browser, 'Backspace', 'Backspace', 8);
  await waitFor(browser, `document.querySelector('${selector}')?.querySelectorAll('.canvas-vector-anchor').length === 2`, `${workspace} Backspace removes one anchor`);
  await pressKey(browser, 'Delete', 'Delete', 46);
  await waitFor(browser, `document.querySelector('${selector}')?.querySelectorAll('.canvas-vector-anchor').length === 1`, `${workspace} Delete removes one anchor`);

  // Escape leaves no draft, preview path, or anchor overlay behind.
  await pressKey(browser, 'Escape', 'Escape', 27);
  await waitFor(browser, `document.querySelector('${selector}')?.getAttribute('data-tool-session-kind') === 'idle'`, `${workspace} Escape clears Curvature draft`);
  const afterEscape = await browser.evaluate(`(() => {
    const svg = document.querySelector('${selector}');
    return {
      rubber: svg.querySelectorAll('.canvas-pen-rubberband').length,
      anchors: svg.querySelectorAll('.canvas-vector-anchor').length,
    };
  })()`);
  expect(afterEscape).toEqual({ rubber: 0, anchors: 0 });

  // A native pointercancel event must also clear the active Curvature draft.
  await clickWorld(browser, workspace, points.first);
  await clickWorld(browser, workspace, points.second);
  await browser.evaluate(`(() => {
    const svg = document.querySelector('${selector}');
    svg.dispatchEvent(new PointerEvent('pointercancel', {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse',
    }));
  })()`);
  await waitFor(browser, `document.querySelector('${selector}')?.getAttribute('data-tool-session-kind') === 'idle'`, `${workspace} pointercancel clears Curvature draft`);

  // Double-click finishes an open path without appending a duplicate second click.
  const beforeOpen = await browser.evaluate(`document.querySelectorAll('${selector} [data-node-id]').length`);
  await clickWorld(browser, workspace, points.first);
  await clickWorld(browser, workspace, points.second);
  await clickWorld(browser, workspace, points.openEnd, { clickCount: 1 });
  await clickWorld(browser, workspace, points.openEnd, { clickCount: 2 });
  await waitFor(browser, `document.querySelector('${selector}')?.getAttribute('data-tool-session-kind') === 'idle'`, `${workspace} double-click commits open Curvature path`);
  await waitFor(browser, `document.querySelectorAll('${selector} [data-node-id]').length > ${beforeOpen}`, `${workspace} open Curvature path committed`);

  // Clicking the first point after three anchors closes the path with a closed preview.
  await activateCurvature(browser, workspace);
  const beforeClosed = await browser.evaluate(`document.querySelectorAll('${selector} [data-node-id]').length`);
  await clickWorld(browser, workspace, points.first);
  await clickWorld(browser, workspace, points.second);
  await clickWorld(browser, workspace, points.corner);
  await pointerMoveWorld(browser, workspace, points.close);
  await waitFor(browser, `Boolean(document.querySelector('${selector} .canvas-pen-close-ring'))`, `${workspace} close-path hover ring`);
  const closedPreview = await browser.evaluate(`document.querySelector('${selector} .canvas-pen-rubberband')?.getAttribute('d') ?? ''`);
  expect(closedPreview).toMatch(/Z$/);
  await clickWorld(browser, workspace, points.close);
  await waitFor(browser, `document.querySelector('${selector}')?.getAttribute('data-tool-session-kind') === 'idle'`, `${workspace} closed Curvature path committed`);
  await waitFor(browser, `document.querySelectorAll('${selector} [data-node-id]').length > ${beforeClosed}`, `${workspace} closed Curvature path committed`);

  return await browser.evaluate(`(() => {
    const svg = document.querySelector('${selector}');
    return {
      tool: svg.getAttribute('data-tool'),
      workspace: svg.getAttribute('data-workspace'),
      session: svg.getAttribute('data-tool-session-kind'),
      sessionMode: svg.getAttribute('data-tool-session-mode'),
      previewCount: svg.querySelectorAll('.canvas-pen-rubberband').length,
      nodeCount: svg.querySelectorAll('[data-node-id]').length,
    };
  })()`);
}

describe('Curvature Tool — real Main and Component Canvas interactions (Chromium)', () => {
  let viteServer = null;
  let browser = null;

  beforeAll(async () => {
    if (!chromium) throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
    if (typeof WebSocket === 'undefined') throw new Error('Node WebSocket API is unavailable.');
    viteServer = await startViteApp();
    browser = await launchChromiumSession(viteServer.url, {
      chromiumBin: chromium,
      profilePrefix: 'folio-curvature-tool-',
      matchUrlPrefix: viteServer.url,
      waitForComplete: true,
      commandTimeoutMs: 25000,
      initialViewport: { width: 1440, height: 960 },
    });
    await waitFor(browser, `${HYDRATED_APP} && Boolean(document.querySelector('svg.artboard[data-workspace="main"]'))`, 'hydrated Main Canvas', 30000);
    await browser.setViewport({ width: 1440, height: 960 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    browser = null;
    await viteServer?.close();
    viteServer = null;
  });

  it('activates Curvature with U and exercises preview, Alt-corner, Shift snap, undo, Escape, pointercancel, open and closed paths on Main Canvas', async () => {
    if (!browser) throw new Error('Chromium browser was not initialized.');
    const result = await runCurvatureInteractions(browser, 'main');
    expect(result).toMatchObject({
      tool: 'curvature',
      workspace: 'main',
      session: 'idle',
      previewCount: 0,
    });
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 60_000);

  it('activates Curvature with U and exercises the same real interactions on Component Canvas', async () => {
    if (!browser) throw new Error('Chromium browser was not initialized.');

    await browser.evaluate(`(() => {
      const button = document.querySelector('button[aria-label="Open Component Rack"]');
      if (!button) throw new Error('Open Component Rack toggle is missing.');
      button.click();
    })()`);
    await waitFor(browser, `Boolean(document.querySelector('[data-testid="component-rack-new-btn"]'))`, 'Component Rack New Component action');
    await browser.evaluate(`(() => {
      const button = document.querySelector('[data-testid="component-rack-new-btn"]');
      if (!button) throw new Error('New Component action is missing.');
      button.click();
    })()`);
    await waitFor(
      browser,
      `Boolean(document.querySelector('svg.artboard[data-workspace="component"]')?.getAttribute('data-tool-ready') === 'true')`,
      'active Component Canvas',
      30000,
    );
    await browser.setViewport({ width: 1440, height: 960 });

    const result = await runCurvatureInteractions(browser, 'component');
    expect(result).toMatchObject({
      tool: 'curvature',
      workspace: 'component',
      session: 'idle',
      previewCount: 0,
    });
    expect(browser.consoleErrors ?? []).toEqual([]);
    expect(browser.pageErrors ?? []).toEqual([]);
  }, 90_000);
});
