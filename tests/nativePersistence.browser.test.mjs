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
    profilePrefix: 'folio-native-persistence-chromium-',
    matchUrlPrefix: 'file://',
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
  try {
    await browser.evaluate(
      'new Promise((resolve,reject)=>{const deadline=Date.now()+' + timeout + ';' +
      'const check=()=>{let passed=false;try{passed=Boolean(' + expression + ');}catch(error){reject(error);return;}' +
      'if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for " + ' +
      JSON.stringify(description) + '));else setTimeout(check,40);};check();})',
    );
  } catch (error) {
    throw new Error('Browser wait failed (' + description + '): ' + String(error));
  }
}

async function openTemplateLibraryPopover(browser, expectedTemplateId) {
  await browser.click('button[aria-label="Template library"]');
  const selector =
    '.template-library-popover .template-card[data-template-id="' +
    expectedTemplateId +
    '"] .template-card-primary';
  await waitForApp(
    browser,
    'document.querySelector(' + JSON.stringify(selector) + ') !== null',
    'Template library popover rendered saved user template',
  );
}

async function applyUserTemplate(browser, templateId) {
  await openTemplateLibraryPopover(browser, templateId);
  await browser.click(
    '.template-library-popover .template-card[data-template-id="' + templateId + '"] .template-card-primary',
  );
}

async function readSavedTemplates(browser) {
  return browser.evaluate(
    '(async()=>{const open=indexedDB.open("folio-studio");const db=await new Promise((resolve,reject)=>{' +
    'open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error||new Error("IndexedDB open failed"));' +
    'open.onblocked=()=>reject(new Error("IndexedDB read blocked"));});' +
    'if(db.version!==3){const version=db.version;db.close();throw new Error("Expected IndexedDB v3, got "+version);}' +
    'if(!db.objectStoreNames.contains("templates")){db.close();throw new Error("Native templates object store missing");}' +
    'const tx=db.transaction("templates","readonly");const request=tx.objectStore("templates").getAll();let records=[];' +
    'request.onsuccess=()=>{records=request.result||[];};' +
    'await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("Templates read failed"));' +
    'tx.onabort=()=>reject(tx.error||new Error("Templates read aborted"));});db.close();' +
    'return records.map((record)=>({id:record.id,name:record.draft?.metadata?.name||"",kind:record.draft?.metadata?.kind||"",' +
    'publication:record.publication,currentVersion:record.currentVersion,revision:record.draft?.revision||0,' +
    'versionCount:Array.isArray(record.versions)?record.versions.length:0}));})()',
  );
}

