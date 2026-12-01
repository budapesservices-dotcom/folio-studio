import { describe, expect, it } from 'vitest';
import {
  buildComponentDefinitionFromNodes,
  createComponentInstance,
} from '../src/core/document/components';
import {
  createFrameNode,
  createInitialProject,
  createRectNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import {
  createAnimationClip,
  evaluateComponentDocumentAtTime,
  evaluateDocumentClipsAtTime,
} from '../src/engines/animation';
import { buildLivePreviewHtml } from '../src/engines/codegen';
import { findChromium, launchChromiumHtml } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

function makeProject(nodes, width = 800, height = 560) {
  const project = createInitialProject();
  const page = getActivePage(project);
  page.document.width = width;
  page.document.height = height;
  page.document.background = '#FFFFFF';
  page.document.nodes = nodes;
  project.animations = [];
  project.components = [];
  return { project, page };
}

function makeClip(id, pageId, name, durationMs, loop, autoplay = true) {
  return createAnimationClip({
    id,
    pageId,
    name,
    durationMs,
    loop,
    autoplay,
  });
}

function addKeyframes(clip, targetNodeId, property, kfs) {
  return {
    ...clip,
    tracks: [
      ...clip.tracks,
      {
        id: `tr-${clip.id}-${targetNodeId}-${property}`,
        targetNodeId,
        property,
        keyframes: kfs.map((kf, idx) => ({
          id: `kf-${clip.id}-${targetNodeId}-${property}-${idx}`,
          timeMs: kf.timeMs,
          value: kf.value,
          easing: kf.easing ?? 'linear',
        })),
      },
    ],
  };
}

/**
 * Seeks all Web Animations in the document to `timeMs` (paused deterministically),
 * forces style & layout flush, and reads exact computed DOMMatrix TRS components
 * + bounding client rect for each requested `[data-folio-id]` node.
 */
async function sampleDomNodesAtTime(browser, nodeIds, timeMs) {
  return browser.evalJs(`
    const ids = ${JSON.stringify(nodeIds)};
    const targetMs = ${JSON.stringify(timeMs)};
    for (const anim of document.getAnimations()) {
      anim.pause();
      anim.currentTime = targetMs;
    }
    // Force style/layout flush after seeking animations
    document.body.getBoundingClientRect();

    const canvas = document.querySelector('[data-folio-canvas], main') || document.body;
    const canvasStyle = getComputedStyle(canvas);
    const canvasRect = canvas.getBoundingClientRect();
    const canvasZoom = Number.parseFloat(canvasStyle.zoom || '1') || 1;
    const canvasOffsetWidth = canvas.offsetWidth || canvasRect.width;
    const canvasScaleX = canvasOffsetWidth > 0 ? canvasRect.width / canvasOffsetWidth : 1;
    const out = {};
    for (const id of ids) {
      const el = document.querySelector('[data-folio-id="' + CSS.escape(id) + '"]');
      if (!el) {
        out[id] = null;
        continue;
      }
      const cs = getComputedStyle(el);
      const rect = el.getBoundingClientRect();
      const m = new DOMMatrix(cs.transform === 'none' ? '' : cs.transform);
      // Extract 2D TRS from DOMMatrix: [a, b, c, d, e, f]
      const scaleX = Math.hypot(m.a, m.b);
      const scaleY = Math.hypot(m.c, m.d);
      const rotDeg = (Math.atan2(m.b, m.a) * 180) / Math.PI;
      out[id] = {
        centerX: rect.left - canvasRect.left + rect.width / 2,
        centerY: rect.top - canvasRect.top + rect.height / 2,
        rectWidth: rect.width,
        rectHeight: rect.height,
        tx: m.e,
        ty: m.f,
        rotDeg,
        scaleX,
        scaleY,
        animCount: el.getAnimations().length,
        matchCount: document.querySelectorAll('[data-folio-id="' + CSS.escape(id) + '"]').length,
      };
    }
    return {
      userAgent: navigator.userAgent,
      viewport: {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        clientWidth: document.documentElement.clientWidth,
        devicePixelRatio: window.devicePixelRatio,
      },
      canvasMetrics: {
        zoom: canvasZoom,
        transform: canvasStyle.transform,
        offsetWidth: canvasOffsetWidth,
        rectWidth: canvasRect.width,
        scaleX: canvasScaleX,
      },
      nodes: out,
    };
  `);
}

describe('Real Chromium Verification — CSS @property Multi-Clip Transform Composition', () => {
  it(
    'verifies Kasus A, B, C, D, E, static rotation, Motion Path + scale, and zero DOM wrappers in real Chromium with exact Canvas parity',
    async () => {
      expect(chromium).toBeTruthy();

      // --- Build ONE unified multi-scenario document so Chromium evaluates every case cleanly ---
      // Kasus A: Clip 1 (x), Clip 2 (rotation), Clip 3 (scale) simultaneously on `node-a`
      const nodeA = {
        ...createRectNode(1),
        id: 'node-a',
        name: 'Kasus A',
        x: 60,
        y: 60,
        width: 80,
        height: 40,
        rotation: 0,
      };

      // Kasus B: Independent durations/loops/easings (1s x ease-out loop, 2s rot ease-in-out non-loop, 3s scale linear loop)
      const nodeB = {
        ...createRectNode(2),
        id: 'node-b',
        name: 'Kasus B',
        x: 60,
        y: 160,
        width: 60,
        height: 60,
        rotation: 0,
      };

      // Kasus C: Conflict on X (clip-c1: 60->160 + rot 0->90; clip-c2: 60->300) -> last-clip-wins on X, rot survives!
      const nodeC = {
        ...createRectNode(3),
        id: 'node-c',
        name: 'Kasus C',
        x: 60,
        y: 260,
        width: 60,
        height: 40,
        rotation: 0,
      };

      // Kasus D: Hierarchy — parent moves X (+120), Child A rotates (0->90), Child B static (follows parent, 0 double transform)
      const parentD = {
        ...createFrameNode(4),
        id: 'parent-d',
        name: 'Parent D',
        x: 80,
        y: 360,
        width: 240,
        height: 120,
      };
      const childDA = {
        ...createRectNode(5),
        id: 'child-d-a',
        name: 'Child D-A',
        parentId: parentD.id,
        x: 100,
        y: 380,
        width: 50,
        height: 50,
      };
      const childDB = {
        ...createRectNode(6),
        id: 'child-d-b',
        name: 'Child D-B',
        parentId: parentD.id,
        x: 200,
        y: 390,
        width: 60,
        height: 40,
      };

      // Bonus F1: Static rotation (30deg) + separate X clip & Y clip (no double rotation, X+Y compose!)
      const nodeStaticRot = {
        ...createRectNode(7),
        id: 'node-static-rot',
        name: 'Static Rot XY',
        x: 420,
        y: 60,
        width: 60,
        height: 40,
        rotation: 30,
      };

      // Bonus F2: Motion Path (autoOrient: false) + separate Scale clip
      const nodeMp = {
        ...createRectNode(8),
        id: 'node-mp',
        name: 'MP + Scale',
        x: 420,
        y: 180,
        width: 40,
        height: 40,
        rotation: 0,
      };

      // Kasus E: Two sibling Component Instances sharing identical source clip IDs (3 multi-transform clips)
      const badgeRect = {
        ...createRectNode(9),
        id: 'comp-badge-rect',
        name: 'Badge Rect',
        x: 10,
        y: 10,
        width: 40,
        height: 40,
      };
      const rawComp = {
        ...buildComponentDefinitionFromNodes([badgeRect], [badgeRect.id], 'Spinning Badge'),
        id: 'comp-multi',
      };
      const compChildId = rawComp.document.nodes[0].id;
      const baseCompX = rawComp.document.nodes[0].x;

      let compClipX = makeClip('shared-x', rawComp.id, 'Shared X', 1000, true, true);
      compClipX = addKeyframes(compClipX, compChildId, 'x', [
        { timeMs: 0, value: baseCompX, easing: 'linear' },
        { timeMs: 1000, value: baseCompX + 60, easing: 'linear' },
      ]);

      let compClipRot = makeClip('shared-rot', rawComp.id, 'Shared Rot', 2000, true, true);
      compClipRot = addKeyframes(compClipRot, compChildId, 'rotation', [
        { timeMs: 0, value: 0, easing: 'linear' },
        { timeMs: 2000, value: 180, easing: 'linear' },
      ]);

      let compClipScale = makeClip('shared-scale', rawComp.id, 'Shared Scale', 1000, true, true);
      compClipScale = addKeyframes(compClipScale, compChildId, 'scale', [
        { timeMs: 0, value: 1, easing: 'linear' },
        { timeMs: 1000, value: 1.5, easing: 'linear' },
      ]);

      const compDef = {
        ...rawComp,
        animations: [compClipX, compClipRot, compClipScale],
      };

      const inst1 = {
        ...createComponentInstance(compDef, 440, 340),
        id: 'inst-one',
      };
      const inst2 = {
        ...createComponentInstance(compDef, 600, 340),
        id: 'inst-two',
      };

      const { project, page } = makeProject([
        nodeA,
        nodeB,
        nodeC,
        parentD,
        childDA,
        childDB,
        nodeStaticRot,
        nodeMp,
        inst1,
        inst2,
      ]);
      project.components = [compDef];

      // Build page clips
      let clipAX = makeClip('clip-a-x', page.id, 'A X', 1000, true, true);
      clipAX = addKeyframes(clipAX, nodeA.id, 'x', [
        { timeMs: 0, value: 60, easing: 'linear' },
        { timeMs: 1000, value: 260, easing: 'linear' },
      ]);

      let clipARot = makeClip('clip-a-rot', page.id, 'A Rot', 1000, true, true);
      clipARot = addKeyframes(clipARot, nodeA.id, 'rotation', [
        { timeMs: 0, value: 0, easing: 'linear' },
        { timeMs: 1000, value: 90, easing: 'linear' },
      ]);

      let clipAScale = makeClip('clip-a-scale', page.id, 'A Scale', 1000, true, true);
      clipAScale = addKeyframes(clipAScale, nodeA.id, 'scale', [
        { timeMs: 0, value: 1, easing: 'linear' },
        { timeMs: 1000, value: 2, easing: 'linear' },
      ]);

      let clipBX = makeClip('clip-b-x', page.id, 'B X 1s', 1000, true, true);
      clipBX = addKeyframes(clipBX, nodeB.id, 'x', [
        { timeMs: 0, value: 60, easing: 'linear' },
        { timeMs: 1000, value: 260, easing: 'ease-out' },
      ]);

      let clipBRot = makeClip('clip-b-rot', page.id, 'B Rot 2s', 2000, false, true);
      clipBRot = addKeyframes(clipBRot, nodeB.id, 'rotation', [
        { timeMs: 0, value: 0, easing: 'linear' },
        { timeMs: 2000, value: 180, easing: 'ease-in-out' },
      ]);

      let clipBScale = makeClip('clip-b-scale', page.id, 'B Scale 3s', 3000, true, true);
      clipBScale = addKeyframes(clipBScale, nodeB.id, 'scale', [
        { timeMs: 0, value: 1, easing: 'linear' },
        { timeMs: 3000, value: 1.6, easing: 'linear' },
      ]);

      let clipC1 = makeClip('clip-c-1', page.id, 'C First', 1000, false, true);
      clipC1 = addKeyframes(clipC1, nodeC.id, 'x', [
        { timeMs: 0, value: 60, easing: 'linear' },
        { timeMs: 1000, value: 160, easing: 'linear' },
      ]);
      clipC1 = addKeyframes(clipC1, nodeC.id, 'rotation', [
        { timeMs: 0, value: 0, easing: 'linear' },
        { timeMs: 1000, value: 90, easing: 'linear' },
      ]);

      let clipC2 = makeClip('clip-c-2', page.id, 'C Second', 1000, false, true);
      clipC2 = addKeyframes(clipC2, nodeC.id, 'x', [
        { timeMs: 0, value: 60, easing: 'linear' },
        { timeMs: 1000, value: 300, easing: 'linear' },
      ]);

      let clipDParent = makeClip('clip-d-parent', page.id, 'D Parent', 1000, false, true);
      clipDParent = addKeyframes(clipDParent, parentD.id, 'x', [
        { timeMs: 0, value: 80, easing: 'linear' },
        { timeMs: 1000, value: 200, easing: 'linear' },
      ]);

      let clipDChildA = makeClip('clip-d-child-a', page.id, 'D Child A', 1000, false, true);
      clipDChildA = addKeyframes(clipDChildA, childDA.id, 'rotation', [
        { timeMs: 0, value: 0, easing: 'linear' },
        { timeMs: 1000, value: 90, easing: 'linear' },
      ]);

      let clipStaticX = makeClip('clip-static-x', page.id, 'Static X', 1000, false, true);
      clipStaticX = addKeyframes(clipStaticX, nodeStaticRot.id, 'x', [
        { timeMs: 0, value: 420, easing: 'linear' },
        { timeMs: 1000, value: 520, easing: 'linear' },
      ]);

      let clipStaticY = makeClip('clip-static-y', page.id, 'Static Y', 1000, false, true);
      clipStaticY = addKeyframes(clipStaticY, nodeStaticRot.id, 'y', [
        { timeMs: 0, value: 60, easing: 'linear' },
        { timeMs: 1000, value: 120, easing: 'linear' },
      ]);

      const clipMp = {
        ...makeClip('clip-mp-path', page.id, 'MP Path', 1000, false, true),
        motionPaths: [
          {
            id: 'mp-browser-1',
            targetNodeId: nodeMp.id,
            points: [
              { id: 'pt-b-1', x: 440, y: 200, pointType: 'corner' },
              { id: 'pt-b-2', x: 560, y: 200, pointType: 'corner' },
            ],
            closed: false,
            autoOrient: false,
            orientOffsetDeg: 0,
            startPct: 0,
            endPct: 100,
            offsetPx: 0,
            reverse: false,
            constantSpeed: true,
            loopMode: 'none',
          },
        ],
      };

      let clipMpScale = makeClip('clip-mp-scale', page.id, 'MP Scale', 1000, false, true);
      clipMpScale = addKeyframes(clipMpScale, nodeMp.id, 'scale', [
        { timeMs: 0, value: 1, easing: 'linear' },
        { timeMs: 1000, value: 2, easing: 'linear' },
      ]);

      project.animations = [
        clipAX,
        clipARot,
        clipAScale,
        clipBX,
        clipBRot,
        clipBScale,
        clipC1,
        clipC2,
        clipDParent,
        clipDChildA,
        clipStaticX,
        clipStaticY,
        clipMp,
        clipMpScale,
      ];

      const html = buildLivePreviewHtml(project, {
        pageId: page.id,
        includeCustomScripts: false,
      });

      const scopedChild1 = `inst-one__${compChildId}`;
      const scopedChild2 = `inst-two__${compChildId}`;
      const trackedIds = [
        nodeA.id,
        nodeB.id,
        nodeC.id,
        parentD.id,
        childDA.id,
        childDB.id,
        nodeStaticRot.id,
        nodeMp.id,
        scopedChild1,
        scopedChild2,
      ];

      const browser = await launchChromiumHtml(html, {
        initialViewport: { width: 800, height: 640 },
      });
      try {
        // --- Sample 1: t = 500ms ---
        const sample500 = await sampleDomNodesAtTime(browser, trackedIds, 500);
        expect(sample500.userAgent).toContain('Chrome');
        console.info('[motion-browser-test] Chromium UA:', sample500.userAgent);

        // Diagnostic assertions: viewport matches 800x640 design scale (1:1, no responsive zoom distortion)
        expect(sample500.viewport.innerWidth).toBe(800);
        expect(sample500.viewport.innerHeight).toBe(640);
        expect(sample500.viewport.clientWidth).toBe(800);
        expect(sample500.canvasMetrics.zoom).toBeCloseTo(1, 4);
        expect(sample500.canvasMetrics.transform).toBe('none');
        expect(sample500.canvasMetrics.offsetWidth).toBeCloseTo(page.document.width, 1);
        expect(sample500.canvasMetrics.rectWidth).toBeCloseTo(page.document.width, 1);
        expect(sample500.canvasMetrics.scaleX).toBeCloseTo(1, 4);

        const canvas500 = evaluateDocumentClipsAtTime(page.document, project.animations, 500);
        const canvasById500 = new Map(canvas500.nodes.map((n) => [n.id, n]));

        // Kasus A at t = 500ms: tx=+100, rot=45deg, scale=1.5 simultaneously, 0 extra wrappers!
        const domA = sample500.nodes[nodeA.id];
        const canA = canvasById500.get(nodeA.id);
        expect(domA.matchCount).toBe(1);
        expect(domA.animCount).toBe(3);
        expect(domA.tx).toBeCloseTo(100, 1);
        expect(domA.rotDeg).toBeCloseTo(45, 1);
        expect(domA.scaleX).toBeCloseTo(1.5, 2);
        expect(domA.scaleY).toBeCloseTo(1.5, 2);
        expect(domA.centerX).toBeCloseTo(canA.x + canA.width / 2, 1);
        expect(domA.centerY).toBeCloseTo(canA.y + canA.height / 2, 1);

        // Kasus C at t = 500ms: clip-c-2 wins X (dx=+120, centerX=210), clip-c-1 rotation survives (45deg)!
        const domC = sample500.nodes[nodeC.id];
        const canC = canvasById500.get(nodeC.id);
        expect(domC.tx).toBeCloseTo(120, 1);
        expect(domC.rotDeg).toBeCloseTo(45, 1);
        expect(domC.centerX).toBeCloseTo(canC.x + canC.width / 2, 1);
        expect(domC.centerY).toBeCloseTo(canC.y + canC.height / 2, 1);

        // Kasus D at t = 500ms: parent dx=+60, childA follows parent (+60) AND rotates 45deg, childB follows parent (+60) with 0 double transform!
        const domParentD = sample500.nodes[parentD.id];
        const domChildDA = sample500.nodes[childDA.id];
        const domChildDB = sample500.nodes[childDB.id];
        const canParentD = canvasById500.get(parentD.id);
        const canChildDA = canvasById500.get(childDA.id);
        const canChildDB = canvasById500.get(childDB.id);
        expect(domParentD.centerX).toBeCloseTo(canParentD.x + canParentD.width / 2, 1);
        expect(domChildDA.centerX).toBeCloseTo(canChildDA.x + canChildDA.width / 2, 1);
        expect(domChildDA.centerY).toBeCloseTo(canChildDA.y + canChildDA.height / 2, 1);
        expect(domChildDA.rotDeg).toBeCloseTo(45, 1);
        expect(domChildDB.centerX).toBeCloseTo(canChildDB.x + canChildDB.width / 2, 1);
        expect(domChildDB.centerY).toBeCloseTo(canChildDB.y + canChildDB.height / 2, 1);
        expect(domChildDB.rotDeg).toBeCloseTo(0, 1);

        // Bonus F1: Static rotation 30deg preserved while X (+50) and Y (+30) compose independently!
        const domSR = sample500.nodes[nodeStaticRot.id];
        const canSR = canvasById500.get(nodeStaticRot.id);
        expect(domSR.tx).toBeCloseTo(50, 1);
        expect(domSR.ty).toBeCloseTo(30, 1);
        expect(domSR.rotDeg).toBeCloseTo(30, 1);
        expect(domSR.centerX).toBeCloseTo(canSR.x + canSR.width / 2, 1);
        expect(domSR.centerY).toBeCloseTo(canSR.y + canSR.height / 2, 1);

        // Bonus F2: Motion Path (dx=+60) + separate Scale clip (scale=1.5) compose cleanly!
        const domMp = sample500.nodes[nodeMp.id];
        const canMp = canvasById500.get(nodeMp.id);
        expect(domMp.scaleX).toBeCloseTo(1.5, 2);
        expect(domMp.centerX).toBeCloseTo(canMp.x + canMp.width / 2, 1);
        expect(domMp.centerY).toBeCloseTo(canMp.y + canMp.height / 2, 1);

        // Kasus E: Both sibling Component Instances compose X (+30), Rot (45deg), Scale (1.25) independently without cross-instance leakage!
        const evalComp500 = evaluateComponentDocumentAtTime(compDef.document, compDef.animations, 500);
        const evalBadge = evalComp500.nodes[0];
        const domI1 = sample500.nodes[scopedChild1];
        const domI2 = sample500.nodes[scopedChild2];
        expect(domI1.animCount).toBe(3);
        expect(domI2.animCount).toBe(3);
        expect(domI1.tx).toBeCloseTo(30, 1);
        expect(domI1.rotDeg).toBeCloseTo(45, 1);
        expect(domI1.scaleX).toBeCloseTo(1.25, 2);
        expect(domI2.tx).toBeCloseTo(30, 1);
        expect(domI2.rotDeg).toBeCloseTo(45, 1);
        expect(domI2.scaleX).toBeCloseTo(1.25, 2);
        // Verify inst2 stays strictly at its own offset (+160px right of inst1)
        expect(domI2.centerX - domI1.centerX).toBeCloseTo(160, 1);
        expect(evalBadge.rotation).toBeCloseTo(45, 1);

        // --- Sample 2: t = 2500ms for Kasus B (1s loop + 2s non-loop holding 180deg + 3s loop at scale 1.5) ---
        const sample2500 = await sampleDomNodesAtTime(browser, [nodeB.id], 2500);
        const canvas2500 = evaluateDocumentClipsAtTime(page.document, project.animations, 2500);
        const canB2500 = canvas2500.nodes.find((n) => n.id === nodeB.id);
        const domB2500 = sample2500.nodes[nodeB.id];

        // Allow small cubic-bezier solver delta (~2px) between CSS engine and JS solver
        expect(Math.abs(domB2500.centerX - (canB2500.x + canB2500.width / 2))).toBeLessThan(2.5);
        // 180deg in atan2 can read +180 or -180 -> check |rotDeg|
        expect(Math.abs(domB2500.rotDeg)).toBeCloseTo(180, 1);
        expect(domB2500.scaleX).toBeCloseTo(1.5, 2);
        expect(domB2500.scaleY).toBeCloseTo(1.5, 2);

        // --- Sample 2b: Verify React TSX Component.css specificity (0,2,0) cannot override composed component child transform ---
        await browser.evalJs(`
          const style = document.createElement('style');
          style.textContent = '.react-sim-comp .react-sim-child { transform: rotate(30deg); }';
          // Insert BEFORE the compiled page animation stylesheet just like React TSX imports Component.css before page.css
          document.head.insertBefore(style, document.head.firstChild);
          const compWrap = document.querySelector('[data-folio-component="comp-multi"]');
          const compChild = document.querySelector('[data-folio-id="${scopedChild1}"]');
          if (compWrap) compWrap.classList.add('react-sim-comp');
          if (compChild) compChild.classList.add('react-sim-child');
        `);
        const reactCascade500 = await sampleDomNodesAtTime(browser, [scopedChild1], 500);
        expect(reactCascade500.nodes[scopedChild1].tx).toBeCloseTo(30, 1);
        expect(reactCascade500.nodes[scopedChild1].rotDeg).toBeCloseTo(45, 1);
        expect(reactCascade500.nodes[scopedChild1].scaleX).toBeCloseTo(1.25, 2);

        // --- Sample 3: Verify `prefers-reduced-motion: reduce` disables animations cleanly in Chromium ---
        await browser.send('Emulation.setEmulatedMedia', {
          features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
        });
        const reducedSample = await sampleDomNodesAtTime(browser, [nodeA.id, nodeStaticRot.id], 500);
        expect(reducedSample.nodes[nodeA.id].animCount).toBe(0);
        expect(reducedSample.nodes[nodeA.id].tx).toBeCloseTo(0, 1);
        expect(reducedSample.nodes[nodeA.id].rotDeg).toBeCloseTo(0, 1);
        expect(reducedSample.nodes[nodeA.id].scaleX).toBeCloseTo(1, 2);
        // Static rotation still holds cleanly under reduced motion!
        expect(reducedSample.nodes[nodeStaticRot.id].rotDeg).toBeCloseTo(30, 1);
      } finally {
        await browser.close();
      }
    },
    45000,
  );
});
