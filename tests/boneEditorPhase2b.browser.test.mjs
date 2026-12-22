import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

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
        // Vite still booting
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

async function waitForApp(browser, expression, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  let lastNavigationError = null;
  while (Date.now() < deadline) {
    const remaining = Math.max(1, deadline - Date.now());
    try {
      await browser.evaluate(
        `new Promise((resolve,reject)=>{const deadline=Date.now()+${remaining};` +
          `const check=()=>{let passed=false;try{passed=Boolean(${expression});}catch(error){reject(error);return;}` +
          `if(passed)resolve(true);else if(Date.now()>=deadline)reject(new Error("Timed out waiting for "+${JSON.stringify(description)}));` +
          `else setTimeout(check,40);};check();})`,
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

describe('Phase 2B / 2B.1 — Visual Bone Editor, All 9 Canvas Tools & Component Animation Workspace (Chromium E2E)', () => {
  it(
    'exercises all 9 bone tools directly on Canvas without Inspector fallback, validates Undo/Redo & autosave reload persistence, and restores Design Mode cleanly',
    async () => {
      if (!chromium) {
        throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
      }
      if (typeof WebSocket === 'undefined') {
        throw new Error('Node WebSocket API is unavailable.');
      }

      const appServer = await startViteApp();
      let browser;
      try {
        browser = await launchChromiumSession(appServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-phase2b1-canvas-',
          matchUrlPrefix: appServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]') && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]') && document.querySelector('svg.artboard [data-node-id]')`,
          'Folio Studio initial shell, Tool Rail, Rig button, and Canvas artwork',
        );

        await browser.evaluate(`(() => {
          window.__folioPhase2bErrors = [];
          window.addEventListener('error', (e) => window.__folioPhase2bErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioPhase2bErrors.push(String(e.reason || e)));
        })()`);

        // 1. Verify initial Design Mode state & find a clean, visible Canvas object for direct Bind/Unbind
        const initialDesignState = await browser.evaluate(`(() => {
          const rail = document.querySelector('[data-testid="studio-tool-rail"]');
          const svg = document.querySelector('svg.artboard');
          const svgRect = svg.getBoundingClientRect();
          const nodes = Array.from(svg.querySelectorAll('[data-node-id]'));
          // Pick the last (topmost painted) reasonably sized visible artwork element inside the viewport
          let picked = null;
          for (let i = nodes.length - 1; i >= 0; i -= 1) {
            const el = nodes[i];
            const r = el.getBoundingClientRect();
            if (r.width >= 20 && r.height >= 20 && r.width < svgRect.width * 0.7 && r.left >= svgRect.left && r.top >= svgRect.top) {
              picked = {
                id: el.getAttribute('data-node-id'),
                cx: r.left + r.width / 2,
                cy: r.top + r.height / 2,
                x: r.x,
                y: r.y,
                w: r.width,
                h: r.height,
              };
              break;
            }
          }
          return {
            toolMode: rail?.getAttribute('data-tool-mode'),
            hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
            hasSwatchDock: Boolean(document.querySelector('[data-testid="tool-rail-swatch-dock"]')),
            hasBoneOverlay: Boolean(document.querySelector('[data-testid="canvas-bone-rig-overlay"]')),
            picked,
          };
        })()`);

        expect(initialDesignState.toolMode).toBe('design');
        expect(initialDesignState.hasRectTool).toBe(true);
        expect(initialDesignState.hasSwatchDock).toBe(true);
        expect(initialDesignState.hasBoneOverlay).toBe(false);
        expect(initialDesignState.picked?.id).toBeTruthy();

        // 2. Toggle Page Rig Mode -> Tool Rack switches automatically to Animation Mode
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'animation' && document.querySelector('[data-testid="bone-hierarchy-panel"]')`,
          'Animation Tool Rack & Bone Hierarchy panel',
        );

        const animRackState = await browser.evaluate(`(() => {
          const rail = document.querySelector('[data-testid="studio-tool-rail"]');
          const requiredTools = [
            'bone-select', 'bone-create', 'bone-edit', 'bone-joint',
            'bone-reparent', 'bone-bind', 'bone-unbind', 'bone-pose',
            'bone-anchor', 'hand',
          ];
          return {
            toolMode: rail?.getAttribute('data-tool-mode'),
            presentTools: requiredTools.filter((id) => Boolean(document.querySelector('[data-testid="tool-rack-btn-' + id + '"]'))),
            hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
            hasTemplates: Boolean(document.querySelector('[data-testid="tool-rack-btn-templates"]')),
            hasSwatchDock: Boolean(document.querySelector('[data-testid="tool-rail-swatch-dock"]')),
          };
        })()`);

        expect(animRackState.toolMode).toBe('animation');
        expect(animRackState.presentTools).toHaveLength(10);
        expect(animRackState.hasRectTool).toBe(false);
        expect(animRackState.hasTemplates).toBe(false);
        expect(animRackState.hasSwatchDock).toBe(false);

        // 3. TOOL 1 — BONE CREATE (B): Drag 3 bones directly on Canvas (Root -> Child 1, and Root -> Child 2)
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-tool-options-bar"]')`,
          'Contextual Rig tool options bar',
        );

        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          const dragOnCanvas = (x1, y1, x2, y2, pid) => {
            svg.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 1, clientX: x1, clientY: y1,
            }));
            svg.dispatchEvent(new PointerEvent('pointermove', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 1, clientX: x2, clientY: y2,
            }));
            svg.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 0, clientX: x2, clientY: y2,
            }));
          };
          const baseX = box.left + box.width * 0.25;
          const baseY = box.top + box.height * 0.35;
          // Bone 1 (Root)
          dragOnCanvas(baseX, baseY, baseX + 95, baseY, 10);
        })()`);

        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 1 && document.querySelector('[data-testid="bone-inspector-section"]')`,
          'Root bone authored via Canvas drag',
        );

        // Drag Child 1 from Root tail, then re-select Root via Bone Select and drag Child 2 downward so we can test Reparent cleanly!
        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          const baseX = box.left + box.width * 0.25;
          const baseY = box.top + box.height * 0.35;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 11, button: 0, buttons: 1, clientX: baseX + 95, clientY: baseY,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 11, button: 0, buttons: 1, clientX: baseX + 185, clientY: baseY,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 11, button: 0, buttons: 0, clientX: baseX + 185, clientY: baseY,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 2`,
          'Child 1 bone authored via Canvas drag',
        );

        const twoBoneIds = await browser.evaluate(`(() =>
          Array.from(document.querySelectorAll('[data-testid^="bone-shape-"]'))
            .map((el) => el.getAttribute('data-bone-id'))
        )()`);
        const [rootBoneId, child1BoneId] = twoBoneIds;

        // 4. TOOL 2 — BONE SELECT (V): Click Root bone & Root Anchor directly on Canvas, then Child 1
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-select"]').click()`);
        const selectCheck = await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const clickEl = (el, pid) => {
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            el.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 1, clientX: cx, clientY: cy,
            }));
            el.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 0, clientX: cx, clientY: cy,
            }));
          };

          const rootShape = document.querySelector('[data-testid="bone-shape-${rootBoneId}"]');
          clickEl(rootShape, 20);
          await raf();
          const nameAfterRootClick = document.querySelector('[data-testid="bone-inspector-name"]')?.value;

          const childShape = document.querySelector('[data-testid="bone-shape-${child1BoneId}"]');
          clickEl(childShape, 21);
          await raf();
          const nameAfterChildClick = document.querySelector('[data-testid="bone-inspector-name"]')?.value;

          // Clicking the Root Anchor diamond with Bone Select selects the Root bone (not deselect!)
          const anchorEl = document.querySelector('[data-testid^="rig-root-anchor-"]');
          clickEl(anchorEl, 22);
          await raf();
          const nameAfterAnchorClick = document.querySelector('[data-testid="bone-inspector-name"]')?.value;

          return { nameAfterRootClick, nameAfterChildClick, nameAfterAnchorClick };
        })()`);

        expect(selectCheck.nameAfterRootClick).toBe('Root Bone');
        expect(selectCheck.nameAfterChildClick).not.toBe('Root Bone');
        expect(selectCheck.nameAfterAnchorClick).toBe('Root Bone');

        // Draw Child 2 branched directly off Root (which is now selected) so Child 1 & Child 2 are siblings
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          const baseX = box.left + box.width * 0.25;
          const baseY = box.top + box.height * 0.35;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 12, button: 0, buttons: 1, clientX: baseX + 95, clientY: baseY + 12,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 12, button: 0, buttons: 1, clientX: baseX + 125, clientY: baseY + 95,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 12, button: 0, buttons: 0, clientX: baseX + 125, clientY: baseY + 95,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 3`,
          'Third bone (Child 2) authored via Canvas drag',
        );

        const allThreeIds = await browser.evaluate(`(() =>
          Array.from(document.querySelectorAll('[data-testid^="bone-shape-"]'))
            .map((el) => el.getAttribute('data-bone-id'))
        )()`);
        const child2BoneId = allThreeIds.find((id) => id !== rootBoneId && id !== child1BoneId);
        expect(child2BoneId).toBeTruthy();

        // 5. TOOL 3 — BONE EDIT (E): Drag tail handle to resize length AND head handle to reposition directly on Canvas
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-edit"]').click()`);
        const editResult = await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const svg = document.querySelector('svg.artboard');
          const lenBefore = Number(document.querySelector('[data-testid="bone-rest-length"]')?.value || 0);
          const xBefore = Number(document.querySelector('[data-testid="bone-rest-x"]')?.value || 0);
          const yBefore = Number(document.querySelector('[data-testid="bone-rest-y"]')?.value || 0);

          // Drag tail handle +45px in X and +15px in Y
          const tailEl = document.querySelector('[data-testid="bone-tail-${child2BoneId}"]');
          const tailRect = tailEl.getBoundingClientRect();
          const tx = tailRect.left + tailRect.width / 2;
          const ty = tailRect.top + tailRect.height / 2;
          tailEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 30, button: 0, buttons: 1, clientX: tx, clientY: ty,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 30, button: 0, buttons: 1, clientX: tx + 45, clientY: ty + 15,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 30, button: 0, buttons: 0, clientX: tx + 45, clientY: ty + 15,
          }));
          await raf();
          const lenAfter = Number(document.querySelector('[data-testid="bone-rest-length"]')?.value || 0);

          // Drag head handle +22px in X and +18px in Y
          const headEl = document.querySelector('[data-testid="bone-head-${child2BoneId}"]');
          const headRect = headEl.getBoundingClientRect();
          const hx = headRect.left + headRect.width / 2;
          const hy = headRect.top + headRect.height / 2;
          headEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 31, button: 0, buttons: 1, clientX: hx, clientY: hy,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 31, button: 0, buttons: 1, clientX: hx + 22, clientY: hy + 18,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 31, button: 0, buttons: 0, clientX: hx + 22, clientY: hy + 18,
          }));
          await raf();
          const xAfter = Number(document.querySelector('[data-testid="bone-rest-x"]')?.value || 0);
          const yAfter = Number(document.querySelector('[data-testid="bone-rest-y"]')?.value || 0);

          return { lenBefore, lenAfter, xBefore, yBefore, xAfter, yAfter };
        })()`);

        expect(Math.abs(editResult.lenAfter - editResult.lenBefore)).toBeGreaterThan(5);
        expect(Math.hypot(editResult.xAfter - editResult.xBefore, editResult.yAfter - editResult.yBefore)).toBeGreaterThan(5);

        // 6. TOOL 4 — JOINT (J): Click bone directly on Canvas to cycle Joint Type (hinge -> slider -> free -> fixed -> hinge)
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-joint"]').click()`);
        const jointCycleResults = await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const sequence = [];
          const shape = document.querySelector('[data-testid="bone-shape-${child2BoneId}"]');
          const clickJoint = (pid) => {
            const r = shape.getBoundingClientRect();
            shape.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 1,
              clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            }));
            shape.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 0,
              clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            }));
          };
          for (let i = 0; i < 4; i += 1) {
            clickJoint(40 + i);
            await raf();
            sequence.push(document.querySelector('[data-testid="bone-inspector-joint-type"]')?.value);
          }
          return sequence;
        })()`);
        expect(jointCycleResults).toEqual(['slider', 'free', 'fixed', 'hinge']);

        // 7. TOOL 5 — REPARENT (R): 2-click reparent Child 2 under Child 1 directly on Canvas AND verify world Rest Pose is preserved!
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-reparent"]').click()`);
        const reparentCheck = await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const getWorldEndpoints = (boneId) => {
            const group = document.querySelector('[data-bone-group="' + boneId + '"]');
            const spine = group?.querySelector('.canvas-bone-spine');
            return spine
              ? {
                  x1: Number(spine.getAttribute('x1')),
                  y1: Number(spine.getAttribute('y1')),
                  x2: Number(spine.getAttribute('x2')),
                  y2: Number(spine.getAttribute('y2')),
                }
              : null;
          };
          const clickBone = (boneId, pid) => {
            const el = document.querySelector('[data-testid="bone-shape-' + boneId + '"]');
            const r = el.getBoundingClientRect();
            el.dispatchEvent(new PointerEvent('pointerdown', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 1,
              clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            }));
            el.dispatchEvent(new PointerEvent('pointerup', {
              bubbles: true, cancelable: true, pointerId: pid, button: 0, buttons: 0,
              clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
            }));
          };

          const before = getWorldEndpoints('${child2BoneId}');
          // Click 1: select reparent source (Child 2)
          clickBone('${child2BoneId}', 50);
          await raf();
          // Click 2: select target parent (Child 1)
          clickBone('${child1BoneId}', 51);
          await raf();
          const after = getWorldEndpoints('${child2BoneId}');
          const parentValue = document.querySelector('[data-testid="bone-inspector-parent"]')?.value;
          return { before, after, parentValue };
        })()`);

        expect(reparentCheck.parentValue).toBe(child1BoneId);
        expect(reparentCheck.after.x1).toBeCloseTo(reparentCheck.before.x1, 0);
        expect(reparentCheck.after.y1).toBeCloseTo(reparentCheck.before.y1, 0);
        expect(reparentCheck.after.x2).toBeCloseTo(reparentCheck.before.x2, 0);
        expect(reparentCheck.after.y2).toBeCloseTo(reparentCheck.before.y2, 0);

        // 8. TOOL 6 — ANCHOR (A): Drag root anchor on Canvas to move it, then click without dragging to toggle Pinned!
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-anchor"]').click()`);
        const anchorCheck = await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const svg = document.querySelector('svg.artboard');
          const anchor = document.querySelector('[data-testid^="rig-root-anchor-"]');
          const beforeTransform = anchor.getAttribute('transform');
          const pinnedBefore = anchor.classList.contains('is-pinned');
          const r = anchor.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;

          // Drag anchor +30px X, +20px Y
          anchor.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 60, button: 0, buttons: 1, clientX: cx, clientY: cy,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 60, button: 0, buttons: 1, clientX: cx + 30, clientY: cy + 20,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 60, button: 0, buttons: 0, clientX: cx + 30, clientY: cy + 20,
          }));
          await raf();
          const afterDragTransform = anchor.getAttribute('transform');

          // Click anchor without dragging -> toggles pinned
          const r2 = anchor.getBoundingClientRect();
          const cx2 = r2.left + r2.width / 2;
          const cy2 = r2.top + r2.height / 2;
          anchor.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 61, button: 0, buttons: 1, clientX: cx2, clientY: cy2,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 61, button: 0, buttons: 0, clientX: cx2, clientY: cy2,
          }));
          await raf();
          const pinnedAfter = anchor.classList.contains('is-pinned');

          return { beforeTransform, afterDragTransform, pinnedBefore, pinnedAfter };
        })()`);

        expect(anchorCheck.afterDragTransform).not.toBe(anchorCheck.beforeTransform);
        expect(anchorCheck.pinnedAfter).toBe(!anchorCheck.pinnedBefore);

        // 9. TOOL 7 — BIND (G): Click a Canvas artwork object DIRECTLY on Canvas (ZERO Inspector fallback!)
        // First ensure Child 2 (hinge) is selected so Pose rotates it directly
        await browser.evaluate(`document.querySelector('[data-testid="bone-tree-row-${child2BoneId}"]').click()`);
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-bind"]').click()`);
        await browser.evaluate(`(() => {
          const nodeEl = document.querySelector('svg.artboard [data-node-id="${initialDesignState.picked.id}"]');
          const box = nodeEl.getBoundingClientRect();
          const cx = box.left + box.width / 2;
          const cy = box.top + box.height / 2;
          nodeEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 70, button: 0, buttons: 1, clientX: cx, clientY: cy,
          }));
          nodeEl.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 70, button: 0, buttons: 0, clientX: cx, clientY: cy,
          }));
        })()`);

        // Strictly assert Canvas Bind succeeded WITHOUT any Inspector fallback!
        await waitForApp(
          browser,
          `document.querySelector('[data-testid^="bone-binding-row-"]') && document.querySelector('.canvas-bone-binding-tether')`,
          'Bound object row and Canvas tether strictly from direct Canvas Bind click',
        );

        const boundNodeId = await browser.evaluate(`(() => {
          const row = document.querySelector('[data-testid^="bone-binding-row-"]');
          return row ? row.getAttribute('data-testid').replace('bone-binding-row-', '') : null;
        })()`);
        expect(boundNodeId).toBeTruthy();

        const restBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return {
            x: r.x,
            y: r.y,
            w: r.width,
            h: r.height,
            status: document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim(),
          };
        })()`);
        expect(restBox.status).toBe('Rest Pose');

        // 10. TOOL 8 — POSE (P): Drag bone rotate handle DIRECTLY on Canvas -> bound object moves live!
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-pose"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="bone-rotate-${child2BoneId}"]')`,
          'Bone rotate handle visible in Pose tool',
        );

        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const rotHandle = document.querySelector('[data-testid="bone-rotate-${child2BoneId}"]');
          const hr = rotHandle.getBoundingClientRect();
          const hx = hr.left + hr.width / 2;
          const hy = hr.top + hr.height / 2;
          rotHandle.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 80, button: 0, buttons: 1, clientX: hx, clientY: hy,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 80, button: 0, buttons: 1, clientX: hx + 90, clientY: hy - 90,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 80, button: 0, buttons: 0, clientX: hx + 90, clientY: hy - 90,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Live Preview pose status from direct Canvas Pose drag',
        );

        const posedBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);
        const movedDelta =
          Math.abs(posedBox.x - restBox.x) +
          Math.abs(posedBox.y - restBox.y) +
          Math.abs(posedBox.w - restBox.w) +
          Math.abs(posedBox.h - restBox.h);
        expect(movedDelta).toBeGreaterThan(2);

        // Reset Pose -> verify deterministic return to exact Rest Pose (uncorrupted design geometry)
        await browser.evaluate(`document.querySelector('[data-testid="rig-reset-pose-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Rest Pose'`,
          'Reset back to Rest Pose',
        );
        const afterResetBox = await browser.evaluate(`(() => {
          const el = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);
        expect(afterResetBox.x).toBeCloseTo(restBox.x, 1);
        expect(afterResetBox.y).toBeCloseTo(restBox.y, 1);
        expect(afterResetBox.w).toBeCloseTo(restBox.w, 1);
        expect(afterResetBox.h).toBeCloseTo(restBox.h, 1);

        // 11. TOOL 9 — UNBIND (U): Click bound object DIRECTLY on Canvas -> removes binding strictly via Canvas!
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-unbind"]').click()`);
        await browser.evaluate(`(() => {
          const nodeEl = document.querySelector('svg.artboard [data-node-id="${boundNodeId}"]');
          const box = nodeEl.getBoundingClientRect();
          const cx = box.left + box.width / 2;
          const cy = box.top + box.height / 2;
          nodeEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 90, button: 0, buttons: 1, clientX: cx, clientY: cy,
          }));
          nodeEl.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 90, button: 0, buttons: 0, clientX: cx, clientY: cy,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-binding-row-"]').length === 0`,
          'Binding removed strictly via direct Canvas Unbind click',
        );

        // 12. Undo / Redo via real keyboard shortcuts (Ctrl+Z restores binding, Ctrl+Y removes, Ctrl+Z restores for reload test)
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-binding-row-"]').length === 1`,
          'Undo restored Canvas bone binding',
        );

        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-binding-row-"]').length === 0`,
          'Redo re-applied Canvas bone unbind',
        );

        // Undo once more so the persisted project has the 3-bone reparented rig + 1 binding
        await browser.evaluate(`(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
        })()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-binding-row-"]').length === 1`,
          'Binding active prior to autosave reload',
        );

        // Wait for IndexedDB autosave status to settle ("Saved" / "ALL CHANGES SAVED"), then reload page!
        await delay(900);
        await browser.evaluate(`window.location.reload()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]') && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]')`,
          'Folio Studio reloaded after autosave',
        );

        // Re-enter Page Rig Mode and verify Rig + 3 bones + binding persisted cleanly across reload!
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 3 && document.querySelectorAll('[data-testid^="bone-binding-row-"]').length === 1`,
          'Persisted 3-bone Rig and binding restored after browser reload',
        );

        // 13. Exit Rig Mode -> Design Mode Tool Rack restores cleanly & Bone Overlay hides
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'design'`,
          'Design Mode restored after exiting Rig Mode',
        );

        const restoredDesignState = await browser.evaluate(`(() => ({
          toolMode: document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode'),
          hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
          hasSwatchDock: Boolean(document.querySelector('[data-testid="tool-rail-swatch-dock"]')),
          hasBoneOverlay: Boolean(document.querySelector('[data-testid="canvas-bone-rig-overlay"]')),
          errors: window.__folioPhase2bErrors || [],
        }))()`);

        expect(restoredDesignState.toolMode).toBe('design');
        expect(restoredDesignState.hasRectTool).toBe(true);
        expect(restoredDesignState.hasSwatchDock).toBe(true);
        expect(restoredDesignState.hasBoneOverlay).toBe(false);
        expect(restoredDesignState.errors).toEqual([]);
      } finally {
        if (browser) await browser.close();
        await appServer.close();
      }
    },
    120000,
  );

  it(
    'runs Component Master Animation Workspace E2E: switches Tool Rack & Inspector, authors & binds Component Rig via Canvas, previews live pose, restores Design Mode, and isolates Page vs Component scope',
    async () => {
      if (!chromium) {
        throw new Error('Chromium binary not found; set CHROMIUM_BIN or install Chromium.');
      }
      if (typeof WebSocket === 'undefined') {
        throw new Error('Node WebSocket API is unavailable.');
      }

      const appServer = await startViteApp();
      let browser;
      try {
        browser = await launchChromiumSession(appServer.url, {
          chromiumBin: chromium,
          profilePrefix: 'folio-bone-phase2b1-component-',
          matchUrlPrefix: appServer.url,
          waitForComplete: true,
          commandTimeoutMs: 25000,
          initialViewport: { width: 1440, height: 900 },
        });

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]') && document.querySelector('[data-testid="animation-workspace-header-toggle"]') && document.querySelector('[data-testid="main-canvas-rig-mode-btn"]')`,
          'Folio Studio initial shell for Component Animation Workspace test',
        );

        await browser.evaluate(`(() => {
          window.__folioCompRigErrors = [];
          window.addEventListener('error', (e) => window.__folioCompRigErrors.push(String(e.message || e.error || e)));
          window.addEventListener('unhandledrejection', (e) => window.__folioCompRigErrors.push(String(e.reason || e)));
        })()`);

        // 1. Author 1 Main Page Rig first so we can prove strict Page vs Component scope isolation!
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'animation' && document.querySelector('[data-testid="bone-hierarchy-panel"]')`,
          'Main Page Rig Mode and Bone Hierarchy ready',
        );
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-tool-options-bar"]') && document.querySelector('svg.artboard')?.getAttribute('data-tool') === 'bone-create'`,
          'Main Page Bone Create tool selected',
        );
        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const box = svg.getBoundingClientRect();
          const x1 = box.left + box.width * 0.3;
          const y1 = box.top + box.height * 0.4;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: x1, clientY: y1,
          }));
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX: x1 + 80, clientY: y1,
          }));
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 0, clientX: x1 + 80, clientY: y1,
          }));
        })()`);
        try {
          await waitForApp(
            browser,
            `document.querySelectorAll('[data-testid^="bone-shape-"]').length === 1`,
            'Main Page Rig created for isolation check',
          );
        } catch (error) {
          const diagnostics = await browser.evaluate(`(() => {
            const svgs = Array.from(document.querySelectorAll('svg.artboard'));
            return {
              errors: window.__folioCompRigErrors || [],
              svgCount: svgs.length,
              svgs: svgs.map((svg) => {
                const rect = svg.getBoundingClientRect();
                return {
                  tool: svg.getAttribute('data-tool'),
                  toolReady: svg.getAttribute('data-tool-ready'),
                  prototypeMode: svg.getAttribute('data-prototype-mode'),
                  pointerCaptured: svg.getAttribute('data-pointer-captured'),
                  toolSession: svg.getAttribute('data-tool-session-kind'),
                  workspace: svg.getAttribute('data-workspace'),
                  boneShapes: svg.querySelectorAll('[data-testid^="bone-shape-"]').length,
                  rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
                };
              }),
              totalBoneShapes: document.querySelectorAll('[data-testid^="bone-shape-"]').length,
              hasRigOptions: Boolean(document.querySelector('[data-testid="rig-tool-options-bar"]')),
              notices: Array.from(document.querySelectorAll('[role="alert"], [role="status"]'))
                .map((element) => element.textContent?.trim()).filter(Boolean),
            };
          })()`);
          throw new Error(`${String(error)}; browser diagnostics=${JSON.stringify(diagnostics)}`);
        }
        // Exit Page Rig Mode back to Design Mode
        await browser.evaluate(`document.querySelector('[data-testid="main-canvas-rig-mode-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'design'`,
          'Back in Main Design Mode',
        );

        // 2. Open Animation Workspace -> Create New Component Master -> Switch to Component Design -> Draw a Rectangle
        await browser.evaluate(`document.querySelector('[data-testid="animation-workspace-header-toggle"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-create-component-btn"]')`,
          'Animation Workspace empty state Create Component button',
        );
        await browser.evaluate(`document.querySelector('[data-testid="animation-create-component-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-workspace-active"]') && document.querySelector('[data-testid="switch-to-component-design-btn"]')`,
          'New Component Master active in Animation Workspace',
        );

        // Verify Component Animation Workspace starts with 0 bones (Page Rig did NOT bleed in!)
        const isolationBeforeAuthor = await browser.evaluate(`(() => {
          const stageEl = document.querySelector('[data-testid="animation-workspace-stage"]');
          const timelineEl = document.querySelector('[data-testid="animation-workspace-timeline"]');
          const stageH = stageEl?.getBoundingClientRect().height || 0;
          const timelineH = timelineEl?.getBoundingClientRect().height || 0;
          return {
            toolMode: document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode'),
            componentBonesCount: stageEl ? stageEl.querySelectorAll('[data-testid^="bone-shape-"]').length : -1,
            timelineRatioAttr: document.querySelector('[data-testid="animation-workspace-active"]')?.getAttribute('data-timeline-ratio'),
            stageRatio: stageH / Math.max(1, stageH + timelineH),
          };
        })()`);

        expect(isolationBeforeAuthor.toolMode).toBe('animation');
        expect(isolationBeforeAuthor.componentBonesCount).toBe(0);
        expect(isolationBeforeAuthor.timelineRatioAttr).toBe('0.10');
        expect(isolationBeforeAuthor.stageRatio).toBeGreaterThan(0.8);

        // Switch to Component Design Mode -> verify Design Tool Rack restores -> draw a rectangle on Component Canvas
        await browser.evaluate(`document.querySelector('[data-testid="switch-to-component-design-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'design' && document.querySelector('[data-testid="component-switch-animation-btn"]') && document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')`,
          'Component Design Canvas and Design Tool Rack',
        );

        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-draw-rect"]').click()`);
        await waitForApp(
          browser,
          `Boolean(document.querySelector('[data-testid="tool-rack-item-draw-rect"]'))`,
          'Shapes tool flyout menu open',
        );
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-item-draw-rect"]').click()`);
        await waitForApp(
          browser,
          `(() => {
            const btn = document.querySelector('[data-testid="tool-rack-btn-draw-rect"]');
            const svg = document.querySelector('.component-canvas-window svg.artboard');
            const r = svg?.getBoundingClientRect();
            return Boolean(btn?.classList.contains('active') && r && r.width > 40 && r.height > 40);
          })()`,
          'Rectangle tool active and Component Canvas SVG measured',
        );
        await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const svg = document.querySelector('.component-canvas-window svg.artboard');
          const box = svg.getBoundingClientRect();
          const x1 = box.left + box.width * 0.25;
          const y1 = box.top + box.height * 0.25;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 101, button: 0, buttons: 1, clientX: x1, clientY: y1,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 101, button: 0, buttons: 1, clientX: x1 + 110, clientY: y1 + 65,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 101, button: 0, buttons: 0, clientX: x1 + 110, clientY: y1 + 65,
          }));
        })()`);

        await waitForApp(
          browser,
          `Boolean(document.querySelector('.component-canvas-window svg.artboard [data-node-id]'))`,
          'Drawn rectangle inside Component Master Design Canvas',
        );

        // 3. Switch Component Master to Animation Workspace -> Tool Rack switches to Animation Mode
        await browser.evaluate(`document.querySelector('[data-testid="component-switch-animation-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-workspace-active"]') && document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'animation' && document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id]')`,
          'Component Animation Workspace with drawn rectangle and Animation Tool Rack',
        );

        // 4. Author Component Rig directly on Component Animation Canvas using Bone Create (B)
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-create"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="tool-rack-btn-bone-create"]')?.getAttribute('aria-pressed') === 'true'`,
          'Bone Create tool active in Component Animation Workspace',
        );
        await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const svg = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard');
          const box = svg.getBoundingClientRect();
          const x1 = box.left + box.width * 0.28;
          const y1 = box.top + box.height * 0.45;
          svg.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 110, button: 0, buttons: 1, clientX: x1, clientY: y1,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 110, button: 0, buttons: 1, clientX: x1 + 95, clientY: y1,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 110, button: 0, buttons: 0, clientX: x1 + 95, clientY: y1,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"]') && document.querySelector('[data-testid="bone-inspector-section"]')`,
          'Component Rig bone authored and Bone Inspector active',
        );

        const compBoneId = await browser.evaluate(
          `document.querySelector('[data-testid="animation-workspace-stage"] [data-testid^="bone-shape-"]')?.getAttribute('data-bone-id')`,
        );
        expect(compBoneId).toBeTruthy();

        // 4b. Edit Component Rig directly via Canvas Bone Edit (E) tail drag
        const compLenBefore = await browser.evaluate(
          `Number(document.querySelector('[data-testid="bone-rest-length"]')?.value || 0)`,
        );
        expect(compLenBefore).toBeGreaterThan(10);
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-edit"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="tool-rack-btn-bone-edit"]')?.getAttribute('aria-pressed') === 'true' && Boolean(document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-tail-${compBoneId}"]'))`,
          'Bone Edit tool active and component bone tail handle visible',
        );
        await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const svg = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard');
          const tail = document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-tail-${compBoneId}"]');
          const tr = tail.getBoundingClientRect();
          const tx = tr.left + tr.width / 2;
          const ty = tr.top + tr.height / 2;
          tail.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 115, button: 0, buttons: 1, clientX: tx, clientY: ty,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 115, button: 0, buttons: 1, clientX: tx + 35, clientY: ty,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 115, button: 0, buttons: 0, clientX: tx + 35, clientY: ty,
          }));
        })()`);
        await waitForApp(
          browser,
          `Number(document.querySelector('[data-testid="bone-rest-length"]')?.value || 0) > ${compLenBefore} + 5`,
          'Component Rig bone length updated via direct Canvas Bone Edit drag',
        );

        // 5. Bind Component rectangle directly via Canvas Bind (G) tool (ZERO fallback!)
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-bind"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="tool-rack-btn-bone-bind"]')?.getAttribute('aria-pressed') === 'true'`,
          'Bone Bind tool active in Component Animation Workspace',
        );
        await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const nodeEl = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id]');
          const box = nodeEl.getBoundingClientRect();
          const cx = box.left + box.width / 2;
          const cy = box.top + box.height / 2;
          nodeEl.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 120, button: 0, buttons: 1, clientX: cx, clientY: cy,
          }));
          await raf();
          nodeEl.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 120, button: 0, buttons: 0, clientX: cx, clientY: cy,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelector('[data-testid^="bone-binding-row-"]') && document.querySelector('[data-testid="animation-workspace-stage"] .canvas-bone-binding-tether')`,
          'Component artwork bound directly via Canvas Bind click',
        );

        const compNodeId = await browser.evaluate(
          `document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id]')?.getAttribute('data-node-id')`,
        );
        const compRestBox = await browser.evaluate(`(() => {
          const r = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id="${compNodeId}"]').getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);

        // 6. Preview live pose directly via Canvas Pose (P) drag -> verify Component artwork moves -> Reset Pose!
        await browser.evaluate(`document.querySelector('[data-testid="tool-rack-btn-bone-pose"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="tool-rack-btn-bone-pose"]')?.getAttribute('aria-pressed') === 'true' && Boolean(document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-rotate-${compBoneId}"]'))`,
          'Component bone rotate handle visible in Pose tool',
        );

        await browser.evaluate(`(async () => {
          const raf = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const svg = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard');
          const rotHandle = document.querySelector('[data-testid="animation-workspace-stage"] [data-testid="bone-rotate-${compBoneId}"]');
          const hr = rotHandle.getBoundingClientRect();
          const hx = hr.left + hr.width / 2;
          const hy = hr.top + hr.height / 2;
          rotHandle.dispatchEvent(new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 130, button: 0, buttons: 1, clientX: hx, clientY: hy,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointermove', {
            bubbles: true, cancelable: true, pointerId: 130, button: 0, buttons: 1, clientX: hx - 20, clientY: hy + 80,
          }));
          await raf();
          svg.dispatchEvent(new PointerEvent('pointerup', {
            bubbles: true, cancelable: true, pointerId: 130, button: 0, buttons: 0, clientX: hx - 20, clientY: hy + 80,
          }));
        })()`);

        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Live Preview'`,
          'Component Rig Live Preview status active',
        );

        const compPosedBox = await browser.evaluate(`(() => {
          const r = document.querySelector('[data-testid="animation-workspace-stage"] svg.artboard [data-node-id="${compNodeId}"]').getBoundingClientRect();
          return { x: r.x, y: r.y, w: r.width, h: r.height };
        })()`);
        const compMovedDelta =
          Math.abs(compPosedBox.x - compRestBox.x) +
          Math.abs(compPosedBox.y - compRestBox.y) +
          Math.abs(compPosedBox.w - compRestBox.w) +
          Math.abs(compPosedBox.h - compRestBox.h);
        expect(compMovedDelta).toBeGreaterThan(2);

        await browser.evaluate(`document.querySelector('[data-testid="rig-reset-pose-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="rig-pose-status"]')?.textContent?.trim() === 'Rest Pose'`,
          'Component Rig reset to Rest Pose',
        );

        // 7. Return to Design Mode -> Design Tool Rack & context restore cleanly with zero bone overlay and zero errors!
        await browser.evaluate(`document.querySelector('[data-testid="switch-to-component-design-btn"]').click()`);
        await waitForApp(
          browser,
          `document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode') === 'design'`,
          'Design Tool Rack restored after leaving Component Animation Workspace',
        );

        const finalState = await browser.evaluate(`(() => ({
          toolMode: document.querySelector('[data-testid="studio-tool-rail"]')?.getAttribute('data-tool-mode'),
          hasRectTool: Boolean(document.querySelector('[data-testid="tool-rack-btn-draw-rect"]')),
          hasBoneOverlay: Boolean(document.querySelector('[data-testid="canvas-bone-rig-overlay"]')),
          errors: window.__folioCompRigErrors || [],
        }))()`);

        expect(finalState.toolMode).toBe('design');
        expect(finalState.hasRectTool).toBe(true);
        expect(finalState.hasBoneOverlay).toBe(false);
        expect(finalState.errors).toEqual([]);
      } finally {
        if (browser) await browser.close();
        await appServer.close();
      }
    },
    120000,
  );
});
