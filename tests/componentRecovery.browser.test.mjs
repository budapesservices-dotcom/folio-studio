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
const browserIt = it;
const browserAvailability = getBrowserAvailability(chromium);

async function launchChromium(path) {
  return launchChromiumSession(path, {
    chromiumBin: chromium,
    profilePrefix: 'folio-component-recovery-chromium-',
    matchUrlPrefix: 'file://',
    waitForStableClick: true,
  });
}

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
      } catch { /* Vite is still starting. */ }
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
  const deadline = Date.now() + timeout;
  let lastNavigationError = null;
  while (Date.now() < deadline) {
    try {
      // Evaluate a short predicate from the test process instead of leaving a
      // page-side polling Promise alive while the document may be navigating.
      if (Boolean(await browser.evaluate('Boolean(' + expression + ')'))) return;
      lastNavigationError = null;
    } catch (error) {
      const message = String(error);
      const isNavigationContextTransition =
        /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id/i.test(message);
      if (!isNavigationContextTransition) {
        throw new Error('Browser wait failed (' + description + '): ' + message);
      }
      // CDP can briefly reject Runtime.evaluate while Page.reload swaps the
      // document execution context. Retry only these expected navigation errors.
      lastNavigationError = message;
    }
    await delay(40);
  }
  throw new Error(
    'Timed out waiting for ' + description +
    (lastNavigationError ? '; last CDP navigation error: ' + lastNavigationError : ''),
  );
}


async function startDisposableApp() {
  let vite;
  let browser;
  let fixtureDirectory;
  try {
    if (!chromium || typeof WebSocket === 'undefined') {
      throw new Error('Required native Chromium acceptance prerequisite missing: ' + browserAvailability);
    }
    fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-component-recovery-fixture-'));
    const fixturePath = join(fixtureDirectory, 'browser.html');
    writeFileSync(fixturePath, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');
    vite = await startViteApp();
    browser = await launchChromium(fixturePath);
    await browser.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false,
    });
    await browser.send('Storage.clearDataForOrigin', {
      origin: new URL(vite.url).origin,
      storageTypes: 'all',
    });
    await browser.navigate(vite.url);
    await waitForApp(
      browser,
      'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
      'actual Preact App hydration',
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
    if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    throw error;
  }
}