async function authorEditAndPublishUserNodeTemplate(browser) {
  // 1. Verify empty state on clean IndexedDB before creating any user template.
  await browser.click('button[aria-label="Template library"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-library-empty-state"]\') !== null',
    'Template library empty state on clean IndexedDB',
  );
  const emptyState = await browser.evaluate(
    '({count:document.querySelector(".template-library-count")?.textContent?.trim()||"",' +
    'title:document.querySelector(".template-library-empty-title")?.textContent?.trim()||"",' +
    'cards:document.querySelectorAll(".template-library-popover .template-card").length})',
  );
  expect(emptyState).toEqual({
    count: '0 saved',
    title: 'No custom templates yet',
    cards: 0,
  });

  // Select single leaf node "Eyebrow" so Canvas Selection extracts a 1-node template.
  await browser.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
  await waitForApp(browser, 'document.querySelector(".template-library-popover") === null', 'Template library closed');
  await browser.evaluate(
    '(()=>{const row=Array.from(document.querySelectorAll(".layers-panel .layer-row")).find((el)=>el.querySelector(".layer-name")?.textContent?.trim()==="Eyebrow");' +
    'if(!row)throw new Error("Starter Eyebrow layer missing");row.click();return true;})()',
  );
  await delay(50);

  // 2. Open Save as Template from empty Template Library CTA and author a Node template.
  await browser.click('button[aria-label="Template library"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-popover-create-btn"]\') !== null',
    'Template library Save as Template CTA',
  );
  await browser.click('[data-testid="template-popover-create-btn"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-studio-modal"]\') && document.querySelector(\'[data-testid="template-source-mode-selection"]\')',
    'Template Studio Save as Template dialog',
  );
  await browser.click('[data-testid="template-source-mode-selection"]');
  await delay(50);
  await browser.evaluate(
    '(()=>{const setVal=(sel,val)=>{const el=document.querySelector(sel);el.value=val;el.dispatchEvent(new Event("input",{bubbles:true}));};' +
    'setVal(\'[data-testid="template-name-input"]\',"Persistence Stamp Draft");' +
    'setVal(\'[data-testid="template-author-input"]\',"Persistence QA");' +
    'setVal(\'[data-testid="template-release-date-input"]\',"2026-12-03");' +
    'setVal(\'[data-testid="template-description-input"]\',"Single-node template for native IndexedDB persistence verification.");})()',
  );
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-name-input"]\')?.value==="Persistence Stamp Draft"',
    'Template draft metadata entered',
  );
  await browser.click('[data-testid="template-save-btn"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-detail-name"]\')?.textContent?.trim()==="Persistence Stamp Draft"',
    'Initial private draft saved into IndexedDB',
  );
  const templateId = await browser.evaluate(
    'document.querySelector(\'[data-testid="template-detail-id"]\')?.textContent?.trim()||""',
  );
  expect(templateId).toMatch(/^tpl-/);

  const afterCreate = await readSavedTemplates(browser);
  expect(afterCreate).toEqual([
    {
      id: templateId,
      name: 'Persistence Stamp Draft',
      kind: 'node',
      publication: 'private',
      currentVersion: null,
      revision: 1,
      versionCount: 0,
    },
  ]);

  // 3. Edit the saved template under the SAME permanent ID -> Draft rev 2, still 1 record.
  await browser.click('[data-testid="template-edit-same-id-btn"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-edit-context"]\') !== null',
    'Edit same-ID banner rendered',
  );
  await browser.evaluate(
    '(()=>{const el=document.querySelector(\'[data-testid="template-name-input"]\');el.value="Persistence Stamp";el.dispatchEvent(new Event("input",{bubbles:true}));})()',
  );
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-name-input"]\')?.value==="Persistence Stamp"',
    'Edited template name entered',
  );
  await browser.click('[data-testid="template-save-btn"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-detail-name"]\')?.textContent?.trim()==="Persistence Stamp"',
    'Edited template saved under same ID',
  );
  const editedId = await browser.evaluate(
    'document.querySelector(\'[data-testid="template-detail-id"]\')?.textContent?.trim()||""',
  );
  expect(editedId).toBe(templateId);

  // 4. Admin Publishing -> Official v1.0.0 with immutable snapshot and delete guard.
  await browser.click('[data-testid="template-publish-official-btn"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-version-1.0.0"]\') !== null',
    'Official v1.0.0 published in Template Studio',
  );
  const publishCheck = await browser.evaluate(
    '({status:document.querySelector(\'[data-testid="template-detail-status"]\')?.textContent?.trim()||"",' +
    'deleteGuard:Boolean(document.querySelector(\'[data-testid="template-delete-guard-note"]\')),' +
    'deleteBtnRemoved:!document.querySelector(\'[data-testid="template-delete-draft-btn"]\')})',
  );
  expect(publishCheck.status).toContain('Official v1.0.0');
  expect(publishCheck.deleteGuard).toBe(true);
  expect(publishCheck.deleteBtnRemoved).toBe(true);

  const afterPublish = await readSavedTemplates(browser);
  expect(afterPublish).toEqual([
    {
      id: templateId,
      name: 'Persistence Stamp',
      kind: 'node',
      publication: 'official',
      currentVersion: '1.0.0',
      revision: 2,
      versionCount: 1,
    },
  ]);

  await browser.click('button[aria-label="Close Template Studio"]');
  await waitForApp(
    browser,
    'document.querySelector(\'[data-testid="template-studio-modal"]\') === null',
    'Template Studio closed',
  );
  return templateId;
}

