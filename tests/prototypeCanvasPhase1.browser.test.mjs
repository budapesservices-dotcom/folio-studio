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
  await server.warmupRequest('/src/core/document/factory.ts');
  await server.warmupRequest('/src/core/persistence/indexedDb.ts');
  await server.waitForRequestsIdle();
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

async function clickPrototypeCanvasToggle(browser) {
  await browser.evaluate(`(() => {
    const label = document.querySelector('[data-testid="prototype-canvas-workspace-checkbox"]');
    if (!(label instanceof HTMLLabelElement)) {
      throw new Error('Prototype Canvas workspace toggle label is missing.');
    }
    // Activate the visible label surface; native label activation toggles its
    // checkbox and emits the same input/change events as a pointer click.
    label.click();
  })()`);
}

async function ensurePrototypeDockExpanded(browser, description = 'Prototype State Dock expanded') {
  // The Dock is lazy-loaded independently for each active panel scope. Wait for
  // the matching scope, not merely any Dock instance; another scope may mount
  // first while the active panel is still resolving its own Suspense boundary.
  const scopedDockReadyExpression = `(() => {
    const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
    const scopeId = panel?.getAttribute('data-scope-id');
    return Boolean(scopeId && Array.from(document.querySelectorAll('[data-testid="prototype-floating-dock"]'))
      .some((candidate) => candidate.getAttribute('data-scope-id') === scopeId));
  })()`;
  await waitFor(browser, scopedDockReadyExpression, description + ' mounted for active panel scope');
  const dockSelector = await browser.evaluate(`(() => {
    const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
    const scopeId = panel?.getAttribute('data-scope-id');
    if (!scopeId) throw new Error('Prototype Canvas scope identity is missing.');
    const dock = Array.from(document.querySelectorAll('[data-testid="prototype-floating-dock"]'))
      .find((candidate) => candidate.getAttribute('data-scope-id') === scopeId);
    if (!dock) return null;
    return '[data-testid="prototype-floating-dock"][data-scope-id="' + scopeId + '"]';
  })()`);
  if (!dockSelector) {
    throw new Error('Prototype State Dock disappeared after its active panel scope mounted.');
  }
  const dockState = await browser.evaluate(
    'document.querySelector(' + JSON.stringify(dockSelector) + ')?.getAttribute("data-dock-state") ?? null',
  );
  if (dockState === 'resting') {
    // The collapsed -> expanded transition must update both the rendered Dock
    // and its scope-local UI memory. A Dock that starts in its default expanded
    // state does not need an explicit persisted override.
    await browser.click(dockSelector + ' [data-testid="prototype-dock-expand"]', { waitForStableClick: true });
    await waitFor(
      browser,
      '(() => { const dock = document.querySelector(' + JSON.stringify(dockSelector) + '); if (!dock || dock.getAttribute("data-dock-state") !== "expanded") return false; const scopeId = dock.getAttribute("data-scope-id"); const memory = JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}"); return memory[scopeId]?.dockExpanded === true; })()',
      description,
    );
  } else {
    await waitFor(
      browser,
      'document.querySelector(' + JSON.stringify(dockSelector) + ')?.getAttribute("data-dock-state") === "expanded"',
      description,
    );
  }
  return dockSelector;
}