async function closeDisposableApp(context) {
  await context?.browser?.close();
  await context?.vite?.close();
  if (context?.fixtureDirectory) {
    rmSync(context.fixtureDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function readNativeProjects(browser) {
  return browser.evaluate(
    '(async()=>{const open=indexedDB.open("folio-studio");' +
    'const db=await new Promise((resolve,reject)=>{open.onsuccess=()=>resolve(open.result);' +
    'open.onerror=()=>reject(open.error||new Error("IndexedDB open failed"));' +
    'open.onblocked=()=>reject(new Error("IndexedDB read blocked"));});' +
    'if(db.version!==3){const version=db.version;db.close();throw new Error("Expected IndexedDB v3, got "+version);}' +
    'if(!db.objectStoreNames.contains("projects")){db.close();throw new Error("Native projects object store missing");}' +
    'const tx=db.transaction(["projects","app-state"],"readonly");const request=tx.objectStore("projects").getAll();let records=[];' +
    'const journalRequest=tx.objectStore("app-state").get("component-deletion-recovery");let journal=null;' +
    'request.onsuccess=()=>{records=request.result||[];};journalRequest.onsuccess=()=>{journal=journalRequest.result||null;};' +
    'await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("Native read failed"));' +
    'tx.onabort=()=>reject(tx.error||new Error("Native read aborted"));});db.close();' +
    'const roots=records.filter((record)=>record&&record.metadata&&typeof record.metadata.id==="string"&&' +
    'record.metadata.id!=="folio-component-canvas"&&!record.metadata.id.startsWith("folio-page-"));' +
    'if(roots.length!==1)throw new Error("Expected exactly one root project record, found "+roots.length);' +
    'const root=roots[0];const buffer=records.find((record)=>record&&record.metadata?.id==="folio-component-canvas")||null;' +
    'const getNodes=(project)=>{const page=project?.pages?.find((item)=>item.id===project.activePageId)||project?.pages?.[0];' +
    'return Array.isArray(page?.document?.nodes)?page.document.nodes:[];};' +
    'return {databaseVersion:3,journal,root:{id:root.metadata.id,name:root.metadata.name,formatVersion:root.formatVersion,' +
    'components:(root.components||[]).map((component)=>({id:component.id,name:component.name,' +
    'documentId:component.document?.id,nodeCount:Array.isArray(component.document?.nodes)?component.document.nodes.length:0,' +
    'nodes:(component.document?.nodes||[]).map((node)=>({id:node.id,name:node.name,type:node.type,parentId:node.parentId}))}))},' +
    'buffer:buffer?{id:buffer.metadata.id,nodeCount:getNodes(buffer).length,' +
    'nodes:getNodes(buffer).map((node)=>({id:node.id,name:node.name,type:node.type,parentId:node.parentId}))}:null};})()',
  );
}

async function waitForNativeProjects(browser, predicate, description, timeout = 20000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await readNativeProjects(browser);
    if (predicate(last)) return last;
    await delay(80);
  }
  throw new Error('Timed out waiting for native IndexedDB state: ' + description + '. Last state=' + JSON.stringify(last));
}

function installNativeDeletionProbeSource() {
  const probe = {
    masterId: null,
    masterName: null,
    abortPhase: null,
    tracking: false,
    generation: 0,
    writes: [],
    events: [],
    triggerErrors: [],
  };
  window.__folioComponentRecoveryProbe = probe;
  const originalPut = IDBObjectStore.prototype.put;
  const getNodes = (project) => {
    const page = project?.pages?.find((item) => item.id === project.activePageId) ?? project?.pages?.[0];
    return Array.isArray(page?.document?.nodes) ? page.document.nodes : [];
  };
  const phaseFor = (project) => {
    if (!project || typeof project !== 'object') return null;
    if (project.metadata?.id === 'folio-component-canvas') {
      // A clean Component Canvas can autosave an empty buffer before the user
      // requests deletion. Only call an empty-buffer put "cleanup" after the
      // canonical deletion transaction has durably completed.
      return probe.canonicalDeletionCommitted && getNodes(project).length === 0 ? 'cleanup' : null;
    }
    if (!Array.isArray(project.components) || !probe.masterId) return null;
    const hasMaster = project.components.some((component) => component.id === probe.masterId);
    const recoveryName = probe.masterName + ' (Recovered)';
    const hasRecovery = project.components.some((component) =>
      component.id !== probe.masterId && component.name === recoveryName);
    if (hasMaster && hasRecovery) return 'recovery';
    if (!hasMaster && hasRecovery) return 'deletion';
    if (!hasMaster && !hasRecovery) return 'plain-deletion';
    return null;
  };
  IDBObjectStore.prototype.put = function(value, ...args) {
    if (this.name !== 'projects' || this.transaction?.mode !== 'readwrite') {
      return originalPut.call(this, value, ...args);
    }
    const phase = phaseFor(value);
    if (!phase) return originalPut.call(this, value, ...args);
    const entry = {
      phase,
      projectId: value.metadata?.id ?? null,
      masterId: probe.masterId,
      components: Array.isArray(value.components)
        ? value.components.map((component) => ({
            id: component.id,
            name: component.name,
            nodeIds: (component.document?.nodes || []).map((node) => node.id),
            nodeNames: (component.document?.nodes || []).map((node) => node.name),
          }))
        : [],
      bufferNodeIds: value.metadata?.id === 'folio-component-canvas'
        ? getNodes(value).map((node) => node.id)
        : [],
    };
    if (probe.tracking) {
      probe.writes.push(entry);
      const transaction = this.transaction;
      // A prior IndexedDB transaction can finish after the next probe phase is armed.
      // Its completion must never mutate or append to the newer phase's evidence.
      const generation = probe.generation;
      transaction.addEventListener('complete', () => {
        if (probe.generation !== generation) return;
        if (phase === 'deletion' || phase === 'plain-deletion') {
          probe.canonicalDeletionCommitted = true;
        }
        probe.events.push({ phase, event: 'complete', projectId: entry.projectId });
      }, { once: true });
      transaction.addEventListener('abort', () => {
        if (probe.generation !== generation) return;
        probe.events.push({ phase, event: 'abort', projectId: entry.projectId });
      }, { once: true });
    }
    const request = originalPut.call(this, value, ...args);
    if (probe.abortPhase === phase) {
      probe.abortPhase = null;
      try {
        this.transaction.abort();
      } catch (error) {
        probe.triggerErrors.push(phase + ': abort threw ' + String(error));
      }
    }
    return request;
  };
  return true;
}

async function installNativeDeletionProbe(browser) {
  return browser.evaluate('(' + installNativeDeletionProbeSource.toString() + ')()');
}

async function armNativeDeletionProbe(browser, masterId, masterName, abortPhase = null) {
  return browser.evaluate(
    '(() => { const p=window.__folioComponentRecoveryProbe; if(!p)throw new Error("Native deletion probe is not installed");' +
    'p.generation=(p.generation||0)+1;p.masterId=' + JSON.stringify(masterId) + ';p.masterName=' + JSON.stringify(masterName) + ';' +
    'p.abortPhase=' + JSON.stringify(abortPhase) + ';p.canonicalDeletionCommitted=false;' +
    'p.tracking=true;p.writes=[];p.events=[];p.triggerErrors=[];return true;})()',
  );
}

async function readNativeDeletionProbe(browser) {
  return browser.evaluate(
    '(()=>{const p=window.__folioComponentRecoveryProbe;if(!p)return null;' +
    'const result={masterId:p.masterId,masterName:p.masterName,abortPhase:p.abortPhase,' +
    'writes:p.writes,events:p.events,triggerErrors:p.triggerErrors};p.tracking=false;return result;})()',
  );
}

async function resumeNativeDeletionProbe(browser) {
  return browser.evaluate(
    '(()=>{const p=window.__folioComponentRecoveryProbe;if(!p)throw new Error("Native deletion probe is not installed");' +
    'p.generation=(p.generation||0)+1;p.abortPhase=null;p.tracking=true;return true;})()',
  );
}

async function ensureComponentRackOpen(browser) {
  const isOpen = await browser.evaluate(
    'document.querySelector(".component-rack-panel")?.classList.contains("is-open")===true',
  );
  if (!isOpen) await browser.click('button.component-rack-header-toggle');
  await waitForApp(
    browser,
    'document.querySelector(".component-rack-panel")?.classList.contains("is-open")===true',
    'Component Rack opened',
  );
}

async function clickCardAction(browser, componentName, action) {
  const result = await browser.evaluate(
    '(() => {const card=Array.from(document.querySelectorAll(".component-rack-card")).find((item)=>' +
    'item.querySelector(".component-rack-card-name")?.textContent.trim()===' + JSON.stringify(componentName) + ');' +
    'if(!card)throw new Error("Component Rack card not found: "+' + JSON.stringify(componentName) + ');' +
    'const button=card.querySelector(' + JSON.stringify(action) + ');' +
    'if(!button)throw new Error("Component action not found: "+' + JSON.stringify(action) + ');' +
    'button.focus();button.click();return true;})()',
  );
  expect(result).toBe(true);
}

async function clickDialogAction(browser, label) {
  const result = await browser.evaluate(
    '(() => {const dialog=document.querySelector(".component-deletion-dialog");' +
    'if(!dialog)throw new Error("Component deletion dialog is not open");' +
    'const button=Array.from(dialog.querySelectorAll("button")).find((item)=>item.textContent.trim()===' +
    JSON.stringify(label) + ');' +
    'if(!button)throw new Error("Dialog action not found: "+' + JSON.stringify(label) + ');' +
    'button.click();return true;})()',
  );
  expect(result).toBe(true);
}

async function pressKey(browser, key, virtualKeyCode, shift = false) {
  const payload = {
    key,
    code: key === 'Escape' ? 'Escape' : 'Tab',
    windowsVirtualKeyCode: virtualKeyCode,
    nativeVirtualKeyCode: virtualKeyCode,
    ...(shift ? { modifiers: 8 } : {}),
  };
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', ...payload });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', ...payload });
}