async function readMainProject(browser) {
  return browser.evaluate(
    '(async()=>{const open=indexedDB.open("folio-studio");const db=await new Promise((resolve,reject)=>{' +
    'open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error||new Error("IndexedDB open failed"));' +
    'open.onblocked=()=>reject(new Error("IndexedDB read blocked"));});' +
    'if(db.version!==3){const version=db.version;db.close();throw new Error("Expected IndexedDB v3, got "+version);}' +
    'if(!db.objectStoreNames.contains("projects")){db.close();throw new Error("Native projects object store missing");}' +
    'const tx=db.transaction("projects","readonly");const request=tx.objectStore("projects").getAll();let records=[];' +
    'request.onsuccess=()=>{records=request.result||[];};' +
    'await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error||new Error("Native read failed"));' +
    'tx.onabort=()=>reject(tx.error||new Error("Native read aborted"));});db.close();' +
    'const roots=records.filter((record)=>record&&record.metadata&&typeof record.metadata.id==="string"&&' +
    'record.metadata.id!=="folio-component-canvas"&&!record.metadata.id.startsWith("folio-page-"));' +
    'if(roots.length!==1)throw new Error("Expected one root project, found "+roots.length);const project=roots[0];' +
    'const page=project.pages.find((item)=>item.id===project.activePageId)||project.pages[0];' +
    'const nodes=page&&page.document&&Array.isArray(page.document.nodes)?page.document.nodes:[];' +
    'return {databaseVersion:3,projectId:project.metadata.id,formatVersion:project.formatVersion,' +
    'activePageId:page&&page.id,nodeCount:nodes.length,nodeIds:nodes.map((node)=>node.id),' +
    'nodeNames:nodes.map((node)=>node.name),nodeTypes:nodes.map((node)=>node.type)};})()',
  );
}

async function getStatus(browser) {
  return browser.evaluate(
    '(()=>{const element=document.querySelector(".statusbar .status-right");' +
    'return element?{text:element.textContent.trim(),className:element.className}:null;})()',
  );
}

