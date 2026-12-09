import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inflateSync } from 'node:zlib';
import { createServer as createViteServer } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
} from '../src/core/document/components';
import {
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import {
  applyCompositionScaleToNodes,
  computeNodeWorldMatrix,
  transformBoxToWorldAABB,
  applyMatrixToPoint,
} from '../src/core/transform';
import { createAnimationClip, evaluateDocumentClipsAtTime } from '../src/engines/animation';
import { buildLivePreviewHtml, compileFolioProject } from '../src/engines/codegen';
import { applyAutoLayoutToNodes } from '../src/engines/layout/autoLayout';
import {
  findChromium,
  getBrowserAvailability,
  launchChromiumHtml,
  launchChromiumSession,
} from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

/** Minimal zero-dependency 8-bit PNG decoder (RGB/RGBA, filter modes 0..4). */
function decodePng(buffer) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) {
    if (buffer[i] !== sig[i]) throw new Error('Invalid PNG signature');
  }
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (type === 'IHDR') {
      width = buffer.readUInt32BE(dataStart);
      height = buffer.readUInt32BE(dataStart + 4);
      bitDepth = buffer[dataStart + 8];
      colorType = buffer[dataStart + 9];
    } else if (type === 'IDAT') {
      idatChunks.push(buffer.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idatChunks));
  const pixels = new Uint8Array(width * height * 4);
  const prevRow = new Uint8Array(stride);
  const curRow = new Uint8Array(stride);
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
  };
  let rawOffset = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[rawOffset++];
    for (let x = 0; x < stride; x += 1) {
      const byte = raw[rawOffset++];
      const a = x >= bpp ? curRow[x - bpp] : 0;
      const b = prevRow[x];
      const c = x >= bpp ? prevRow[x - bpp] : 0;
      let val = byte;
      if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paeth(a, b, c)) & 0xff;
      curRow[x] = val;
    }
    for (let x = 0; x < width; x += 1) {
      const dst = (y * width + x) * 4;
      const src = x * bpp;
      pixels[dst] = curRow[src];
      pixels[dst + 1] = curRow[src + 1];
      pixels[dst + 2] = curRow[src + 2];
      pixels[dst + 3] = bpp === 4 ? curRow[src + 3] : 255;
    }
    prevRow.set(curRow);
  }
  return { width, height, pixels };
}

function samplePixel(img, x, y) {
  const px = Math.max(0, Math.min(img.width - 1, Math.round(x)));
  const py = Math.max(0, Math.min(img.height - 1, Math.round(y)));
  const idx = (py * img.width + px) * 4;
  return [img.pixels[idx], img.pixels[idx + 1], img.pixels[idx + 2], img.pixels[idx + 3]];
}

const isRed = (rgba) => rgba[0] > 190 && rgba[1] < 70 && rgba[2] < 70;
const isBlue = (rgba) => rgba[2] > 180 && rgba[0] < 90;
const isWhite = (rgba) => rgba[0] > 235 && rgba[1] > 235 && rgba[2] > 235;

async function capturePng(browser) {
  await browser.evalJs(`await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));`);
  const { data } = await browser.send('Page.captureScreenshot', { format: 'png' });
  return decodePng(Buffer.from(data, 'base64'));
}

async function sampleSceneAtTime(browser, nodeIds, timeMs) {
  return browser.evalJs(`
    const ids = ${JSON.stringify(nodeIds)};
    const targetMs = ${JSON.stringify(timeMs)};
    for (const anim of document.getAnimations()) {
      anim.pause();
      anim.currentTime = targetMs;
    }
    document.body.getBoundingClientRect();
    const canvas = document.querySelector('[data-folio-canvas], main[data-folio-page], main') || document.body;
    const cRect = canvas.getBoundingClientRect();
    const out = {};
    for (const id of ids) {
      const el = document.querySelector('[data-folio-id="' + CSS.escape(id) + '"]');
      if (!el) { out[id] = null; continue; }
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const m = new DOMMatrix(cs.transform === 'none' ? '' : cs.transform);
      out[id] = {
        x: r.left - cRect.left,
        y: r.top - cRect.top,
        width: r.width,
        height: r.height,
        centerX: r.left - cRect.left + r.width / 2,
        centerY: r.top - cRect.top + r.height / 2,
        scaleX: Math.hypot(m.a, m.b),
        scaleY: Math.hypot(m.c, m.d),
        rotDeg: (Math.atan2(m.b, m.a) * 180) / Math.PI,
        transformOrigin: cs.transformOrigin,
        overflow: cs.overflow,
      };
    }
    return { origin: { x: cRect.left, y: cRect.top }, nodes: out };
  `);
}