async function createComponentMaster(browser) {
  await ensureComponentRackOpen(browser);
  const before = await browser.evaluate('document.querySelectorAll(".component-rack-card").length');
  const clicked = await browser.evaluate(
    '(() => {const button=document.querySelector("button[title=\\"Create a new master component\\"]");' +
    'if(!button)throw new Error("New component button is not mounted");button.focus();button.click();return true;})()',
  );
  expect(clicked).toBe(true);
  await waitForApp(
    browser,
    'document.querySelectorAll(".component-rack-card").length===' + (before + 1),
    'new master appears in Component Rack',
  );
  await waitForApp(browser, 'document.querySelector(' + JSON.stringify('[data-window-id="component-canvas"]') + ')!==null', 'new master opens Component Canvas');
  const name = await browser.evaluate(
    'Array.from(document.querySelectorAll(".component-rack-card-name")).at(-1)?.textContent.trim()||null',
  );
  expect(name).toBeTruthy();
  await ensureComponentRackOpen(browser);
  const renameSelector = 'button[title=' + JSON.stringify('Rename ' + name) + ']';
  await waitForApp(
    browser,
    'document.querySelector(' + JSON.stringify(renameSelector) + ')!==null',
    'new master action controls are available',
  );
  return name;
}

async function createDirtyActiveMaster(browser) {
  const originalName = await createComponentMaster(browser);
  const renamedName = originalName + ' QA';
  await browser.click('button[title=' + JSON.stringify('Rename ' + originalName) + ']');
  const inputSelector = 'input[aria-label=' + JSON.stringify('Rename ' + originalName) + ']';
  await waitForApp(
    browser,
    'document.querySelector(' + JSON.stringify(inputSelector) + ')!==null',
    'Component Rack rename form opens',
  );
  await browser.evaluate(
    '(() => {const input=document.querySelector(' + JSON.stringify(inputSelector) + ');' +
    'if(!input)throw new Error("Rename input missing");input.focus();input.select();return true;})()',
  );
  await browser.send('Input.insertText', { text: renamedName });
  await waitForApp(
    browser,
    'document.querySelector(' + JSON.stringify(inputSelector) + ')?.value===' + JSON.stringify(renamedName),
    'rename draft is stored before the concurrent local edit',
  );
  await waitForApp(
    browser,
    'Array.from(document.querySelectorAll(".inspector-empty .quick-add button")).some((button)=>button.textContent.trim().includes("Rectangle"))',
    'Inspector quick-add Rectangle control is mounted for the empty Component Canvas',
  );

  // Both real UI event handlers run in one browser task. Preact publishes the
  // local buffer edit and canonical rename together; the sync effect therefore
  // sees a changed master timestamp plus a structurally dirty buffer and must
  // pause rather than overwrite either side.
  const race = await browser.evaluate(
    '(() => {const item=Array.from(document.querySelectorAll(".inspector-empty .quick-add button"))' +
    '.find((button)=>button.textContent.trim().includes("Rectangle"));' +
    'const card=Array.from(document.querySelectorAll(".component-rack-card")).find((entry)=>' +
    'entry.querySelector(".component-rack-card-name")?.textContent.trim()===' + JSON.stringify(originalName) + ');' +
    'const form=card?.querySelector("form");if(!item||!form)throw new Error("Concurrent UI controls were not both available");' +
    'item.click();form.requestSubmit();return true;})()',
  );
  expect(race).toBe(true);
  await waitForApp(
    browser,
    'document.querySelector(".toast")?.textContent.includes("unsynchronized edits")===true',
    'actual App marks the Component Canvas buffer conflicted after canonical master changes',
    15000,
  );
  await waitForApp(
    browser,
    'document.querySelector(".component-buffer-save")?.classList.contains("component-save-saved")===true',
    'dirty Component Canvas buffer is durably autosaved',
  );

  const state = await waitForNativeProjects(
    browser,
    (value) => {
      const master = value.root.components.find((component) => component.name === renamedName);
      return Boolean(master && master.nodeCount === 0 && value.buffer?.nodeCount === 1);
    },
    'native root master remains unchanged while the local Component Canvas buffer keeps its edit',
  );
  const master = state.root.components.find((component) => component.name === renamedName);
  expect(master).toBeTruthy();
  expect(master.nodeCount).toBe(0);
  expect(state.buffer.nodeCount).toBe(1);
  return { originalName, name: renamedName, masterId: master.id, buffer: state.buffer, before: state };
}

