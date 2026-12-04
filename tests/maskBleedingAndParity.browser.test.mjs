import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
} from '../src/core/document/components';
import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import { buildLivePreviewHtml, compileFolioProject } from '../src/engines/codegen';
import { serializeDocumentToSvgString } from '../src/app/visualExport';
import {
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
} from '../src/engines/prototype';
import {
  findChromium,
  launchChromiumHtml,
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

function isRed(rgba) {
  return rgba[0] > 200 && rgba[1] < 60 && rgba[2] < 60;
}

function isWhite(rgba) {
  return rgba[0] > 235 && rgba[1] > 235 && rgba[2] > 235;
}

function isDarkBg(rgba) {
  return rgba[0] < 45 && rgba[1] < 45 && rgba[2] < 55;
}

async function capturePng(browser) {
  await browser.evalJs(`
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  `);
  const { data } = await browser.send('Page.captureScreenshot', { format: 'png' });
  return decodePng(Buffer.from(data, 'base64'));
}

function makeProject(nodes, options = {}) {
  const project = createInitialProject();
  const page = getActivePage(project);
  page.document.width = options.width ?? 1000;
  page.document.height = options.height ?? 700;
  page.document.background = options.background ?? '#ffffff';
  page.document.nodes = nodes;
  if (options.components) project.components = options.components;
  if (options.logicGraphs) project.logicGraphs = options.logicGraphs;
  if (options.animations) project.animations = options.animations;
  if (options.tokens) project.designTokens = options.tokens;
  return { project, page };
}

describe('Live Preview & Export Mask Bleeding Browser Pixel Audit', () => {
  it(
    'clips simple, complex, inside/outside, cornerRadii, and group masks without pixel bleeding at 1:1 AND zoomed viewports',
    async () => {
      expect(chromium).toBeTruthy();

      // 1) Ellipse inside mask at (20, 20, 120x120) — clipped red rect is (0, 0, 160x160)
      const ellipseBase = {
        ...createEllipseNode(1),
        id: 'mask-ellipse-in',
        name: 'Ellipse Mask In',
        x: 20,
        y: 20,
        width: 120,
        height: 120,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const ellipseClipped = {
        ...createRectNode(2),
        id: 'clipped-ellipse-in',
        name: 'Clipped Ellipse In',
        x: 0,
        y: 0,
        width: 160,
        height: 160,
        clipMaskBaseId: 'mask-ellipse-in',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 2) Ellipse OUTSIDE mask at (220, 20, 120x120) — clipped red rect (200, 0, 160x160)
      const ellipseOutBase = {
        ...createEllipseNode(3),
        id: 'mask-ellipse-out',
        name: 'Ellipse Mask Out',
        x: 220,
        y: 20,
        width: 120,
        height: 120,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const ellipseOutClipped = {
        ...createRectNode(4),
        id: 'clipped-ellipse-out',
        name: 'Clipped Ellipse Out',
        x: 200,
        y: 0,
        width: 160,
        height: 160,
        clipMaskBaseId: 'mask-ellipse-out',
        clipMaskMode: 'outside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 3) Path (triangle) inside mask at (420, 20, 120x120) — clipped red rect (400, 0, 160x160)
      const pathBase = {
        ...createTriangleNode(420, 20, 120, 120),
        id: 'mask-path-in',
        name: 'Path Mask In',
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const pathClipped = {
        ...createRectNode(6),
        id: 'clipped-path-in',
        name: 'Clipped Path In',
        x: 400,
        y: 0,
        width: 160,
        height: 160,
        clipMaskBaseId: 'mask-path-in',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 4) Rounded rect with asymmetric cornerRadii (tl: 50, tr: 0, br: 0, bl: 0) at (620, 20, 120x120)
      const cornerBase = {
        ...createRectNode(7),
        id: 'mask-corner-radii',
        name: 'Corner Radii Mask',
        x: 620,
        y: 20,
        width: 120,
        height: 120,
        style: {
          fill: '#ffffff',
          stroke: 'none',
          strokeWidth: 0,
          radius: 0,
          cornerRadii: { topLeft: 50, topRight: 0, bottomRight: 0, bottomLeft: 0 },
        },
      };
      const cornerClipped = {
        ...createRectNode(8),
        id: 'clipped-corner-radii',
        name: 'Clipped Corner Radii',
        x: 600,
        y: 0,
        width: 160,
        height: 160,
        clipMaskBaseId: 'mask-corner-radii',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 5) Group mask with two disjoint children at (20, 220, 40x120) and (100, 220, 40x120)
      const groupBase = {
        id: 'mask-group',
        type: 'group',
        name: 'Group Mask',
        x: 20,
        y: 220,
        width: 120,
        height: 120,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
      };
      const groupChildA = {
        ...createRectNode(9),
        id: 'mask-group-a',
        name: 'Group A',
        parentId: 'mask-group',
        x: 20,
        y: 220,
        width: 40,
        height: 120,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const groupChildB = {
        ...createRectNode(10),
        id: 'mask-group-b',
        name: 'Group B',
        parentId: 'mask-group',
        x: 100,
        y: 220,
        width: 40,
        height: 120,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const groupClipped = {
        ...createRectNode(11),
        id: 'clipped-group',
        name: 'Clipped Group',
        x: 0,
        y: 200,
        width: 160,
        height: 160,
        clipMaskBaseId: 'mask-group',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 6) Rotated parent Frame (30deg) with OFFSET mask base inside it!
      // Frame center is (300, 300), size 160x160.
      // Mask base is placed at local top-left offset: world (230, 260, 60x80) rotated 30deg.
      const rotFrame = {
        ...createFrameNode(12),
        id: 'rot-frame',
        name: 'Rotated Frame',
        x: 220,
        y: 220,
        width: 160,
        height: 160,
        rotation: 30,
        clipContent: false,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const rotBase = {
        ...createRectNode(13),
        id: 'rot-frame-mask-base',
        name: 'Rot Frame Mask Base',
        parentId: 'rot-frame',
        x: 230,
        y: 260,
        width: 60,
        height: 80,
        rotation: 30,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const rotClipped = {
        ...createRectNode(14),
        id: 'rot-frame-clipped',
        name: 'Rot Frame Clipped',
        parentId: 'rot-frame',
        x: 220,
        y: 220,
        width: 160,
        height: 160,
        rotation: 30,
        clipMaskBaseId: 'rot-frame-mask-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 7) Hidden mask base -> clipped layer must be invisible (matching Main Canvas!)
      const hiddenBase = {
        ...createRectNode(15),
        id: 'hidden-mask-base',
        name: 'Hidden Mask Base',
        x: 420,
        y: 220,
        width: 120,
        height: 120,
        visible: false,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const hiddenClipped = {
        ...createRectNode(16),
        id: 'hidden-clipped',
        name: 'Hidden Clipped',
        x: 420,
        y: 220,
        width: 120,
        height: 120,
        clipMaskBaseId: 'hidden-mask-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 8) Chained clipping mask: chainC clipped to chainB, chainB clipped to chainA!
      // chainA = (620, 220, 80x120) [left], chainB = (660, 220, 80x120) [right], intersection = (660..700, 220..340)
      const chainA = {
        ...createRectNode(17),
        id: 'chain-a',
        name: 'Chain A',
        x: 620,
        y: 220,
        width: 80,
        height: 120,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const chainB = {
        ...createRectNode(18),
        id: 'chain-b',
        name: 'Chain B',
        x: 660,
        y: 220,
        width: 80,
        height: 120,
        clipMaskBaseId: 'chain-a',
        clipMaskMode: 'inside',
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const chainC = {
        ...createRectNode(19),
        id: 'chain-c',
        name: 'Chain C',
        x: 600,
        y: 200,
        width: 160,
        height: 160,
        clipMaskBaseId: 'chain-b',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 9) Component Instance used as mask base (contains circle 80x80 inside 100x100 component at 820, 20)
      const maskCompCircle = {
        ...createEllipseNode(20),
        id: 'mc-circle',
        name: 'MC Circle',
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const maskCompDef = buildComponentDefinitionFromNodes(
        [maskCompCircle],
        ['mc-circle'],
        'CircleMaskComp',
        { id: 'comp-circle-mask', now: '2026-01-01T00:00:00.000Z' },
      );
      if (!maskCompDef) throw new Error('Expected maskCompDef');
      const maskCompInst = createComponentInstance(maskCompDef, 820, 20, 'inst-mask-base');
      const compBaseClipped = {
        ...createRectNode(21),
        id: 'clipped-by-comp-inst',
        name: 'Clipped By Comp Inst',
        x: 800,
        y: 0,
        width: 140,
        height: 140,
        clipMaskBaseId: 'inst-mask-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      const { project } = makeProject([
        ellipseBase, ellipseClipped,
        ellipseOutBase, ellipseOutClipped,
        pathBase, pathClipped,
        cornerBase, cornerClipped,
        groupBase, groupChildA, groupChildB, groupClipped,
        rotFrame, rotBase, rotClipped,
        hiddenBase, hiddenClipped,
        chainA, chainB, chainC,
        maskCompInst, compBaseClipped,
      ], { width: 1000, height: 500, components: [maskCompDef] });

      const html = buildLivePreviewHtml(project);

      // Test at 1:1 (1000x500)
      const browser = await launchChromiumHtml(html, {
        chromiumBin: chromium,
        profilePrefix: 'folio-mask-audit-1x-',
        initialViewport: { width: 1000, height: 500 },
      });
      const failures = [];
      try {
        const img1x = await capturePng(browser);
        const check = (label, x, y, expected) => {
          const px = samplePixel(img1x, x, y);
          const ok = expected === 'red' ? isRed(px) : isWhite(px);
          if (!ok) failures.push(`[1x] ${label} at (${x},${y}): expected ${expected}, got rgba(${px.join(',')})`);
        };

        // 1) Ellipse inside
        check('ellipse-in center', 80, 80, 'red');
        check('ellipse-in outside-corner', 25, 25, 'white');
        check('ellipse-in outside-rect', 5, 5, 'white');

        // 2) Ellipse outside
        check('ellipse-out center (cutout)', 280, 80, 'white');
        check('ellipse-out outside-corner (visible)', 208, 8, 'red');

        // 3) Path (triangle) inside — top center tip is (480, 20), bottom is y=140
        check('path-in center', 480, 100, 'red');
        check('path-in top-left outside triangle', 425, 30, 'white');
        check('path-in outside-rect', 405, 5, 'white');

        // 4) Asymmetric cornerRadii (topLeft: 50)
        check('corner-radii center', 680, 80, 'red');
        check('corner-radii top-left rounded corner outside', 625, 25, 'white');
        check('corner-radii top-right sharp corner inside', 735, 25, 'red');

        // 5) Group mask (disjoint A and B)
        check('group-mask child A inside', 40, 280, 'red');
        check('group-mask gap between A and B', 80, 280, 'white');
        check('group-mask child B inside', 120, 280, 'red');
        check('group-mask outside', 5, 205, 'white');

        // 6) Rotated parent Frame with offset mask base (world center of rotBase is 260,300; world point (330, 300) is far to the right outside rotBase!)
        check('rot-frame inside offset mask center', 260, 300, 'red');
        check('rot-frame outside offset mask right side', 330, 300, 'white');

        // 7) Hidden mask base
        check('hidden-mask-base clipped center must be invisible', 480, 280, 'white');

        // 8) Chained clipping mask: intersection is x=660..700, y=220..340
        check('chain-c inside A∩B', 680, 280, 'red');
        check('chain-c inside B only (bleeds outside A!)', 720, 280, 'white');
        check('chain-c inside A only (outside B)', 640, 280, 'white');

        // 9) Component instance mask base (circle centered at 820+50=870, 20+50=70, r=40)
        check('comp-inst-mask center', 870, 70, 'red');
        check('comp-inst-mask corner outside circle', 824, 24, 'white');

        // NOW TEST ZOOMED VIEWPORT (500x300 => zoom: 0.5!) — exact Live Preview split-pane condition!
        await browser.viewport({ width: 500, height: 300 });
        const imgHalf = await capturePng(browser);
        const checkHalf = (label, x, y, expected) => {
          const px = samplePixel(imgHalf, x, y);
          const ok = expected === 'red' ? isRed(px) : isWhite(px);
          if (!ok) failures.push(`[0.5x zoom] ${label} at (${x},${y}): expected ${expected}, got rgba(${px.join(',')})`);
        };
        checkHalf('ellipse-in center', 40, 40, 'red');
        checkHalf('ellipse-in outside-corner', 12, 12, 'white');
        checkHalf('ellipse-out center (cutout)', 140, 40, 'white');
        checkHalf('ellipse-out corner (visible)', 104, 4, 'red');
        checkHalf('path-in center', 240, 50, 'red');
        checkHalf('path-in top-left outside', 212, 15, 'white');
        checkHalf('group-mask child A', 20, 140, 'red');
        checkHalf('group-mask gap', 40, 140, 'white');
      } finally {
        await browser.close();
      }

      expect(failures).toEqual([]);
    },
    30_000,
  );

  it(
    'preserves mask bounds under dynamic transforms, animations, Auto Layout, Component Instances, and theme switches',
    async () => {
      expect(chromium).toBeTruthy();

      // Dynamic clipped layer (clip-host) + dynamic mask base + Motion animation + Scaled Component Instance + Theme switch
      const dynBase = {
        ...createEllipseNode(1),
        id: 'dyn-base',
        name: 'Dyn Base',
        x: 40,
        y: 40,
        width: 100,
        height: 100,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const dynClipped = {
        ...createRectNode(2),
        id: 'dyn-clipped',
        name: 'Dyn Clipped',
        x: 20,
        y: 20,
        width: 140,
        height: 140,
        clipMaskBaseId: 'dyn-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Motion-animated clipped layer (moves +50px right via CSS keyframes!)
      const animBase = {
        ...createRectNode(3),
        id: 'anim-base',
        name: 'Anim Base',
        x: 240,
        y: 40,
        width: 100,
        height: 100,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 20 },
      };
      const animClipped = {
        ...createRectNode(4),
        id: 'anim-clipped',
        name: 'Anim Clipped',
        x: 240,
        y: 40,
        width: 100,
        height: 100,
        clipMaskBaseId: 'anim-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Auto Layout Flex container with clipped child moved via Logic
      const autoFrame = {
        ...createFrameNode(5),
        id: 'auto-frame',
        name: 'Auto Frame',
        x: 420,
        y: 20,
        width: 200,
        height: 140,
        clipContent: true,
        layout: {
          mode: 'flex',
          direction: 'row',
          gap: 10,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
          justifyContent: 'start',
          alignItems: 'center',
        },
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 16 },
      };
      const autoMaskBase = {
        ...createEllipseNode(6),
        id: 'auto-mask-base',
        name: 'Auto Mask Base',
        parentId: 'auto-frame',
        x: 440,
        y: 40,
        width: 80,
        height: 80,
        layoutChild: { position: 'absolute', widthMode: 'fixed', heightMode: 'fixed' },
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const autoClipped = {
        ...createRectNode(7),
        id: 'auto-clipped',
        name: 'Auto Clipped',
        parentId: 'auto-frame',
        x: 440,
        y: 40,
        width: 120,
        height: 100,
        clipMaskBaseId: 'auto-mask-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Scaled Component Instance (1.5x) with internal ellipse mask
      const compMask = {
        ...createEllipseNode(8),
        id: 'c-mask',
        name: 'Comp Mask',
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const compClipped = {
        ...createRectNode(9),
        id: 'c-clipped',
        name: 'Comp Clipped',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        clipMaskBaseId: 'c-mask',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const master = buildComponentDefinitionFromNodes(
        [compMask, compClipped],
        ['c-mask', 'c-clipped'],
        'MaskedBadge',
        { id: 'comp-masked', now: '2026-01-01T00:00:00.000Z' },
      );
      if (!master) throw new Error('Expected master component');
      const scaledInst = {
        ...createComponentInstance(master, 660, 20, 'inst-scaled'),
        width: 150,
        height: 150,
      };

      // Trigger button for Node Logic transform + theme switch
      const triggerBtn = {
        ...createRectNode(10),
        id: 'btn-move',
        name: 'Move Trigger',
        x: 40,
        y: 260,
        width: 100,
        height: 40,
        style: { fill: '#222222', stroke: 'none', strokeWidth: 0, radius: 4 },
      };

      const tokens = createDefaultDesignTokens();
      const darkTheme = tokens.themes.find((t) => /dark/i.test(t.name)) ?? tokens.themes[1];

      const evClick = createLogicNode({ id: 'ev-click', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: 'btn-move' } });
      const actMove = createLogicNode({
        id: 'act-move',
        type: 'action.set-layer',
        x: 200,
        y: 0,
        data: {
          targetNodeId: 'dyn-clipped',
          property: 'transform',
          transform: 'translateX(45px)',
        },
      });
      const actAutoMove = createLogicNode({
        id: 'act-auto-move',
        type: 'action.set-layer',
        x: 200,
        y: 120,
        data: {
          targetNodeId: 'auto-clipped',
          property: 'transform',
          transform: 'translateX(20px)',
        },
      });
      const actTheme = createLogicNode({
        id: 'act-theme',
        type: 'action.set-theme',
        x: 400,
        y: 0,
        data: {
          themeId: darkTheme?.id ?? '',
        },
      });
      const graph = createLogicGraph({
        id: 'g-dyn',
        name: 'Dyn Mask Logic',
        scope: 'project',
        targetId: null,
        nodes: [evClick, actMove, actAutoMove, ...(darkTheme ? [actTheme] : [])],
        connections: [
          createLogicConnection({ id: 'c1', sourceNodeId: evClick.id, sourcePortId: 'exec', targetNodeId: actMove.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c2', sourceNodeId: actMove.id, sourcePortId: 'next', targetNodeId: actAutoMove.id, targetPortId: 'exec' }),
          ...(darkTheme ? [createLogicConnection({ id: 'c3', sourceNodeId: actAutoMove.id, sourcePortId: 'next', targetNodeId: actTheme.id, targetPortId: 'exec' })] : []),
        ],
      });

      const { project, page } = makeProject(
        [dynBase, dynClipped, animBase, animClipped, autoFrame, autoMaskBase, autoClipped, scaledInst, triggerBtn],
        {
          width: 900,
          height: 400,
          components: [master],
          logicGraphs: [graph],
          tokens,
          animations: [
            {
              id: 'clip-slide',
              name: 'Slide Clipped',
              pageId: 'page-1',
              durationMs: 100,
              loop: false,
              autoplay: true,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              tracks: [
                {
                  id: 'tr-x',
                  targetNodeId: 'anim-clipped',
                  property: 'x',
                  keyframes: [
                    { id: 'k0', timeMs: 0, value: 290, easing: 'linear' },
                    { id: 'k1', timeMs: 100, value: 290, easing: 'linear' },
                  ],
                },
              ],
            },
          ],
        },
      );
      project.animations[0].pageId = page.id;

      const html = buildLivePreviewHtml(project);
      const browser = await launchChromiumHtml(html, {
        chromiumBin: chromium,
        profilePrefix: 'folio-mask-audit-dyn-',
        initialViewport: { width: 900, height: 400 },
      });

      const failures = [];
      try {
        // Click trigger to apply translateX(45px) to dyn-clipped and translateX(20px) to auto-clipped + switch theme
        await browser.evalJs(`
          const btn = document.querySelector('[data-folio-id="btn-move"]');
          if (!btn) throw new Error('btn-move missing');
          btn.click();
          await new Promise((r) => setTimeout(r, 150));
        `);

        const img = await capturePng(browser);
        const check = (label, x, y, expected) => {
          const px = samplePixel(img, x, y);
          const ok = expected === 'red' ? isRed(px) : isWhite(px);
          if (!ok) failures.push(`${label} at (${x},${y}): expected ${expected}, got rgba(${px.join(',')})`);
        };

        // Dyn clipped moved +45px right (now spans x=65..205), mask ellipse stays at cx=90, cy=90, r=50 (x=40..140)
        // Inside mask AND inside shifted rect: (110, 90) -> RED
        check('dyn-clipped inside mask after move', 110, 90, 'red');
        // Outside mask (right of x=140, still inside shifted rect x=65..205): (155, 90) -> MUST BE WHITE (no bleed!)
        check('dyn-clipped right of mask after move', 155, 90, 'white');
        // Left of shifted rect inside mask (x=50, y=90) -> WHITE (rect moved away)
        check('dyn-clipped left void after move', 50, 90, 'white');

        // Motion-animated clipped layer shifted +50px right (x=290..390), mask stays at (240..340, 40..140)
        check('anim-clipped inside mask', 315, 90, 'red');
        check('anim-clipped bleeding past right mask edge', 360, 90, 'white');

        // Auto Layout clipped child: autoMaskBase is at (440, 40, 80x80) => cx=480, cy=80, r=40
        // Outside ellipse corner inside autoClipped: (444, 44) -> MUST BE WHITE!
        check('auto-layout clipped inside ellipse mask', 485, 80, 'red');
        check('auto-layout clipped outside ellipse corner', 444, 44, 'white');
        check('auto-layout clipped bleeding right of mask', 540, 80, 'white');

        // Scaled Component Instance (1.5x at 660, 20, size 150x150):
        // Ellipse mask scaled 1.5x -> cx = 660 + 75 = 735, cy = 20 + 75 = 95, r = 60
        check('scaled-inst center inside mask', 735, 95, 'red');
        check('scaled-inst corner outside ellipse mask', 666, 26, 'white');
      } finally {
        await browser.close();
      }

      expect(failures).toEqual([]);
    },
    30_000,
  );

  it(
    'prevents mask bleeding for component animations, animated mask bases, rotated parent offsets, text masks, and overflowing groups',
    async () => {
      expect(chromium).toBeTruthy();

      // A) Component with internal animation moving a clipped layer (component.animations!)
      const cAnimMask = {
        ...createRectNode(1),
        id: 'ca-mask',
        name: 'CA Mask',
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const cAnimClipped = {
        ...createRectNode(2),
        id: 'ca-clipped',
        name: 'CA Clipped',
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        clipMaskBaseId: 'ca-mask',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const animMaster = buildComponentDefinitionFromNodes(
        [cAnimMask, cAnimClipped],
        ['ca-mask', 'ca-clipped'],
        'AnimatedMaskedComp',
        { id: 'comp-anim-masked', now: '2026-01-01T00:00:00.000Z' },
      );
      if (!animMaster) throw new Error('Expected animMaster');
      animMaster.animations = [
        {
          id: 'comp-slide',
          name: 'Comp Slide',
          durationMs: 100,
          loop: false,
          autoplay: true,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          tracks: [
            {
              id: 'tr-ca-x',
              targetNodeId: 'ca-clipped',
              property: 'x',
              keyframes: [
                { id: 'k0', timeMs: 0, value: 60, easing: 'linear' },
                { id: 'k1', timeMs: 100, value: 60, easing: 'linear' },
              ],
            },
          ],
        },
      ];
      const animInst = createComponentInstance(animMaster, 20, 20, 'inst-anim-masked');

      // B) Mask base animated via Motion Timeline (+60px right: from x=220..300 to x=280..360)
      const movingBase = {
        ...createRectNode(3),
        id: 'moving-mask-base',
        name: 'Moving Mask Base',
        x: 220,
        y: 30,
        width: 80,
        height: 80,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const staticClippedOverMovingBase = {
        ...createRectNode(4),
        id: 'clipped-over-moving-base',
        name: 'Clipped Over Moving Base',
        x: 200,
        y: 20,
        width: 200,
        height: 100,
        clipMaskBaseId: 'moving-mask-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // C) Rotated parent Frame (90deg) with offset mask base AND non-concentric clipped child!
      // Frame at (440, 20, 140x140), center=(510, 90), rotation=90deg.
      // Base at world (450, 30, 50x50), rotation=90deg -> world bbox is (450..500, 30..80), center=(475, 55).
      // Clipped at world (440, 20, 140x140), rotation=90deg -> covers entire Frame.
      const rot90Frame = {
        ...createFrameNode(5),
        id: 'rot90-frame',
        name: 'Rot90 Frame',
        x: 440,
        y: 20,
        width: 140,
        height: 140,
        rotation: 90,
        clipContent: false,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const rot90Base = {
        ...createRectNode(6),
        id: 'rot90-base',
        name: 'Rot90 Base',
        parentId: 'rot90-frame',
        x: 450,
        y: 30,
        width: 50,
        height: 50,
        rotation: 90,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const rot90Clipped = {
        ...createRectNode(7),
        id: 'rot90-clipped',
        name: 'Rot90 Clipped',
        parentId: 'rot90-frame',
        x: 440,
        y: 20,
        width: 140,
        height: 140,
        rotation: 90,
        clipMaskBaseId: 'rot90-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // D) Frame with thick border (16px inside) + clipContent: true + child masked with ellipse
      const borderedFrame = {
        ...createFrameNode(8),
        id: 'bordered-frame',
        name: 'Bordered Frame',
        x: 620,
        y: 20,
        width: 160,
        height: 160,
        clipContent: true,
        style: { fill: '#ffffff', stroke: '#0000ff', strokeWidth: 16, strokeAlign: 'inside', radius: 0 },
      };
      const bfMaskBase = {
        ...createEllipseNode(9),
        id: 'bf-mask-base',
        name: 'BF Mask Base',
        parentId: 'bordered-frame',
        x: 650,
        y: 50,
        width: 100,
        height: 100,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const bfClipped = {
        ...createRectNode(10),
        id: 'bf-clipped',
        name: 'BF Clipped',
        parentId: 'bordered-frame',
        x: 636,
        y: 36,
        width: 128,
        height: 128,
        clipMaskBaseId: 'bf-mask-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // E) Group with overflowing child clipped to a smaller ellipse mask
      const grpMaskBase = {
        ...createEllipseNode(11),
        id: 'grp-clip-base',
        name: 'Grp Clip Base',
        x: 40,
        y: 220,
        width: 100,
        height: 100,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const clippedGrp = {
        id: 'clipped-grp',
        type: 'group',
        name: 'Clipped Grp',
        x: 40,
        y: 220,
        width: 100,
        height: 100,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        clipMaskBaseId: 'grp-clip-base',
        clipMaskMode: 'inside',
      };
      const grpOverflowChild = {
        ...createRectNode(12),
        id: 'grp-overflow-child',
        name: 'Grp Overflow Child',
        parentId: 'clipped-grp',
        x: 20,
        y: 200,
        width: 180,
        height: 140,
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      const { project, page } = makeProject(
        [
          animInst,
          movingBase,
          staticClippedOverMovingBase,
          rot90Frame,
          rot90Base,
          rot90Clipped,
          borderedFrame,
          bfMaskBase,
          bfClipped,
          grpMaskBase,
          clippedGrp,
          grpOverflowChild,
        ],
        {
          width: 900,
          height: 400,
          components: [animMaster],
          animations: [
            {
              id: 'clip-move-base',
              name: 'Move Base',
              pageId: 'page-1',
              durationMs: 100,
              loop: false,
              autoplay: true,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              tracks: [
                {
                  id: 'tr-mb-x',
                  targetNodeId: 'moving-mask-base',
                  property: 'x',
                  keyframes: [
                    { id: 'km0', timeMs: 0, value: 280, easing: 'linear' },
                    { id: 'km1', timeMs: 100, value: 280, easing: 'linear' },
                  ],
                },
              ],
            },
          ],
        },
      );
      project.animations[0].pageId = page.id;

      const html = buildLivePreviewHtml(project);
      const browser = await launchChromiumHtml(html, {
        chromiumBin: chromium,
        profilePrefix: 'folio-mask-audit-adv-',
        initialViewport: { width: 900, height: 400 },
      });

      const failures = [];
      try {
        await browser.evalJs(`await new Promise((r) => setTimeout(r, 150));`);
        const img = await capturePng(browser);
        const check = (label, x, y, expected) => {
          const px = samplePixel(img, x, y);
          const ok = expected === 'red' ? isRed(px) : isWhite(px);
          if (!ok) failures.push(`${label} at (${x},${y}): expected ${expected}, got rgba(${px.join(',')})`);
        };

        // A) Component animation: inst at (20,20), mask is at (30..110, 30..110), clipped shifted +50px to (80..160, 30..110)
        // Inside mask & clipped: (95, 70) -> RED; bleeding right of mask at (130, 70) -> MUST BE WHITE!
        check('comp-anim inside mask', 95, 70, 'red');
        check('comp-anim right bleed outside mask', 130, 70, 'white');

        // B) Moving mask base moved to x=280..360, y=30..110
        // Old position (240, 70) -> MUST BE WHITE; new position (330, 70) -> MUST BE RED!
        check('moving-base old position clipped', 240, 70, 'white');
        check('moving-base new position revealed', 330, 70, 'red');

        // C) Rotated 90deg parent Frame with offset mask base at world (450..500, 30..80)
        // Center of rot90Base in world space is (475, 55) -> RED!
        // Opposite corner in world space (545, 125) -> WHITE!
        check('rot90-frame inside offset base', 475, 55, 'red');
        check('rot90-frame outside offset base (bottom-right)', 545, 125, 'white');
        // Unrotated local-space error check: (545, 55) is where unrotated top-right would be, MUST BE WHITE!
        check('rot90-frame outside offset base (top-right)', 545, 55, 'white');

        // D) Bordered Frame (border 16px inside at x=620..780): ellipse mask centered at (700, 100), r=50
        check('bordered-frame mask center', 700, 100, 'red');
        check('bordered-frame outside ellipse corner', 655, 55, 'white');

        // E) Group with overflowing child clipped to ellipse at (40..140, 220..320) -> center (90, 270), r=50
        check('clipped-group inside ellipse', 90, 270, 'red');
        check('clipped-group overflowing child right bleed', 170, 270, 'white');
        check('clipped-group outside ellipse corner', 46, 226, 'white');
      } finally {
        await browser.close();
      }

      expect(failures).toEqual([]);
    },
    30_000,
  );

  it(
    'syncs runtime JS mask-base transforms (including rotated bases), text masks, and theme-change repaints without bleeding or glitches',
    async () => {
      expect(chromium).toBeTruthy();

      // 1) Runtime JS Set Layer transform on a ROTATED mask base (30deg -> translateX(80px))
      // Base starts at (40, 40, 80x80) rotated 30deg. Clipped red rect spans (20..220, 20..140).
      const rotDynBase = {
        ...createRectNode(1),
        id: 'rot-dyn-base',
        name: 'Rot Dyn Base',
        x: 40,
        y: 40,
        width: 80,
        height: 80,
        rotation: 30,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const rotDynClipped = {
        ...createRectNode(2),
        id: 'rot-dyn-clipped',
        name: 'Rot Dyn Clipped',
        x: 20,
        y: 20,
        width: 220,
        height: 140,
        clipMaskBaseId: 'rot-dyn-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 2) Runtime JS Set Layer transform on an unrotated ellipse mask base (moves +80px right!)
      // Tests whether Chromium actually repaints the SVG <mask> when JS mutates <g data-folio-mask-base>
      const jsBase = {
        ...createEllipseNode(3),
        id: 'js-base',
        name: 'JS Base',
        x: 280,
        y: 40,
        width: 80,
        height: 80,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const jsClipped = {
        ...createRectNode(4),
        id: 'js-clipped',
        name: 'JS Clipped',
        x: 260,
        y: 20,
        width: 220,
        height: 120,
        clipMaskBaseId: 'js-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // 3) Clipped Text node whose DOM height is much smaller than node.height (120px)
      // Base is at (520, 20, 140x60), Text node is at (520, 20, 140x120) with short single-line text "HI"
      const textBase = {
        ...createRectNode(5),
        id: 'text-mask-base',
        name: 'Text Mask Base',
        x: 520,
        y: 20,
        width: 140,
        height: 60,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const clippedText = {
        id: 'clipped-text',
        type: 'text',
        name: 'Clipped Text',
        x: 520,
        y: 20,
        width: 140,
        height: 120,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        text: 'MMMM',
        clipMaskBaseId: 'text-mask-base',
        clipMaskMode: 'inside',
        style: {
          fill: '#ff0000',
          fontSize: 32,
          fontWeight: 700,
          fontFamily: 'system-ui, sans-serif',
          lineHeight: 1.1,
          letterSpacing: 0,
          textAlign: 'left',
        },
      };

      const btn = {
        ...createRectNode(6),
        id: 'btn-run-dyn',
        name: 'Run Dyn',
        x: 20,
        y: 200,
        width: 80,
        height: 30,
        style: { fill: '#111111', stroke: 'none', strokeWidth: 0, radius: 4 },
      };

      const ev = createLogicNode({ id: 'ev-run', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: 'btn-run-dyn' } });
      const act1 = createLogicNode({
        id: 'act-rot-base',
        type: 'action.set-layer',
        x: 200,
        y: 0,
        data: { targetNodeId: 'rot-dyn-base', property: 'transform', transform: 'translateX(80px)' },
      });
      const act2 = createLogicNode({
        id: 'act-js-base',
        type: 'action.set-layer',
        x: 200,
        y: 100,
        data: { targetNodeId: 'js-base', property: 'transform', transform: 'translateX(80px)' },
      });
      const graph = createLogicGraph({
        id: 'g-js-mask',
        name: 'JS Mask Sync',
        scope: 'project',
        targetId: null,
        nodes: [ev, act1, act2],
        connections: [
          createLogicConnection({ id: 'c-1', sourceNodeId: ev.id, sourcePortId: 'exec', targetNodeId: act1.id, targetPortId: 'exec' }),
          createLogicConnection({ id: 'c-2', sourceNodeId: act1.id, sourcePortId: 'next', targetNodeId: act2.id, targetPortId: 'exec' }),
        ],
      });

      const { project } = makeProject(
        [rotDynBase, rotDynClipped, jsBase, jsClipped, textBase, clippedText, btn],
        { width: 760, height: 280, logicGraphs: [graph] },
      );

      const html = buildLivePreviewHtml(project);
      const browser = await launchChromiumHtml(html, {
        chromiumBin: chromium,
        profilePrefix: 'folio-mask-audit-js-',
        initialViewport: { width: 760, height: 280 },
      });

      const failures = [];
      try {
        // Before click: check clippedText actually renders red pixels inside (520..660, 20..60)!
        const imgBefore = await capturePng(browser);
        let textRedCount = 0;
        for (let y = 24; y < 56; y += 2) {
          for (let x = 524; x < 640; x += 2) {
            if (isRed(samplePixel(imgBefore, x, y))) textRedCount += 1;
          }
        }
        if (textRedCount < 10) {
          failures.push(`clipped-text disappeared due to clip-path inset height mismatch (red pixels=${textRedCount})`);
        }

        // Click button to move BOTH mask bases +80px right!
        await browser.evalJs(`
          document.querySelector('[data-folio-id="btn-run-dyn"]').click();
          await new Promise((r) => setTimeout(r, 100));
        `);

        const imgAfter = await capturePng(browser);
        const check = (label, x, y, expected) => {
          const px = samplePixel(imgAfter, x, y);
          const ok = expected === 'red' ? isRed(px) : isWhite(px);
          if (!ok) failures.push(`${label} at (${x},${y}): expected ${expected}, got rgba(${px.join(',')})`);
        };

        // js-base moved from (280..360, 40..120) to (360..440, 40..120)
        check('js-base old center clipped after JS move', 310, 80, 'white');
        check('js-base new center revealed after JS move', 400, 80, 'red');
        check('js-base outside new circle corner', 364, 44, 'white');

        // rot-dyn-base had static rotation: 30, then Set Layer set transform: translateX(80px)
        // Its DOM box moved to unrotated (120..200, 40..120) — check top-left corner (125, 45) inside unrotated rect vs rotated diamond!
        // Note: if static 30deg rotation was erroneously kept on the SVG mask while DOM dropped it, (125, 45) is OUTSIDE a 30deg rotated 80x80 square centered at (160, 80)!
        // Wait: distance from (160,80) to (125,45) is (-35,-35). Rotating by -30deg gives x' = -35*0.866 - 35*0.5 = -47.8 -> |x'| > 40 -> OUTSIDE the rotated mask!
        check('rot-dyn-base old position clipped', 60, 80, 'white');
        check('rot-dyn-base new center revealed', 160, 80, 'red');
        check('rot-dyn-base corner matches actual DOM transform (no stale static rotation divergence)', 125, 45, 'red');
      } finally {
        await browser.close();
      }

      expect(failures).toEqual([]);
    },
    30_000,
  );

  it(
    'achieves pixel parity across Main Canvas SVG, Live Preview, and Export HTML/CSS for ellipse, outside, cornerRadii, path, group, nested Frame, Auto Layout, and Component Instance masks',
    async () => {
      expect(chromium).toBeTruthy();

      // Build a shared 840x360 scene exercising all core mask categories
      const ellipseBase = {
        ...createEllipseNode(1),
        id: 'p-ellipse-base',
        name: 'P Ellipse Base',
        x: 20,
        y: 20,
        width: 100,
        height: 100,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const ellipseClipped = {
        ...createRectNode(2),
        id: 'p-ellipse-clipped',
        name: 'P Ellipse Clipped',
        x: 0,
        y: 0,
        width: 140,
        height: 140,
        clipMaskBaseId: 'p-ellipse-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      const outBase = {
        ...createEllipseNode(3),
        id: 'p-out-base',
        name: 'P Out Base',
        x: 180,
        y: 20,
        width: 100,
        height: 100,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const outClipped = {
        ...createRectNode(4),
        id: 'p-out-clipped',
        name: 'P Out Clipped',
        x: 160,
        y: 0,
        width: 140,
        height: 140,
        clipMaskBaseId: 'p-out-base',
        clipMaskMode: 'outside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      const cornerBase = {
        ...createRectNode(5),
        id: 'p-corner-base',
        name: 'P Corner Base',
        x: 340,
        y: 20,
        width: 100,
        height: 100,
        style: {
          fill: '#ffffff',
          stroke: 'none',
          strokeWidth: 0,
          radius: 0,
          cornerRadii: { topLeft: 44, topRight: 0, bottomRight: 0, bottomLeft: 0 },
        },
      };
      const cornerClipped = {
        ...createRectNode(6),
        id: 'p-corner-clipped',
        name: 'P Corner Clipped',
        x: 320,
        y: 0,
        width: 140,
        height: 140,
        clipMaskBaseId: 'p-corner-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      const triBase = {
        ...createTriangleNode(500, 20, 100, 100),
        id: 'p-tri-base',
        name: 'P Tri Base',
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const triClipped = {
        ...createRectNode(7),
        id: 'p-tri-clipped',
        name: 'P Tri Clipped',
        x: 480,
        y: 0,
        width: 140,
        height: 140,
        clipMaskBaseId: 'p-tri-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Nested Frame with Auto Layout + internal masked rect
      const nestedFrame = {
        ...createFrameNode(8),
        id: 'p-nested-frame',
        name: 'P Nested Frame',
        x: 20,
        y: 180,
        width: 160,
        height: 140,
        clipContent: true,
        layout: {
          mode: 'flex',
          direction: 'row',
          gap: 8,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
          justifyContent: 'start',
          alignItems: 'center',
        },
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 12 },
      };
      const nestedMask = {
        ...createEllipseNode(9),
        id: 'p-nested-mask',
        name: 'P Nested Mask',
        parentId: 'p-nested-frame',
        x: 40,
        y: 200,
        width: 100,
        height: 100,
        layoutChild: { position: 'absolute', widthMode: 'fixed', heightMode: 'fixed' },
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const nestedClipped = {
        ...createRectNode(10),
        id: 'p-nested-clipped',
        name: 'P Nested Clipped',
        parentId: 'p-nested-frame',
        x: 40,
        y: 200,
        width: 120,
        height: 100,
        clipMaskBaseId: 'p-nested-mask',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };

      // Component Instance with internal ellipse mask
      const cBase = {
        ...createEllipseNode(11),
        id: 'p-c-base',
        name: 'P C Base',
        x: 10,
        y: 10,
        width: 80,
        height: 80,
        style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
      };
      const cClipped = {
        ...createRectNode(12),
        id: 'p-c-clipped',
        name: 'P C Clipped',
        x: 0,
        y: 0,
        width: 100,
        height: 100,
        clipMaskBaseId: 'p-c-base',
        clipMaskMode: 'inside',
        style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
      };
      const compDef = buildComponentDefinitionFromNodes(
        [cBase, cClipped],
        ['p-c-base', 'p-c-clipped'],
        'ParityMaskComp',
        { id: 'comp-parity-mask', now: '2026-01-01T00:00:00.000Z' },
      );
      if (!compDef) throw new Error('Expected compDef');
      const compInst = createComponentInstance(compDef, 240, 200, 'p-comp-inst');

      const { project, page } = makeProject(
        [
          ellipseBase,
          ellipseClipped,
          outBase,
          outClipped,
          cornerBase,
          cornerClipped,
          triBase,
          triClipped,
          nestedFrame,
          nestedMask,
          nestedClipped,
          compInst,
        ],
        { width: 680, height: 340, components: [compDef] },
      );

      // 1) Main Canvas / SVG Export document
      const svgMarkup = serializeDocumentToSvgString(page.document, project.components, {
        designTokens: project.designTokens,
      });
      const svgHtml = `<!doctype html><html><body style="margin:0;padding:0;background:#ffffff;overflow:hidden;">${svgMarkup}</body></html>`;

      // 2) Live Preview HTML
      const previewHtml = buildLivePreviewHtml(project);

      // 3) Export HTML/CSS (inline actual compiled tokens.css + page CSS from compileProjectCode)
      const compiledBundle = compileFolioProject(project);
      const tokensCss = compiledBundle.files.find((f) => f.path === 'styles/tokens.css')?.content ?? '';
      const pageHtmlFile = compiledBundle.files.find((f) => f.path.endsWith('.html'));
      const pageCssFile = compiledBundle.files.find((f) => f.path.startsWith('styles/') && f.path !== 'styles/tokens.css' && f.path.endsWith('.css'));
      if (!pageHtmlFile || !pageCssFile) throw new Error('Expected exported HTML and CSS files');
      const exportHtml = pageHtmlFile.content
        .replace(/<link[^>]*href="[^"]*tokens\.css"[^>]*>/i, `<style>${tokensCss}</style>`)
        .replace(/<link[^>]*rel="stylesheet"[^>]*>/i, `<style>${pageCssFile.content}</style>`);

      const probePoints = [
        { label: 'ellipse-in center', x: 70, y: 70, expected: 'red' },
        { label: 'ellipse-in corner outside', x: 24, y: 24, expected: 'white' },
        { label: 'ellipse-in outer bleed', x: 4, y: 4, expected: 'white' },
        { label: 'ellipse-out center cutout', x: 230, y: 70, expected: 'white' },
        { label: 'ellipse-out outer visible', x: 168, y: 8, expected: 'red' },
        { label: 'cornerRadii center', x: 390, y: 70, expected: 'red' },
        { label: 'cornerRadii top-left rounded outside', x: 344, y: 24, expected: 'white' },
        { label: 'cornerRadii top-right sharp inside', x: 435, y: 25, expected: 'red' },
        { label: 'triangle inside', x: 550, y: 95, expected: 'red' },
        { label: 'triangle top-left outside', x: 505, y: 30, expected: 'white' },
        { label: 'nested-autolayout inside ellipse', x: 90, y: 250, expected: 'red' },
        { label: 'nested-autolayout corner outside ellipse', x: 44, y: 204, expected: 'white' },
        { label: 'comp-inst inside ellipse', x: 290, y: 250, expected: 'red' },
        { label: 'comp-inst corner outside ellipse', x: 244, y: 204, expected: 'white' },
      ];

      const renderAndSample = async (surfaceName, html) => {
        const browser = await launchChromiumHtml(html, {
          chromiumBin: chromium,
          profilePrefix: `folio-mask-parity-${surfaceName}-`,
          initialViewport: { width: 680, height: 340 },
        });
        try {
          const origin = await browser.evalJs(`
            const el = document.querySelector('main[data-folio-page]') || document.querySelector('svg');
            const r = el ? el.getBoundingClientRect() : { left: 0, top: 0 };
            return { x: r.left, y: r.top };
          `);
          const img = await capturePng(browser);
          return probePoints.map((pt) => {
            const px = samplePixel(img, pt.x + origin.x, pt.y + origin.y);
            const classified = isRed(px) ? 'red' : isWhite(px) ? 'white' : `rgba(${px.join(',')})`;
            return { ...pt, surfaceName, classified, px };
          });
        } finally {
          await browser.close();
        }
      };

      const [svgResults, previewResults, exportResults] = await Promise.all([
        renderAndSample('canvas-svg', svgHtml),
        renderAndSample('live-preview', previewHtml),
        renderAndSample('export-html', exportHtml),
      ]);

      const failures = [];
      for (let i = 0; i < probePoints.length; i += 1) {
        const s = svgResults[i];
        const p = previewResults[i];
        const e = exportResults[i];
        if (s.classified !== s.expected) {
          failures.push(`[MainCanvas SVG] ${s.label} (${s.x},${s.y}): expected ${s.expected}, got ${s.classified}`);
        }
        if (p.classified !== p.expected) {
          failures.push(`[LivePreview] ${p.label} (${p.x},${p.y}): expected ${p.expected}, got ${p.classified}`);
        }
        if (e.classified !== e.expected) {
          failures.push(`[ExportHTML] ${e.label} (${e.x},${e.y}): expected ${e.expected}, got ${e.classified}`);
        }
        if (s.classified !== p.classified || p.classified !== e.classified) {
          failures.push(
            `[Parity mismatch] ${s.label}: SVG=${s.classified}, LivePreview=${p.classified}, Export=${e.classified}`,
          );
        }
      }

      expect(failures).toEqual([]);
    },
    45_000,
  );

  it(
    'prevents unmasked bleed and disappearing clipped layers across State Machine X/Y transitions, Component animated mask bases, Auto Layout flow-wrappers, non-shared Group transforms, and hidden-to-visible mask bases',
    async () => {
      if (!chromium) return;

      // ── 1) State Machine moving BOTH mask base + clipped layer by (+200, +80) AND moving base-only (+180, 0) ──
      {
        const smBothBase = {
          ...createEllipseNode(1),
          id: 'sm-both-base',
          name: 'SM Both Base',
          x: 40,
          y: 40,
          width: 100,
          height: 100,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
        };
        const smBothClip = {
          ...createRectNode(2),
          id: 'sm-both-clip',
          name: 'SM Both Clip',
          x: 40,
          y: 40,
          width: 100,
          height: 100,
          clipMaskBaseId: 'sm-both-base',
          clipMaskMode: 'inside',
          style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
        };
        const smOnlyBase = {
          ...createEllipseNode(3),
          id: 'sm-only-base',
          name: 'SM Only Base',
          x: 40,
          y: 220,
          width: 100,
          height: 100,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
        };
        const smOnlyClip = {
          ...createRectNode(4),
          id: 'sm-only-clip',
          name: 'SM Only Clip',
          x: 20,
          y: 200,
          width: 340,
          height: 140,
          clipMaskBaseId: 'sm-only-base',
          clipMaskMode: 'inside',
          style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
        };

        const { project, page } = makeProject([smBothBase, smBothClip, smOnlyBase, smOnlyClip], {
          width: 500,
          height: 400,
          animations: [
            {
              id: 'clip-sm-moved',
              name: 'SM Moved',
              durationMs: 50,
              loop: false,
              autoplay: false,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              tracks: [
                {
                  id: 'tr-b-x',
                  targetNodeId: 'sm-both-base',
                  property: 'x',
                  keyframes: [{ id: 'k1', timeMs: 0, value: 240, easing: 'linear' }],
                },
                {
                  id: 'tr-b-y',
                  targetNodeId: 'sm-both-base',
                  property: 'y',
                  keyframes: [{ id: 'k2', timeMs: 0, value: 120, easing: 'linear' }],
                },
                {
                  id: 'tr-c-x',
                  targetNodeId: 'sm-both-clip',
                  property: 'x',
                  keyframes: [{ id: 'k3', timeMs: 0, value: 240, easing: 'linear' }],
                },
                {
                  id: 'tr-c-y',
                  targetNodeId: 'sm-both-clip',
                  property: 'y',
                  keyframes: [{ id: 'k4', timeMs: 0, value: 120, easing: 'linear' }],
                },
                {
                  id: 'tr-ob-x',
                  targetNodeId: 'sm-only-base',
                  property: 'x',
                  keyframes: [{ id: 'k5', timeMs: 0, value: 220, easing: 'linear' }],
                },
              ],
            },
          ],
        });
        project.animations[0].pageId = page.id;
        project.stateMachines = [
          {
            id: 'sm-xy',
            name: 'XY Machine',
            pageId: page.id,
            enabled: true,
            defaultStateId: 'st-moved',
            exitBehavior: 'hold-last-pose',
            parameters: [],
            states: [{ id: 'st-moved', name: 'Moved', clipId: 'clip-sm-moved', speed: 1, playbackMode: 'once' }],
            transitions: [],
          },
        ];

        const html = buildLivePreviewHtml(project, page.id);
        const browser = await launchChromiumHtml(html, {
          chromiumBin: chromium,
          profilePrefix: 'folio-mask-sm-xy-',
          initialViewport: { width: 500, height: 400 },
        });
        try {
          await new Promise((r) => setTimeout(r, 120));
          const img = await capturePng(browser);
          // Moved both: center of moved ellipse (290, 170) MUST be red (did NOT disappear!), corner (244, 124) white, old pos (90, 90) white
          expect(isRed(samplePixel(img, 290, 170))).toBe(true);
          expect(isWhite(samplePixel(img, 244, 124))).toBe(true);
          expect(isWhite(samplePixel(img, 90, 90))).toBe(true);
          // Moved base-only: new mask center (270, 270) MUST be red, old mask center (90, 270) MUST be white
          expect(isRed(samplePixel(img, 270, 270))).toBe(true);
          expect(isWhite(samplePixel(img, 90, 270))).toBe(true);
        } finally {
          await browser.close();
        }
      }

      // ── 2) Component Instance CSS animation moving mask base X from 20 -> 180 ──
      {
        const compBase = {
          ...createEllipseNode(10),
          id: 'c-base',
          name: 'Comp Base',
          x: 20,
          y: 20,
          width: 80,
          height: 80,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
        };
        const compClip = {
          ...createRectNode(11),
          id: 'c-clip',
          name: 'Comp Clip',
          x: 0,
          y: 0,
          width: 300,
          height: 120,
          clipMaskBaseId: 'c-base',
          clipMaskMode: 'inside',
          style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
        };
        const compDef = {
          ...buildComponentDefinitionFromNodes([compBase, compClip], ['c-base', 'c-clip'], 'Anim MB'),
          document: { width: 300, height: 120, nodes: [compBase, compClip] },
          animations: [
            {
              id: 'c-move-base',
              name: 'Move Comp Base',
              durationMs: 40,
              loop: false,
              autoplay: true,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              tracks: [
                {
                  id: 'ct-x',
                  targetNodeId: 'c-base',
                  property: 'x',
                  keyframes: [
                    { id: 'ck1', timeMs: 0, value: 20, easing: 'linear' },
                    { id: 'ck2', timeMs: 40, value: 180, easing: 'linear' },
                  ],
                },
              ],
            },
          ],
        };
        const inst = createComponentInstance(compDef, { id: 'inst-mb', x: 20, y: 20, width: 300, height: 120 });
        const { project, page } = makeProject([inst], {
          width: 400,
          height: 200,
          components: [compDef],
        });
        const html = buildLivePreviewHtml(project, page.id);
        const browser = await launchChromiumHtml(html, {
          chromiumBin: chromium,
          profilePrefix: 'folio-mask-comp-anim-',
          initialViewport: { width: 400, height: 200 },
        });
        try {
          await new Promise((r) => setTimeout(r, 150));
          const img = await capturePng(browser);
          // New mask center = inst(20) + 180 + 40 = 240, y = 20 + 20 + 40 = 80
          expect(isRed(samplePixel(img, 240, 80))).toBe(true);
          // Old mask center = inst(20) + 20 + 40 = 80, y = 80 -> must be white (mask moved!)
          expect(isWhite(samplePixel(img, 80, 80))).toBe(true);
        } finally {
          await browser.close();
        }
      }

      // ── 3) Auto-Layout flow-wrapper + Non-shared Group transform + Hidden-to-Visible mask base ──
      {
        // A: Auto-Layout flex row where clipped rect translates -100px into sibling ellipse mask base
        const alFrame = {
          ...createFrameNode(20),
          id: 'al-frame',
          name: 'AL Frame',
          x: 40,
          y: 20,
          width: 240,
          height: 120,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0, radius: 0 },
          layout: {
            mode: 'flex',
            direction: 'row',
            gap: 0,
            padding: { top: 10, right: 10, bottom: 10, left: 10 },
            alignItems: 'start',
            justifyContent: 'start',
          },
        };
        const alBase = {
          ...createEllipseNode(21),
          id: 'al-base',
          parentId: 'al-frame',
          name: 'AL Base',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
        };
        const alClip = {
          ...createRectNode(22),
          id: 'al-clip',
          parentId: 'al-frame',
          name: 'AL Clip',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          clipMaskBaseId: 'al-base',
          clipMaskMode: 'inside',
          style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
        };

        // B: Non-shared parent Group moving +200px away from stationary out-base (must NOT bleed!)
        const outBase = {
          ...createEllipseNode(23),
          id: 'out-base',
          name: 'Out Base',
          x: 40,
          y: 170,
          width: 100,
          height: 100,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
        };
        const gChild = {
          id: 'g-child',
          type: 'group',
          name: 'Child Group',
          x: 40,
          y: 170,
          width: 100,
          height: 100,
          rotation: 0,
          opacity: 1,
          visible: true,
          locked: false,
          style: { fill: 'transparent', stroke: 'none', strokeWidth: 0 },
        };
        const inClip = {
          ...createRectNode(24),
          id: 'in-clip',
          parentId: 'g-child',
          name: 'In Clip',
          x: 40,
          y: 170,
          width: 100,
          height: 100,
          clipMaskBaseId: 'out-base',
          clipMaskMode: 'inside',
          style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
        };

        // C: Hidden-initially mask base revealed via Set Layer -> Visible: show
        const hidBase = {
          ...createEllipseNode(25),
          id: 'hid-base',
          name: 'Hidden Base',
          x: 340,
          y: 20,
          width: 100,
          height: 100,
          visible: false,
          style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
        };
        const hidClip = {
          ...createRectNode(26),
          id: 'hid-clip',
          name: 'Hidden Clip',
          x: 340,
          y: 20,
          width: 100,
          height: 100,
          clipMaskBaseId: 'hid-base',
          clipMaskMode: 'inside',
          style: { fill: '#ff0000', stroke: 'none', strokeWidth: 0, radius: 0 },
        };

        const btn = {
          ...createRectNode(27),
          id: 'btn-run-all',
          name: 'Run All',
          x: 460,
          y: 280,
          width: 30,
          height: 30,
          style: { fill: '#0000ff', stroke: 'none', strokeWidth: 0, radius: 0 },
        };

        const ev = createLogicNode({ id: 'ev-all', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: 'btn-run-all' } });
        const actAl = createLogicNode({ id: 'act-al', type: 'action.set-layer', x: 160, y: 0, data: { targetNodeId: 'al-clip', property: 'transform', transform: 'translate(-100px, 0px)' } });
        const actGrp = createLogicNode({ id: 'act-grp', type: 'action.set-layer', x: 320, y: 0, data: { targetNodeId: 'g-child', property: 'transform', transform: 'translate(200px, 0px)' } });
        const actShow = createLogicNode({ id: 'act-show', type: 'action.set-layer', x: 480, y: 0, data: { targetNodeId: 'hid-base', property: 'visible', visibleMode: 'show' } });
        const graph = createLogicGraph({
          id: 'g-all-fixes',
          name: 'All Fixes',
          scope: 'project',
          targetId: null,
          nodes: [ev, actAl, actGrp, actShow],
          connections: [
            createLogicConnection({ id: 'ca1', sourceNodeId: 'ev-all', sourcePortId: 'exec', targetNodeId: 'act-al', targetPortId: 'exec' }),
            createLogicConnection({ id: 'ca2', sourceNodeId: 'act-al', sourcePortId: 'next', targetNodeId: 'act-grp', targetPortId: 'exec' }),
            createLogicConnection({ id: 'ca3', sourceNodeId: 'act-grp', sourcePortId: 'next', targetNodeId: 'act-show', targetPortId: 'exec' }),
          ],
        });

        const { project, page } = makeProject(
          [alFrame, alBase, alClip, outBase, gChild, inClip, hidBase, hidClip, btn],
          { width: 520, height: 340, logicGraphs: [graph] },
        );
        const html = buildLivePreviewHtml(project, page.id);
        const browser = await launchChromiumHtml(html, {
          chromiumBin: chromium,
          profilePrefix: 'folio-mask-all-fixes-',
          initialViewport: { width: 520, height: 340 },
        });
        try {
          // Before click: hid-clip MUST be hidden (white at 390, 70), in-clip inside out-base MUST be red (90, 220)
          const beforeImg = await capturePng(browser);
          expect(isWhite(samplePixel(beforeImg, 390, 70))).toBe(true);
          expect(isRed(samplePixel(beforeImg, 90, 220))).toBe(true);

          // Trigger all three actions
          await browser.evalJs(`document.querySelector('[data-folio-id="btn-run-all"]')?.click();`);
          await new Promise((r) => setTimeout(r, 120));

          const afterImg = await capturePng(browser);
          // A) Auto-Layout flow-wrapper: al-clip moved -100px into al-base (50..150, 30..130) -> center (100, 80) MUST be red, corner (54, 34) white!
          expect(isRed(samplePixel(afterImg, 100, 80))).toBe(true);
          expect(isWhite(samplePixel(afterImg, 54, 34))).toBe(true);

          // B) Non-shared Group moved +200px (240..340, 170..270) outside stationary out-base -> MUST NOT bleed (290, 220 white)!
          expect(isWhite(samplePixel(afterImg, 290, 220))).toBe(true);
          expect(isWhite(samplePixel(afterImg, 90, 220))).toBe(true);

          // C) Hidden-initially mask base revealed -> center (390, 70) MUST be red, corner (344, 24) white!
          expect(isRed(samplePixel(afterImg, 390, 70))).toBe(true);
          expect(isWhite(samplePixel(afterImg, 344, 24))).toBe(true);
        } finally {
          await browser.close();
        }
      }
    },
    45_000,
  );
});