async function clickDockStateCard(browser, stateId) {
  const selector = '[data-dock-testid="prototype-dock-state-' + stateId + '"]';
  const selectorLiteral = JSON.stringify(selector);

  // Entering a Dock card can reveal its settings control by scrolling the
  // horizontal card rail. Hover first, let that scroll and the card's hover
  // transform settle, then re-measure and move onto the card's new position.
  // This keeps the actual CDP click on the intended card rather than the
  // stale coordinates captured before pointerenter changed the rail.
  for (let pass = 0; pass < 2; pass += 1) {
    const point = await browser.evaluate(`(() => {
      const card = document.querySelector(${selectorLiteral});
      if (!(card instanceof HTMLButtonElement)) {
        throw new Error('Prototype Dock state card is missing: ' + ${selectorLiteral});
      }
      card.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
      const rect = card.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
    await browser.evaluate(`(async () => {
      const card = document.querySelector(${selectorLiteral});
      if (!(card instanceof HTMLButtonElement)) {
        throw new Error('Prototype Dock state card was unmounted: ' + ${selectorLiteral});
      }
      const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const readRect = () => {
        const rect = card.getBoundingClientRect();
        return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      };
      const sameRect = (left, right) => Boolean(left && right
        && Math.abs(left.left - right.left) < 0.25
        && Math.abs(left.top - right.top) < 0.25
        && Math.abs(left.right - right.right) < 0.25
        && Math.abs(left.bottom - right.bottom) < 0.25);
      let previous = null;
      let stableFrames = 0;
      const deadline = performance.now() + 2500;
      while (performance.now() < deadline) {
        let hasRunningAnimation = false;
        for (let element = card; element; element = element.parentElement) {
          if (element.getAnimations().some((animation) => animation.playState === 'running')) {
            hasRunningAnimation = true;
            break;
          }
        }
        const current = readRect();
        stableFrames = !hasRunningAnimation && sameRect(previous, current) ? stableFrames + 1 : 0;
        previous = current;
        if (stableFrames >= 2) return;
        await nextFrame();
      }
      throw new Error('Prototype Dock state card did not settle after pointer entry: ' + ${selectorLiteral});
    })()`);
  }

  await browser.click(selector, { preserveViewportPosition: true });
}

async function openPrototypeDockSettings(browser, stateId) {
  // The Dock remains the stable, viewport-pinned entry point when an artboard
  // titlebar is clipped or outside the visible source Canvas viewport.
  await ensurePrototypeDockExpanded(browser, 'Prototype State Dock available for Inspector');
  const stateIdLiteral = JSON.stringify(stateId);
  await waitFor(
    browser,
    'Array.from(document.querySelectorAll(".prototype-dock-state-card")).some((card) => card.getAttribute("data-state-id") === ' + stateIdLiteral + ')',
    'Prototype Dock card mounted for ' + stateId,
  );
  const target = await browser.evaluate('(() => {'
    + 'const stateId = ' + stateIdLiteral + ';'
    + 'const card = Array.from(document.querySelectorAll(".prototype-dock-state-card"))'
    + '.find((item) => item.getAttribute("data-state-id") === stateId);'
    + 'const settings = card?.parentElement?.querySelector(".prototype-dock-card-settings");'
    + 'if (!card || !settings) return null;'
    + 'card.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });'
    + 'const rect = card.getBoundingClientRect();'
    + 'return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, testId: settings.getAttribute("data-testid") };'
    + '})()');
  if (!target?.testId) throw new Error('No Dock Inspector caret is mounted for Prototype state ' + stateId);
  // Settings are revealed on card hover on desktop.
  await browser.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y });
  const settingsTestId = 'prototype-dock-state-settings-' + stateId;
  await waitFor(
    browser,
    'Array.from(document.querySelectorAll(".prototype-dock-card-settings")).some((button) => button.getAttribute("data-testid") === ' + JSON.stringify(settingsTestId) + ' && getComputedStyle(button).display !== "none")',
    'Dock state settings caret revealed for ' + stateId,
  );
  await browser.click('[data-testid="' + target.testId + '"]', { preserveViewportPosition: true });
  await waitFor(
    browser,
    '!!document.querySelector("[data-testid=prototype-state-inspector]")',
    'Prototype State Inspector opened for ' + stateId,
  );
}

async function dispatchInputValue(browser, selector, value, description) {
  const selectorLiteral = JSON.stringify(selector);
  const valueLiteral = JSON.stringify(value);
  await browser.evaluate(`(() => {
    const input = document.querySelector(${selectorLiteral});
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('Expected input was not found: ' + ${selectorLiteral});
    }
    input.focus();
    input.value = ${valueLiteral};
    input.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: ${valueLiteral},
    }));
  })()`);
  await waitFor(
    browser,
    `document.querySelector(${selectorLiteral})?.value === ${valueLiteral}`,
    description,
  );
}

async function searchLayer(browser, query) {
  // Earlier test steps may deliberately hide Layers to expose the native
  // Canvas surface. Restore the actual sidebar before querying its virtualized
  // list; a hidden list has a zero-sized viewport and cannot be scrolled.
  await browser.evaluate(`(() => {
    const panel = document.querySelector('.layers-panel');
    const toggle = document.querySelector('.global-panel-toggle[aria-label="Show or hide Layers sidebar"]');
    if (!panel) throw new Error('Layers sidebar is missing');
    if (panel.classList.contains('is-hidden')) {
      if (!(toggle instanceof HTMLButtonElement)) throw new Error('Layers sidebar toggle is missing');
      toggle.click();
    }
  })()`);
  await waitFor(
    browser,
    '!document.querySelector(".layers-panel")?.classList.contains("is-hidden")',
    'Layers sidebar visible before Layer Tree search',
  );
  await waitFor(
    browser,
    '(() => { const panel=document.querySelector(".layers-panel"); const list=panel?.querySelector(".layer-list"); const rect=list?.getBoundingClientRect(); return Boolean(list && rect && rect.width>0 && rect.height>0 && list.clientHeight>0); })()',
    'Layer Tree viewport has measurable dimensions',
  );
  await browser.evaluate(`(() => {
    const input = document.querySelector('.layer-search-input');
    if (!input) throw new Error('Layer Tree search input is missing');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      inputType: 'insertText',
      data: ${JSON.stringify(query)},
    }));
  })()`);
  const selector = '[role="treeitem"][title^=' + JSON.stringify(query) + ']';
  await waitFor(
    browser,
    'document.querySelector(".layer-search-input")?.value === ' + JSON.stringify(query)
      + ' && !!document.querySelector(' + JSON.stringify(selector) + ')',
    query + ' row in filtered Layer Tree',
  );

  // Scroll the actual virtualized list using fresh DOM measurements. Filtering
  // can replace virtual rows between scroll events, so re-query after each frame
  // instead of relying on one stale row rectangle.
  await browser.evaluate(`(async () => {
    const selector = ${JSON.stringify(selector)};
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
    const measure = () => {
      const row = document.querySelector(selector);
      const list = row?.closest('.layer-list');
      if (!row || !list) return null;
      const rowRect = row.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      const style = getComputedStyle(list);
      const top = listRect.top + list.clientTop + (Number.parseFloat(style.paddingTop) || 0);
      const bottom = listRect.top + list.clientTop + list.clientHeight - (Number.parseFloat(style.paddingBottom) || 0);
      return {
        row, list, rowRect, top, bottom,
        visible: rowRect.width > 0 && rowRect.height > 0
          && rowRect.top >= top - 1 && rowRect.bottom <= bottom + 1,
      };
    };

    for (let attempt = 0; attempt < 5; attempt += 1) {
      let current = measure();
      if (!current) throw new Error('Filtered Layer Tree row or scroll container disappeared.');
      current.row.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      await nextFrame();
      await nextFrame();
      current = measure();
      if (!current) continue;
      if (current.visible) return;

      const centerDelta = (current.rowRect.top + current.rowRect.height / 2)
        - (current.top + current.bottom) / 2;
      const maxScroll = Math.max(0, current.list.scrollHeight - current.list.clientHeight);
      const nextScroll = Math.max(0, Math.min(maxScroll, current.list.scrollTop + centerDelta));
      if (Math.abs(nextScroll - current.list.scrollTop) < 0.5) {
        // A virtualizer may not have published its new range yet. Let the scroll
        // handler's scheduled render commit before attempting another measurement.
        current.list.dispatchEvent(new Event('scroll', { bubbles: true }));
        await nextFrame();
        await nextFrame();
      } else {
        current.list.scrollTop = nextScroll;
        current.list.dispatchEvent(new Event('scroll', { bubbles: true }));
        await nextFrame();
        await nextFrame();
      }
    }

    const final = measure();
    throw new Error('Unable to bring filtered Layer Tree row into view: ' + JSON.stringify(final && {
      row: final.row.getBoundingClientRect().toJSON(),
      viewport: final.list.getBoundingClientRect().toJSON(),
      scrollTop: final.list.scrollTop,
      scrollHeight: final.list.scrollHeight,
      clientHeight: final.list.clientHeight,
    }));
  })()`);

  await waitFor(
    browser,
    `(() => {
      const row = document.querySelector(${JSON.stringify(selector)});
      const list = row?.closest('.layer-list');
      if (!row || !list) return false;
      const rect = row.getBoundingClientRect();
      const viewport = list.getBoundingClientRect();
      const style = getComputedStyle(list);
      const top = viewport.top + list.clientTop + (Number.parseFloat(style.paddingTop) || 0);
      const bottom = viewport.top + list.clientTop + list.clientHeight - (Number.parseFloat(style.paddingBottom) || 0);
      return rect.width > 0 && rect.height > 0 && rect.top >= top - 1 && rect.bottom <= bottom + 1;
    })()`,
    query + ' row scrolled inside the visible Layer Tree list viewport',
  );
  return selector;
}
async function readArtboardCenter(browser, workspace) {
  return browser.evaluate(`(() => {
    const svg = document.querySelector('svg.artboard[data-workspace="${workspace}"]');
    const scroll = svg?.closest('.canvas-scroll-area');
    const shell = document.querySelector('.app-shell');
    if (!svg || !scroll || !shell) return null;
    const rect = svg.getBoundingClientRect();
    const viewport = scroll.getBoundingClientRect();
    const stage = svg.closest('.canvas-stage');
    const stageRect = stage?.getBoundingClientRect();
    const workspace = svg.closest('.workspace');
    const workspaceRect = workspace?.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      artboard: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      stage: stageRect ? { left: stageRect.left, top: stageRect.top, width: stageRect.width, height: stageRect.height } : null,
      workspace: workspaceRect ? {
        left: workspaceRect.left, top: workspaceRect.top,
        width: workspaceRect.width, height: workspaceRect.height,
      } : null,
      viewport: {
        left: viewport.left,
        top: viewport.top,
        width: viewport.width,
        height: viewport.height,
        clientWidth: scroll.clientWidth,
        clientHeight: scroll.clientHeight,
        scrollLeft: scroll.scrollLeft,
        scrollTop: scroll.scrollTop,
        scrollWidth: scroll.scrollWidth,
        scrollHeight: scroll.scrollHeight,
      },
      gridColumns: getComputedStyle(shell).gridTemplateColumns,
    };
  })()`);
}

async function waitForStableArtboardCenter(browser, workspace, snapshot, description) {
  await waitFor(
    browser,
    `(() => {
      const svg = document.querySelector('svg.artboard[data-workspace="${workspace}"]');
      const scroll = svg?.closest('.canvas-scroll-area');
      const shell = document.querySelector('.app-shell');
      if (!svg || !scroll || !shell) return false;
      const rect = svg.getBoundingClientRect();
      const viewport = scroll.getBoundingClientRect();
      const stageRect = svg.closest('.canvas-stage')?.getBoundingClientRect();
      const workspaceRect = svg.closest('.workspace')?.getBoundingClientRect();
      const centerStable = Math.hypot(
        rect.left + rect.width / 2 - ${snapshot.x},
        rect.top + rect.height / 2 - ${snapshot.y},
      ) < 1.05;
      const artboardStable =
        Math.abs(rect.left - ${snapshot.artboard.left}) < 0.15 &&
        Math.abs(rect.top - ${snapshot.artboard.top}) < 1.05 &&
        Math.abs(rect.width - ${snapshot.artboard.width}) < 0.15 &&
        Math.abs(rect.height - ${snapshot.artboard.height}) < 0.15;
      const stageStable = Boolean(stageRect) &&
        Math.abs(stageRect.left - ${snapshot.stage.left}) < 0.15 &&
        Math.abs(stageRect.top - ${snapshot.stage.top}) < 1.05 &&
        Math.abs(stageRect.width - ${snapshot.stage.width}) < 0.15 &&
        Math.abs(stageRect.height - ${snapshot.stage.height}) < 0.15;
      const workspaceStable = Boolean(workspaceRect) &&
        Math.abs(workspaceRect.left - ${snapshot.workspace.left}) < 0.15 &&
        Math.abs(workspaceRect.top - ${snapshot.workspace.top}) < 0.15 &&
        Math.abs(workspaceRect.width - ${snapshot.workspace.width}) < 0.15 &&
        Math.abs(workspaceRect.height - ${snapshot.workspace.height}) < 0.15;
      const viewportStable =
        Math.abs(viewport.left - ${snapshot.viewport.left}) < 0.15 &&
        Math.abs(viewport.top - ${snapshot.viewport.top}) < 1.05 &&
        Math.abs(viewport.width - ${snapshot.viewport.width}) < 0.15 &&
        Math.abs(viewport.height - ${snapshot.viewport.height}) < 1.05 &&
        scroll.clientWidth === ${snapshot.viewport.clientWidth} &&
        Math.abs(scroll.clientHeight - ${snapshot.viewport.clientHeight}) <= 1 &&
        Math.abs(scroll.scrollLeft - ${snapshot.viewport.scrollLeft}) < 0.15 &&
        Math.abs(scroll.scrollTop - ${snapshot.viewport.scrollTop}) < 0.15 &&
        scroll.scrollWidth === ${snapshot.viewport.scrollWidth} &&
        scroll.scrollHeight === ${snapshot.viewport.scrollHeight};
      return centerStable && artboardStable && stageStable && workspaceStable && viewportStable &&
        getComputedStyle(shell).gridTemplateColumns === ${JSON.stringify(snapshot.gridColumns)};
    })()`,
    description,
  );
}

async function readPrototypeOverlayEvidence(browser, workspace) {
  const windowId = workspace === 'main' ? 'main-canvas' : 'component-canvas';
  const windowSelector = '[data-window-id="' + windowId + '"]';
  const toggleSelector = '.prototype-canvas-workspace-toggle[data-window-id="' + windowId + '"]';
  const evaluateSource = [
    '(() => {',
    '  const sourceWindow = document.querySelector(' + JSON.stringify(windowSelector) + ');',
    '  const toolbar = sourceWindow?.querySelector(".workspace-toolbar");',
    '  const label = sourceWindow?.querySelector(' + JSON.stringify(toggleSelector) + ');',
    '  const toggle = label?.querySelector("[data-testid=prototype-canvas-toggle]");',
    '  const breakpointControls = Array.from(toolbar?.querySelectorAll(".breakpoint-switcher, .main-canvas-breakpoint-select") ?? []);',
    '  const visibleBreakpointControl = breakpointControls.find((control) => getComputedStyle(control).display !== "none");',
    '  const toggleRect = label?.getBoundingClientRect();',
    '  const breakpointRect = visibleBreakpointControl?.getBoundingClientRect();',
    '  const hit = toggleRect ? document.elementFromPoint(toggleRect.left + toggleRect.width / 2, toggleRect.top + toggleRect.height / 2) : null;',
    '  const toggleStyle = label ? getComputedStyle(label) : null;',
    '  const overlayHost = document.querySelector(".prototype-canvas-overlay-host");',
    '  const panel = document.querySelector("[data-testid=prototype-canvas-panel]");',
    '  const appShell = document.querySelector(".app-shell");',
    '  const overlayStyle = overlayHost ? getComputedStyle(overlayHost) : null;',
    '  const panelStyle = panel ? getComputedStyle(panel) : null;',
    '  const overlapsBreakpointControl = Boolean(toggleRect && breakpointRect && toggleRect.left < breakpointRect.right && toggleRect.right > breakpointRect.left && toggleRect.top < breakpointRect.bottom && toggleRect.bottom > breakpointRect.top);',
    '  return {',
    '    portalFound: Boolean(document.querySelector(".prototype-canvas-toggle-portal")),',
    '    toggleFound: Boolean(toggle),',
    '    toggleInWorkspaceToolbar: Boolean(toolbar && label && toolbar.contains(label)),',
    '    togglePosition: toggleStyle?.position ?? null,',
    '    toggleInViewport: Boolean(toggleRect && toggleRect.width > 0 && toggleRect.height > 0 && toggleRect.left >= 0 && toggleRect.top >= 0 && toggleRect.right <= window.innerWidth && toggleRect.bottom <= window.innerHeight),',
    '    hitInsideToggle: Boolean(hit && label?.contains(hit)),',
    '    overlapsBreakpointControl,',
    '    overlayHostFound: Boolean(overlayHost),',
    '    overlayHostParentIsAppShell: Boolean(overlayHost && overlayHost.parentElement === appShell),',
    '    overlayHostPosition: overlayStyle?.position ?? null,',
    '    overlayHostZIndex: Number.parseInt(overlayStyle?.zIndex ?? "0", 10),',
    '    sourceWindowZIndex: Number.parseInt(sourceWindow ? getComputedStyle(sourceWindow).zIndex : "0", 10),',
    '    overlayHostPointerEvents: overlayStyle?.pointerEvents ?? null,',
    '    panelFound: Boolean(panel),',
    '    panelPosition: panelStyle?.position ?? null,',
    '    panelInsideOverlayHost: Boolean(panel && overlayHost?.contains(panel)),',
    '    panelInsideSourceScrollArea: Boolean(panel?.closest(".canvas-scroll-area")),',
    '  };',
    '})()',
  ].join('\n');
  return browser.evaluate(evaluateSource);
}

async function assertPrototypeToggleAnchoredInWorkspaceToolbar(browser, workspace) {
  const evidence = await readPrototypeOverlayEvidence(browser, workspace);
  expect(evidence.portalFound, JSON.stringify(evidence)).toBe(false);
  expect(evidence.toggleFound).toBe(true);
  expect(evidence.toggleInWorkspaceToolbar, JSON.stringify(evidence)).toBe(true);
  expect(evidence.togglePosition).toBe('static');
  expect(evidence.toggleInViewport, JSON.stringify(evidence)).toBe(true);
  expect(evidence.hitInsideToggle, JSON.stringify(evidence)).toBe(true);
  expect(evidence.overlapsBreakpointControl, JSON.stringify(evidence)).toBe(false);
  expect(evidence.overlayHostFound).toBe(true);
  expect(evidence.overlayHostParentIsAppShell).toBe(true);
  expect(evidence.overlayHostPosition).toBe('absolute');
  expect(evidence.overlayHostZIndex).toBe(319);
  expect(evidence.overlayHostZIndex).toBeGreaterThan(evidence.sourceWindowZIndex);
  expect(evidence.overlayHostPointerEvents).toBe('none');
  expect(evidence.panelFound).toBe(true);
  expect(evidence.panelPosition).toBe('absolute');
  expect(evidence.panelInsideOverlayHost).toBe(true);
  expect(evidence.panelInsideSourceScrollArea).toBe(false);
}

async function assertPrototypeToggleKeepsArtboardAnchor(browser, workspace) {
  const initial = await readArtboardCenter(browser, workspace);
  expect(initial, workspace + ' artboard should be mounted before Prototype toggle').not.toBeNull();

  const windowId = workspace === 'main' ? 'main-canvas' : 'component-canvas';
  const toggle = '[data-window-id="' + windowId + '"] .prototype-canvas-workspace-toggle';
  const checkbox = toggle + ' [data-testid="prototype-canvas-toggle"]';
  await waitFor(browser, '!!document.querySelector(' + JSON.stringify(checkbox) + ')', workspace + ' in-toolbar toggle mounted');

  await browser.click(toggle, { preserveViewportPosition: true });
  await waitFor(browser, '!!document.querySelector("[data-testid=prototype-canvas-panel]")', workspace + ' Prototype Canvas open');
  await assertPrototypeToggleAnchoredInWorkspaceToolbar(browser, workspace);

  const interactMode = workspace === 'main' ? 'main-prototype-interact-mode' : 'component-prototype-interact-mode';
  const editMode = workspace === 'main' ? 'main-prototype-edit-mode' : 'component-prototype-edit-mode';
  await browser.click('[data-testid="' + interactMode + '"]', { preserveViewportPosition: true });
  await waitFor(browser, 'document.querySelector(' + JSON.stringify('[data-testid="' + interactMode + '"]') + ')?.getAttribute("aria-pressed") === "true"', workspace + ' Interact Mode selected');
  await assertPrototypeToggleAnchoredInWorkspaceToolbar(browser, workspace);
  await browser.click('[data-testid="' + editMode + '"]', { preserveViewportPosition: true });
  await waitFor(browser, 'document.querySelector(' + JSON.stringify('[data-testid="' + editMode + '"]') + ')?.getAttribute("aria-pressed") === "true"', workspace + ' Edit Mode restored');
  await assertPrototypeToggleAnchoredInWorkspaceToolbar(browser, workspace);

  try {
    await waitForStableArtboardCenter(browser, workspace, initial, workspace + ' artboard anchor after opening Prototype Canvas');
  } catch (error) {
    const current = await readArtboardCenter(browser, workspace).catch(() => null);
    console.error('[PrototypeCanvasAnchorEvidence] ' + workspace + ' ' + JSON.stringify({ expected: initial, current }));
    throw error;
  }

  await browser.click(toggle, { preserveViewportPosition: true });
  await waitFor(browser, '!document.querySelector("[data-testid=prototype-canvas-panel]")', workspace + ' Prototype Canvas closed');
  await waitFor(browser, 'document.querySelector(' + JSON.stringify(checkbox) + ')?.checked === false', workspace + ' in-toolbar toggle unchecked after closing');
  await waitForStableArtboardCenter(browser, workspace, initial, workspace + ' artboard anchor after closing Prototype Canvas');

  await browser.click(toggle, { preserveViewportPosition: true });
  await waitFor(browser, '!!document.querySelector("[data-testid=prototype-canvas-panel]")', workspace + ' Prototype Canvas reopened');
  await assertPrototypeToggleAnchoredInWorkspaceToolbar(browser, workspace);
  await waitForStableArtboardCenter(browser, workspace, initial, workspace + ' artboard anchor after reopening Prototype Canvas');
}

async function assertStableArtboardCenterAcrossSidebars(browser, workspace) {
  const initial = await readArtboardCenter(browser, workspace);
  const inspectorWasVisible = await browser.evaluate(
    'Boolean(document.querySelector(".inspector-panel:not(.is-hidden)"))',
  );
  // Hide the global Inspector while the test interacts with the screen-space
  // Prototype Dock and Graph. Its empty-state surface otherwise intercepts hits.
  await hidePropertiesInspector(browser);
  expect(initial, workspace + ' artboard should be mounted before sidebar checks').not.toBeNull();
  await waitFor(
    browser,
    '!!document.querySelector("[data-testid=prototype-floating-dock]")',
    workspace + ' Prototype State Dock mount',
  );
  const canvasSelector = JSON.stringify(
    `[data-window-id="${workspace === 'main' ? 'main-canvas' : 'component-canvas'}"]`,
  );
  const panelLayout = await browser.evaluate(`(() => {
    const canvas = document.querySelector(${canvasSelector});
    const layers = document.querySelector('.layers-panel');
    const inspector = document.querySelector('.inspector-panel');
    const dock = document.querySelector('[data-testid="prototype-floating-dock"]');
    const overlayHost = document.querySelector('.prototype-canvas-overlay-host');
    const shell = document.querySelector('.app-shell');
    if (!canvas || !layers || !inspector || !dock || !overlayHost || !shell) {
      throw new Error('Canvas window or overlay panel/dock is missing from the workspace DOM');
    }
    return {
      layersPosition: getComputedStyle(layers).position,
      inspectorPosition: getComputedStyle(inspector).position,
      layersZ: Number(getComputedStyle(layers).zIndex),
      inspectorZ: Number(getComputedStyle(inspector).zIndex),
      dockZ: Number(getComputedStyle(dock).zIndex),
      dockPortalIsAppShellChild: dock.parentElement === shell,
      prototypeOverlayPortalIsAppShellChild: overlayHost.parentElement === shell,
      prototypeOverlayInsideCanvasScrollArea: Boolean(overlayHost.closest('.canvas-scroll-area')),
      prototypeOverlayZ: Number(getComputedStyle(overlayHost).zIndex),
      canvasZ: Number(getComputedStyle(canvas).zIndex),
      legacyStatusBarMounted: Boolean(document.querySelector('.statusbar')),
    };
  })()`);
  expect(panelLayout.layersPosition).toBe('absolute');
  expect(panelLayout.inspectorPosition).toBe('absolute');
  expect(panelLayout.layersZ).toBeGreaterThan(panelLayout.canvasZ);
  expect(panelLayout.inspectorZ).toBeGreaterThan(panelLayout.canvasZ);
  expect(panelLayout.dockPortalIsAppShellChild).toBe(true);
  expect(panelLayout.prototypeOverlayPortalIsAppShellChild).toBe(true);
  expect(panelLayout.prototypeOverlayInsideCanvasScrollArea).toBe(false);
  expect(panelLayout.prototypeOverlayZ).toBeGreaterThan(panelLayout.canvasZ);
  expect(panelLayout.prototypeOverlayZ).toBeLessThan(panelLayout.layersZ);
  expect(panelLayout.dockZ).toBeGreaterThan(panelLayout.prototypeOverlayZ);
  expect(panelLayout.legacyStatusBarMounted).toBe(false);

  const dockInitial = await readArtboardCenter(browser, workspace);
  expect(dockInitial).not.toBeNull();
  await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'Prototype Dock plus menu');
      await browser.click('[data-testid="prototype-dock-collapse"]', { preserveViewportPosition: true });
  await waitFor(
    browser,
    'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") === "resting"',
    workspace + ' dock folded without changing canvas geometry',
  );
  await waitForStableArtboardCenter(browser, workspace, dockInitial, workspace + ' canvas geometry after dock fold');
  await ensurePrototypeDockExpanded(browser);
  await waitFor(
    browser,
    'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") === "expanded"',
    workspace + ' dock expanded without changing canvas geometry',
  );
  await waitForStableArtboardCenter(browser, workspace, dockInitial, workspace + ' canvas geometry after dock expand');

  const activeStateId = await browser.evaluate(
    'document.querySelector(".prototype-canvas-artboard.is-selected")?.getAttribute("data-state-id") ?? null',
  );
  expect(activeStateId, workspace + ' active Prototype artboard').toBeTruthy();
  await openPrototypeDockSettings(browser, activeStateId);
  await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-inspector]")', workspace + ' state Inspector open');
  await waitForStableArtboardCenter(browser, workspace, dockInitial, workspace + ' canvas geometry after opening state Inspector');
  const stateInspectorHit = await browser.evaluate(`(() => {
    const host = document.querySelector('.prototype-canvas-overlay-host');
    const panel = document.querySelector('.prototype-canvas-panel');
    const inspector = document.querySelector('[data-testid="prototype-state-inspector"]');
    const close = document.querySelector('[data-testid="prototype-state-inspector-close"]');
    const source = document.querySelector('[data-window-id="component-canvas"], [data-window-id="main-canvas"]');
    const rect = close?.getBoundingClientRect();
    const hit = rect && rect.width > 0 && rect.height > 0
      ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      : null;
    const style = (node) => node ? {
      position: getComputedStyle(node).position,
      zIndex: getComputedStyle(node).zIndex,
      pointerEvents: getComputedStyle(node).pointerEvents,
    } : null;
    return {
      rect: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
      hit: hit ? { tag: hit.tagName, className: hit.className?.baseVal ?? hit.className ?? '', testId: hit.getAttribute?.('data-testid') ?? null } : null,
      hitInsideInspector: Boolean(hit && inspector?.contains(hit)),
      host: style(host), panel: style(panel), inspector: style(inspector), close: style(close),
      hostRect: host?.getBoundingClientRect().toJSON() ?? null,
      panelRect: panel?.getBoundingClientRect().toJSON() ?? null,
      sourceRect: source?.getBoundingClientRect().toJSON() ?? null,
      sourceZIndex: source ? getComputedStyle(source).zIndex : null,
    };
  })()`);
  expect(stateInspectorHit.hitInsideInspector, JSON.stringify(stateInspectorHit)).toBe(true);
  await browser.click('[data-testid="prototype-state-inspector-close"]', { preserveViewportPosition: true });
  await waitFor(browser, '!document.querySelector("[data-testid=prototype-state-inspector]")', workspace + ' state Inspector closed');
  await waitForStableArtboardCenter(browser, workspace, dockInitial, workspace + ' canvas geometry after closing state Inspector');

  await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
  await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', workspace + ' Dock Graph menu');
  await browser.click('[data-testid="prototype-flow-toggle"]', { preserveViewportPosition: true });
  await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', workspace + ' shared-camera Graph open');
  await waitForStableArtboardCenter(browser, workspace, dockInitial, workspace + ' canvas geometry after opening Graph');
  await browser.click('[data-testid="prototype-graph-return-to-dock"]', { preserveViewportPosition: true });
  await waitFor(browser, '!document.querySelector("[data-testid=prototype-state-graph]")', workspace + ' Graph closed');
  await waitForStableArtboardCenter(browser, workspace, dockInitial, workspace + ' canvas geometry after closing Graph');

  for (const [label, selector] of [
    ['Layers', '.global-panel-toggle[aria-label="Show or hide Layers sidebar"]'],
    ['Inspector', '.inspector-header-toggle'],
  ]) {
    const buttonSelector = JSON.stringify(selector);
    const originalPressed = await browser.evaluate(
      'document.querySelector(' + buttonSelector + ')?.getAttribute("aria-pressed") ?? null',
    );
    expect(originalPressed, label + ' toggle should be available').not.toBeNull();

    // These header controls can overlap the centered project-name extension in
    // a narrow test viewport. Use the real DOM click handler rather than the
    // harness's hit-test-preserving pointer helper for this geometry test.
    await browser.evaluate(`(() => {
      const button = document.querySelector(${buttonSelector});
      if (!(button instanceof HTMLButtonElement)) throw new Error('Missing ' + ${buttonSelector});
      button.click();
    })()`);
    await waitFor(
      browser,
      'document.querySelector(' + buttonSelector + ')?.getAttribute("aria-pressed") !== ' + JSON.stringify(originalPressed),
      label + ' sidebar visibility change',
    );
    await waitForStableArtboardCenter(browser, workspace, initial, workspace + ' artboard anchor after opening ' + label);

    await browser.evaluate(`(() => {
      const button = document.querySelector(${buttonSelector});
      if (!(button instanceof HTMLButtonElement)) throw new Error('Missing ' + ${buttonSelector});
      button.click();
    })()`);
    await waitFor(
      browser,
      'document.querySelector(' + buttonSelector + ')?.getAttribute("aria-pressed") === ' + JSON.stringify(originalPressed),
      label + ' sidebar restored',
    );
    await waitForStableArtboardCenter(browser, workspace, initial, workspace + ' artboard anchor after restoring ' + label);
  }
  if (inspectorWasVisible) {
    await browser.evaluate(`document.querySelector('.inspector-header-toggle')?.click()`);
    await waitFor(
      browser,
      '!!document.querySelector(".inspector-panel:not(.is-hidden)")',
      workspace + ' restore original global Inspector visibility',
    );
  }
}

async function logBrowserFailure(browser, label, error, diagnosticsExpression = null) {
  let runtimeDiagnostics = null;
  let diagnosticsReadError = null;
  if (browser && diagnosticsExpression) {
    try {
      runtimeDiagnostics = await browser.evaluate(diagnosticsExpression);
    } catch (diagnosticError) {
      diagnosticsReadError = String(diagnosticError);
    }
  }
  console.error(
    '[' + label + '] Chromium console/pageerror diagnostics: ' +
    JSON.stringify({
      failure: error instanceof Error ? (error.stack || error.message) : String(error),
      consoleErrors: browser?.consoleErrors?.slice(-40) ?? [],
      pageErrors: browser?.pageErrors?.slice(-40) ?? [],
      runtimeDiagnostics,
      diagnosticsReadError,
    }),
  );
}

async function installPrototypeEventTrace(browser, workspace, nodeId) {
  return browser.evaluate(`(() => {
    const svg = document.querySelector('svg.artboard[data-workspace="' + ${JSON.stringify(workspace)} + '"]');
    window.__folioPrototypeEventTrace = [];
    const describe = (event, phase) => {
      const path = event.composedPath();
      const nodePath = path
        .filter((entry) => entry instanceof Element)
        .map((entry) => entry.getAttribute('data-node-id'))
        .filter(Boolean);
      if (!nodePath.includes(${JSON.stringify(nodeId)})) return;
      window.__folioPrototypeEventTrace.push({
        type: event.type,
        phase,
        target: event.target instanceof Element ? event.target.outerHTML.slice(0, 220) : String(event.target),
        nodePath,
        detail: 'detail' in event ? event.detail : null,
        pointerId: 'pointerId' in event ? event.pointerId : null,
        pointerType: 'pointerType' in event ? event.pointerType : null,
        button: 'button' in event ? event.button : null,
        isPrimary: 'isPrimary' in event ? event.isPrimary : null,
        defaultPrevented: event.defaultPrevented,
      });
    };
    for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click', 'dblclick']) {
      document.addEventListener(type, (event) => describe(event, 'document-capture'), true);
      svg?.addEventListener(type, (event) => describe(event, 'svg-capture'), true);
      svg?.addEventListener(type, (event) => describe(event, 'svg-bubble'));
    }
    const target = document.querySelector('[data-node-id="' + ${JSON.stringify(nodeId)} + '"]');
    return {
      svgFound: Boolean(svg),
      prototypeMode: svg?.getAttribute('data-prototype-mode') ?? null,
      renderer: svg?.getAttribute('data-renderer') ?? null,
      targetSvgWorkspace: target?.closest('svg')?.getAttribute('data-workspace') ?? null,
      targetRect: target?.getBoundingClientRect().toJSON() ?? null,
    };
  })()`);
}

function prototypeEventDiagnosticsExpression(workspace, nodeId) {
  return `(() => {
    const svg = document.querySelector('svg.artboard[data-workspace="${workspace}"]');
    const target = document.querySelector('[data-node-id="${nodeId}"]');
    return {
      trace: window.__folioPrototypeEventTrace ?? [],
      graphInputTrace: window.__folioPrototypeGraphInputTrace ?? [],
      bridgeTrace: window.__folioPrototypeBridgeDebug ?? [],
      commandTrace: window.__folioPrototypeCommandDebug ?? [],
      prototypeMode: svg?.getAttribute('data-prototype-mode') ?? null,
      renderer: svg?.getAttribute('data-renderer') ?? null,
      eventHandler: svg?.getAttribute('data-prototype-event-handler') ?? null,
      lastEventType: svg?.getAttribute('data-prototype-last-event-type') ?? null,
      lastNodePath: svg?.getAttribute('data-prototype-last-node-path') ?? null,
      storageMemory: (() => {
        const scopeId = document.querySelector('.prototype-canvas-panel small')?.textContent;
        return scopeId
          ? JSON.parse(localStorage.getItem('folio.prototype-canvas.runtime-memory.v1') || '{}')[scopeId] ?? null
          : null;
      })(),
      targetSvgWorkspace: target?.closest('svg')?.getAttribute('data-workspace') ?? null,
      targetPath: target ? target.closest('svg')?.contains(target) : null,
      controls: Array.from(document.querySelectorAll('.prototype-mode-controls')).map((control) => ({
        html: control.outerHTML,
        mode: control.querySelector('[aria-pressed="true"]')?.getAttribute('data-testid') ?? null,
        reset: control.querySelector('[data-testid$="reset-prototype-state"]')?.outerHTML ?? null,
      })),
      drawer: (() => {
        const wrapper = document.querySelector('[data-node-id="drawer-panel"]');
        const visual = wrapper?.querySelector('.canvas-node') ?? wrapper;
        const label = document.querySelector('[data-node-id="drawer-label"]');
        return {
          exists: Boolean(wrapper),
          html: wrapper?.outerHTML.slice(0, 1800) ?? null,
          visualTransform: visual?.getAttribute('transform') ?? null,
          shapeMarkup: visual?.querySelector('rect')?.outerHTML ?? null,
          labelExists: Boolean(label),
          labelTextContent: label?.textContent ?? null,
          labelHtml: label?.outerHTML.slice(0, 1800) ?? null,
          stateInspector: {
            activeState: document.querySelector('.prototype-state-inspector h3')?.textContent ?? null,
            activeTargetNodeId: document.querySelector('[data-testid="prototype-active-target-node"]')?.value ?? null,
            selectedNodeId: document.querySelector('[data-testid="prototype-delta-override-node"]')?.value ?? null,
            textInputValue: Array.from(document.querySelectorAll('.prototype-field')).find((field) =>
              field.querySelector('span')?.textContent === 'Text override',
            )?.querySelector('input')?.value ?? null,
            fillInputValue: document.querySelector('[data-testid="prototype-fill-override-input"]')?.value ?? null,
            activeElementTestId: document.activeElement?.getAttribute?.('data-testid') ?? null,
          },
        };
      })(),
    };
  })()`;
}

describe('Prototype Canvas Phase 1 render gate and state freeze (Chromium)', () => {
  browserIt('lazy-loads, unmounts, restores scoped memory and freezes a selected state in Edit Mode', async () => {
    const vite = await startViteApp();
    let browser;
    try {
      browser = await launchChromiumSession(vite.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-prototype-phase1-',
        matchUrlPrefix: vite.url,
        waitForComplete: true,
        commandTimeoutMs: 30000,
      });

      await waitFor(
        browser,
        'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
        'FOLIO App hydration',
        45000,
      );

      const initial = await browser.evaluate(
        '({toggle:!!document.querySelector("[data-testid=prototype-canvas-toggle]"),' +
        'mode:!!document.querySelector("[data-testid=main-prototype-edit-mode]"),' +
        'interact:!!document.querySelector("[data-testid=main-prototype-interact-mode]"),' +
        'panel:!!document.querySelector("[data-testid=prototype-canvas-panel]")})',
      );
      expect(initial).toEqual({ toggle: true, mode: true, interact: true, panel: false });

      const chunksBefore = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>name.includes("PrototypeCanvasWorkspace") && !name.includes("usePrototypeCanvasWorkspaceBridge") && !name.includes("PrototypeCanvasWorkspace.css"))',
      );
      expect(chunksBefore).toEqual([]);
      await browser.evaluate('performance.setResourceTimingBufferSize(2048); performance.clearResourceTimings();');

      // Assert the lazy runtime is absent before any helper enters Interact Mode.
      const interactionRuntimeBeforeFirstInteract = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>/scopeEventEvaluator|scopeTransitionAnimation/.test(name))',
      );
      expect(interactionRuntimeBeforeFirstInteract).toEqual([]);

      await assertPrototypeToggleKeepsArtboardAnchor(browser, 'main');
      await assertStableArtboardCenterAcrossSidebars(browser, 'main');
      const prototypeHostEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const host = document.querySelector('[data-testid="prototype-canvas-overlay-host"]');
        const shell = document.querySelector('.app-shell');
        return {
          mountedInAppShell: Boolean(panel && host && host.parentElement === shell),
          outsideTransformedStage: Boolean(panel && !panel.closest('.canvas-stage')),
          outsideSourceScrollViewport: Boolean(panel && !panel.closest('.canvas-scroll-area')),
          separateDock: Boolean(document.querySelector('.prototype-canvas-dock-pane')),
          separateArtboardViewport: Boolean(document.querySelector('.prototype-artboard-viewport')),
        };
      })()`);
      expect(prototypeHostEvidence).toEqual({
        mountedInAppShell: true,
        outsideTransformedStage: true,
        outsideSourceScrollViewport: true,
        separateDock: false,
        separateArtboardViewport: false,
      });
      const canvasVisibility = await browser.evaluate(`(() => {
        const artboard = document.querySelector('svg.artboard[data-workspace="main"]');
        const bounds = artboard?.getBoundingClientRect();
        return {
          visibleCanvas: Boolean(artboard && bounds && bounds.width > 0 && bounds.height > 0),
          stateInspectorInitiallyHidden: !document.querySelector('[data-testid="prototype-state-inspector"]'),
          edgeInspectorInitiallyHidden: !document.querySelector('[data-testid="prototype-edge-inspector"]'),
        };
      })()`);
      expect(canvasVisibility).toEqual({
        visibleCanvas: true,
        stateInspectorInitiallyHidden: true,
        edgeInspectorInitiallyHidden: true,
      });
      const chunksAfter = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>name.includes("PrototypeCanvasWorkspace") && !name.includes("usePrototypeCanvasWorkspaceBridge") && !name.includes("PrototypeCanvasWorkspace.css"))',
      );
      expect(chunksAfter.length).toBeGreaterThan(0);

      await waitFor(browser, 'document.querySelectorAll(".prototype-canvas-artboard[data-state-id]").length === 1', 'automatic first visual artboard');
      // A Dock thumbnail is rendered by its own offscreen capture surface; it
      // does not prove that the selected on-canvas artboard has mounted its live SVG.
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-canvas-panel] .prototype-dock-active-artboard .prototype-artboard-surface > svg.prototype-canvas-artboard-svg")',
        'selected Prototype artboard SVG projection',
        15000,
      );
      await waitFor(
        browser,
        '!!document.querySelector(' + JSON.stringify('.prototype-dock-state-card img[src^="data:image/svg+xml"]') + ')',
        'lazy static state snapshot',
      );
      const dockEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        // The Prototype panel is portaled to .app-shell by design, so it is not a descendant of the source scroll viewport.
        // Resolve the native Canvas independently from the panel before comparing screen-space projection bounds.
        const source = document.querySelector('[data-window-id="main-canvas"] .canvas-scroll-area .canvas-stage svg.artboard[data-workspace="main"]');
        const activeBoard = panel?.querySelector('.prototype-dock-active-artboard');
        const projection = activeBoard?.querySelector(':scope > .prototype-artboard-surface > svg.prototype-canvas-artboard-svg');
        const sourceRect = source?.getBoundingClientRect();
        const projectionRect = projection?.getBoundingClientRect();
        const dock = document.querySelector('[data-testid="prototype-floating-dock"]');
        const dockRect = dock?.getBoundingClientRect();
        const panelRect = panel?.getBoundingClientRect();
        const workspace = panel?.closest('.workspace');
        const appShell = panel?.closest('.app-shell');
        const appShellRect = appShell?.getBoundingClientRect();
        const viewportRect = panel?.closest('.canvas-scroll-area')?.getBoundingClientRect();
        const frame = document.querySelector('.prototype-dock-preview-frame');
        const frameRect = frame?.getBoundingClientRect();
        return {
          source: sourceRect ? { width: sourceRect.width, height: sourceRect.height } : null,
          projection: projectionRect ? { width: projectionRect.width, height: projectionRect.height } : null,
          parentDimensions: (() => {
            const board = panel?.querySelector('.prototype-dock-active-artboard');
            return board ? [board.getAttribute('data-parent-width'), board.getAttribute('data-parent-height')] : null;
          })(),
          dockState: dock?.getAttribute('data-dock-state') ?? null,
          dockHeight: dockRect?.height ?? null,
          dockPanelBottomGap: dockRect && appShellRect ? appShellRect.bottom - dockRect.bottom : null,
          dockMountedInWorkspace: Boolean(dock && dock.parentElement === appShell),
          dockWidth: dockRect?.width ?? null,
          dockActionIds: Array.from(dock?.querySelectorAll('.prototype-dock-actions button') ?? [])
            .map((button) => button.getAttribute('data-testid')),
          canvasViewportWidth: panelRect?.width ?? null,
          viewportWidth: window.innerWidth,
          frame: frameRect ? { width: frameRect.width, height: frameRect.height } : null,
          spatialPlusDirections: Array.from(panel?.querySelectorAll('.prototype-artboard-edge-controls .prototype-artboard-add') ?? [])
            .map((button) => button.getAttribute('data-direction')).sort(),
        };
      })()`);
      expect(dockEvidence.source, 'native Main Canvas artboard remains mounted outside the Prototype portal').not.toBeNull();
      expect(dockEvidence.projection, 'selected Prototype state renders its SVG projection').not.toBeNull();
      expect(dockEvidence.source).toEqual(dockEvidence.projection);
      expect(dockEvidence.parentDimensions).toEqual([
        String(await browser.evaluate('Number(document.querySelector(".canvas-stage svg.artboard[data-workspace=main]")?.getAttribute("viewBox")?.split(" ")[2] ?? 0)')),
        String(await browser.evaluate('Number(document.querySelector(".canvas-stage svg.artboard[data-workspace=main]")?.getAttribute("viewBox")?.split(" ")[3] ?? 0)')),
      ]);
      expect(dockEvidence.dockState).toBe('expanded');
      expect(dockEvidence.dockHeight).toBeGreaterThanOrEqual(76);
      expect(dockEvidence.dockHeight).toBeLessThan(100);
      expect(Math.abs(dockEvidence.dockPanelBottomGap)).toBeLessThanOrEqual(1);
      expect(dockEvidence.dockMountedInWorkspace).toBe(true);
      expect(dockEvidence.canvasViewportWidth).toBeGreaterThan(0);
      const expectedDockWidth = Math.min(
        980,
        Math.max(dockEvidence.canvasViewportWidth * 0.72, 420),
        dockEvidence.canvasViewportWidth - 24,
      );
      expect(dockEvidence.dockWidth).toBeLessThanOrEqual(expectedDockWidth + 1);
      expect(dockEvidence.dockWidth).toBeLessThanOrEqual(dockEvidence.viewportWidth);
      expect(dockEvidence.dockActionIds).toEqual(['prototype-dock-map', 'prototype-dock-add']);
      expect(dockEvidence.frame).toEqual({ width: 88, height: 56 });
      expect(dockEvidence.spatialPlusDirections).toEqual(['down', 'left', 'right', 'up']);

      const sourceStateId = await browser.evaluate(
        'document.querySelector(".prototype-dock-state-card")?.getAttribute("data-state-id")',
      );
      expect(sourceStateId).toBeTruthy();

      await browser.evaluate(`(() => {
        const card = document.querySelector('.prototype-dock-state-card');
        const rect = card?.getBoundingClientRect();
        if (!card || !rect) throw new Error('Prototype Dock state card is missing for context-menu hit test.');
        window.__prototypeDockContextPoint = { x: rect.right - 12, y: rect.top + 12 };
        card.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: window.__prototypeDockContextPoint.x,
          clientY: window.__prototypeDockContextPoint.y,
        }));
      })()`);
      await waitFor(browser, '!!document.querySelector(".prototype-dock-context-menu")', 'state card context menu');
      const contextMenuPlacement = await browser.evaluate(`(() => {
        const menu = document.querySelector('.prototype-dock-context-menu')?.getBoundingClientRect();
        const point = window.__prototypeDockContextPoint;
        return menu && point ? {
          leftDelta: Math.abs(menu.left - point.x),
          opensAtOrAbovePointer: menu.top <= point.y,
          remainsInsideViewport: menu.left >= 8 && menu.right <= window.innerWidth - 8
            && menu.top >= 8 && menu.bottom <= window.innerHeight - 8,
        } : null;
      })()`);
      expect(contextMenuPlacement?.leftDelta).toBeLessThan(3);
      expect(contextMenuPlacement?.opensAtOrAbovePointer).toBe(true);
      expect(contextMenuPlacement?.remainsInsideViewport).toBe(true);
      await delay(40);
      await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
      await waitFor(browser, '!document.querySelector(".prototype-dock-context-menu")', 'Escape closes the state card context menu');

      await browser.evaluate(`(() => {
        const target = document.querySelector('[data-testid="prototype-dock-add"]');
        window.__prototypeDockInputTrace = [];
        const describe = (event, phase) => {
          const path = event.composedPath().filter((entry) => entry instanceof Element).slice(0, 9)
            .map((entry) => ({
              tag: entry.tagName,
              testId: entry.getAttribute('data-testid'),
              className: typeof entry.className === 'string' ? entry.className : '',
            }));
          window.__prototypeDockInputTrace.push({
            type: event.type, phase, defaultPrevented: event.defaultPrevented,
            clientX: event.clientX ?? null, clientY: event.clientY ?? null,
            targetTag: event.target?.tagName ?? null,
            targetTestId: event.target?.closest?.('[data-testid]')?.getAttribute('data-testid') ?? null,
            path,
          });
        };
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          document.addEventListener(type, (event) => describe(event, 'capture'), true);
          document.addEventListener(type, (event) => describe(event, 'bubble'), false);
        }
        target?.addEventListener('click', (event) => describe(event, 'target-observer'));
        return { targetPresent: Boolean(target), preactClickHandler: typeof target?._listeners?.click === 'function' };
      })()`);
      console.info('[PRECLICK] ' + JSON.stringify(await browser.evaluate(`(() => {
        const button = document.querySelector('[data-testid="prototype-dock-add"]');
        const dock = button?.closest('.prototype-floating-dock');
        const panel = button?.closest('.prototype-canvas-panel');
        const artboard = panel?.querySelector('.prototype-dock-active-artboard');
        const rect = button?.getBoundingClientRect();
        const point = rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
        const describe = (element) => element ? {
          tag: element.tagName,
          testId: element.getAttribute('data-testid'),
          className: typeof element.className === 'string' ? element.className : '',
          rect: element.getBoundingClientRect().toJSON(),
          pointerEvents: getComputedStyle(element).pointerEvents,
          position: getComputedStyle(element).position,
          zIndex: getComputedStyle(element).zIndex,
          transform: getComputedStyle(element).transform,
        } : null;
        return {
          button: describe(button), dock: describe(dock), panel: describe(panel), artboard: describe(artboard),
          point,
          hit: point ? describe(document.elementFromPoint(point.x, point.y)) : null,
          stack: point ? document.elementsFromPoint(point.x, point.y).slice(0, 8).map(describe) : [],
        };
      })()`)));
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      console.info('[Prototype Dock quick-add input trace] ' + JSON.stringify(await browser.evaluate('window.__prototypeDockInputTrace ?? []')));
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'dock quick-add menu before Escape');
      const dockMenuItems = await browser.evaluate(`Array.from(document.querySelectorAll('.prototype-dock-add-menu [role="menuitem"]')).map((item) => item.textContent?.trim())`);
      expect(dockMenuItems).toEqual([
        'Saat Hover · Reversibel',
        'Saat Klik · Modifier',
        'Saat Fokus',
        'Saat Scroll',
        'State Kosong',
        'Flow / Graph',
        'Ciutkan Dock',
      ]);
      await browser.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await waitFor(browser, '!document.querySelector(".prototype-dock-add-menu")', 'Escape closes quick-add at the root level');
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'dock quick-add menu');
      await browser.click('.prototype-dock-add-menu button:first-child', { preserveViewportPosition: true });
      await waitFor(browser, 'document.querySelectorAll(".prototype-dock-state-card").length === 2', 'hover modifier created from dock');
      const branchEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const cards = Array.from(document.querySelectorAll('.prototype-dock-state-card'));
        const active = panel?.querySelector('.prototype-dock-active-artboard');
        const saved = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}');
        const scopeId = panel?.getAttribute('data-scope-id');
        const transitions = Array.from(document.querySelectorAll('.prototype-dock-state-card'));
        return {
          cards: cards.length,
          selectedStateId: saved[scopeId]?.selectedStateId ?? null,
          activeLayer: active?.getAttribute('data-state-layer') ?? null,
          activeStateId: active?.getAttribute('data-state-id') ?? null,
          dockStillExpanded: document.querySelector('[data-testid="prototype-floating-dock"]')?.getAttribute('data-dock-state') === 'expanded',
          branchBadge: Boolean(document.querySelector('.prototype-dock-branch-badge')),
          // The branch has a Hover transition in the canonical scope; graph view exposes it below.
          stateIds: cards.map((card) => card.getAttribute('data-state-id')),
        };
      })()`);
      expect(branchEvidence.cards).toBe(2);
      expect(branchEvidence.activeLayer).toBe('modifier');
      expect(branchEvidence.activeStateId).toBe(branchEvidence.selectedStateId);
      expect(branchEvidence.dockStillExpanded).toBe(true);
      expect(branchEvidence.stateIds).toContain(sourceStateId);

      const firstBranchId = branchEvidence.activeStateId;
      const firstPathEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const scopeId = panel?.getAttribute('data-scope-id');
        const memory = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}')[scopeId];
        return {
          activeBranchParentId: memory?.activeBranchParentId ?? null,
          parentAnchor: document.querySelector('.prototype-dock-card-wrap.is-parent-anchor [data-state-id]')?.getAttribute('data-state-id') ?? null,
        };
      })()`);
      expect(firstPathEvidence.activeBranchParentId).toBe(sourceStateId);
      expect(firstPathEvidence.parentAnchor).toBe(sourceStateId);

      // The quick-add action must branch from the visible selected child,
      // not from a stale parent selection outside the current dock level.
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'nested dock quick-add menu');
      await browser.click('.prototype-dock-add-menu button:nth-child(2)', { preserveViewportPosition: true });
      await waitFor(browser, 'document.querySelectorAll(".prototype-dock-state-card").length === 2', 'nested child state created in current dock branch');
      const nestedPathEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const scopeId = panel?.getAttribute('data-scope-id');
        const memory = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}')[scopeId];
        return {
          activeBranchParentId: memory?.activeBranchParentId ?? null,
          parentAnchor: document.querySelector('.prototype-dock-card-wrap.is-parent-anchor [data-state-id]')?.getAttribute('data-state-id') ?? null,
          cards: Array.from(document.querySelectorAll('.prototype-dock-state-card')).map((card) => card.getAttribute('data-state-id')),
          breadcrumbCount: document.querySelectorAll('.prototype-dock-breadcrumb button').length,
        };
      })()`);
      expect(nestedPathEvidence.activeBranchParentId).toBe(firstBranchId);
      expect(nestedPathEvidence.parentAnchor).toBe(firstBranchId);
      expect(nestedPathEvidence.cards).toHaveLength(2);
      expect(nestedPathEvidence.breadcrumbCount).toBe(3);

      await browser.evaluate(`(() => {
        const card = document.querySelector('.prototype-dock-card-wrap.is-parent-anchor .prototype-dock-state-card');
        const rect = card?.getBoundingClientRect();
        if (!card || !rect) throw new Error('Nested dock parent anchor is missing for Escape sequencing.');
        card.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: rect.left + rect.width / 2,
          clientY: rect.top + rect.height / 2,
        }));
      })()`);
      await waitFor(browser, '!!document.querySelector(".prototype-dock-context-menu")', 'nested parent anchor context menu');
      await browser.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await waitFor(browser, '!document.querySelector(".prototype-dock-context-menu")', 'first Escape dismisses nested context menu');
      const pathAfterMenuDismiss = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const scopeId = panel?.getAttribute('data-scope-id');
        return JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}')[scopeId]?.activeBranchParentId ?? null;
      })()`);
      expect(pathAfterMenuDismiss).toBe(firstBranchId);

      await browser.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
      await waitFor(browser, `JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}")[document.querySelector("[data-testid=prototype-canvas-panel]").getAttribute("data-scope-id")]?.activeBranchParentId === ${JSON.stringify(sourceStateId)}`, 'Escape moves up one dock level');
      await browser.click('.prototype-dock-card-wrap.is-parent-anchor .prototype-dock-state-name', { preserveViewportPosition: true });
      await waitFor(browser, 'JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}")[document.querySelector("[data-testid=prototype-canvas-panel]").getAttribute("data-scope-id")]?.activeBranchParentId === null', 'clicking the parent anchor returns to the root state row');

      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'Prototype Dock plus menu');
      await browser.click('[data-testid="prototype-dock-collapse"]', { preserveViewportPosition: true });
      await waitFor(browser, 'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") === "resting"', 'Resting Pill');
      const foldedEvidence = await browser.evaluate(`(() => ({
        pillHeight: document.querySelector('[data-testid="prototype-floating-dock"]')?.getBoundingClientRect().height ?? null,
        stateCardsUnmounted: !document.querySelector('.prototype-dock-state-card'),
        addMenuUnmounted: !document.querySelector('.prototype-dock-add-menu'),
      }))()`);
      expect(foldedEvidence).toEqual({ pillHeight: 32, stateCardsUnmounted: true, addMenuUnmounted: true });
      const mainDockSelector = await ensurePrototypeDockExpanded(browser, 'Main Canvas Dock expanded after Resting Pill');
      await waitFor(
        browser,
        '(() => { const dock = document.querySelector(' + JSON.stringify(mainDockSelector) + '); const card = dock?.querySelector(".prototype-dock-state-card"); return dock?.getAttribute("data-dock-state") === "expanded" && dock.querySelectorAll(".prototype-dock-state-card").length === 1 && card?.getAttribute("data-state-id") === ' + JSON.stringify(sourceStateId) + '; })()',
        'Expanded Dock returns to the single root state after Resting Pill',
      );
      const expandedRootEvidence = await browser.evaluate('(() => { const dock = document.querySelector(' + JSON.stringify(mainDockSelector) + '); const scopeId = dock?.getAttribute("data-scope-id"); const memory = JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}")[scopeId]; return { cardIds: Array.from(dock?.querySelectorAll(".prototype-dock-state-card") ?? []).map((card) => card.getAttribute("data-state-id")), activeBranchParentId: memory?.activeBranchParentId ?? null, dockExpanded: memory?.dockExpanded ?? null }; })()');
      expect(expandedRootEvidence).toEqual({
        cardIds: [sourceStateId],
        activeBranchParentId: null,
        dockExpanded: true,
      });
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'Prototype Dock plus menu');
      await browser.click('[data-testid="prototype-flow-toggle"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'switch to transition flow graph');
      await waitFor(browser, 'JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}")[document.querySelector("[data-testid=prototype-canvas-panel]").getAttribute("data-scope-id")]?.selectedStateId', 'scoped local artboard selection memory');
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'Prototype Dock plus menu');
      await browser.click('[data-testid="prototype-dock-collapse"]', { preserveViewportPosition: true });
      await waitFor(browser, 'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") === "resting"', 'fold the dock while Flow Graph is open');
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-state-graph]")', 'unmount Flow Graph when the dock is folded');
      await ensurePrototypeDockExpanded(browser);
      await waitFor(
        browser,
        '(() => { const dock = document.querySelector(' + JSON.stringify(mainDockSelector) + '); const card = dock?.querySelector(".prototype-dock-state-card"); return dock?.getAttribute("data-dock-state") === "expanded" && dock.querySelectorAll(".prototype-dock-state-card").length === 1 && card?.getAttribute("data-state-id") === ' + JSON.stringify(sourceStateId) + '; })()',
        'restore the expanded root state dock without flattening nested children',
      );
      await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'Prototype Dock plus menu');
      await browser.click('[data-testid="prototype-flow-toggle"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-graph]")', 'reopen Flow Graph from the expanded dock');
      // Keep the three dock-created states, but remove both Dock-created transitions
      // so the existing graph connection scenario starts with zero edges.
      // The empty global Properties Inspector can cover the shared-camera graph
      // in compact layouts even when no layer is selected.
      await hidePropertiesInspector(browser);
      for (let index = 0; index < 2; index += 1) {
        await browser.click('[data-edge-id]');
        await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector]")', 'select a Dock-created transition');
        const deleteEdgeSelector = '[data-testid="prototype-edge-inspector"] .prototype-delete-state';
        await browser.evaluate('document.querySelector(' + JSON.stringify(deleteEdgeSelector) + ')?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })');
        await browser.click(deleteEdgeSelector, { preserveViewportPosition: true });
        await waitFor(
          browser,
          'document.querySelectorAll("[data-edge-id]").length === ' + (1 - index),
          'remove Dock-created transition before graph connection coverage',
        );
      }

      const initialGraphZoomPercent = await browser.evaluate(
        'Number.parseFloat(document.querySelector(".prototype-graph-tools > div > span")?.textContent ?? "")',
      );
      expect(initialGraphZoomPercent).toBeGreaterThan(0);
      for (let zoomStep = 0; zoomStep < 6; zoomStep += 1) {
        await browser.click('[aria-label="Zoom out prototype graph"]', { preserveViewportPosition: true });
      }
      const finalGraphZoomPercent = await browser.evaluate(
        'Number.parseFloat(document.querySelector(".prototype-graph-tools > div > span")?.textContent ?? "")',
      );
      expect(finalGraphZoomPercent).toBeLessThan(initialGraphZoomPercent);
      const graphPortBounds = await browser.evaluate(`(() => {
        const stageElement = document.querySelector('.prototype-graph-stage');
        const stage = stageElement?.getBoundingClientRect();
        const sourcePort = document.querySelector('[data-prototype-connect-source]');
        const sourceStateId = sourcePort?.getAttribute('data-prototype-connect-source') ?? null;
        const targetPort = Array.from(document.querySelectorAll('[data-prototype-connect-target]'))
          .find((candidate) => candidate.getAttribute('data-prototype-connect-target') !== sourceStateId);
        const targetStateId = targetPort?.getAttribute('data-prototype-connect-target') ?? null;
        const source = sourcePort?.getBoundingClientRect();
        const target = targetPort?.getBoundingClientRect();
        const centerInside = (rect) => Boolean(
          stage && rect && rect.width > 0 && rect.height > 0 &&
          rect.left + rect.width / 2 >= stage.left &&
          rect.left + rect.width / 2 <= stage.right &&
          rect.top + rect.height / 2 >= stage.top &&
          rect.top + rect.height / 2 <= stage.bottom
        );
        const describe = (rect) => rect ? {
          left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
          width: rect.width, height: rect.height,
          centerX: rect.left + rect.width / 2, centerY: rect.top + rect.height / 2,
        } : null;
        const world = document.querySelector('.prototype-graph-world');
        const graphShell = document.querySelector('.prototype-graph-shell');
        const panel = stageElement?.closest('.prototype-canvas-panel');
        const overlayHost = document.querySelector('.prototype-canvas-overlay-host');
        const appShell = document.querySelector('.app-shell');
        const canvasStage = document.querySelector('.canvas-stage');
        const sourceCard = sourcePort?.closest('.prototype-graph-state');
        const targetCard = targetPort?.closest('.prototype-graph-state');
        const describeElement = (element) => {
          if (!element) return null;
          const style = getComputedStyle(element);
          return {
            rect: describe(element.getBoundingClientRect()),
            tag: element.tagName,
            className: typeof element.className === 'string' ? element.className : element.className?.baseVal ?? '',
            position: style.position,
            zIndex: style.zIndex,
            left: style.left,
            top: style.top,
            right: style.right,
            bottom: style.bottom,
            display: style.display,
            justifyContent: style.justifyContent,
            alignItems: style.alignItems,
            transform: style.transform,
            transformOrigin: style.transformOrigin,
            overflow: style.overflow,
            overflowX: style.overflowX,
            overflowY: style.overflowY,
            pointerEvents: style.pointerEvents,
            isolation: style.isolation,
            offsetParent: element.offsetParent
              ? { tag: element.offsetParent.tagName, className: element.offsetParent.className ?? '' }
              : null,
          };
        };
        return {
          sourceStateId,
          targetStateId,
          sourceInside: centerInside(source),
          targetInside: centerInside(target),
          stage: describe(stage),
          source: describe(source),
          target: describe(target),
          sourceCard: describeElement(sourceCard),
          targetCard: describeElement(targetCard),
          world: describeElement(world),
          graphShell: describeElement(graphShell),
          stageStyle: describeElement(stageElement),
          panel: describeElement(panel),
          overlayHost: describeElement(overlayHost),
          appShell: describeElement(appShell),
          canvasStage: describeElement(canvasStage),
          canvasStageTransform: canvasStage ? getComputedStyle(canvasStage).transform : null,
          zoom: document.querySelector('.prototype-graph-tools > div > span')?.textContent ?? null,
          devicePixelRatio: window.devicePixelRatio,
          viewport: { width: innerWidth, height: innerHeight },
        };
      })()`);
      expect(
        {
          sourceInside: graphPortBounds.sourceInside,
          targetInside: graphPortBounds.targetInside,
          distinctStates: Boolean(
            graphPortBounds.sourceStateId
            && graphPortBounds.targetStateId
            && graphPortBounds.sourceStateId !== graphPortBounds.targetStateId
          ),
        },
        JSON.stringify(graphPortBounds),
      ).toEqual({ sourceInside: true, targetInside: true, distinctStates: true });
      const wireGesture = await browser.evaluate(`(() => {
        const scopeId = document.querySelector('.prototype-canvas-panel small')?.textContent ?? '';
        const graphMemory = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}')[scopeId];
        // Interact Mode starts from the scope's initial state. Author this
        // scroll transition from that same state; using the currently selected
        // graph card can create an edge that the runtime can never enter.
        const initialCard = Array.from(document.querySelectorAll('.prototype-graph-state'))
          .find((card) => card.querySelector('em')?.textContent?.trim() === 'Initial');
        const activeStateId = initialCard?.dataset.stateId;
        if (!activeStateId) throw new Error('Prototype graph initial state card is missing.');
        initialCard.click();
        const source = Array.from(document.querySelectorAll('[data-prototype-connect-source]'))
          .find((candidate) => candidate.dataset.prototypeConnectSource === activeStateId);
        const target = Array.from(document.querySelectorAll('[data-prototype-connect-target]'))
          .find((candidate) => candidate.dataset.prototypeConnectTarget !== activeStateId);
        if (!source || !target) throw new Error('Prototype graph connection handles for the initial runtime state are missing.');
        return {
          source: source.dataset.prototypeConnectSource,
          target: target.dataset.prototypeConnectTarget,
          sourceSelector: '[data-prototype-connect-source="' + source.dataset.prototypeConnectSource + '"]',
          targetSelector: '[data-prototype-connect-target="' + target.dataset.prototypeConnectTarget + '"]',
        };
      })()`);
      expect(wireGesture.source).not.toBe(wireGesture.target);
      const graphSourceHit = await browser.evaluate(`(() => {
        const source = document.querySelector(${JSON.stringify(wireGesture.sourceSelector)});
        const rect = source?.getBoundingClientRect();
        const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
        return {
          sourceExists: Boolean(source),
          sourceHit: Boolean(source && hit?.closest('[data-prototype-connect-source]') === source),
          hitTag: hit?.tagName ?? null,
          hitClass: hit?.className?.baseVal ?? hit?.className ?? null,
          bounds: rect?.toJSON() ?? null,
        };
      })()`);
      expect(graphSourceHit.sourceHit, JSON.stringify(graphSourceHit)).toBe(true);
      await browser.evaluate(`(() => {
        window.__folioGraphPointerTrace = [];
        for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'mousedown', 'mouseup']) {
          document.addEventListener(type, (event) => {
            const element = event.target instanceof Element ? event.target : null;
            const stage = document.querySelector('.prototype-graph-stage');
            const pointHit = typeof event.clientX === 'number'
              ? document.elementFromPoint(event.clientX, event.clientY)
              : null;
            window.__folioGraphPointerTrace.push({
              type: event.type,
              target: element?.getAttribute('data-prototype-connect-source')
                ? 'source:' + element.getAttribute('data-prototype-connect-source')
                : element?.getAttribute('data-prototype-connect-target')
                  ? 'target:' + element.getAttribute('data-prototype-connect-target')
                  : element?.className?.baseVal ?? element?.className ?? element?.tagName ?? null,
              stageInPath: Boolean(stage && event.composedPath().includes(stage)),
              hitAtPoint: pointHit?.getAttribute?.('data-prototype-connect-target')
                ? 'target:' + pointHit.getAttribute('data-prototype-connect-target')
                : pointHit?.className?.baseVal ?? pointHit?.className ?? pointHit?.tagName ?? null,
              x: event.clientX,
              y: event.clientY,
              pointerId: event.pointerId ?? null,
              button: event.button,
              buttons: event.buttons,
              defaultPrevented: event.defaultPrevented,
            });
          }, true);
        }
      })()`);
      await browser.drag(wireGesture.sourceSelector, wireGesture.targetSelector);
      const graphConnectionEvidence = await browser.evaluate(`(() => ({
        edgeCount: document.querySelectorAll('[data-edge-id]').length,
        source: ${JSON.stringify(wireGesture.source)},
        target: ${JSON.stringify(wireGesture.target)},
        trace: window.__folioGraphPointerTrace ?? [],
        graphStage: (() => {
          const stage = document.querySelector('.prototype-graph-stage');
          return stage ? {
            bounds: stage.getBoundingClientRect().toJSON(),
            pointerEvents: getComputedStyle(stage).pointerEvents,
            capture: stage.hasPointerCapture?.(1) ?? false,
          } : null;
        })(),
      }))()`);
      if (graphConnectionEvidence.edgeCount !== 1) {
        throw new Error('State graph drag did not create an edge: ' + JSON.stringify(graphConnectionEvidence));
      }
      await browser.evaluate(`(() => {
        const edge = document.querySelector('[data-edge-id]');
        edge?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector]")', 'transition quick inspector');
      await browser.click('[data-testid="prototype-edge-inspector-close"]');
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-edge-inspector]") && !document.querySelector("[data-testid=prototype-state-inspector]")', 'close the transition inspector');
      await waitFor(browser, 'Object.values(JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}")).some((memory) => memory.inspectorOpen === false)', 'persist inspector closed state');
      await browser.click('[data-edge-id]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector]")', 'reopen transition inspector from midpoint triangle');
      await browser.evaluate(`(() => {
        const button = Array.from(document.querySelectorAll('button')).find((item) => item.textContent.includes('Attach Custom Logic'));
        button?.click();
      })()`);
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-custom-logic-badge]")', 'attach Custom Logic fragment');
      const customLogicBadgeReachability = await browser.evaluate(`(() => {
        const badge = document.querySelector('[data-testid="prototype-custom-logic-badge"]');
        if (!badge) return null;
        badge.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        const rect = badge.getBoundingClientRect();
        const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        return {
          fullyVisible: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight,
          realHitTarget: document.elementFromPoint(point.x, point.y)?.closest('button') === badge,
          inspectorScrollTop: badge.closest('.prototype-state-inspector')?.scrollTop ?? null,
          rect: rect.toJSON(),
        };
      })()`);
      expect(customLogicBadgeReachability).toMatchObject({ fullyVisible: true, realHitTarget: true });
      await browser.click('[data-testid="prototype-custom-logic-badge"]', { preserveViewportPosition: true });
      await waitFor(browser, '!!document.querySelector("[role=dialog][aria-label=\\"Custom Logic editor\\"]")', 'X-Ray Node Logic projection');
      const projectionEvidence = await browser.evaluate(`(() => ({
        visible: !!document.querySelector('[role="dialog"][aria-label="Custom Logic editor"]'),
        projectGraphCount: window.__folioEditorStore?.getState?.().editorState?.project?.logicGraphs?.length ?? null,
      }))()`);
      expect(projectionEvidence.visible).toBe(true);
      await browser.evaluate(`(() => {
        const close = document.querySelector('.prototype-edge-logic-header button');
        close?.click();
      })()`);
      await waitFor(browser, '!document.querySelector("[role=dialog][aria-label=\\"Custom Logic editor\\"]")', 'close X-Ray projection');
      await browser.evaluate(`(() => {
        const button = Array.from(document.querySelectorAll('button')).find((item) => item.textContent.includes('Detach Custom Logic'));
        button?.click();
      })()`);
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-custom-logic-badge]")', 'detach edge Custom Logic');

      await browser.evaluate(`(() => {
        const inspector = document.querySelector('[data-testid="prototype-edge-inspector"]');
        const trigger = inspector?.querySelector('[data-testid="prototype-edge-trigger-type"]');
        if (!(trigger instanceof HTMLSelectElement)) {
          throw new Error('Transition Trigger selector is missing from the Edge Inspector.');
        }
        if (trigger.closest('label')?.querySelector('span')?.textContent?.trim() !== 'Trigger') {
          throw new Error('Transition Trigger selector resolved to a different Inspector field.');
        }
        trigger.value = 'scrollTrigger';
        trigger.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-scroll-trigger-fields]")', 'scroll-trigger configuration');
      const scrollConfig = await browser.evaluate(`(() => {
        const fields = document.querySelector('[data-testid="prototype-scroll-trigger-fields"]');
        const section = fields?.querySelector('select');
        const range = fields?.querySelectorAll('input[role="spinbutton"]');
        if (!section || !range || range.length !== 2 || !section.value) throw new Error('Scroll trigger section/range controls are incomplete.');
        range[0].value = '0.2';
        range[0].dispatchEvent(new Event('input', { bubbles: true }));
        range[0].dispatchEvent(new Event('change', { bubbles: true }));
        range[1].value = '0.8';
        range[1].dispatchEvent(new Event('input', { bubbles: true }));
        range[1].dispatchEvent(new Event('change', { bubbles: true }));
        return { sectionId: section.value, start: range[0].value, end: range[1].value };
      })()`);
      expect(Number(scrollConfig.start)).toBe(0.2);
      expect(Number(scrollConfig.end)).toBe(0.8);
      const interactionRuntimeAfterAnchorModeCycle = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>/scopeEventEvaluator|scopeTransitionAnimation/.test(name))',
      );
      expect(interactionRuntimeAfterAnchorModeCycle.length).toBeGreaterThan(0);
      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(browser, 'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"', 'Interact Mode for scroll bridge');
      await waitFor(browser, 'performance.getEntriesByType("resource").some((entry) => entry.name.includes("prototypeScrollExperienceBridge"))', 'lazy Scroll Experience bridge chunk');
      await browser.evaluate(`(() => {
        document.dispatchEvent(new CustomEvent('folio-scroll-progress', {
          detail: {
            clipId: 'prototype-browser-scroll',
            sectionId: ${JSON.stringify(scrollConfig.sectionId)},
            scrollContainerNodeId: null,
            componentId: null,
            instanceId: null,
            targetNodeIds: [],
            progress: 0.5,
            timeMs: 0,
          },
        }));
      })()`);
      await waitFor(
        browser,
        'window.__folioPrototypeBridgeDebug?.some((entry) => (entry.stage === "transition-animation-started" || entry.stage === "transition-has-no-animation-tracks" || entry.stage === "transition-committed-without-animation") && entry.toStateId === ' + JSON.stringify(wireGesture.target) + ')',
        'Scroll Experience drives Prototype Main Canvas transition',
      );
      await browser.click('[data-testid="main-prototype-edit-mode"]');
      await waitFor(browser, 'document.querySelector("[data-testid=main-prototype-edit-mode]")?.getAttribute("aria-pressed") === "true"', 'return to Edit Mode after scroll transition');
      await browser.click('[data-edge-id]');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-edge-inspector]")', 'reselect transition edge after returning to Edit Mode');
      await browser.click('[data-testid="prototype-edge-inspector"] .prototype-delete-state');
      await waitFor(browser, 'document.querySelectorAll("[data-edge-id]").length === 0', 'delete transition edge');

      const interactionRuntimeAfterScroll = await browser.evaluate(
        'performance.getEntriesByType("resource").map((entry)=>entry.name).filter((name)=>/scopeEventEvaluator|scopeTransitionAnimation/.test(name))',
      );
      expect(interactionRuntimeAfterScroll.length).toBeGreaterThan(0);

      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(browser, 'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"', 'Interact Mode');
      await waitFor(
        browser,
        'performance.getEntriesByType("resource").some((entry)=>/scopeEventEvaluator|scopeTransitionAnimation/.test(entry.name))',
        'lazy Prototype event and motion runtime load after Interact Mode',
      );
      await browser.click('[data-testid="main-prototype-edit-mode"]');
      await waitFor(browser, 'document.querySelector("[data-testid=main-prototype-edit-mode]")?.getAttribute("aria-pressed") === "true"', 'return to Edit Mode');
      await waitFor(browser, 'document.querySelector("[data-testid=main-editing-state]")?.textContent.includes("State 2")', 'frozen selected state');
      const initialMarkers = await browser.evaluate(
        'Array.from(document.querySelectorAll(".prototype-dock-trigger-badge")).map((node)=>node.textContent).filter((value)=>value === "●")',
      );
      expect(initialMarkers).toEqual(['●']);

      const resetControlEvidence = await browser.evaluate(`(() => ({
        controls: Array.from(document.querySelectorAll('.prototype-mode-controls')).map((control) => control.outerHTML),
        bridgeTrace: window.__folioPrototypeBridgeDebug ?? [],
        storageMemory: JSON.parse(localStorage.getItem('folio.prototype-canvas.runtime-memory.v1') || '{}')
          [document.querySelector('.prototype-canvas-panel small')?.textContent ?? ''] ?? null,
        editingLabel: document.querySelector('[data-testid="main-editing-state"]')?.textContent ?? null,
        editModePressed: document.querySelector('[data-testid="main-prototype-edit-mode"]')?.getAttribute('aria-pressed') ?? null,
        resetButton: document.querySelector('[data-testid="main-reset-prototype-state"]')?.outerHTML ?? null,
      }))()`);
      expect(resetControlEvidence.resetButton).not.toBeNull();
      await browser.click('[data-testid="main-reset-prototype-state"]');
      await waitFor(browser, '!document.querySelector("[data-testid=main-editing-state]")', 'reset to initial preview');
      const initialAfterReset = await browser.evaluate(
        'document.querySelector(".prototype-canvas-panel small")?.textContent',
      );
      expect(initialAfterReset).toMatch(/^(page|component):/);

      // Flow Graph uses a higher canvas layer than the Dock. Return to the
      // Dock through its real UI control before attempting to select a state;
      // otherwise the card is intentionally non-interactive beneath the graph.
      if (await browser.evaluate('!!document.querySelector("[data-testid=prototype-state-graph]")')) {
        await browser.click('[data-testid="prototype-graph-return-to-dock"]', { preserveViewportPosition: true });
      }
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-state-graph]") && !!document.querySelector("[data-testid=prototype-floating-dock]")',
        'return from Flow Graph to the visible Prototype State Dock',
      );
      // Keep this memory test on a non-root branch. The Dock intentionally
      // renders only the active tree level, so a root reset has one visible
      // parent card even when the scope contains several descendants.
      const rootStateSelector = '[data-testid="prototype-dock-select-state-' + sourceStateId + '"]';
      await browser.click(rootStateSelector, { preserveViewportPosition: true });
      await waitFor(
        browser,
        'JSON.parse(localStorage.getItem("folio.prototype-canvas.graph-ui-memory.v2") || "{}")[document.querySelector("[data-testid=prototype-canvas-panel]").getAttribute("data-scope-id")]?.selectedStateId === ' + JSON.stringify(sourceStateId),
        'select root state before scoped memory snapshot',
      );
      const rootBranchSelector = '[data-testid="prototype-dock-branch-' + sourceStateId + '"]';
      await browser.click(rootBranchSelector, { preserveViewportPosition: true });
      await waitFor(browser, `(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const memory = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}')[panel?.getAttribute('data-scope-id')];
        return memory?.activeBranchParentId === ${JSON.stringify(sourceStateId)}
          && document.querySelectorAll('.prototype-dock-state-card[data-state-id]').length === 2
          && Boolean(document.querySelector(${JSON.stringify('[data-dock-testid="prototype-dock-state-' + firstBranchId + '"]')}));
      })()`, 'open the populated root branch before scoped memory snapshot');

      const memoryBeforeUnmount = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const scopeId = panel?.getAttribute('data-scope-id') ?? '';
        const memoryByScope = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}');
        return {
          scopeId,
          selectedStateId: memoryByScope[scopeId]?.selectedStateId ?? null,
          activeBranchParentId: memoryByScope[scopeId]?.activeBranchParentId ?? null,
          cardStateIds: Array.from(document.querySelectorAll('.prototype-dock-state-card[data-state-id]'))
            .map((card) => card.getAttribute('data-state-id')),
        };
      })()`);
      const expectedCardStateIds = [...memoryBeforeUnmount.cardStateIds].sort();
      expect(memoryBeforeUnmount.cardStateIds.length).toBeGreaterThan(1);
      expect(memoryBeforeUnmount.cardStateIds).toContain(sourceStateId);
      expect(memoryBeforeUnmount.cardStateIds).toContain(firstBranchId);
      expect(memoryBeforeUnmount.activeBranchParentId).toBe(sourceStateId);
      expect(new Set(memoryBeforeUnmount.cardStateIds).size).toBe(memoryBeforeUnmount.cardStateIds.length);
      expect(memoryBeforeUnmount.selectedStateId).toBeTruthy();
      expect(expectedCardStateIds).toContain(memoryBeforeUnmount.selectedStateId);

      await clickPrototypeCanvasToggle(browser);
      await waitFor(browser, '!document.querySelector("[data-testid=prototype-canvas-panel]")', 'Prototype Canvas unmount on hide');
      const hiddenState = await browser.evaluate(
        '({panel:!!document.querySelector("[data-testid=prototype-canvas-panel]"),cards:document.querySelectorAll(".prototype-dock-state-card[data-state-id]").length,' +
        'toggle:document.querySelector("[data-testid=prototype-canvas-toggle]")?.checked})',
      );
      expect(hiddenState).toEqual({ panel: false, cards: 0, toggle: false });

      await clickPrototypeCanvasToggle(browser);
      const restoreCardMemoryExpression = `(() => {
        const cards = Array.from(document.querySelectorAll('.prototype-dock-state-card[data-state-id]'));
        const actualCardStateIds = cards.map((card) => card.getAttribute('data-state-id')).sort();
        const expectedCardStateIds = ${JSON.stringify(expectedCardStateIds)};
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const scopeId = panel?.getAttribute('data-scope-id') ?? '';
        const memory = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}')[scopeId];
        const selectedCard = document.querySelector('.prototype-dock-state-card.is-selected[data-state-id]');
        return JSON.stringify(actualCardStateIds) === JSON.stringify(expectedCardStateIds)
          && memory?.activeBranchParentId === ${JSON.stringify(memoryBeforeUnmount.activeBranchParentId)}
          && selectedCard?.getAttribute('data-state-id') === ${JSON.stringify(memoryBeforeUnmount.selectedStateId)}
          && selectedCard?.getAttribute('aria-pressed') === 'true';
      })()`;
      await waitFor(browser, restoreCardMemoryExpression, 'scoped card memory restore');
      const memoryAfterRemount = await browser.evaluate(`(() => {
        const scopeId = document.querySelector('.prototype-canvas-panel small')?.textContent ?? '';
        const memoryByScope = JSON.parse(localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v2') || '{}');
        const selectedCard = document.querySelector('.prototype-dock-state-card.is-selected[data-state-id]');
        return {
          scopeId,
          selectedStateId: memoryByScope[scopeId]?.selectedStateId ?? null,
          activeBranchParentId: memoryByScope[scopeId]?.activeBranchParentId ?? null,
          selectedCardStateId: selectedCard?.getAttribute('data-state-id') ?? null,
          cardStateIds: Array.from(document.querySelectorAll('.prototype-dock-state-card[data-state-id]'))
            .map((card) => card.getAttribute('data-state-id')).sort(),
        };
      })()`);
      expect(memoryAfterRemount.scopeId).toBe(memoryBeforeUnmount.scopeId);
      expect(memoryAfterRemount.cardStateIds).toEqual(expectedCardStateIds);
      expect(memoryAfterRemount.activeBranchParentId).toBe(memoryBeforeUnmount.activeBranchParentId);
      expect(memoryAfterRemount.selectedStateId).toBe(memoryBeforeUnmount.selectedStateId);
      expect(memoryAfterRemount.selectedCardStateId).toBe(memoryBeforeUnmount.selectedStateId);
    } catch (error) {
      await logBrowserFailure(
        browser,
        "lazy-load/state creation",
        error,
        prototypeEventDiagnosticsExpression('main', 'hamburger-button'),
      );
      throw error;
    } finally {
      await browser?.close();
      await vite.close();
    }
  }, 180000);

  browserIt('opens a hamburger drawer outside a clipped Navbar, edits the frozen Open state and resets to Closed', async () => {
    const vite = await startViteApp();
    let browser;
    try {
      browser = await launchChromiumSession(vite.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-hamburger-prototype-',
        matchUrlPrefix: vite.url,
        waitForComplete: true,
        commandTimeoutMs: 60000,
      });
      let browserOperationSequence = 0;
      for (const method of ['evaluate', 'click', 'navigate', 'navigateToSeedPage', 'send', 'drag']) {
        const original = browser[method];
        if (typeof original !== 'function') continue;
        browser[method] = async (...args) => {
          const operationId = ++browserOperationSequence;
          const rawLabel = args[0];
          const label = typeof rawLabel === 'string'
            ? rawLabel.replace(/\\s+/g, ' ').slice(0, 180)
            : JSON.stringify(rawLabel ?? null).slice(0, 180);
          const startedAt = Date.now();
          try {
            const result = await original.apply(browser, args);
            const elapsedMs = Date.now() - startedAt;
            if (elapsedMs >= 800) {
              console.info('[GPU Hamburger browser operation] #' + operationId + ' ' + method
                + ' completed in ' + elapsedMs + 'ms; ' + label);
            }
            return result;
          } catch (error) {
            console.error('[GPU Hamburger browser operation] #' + operationId + ' ' + method
              + ' failed after ' + (Date.now() - startedAt) + 'ms; ' + label + '; ' + String(error));
            throw error;
          }
        };
      }
      await browser.navigateToSeedPage();
      const seed = await browser.evaluate(`(async () => {
        const factoryUrl = new URL('/src/core/document/factory.ts', location.origin).href;
        const persistenceUrl = new URL('/src/core/persistence/indexedDb.ts', location.origin).href;
        const factory = await import(factoryUrl);
        const persistence = await import(persistenceUrl);
        const project = factory.createInitialProject('Hamburger Prototype Browser Fixture');
        const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
        const navbar = factory.createFrameNode(80, 70, 560, 82, { name: 'Navbar' });
        navbar.id = 'navbar-master';
        navbar.clipContent = true;
        const trigger = factory.createRectNode();
        trigger.id = 'hamburger-button';
        trigger.name = 'Hamburger Button';
        trigger.x = 110;
        trigger.y = 88;
        trigger.width = 56;
        trigger.height = 48;
        trigger.parentId = navbar.id;
        const drawer = factory.createFrameNode(90, 170, 280, 270, { name: 'DrawerPanel' });
        drawer.id = 'drawer-panel';
        drawer.parentId = navbar.id;
        drawer.visible = false;
        drawer.overlay = true;
        const label = factory.createTextNode();
        label.id = 'drawer-label';
        label.name = 'Drawer Label';
        label.text = 'Hamburger menu';
        label.x = 120;
        label.y = 196;
        label.parentId = drawer.id;
        // Push the fixture over the automatic GPU threshold so this test proves
        // Interact Mode restores SVG hit targets for delegated node events.
        const gpuProbeNodes = Array.from({ length: 250 }, (_, index) => {
          const node = factory.createRectNode();
          node.id = 'gpu-probe-' + index;
          node.name = 'GPU Probe ' + index;
          node.x = 720 + (index % 25) * 8;
          node.y = 420 + Math.floor(index / 25) * 8;
          node.width = 4;
          node.height = 4;
          return node;
        });
        page.document.nodes = [navbar, trigger, drawer, label, ...gpuProbeNodes];
        page.prototypeScope = {
          schemaVersion: 1,
          scopeId: 'page:' + page.id,
          scopeKind: 'page',
          initialStateId: 'closed',
          states: {
            closed: {
              id: 'closed',
              name: 'Closed',
              layer: 'base',
              propertyOverrides: {
                [drawer.id]: { visible: false, x: 90, opacity: 0 },
              },
              addedNodeIds: [],
              graphPosition: { x: 40, y: 42 },
            },
            open: {
              id: 'open',
              name: 'Open',
              layer: 'modifier',
              propertyOverrides: {
                [drawer.id]: { visible: true, x: 110, opacity: 1 },
                [label.id]: { text: 'Hamburger opened', fill: '#333333' },
              },
              addedNodeIds: [],
              graphPosition: { x: 300, y: 42 },
            },
          },
          transitions: {
            open: {
              id: 'open',
              sourceStateId: 'closed',
              sourceNodeId: trigger.id,
              targetStateId: 'open',
              trigger: { type: 'click' },
              action: { type: 'setState', targetStateId: 'open' },
              motion: { easing: 'ease-out', durationMs: 5000 },
            },
          },
        };
        await persistence.saveProjectAndActivate(project);
        return { pageId: page.id, navbarId: navbar.id, drawerId: drawer.id, triggerId: trigger.id, labelId: label.id };
      })()`);
      expect(seed).toMatchObject({
        pageId: expect.any(String),
        navbarId: 'navbar-master',
        drawerId: 'drawer-panel',
        triggerId: 'hamburger-button',
        labelId: 'drawer-label',
      });

      await browser.navigate(vite.url);
      await waitFor(
        browser,
        'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
        'seeded hamburger project hydration',
        45000,
      );
      await waitFor(
        browser,
        'document.querySelector("svg.artboard[data-workspace=main]")?.getAttribute("data-renderer") === "gpu-hybrid"',
        'GPU hybrid activation for the high-node fixture',
        45000,
      );
      await clickPrototypeCanvasToggle(browser);
      await waitFor(browser, '!!document.querySelector("[data-state-id=open]")', 'seeded prototype states');
      await ensurePrototypeDockExpanded(browser);
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-floating-dock]")?.getAttribute("data-dock-state") === "expanded"',
        'Prototype State Dock expanded before selecting the Open card',
      );
      await waitFor(
        browser,
        '!!document.querySelector("[data-dock-testid=prototype-dock-state-closed]")',
        'Closed root state in the migrated Dock hierarchy',
      );
      await browser.click('[data-testid="prototype-dock-branch-closed"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        '!!document.querySelector("[data-dock-testid=prototype-dock-state-open]")',
        'Open child state inside the Closed branch',
      );
      const sourceBeforeBoardSelection = await browser.evaluate(`(() => {
        const source = document.querySelector('svg.artboard[data-workspace="main"]');
        return {
          drawer: source?.querySelector('[data-node-id="drawer-panel"]')?.outerHTML ?? null,
          label: source?.querySelector('[data-node-id="drawer-label"]')?.outerHTML ?? null,
          visibleOverrides: source?.getAttribute('data-test-visible-override-ids') ?? null,
        };
      })()`);
      await browser.evaluate(`(() => {
        const button = document.querySelector('[data-dock-testid="prototype-dock-state-open"]');
        const cards = button?.closest('.prototype-dock-cards');
        if (button && cards) {
          // The Open state is the second seeded card. Scroll the horizontal
          // dock rail to its far edge rather than scrolling the outer canvas.
          cards.scrollLeft = cards.scrollWidth;
          const buttonRect = button.getBoundingClientRect();
          const cardsRect = cards.getBoundingClientRect();
          const centerX = buttonRect.left + buttonRect.width / 2;
          if (centerX < cardsRect.left || centerX > cardsRect.right) {
            throw new Error('Open state card did not enter the visible dock rail after horizontal scroll: '
              + JSON.stringify({
                button: buttonRect.toJSON(),
                cards: cardsRect.toJSON(),
                scrollLeft: cards.scrollLeft,
                scrollWidth: cards.scrollWidth,
                clientWidth: cards.clientWidth,
              }));
          }
        }
      })()`);
      const openTitleEvidence = await browser.evaluate(`(() => {
        const button = document.querySelector('[data-dock-testid="prototype-dock-state-open"]');
        const rect = button?.getBoundingClientRect();
        const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
        const cards = button?.closest('.prototype-dock-cards');
        const content = button?.closest('.prototype-dock-content');
        const actions = content?.querySelector('.prototype-dock-actions');
        const targetRect = button?.getBoundingClientRect();
        const cardsRect = cards?.getBoundingClientRect();
        return {
          present: Boolean(button),
          disabled: button?.disabled ?? null,
          ariaPressed: button?.getAttribute('aria-pressed') ?? null,
          pointerEvents: button ? getComputedStyle(button).pointerEvents : null,
          targetRect: targetRect?.toJSON() ?? null,
          cardsRect: cardsRect?.toJSON() ?? null,
          contentRect: content?.getBoundingClientRect().toJSON() ?? null,
          actionsRect: actions?.getBoundingClientRect().toJSON() ?? null,
          cardsScroll: cards ? { left: cards.scrollLeft, width: cards.clientWidth, scrollWidth: cards.scrollWidth } : null,
          centerWithinCards: Boolean(targetRect && cardsRect
            && targetRect.left + targetRect.width / 2 >= cardsRect.left
            && targetRect.left + targetRect.width / 2 <= cardsRect.right),
          hitTag: hit?.tagName ?? null,
          hitClassName: hit instanceof Element ? String(hit.className?.baseVal ?? hit.className ?? '') : null,
          hitOuterHTML: hit instanceof Element ? hit.outerHTML.slice(0, 420) : null,
          hitTestId: hit?.closest('button')?.getAttribute('data-dock-testid') ?? null,
          dockRect: document.querySelector('[data-testid="prototype-floating-dock"]')?.getBoundingClientRect().toJSON() ?? null,
          panelRect: document.querySelector('[data-testid="prototype-canvas-panel"]')?.getBoundingClientRect().toJSON() ?? null,
          preactClickHandler: typeof button?._listeners?.click === 'function',
        };
      })()`);
      expect(openTitleEvidence.present).toBe(true);
      expect(openTitleEvidence.pointerEvents).toBe('auto');
      expect(openTitleEvidence.hitTestId, JSON.stringify(openTitleEvidence)).toBe('prototype-dock-state-open');
      await browser.click('[data-dock-testid="prototype-dock-state-open"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-artboard-title-open]")?.getAttribute("aria-pressed") === "true"',
        'select the Open Prototype artboard',
      );
      const sourceAfterBoardSelection = await browser.evaluate(`(() => {
        const source = document.querySelector('svg.artboard[data-workspace="main"]');
        return {
          drawer: source?.querySelector('[data-node-id="drawer-panel"]')?.outerHTML ?? null,
          label: source?.querySelector('[data-node-id="drawer-label"]')?.outerHTML ?? null,
          visibleOverrides: source?.getAttribute('data-test-visible-override-ids') ?? null,
        };
      })()`);
      expect(sourceAfterBoardSelection).toEqual(sourceBeforeBoardSelection);
      await openPrototypeDockSettings(browser, 'open');
      await waitFor(browser, '!!document.querySelector("[data-testid=prototype-state-inspector]")', 'explicitly open the state override inspector');

      const hamburgerLayerSelector = await searchLayer(browser, 'Hamburger Button');
      await browser.click(hamburgerLayerSelector);
      await waitFor(
        browser,
        'document.querySelector(".layer-row.selected")?.getAttribute("title")?.includes("Hamburger Button")',
        'preselected trigger layer',
      );
      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"',
        'Interact Mode for Main Canvas',
      );
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-canvas-panel]")?.classList.contains("is-source-interacting")',
        'Prototype projection yields hit testing to the source Canvas in Interact Mode',
      );
      await browser.evaluate(`(() => {
        const layers = document.querySelector('.layers-panel');
        const toggle = document.querySelector('.global-panel-toggle[aria-label="Show or hide Layers sidebar"]');
        if (layers && !layers.classList.contains('is-hidden')) toggle?.click();
      })()`);
      await waitFor(
        browser,
        'document.querySelector(".layers-panel")?.classList.contains("is-hidden") === true',
        'Layers sidebar hidden before activating a Canvas node',
      );
      await waitFor(
        browser,
        'document.querySelector("svg.artboard[data-workspace=main]")?.getAttribute("data-renderer") === "svg-dom"',
        'SVG DOM hit targets restored while Interact Mode is active',
      );
      const editorInputEvidence = await browser.evaluate(`(() => {
        const artboard = document.querySelector('svg.artboard[data-workspace="main"]');
        const target = document.querySelector('[data-node-id="hamburger-button"]');
        if (!artboard || !target) throw new Error('Interact Mode did not expose the trigger SVG wrapper');
        const rect = target.getBoundingClientRect();
        const x = rect.left + rect.width / 2;
        const y = rect.top + rect.height / 2;
        const pointerEvent = (type, clientX, clientY) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId: 42, pointerType: 'mouse',
          button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX, clientY,
        });
        const selectedBefore = document.querySelector('.layer-row.selected')?.getAttribute('title') ?? null;
        target.dispatchEvent(pointerEvent('pointerdown', x, y));
        artboard.dispatchEvent(pointerEvent('pointermove', x + 20, y + 20));
        target.dispatchEvent(pointerEvent('pointerup', x + 20, y + 20));
        const toolBefore = artboard.getAttribute('data-tool');
        window.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'r', code: 'KeyR', bubbles: true, cancelable: true,
        }));
        return {
          renderer: artboard.getAttribute('data-renderer'),
          toolSession: artboard.getAttribute('data-tool-session-kind'),
          previewNodeIds: artboard.getAttribute('data-preview-node-ids'),
          selectedBefore,
          selectedAfter: document.querySelector('.layer-row.selected')?.getAttribute('title') ?? null,
          toolBefore,
          toolAfter: artboard.getAttribute('data-tool'),
          triggerStillRendered: Boolean(document.querySelector('[data-node-id="hamburger-button"]')),
        };
      })()`);
      expect(editorInputEvidence.renderer).toBe('svg-dom');
      expect(editorInputEvidence.toolSession).toBe('idle');
      expect(editorInputEvidence.previewNodeIds).toBe('');
      expect(editorInputEvidence.selectedBefore).toContain('Hamburger Button');
      expect(editorInputEvidence.selectedAfter).toBe(editorInputEvidence.selectedBefore);
      expect(editorInputEvidence.toolAfter).toBe(editorInputEvidence.toolBefore);
      expect(editorInputEvidence.triggerStillRendered).toBe(true);
      await installPrototypeEventTrace(browser, 'main', 'hamburger-button');
      await browser.click('[data-node-id="hamburger-button"]');
      await waitFor(
        browser,
        '!!document.querySelector("[data-node-id=drawer-panel] .canvas-node[transform]")',
        'drawer tween frame published after delegated click',
      );
      await delay(120);
      const midTweenEvidence = await browser.evaluate(`(() => {
        const wrapper = document.querySelector('[data-node-id="drawer-panel"]');
        const visual = wrapper?.querySelector('.canvas-node') ?? wrapper;
        const shape = visual?.querySelector('rect');
        return {
          runtimeTransform: visual?.getAttribute('transform') ?? null,
          shapeX: shape?.getAttribute('x') ?? null,
        };
      })()`);
      expect(midTweenEvidence.runtimeTransform).not.toBeNull();
      expect(midTweenEvidence.shapeX).toBe('90');
      await browser.click('[data-testid="main-prototype-edit-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=main-editing-state]")?.textContent.includes("Open")',
        'Open state frozen in Edit Mode',
      );
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-artboard-title-open]")?.getAttribute("aria-pressed") === "true" && !document.querySelector("[data-testid=prototype-state-inspector]")',
        'frozen Open state is selected without auto-opening its inspector',
      );
      await openPrototypeDockSettings(browser, 'open');
      await waitFor(
        browser,
        'document.querySelector(".prototype-state-inspector h3")?.textContent === "Open"',
        'explicitly open the inspector for the frozen Open state',
      );
      const settledTweenEvidence = await browser.evaluate(`(() => {
        const wrapper = document.querySelector('[data-node-id="drawer-panel"]');
        const visual = wrapper?.querySelector('.canvas-node') ?? wrapper;
        const shape = visual?.querySelector('rect');
        return {
          runtimeTransform: visual?.getAttribute('transform') ?? null,
          shapeX: shape?.getAttribute('x') ?? null,
        };
      })()`);
      expect(settledTweenEvidence).toEqual({ runtimeTransform: null, shapeX: '110' });

      const overlayEvidence = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-node-id="drawer-panel"]');
        const navbar = document.querySelector('[data-node-id="navbar-master"]');
        if (!drawer || !navbar) return { drawer: Boolean(drawer), navbar: Boolean(navbar), clipAncestors: ['missing'] };
        const clipAncestors = [];
        for (let current = drawer; current && current.tagName?.toLowerCase() !== 'svg'; current = current.parentElement) {
          if (current.hasAttribute?.('clip-path')) clipAncestors.push(current.getAttribute('clip-path'));
        }
        return {
          drawer: true,
          navbar: true,
          clipAncestors,
          drawerBox: (() => { const box = drawer.getBoundingClientRect(); return { width: box.width, height: box.height }; })(),
          navbarBox: (() => { const box = navbar.getBoundingClientRect(); return { width: box.width, height: box.height }; })(),
        };
      })()`);
      expect(overlayEvidence.drawer).toBe(true);
      expect(overlayEvidence.navbar).toBe(true);
      expect(overlayEvidence.clipAncestors).toEqual([]);
      expect(overlayEvidence.drawerBox.width).toBeGreaterThan(0);
      expect(overlayEvidence.navbarBox.width).toBeGreaterThan(0);
      await browser.evaluate(`(() => {
        const select = document.querySelector('[data-testid="prototype-delta-override-node"]');
        select.value = 'drawer-label';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(
        browser,
        'Array.from(document.querySelectorAll(".prototype-field span")).some((node)=>node.textContent === "Text override")',
        'text override inspector',
      );
      await dispatchInputValue(
        browser,
        '[data-testid="prototype-text-override-input"]',
        'Hamburger text edited',
        'text override draft updated by InputEvent',
      );
      await browser.click('[data-testid="prototype-text-override-apply"]');
      await waitFor(
        browser,
        '(document.querySelector("[data-testid=prototype-artboard-board-open] [data-node-id=drawer-label]")?.textContent ?? "").replace(/\\s+/g, "").includes("Hamburgertextedited")',
        'edited label text rendered on the Prototype artboard',
      );
      await browser.evaluate(`(() => {
        const select = document.querySelector('[data-testid="prototype-delta-override-node"]');
        select.value = 'drawer-panel';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-fill-override-input]")',
        'fill override inspector for the DrawerPanel frame',
      );
      await dispatchInputValue(
        browser,
        '[data-testid="prototype-fill-override-input"]',
        '#ff0000',
        'fill override draft updated by InputEvent',
      );
      await browser.click('[data-testid="prototype-fill-override-apply"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-artboard-board-open] [data-node-id=drawer-panel] rect")?.getAttribute("fill") === "#ff0000"',
        'edited DrawerPanel fill rendered on the Prototype artboard',
      );
      const initialMarkerBeforeReset = await browser.evaluate(
        'Array.from(document.querySelectorAll("[data-testid=prototype-dock-initial-marker]")).map((node)=>node.textContent)',
      );
      expect(initialMarkerBeforeReset).toEqual(['●']);
      // The standard Inspector can remain open after editing a Prototype
      // override and visually cover the Main Canvas Reset control.
      await hidePropertiesInspector(browser);
      await browser.click('[data-testid="main-reset-prototype-state"]');
      await waitFor(browser, '!document.querySelector(".canvas-stage svg.artboard[data-workspace=main] [data-node-id=drawer-panel]")', 'reset to Closed initial state');
      const resetEvidence = await browser.evaluate(`(() => ({
        editingState: !!document.querySelector('[data-testid="main-editing-state"]'),
        initialState: Array.from(document.querySelectorAll('[data-testid="prototype-dock-initial-marker"]')).map((node)=>node.textContent),
        closedOverrideMemory: JSON.parse(localStorage.getItem('folio.prototype-canvas.runtime-memory.v1') || '{}')
          [document.querySelector('.prototype-canvas-panel small').textContent]?.editPreviewStateId ?? null,
      }))()`);
      expect(resetEvidence.editingState).toBe(false);
      expect(resetEvidence.initialState).toEqual(['●']);
      expect(resetEvidence.closedOverrideMemory).toBeNull();
      const persistedInitialStateId = await browser.evaluate(`(async () => {
        const persistence = await import(new URL('/src/core/persistence/indexedDb.ts', location.origin).href);
        const project = await persistence.loadMostRecentProject();
        const page = project?.pages.find((item) => item.id === '${seed.pageId}');
        return page?.prototypeScope?.initialStateId ?? null;
      })()`);
      expect(persistedInitialStateId).toBe('closed');

      const drawerLayerSelector = await searchLayer(browser, 'DrawerPanel');
      await browser.click(drawerLayerSelector);
      await waitFor(
        browser,
        'JSON.parse(localStorage.getItem("folio.prototype-canvas.runtime-memory.v1") || "{}")[document.querySelector(".prototype-canvas-panel small").textContent]?.autoRevealNodeIds?.includes("drawer-panel")',
        'hidden DrawerPanel Auto-Reveal UI memory',
      );
      await waitFor(
        browser,
        'document.querySelector("svg.artboard[data-workspace=main]")?.getAttribute("data-renderer") === "gpu-hybrid"',
        'GPU hybrid renderer remains active after Auto-Reveal',
      );
      await waitFor(
        browser,
        'document.querySelector("svg.artboard[data-workspace=main]")?.getAttribute("data-test-visible-override-ids")?.split(",").includes("drawer-panel")',
        'Auto-Revealed hidden layer is included in the GPU render list',
      );
    } catch (error) {
      await logBrowserFailure(
        browser,
        "GPU Hamburger / Main Canvas",
        error,
        prototypeEventDiagnosticsExpression('main', 'hamburger-button'),
      );
      throw error;
    } finally {
      await browser?.close();
      await vite.close();
    }
  }, 180000);

  browserIt('keeps a Component Canvas hamburger drawer outside its clipped Navbar through Prototype Open/Freeze/Reset', async () => {
    const vite = await startViteApp();
    let browser;
    try {
      browser = await launchChromiumSession(vite.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-component-prototype-',
        matchUrlPrefix: vite.url,
        waitForComplete: true,
        waitForStableClick: true,
        commandTimeoutMs: 30000,
      });
      let browserOperationId = 0;
      const traceBrowserOperation = (method, operation, describe) => async (...args) => {
        const id = ++browserOperationId;
        const detail = describe(...args);
        const startedAt = Date.now();
        console.info("[Component Canvas scope trace] #" + id + " " + method + " start " + detail);
        try {
          const result = await operation(...args);
          const durationMs = Date.now() - startedAt;
          if (durationMs >= 750) console.info("[Component Canvas scope trace] #" + id + " " + method + " completed in " + durationMs + "ms " + detail);
          return result;
        } catch (error) {
          console.error("[Component Canvas scope trace] #" + id + " " + method + " failed after " + (Date.now() - startedAt) + "ms " + detail + ": " + String(error));
          throw error;
        }
      };
      browser.evaluate = traceBrowserOperation("Runtime.evaluate", browser.evaluate.bind(browser), (expression) => String(expression).replace(/\s+/g, " ").slice(0, 220));
      browser.click = traceBrowserOperation("click", browser.click.bind(browser), (selector) => String(selector));
      browser.navigate = traceBrowserOperation("navigate", browser.navigate.bind(browser), (url) => String(url));
      browser.navigateToSeedPage = traceBrowserOperation("seed-page navigation", browser.navigateToSeedPage.bind(browser), () => "isolated IndexedDB origin");
      await browser.navigateToSeedPage();
      const seed = await browser.evaluate(`(async () => {
        const factory = await import(new URL('/src/core/document/factory.ts', location.origin).href);
        const persistence = await import(new URL('/src/core/persistence/indexedDb.ts', location.origin).href);
        const project = factory.createInitialProject('Component Prototype Browser Fixture');
        const page = project.pages.find((item) => item.id === project.activePageId) ?? project.pages[0];
        const navbar = factory.createFrameNode(600, 70, 180, 82, { name: 'Component Navbar' });
        navbar.id = 'component-navbar';
        navbar.clipContent = true;
        const trigger = factory.createRectNode();
        trigger.id = 'component-trigger';
        trigger.name = 'Component Trigger';
        // Keep the sample node clear of the State Dock's centered card row
        // while testing click-through on the overlapped source artboard.
        trigger.x = 640;
        trigger.y = 88;
        trigger.width = 64;
        trigger.height = 48;
        trigger.parentId = navbar.id;
        const drawer = factory.createFrameNode(620, 150, 260, 210, { name: 'Component Drawer' });
        drawer.id = 'component-drawer';
        drawer.parentId = navbar.id;
        drawer.visible = false;
        drawer.overlay = true;
        const label = factory.createTextNode();
        label.id = 'component-label';
        label.name = 'Component Label';
        label.text = 'Closed component';
        label.x = 650;
        label.y = 185;
        label.parentId = drawer.id;
        const component = {
          id: 'component-prototype-menu',
          name: 'Prototype Menu',
          createdAt: '2026-12-22T00:00:00.000Z',
          updatedAt: '2026-12-22T00:00:00.000Z',
          document: {
            ...page.document,
            id: 'component-prototype-menu-document',
            name: 'Prototype Menu',
            nodes: [navbar, trigger, drawer, label],
          },
          prototypeScope: {
            schemaVersion: 1,
            scopeId: 'component:component-prototype-menu',
            scopeKind: 'component',
            initialStateId: 'closed',
            states: {
              closed: {
                id: 'closed',
                name: 'Closed',
                layer: 'base',
                propertyOverrides: {
                  [drawer.id]: { visible: false, x: 620, opacity: 0 },
                },
                addedNodeIds: [],
                graphPosition: { x: 0, y: 0 },
              },
              open: {
                id: 'open',
                name: 'Open',
                layer: 'modifier',
                propertyOverrides: {
                  [drawer.id]: { visible: true, x: 645, opacity: 1 },
                  [label.id]: { text: 'Component opened' },
                },
                addedNodeIds: [],
                graphPosition: { x: 300, y: 40 },
              },
            },
            transitions: {
              open: {
                id: 'open',
                sourceStateId: 'closed',
                sourceNodeId: trigger.id,
                targetStateId: 'open',
                trigger: { type: 'click' },
                action: { type: 'setState', targetStateId: 'open' },
                motion: { easing: 'ease-out', durationMs: 4000 },
              },
            },
          },
        };
        project.components = [component];
        await persistence.saveProjectAndActivate(project);
        return { componentId: component.id, navbarId: navbar.id, triggerId: trigger.id, drawerId: drawer.id };
      })()`);
      expect(seed).toEqual({
        componentId: 'component-prototype-menu',
        navbarId: 'component-navbar',
        triggerId: 'component-trigger',
        drawerId: 'component-drawer',
      });

      await browser.navigate(vite.url);
      await waitFor(
        browser,
        'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
        'Component Prototype fixture hydration',
        45000,
      );
      await browser.evaluate('(() => { const button = document.querySelector("[aria-label=\\\"Open Component Rack\\\"]"); if (!button) throw new Error("Open Component Rack control missing"); button.click(); })()');
      await waitFor(browser, '!!document.querySelector(".component-rack-panel.is-open")', 'Component Rack open');
      await browser.evaluate(`(() => {
        window.__prototypeEditMasterClicks = [];
        document.addEventListener('click', (event) => {
          const target = event.target instanceof Element ? event.target.closest('button[title="Edit Prototype Menu master"]') : null;
          if (target) window.__prototypeEditMasterClicks.push({
            title: target.title,
            defaultPrevented: event.defaultPrevented,
            activeElement: document.activeElement?.getAttribute?.('title') ?? document.activeElement?.tagName ?? null,
          });
        }, true);
      })()`);
      await browser.click('button[title="Edit Prototype Menu master"]');
      await waitFor(
        browser,
        '!document.querySelector(".component-rack-panel")?.classList.contains("is-open")',
        'Component Rack closes after editing a master',
      );
      await waitFor(
        browser,
        '!!document.querySelector(".component-canvas-window")',
        'Component Canvas window becomes visible',
        22500,
      );
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=component-prototype-interact-mode]")',
        'Component Canvas Prototype controls mount',
        22500,
      );

      await assertPrototypeToggleKeepsArtboardAnchor(browser, 'component');
      await waitFor(
        browser,
        'document.querySelector(".prototype-canvas-panel small")?.textContent === "component:component-prototype-menu"',
        'component-scoped Prototype Canvas mounted',
      );
      await waitFor(
        browser,
        '(() => { const rect = document.querySelector(".app-shell")?.getBoundingClientRect(); return !!rect && Math.abs(rect.top) < 1 && Math.abs(rect.left) < 1 && Math.abs(rect.bottom - window.innerHeight) < 1; })()',
        'application workspace remains anchored to the viewport',
      );
      const componentPrototypeSurface = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const componentWindow = document.querySelector('.component-canvas-window');
        const scrollArea = componentWindow?.querySelector('.canvas-scroll-area');
        const source = scrollArea?.querySelector('.canvas-stage svg.artboard[data-workspace="component"]');
        const prototype = panel?.querySelector('svg.prototype-canvas-artboard-svg');
        const bounds = prototype?.getBoundingClientRect();
        return {
          scope: panel?.querySelector('.prototype-canvas-scope-identity')?.textContent ?? null,
          distinctFromComponentSource: Boolean(source && prototype && source !== prototype),
          navbarRendered: Boolean(source?.querySelector('[data-node-id="component-navbar"]')),
          prototypeBounds: bounds ? { width: bounds.width, height: bounds.height } : null,
          sourceBounds: source ? { width: source.getBoundingClientRect().width, height: source.getBoundingClientRect().height } : null,
        };
      })()`);
      expect(componentPrototypeSurface.scope).toBe('component:component-prototype-menu');
      expect(componentPrototypeSurface.distinctFromComponentSource).toBe(true);
      expect(componentPrototypeSurface.navbarRendered).toBe(true);
      expect(componentPrototypeSurface.prototypeBounds?.width).toBeGreaterThan(0);
      expect(componentPrototypeSurface.prototypeBounds?.height).toBeGreaterThan(0);
      await hidePropertiesInspector(browser);
      // The source-overlapping Prototype artboard is intentionally click-through.
      // Select the same layer on its native Component Canvas instead of targeting
      // the visual duplicate so normal Canvas tool routing remains authoritative.
      await waitFor(
        browser,
        '!!document.querySelector(\'.prototype-canvas-artboard[data-state-id="open"] img.prototype-artboard-snapshot\')',
        'Open state snapshot ready for source-overlap pointer test',
      );
      const sourceHitEvidence = await browser.evaluate(`(() => {
        const openBoard = document.querySelector('.prototype-canvas-artboard[data-state-id="open"]');
        const surface = openBoard?.querySelector('.prototype-artboard-surface');
        const snapshot = openBoard?.querySelector('img.prototype-artboard-snapshot');
        const source = document.querySelector('.component-canvas-window .canvas-stage svg.artboard[data-workspace="component"]');
        const trigger = source?.querySelector('[data-node-id="component-trigger"]');
        const rect = trigger?.getBoundingClientRect();
        const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
        return {
          sourceOverlap: openBoard?.getAttribute('data-source-overlap') ?? null,
          boardClass: openBoard?.className ?? null,
          surfacePointerEvents: surface ? getComputedStyle(surface).pointerEvents : null,
          snapshotPointerEvents: snapshot ? getComputedStyle(snapshot).pointerEvents : null,
          edgeAddPointerEvents: openBoard?.querySelector('.prototype-artboard-add')
            ? getComputedStyle(openBoard.querySelector('.prototype-artboard-add')).pointerEvents
            : null,
          hitInsidePrototypeBoard: Boolean(hit?.closest('.prototype-canvas-artboard')),
          hitInsideSourceCanvas: Boolean(source && hit && source.contains(hit)),
          dockCardHitPassThrough: Boolean(document.querySelector('.prototype-dock-cards.is-source-overlap .prototype-dock-card-wrap.is-source-hit-overlap')),
          dockCardPointerEvents: Array.from(document.querySelectorAll('.prototype-dock-cards.is-source-overlap .prototype-dock-card-wrap.is-source-hit-overlap .prototype-dock-state-card'))
            .map((card) => getComputedStyle(card).pointerEvents),
          hitInsideDockCard: Boolean(hit?.closest('.prototype-dock-state-card')),
          hitElement: hit?.outerHTML?.slice(0, 220) ?? null,
        };
      })()`);
      expect(sourceHitEvidence.sourceOverlap, JSON.stringify(sourceHitEvidence)).toBe('true');
      expect(sourceHitEvidence.surfacePointerEvents).toBe('none');
      expect(sourceHitEvidence.snapshotPointerEvents).toBe('none');
      expect(sourceHitEvidence.edgeAddPointerEvents).toBe('auto');
      expect(sourceHitEvidence.hitInsidePrototypeBoard, JSON.stringify(sourceHitEvidence)).toBe(false);
      expect(sourceHitEvidence.dockCardHitPassThrough).toBe(true);
      expect(sourceHitEvidence.dockCardPointerEvents.length).toBeGreaterThan(0);
       expect(sourceHitEvidence.dockCardPointerEvents.every((value) => value === 'none')).toBe(true);
       expect(sourceHitEvidence.hitInsideDockCard).toBe(false);
       expect(sourceHitEvidence.hitInsideSourceCanvas, JSON.stringify(sourceHitEvidence)).toBe(true);
      await browser.click('.component-canvas-window .canvas-stage svg.artboard[data-workspace="component"] [data-node-id="component-trigger"]', { preserveViewportPosition: true });
      await waitFor(
        browser,
        'document.querySelector(".layer-row.selected")?.getAttribute("title")?.includes("Component Trigger")',
        'Component Prototype artboard selection is reflected in Component Layers',
      );
      await assertStableArtboardCenterAcrossSidebars(browser, 'component');
      // The Prototype Canvas popover is anchored to its artboard; close the workspace before testing input.
      // The editor is toggled from the active Component Canvas workspace toolbar.
      await clickPrototypeCanvasToggle(browser);
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-canvas-panel]")',
        'Prototype Canvas editor hidden before Component Canvas input',
      );
      await browser.click('[data-testid="component-prototype-interact-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=component-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"',
        'Component Canvas Interact Mode',
      );
      await installPrototypeEventTrace(browser, 'component', 'component-trigger');
      await browser.click('[data-node-id="component-trigger"]');
      await waitFor(
        browser,
        '!!document.querySelector("[data-node-id=component-drawer] .canvas-node[transform]")',
        'component drawer tween frame published after delegated click',
      );
      await delay(120);
      const componentMidTweenEvidence = await browser.evaluate(`(() => {
        const wrapper = document.querySelector('[data-node-id="component-drawer"]');
        const visual = wrapper?.querySelector('.canvas-node') ?? wrapper;
        const shape = visual?.querySelector('rect');
        return {
          runtimeTransform: visual?.getAttribute('transform') ?? null,
          shapeX: shape?.getAttribute('x') ?? null,
        };
      })()`);
      expect(componentMidTweenEvidence.runtimeTransform).not.toBeNull();
      expect(componentMidTweenEvidence.shapeX).toBe('620');

      await browser.click('[data-testid="component-prototype-edit-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=component-editing-state]")?.textContent.includes("Open")',
        'Component state frozen in Edit Mode',
      );
      const componentSettledTweenEvidence = await browser.evaluate(`(() => {
        const wrapper = document.querySelector('[data-node-id="component-drawer"]');
        const visual = wrapper?.querySelector('.canvas-node') ?? wrapper;
        const shape = visual?.querySelector('rect');
        return {
          runtimeTransform: visual?.getAttribute('transform') ?? null,
          shapeX: shape?.getAttribute('x') ?? null,
        };
      })()`);
      expect(componentSettledTweenEvidence).toEqual({ runtimeTransform: null, shapeX: '645' });

      const clippedNavbarOverlayEvidence = await browser.evaluate(`(() => {
        const drawer = document.querySelector('[data-node-id="component-drawer"]');
        const navbar = document.querySelector('[data-node-id="component-navbar"]');
        if (!drawer || !navbar) {
          return { drawer: Boolean(drawer), navbar: Boolean(navbar), clipAncestors: ['missing'] };
        }
        const clipAncestors = [];
        for (let current = drawer; current && current.tagName?.toLowerCase() !== 'svg'; current = current.parentElement) {
          if (current.hasAttribute?.('clip-path')) clipAncestors.push(current.getAttribute('clip-path'));
        }
        const drawerRect = drawer.getBoundingClientRect();
        const navbarRect = navbar.getBoundingClientRect();
        return {
          drawer: true,
          navbar: true,
          clipAncestors,
          drawerBox: { right: drawerRect.right, bottom: drawerRect.bottom, width: drawerRect.width, height: drawerRect.height },
          navbarBox: { right: navbarRect.right, bottom: navbarRect.bottom, width: navbarRect.width, height: navbarRect.height },
        };
      })()`);
      expect(clippedNavbarOverlayEvidence.drawer).toBe(true);
      expect(clippedNavbarOverlayEvidence.navbar).toBe(true);
      expect(clippedNavbarOverlayEvidence.clipAncestors).toEqual([]);
      expect(clippedNavbarOverlayEvidence.drawerBox.width).toBeGreaterThan(0);
      expect(clippedNavbarOverlayEvidence.drawerBox.height).toBeGreaterThan(0);
      expect(clippedNavbarOverlayEvidence.drawerBox.right).toBeGreaterThan(clippedNavbarOverlayEvidence.navbarBox.right);
      expect(clippedNavbarOverlayEvidence.drawerBox.bottom).toBeGreaterThan(clippedNavbarOverlayEvidence.navbarBox.bottom);

      const persistedNavbarClipContent = await browser.evaluate(`(async () => {
        const persistence = await import(new URL('/src/core/persistence/indexedDb.ts', location.origin).href);
        const project = await persistence.loadMostRecentProject();
        const component = project?.components.find((item) => item.id === 'component-prototype-menu');
        return component?.document.nodes.find((node) => node.id === 'component-navbar')?.clipContent ?? null;
      })()`);
      expect(persistedNavbarClipContent).toBe(true);

      await browser.click('[data-testid="component-reset-prototype-state"]');
      await waitFor(
        browser,
        '!JSON.parse(localStorage.getItem("folio.prototype-canvas.runtime-memory.v1") || "{}")["component:" + "component-prototype-menu"]?.editPreviewStateId',
        'component preview reset to Initial State',
      );
      const persistedInitialState = await browser.evaluate(`(async () => {
        const persistence = await import(new URL('/src/core/persistence/indexedDb.ts', location.origin).href);
        const project = await persistence.loadMostRecentProject();
        const component = project?.components.find((item) => item.id === '${seed.componentId}');
        return component?.prototypeScope?.initialStateId ?? null;
      })()`);
      expect(persistedInitialState).toBe('closed');
    } catch (error) {
      await logBrowserFailure(
        browser,
        "Component Canvas scope switch",
        error,
        `(() => {
          const windowRoot = document.querySelector('.component-canvas-window');
          const rack = document.querySelector('.component-rack-panel');
          return {
            appBusy: document.querySelector('.app-shell')?.getAttribute('aria-busy') ?? null,
            activeWindow: document.querySelector('.app-shell')?.getAttribute('data-active-window') ?? null,
            capturedClicks: window.__prototypeEditMasterClicks ?? [],
            toastText: document.querySelector('.toast')?.textContent?.trim() ?? null,
            deletionDialogOpen: Boolean(document.querySelector('.component-deletion-dialog')),
            deletionDialogText: document.querySelector('.component-deletion-dialog')?.textContent?.trim() ?? null,
            rackOpen: Boolean(rack?.classList.contains('is-open')),
            rackComponentNames: Array.from(document.querySelectorAll('.component-rack-card-name')).map((node) => node.textContent),
            canvasWindow: windowRoot ? {
              id: windowRoot.id,
              className: windowRoot.className,
              heading: windowRoot.querySelector('.component-canvas-toolbar .breadcrumb strong')?.textContent ?? null,
              modeControls: Boolean(windowRoot.querySelector('[data-testid="component-prototype-interact-mode"]')),
            } : null,
            modeButtonAnywhere: Boolean(document.querySelector('[data-testid="component-prototype-interact-mode"]')),
            notices: Array.from(document.querySelectorAll('[role="alert"], [role="status"]')).map((node) => node.textContent).filter(Boolean).slice(-12),
            prototypeInputTrace: window.__folioPrototypeEventTrace ?? [],
            prototypeBridgeTrace: window.__folioPrototypeBridgeDebug ?? [],
            componentSvgMode: document.querySelector('svg.artboard[data-workspace="component"]')?.getAttribute('data-prototype-mode') ?? null,
            componentSvgRenderer: document.querySelector('svg.artboard[data-workspace="component"]')?.getAttribute('data-renderer') ?? null,
            componentEventHandler: document.querySelector('svg.artboard[data-workspace="component"]')?.getAttribute('data-prototype-event-handler') ?? null,
            componentLastEvent: document.querySelector('svg.artboard[data-workspace="component"]')?.getAttribute('data-prototype-last-event-type') ?? null,
            componentDrawer: (() => {
              const wrapper = document.querySelector('[data-node-id="component-drawer"]');
              const visual = wrapper?.querySelector('.canvas-node') ?? wrapper;
              const shape = visual?.querySelector('rect');
              return {
                exists: Boolean(wrapper),
                wrapperHtml: wrapper?.outerHTML.slice(0, 1800) ?? null,
                visualTransform: visual?.getAttribute('transform') ?? null,
                shapeX: shape?.getAttribute('x') ?? null,
                shapeHtml: shape?.outerHTML ?? null,
              };
            })(),
            visibleWorkspaceWindows: Array.from(document.querySelectorAll('.workspace')).map((node) => ({
              id: node.id,
              className: typeof node.className === 'string' ? node.className : '',
              rect: (() => { const rect = node.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }; })(),
            })),
          };
        })()`,
      );
      throw error;
    } finally {
      await browser?.close();
      await vite.close();
    }
  }, 180000);

  browserIt('keeps native Canvas drawing tools available with Prototype visible and after hiding it from Interact Mode', async () => {
    const vite = await startViteApp();
    let browser;
    try {
      browser = await launchChromiumSession(vite.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-prototype-canvas-tool-routing-',
        matchUrlPrefix: vite.url,
        waitForComplete: true,
        commandTimeoutMs: 90000,
      });
      await browser.navigateToSeedPage();
      await browser.navigate(vite.url);
      await waitFor(
        browser,
        'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false"',
        'FOLIO app hydration',
        90000,
      );
      await hidePropertiesInspector(browser);
      await browser.evaluate('document.querySelector(".global-panel-toggle[aria-label=\\"Show or hide Layers sidebar\\"]")?.click()');
      await waitFor(browser, 'document.querySelector(".layers-panel")?.classList.contains("is-hidden") === true', 'hide Layers before native tool routing checks');

      const drawRectangle = async (label) => {
        await browser.evaluate('document.querySelector(\'button[aria-label="Shape tools"]\')?.click()');
        await waitFor(browser, '!!document.querySelector(".tool-rack-menu .tool-rack-item")', label + ' Shape tool menu');
        await browser.evaluate(`(() => {
          const rectangle = Array.from(document.querySelectorAll('.tool-rack-menu .tool-rack-item'))
            .find((item) => item.textContent?.includes('Rectangle'));
          if (!rectangle) throw new Error('Rectangle tool is missing from Shape tools.');
          rectangle.click();
        })()`);
        const geometry = await browser.evaluate(`(() => {
          const svg = document.querySelector('.canvas-stage svg.artboard[data-workspace="main"]');
          if (!svg) throw new Error('Main Canvas SVG is missing.');
          const rect = svg.getBoundingClientRect();
          let point = null;
          for (const fy of [0.22, 0.34, 0.48, 0.62]) {
            for (const fx of [0.24, 0.34, 0.44, 0.54, 0.64]) {
              const x = rect.left + rect.width * fx;
              const y = rect.top + rect.height * fy;
              const hit = document.elementFromPoint(x, y);
              if (hit && (hit === svg || svg.contains(hit))) {
                point = { x, y };
                break;
              }
            }
            if (point) break;
          }
          if (!point) throw new Error('Main Canvas has no available hit-tested drawing point.');
          return {
            x1: point.x,
            y1: point.y,
            x2: Math.min(rect.right - 8, point.x + Math.max(48, rect.width * 0.09)),
            y2: Math.min(rect.bottom - 8, point.y + Math.max(48, rect.height * 0.09)),
            count: svg.querySelectorAll('[data-node-id]').length,
          };
        })()`);
        // Use the same complete CDP mouse sequence as ChromiumHarness.drag.
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: geometry.x1, y: geometry.y1,
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: geometry.x1, y: geometry.y1,
          button: 'left', buttons: 1, clickCount: 1,
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', x: geometry.x2, y: geometry.y2,
          button: 'left', buttons: 1,
        });
        await browser.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: geometry.x2, y: geometry.y2,
          button: 'left', buttons: 0, clickCount: 1,
        });
        await waitFor(
          browser,
          'document.querySelector(".canvas-stage svg.artboard[data-workspace=main]")?.querySelectorAll("[data-node-id]").length > ' + geometry.count,
          label + ' Rectangle draw commits to the Main Canvas',
          10000,
        );
      };

      await drawRectangle('Baseline without Prototype');
      await clickPrototypeCanvasToggle(browser);
      await waitFor(
        browser,
        '!!document.querySelector("[data-testid=prototype-canvas-panel]") && document.querySelector(".prototype-canvas-artboard[data-source-overlap=true]")',
        'source-overlapping Prototype artboard',
      );
      const hitEvidence = await browser.evaluate(`(() => {
        const source = document.querySelector('.canvas-stage svg.artboard[data-workspace="main"]');
        const rect = source?.getBoundingClientRect();
        if (!source || !rect) return { sourceFound: false, sourceOwnsHit: false, prototypeHit: false };
        let hit = null;
        for (const fy of [0.22, 0.34, 0.48, 0.62]) {
          for (const fx of [0.24, 0.34, 0.44, 0.54, 0.64]) {
            const candidate = document.elementFromPoint(rect.left + rect.width * fx, rect.top + rect.height * fy);
            if (candidate && (candidate === source || source.contains(candidate))) {
              hit = candidate;
              break;
            }
          }
          if (hit) break;
        }
        return {
          sourceFound: true,
          sourceOwnsHit: Boolean(hit),
          hitTag: hit?.tagName ?? null,
          hitClass: hit instanceof Element ? String(hit.className?.baseVal ?? hit.className ?? '') : null,
          prototypeHit: Boolean(hit?.closest('.prototype-canvas-artboard-svg')),
          overlapPointerEvents: getComputedStyle(document.querySelector('.prototype-canvas-artboard[data-source-overlap=true]')).pointerEvents,
        };
      })()`);
      expect(hitEvidence.sourceOwnsHit, JSON.stringify(hitEvidence)).toBe(true);
      expect(hitEvidence.prototypeHit).toBe(false);
      await drawRectangle('Prototype visible in Edit Mode');

      await browser.click('[data-testid="main-prototype-interact-mode"]');
      await waitFor(
        browser,
        'document.querySelector("[data-testid=main-prototype-interact-mode]")?.getAttribute("aria-pressed") === "true"',
        'enter Prototype Interact Mode',
      );
      await waitFor(
        browser,
        'document.querySelector("[data-testid=prototype-canvas-panel]")?.classList.contains("is-source-interacting")',
        'Prototype artboards yield pointer ownership to the runtime Canvas',
      );
      const interactionHitEvidence = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const board = panel?.querySelector('.prototype-canvas-artboard[data-source-overlap="true"]');
        const titlebar = board?.querySelector('.prototype-artboard-titlebar');
        const add = board?.querySelector('.prototype-artboard-add');
        const surface = board?.querySelector('.prototype-artboard-surface');
        return {
          panelInteracting: panel?.classList.contains('is-source-interacting') ?? false,
          titlebarPointerEvents: titlebar ? getComputedStyle(titlebar).pointerEvents : null,
          plusPointerEvents: add ? getComputedStyle(add).pointerEvents : null,
          surfacePointerEvents: surface ? getComputedStyle(surface).pointerEvents : null,
        };
      })()`);
      expect(interactionHitEvidence).toEqual({
        panelInteracting: true,
        titlebarPointerEvents: 'none',
        plusPointerEvents: 'none',
        surfacePointerEvents: 'none',
      });
      await clickPrototypeCanvasToggle(browser);
      await waitFor(
        browser,
        '!document.querySelector("[data-testid=prototype-canvas-panel]")',
        'Prototype overlay unmounted after hiding',
      );
      await waitFor(
        browser,
        'document.querySelector("svg.artboard[data-workspace=main]")?.getAttribute("data-prototype-mode") === "edit"',
        'Main Canvas automatically restored to Edit Mode after hiding Prototype',
      );
      await drawRectangle('After Prototype is hidden from Interact Mode');
      const finalState = await browser.evaluate(`(() => {
        const svg = document.querySelector('svg.artboard[data-workspace="main"]');
        return {
          mode: svg?.getAttribute('data-prototype-mode') ?? null,
          toolSession: svg?.getAttribute('data-tool-session-kind') ?? null,
          pointerCaptured: svg?.getAttribute('data-pointer-captured') ?? null,
        };
      })()`);
      expect(finalState).toEqual({ mode: 'edit', toolSession: 'idle', pointerCaptured: 'false' });
    } finally {
      await browser?.close();
      await vite.close();
    }
  }, 90000);

  browserIt('creates an adjacent state artboard without changing the source Canvas viewport', async () => {
    const vite = await startViteApp();
    let browser;
    try {
      browser = await launchChromiumSession(vite.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-prototype-spatial-artboards-',
        matchUrlPrefix: vite.url,
        waitForComplete: true,
        commandTimeoutMs: 30000,
      });
      // launchChromiumSession creates a fresh, isolated user-data directory for
      // this test. No IndexedDB fixture is written here, so navigating away to
      // a Blob seed page and booting FOLIO a second time only adds another
      // expensive hydration cycle and creates an avoidable CI startup race.
      try {
        await waitFor(
          browser,
          'document.querySelector(".app-shell") && document.querySelector(".app-shell").getAttribute("aria-busy") === "false",
          'FOLIO app hydration',
          45000,
        );
      } catch (error) {
        const hydrationSnapshot = await browser.evaluate(`(() => {
          const shell = document.querySelector('.app-shell');
          return {
            url: location.href,
            readyState: document.readyState,
            shell: shell ? { className: shell.className, ariaBusy: shell.getAttribute('aria-busy'), text: shell.textContent?.slice(0, 320) ?? '' } : null,
            bodyText: document.body?.innerText?.slice(0, 500) ?? '',
            loadedModules: performance.getEntriesByType('resource')
              .filter((entry) => entry.name.includes('/src/') && /\\.(js|ts|tsx)(\\?|$)/.test(entry.name))
              .slice(-20)
              .map((entry) => ({ url: entry.name, duration: Math.round(entry.duration), transferSize: entry.transferSize })),
          };
        })()`).catch((diagnosticError) => ({ diagnosticError: String(diagnosticError) }));
        throw new Error(
          `${error instanceof Error ? error.message : String(error)}; hydration diagnostics=${JSON.stringify({
            page: hydrationSnapshot,
            consoleErrors: browser.consoleErrors.slice(-20),
            pageErrors: browser.pageErrors.slice(-20),
          })}`
        );
      }
      await clickPrototypeCanvasToggle(browser);
      await waitFor(browser, 'document.querySelectorAll(".prototype-canvas-artboard[data-state-id]").length === 1', 'first source-mirroring artboard');
      const first = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const source = document.querySelector('.canvas-stage svg.artboard[data-workspace="main"]');
        const board = panel?.querySelector('.prototype-dock-active-artboard');
        const sourceRect = source?.getBoundingClientRect();
        const boardRect = board?.getBoundingClientRect();
        const area = source?.closest('.canvas-scroll-area');
        return {
          stateId: board?.getAttribute('data-state-id') ?? null,
          source: sourceRect?.toJSON() ?? null,
          board: boardRect?.toJSON() ?? null,
          scroll: area ? { left: area.scrollLeft, top: area.scrollTop, width: area.clientWidth, height: area.clientHeight } : null,
          directions: Array.from(panel?.querySelectorAll('.prototype-artboard-edge-controls .prototype-artboard-add') ?? [])
            .map((button) => button.getAttribute('data-direction')).sort(),
        };
      })()`);
      expect(first.stateId).toBeTruthy();
      expect(first.directions).toEqual(['down', 'left', 'right', 'up']);
      expect(first.board.left).toBeCloseTo(first.source.left, 0);
      expect(first.board.top).toBeCloseTo(first.source.top, 0);
      expect(first.board.width).toBeCloseTo(first.source.width, 0);
      expect(first.board.height).toBeCloseTo(first.source.height, 0);
      await browser.evaluate('window.__prototypeInitialStateId = ' + JSON.stringify(first.stateId));

      await browser.click('[data-testid="prototype-artboard-add-up-' + first.stateId + '"]', { preserveViewportPosition: true });
      await waitFor(browser, 'document.querySelectorAll(".prototype-canvas-artboard[data-state-id]").length === 2', 'adjacent state artboard creation');
      await waitFor(browser, `(() => {
        const boards = Array.from(document.querySelectorAll('.prototype-canvas-artboard[data-state-id]'));
        return boards.length === 2
          && boards.filter((board) => board.getAttribute('data-render-mode') === 'live'
            && !!board.querySelector('.prototype-canvas-artboard-svg')).length === 1
          && boards.filter((board) => board.getAttribute('data-render-mode') === 'snapshot'
            && !!board.querySelector('img.prototype-artboard-snapshot')).length === 1;
      })()`, 'one live artboard and one lightweight SVG snapshot');
      const after = await browser.evaluate(`(() => {
        const panel = document.querySelector('[data-testid="prototype-canvas-panel"]');
        const source = document.querySelector('.canvas-stage svg.artboard[data-workspace="main"]');
        const area = source?.closest('.canvas-scroll-area');
        const sourceRect = source?.getBoundingClientRect();
        const firstBoard = panel?.querySelector('[data-state-id="' + window.__prototypeInitialStateId + '"]');
        const newBoard = Array.from(panel?.querySelectorAll('.prototype-canvas-artboard[data-state-id]') ?? [])
          .find((board) => board.getAttribute('data-state-id') !== window.__prototypeInitialStateId);
        const rect = newBoard?.getBoundingClientRect();
        return {
          stateCount: panel?.querySelectorAll('.prototype-canvas-artboard[data-state-id]').length ?? 0,
          renderModes: Array.from(panel?.querySelectorAll('.prototype-canvas-artboard[data-state-id]') ?? []).map((board) => ({
            id: board.getAttribute('data-state-id'),
            mode: board.getAttribute('data-render-mode'),
            liveRendererCount: board.querySelectorAll('.prototype-canvas-artboard-svg').length,
            snapshotCount: board.querySelectorAll('img.prototype-artboard-snapshot').length,
          })),
          liveSurfaceRendererCount: panel?.querySelectorAll('.prototype-artboard-surface > .prototype-canvas-artboard-svg').length ?? 0,
          source: sourceRect?.toJSON() ?? null,
          firstBoard: firstBoard?.getBoundingClientRect().toJSON() ?? null,
          newBoard: rect?.toJSON() ?? null,
          layer: newBoard?.getAttribute('data-state-layer') ?? null,
          dockExpanded: document.querySelector('[data-testid="prototype-floating-dock"]')?.getAttribute('data-dock-state') ?? null,
          scroll: area ? { left: area.scrollLeft, top: area.scrollTop, width: area.clientWidth, height: area.clientHeight } : null,
        };
      })()`);
      expect(after.stateCount).toBe(2);
      expect(after.renderModes.filter((item) => item.mode === 'live')).toHaveLength(1);
      expect(after.renderModes.filter((item) => item.mode === 'snapshot')).toHaveLength(1);
      expect(after.renderModes.reduce((total, item) => total + item.liveRendererCount, 0)).toBe(1);
      expect(after.renderModes.reduce((total, item) => total + item.snapshotCount, 0)).toBe(1);
      expect(after.liveSurfaceRendererCount).toBe(1);
      expect(after.layer).toBe('modifier');
      expect(after.dockExpanded).toBe('expanded');
      expect(after.newBoard.top + after.newBoard.height).toBeLessThanOrEqual(after.firstBoard.top + 1);
      expect(after.source.left).toBeCloseTo(first.source.left, 0);
      expect(after.source.top).toBeCloseTo(first.source.top, 0);
      expect(after.source.width).toBeCloseTo(first.source.width, 0);
      expect(after.source.height).toBeCloseTo(first.source.height, 0);
      expect(after.scroll).toEqual(first.scroll);

      await browser.click('[data-testid="prototype-dock-select-state-' + first.stateId + '"]', { preserveViewportPosition: true });
      await waitFor(browser, `(() => {
        const boards = Array.from(document.querySelectorAll('.prototype-canvas-artboard[data-state-id]'));
        const live = boards.filter((board) => board.getAttribute('data-render-mode') === 'live');
        const snapshots = boards.filter((board) => board.getAttribute('data-render-mode') === 'snapshot');
        return live.length === 1
          && live[0].getAttribute('data-state-id') === window.__prototypeInitialStateId
          && live[0].querySelector('.prototype-canvas-artboard-svg')
          && snapshots.length === 1
          && snapshots[0].querySelector('img.prototype-artboard-snapshot');
      })()`, 'snapshot state promoted to the only live editable artboard');
      const afterPromotion = await browser.evaluate(`(() => {
        const source = document.querySelector('.canvas-stage svg.artboard[data-workspace="main"]');
        const area = source?.closest('.canvas-scroll-area');
        const rect = source?.getBoundingClientRect();
        const live = document.querySelector('.prototype-canvas-artboard[data-render-mode="live"]');
        return {
          activeStateId: live?.getAttribute('data-state-id') ?? null,
          source: rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
          scroll: area ? { left: area.scrollLeft, top: area.scrollTop, width: area.clientWidth, height: area.clientHeight } : null,
          liveSurfaceRendererCount: document.querySelectorAll('.prototype-artboard-surface > .prototype-canvas-artboard-svg').length,
        };
      })()`);
      expect(afterPromotion.activeStateId).toBe(first.stateId);
      expect(afterPromotion.liveSurfaceRendererCount).toBe(1);
      expect(afterPromotion.source.left).toBeCloseTo(first.source.left, 0);
      expect(afterPromotion.source.top).toBeCloseTo(first.source.top, 0);
      expect(afterPromotion.source.width).toBeCloseTo(first.source.width, 0);
      expect(afterPromotion.source.height).toBeCloseTo(first.source.height, 0);
      expect(afterPromotion.scroll).toEqual(first.scroll);

      // Stress the single-live-renderer gate with several states. Empty states
      // avoid coupling this render test to transition semantics.
      for (let index = 0; index < 3; index += 1) {
        await browser.click('[data-testid="prototype-dock-add"]', { preserveViewportPosition: true });
        await waitFor(browser, '!!document.querySelector(".prototype-dock-add-menu")', 'multi-state Dock menu');
        await browser.click('.prototype-dock-add-menu button:nth-child(5)', { preserveViewportPosition: true });
        const expectedCount = 3 + index;
        await waitFor(
          browser,
          'document.querySelectorAll(".prototype-canvas-artboard[data-state-id]").length === ' + expectedCount,
          'create Prototype state ' + expectedCount,
        );
      }

      await waitFor(browser, `(() => {
        const boards = Array.from(document.querySelectorAll('.prototype-canvas-artboard[data-state-id]'));
        const live = boards.filter((board) => board.getAttribute('data-render-mode') === 'live');
        const snapshots = boards.filter((board) => board.getAttribute('data-render-mode') === 'snapshot');
        return boards.length === 5
          && live.length === 1
          && live[0].querySelector('.prototype-canvas-artboard-svg')
          && snapshots.length === 4
          && snapshots.every((board) => board.querySelector('img.prototype-artboard-snapshot'))
          && document.querySelectorAll('.prototype-canvas-artboard-svg').length === 1
          && !document.querySelector('[data-testid="prototype-dock-snapshot-capture"]');
      })()`, 'five states settle to one live renderer and four static snapshots');

      const stateIds = await browser.evaluate(
        'Array.from(document.querySelectorAll(".prototype-dock-state-card")).map((card) => card.getAttribute("data-state-id"))',
      );
      expect(stateIds).toHaveLength(5);
      for (const stateId of stateIds) {
        await clickDockStateCard(browser, stateId);
        await waitFor(browser, `(() => {
          const boards = Array.from(document.querySelectorAll('.prototype-canvas-artboard[data-state-id]'));
          const live = boards.filter((board) => board.getAttribute('data-render-mode') === 'live');
          const snapshots = boards.filter((board) => board.getAttribute('data-render-mode') === 'snapshot');
          return live.length === 1
            && live[0].getAttribute('data-state-id') === ${JSON.stringify(stateId)}
            && live[0].querySelector('.prototype-canvas-artboard-svg')
            && snapshots.length === 4
            && snapshots.every((board) => board.querySelector('img.prototype-artboard-snapshot'))
            && document.querySelectorAll('.prototype-canvas-artboard-svg').length === 1
            && !document.querySelector('[data-testid="prototype-dock-snapshot-capture"]');
        })()`, 'promote state ' + stateId + ' without mounting duplicate renderers');
      }
    } finally {
      await browser?.close();
      await vite.close();
    }
  }, 180000);

});