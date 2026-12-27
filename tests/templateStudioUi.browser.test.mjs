import { resolve } from 'node:path';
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
        // Wait for Vite to finish booting.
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
  const deadline = Date.now() + timeout;
  let lastNavigationError = null;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    try {
      await browser.evaluate(
        'new Promise((resolve,reject)=>{const deadline=Date.now()+' +
          remaining +
          ';const check=()=>{let passed=false;try{passed=Boolean(' +
          expression +
          ');}catch(error){reject(error);return;}if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for " + ' +
          JSON.stringify(description) +
          '));else setTimeout(check,40);};check();})',
      );
      return;
    } catch (error) {
      const message = String(error);
      if (
        /Inspected target navigated or closed|Execution context was destroyed|Cannot find context with specified id|No frame with given id/i.test(
          message,
        )
      ) {
        lastNavigationError = message;
        await delay(40);
        continue;
      }
      throw new Error(`Browser wait failed (${description}): ${message}`);
    }
  }
  throw new Error(
    `Browser wait failed (${description}): timed out after ${timeout}ms` +
      (lastNavigationError ? `; last transient navigation error: ${lastNavigationError}` : ''),
  );
}

describe('Real Chromium Verification — Template Studio UI & Admin Library V1', () => {
  it(
    'authors a native template with calendar date & category, persists across reload, edits under same ID, and publishes Official v1.0.0 -> v1.0.1 with version history',
    async () => {
      if (browserAvailability !== 'available') {
        throw new Error(browserAvailability);
      }

      const appServer = await startViteApp();
      const browser = await launchChromiumSession(appServer.url, {
        chromiumBin: chromium,
        profilePrefix: 'folio-template-studio-ui-',
        matchUrlPrefix: appServer.url,
      });

      try {
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="toolbar-save-as-template-btn"]\') && !document.querySelector(\'.project-hydration-overlay\')',
          'Folio Studio toolbar ready',
        );

        // 1. Open Save as Template modal from toolbar
        await browser.evaluate(
          'document.querySelector(\'[data-testid="toolbar-save-as-template-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-studio-modal"]\') && document.querySelector(\'[data-testid="template-name-input"]\')',
          'Template Studio Save as Template form',
        );

        // 2. Verify empty name validation blocks invalid submission
        // Use real keyboard input so the controlled Preact field receives the
        // same editing sequence as a user, rather than mutating its DOM value
        // behind the framework's input-value tracker.
        await browser.focus('[data-testid="template-name-input"]');
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-name-input"]\').select()',
        );
        const backspaceKey = {
          key: 'Backspace',
          code: 'Backspace',
          windowsVirtualKeyCode: 8,
          nativeVirtualKeyCode: 8,
        };
        await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', ...backspaceKey });
        await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', ...backspaceKey });
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-name-input"]\')?.value === ""',
          'empty name input committed',
        );
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-save-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-studio-error"]\')?.textContent?.includes("Template name is required")',
          'validation error for empty template name',
        );

        // 3. Fill metadata: Name, Author, Calendar Release Date (YYYY-MM-DD), Primary Category = page
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-source-mode-page"]\').click()',
        );
        // Verify live Native Visual Preview renders real SVG primitives in Save as Template view
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-author-visual-preview"] [data-testid="template-visual-preview-svg"] rect\') !== null',
          'native SVG visual preview in Author tab',
        );
        await browser.evaluate(`(() => {
          const setVal = (selector, value, eventName = 'input') => {
            const el = document.querySelector(selector);
            el.value = value;
            el.dispatchEvent(new Event(eventName, { bubbles: true }));
          };
          setVal('[data-testid="template-name-input"]', 'Hero Showcase Starter');
          setVal('[data-testid="template-author-input"]', 'Folio Admin');
          setVal('[data-testid="template-release-date-input"]', '2026-12-02');
          setVal('[data-testid="template-kind-select"]', 'page', 'change');
          setVal('[data-testid="template-description-input"]', 'Native editable landing page template.');
        })()`);
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-name-input"]\')?.value === "Hero Showcase Starter" && document.querySelector(\'[data-testid="template-author-input"]\')?.value === "Folio Admin"',
          'template metadata form values committed',
        );
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-save-btn"]\').click()',
        );

        // 4. Verify saved into Admin Library as Private Draft rev 1 + Native Visual Preview in detail pane
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-detail-name"]\')?.textContent === "Hero Showcase Starter" && document.querySelector(\'[data-testid="template-detail-visual-preview"] [data-testid="template-visual-preview-svg"] rect\') !== null',
          'saved template detail and native visual preview in Admin Library',
        );

        const initialDetail = await browser.evaluate(`(() => ({
          id: document.querySelector('[data-testid="template-detail-id"]')?.textContent?.trim() || '',
          status: document.querySelector('[data-testid="template-detail-status"]')?.textContent?.trim() || '',
          manifest: document.querySelector('[data-testid="template-detail-manifest"]')?.textContent?.trim() || '',
          rowCount: document.querySelectorAll('[data-testid^="admin-template-row-"]').length,
          previewPrimitiveCount: document.querySelectorAll('[data-testid="template-detail-visual-preview"] [data-testid="template-visual-preview-svg"] rect, [data-testid="template-detail-visual-preview"] [data-testid="template-visual-preview-svg"] text, [data-testid="template-detail-visual-preview"] [data-testid="template-visual-preview-svg"] path').length,
        }))()`);
        expect(initialDetail.id).toMatch(/^tpl-/);
        expect(initialDetail.status).toContain('Page');
        expect(initialDetail.status).toContain('Private Draft');
        expect(initialDetail.status).toContain('Draft rev 1');
        expect(initialDetail.manifest).toContain('1 page');
        expect(initialDetail.rowCount).toBe(1);
        expect(initialDetail.previewPrimitiveCount).toBeGreaterThanOrEqual(1);

        // 5. Reload browser and open Admin Template Library via File menu to prove IndexedDB v3 persistence
        await browser.evaluate('window.location.reload()');
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="toolbar-save-as-template-btn"]\') && !document.querySelector(\'.project-hydration-overlay\')',
          'Folio Studio reloaded',
        );
        await browser.evaluate(`(() => {
          const fileBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'File');
          fileBtn.click();
        })()`);
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="file-admin-template-library-btn"]\')',
          'File -> Admin Template Library menu item',
        );
        await browser.evaluate(
          'document.querySelector(\'[data-testid="file-admin-template-library-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-detail-id"]\')?.textContent?.trim() === ' +
            JSON.stringify(initialDetail.id),
          'persisted template reloaded from IndexedDB v3',
        );

        // 6. Publish directly to Official Collection (v1.0.0) and verify delete guard
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-publish-official-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-version-1.0.0"]\') !== null',
          'Official v1.0.0 in Version History',
        );
        const afterV1 = await browser.evaluate(`(() => ({
          status: document.querySelector('[data-testid="template-detail-status"]')?.textContent?.trim() || '',
          deleteBtnExists: document.querySelector('[data-testid="template-delete-draft-btn"]') !== null,
          deleteGuardText: document.querySelector('[data-testid="template-delete-guard-note"]')?.textContent?.trim() || '',
          publishBtnDisabled: Boolean(document.querySelector('[data-testid="template-publish-official-btn"]')?.disabled),
        }))()`);
        expect(afterV1.status).toContain('Official v1.0.0');
        expect(afterV1.deleteBtnExists).toBe(false);
        expect(afterV1.deleteGuardText).toContain('cannot be hard-deleted');
        expect(afterV1.publishBtnDisabled).toBe(true);

        // 7. Edit Draft under the SAME permanent ID -> verify rev 2, unpublished edits, and immutable v1.0.0 snapshot
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-edit-same-id-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-edit-context"]\') !== null',
          'Edit Template Same ID banner',
        );
        await browser.evaluate(`(() => {
          const nameInput = document.querySelector('[data-testid="template-name-input"]');
          nameInput.value = 'Hero Showcase Starter Pro';
          nameInput.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-name-input"]\')?.value === "Hero Showcase Starter Pro"',
          'edited template name committed',
        );
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-save-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-detail-name"]\')?.textContent === "Hero Showcase Starter Pro"',
          'updated template name under same ID',
        );

        const afterEdit = await browser.evaluate(`(() => ({
          id: document.querySelector('[data-testid="template-detail-id"]')?.textContent?.trim() || '',
          status: document.querySelector('[data-testid="template-detail-status"]')?.textContent?.trim() || '',
          rowCount: document.querySelectorAll('[data-testid^="admin-template-row-"]').length,
          v1Text: document.querySelector('[data-testid="template-version-1.0.0"]')?.textContent?.trim() || '',
          publishBtnText: document.querySelector('[data-testid="template-publish-official-btn"]')?.textContent?.trim() || '',
        }))()`);
        expect(afterEdit.id).toBe(initialDetail.id);
        expect(afterEdit.rowCount).toBe(1);
        expect(afterEdit.status).toContain('Draft rev 2');
        expect(afterEdit.status).toContain('Unpublished edits');
        expect(afterEdit.v1Text).toContain('Hero Showcase Starter');
        expect(afterEdit.v1Text).not.toContain('Hero Showcase Starter Pro');
        expect(afterEdit.publishBtnText).toContain('v1.0.1');

        // 8. Publish Official Update (v1.0.1) and verify both immutable versions in history
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-publish-official-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-version-1.0.1"]\') !== null',
          'Official v1.0.1 in Version History',
        );
        const afterV101 = await browser.evaluate(`(() => ({
          id: document.querySelector('[data-testid="template-detail-id"]')?.textContent?.trim() || '',
          status: document.querySelector('[data-testid="template-detail-status"]')?.textContent?.trim() || '',
          v101Text: document.querySelector('[data-testid="template-version-1.0.1"]')?.textContent?.trim() || '',
          v100Text: document.querySelector('[data-testid="template-version-1.0.0"]')?.textContent?.trim() || '',
        }))()`);
        expect(afterV101.id).toBe(initialDetail.id);
        expect(afterV101.status).toContain('Official v1.0.1');
        expect(afterV101.v101Text).toContain('Hero Showcase Starter Pro');
        expect(afterV101.v100Text).toContain('Hero Showcase Starter');

        // 9. Apply the saved Page template to Canvas and verify modal closes, notice confirms apply,
        // and Undo/Redo atomically toggles the newly created page!
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-apply-btn"]\') !== null',
          'Apply Template button visible in Admin Library',
        );
        await browser.evaluate(
          'document.querySelector(\'[data-testid="template-apply-btn"]\').click()',
        );
        await waitForApp(
          browser,
          'document.querySelector(\'[data-testid="template-studio-modal"]\') === null && document.querySelector(\'.toast\')?.textContent?.includes("Applied")',
          'template applied to Canvas and modal closed',
        );

        // Open Pages rack to verify 2 pages exist after apply
        await browser.evaluate(`(() => {
          const toggle = document.querySelector('.pages-rack-header-toggle');
          if (toggle && toggle.getAttribute('aria-pressed') !== 'true') toggle.click();
        })()`);
        await waitForApp(
          browser,
          'document.querySelectorAll(\'.pages-rack-card\').length === 2',
          '2 pages present in Pages rack after applying page template',
        );

        // Trigger atomic Undo (Ctrl+Z) -> page count returns to 1 in a single step
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          'document.querySelectorAll(\'.pages-rack-card\').length === 1',
          '1 page restored after single-step Undo',
        );

        // Trigger atomic Redo (Ctrl+Shift+Z) -> page count returns to 2 in a single step
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          'document.querySelectorAll(\'.pages-rack-card\').length === 2',
          '2 pages restored after single-step Redo',
        );
      } finally {
        await browser.close();
        await appServer.close();
      }
    },
    90000,
  );
});