async function clickDeleteMaster(browser, name) {
  await clickCardAction(browser, name, 'button.component-rack-delete');
  await waitForApp(
    browser,
    'document.querySelector(".component-deletion-dialog")!==null',
    'active dirty master deletion opens the recovery dialog',
  );
}

async function openSecondaryAppTab(browser, url) {
  await browser.evaluate(
    '(() => {const anchor=document.createElement("a");anchor.id="folio-recovery-race-open-tab";' +
    'anchor.href=' + JSON.stringify(url) + ';anchor.textContent="Open Recovery race tab";' +
    'anchor.style.cssText="position:fixed;left:4px;top:4px;width:32px;height:24px;z-index:2147483647;opacity:.2";' +
    'anchor.addEventListener("click",(event)=>{event.preventDefault();' +
    'window.__folioRecoverySecondaryTab=window.open(anchor.href,"folio-recovery-race-secondary");});' +
    'document.body.appendChild(anchor);return true;})()',
  );
  await browser.click("#folio-recovery-race-open-tab");
  await waitForApp(
    browser,
    'Boolean(window.__folioRecoverySecondaryTab && !window.__folioRecoverySecondaryTab.closed)',
    'a second real Chromium tab opens in the same browser profile',
  );
  const secondary = {
    evaluate: (expression) => browser.evaluate(
      '(() => {const tab=window.__folioRecoverySecondaryTab;' +
      'if(!tab||tab.closed)throw new Error("Secondary Recovery tab is unavailable");' +
      'return tab.eval(' + JSON.stringify(expression) + ');})()',
    ),
  };
  await waitForApp(
    secondary,
    'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
    'second Folio App hydrates against the shared IndexedDB database',
  );
  return secondary;
}

async function waitForDialogClosed(browser) {
  await waitForApp(browser, 'document.querySelector(".component-deletion-dialog")===null', 'Component deletion dialog closes');
}

async function waitForAppReload(browser) {
  await waitForApp(
    browser,
    'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
    'actual App rehydrates after reload',
  );
  await waitForApp(
    browser,
    'document.querySelector(".app-shell")?.getAttribute("data-test-save-status")==="saved"',
    'Main Canvas persistence settles after reload',
  );
  await waitForApp(
    browser,
    'document.querySelector(".component-buffer-save")?.classList.contains("component-save-saved")',
    'Component Canvas buffer persistence settles after reload',
  );
}

function assertPhaseOrder(events, phases) {
  const completed = phases.map((phase) => events.findIndex((event) => event.phase === phase && event.event === 'complete'));
  expect(completed.every((index) => index >= 0)).toBe(true);
  expect([...completed].sort((a, b) => a - b)).toEqual(
    completed,
    `Durable phase events were observed out of order: ${JSON.stringify({ phases, events, completed })}`,
  );
}