async function installNativePersistenceProbe(browser, userTemplateId) {
  const install = function(templateId) {
    const probe = {
      nextMode: null, puts: [], events: [], triggered: [],
      abortReadNodeCount: null, afterCommitReadNodeCount: null, triggerErrors: [],
    };
    window.__folioNativePersistenceProbe = probe;
    const originalPut = IDBObjectStore.prototype.put;
    const projectNodes = (project) => {
      const page = project.pages?.find((item) => item.id === project.activePageId) ?? project.pages?.[0];
      return Array.isArray(page?.document?.nodes) ? page.document.nodes : [];
    };
    const observePersistedNodeCount = (field, projectId) => {
      // Reopen after the active transaction event; the app closes its writer
      // connection when the save Promise settles.
      window.setTimeout(() => {
        const open = indexedDB.open('folio-studio');
        open.onerror = () => { probe[field] = -1; };
        open.onsuccess = () => {
          const db = open.result;
          let transaction;
          try {
            transaction = db.transaction('projects', 'readonly');
          } catch {
            probe[field] = -1;
            db.close();
            return;
          }
          const request = transaction.objectStore('projects').get(projectId);
          request.onsuccess = () => { probe[field] = projectNodes(request.result).length; };
          request.onerror = () => { probe[field] = -1; };
          transaction.oncomplete = () => db.close();
          transaction.onabort = () => { probe[field] = -1; db.close(); };
          transaction.onerror = () => { probe[field] = -1; };
        };
      }, 0);
    };
    const clickUserTemplateCard = (mode) => {
      const item = document.querySelector(
        '.template-library-popover .template-card[data-template-id="' + templateId + '"] .template-card-primary',
      );
      if (!item) {
        probe.triggerErrors.push(mode + ': user template card ' + templateId + ' was not mounted');
        return;
      }
      item.click();
      probe.triggered.push(mode);
    };
    IDBObjectStore.prototype.put = function(value, ...args) {
      const eligible = this.name === 'projects' && this.transaction?.mode === 'readwrite' &&
        value?.metadata?.id && value.metadata.id !== 'folio-component-canvas';
      if (!eligible) return originalPut.call(this, value, ...args);
      const nodes = projectNodes(value);
      probe.puts.push({
        projectId: value.metadata.id,
        nodeCount: nodes.length,
        nodeIds: nodes.map((node) => node.id),
        nodeNames: nodes.map((node) => node.name),
        nodeTypes: nodes.map((node) => node.type),
      });
      const mode = probe.nextMode;
      if (mode) {
        probe.nextMode = null;
        const transaction = this.transaction;
        transaction.addEventListener('abort', () => {
          probe.events.push({ mode, event: 'abort' });
          observePersistedNodeCount('abortReadNodeCount', value.metadata.id);
        }, { once: true });
        transaction.addEventListener('complete', () => {
          probe.events.push({ mode, event: 'complete' });
          if (mode === 'after-commit') {
            observePersistedNodeCount('afterCommitReadNodeCount', value.metadata.id);
            clickUserTemplateCard(mode);
          }
        }, { once: true });
      }
      const request = originalPut.call(this, value, ...args);
      if (mode === 'abort-before-commit') {
        const hold = this.get(value.metadata.id);
        hold.onsuccess = () => clickUserTemplateCard(mode);
      }
      return request;
    };
    return true;
  };
  return browser.evaluate('(' + install.toString() + ')(' + JSON.stringify(userTemplateId) + ')');
}