function buildStandaloneExportHtml(project) {
  const bundle = compileFolioProject(project);
  const tokensCss = bundle.files.find((f) => f.path === 'styles/tokens.css')?.content ?? '';
  const pageHtml = bundle.files.find((f) => f.path.endsWith('.html'));
  const pageCss = bundle.files.find(
    (f) => f.path.startsWith('styles/') && f.path !== 'styles/tokens.css' && f.path.endsWith('.css'),
  );
  if (!pageHtml || !pageCss) throw new Error('Expected compiled standalone HTML and CSS files');
  return pageHtml.content
    .replace(/<link[^>]*href="[^"]*tokens\.css"[^>]*>/i, `<style>${tokensCss}</style>`)
    .replace(/<link[^>]*rel="stylesheet"[^>]*>/i, `<style>${pageCss.content}</style>`);
}

describe('FOLIO V2.3 — Real Chromium Full Transform E2E (Composition Scale + Custom Pivot + Parent-Child Animation + Clipping + Export Parity + Slot Rule)', () => {
  it(
    'integrates 1:4 Composition Scale, custom pivot rotation animation, child visualOffset + child animation, strict frame clipping, and Live Preview <-> HTML/CSS export parity in real Chromium',
    async () => {
      expect(chromium).toBeTruthy();

      // Master component inside the 1:4 scaled frame
      const badgeDot = {
        ...createRectNode(0),
        id: 'v23-badge-rect',
        name: 'Badge Rect',
        x: 0,
        y: 0,
        width: 120,
        height: 80,
        style: { fill: '#10b981', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const badgeComp = buildComponentDefinitionFromNodes(
        [badgeDot],
        [badgeDot.id],
        'V23Badge',
        { id: 'comp-v23-e2e', now: '2026-01-01T00:00:00.000Z' },
      );
      if (!badgeComp) throw new Error('Failed to create badge component');

      // 1) Parent clipped Stack frame (800x400) scaled 1:4 -> 200x100 around customPivot (25%, 50%)
      const parentFrame = {
        ...createFrameNode(1),
        id: 'v23-parent',
        name: 'Scaled Clipped Parent',
        x: 200,
        y: 120,
        width: 800,
        height: 400,
        clipContent: true,
        customPivot: { x: 0.25, y: 0.5 },
        style: { fill: '#f1f5f9', stroke: 'none', strokeWidth: 0, radius: 0 },
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 40,
          padding: { top: 40, right: 40, bottom: 40, left: 40 },
        },
      };

      // Child A: solid blue flow child inside clipped bounds with a freeform visualOffset
      const childBlue = {
        ...createRectNode(2),
        id: 'v23-child-blue',
        name: 'Blue Child',
        parentId: parentFrame.id,
        x: 0,
        y: 0,
        width: 280,
        height: 280,
        visualOffset: { x: 20, y: 10 },
        style: { fill: '#0044ff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Child B: Component instance in flow
      const childComp = {
        ...createComponentInstance(badgeComp, 0, 0, 'v23-child-comp'),
        parentId: parentFrame.id,
        width: 120,
        height: 80,
      };

      // Child C: Text node inside scaled parent
      const childTitle = {
        ...createTextNode(3),
        id: 'v23-child-text',
        name: 'Scaled Label',
        parentId: parentFrame.id,
        x: 0,
        y: 0,
        width: 160,
        height: 40,
        text: 'V23',
        style: { ...createTextNode(3).style, fontSize: 32, fill: '#0f172a' },
      };

      // Child D: Absolute red overflow banner extending far outside parent's right edge (x: 200+600..200+1120)
      // Must be strictly clipped at parent's right boundary even while scaled 0.25x & rotated 45deg!
      const childOverflow = {
        ...createRectNode(4),
        id: 'v23-child-overflow',
        name: 'Overflow Red',
        parentId: parentFrame.id,
        x: 700,
        y: 220,
        width: 560,
        height: 160,
        layoutChild: { position: 'absolute', widthMode: 'fixed', heightMode: 'fixed' },
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Solve base Auto-Layout first, then apply exact 1:4 Composition Scale around top-left of parent
      const solvedBase = applyAutoLayoutToNodes([
        parentFrame,
        childBlue,
        childComp,
        childTitle,
        childOverflow,
      ]);
      const baseParent = solvedBase.find((n) => n.id === parentFrame.id);
      const [scaledParentRaw] = applyCompositionScaleToNodes(
        [baseParent],
        { x: baseParent.x, y: baseParent.y, width: baseParent.width, height: baseParent.height },
        {
          factorX: 0.25,
          factorY: 0.25,
          pivot: { x: baseParent.x + baseParent.width * 0.25, y: baseParent.y + baseParent.height * 0.5 },
        },
      );
      const scaledParent = { ...scaledParentRaw, customPivot: { x: 0.25, y: 0.5 } };
      const sceneNodes = solvedBase.map((n) => (n.id === scaledParent.id ? scaledParent : n));

      // 2) Add Priority 4 (Option A) Slot-Sizing verification container below the animated scene
      const slotStack = {
        ...createFrameNode(10),
        id: 'v23-slot-stack',
        name: 'Slot Stack',
        x: 40,
        y: 500,
        width: 720,
        height: 160,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 20,
          padding: { top: 10, right: 10, bottom: 10, left: 10 },
        },
      };
      const slotScaled = {
        ...createRectNode(11),
        id: 'v23-slot-scaled',
        name: 'Slot Scaled Child',
        parentId: slotStack.id,
        x: 0,
        y: 0,
        width: 400,
        height: 120,
        scaleX: 0.25,
        scaleY: 0.25,
        transformOrigin: 'top-left',
        style: { fill: '#22c55e', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const slotSibling = {
        ...createRectNode(12),
        id: 'v23-slot-sibling',
        name: 'Slot Sibling',
        parentId: slotStack.id,
        x: 0,
        y: 0,
        width: 100,
        height: 80,
        style: { fill: '#6366f1', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const solvedSlotNodes = applyAutoLayoutToNodes([slotStack, slotScaled, slotSibling]);

      const project = createInitialProject('V2.3 Full E2E');
      const page = getActivePage(project);
      page.document.width = 900;
      page.document.height = 700;
      page.document.background = '#ffffff';
      page.document.nodes = [...sceneNodes, ...solvedSlotNodes];
      project.components = [badgeComp];

      // 3) Parent rotates 0 -> 90deg around customPivot (25%, 50%) while maintaining 0.25x scale!
      //    Child Blue simultaneously scales 1 -> 1.2x (resulting in 0.25 * 1.1 = 0.275 world scale at t=500ms).
      let clip = createAnimationClip({
        id: 'clip-v23-e2e',
        pageId: page.id,
        name: 'V23 Pivot Rotate',
        durationMs: 1000,
        loop: false,
        autoplay: true,
      });
      clip = {
        ...clip,
        tracks: [
          {
            id: 'tr-parent-rot',
            targetNodeId: parentFrame.id,
            property: 'rotation',
            keyframes: [
              { id: 'kf-p0', timeMs: 0, value: 0, easing: 'linear' },
              { id: 'kf-p1', timeMs: 1000, value: 90, easing: 'linear' },
            ],
          },
          {
            id: 'tr-child-scale',
            targetNodeId: childBlue.id,
            property: 'scale',
            keyframes: [
              { id: 'kf-c0', timeMs: 0, value: 1, easing: 'linear' },
              { id: 'kf-c1', timeMs: 1000, value: 1.2, easing: 'linear' },
            ],
          },
        ],
      };
      project.animations = [clip];

      // Compute authoritative Canvas ground truth at t = 500ms
      const canvasEval500 = evaluateDocumentClipsAtTime(page.document, project.animations, 500);
      const byId500 = new Map(canvasEval500.nodes.map((n) => [n.id, n]));
      const evalParent500 = byId500.get(parentFrame.id);
      const parentMat500 = computeNodeWorldMatrix(evalParent500, byId500);
      const parentAabb500 = transformBoxToWorldAABB(evalParent500, parentMat500);

      // Compute exact world positions for pixel probes at t = 500ms (45deg around customPivot):
      // - Parent base box: X=200..1000, Y=120..520; Red overflow box: X=700..1260, Y=220..380
      // - Blue child center from authoritative world AABB -> must be BLUE
      // - Point (800, 280) -> inside parent (200..1000, 120..520) AND inside red overflow (700..1260, 220..380) -> must be RED
      // - Point (1040, 280) -> outside parent right edge (1000) AND inside red overflow (700..1260, 220..380) -> MUST BE WHITE (clipped!)
      const evalBlue500 = byId500.get(childBlue.id);
      const blueMat500 = computeNodeWorldMatrix(evalBlue500, byId500);
      const blueAabb500 = transformBoxToWorldAABB(evalBlue500, blueMat500);
      const blueCenterWorld = {
        x: blueAabb500.x + blueAabb500.width / 2,
        y: blueAabb500.y + blueAabb500.height / 2,
      };
      const redInsideWorld = applyMatrixToPoint(parentMat500, { x: 800, y: 280 });
      const redClippedOutsideWorld = applyMatrixToPoint(parentMat500, { x: 1040, y: 280 });

      // Also verify actual custom pivot point (200 + 800*0.25, 120 + 400*0.5) = (400, 320) stays pinned between t=0 and t=500ms
      const baseById = new Map(page.document.nodes.map((n) => [n.id, n]));
      const parentMat0 = computeNodeWorldMatrix(baseById.get(parentFrame.id), baseById);
      const pivotBaseX = parentFrame.x + parentFrame.width * 0.25;
      const pivotBaseY = parentFrame.y + parentFrame.height * 0.5;
      const pivotWorld0 = applyMatrixToPoint(parentMat0, { x: pivotBaseX, y: pivotBaseY });
      const pivotWorld500 = applyMatrixToPoint(parentMat500, { x: pivotBaseX, y: pivotBaseY });
      expect(pivotWorld500.x).toBeCloseTo(pivotWorld0.x, 1);
      expect(pivotWorld500.y).toBeCloseTo(pivotWorld0.y, 1);

      const trackedIds = [
        parentFrame.id,
        childBlue.id,
        childComp.id,
        slotScaled.id,
        slotSibling.id,
      ];

      const livePreviewHtml = buildLivePreviewHtml(project, {
        pageId: page.id,
        includeCustomScripts: false,
      });
      const exportHtml = buildStandaloneExportHtml(project);

      const runSurface = async (label, html) => {
        const browser = await launchChromiumHtml(html, {
          chromiumBin: chromium,
          profilePrefix: `folio-v23-e2e-${label}-`,
          initialViewport: { width: 900, height: 700 },
        });
        try {
          const sample0 = await sampleSceneAtTime(browser, trackedIds, 0);
          const sample500 = await sampleSceneAtTime(browser, trackedIds, 500);
          const img500 = await capturePng(browser);
          return {
            sample0,
            sample500,
            pxBlue: samplePixel(img500, sample500.origin.x + blueCenterWorld.x, sample500.origin.y + blueCenterWorld.y),
            pxRedIn: samplePixel(img500, sample500.origin.x + redInsideWorld.x, sample500.origin.y + redInsideWorld.y),
            pxRedOut: samplePixel(img500, sample500.origin.x + redClippedOutsideWorld.x, sample500.origin.y + redClippedOutsideWorld.y),
          };
        } finally {
          await browser.close();
        }
      };

      const [previewRes, exportRes] = await Promise.all([
        runSurface('live-preview', livePreviewHtml),
        runSurface('export-html', exportHtml),
      ]);

      for (const [surfaceName, res] of [
        ['LivePreview', previewRes],
        ['ExportHTML', exportRes],
      ]) {
        const p0 = res.sample0.nodes[parentFrame.id];
        const p500 = res.sample500.nodes[parentFrame.id];
        const cBlue500 = res.sample500.nodes[childBlue.id];
        const cComp500 = res.sample500.nodes[childComp.id];
        const sScaled = res.sample500.nodes[slotScaled.id];
        const sSibling = res.sample500.nodes[slotSibling.id];

        // 1. At t=0: 1:4 scale (200x100) and customPivot transformOrigin = 200px 200px (25% of 800, 50% of 400)
        expect(p0.width, `${surfaceName} t=0 scaled width`).toBeCloseTo(200, 0);
        expect(p0.height, `${surfaceName} t=0 scaled height`).toBeCloseTo(100, 0);
        expect(p0.transformOrigin, `${surfaceName} customPivot`).toBe('200px 200px');

        // 2. At t=500ms: parent keeps 0.25x scale while rotated 45deg around custom pivot!
        expect(p500.scaleX, `${surfaceName} parent scaleX preserved during animation`).toBeCloseTo(0.25, 2);
        expect(p500.scaleY, `${surfaceName} parent scaleY preserved during animation`).toBeCloseTo(0.25, 2);
        expect(p500.rotDeg, `${surfaceName} parent rotDeg at t=500ms`).toBeCloseTo(45, 1);
        expect(Math.abs(p500.width - parentAabb500.width), `${surfaceName} rotated AABB width vs Canvas`).toBeLessThan(2.5);
        expect(Math.abs(p500.height - parentAabb500.height), `${surfaceName} rotated AABB height vs Canvas`).toBeLessThan(2.5);
        expect(Math.abs(p500.x - parentAabb500.x), `${surfaceName} rotated AABB x vs Canvas`).toBeLessThan(2.5);
        expect(Math.abs(p500.y - parentAabb500.y), `${surfaceName} rotated AABB y vs Canvas`).toBeLessThan(2.5);

        // 3. Child inherits parent 0.25x scale + composes its own 1.1x animated scale & visualOffset (center AND final visual size!)
        expect(cBlue500.scaleX, `${surfaceName} child local animated scale`).toBeCloseTo(1.1, 2);
        expect(Math.abs(cBlue500.width - blueAabb500.width), `${surfaceName} child blue inherited visual width`).toBeLessThan(2.5);
        expect(Math.abs(cBlue500.height - blueAabb500.height), `${surfaceName} child blue inherited visual height`).toBeLessThan(2.5);
        expect(Math.abs(cBlue500.centerX - blueCenterWorld.x), `${surfaceName} child blue centerX`).toBeLessThan(3);
        expect(Math.abs(cBlue500.centerY - blueCenterWorld.y), `${surfaceName} child blue centerY`).toBeLessThan(3);

        // Component instance inside scaled+rotated parent also matches Canvas matrix
        const evalComp500 = byId500.get(childComp.id);
        const compAabb500 = transformBoxToWorldAABB(evalComp500, computeNodeWorldMatrix(evalComp500, byId500));
        expect(Math.abs(cComp500.width - compAabb500.width), `${surfaceName} component instance scaled+rotated width`).toBeLessThan(2.5);
        expect(Math.abs(cComp500.height - compAabb500.height), `${surfaceName} component instance scaled+rotated height`).toBeLessThan(2.5);

        // 4. Real pixel clipping check under scale + custom pivot rotation:
        //    Inside blue child -> BLUE, inside red overflow -> RED, outside frame edge -> WHITE (zero bleed!)
        expect(isBlue(res.pxBlue), `${surfaceName} blue child pixel rgba(${res.pxBlue.join(',')})`).toBe(true);
        expect(isRed(res.pxRedIn), `${surfaceName} inside clipped red pixel rgba(${res.pxRedIn.join(',')})`).toBe(true);
        expect(isWhite(res.pxRedOut), `${surfaceName} clipped outside pixel must be white, got rgba(${res.pxRedOut.join(',')})`).toBe(true);

        // 5. Priority 4 (Option A) CSS-Native Slot Rule in real Chromium:
        //    slotScaled visually renders 100x30 (0.25x of 400x120), while slotSibling sits at x = 40 + 10 + 400 + 20 = 470!
        expect(sScaled.width, `${surfaceName} slotScaled visual width`).toBeCloseTo(100, 0);
        expect(sScaled.height, `${surfaceName} slotScaled visual height`).toBeCloseTo(30, 0);
        expect(sSibling.x, `${surfaceName} slotSibling stays at base flow slot (470px)`).toBeCloseTo(470, 1);
      }

      // 6. Direct Live Preview <-> Standalone Export parity (< 0.5px difference)
      for (const id of trackedIds) {
        const a = previewRes.sample500.nodes[id];
        const b = exportRes.sample500.nodes[id];
        expect(Math.abs(a.x - b.x), `parity x for ${id}`).toBeLessThan(0.5);
        expect(Math.abs(a.y - b.y), `parity y for ${id}`).toBeLessThan(0.5);
        expect(Math.abs(a.width - b.width), `parity width for ${id}`).toBeLessThan(0.5);
        expect(Math.abs(a.height - b.height), `parity height for ${id}`).toBeLessThan(0.5);
      }
    },
    60_000,
  );
  it(
    'interacts with the live FOLIO Preact UI (Layers + SVG Artboard + Inspector Reference Origin + IndexedDB) for a 1:4 Composition-Scaled Stack parent and child',
    async () => {
      const browserAvailability = getBrowserAvailability(chromium);
      if (!chromium || typeof WebSocket === 'undefined') {
        throw new Error(`Required Chromium acceptance prerequisite missing: ${browserAvailability}`);
      }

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
      const origin = `http://127.0.0.1:${address.port}/`;
      const fixtureDirectory = mkdtempSync(join(tmpdir(), 'folio-v23-ui-e2e-'));
      const fixturePath = join(fixtureDirectory, 'browser.html');
      writeFileSync(fixturePath, '<!doctype html><html><head><meta charset="utf-8"></head><body></body></html>');

      let browser;
      const waitForApp = async (expr, desc, timeout = 30000) => {
        await browser.evaluate(
          'new Promise((resolve,reject)=>{const d=Date.now()+' +
            timeout +
            ';const c=()=>{let ok=false;try{ok=Boolean(' +
            expr +
            ');}catch(e){reject(e);return;}if(ok)resolve(true);else if(Date.now()>=d)reject(new Error("Timeout: "+' +
            JSON.stringify(desc) +
            '));else setTimeout(c,40);};c();})',
        );
      };

      try {
        for (let i = 0; i < 100; i += 1) {
          try {
            const res = await fetch(origin);
            if (res.ok) break;
          } catch {
            // waiting for Vite
          }
          await delay(50);
        }

        browser = await launchChromiumSession(fixturePath, {
          chromiumBin: chromium,
          profilePrefix: 'folio-v23-ui-chromium-',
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
          origin: new URL(origin).origin,
          storageTypes: 'all',
        });
        await browser.navigate(origin);
        await waitForApp(
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false"',
          'initial FOLIO App hydration',
        );
        await waitForApp(
          'document.querySelector(".statusbar .status-right")?.classList.contains("save-saved")',
          'initial autosave ready',
        );

        // Seed an unscaled 800x400 Stack Frame + 280x200 child into IndexedDB first so we measure
        // actual 1:4 scale shrinking in real UI (not pre-baked scale) + child stability on origin switch
        const uiParent = {
          id: 'ui-v23-parent',
          type: 'frame',
          name: 'UI V23 Scaled Stack',
          x: 160,
          y: 140,
          width: 800,
          height: 400,
          rotation: 0,
          transformOrigin: 'top-left',
          opacity: 1,
          visible: true,
          locked: false,
          onCanvas: true,
          clipContent: true,
          style: { fill: '#E2E8F0', stroke: '#0F172A', strokeWidth: 2, radius: 8 },
          layout: {
            mode: 'flex',
            direction: 'row',
            wrap: 'nowrap',
            justifyContent: 'start',
            alignItems: 'start',
            gap: 40,
            padding: { top: 40, right: 40, bottom: 40, left: 40 },
          },
        };
        const uiChild = {
          id: 'ui-v23-child',
          type: 'rect',
          name: 'UI V23 Flow Child',
          parentId: 'ui-v23-parent',
          x: 200,
          y: 180,
          width: 280,
          height: 200,
          rotation: 0,
          visualOffset: { x: 20, y: 10 },
          opacity: 1,
          visible: true,
          locked: false,
          onCanvas: true,
          style: { fill: '#2563EB', stroke: '#0F172A', strokeWidth: 2, radius: 6 },
        };

        await browser.evaluate(`(async () => {
          const nodes = ${JSON.stringify([uiParent, uiChild])};
          const open = indexedDB.open('folio-studio');
          const db = await new Promise((resolve, reject) => {
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
          });
          const tx = db.transaction('projects', 'readwrite');
          const store = tx.objectStore('projects');
          const all = await new Promise((resolve, reject) => {
            const req = store.getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
          });
          const root = all.find((r) => r?.metadata?.id && r.metadata.id !== 'folio-component-canvas' && !r.metadata.id.startsWith('folio-page-'));
          const updated = {
            ...root,
            pages: root.pages.map((p) => (p.id === root.activePageId ? { ...p, document: { ...p.document, nodes } } : p)),
          };
          store.put(updated);
          await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
          db.close();
        })()`);

        await browser.navigate(origin);
        await waitForApp(
          'document.querySelector(".app-shell")?.getAttribute("aria-busy")==="false" && Boolean(document.querySelector("svg.artboard [data-node-id=\"ui-v23-parent\"]"))',
          'reloaded FOLIO UI with V2.3 parent & child',
        );

        // 1. Measure baseline 1:1 rendered SVG bounding boxes on the Canvas
        const rectsInitial = await browser.evaluate(`(() => {
          const p = document.querySelector('svg.artboard [data-node-id="ui-v23-parent"]')?.getBoundingClientRect();
          const c = document.querySelector('svg.artboard [data-node-id="ui-v23-child"]')?.getBoundingClientRect();
          if (!p || !c) throw new Error('Expected parent and child SVG elements on artboard');
          return {
            parent: { left: p.left, top: p.top, width: p.width, height: p.height },
            child: { left: c.left, top: c.top, width: c.width, height: c.height },
          };
        })()`);

        // Activate Scale tool ('k') in UI and scale parent to 0.25x around top-left pivot (160, 140)
        await browser.evaluate(`(() => {
          const scaleBtn = document.querySelector('button[data-tool="scale"], button[aria-label*="Scale"]');
          if (scaleBtn) scaleBtn.click();
          else window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
        })()`);
        await delay(100);

        const artboardMetric = await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          const r = svg.getBoundingClientRect();
          const vb = svg.viewBox.baseVal;
          const sx = r.width / (vb && vb.width ? vb.width : r.width);
          const sy = r.height / (vb && vb.height ? vb.height : r.height);
          return { left: r.left, top: r.top, sx, sy };
        })()`);

        const pStartX = artboardMetric.left + (uiParent.x + uiParent.width) * artboardMetric.sx;
        const pStartY = artboardMetric.top + (uiParent.y + uiParent.height) * artboardMetric.sy;
        const pEndX = artboardMetric.left + (uiParent.x + uiParent.width * 0.25) * artboardMetric.sx;
        const pEndY = artboardMetric.top + (uiParent.y + uiParent.height * 0.25) * artboardMetric.sy;

        await browser.evaluate(`(() => {
          const svg = document.querySelector('svg.artboard');
          svg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 1, clientX: ${pStartX}, clientY: ${pStartY} }));
          svg.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, button: 0, pointerId: 1, clientX: ${pEndX}, clientY: ${pEndY} }));
          svg.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerId: 1, clientX: ${pEndX}, clientY: ${pEndY} }));
        })()`);
        await delay(200);

        const readPersistedNodes = () => browser.evaluate(`(async () => {
          const open = indexedDB.open('folio-studio');
          const db = await new Promise((resolve, reject) => {
            open.onsuccess = () => resolve(open.result);
            open.onerror = () => reject(open.error);
          });
          const tx = db.transaction('projects', 'readonly');
          const all = await new Promise((resolve, reject) => {
            const req = tx.objectStore('projects').getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
          });
          db.close();
          const root = all.find((r) => r?.metadata?.id && r.metadata.id !== 'folio-component-canvas' && !r.metadata.id.startsWith('folio-page-'));
          const page = root?.pages?.find((p) => p.id === root.activePageId);
          return page?.document?.nodes || [];
        })()`);

        const nodesAfterScale = await readPersistedNodes();
        const scaledUiParent = nodesAfterScale.find((n) => n.id === 'ui-v23-parent');
        expect(scaledUiParent?.scaleX).toBeCloseTo(0.25, 2);
        expect(scaledUiParent?.scaleY).toBeCloseTo(0.25, 2);

        // Measure real rendered SVG bounding boxes after 1:4 scale: actual rendered size shrinks to ~0.25x!
        const rectsScaled = await browser.evaluate(`(() => {
          const p = document.querySelector('svg.artboard [data-node-id="ui-v23-parent"]')?.getBoundingClientRect();
          const c = document.querySelector('svg.artboard [data-node-id="ui-v23-child"]')?.getBoundingClientRect();
          if (!p || !c) throw new Error('Expected parent and child SVG elements after 1:4 scale');
          return {
            parent: { left: p.left, top: p.top, width: p.width, height: p.height },
            child: { left: c.left, top: c.top, width: c.width, height: c.height },
          };
        })()`);
        expect(rectsScaled.parent.width / rectsInitial.parent.width).toBeCloseTo(0.25, 2);
        expect(rectsScaled.parent.height / rectsInitial.parent.height).toBeCloseTo(0.25, 2);
        expect(rectsScaled.child.width / rectsInitial.child.width).toBeCloseTo(0.25, 2);
        expect(rectsScaled.child.height / rectsInitial.child.height).toBeCloseTo(0.25, 2);

        // 2. Select scaled parent in Layers panel and switch Reference Origin to Bottom-Right in Inspector UI
        await browser.evaluate(`(() => {
          const row = Array.from(document.querySelectorAll('.layer-row')).find((r) =>
            (r.getAttribute('title') || '').includes('(ui-v23-parent)'),
          );
          if (!row) throw new Error('ui-v23-parent layer row not found');
          row.click();
        })()`);
        await waitForApp(
          'Boolean(document.querySelector(".transform-origin-dot[title*=\"Bottom-Right\"]"))',
          'Inspector Reference Origin selector visible for scaled parent',
        );
        await browser.click('.transform-origin-dot[title*="Bottom-Right"]');

        // Wait for IndexedDB persistence
        const deadline = Date.now() + 12000;
        let persistedParent = null;
        while (Date.now() < deadline) {
          const curNodes = await readPersistedNodes();
          persistedParent = curNodes.find((n) => n.id === 'ui-v23-parent') || null;
          if (persistedParent?.transformOrigin === 'bottom-right') break;
          await delay(100);
        }
        expect(persistedParent?.transformOrigin).toBe('bottom-right');
        expect(persistedParent?.scaleX).toBeCloseTo(0.25, 2);
        expect(persistedParent?.scaleY).toBeCloseTo(0.25, 2);

        // 3. Zero visual jump (< 1px) on BOTH parent AND child live Canvas SVG after origin switch!
        await delay(120);
        const rectsAfter = await browser.evaluate(`(() => {
          const p = document.querySelector('svg.artboard [data-node-id="ui-v23-parent"]')?.getBoundingClientRect();
          const c = document.querySelector('svg.artboard [data-node-id="ui-v23-child"]')?.getBoundingClientRect();
          return {
            parent: { left: p.left, top: p.top, width: p.width, height: p.height },
            child: { left: c.left, top: c.top, width: c.width, height: c.height },
          };
        })()`);
        expect(Math.abs(rectsAfter.parent.left - rectsScaled.parent.left)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.parent.top - rectsScaled.parent.top)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.parent.width - rectsScaled.parent.width)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.parent.height - rectsScaled.parent.height)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.child.left - rectsScaled.child.left)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.child.top - rectsScaled.child.top)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.child.width - rectsScaled.child.width)).toBeLessThan(1);
        expect(Math.abs(rectsAfter.child.height - rectsScaled.child.height)).toBeLessThan(1);
      } finally {
        await browser?.close();
        await server.close();
        rmSync(fixtureDirectory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      }
    },
    60_000,
  );

});