describe('Component Canvas deletion and recovery — actual App / Chromium / IndexedDB v2', () => {
  browserIt(
    'keeps Cancel safe, traps dialog focus, retries Delete, saves a recovery copy before deletion, and reloads the durable result',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        expect(await installNativeDeletionProbe(browser)).toBe(true);
        const master = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, master.name);
        await waitForApp(
          browser,
          'document.activeElement===document.querySelector(".component-deletion-dialog [data-dialog-initial-focus]")',
          'recovery dialog moves focus to its initial safe action',
        );
        await waitForApp(
          browser,
          'Array.from(document.querySelector(".app-shell").children).filter((child)=>' +
          'child!==document.querySelector(".component-deletion-modal-host")).every((child)=>child.inert&&child.getAttribute("aria-hidden")==="true")',
          'recovery dialog makes the App background inert',
        );

        const dialogState = await browser.evaluate(
          '(() => {const shell=document.querySelector(".app-shell");const host=document.querySelector(".component-deletion-modal-host");' +
          'const dialog=document.querySelector(".component-deletion-dialog");const initial=dialog?.querySelector("[data-dialog-initial-focus]");' +
          'return {dialog:!!dialog,initialFocused:document.activeElement===initial,backgroundInert:Array.from(shell.children)' +
          '.filter((child)=>child!==host).every((child)=>child.inert&&child.getAttribute("aria-hidden")==="true"),' +
          'buttonTexts:Array.from(dialog.querySelectorAll("button")).map((button)=>button.textContent.trim())};})()',
        );
        expect(dialogState.dialog).toBe(true);
        expect(dialogState.initialFocused).toBe(true);
        expect(dialogState.backgroundInert).toBe(true);
        const backgroundFocusAttempt = await browser.evaluate(
          '(() => {const dialog=document.querySelector(".component-deletion-dialog");' +
          'const button=document.querySelector("button.component-rack-header-toggle");' +
          'if(!button)throw new Error("Background Component Rack toggle is missing");' +
          'const rackPressedBefore=button.getAttribute("aria-pressed");button.focus();' +
          'return {dialogOpen:!!dialog,activeIsBackground:document.activeElement===button,' +
          'activeInsideDialog:!!dialog?.contains(document.activeElement),' +
          'rackPressedBefore,rackPressedAfter:button.getAttribute("aria-pressed")};})()',
        );
        expect(backgroundFocusAttempt).toEqual({
          dialogOpen: true,
          activeIsBackground: false,
          activeInsideDialog: true,
          rackPressedBefore: "true",
          rackPressedAfter: "true",
        });
        expect(dialogState.buttonTexts).toEqual([
          'Cancel',
          'Save buffer as a new component',
          'Discard buffer and delete',
        ]);

        await pressKey(browser, 'Tab', 9, true);
        const reverseWrapped = await browser.evaluate(
          'document.activeElement===Array.from(document.querySelector(".component-deletion-dialog").querySelectorAll("button")).at(-1)',
        );
        expect(reverseWrapped).toBe(true);
        await pressKey(browser, 'Tab', 9, false);
        const forwardWrapped = await browser.evaluate(
          'document.activeElement===document.querySelector(".component-deletion-dialog [data-dialog-initial-focus]")',
        );
        expect(forwardWrapped).toBe(true);

        await pressKey(browser, 'Escape', 27);
        await waitForDialogClosed(browser);
        const cancelState = await readNativeProjects(browser);
        expect(cancelState.root.components.some((component) => component.id === master.masterId)).toBe(true);
        expect(cancelState.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));
        const focusReturned = await browser.evaluate(
          'document.activeElement===document.querySelector("button[aria-label="+JSON.stringify(' +
          JSON.stringify('Delete ' + master.name) + ')+"]")',
        );
        expect(focusReturned).toBe(true);
        expect(await browser.evaluate('document.querySelector(' + JSON.stringify('[data-window-id="component-canvas"]') + ')!==null')).toBe(true);

        await clickDeleteMaster(browser, master.name);
        await armNativeDeletionProbe(browser, master.masterId, master.name);
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForDialogClosed(browser);
        const successfulProbe = await readNativeDeletionProbe(browser);
        expect(successfulProbe.triggerErrors).toEqual([]);
        assertPhaseOrder(successfulProbe.events, ['recovery', 'deletion', 'cleanup']);
        const finalState = await waitForNativeProjects(
          browser,
          (value) => !value.root.components.some((component) => component.id === master.masterId) &&
            value.buffer?.nodeCount === 0,
          'recovery copy and original-master deletion are committed before Component Canvas cleanup',
        );
        const recovered = finalState.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)');
        expect(recovered).toHaveLength(1);
        expect(recovered[0].nodeCount).toBe(master.buffer.nodeCount);
        expect(recovered[0].nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));
        expect(recovered[0].nodes.map((node) => node.name)).toEqual(master.buffer.nodes.map((node) => node.name));
        expect(finalState.buffer.nodeCount).toBe(0);
        await browser.reload();
        await waitForAppReload(browser);
        const restored = await readNativeProjects(browser);
        expect(restored.root.id).toBe(finalState.root.id);
        expect(restored.root.components.filter((component) => component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(restored.buffer.nodeCount).toBe(0);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'aborts only the native recovery-copy transaction, preserves the master and buffer, then retries and reloads',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        await installNativeDeletionProbe(browser);
        const master = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, master.name);
        await armNativeDeletionProbe(browser, master.masterId, master.name, 'recovery');
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForApp(
          browser,
          'document.querySelector(".toast")?.textContent.includes("Recovery-copy persistence failed")===true',
          'recovery-copy IndexedDB transaction failure is surfaced by the actual App',
        );
        await waitForApp(
          browser,
          'window.__folioComponentRecoveryProbe.events.some((event)=>event.phase==="recovery"&&event.event==="abort")',
          'targeted native recovery-copy transaction aborts',
        );
        const failedProbe = await readNativeDeletionProbe(browser);
        expect(failedProbe.triggerErrors).toEqual([]);
        const afterFailure = await readNativeProjects(browser);
        expect(afterFailure.root.components.some((component) => component.id === master.masterId)).toBe(true);
        expect(afterFailure.root.components.some((component) => component.name === master.name + ' (Recovered)')).toBe(false);
        expect(afterFailure.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));
        expect(await browser.evaluate('document.querySelector(".component-deletion-dialog")!==null')).toBe(true);

        // readNativeDeletionProbe stops observation; start a fresh generation for the retry
        // while preserving the first abort event so both attempts remain auditable.
        await resumeNativeDeletionProbe(browser);
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForDialogClosed(browser);
        const finalState = await waitForNativeProjects(
          browser,
          (value) => !value.root.components.some((component) => component.id === master.masterId) &&
            value.buffer?.nodeCount === 0,
          'recovery retry commits the copy, then deletion and cleanup',
        );
        expect(finalState.root.components.filter((component) => component.name === master.name + ' (Recovered)')).toHaveLength(1);
        const retryProbe = await readNativeDeletionProbe(browser);
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'recovery', event: 'abort' }));
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'recovery', event: 'complete' }));
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'deletion', event: 'complete' }));
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'cleanup', event: 'complete' }));
        await browser.reload();
        await waitForAppReload(browser);
        const restored = await readNativeProjects(browser);
        expect(restored.root.components.filter((component) => component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(restored.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(restored.buffer.nodeCount).toBe(0);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'aborts the native deletion transaction after a durable recovery copy, retries without duplication, and reloads',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        await installNativeDeletionProbe(browser);
        const master = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, master.name);
        await armNativeDeletionProbe(browser, master.masterId, master.name, 'deletion');
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForApp(
          browser,
          'document.querySelector(".toast")?.textContent.includes("deletion persistence failed")===true',
          'canonical deletion IndexedDB transaction failure is surfaced by the actual App',
        );
        await waitForApp(
          browser,
          'window.__folioComponentRecoveryProbe.events.some((event)=>event.phase==="deletion"&&event.event==="abort")',
          'targeted native canonical deletion transaction aborts',
        );
        const afterFailure = await readNativeProjects(browser);
        expect(afterFailure.root.components.some((component) => component.id === master.masterId)).toBe(true);
        const recoveryBeforeRetry = afterFailure.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)');
        expect(recoveryBeforeRetry).toHaveLength(1);
        expect(recoveryBeforeRetry[0].nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));
        expect(afterFailure.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));
        const retryDialog = await browser.evaluate(
          'document.querySelector(".component-deletion-dialog h2")?.textContent.trim()',
        );
        expect(retryDialog).toContain('Recovery copy saved; deletion needs retry');

        await clickDialogAction(browser, 'Retry deletion using saved recovery');
        await waitForDialogClosed(browser);
        await waitForNativeProjects(
          browser,
          (value) => !value.root.components.some((component) => component.id === master.masterId) &&
            value.buffer?.nodeCount === 0,
          'the actual App retries only the deletion and then performs buffer cleanup',
        );
        const retryProbe = await readNativeDeletionProbe(browser);
        expect(retryProbe.triggerErrors).toEqual([]);
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'recovery', event: 'complete' }));
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'deletion', event: 'abort' }));
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'deletion', event: 'complete' }));
        expect(retryProbe.events).toContainEqual(expect.objectContaining({ phase: 'cleanup', event: 'complete' }));
        const completedBeforeReload = await readNativeProjects(browser);
        expect(completedBeforeReload.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(completedBeforeReload.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)').length).toBe(1);
        expect(completedBeforeReload.buffer.nodeCount).toBe(0);

        await browser.reload();
        await waitForAppReload(browser);
        const restored = await readNativeProjects(browser);
        expect(restored.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(restored.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)').length).toBe(1);
        expect(restored.buffer.nodeCount).toBe(0);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'aborts native buffer cleanup after deletion is durable, retries cleanup only, and reloads',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        await installNativeDeletionProbe(browser);
        const master = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, master.name);
        await armNativeDeletionProbe(browser, master.masterId, master.name, 'cleanup');
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForApp(
          browser,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Deletion saved; buffer cleanup pending")===true',
          'actual App keeps the protected buffer after native cleanup transaction failure',
        );
        await waitForApp(
          browser,
          'window.__folioComponentRecoveryProbe.events.some((event)=>event.phase==="cleanup"&&event.event==="abort")',
          'targeted native Component Canvas cleanup transaction aborts',
        );
        const afterFailure = await readNativeProjects(browser);
        expect(afterFailure.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(afterFailure.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)').length).toBe(1);
        expect(afterFailure.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));

        await clickDialogAction(browser, 'Retry durable cleanup');
        await waitForDialogClosed(browser);
        const probe = await readNativeDeletionProbe(browser);
        expect(probe.triggerErrors).toEqual([]);
        expect(probe.events).toContainEqual(expect.objectContaining({ phase: 'recovery', event: 'complete' }));
        expect(probe.events).toContainEqual(expect.objectContaining({ phase: 'deletion', event: 'complete' }));
        expect(probe.events).toContainEqual(expect.objectContaining({ phase: 'cleanup', event: 'abort' }));
        expect(probe.events).toContainEqual(expect.objectContaining({ phase: 'cleanup', event: 'complete' }));
        const finalState = await waitForNativeProjects(
          browser,
          (value) => value.buffer?.nodeCount === 0,
          'cleanup retry stores the reserved empty Component Canvas record',
        );
        expect(finalState.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(finalState.root.components.filter((component) => component.name === master.name + ' (Recovered)')).toHaveLength(1);
        await browser.reload();
        await waitForAppReload(browser);
        const restored = await readNativeProjects(browser);
        expect(restored.buffer.nodeCount).toBe(0);
        expect(restored.root.components.filter((component) => component.name === master.name + ' (Recovered)')).toHaveLength(1);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'discards a dirty buffer only after deletion durability and deletes a clean active master after both barriers',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        await installNativeDeletionProbe(browser);
        const dirty = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, dirty.name);
        await armNativeDeletionProbe(browser, dirty.masterId, dirty.name);
        await clickDialogAction(browser, 'Discard buffer and delete');
        await waitForDialogClosed(browser);
        const discardProbe = await readNativeDeletionProbe(browser);
        assertPhaseOrder(discardProbe.events, ['plain-deletion', 'cleanup']);
        const afterDiscard = await readNativeProjects(browser);
        expect(afterDiscard.root.components.some((component) => component.id === dirty.masterId)).toBe(false);
        expect(afterDiscard.root.components.some((component) => component.name === dirty.name + ' (Recovered)')).toBe(false);
        expect(afterDiscard.buffer.nodeCount).toBe(0);
        await waitForApp(
          browser,
          'document.querySelector(' + JSON.stringify('[data-window-id="component-canvas"]') + ')===null',
          'Component Canvas closes after durable discard and buffer cleanup',
        );

        const cleanName = await createComponentMaster(browser);
        const cleanState = await waitForNativeProjects(
          browser,
          (value) => value.root.components.some((component) => component.name === cleanName),
          'new clean active master is durably present in the root project',
        );
        const cleanMaster = cleanState.root.components.find((component) => component.name === cleanName);
        expect(cleanMaster).toBeTruthy();
        expect(cleanMaster.nodeCount).toBe(0);
        await armNativeDeletionProbe(browser, cleanMaster.id, cleanName);
        await clickCardAction(browser, cleanName, 'button.component-rack-delete');
        const afterCleanDelete = await waitForNativeProjects(
          browser,
          (value) => !value.root.components.some((component) => component.id === cleanMaster.id) &&
            value.buffer?.nodeCount === 0,
          'clean master canonical deletion and reserved buffer cleanup are durable',
        );
        const cleanProbe = await readNativeDeletionProbe(browser);
        assertPhaseOrder(cleanProbe.events, ['plain-deletion', 'cleanup']);
        expect(afterCleanDelete.root.components.some((component) => component.id === cleanMaster.id)).toBe(false);
        expect(afterCleanDelete.buffer.nodeCount).toBe(0);
        await waitForApp(
          browser,
          'document.querySelector(' + JSON.stringify('[data-window-id="component-canvas"]') + ')===null',
          'clean Component Canvas closes after master deletion and buffer cleanup are durable',
        );
        expect(await browser.evaluate('document.querySelector(".component-deletion-dialog")===null')).toBe(true);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'resumes a durable recovery copy after browser reload without creating a duplicate',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        await installNativeDeletionProbe(browser);
        const master = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, master.name);
        await armNativeDeletionProbe(browser, master.masterId, master.name, 'deletion');
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForApp(
          browser,
          'document.querySelector(".toast")?.textContent.includes("deletion persistence failed")===true',
          'deletion failure leaves a durable recovery marker',
        );

        const interrupted = await waitForNativeProjects(
          browser,
          (value) => value.journal?.phase === 'recovery-saved' &&
            value.journal.recoveryComponentId &&
            value.root.components.some((component) => component.id === master.masterId) &&
            value.buffer?.nodeCount === 1,
          'recovery copy and restart marker are durable while original master and buffer remain',
        );
        expect(interrupted.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(interrupted.journal.originalMasterUpdatedAt).toBeTruthy();
        expect(interrupted.journal.projectId).toBe(interrupted.root.id);

        await browser.reload();
        await waitForAppReload(browser);
        await waitForApp(
          browser,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Recovery copy saved; deletion needs retry")===true',
          'recovery decision is reconstructed after browser reload',
        );
        const restoredPending = await readNativeProjects(browser);
        expect(restoredPending.journal?.phase).toBe('recovery-saved');
        expect(restoredPending.root.components.some((component) => component.id === master.masterId)).toBe(true);
        expect(restoredPending.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(restoredPending.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));

        await clickDialogAction(browser, 'Retry deletion using saved recovery');
        await waitForDialogClosed(browser);
        const completed = await waitForNativeProjects(
          browser,
          (value) => !value.root.components.some((component) => component.id === master.masterId) &&
            value.buffer?.nodeCount === 0 && value.journal === null,
          'restart retry deletes the original and clears the buffer plus journal atomically',
        );
        expect(completed.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);

        await browser.reload();
        await waitForAppReload(browser);
        expect(await browser.evaluate('document.querySelector(".component-deletion-dialog")===null')).toBe(true);
        const finalState = await readNativeProjects(browser);
        expect(finalState.journal).toBeNull();
        expect(finalState.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(finalState.buffer.nodeCount).toBe(0);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'restores the cleanup-only recovery step after a browser reload',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const browser = context.browser;
        await installNativeDeletionProbe(browser);
        const master = await createDirtyActiveMaster(browser);
        await clickDeleteMaster(browser, master.name);
        await armNativeDeletionProbe(browser, master.masterId, master.name, 'cleanup');
        await clickDialogAction(browser, 'Save buffer as a new component');
        await waitForApp(
          browser,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Deletion saved; buffer cleanup pending")===true',
          'cleanup failure leaves the deletion stage durable',
        );

        const interrupted = await readNativeProjects(browser);
        expect(interrupted.journal?.phase).toBe('deletion-saved');
        expect(interrupted.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(interrupted.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(interrupted.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));

        await browser.reload();
        await waitForAppReload(browser);
        await waitForApp(
          browser,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Deletion saved; buffer cleanup pending")===true',
          'cleanup-only decision is reconstructed after browser reload',
        );
        await clickDialogAction(browser, 'Retry durable cleanup');
        await waitForDialogClosed(browser);
        const completed = await waitForNativeProjects(
          browser,
          (value) => value.journal === null && value.buffer?.nodeCount === 0,
          'cleanup retry clears the preserved buffer and recovery marker atomically',
        );
        expect(completed.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(completed.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);
        await browser.reload();
        await waitForAppReload(browser);
        const finalState = await readNativeProjects(browser);
        expect(finalState.journal).toBeNull();
        expect(finalState.buffer.nodeCount).toBe(0);
      } finally {
        await closeDisposableApp(context);
      }
    },
    120000,
  );

  browserIt(
    'prevents a stale Recovery tab from cancelling a deletion advanced by another tab, then completes cleanup',
    async () => {
      let context;
      try {
        context = await startDisposableApp();
        const tabA = context.browser;
        await installNativeDeletionProbe(tabA);
        const master = await createDirtyActiveMaster(tabA);
        await clickDeleteMaster(tabA, master.name);

        // Tab A commits only the Recovery copy; deletion is deliberately
        // interrupted so its dialog still represents the cancellable phase.
        await armNativeDeletionProbe(tabA, master.masterId, master.name, 'deletion');
        await clickDialogAction(tabA, 'Save buffer as a new component');
        await waitForApp(
          tabA,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Recovery copy saved; deletion needs retry")===true',
          'Tab A retains the Recovery decision after deletion transaction aborts',
        );
        const recoveryState = await readNativeProjects(tabA);
        expect(recoveryState.journal?.phase).toBe('recovery-saved');
        expect(recoveryState.root.components.some((component) => component.id === master.masterId)).toBe(true);

        const tabB = await openSecondaryAppTab(tabA, context.origin);
        await waitForApp(
          tabB,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Recovery copy saved; deletion needs retry")===true',
          'Tab B independently restores the same durable Recovery operation',
        );
        await installNativeDeletionProbe(tabB);
        await armNativeDeletionProbe(tabB, master.masterId, master.name, 'cleanup');
        await clickDialogAction(tabB, 'Retry deletion using saved recovery');
        await waitForApp(
          tabB,
          'document.querySelector(".component-deletion-dialog h2")?.textContent.includes("Deletion saved; buffer cleanup pending")===true',
          'Tab B durably advances the journal to deletion-saved before cleanup is interrupted',
        );

        await waitForApp(
          tabA,
          'document.querySelector(".toast")?.textContent.includes("Another Folio tab saved newer project data")===true',
          'Tab A receives the cross-tab project commit notification',
        );
        await clickDialogAction(tabA, 'Cancel and keep both');
        await waitForApp(
          tabA,
          'document.querySelector(".component-deletion-dialog")!==null',
          'stale Tab A cannot close the Recovery dialog by cancelling the advanced operation',
        );
        const protectedState = await readNativeProjects(tabA);
        expect(protectedState.journal?.phase).toBe('deletion-saved');
        expect(protectedState.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(protectedState.buffer.nodes.map((node) => node.id)).toEqual(master.buffer.nodes.map((node) => node.id));

        await clickDialogAction(tabB, 'Retry durable cleanup');
        await waitForDialogClosed(tabB);
        const completed = await waitForNativeProjects(
          tabB,
          (value) => value.journal === null && value.buffer?.nodeCount === 0,
          'the current tab completes cleanup without losing the advanced journal',
        );
        expect(completed.root.components.some((component) => component.id === master.masterId)).toBe(false);
        expect(completed.root.components.filter((component) =>
          component.name === master.name + ' (Recovered)')).toHaveLength(1);
        expect(completed.buffer.nodeCount).toBe(0);
      } finally {
        await closeDisposableApp(context);
      }
    },
    150000,
  );
});