describe('Main Canvas App autosave with native Chromium IndexedDB', () => {
  browserIt(
    'mounts Preact App, manages Template Packages in IndexedDB v3, fences native IndexedDB races, and restores both project and templates after reload',
    async () => {
      let vite;
      let browser;
      let fixtureDirectory;
      try {
        fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-native-persistence-fixture-'));
        const fixturePath = join(fixtureDirectory, 'browser.html');
        writeFileSync(fixturePath, '<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>');
        vite = await startViteApp();
        browser = await launchChromium(fixturePath);
        await browser.send('Emulation.setDeviceMetricsOverride', {
          width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
        });
        await browser.send('Storage.clearDataForOrigin', {
          origin: new URL(vite.url).origin, storageTypes: 'all',
        });
        await browser.navigate(vite.url);

        await waitForApp(browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          'actual Preact App hydration');
        await waitForApp(browser,
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'initial Main Canvas autosave completes');

        const ready = await browser.evaluate(
          '({app:!!document.querySelector("#app .app-shell"),busy:document.querySelector(".app-shell")?.getAttribute("aria-busy"),' +
          'indexedDb:"indexedDB" in window,componentStatus:!!document.querySelector(".component-buffer-save")})',
        );
        expect(ready).toEqual({ app: true, busy: 'false', indexedDb: true, componentStatus: true });

        const baseline = await readMainProject(browser);
        expect(baseline.databaseVersion).toBe(3);
        expect(baseline.projectId).toBeTruthy();
        expect(baseline.formatVersion).toBe(2);
        const baselineCount = baseline.nodeCount;
        expect(await readSavedTemplates(browser)).toEqual([]);

        // Author, edit under same permanent ID, and publish a user Node template in IndexedDB v3.
        const userTemplateId = await authorEditAndPublishUserNodeTemplate(browser);
        await waitForApp(browser,
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'Main Canvas autosave settled after authoring user template');

        expect(await installNativePersistenceProbe(browser, userTemplateId)).toBe(true);

        // The actual 450 ms App effect must cancel the earlier snapshot and
        // persist only the later revision after two rapid user-template applications.
        await browser.evaluate(
          '(() => { const p=window.__folioNativePersistenceProbe; p.puts=[]; p.events=[]; p.triggered=[]; })()',
        );
        await applyUserTemplate(browser, userTemplateId);
        await delay(50);
        await applyUserTemplate(browser, userTemplateId);
        await waitForApp(browser,
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saving")',
          'Main Canvas shows saving while the latest debounce is pending');
        await waitForApp(browser,
          'window.__folioNativePersistenceProbe.puts.length>=1 && ' +
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'latest debounce snapshot becomes durable');
        const pendingDebounce = await browser.evaluate('window.__folioNativePersistenceProbe.puts');
        expect(pendingDebounce).toHaveLength(1);
        expect(pendingDebounce[0].nodeCount).toBe(baselineCount + 2);
        const afterDebounce = await readMainProject(browser);
        expect(afterDebounce.nodeCount).toBe(baselineCount + 2);

        // Native transaction A: a follow-up request keeps the real readwrite
        // transaction active. Applying the user template inside that request
        // event changes projectRevision, so the old transaction must abort before commit.
        await browser.evaluate(
          '(() => { const p=window.__folioNativePersistenceProbe; p.puts=[]; p.events=[]; p.triggered=[]; ' +
          'p.abortReadNodeCount=null; p.triggerErrors=[]; p.nextMode="abort-before-commit"; })()',
        );
        await applyUserTemplate(browser, userTemplateId);
        await openTemplateLibraryPopover(browser, userTemplateId); // Keep saved template card mounted before the write starts.
        await waitForApp(browser,
          'window.__folioNativePersistenceProbe.triggered.includes("abort-before-commit")',
          'native IndexedDB request callback changes canonical revision');
        await waitForApp(browser,
          'window.__folioNativePersistenceProbe.events.some((event)=>event.mode==="abort-before-commit"&&event.event==="abort")',
          'native IndexedDB aborts the stale in-flight transaction');
        await delay(60);
        const afterAbortStatus = await getStatus(browser);
        expect(afterAbortStatus?.className).toContain('save-saving');
        expect(await browser.evaluate('window.__folioNativePersistenceProbe.triggerErrors')).toEqual([]);
        await waitForApp(browser,
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'newer revision is saved after the intentional native abort');
        const abortEvidence = await browser.evaluate(
          '({puts:window.__folioNativePersistenceProbe.puts,events:window.__folioNativePersistenceProbe.events,' +
          'triggered:window.__folioNativePersistenceProbe.triggered,abortReadNodeCount:window.__folioNativePersistenceProbe.abortReadNodeCount})',
        );
        expect(abortEvidence.events).toContainEqual({ mode: 'abort-before-commit', event: 'abort' });
        expect(abortEvidence.events).not.toContainEqual({ mode: 'abort-before-commit', event: 'complete' });
        expect(abortEvidence.triggered).toContain('abort-before-commit');
        expect(abortEvidence.abortReadNodeCount).toBe(baselineCount + 2);
        expect(abortEvidence.puts[0].nodeCount).toBe(baselineCount + 3);
        expect(abortEvidence.puts[1].nodeCount).toBe(baselineCount + 4);
        const afterAbort = await readMainProject(browser);
        expect(afterAbort.nodeCount).toBe(baselineCount + 4);

        // Native transaction B: the record has committed when its complete
        // event fires. A second user-template apply cannot roll that commit back;
        // the final revision fence must still persist the newer canonical snapshot.
        await browser.evaluate(
          '(() => { const p=window.__folioNativePersistenceProbe; p.puts=[]; p.events=[]; p.triggered=[]; ' +
          'p.afterCommitReadNodeCount=null; p.triggerErrors=[]; p.nextMode="after-commit"; })()',
        );
        await applyUserTemplate(browser, userTemplateId);
        await openTemplateLibraryPopover(browser, userTemplateId); // Keep saved template card mounted for the complete-event revision change.
        await waitForApp(browser,
          'window.__folioNativePersistenceProbe.triggered.includes("after-commit")',
          'new canonical revision changes during native transaction complete event');
        await waitForApp(browser,
          'window.__folioNativePersistenceProbe.afterCommitReadNodeCount!==null',
          'native read observes the already-committed pre-revision snapshot');
        await delay(60);
        const afterCommitStatus = await getStatus(browser);
        expect(afterCommitStatus?.className).toContain('save-saving');
        expect(await browser.evaluate('window.__folioNativePersistenceProbe.triggerErrors')).toEqual([]);
        const afterCommitEvidence = await browser.evaluate(
          '({puts:window.__folioNativePersistenceProbe.puts,events:window.__folioNativePersistenceProbe.events,' +
          'triggered:window.__folioNativePersistenceProbe.triggered,readCount:window.__folioNativePersistenceProbe.afterCommitReadNodeCount})',
        );
        expect(afterCommitEvidence.events).toContainEqual({ mode: 'after-commit', event: 'complete' });
        expect(afterCommitEvidence.events).not.toContainEqual({ mode: 'after-commit', event: 'abort' });
        expect(afterCommitEvidence.triggered).toContain('after-commit');
        expect(afterCommitEvidence.puts[0].nodeCount).toBe(baselineCount + 5);
        expect(afterCommitEvidence.readCount).toBe(baselineCount + 5);
        await waitForApp(browser,
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'post-commit newer canonical revision is eventually saved');
        const afterCommit = await readMainProject(browser);
        expect(afterCommit.nodeCount).toBe(baselineCount + 6);

        // Reload and read the same real IndexedDB database. Both durable project
        // layers AND the saved Template Package must be restored after App hydration.
        await browser.reload();
        await waitForApp(browser,
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          'App rehydrates from native IndexedDB after reload');
        await waitForApp(browser,
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'restored project finishes its autosave cycle');
        const reloadedProject = await readMainProject(browser);
        const rendered = await browser.evaluate(
          '({layerCount:document.querySelectorAll(".layers-panel .layer-row").length,' +
          'layerNames:Array.from(document.querySelectorAll(".layers-panel .layer-name")).map((item)=>item.textContent.trim())})',
        );
        expect(reloadedProject.projectId).toBe(baseline.projectId);
        expect(reloadedProject.nodeCount).toBe(afterCommit.nodeCount);
        expect(rendered.layerCount).toBe(reloadedProject.nodeCount);
        expect([...rendered.layerNames].sort()).toEqual([...reloadedProject.nodeNames].sort());

        // Verify saved Template Package persists across reload and can be applied again.
        const reloadedTemplates = await readSavedTemplates(browser);
        expect(reloadedTemplates).toEqual([
          {
            id: userTemplateId,
            name: 'Persistence Stamp',
            kind: 'node',
            publication: 'official',
            currentVersion: '1.0.0',
            revision: 2,
            versionCount: 1,
          },
        ]);
        await openTemplateLibraryPopover(browser, userTemplateId);
        const restoredNameSelector =
          '.template-library-popover .template-card[data-template-id="' +
          userTemplateId +
          '"] .template-card-name';
        const restoredCardName = await browser.evaluate(
          'document.querySelector(' + JSON.stringify(restoredNameSelector) + ')?.textContent?.trim()||""',
        );
        expect(restoredCardName).toBe('Persistence Stamp');
        await browser.click(
          '.template-library-popover .template-card[data-template-id="' + userTemplateId + '"] .template-card-primary',
        );
        await waitForApp(
          browser,
          'document.querySelectorAll(".layers-panel .layer-row").length===' + (afterCommit.nodeCount + 1),
          'restored user template applies cleanly after reload',
        );
      } finally {
        await browser?.close();
        await vite?.close();
        if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    },
    120000,
  );
});

