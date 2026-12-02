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
import type {
  AnimationClip,
  FolioDocument,
  FolioPage,
  FolioProjectV2,
  RectNode,
} from '../src/core/document/types';
import { serializeDocumentToSvgString } from '../src/app/visualExport';
import {
  buildNodeSvgSmilAnimationsForClips,
  compilePageAnimationsCss,
  createAnimationClip,
  evaluateClipsAtTime,
  evaluateComponentDocumentAtTime,
  evaluateDocumentClipsAtTime,
} from '../src/engines/animation';
import {
  exportMotionAnimation,
  resolveActiveExportPageClips,
} from '../src/engines/animation/videoExport';
import {
  buildLivePreviewHtml,
  compileFolioProject,
} from '../src/engines/codegen';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';

function makeBaseProject(nodes: FolioDocument['nodes'], width = 800, height = 600): {
  project: FolioProjectV2;
  page: FolioPage;
} {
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

function makeClip(
  id: string,
  pageId: string,
  name: string,
  durationMs: number,
  loop: boolean,
  autoplay = true,
): AnimationClip {
  return createAnimationClip({
    id,
    pageId,
    name,
    durationMs,
    loop,
    autoplay,
  });
}

function addKeyframes(
  clip: AnimationClip,
  targetNodeId: string,
  property: AnimationClip['tracks'][number]['property'],
  kfs: Array<{ timeMs: number; value: number | string; easing?: AnimationClip['tracks'][number]['keyframes'][number]['easing'] }>,
): AnimationClip {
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

function extractKeyframesBlock(css: string, keyframesName: string): string {
  const marker = `@keyframes ${keyframesName} {`;
  const start = css.indexOf(marker);
  if (start === -1) return '';
  const end = css.indexOf('\n}', start);
  return end === -1 ? css.slice(start) : css.slice(start, end + 2);
}

describe('Phase 1 Final Parity — CSS Transform Composition & Cross-Runtime Consistency', () => {
  it('Kasus A: composes separate X, Rotation, and Scale clips simultaneously via typed @property without clobbering or extra DOM wrappers', async () => {
    const box: RectNode = {
      ...createRectNode(1),
      id: 'hero-box',
      name: 'Hero Box',
      x: 100,
      y: 120,
      width: 80,
      height: 60,
      rotation: 0,
    };
    const { project, page } = makeBaseProject([box]);

    let clipX = makeClip('clip-x', page.id, 'Move X', 1000, true, true);
    clipX = addKeyframes(clipX, box.id, 'x', [
      { timeMs: 0, value: 100, easing: 'linear' },
      { timeMs: 1000, value: 300, easing: 'linear' },
    ]);

    let clipRot = makeClip('clip-rot', page.id, 'Spin', 1000, true, true);
    clipRot = addKeyframes(clipRot, box.id, 'rotation', [
      { timeMs: 0, value: 0, easing: 'linear' },
      { timeMs: 1000, value: 90, easing: 'linear' },
    ]);

    let clipScale = makeClip('clip-scale', page.id, 'Pulse', 1000, true, true);
    clipScale = addKeyframes(clipScale, box.id, 'scale', [
      { timeMs: 0, value: 1, easing: 'linear' },
      { timeMs: 1000, value: 2, easing: 'linear' },
    ]);

    project.animations = [clipX, clipRot, clipScale];

    // 1. Canvas evaluator at t = 500ms
    const canvasDoc = evaluateDocumentClipsAtTime(page.document, project.animations, 500);
    const evalBox = canvasDoc.nodes.find((n) => n.id === box.id)!;
    // x moves 100 -> 200 (dx = +100), scale = 1.5 -> width = 120, height = 90, center stays (240, 150)
    expect(evalBox.x + evalBox.width / 2).toBeCloseTo(240, 1);
    expect(evalBox.y + evalBox.height / 2).toBeCloseTo(150, 1);
    expect(evalBox.width).toBeCloseTo(120, 1);
    expect(evalBox.height).toBeCloseTo(90, 1);
    expect(evalBox.rotation).toBeCloseTo(45, 1);

    // 2. Compiled CSS uses @property (inherits: false) and isolated per-clip custom properties
    const css = compilePageAnimationsCss(project, page);
    expect(css).toContain('@property --folio-tx { syntax: "<length>"; inherits: false; initial-value: 0px; }');
    expect(css).toContain('@property --folio-ty { syntax: "<length>"; inherits: false; initial-value: 0px; }');
    expect(css).toContain('@property --folio-rot { syntax: "<angle>"; inherits: false; initial-value: 0deg; }');
    expect(css).toContain('@property --folio-sx { syntax: "<number>"; inherits: false; initial-value: 1; }');
    expect(css).toContain('@property --folio-sy { syntax: "<number>"; inherits: false; initial-value: 1; }');

    const kfX = extractKeyframesBlock(css, 'folio-kf-clip-x-hero-box');
    const kfRot = extractKeyframesBlock(css, 'folio-kf-clip-rot-hero-box');
    const kfScale = extractKeyframesBlock(css, 'folio-kf-clip-scale-hero-box');

    expect(kfX).toContain('--folio-tx: 0px;');
    expect(kfX).toContain('--folio-tx: 200px;');
    expect(kfX).not.toContain('--folio-rot:');
    expect(kfX).not.toContain('--folio-sx:');
    expect(kfX).not.toContain('transform:');

    expect(kfRot).toContain('--folio-rot: 0deg;');
    expect(kfRot).toContain('--folio-rot: 90deg;');
    expect(kfRot).not.toContain('--folio-tx:');
    expect(kfRot).not.toContain('--folio-sx:');

    expect(kfScale).toContain('--folio-sx: 1; --folio-sy: 1;');
    expect(kfScale).toContain('--folio-sx: 2; --folio-sy: 2;');
    expect(kfScale).not.toContain('--folio-tx:');
    expect(kfScale).not.toContain('--folio-rot:');

    // Base transform composes in canonical FOLIO TRS order
    expect(css).toContain(
      '[data-folio-id="hero-box"] { --folio-tx: 0px; --folio-ty: 0px; --folio-rot: 0deg; --folio-sx: 1; --folio-sy: 1; transform: translate(var(--folio-tx), var(--folio-ty)) rotate(var(--folio-rot)) scale(var(--folio-sx), var(--folio-sy)); }',
    );
    expect(css).toContain(
      '[data-folio-id="hero-box"] { animation: folio-kf-clip-x-hero-box 1000ms linear infinite none, folio-kf-clip-rot-hero-box 1000ms linear infinite none, folio-kf-clip-scale-hero-box 1000ms linear infinite none; will-change: transform, opacity; }',
    );

    // 3. Zero extra DOM wrappers in HTML5 / Live Preview / React TSX
    const previewHtml = buildLivePreviewHtml(project, { pageId: page.id, includeCustomScripts: false });
    const bodyHtml = previewHtml.slice(previewHtml.indexOf('<body'), previewHtml.indexOf('</body>'));
    const dataIdMatches = bodyHtml.match(/data-folio-id="hero-box"/g) ?? [];
    expect(dataIdMatches).toHaveLength(1);
    expect(previewHtml).toContain('@property --folio-tx');

    const compiledBundle = compileFolioProject(project);
    const pageCss = compiledBundle.files
      .filter((f) => f.path.endsWith('.css'))
      .map((f) => f.content)
      .join('\n');
    expect(pageCss).toContain('@property --folio-tx');
    expect(pageCss).toContain('folio-kf-clip-x-hero-box');
    expect(pageCss).toContain('folio-kf-clip-rot-hero-box');
    expect(pageCss).toContain('folio-kf-clip-scale-hero-box');

    const reactFiles = compileReactProjectFiles(project);
    const reactPageTsx = reactFiles
      .filter((f) => f.path.startsWith('src/pages/') && f.path.endsWith('.tsx'))
      .map((f) => f.content)
      .join('\n');
    expect(reactPageTsx).toContain("import '../styles/");
    expect(reactPageTsx.match(/data-folio-id="hero-box"/g) ?? []).toHaveLength(1);

    // 4. SVG SMIL & Standalone SVG export compose in canonical TRS order (translate -> rotate -> scale)
    const smil = buildNodeSvgSmilAnimationsForClips(box, [clipScale, clipRot, clipX], page.document.nodes);
    expect(smil).not.toBeNull();
    const tPos = smil!.wrapperSmilMarkup.indexOf('type="translate"');
    const rPos = smil!.wrapperSmilMarkup.indexOf('type="rotate"');
    const sPos = smil!.wrapperSmilMarkup.indexOf('type="scale"');
    expect(tPos).toBeGreaterThan(-1);
    expect(rPos).toBeGreaterThan(tPos);
    expect(sPos).toBeGreaterThan(rPos);

    const svgExport = await exportMotionAnimation(project, page, clipX, {
      format: 'svg',
      fps: 30,
      resolution: 'canvas',
      quality: 'high',
      startMs: 0,
      endMs: 1000,
      loopCount: 0,
      transparentBackground: false,
      fitMode: 'contain',
    });
    const svgText = await svgExport.blob.text();
    expect(svgText).toContain('type="translate"');
    expect(svgText).toContain('type="rotate"');
    expect(svgText).toContain('type="scale"');
    expect(resolveActiveExportPageClips(project, page, clipX).map((c) => c.id)).toEqual([
      'clip-x',
      'clip-rot',
      'clip-scale',
    ]);
  });

  it('Kasus B: preserves independent durations, loop/non-loop policies, and easings (1s pos, 2s rot, 3s scale)', () => {
    const box: RectNode = {
      ...createRectNode(1),
      id: 'multi-timing-box',
      name: 'Multi Timing Box',
      x: 50,
      y: 80,
      width: 100,
      height: 100,
      rotation: 0,
    };
    const { project, page } = makeBaseProject([box]);

    let clipPos = makeClip('clip-1s-pos', page.id, 'Pos 1s', 1000, true, true);
    clipPos = addKeyframes(clipPos, box.id, 'x', [
      { timeMs: 0, value: 50, easing: 'linear' },
      { timeMs: 1000, value: 250, easing: 'ease-out' },
    ]);

    let clipRot = makeClip('clip-2s-rot', page.id, 'Rot 2s', 2000, false, true);
    clipRot = addKeyframes(clipRot, box.id, 'rotation', [
      { timeMs: 0, value: 0, easing: 'linear' },
      { timeMs: 2000, value: 180, easing: 'ease-in-out' },
    ]);

    let clipScale = makeClip('clip-3s-scale', page.id, 'Scale 3s', 3000, true, true);
    clipScale = addKeyframes(clipScale, box.id, 'scale', [
      { timeMs: 0, value: 1, easing: 'linear' },
      { timeMs: 3000, value: 1.6, easing: 'linear' },
    ]);

    project.animations = [clipPos, clipRot, clipScale];

    const css = compilePageAnimationsCss(project, page);
    expect(css).toContain('folio-kf-clip-1s-pos-multi-timing-box 1000ms ease-out infinite none');
    expect(css).toContain('folio-kf-clip-2s-rot-multi-timing-box 2000ms ease-in-out 1 both');
    expect(css).toContain('folio-kf-clip-3s-scale-multi-timing-box 3000ms linear infinite none');

    // At t = 2500ms:
    // - clipPos (1000ms loop): wraps to 500ms -> ease-out(0.5) > 0.5 -> x > 150
    // - clipRot (2000ms non-loop): clamps at 2000ms -> rotation === 180
    // - clipScale (3000ms loop): 2500/3000 -> scale === 1.5
    const posesAt2500 = evaluateClipsAtTime(project.animations, 2500);
    const pose = posesAt2500[box.id];
    expect(pose.x).toBeGreaterThan(150);
    expect(pose.x).toBeLessThan(250);
    expect(pose.rotation).toBeCloseTo(180, 1);
    expect(pose.scale).toBeCloseTo(1.5, 2);
  });

  it('Kasus C: resolves same-channel conflicts deterministically (last-clip-wins) while preserving non-conflicting channels', () => {
    const box: RectNode = {
      ...createRectNode(1),
      id: 'conflict-box',
      name: 'Conflict Box',
      x: 100,
      y: 100,
      width: 80,
      height: 80,
    };
    const { project, page } = makeBaseProject([box]);

    // Clip 1 drives BOTH x (100 -> 200) and rotation (0 -> 90)
    let clip1 = makeClip('clip-first', page.id, 'First', 1000, false, true);
    clip1 = addKeyframes(clip1, box.id, 'x', [
      { timeMs: 0, value: 100, easing: 'linear' },
      { timeMs: 1000, value: 200, easing: 'linear' },
    ]);
    clip1 = addKeyframes(clip1, box.id, 'rotation', [
      { timeMs: 0, value: 0, easing: 'linear' },
      { timeMs: 1000, value: 90, easing: 'linear' },
    ]);

    // Clip 2 overrides x (100 -> 340) ONLY
    let clip2 = makeClip('clip-second', page.id, 'Second', 1000, false, true);
    clip2 = addKeyframes(clip2, box.id, 'x', [
      { timeMs: 0, value: 100, easing: 'linear' },
      { timeMs: 1000, value: 340, easing: 'linear' },
    ]);

    project.animations = [clip1, clip2];

    // Canvas evaluator: clip2 wins x (220 at 500ms), clip1 rotation survives (45 at 500ms)
    const poses = evaluateClipsAtTime(project.animations, 500);
    expect(poses[box.id].x).toBeCloseTo(220, 1);
    expect(poses[box.id].rotation).toBeCloseTo(45, 1);

    // CSS: clip2 is listed AFTER clip1 in `animation:` so CSS cascade gives clip2 last-clip-wins on --folio-tx,
    // while clip2 does NOT emit --folio-rot so clip1's rotation survives!
    const css = compilePageAnimationsCss(project, page);
    const animLine = css
      .split('\n')
      .find((line) => line.startsWith('[data-folio-id="conflict-box"] { animation:'));
    expect(animLine).toBeTruthy();
    expect(animLine!.indexOf('folio-kf-clip-first-conflict-box')).toBeLessThan(
      animLine!.indexOf('folio-kf-clip-second-conflict-box'),
    );
    const kfSecond = extractKeyframesBlock(css, 'folio-kf-clip-second-conflict-box');
    expect(kfSecond).toContain('--folio-tx: 240px;');
    expect(kfSecond).not.toContain('--folio-rot:');

    // SVG SMIL: clip2 owns x (0 -> 240), clip1 keeps rotation (0 -> 90)
    const smil = buildNodeSvgSmilAnimationsForClips(box, project.animations, page.document.nodes);
    expect(smil).not.toBeNull();
    expect(smil!.wrapperSmilMarkup).toContain('240 0');
    expect(smil!.wrapperSmilMarkup).not.toContain('100 0');
    expect(smil!.wrapperSmilMarkup).toContain('type="rotate"');
  });

  it('Kasus D: parent moves, Child A rotates, Child B follows parent without double transform across Canvas, CSS, and SVG', () => {
    const parentFrame = {
      ...createFrameNode(1),
      id: 'parent-frame',
      name: 'Parent Frame',
      x: 100,
      y: 100,
      width: 300,
      height: 200,
    };
    const childA: RectNode = {
      ...createRectNode(2),
      id: 'child-a',
      name: 'Child A',
      parentId: parentFrame.id,
      x: 120,
      y: 120,
      width: 60,
      height: 60,
    };
    const childB: RectNode = {
      ...createRectNode(3),
      id: 'child-b',
      name: 'Child B',
      parentId: parentFrame.id,
      x: 220,
      y: 140,
      width: 60,
      height: 40,
    };
    const { project, page } = makeBaseProject([parentFrame, childA, childB]);

    let clipParentMove = makeClip('clip-parent-move', page.id, 'Parent Move', 1000, false, true);
    clipParentMove = addKeyframes(clipParentMove, parentFrame.id, 'x', [
      { timeMs: 0, value: 100, easing: 'linear' },
      { timeMs: 1000, value: 260, easing: 'linear' },
    ]);

    let clipChildSpin = makeClip('clip-child-spin', page.id, 'Child Spin', 1000, false, true);
    clipChildSpin = addKeyframes(clipChildSpin, childA.id, 'rotation', [
      { timeMs: 0, value: 0, easing: 'linear' },
      { timeMs: 1000, value: 90, easing: 'linear' },
    ]);

    project.animations = [clipParentMove, clipChildSpin];

    // Canvas evaluator at t = 500ms: parent dx = +80 -> parent.x=180, childA.x=200 & rot=45, childB.x=300 & rot=0
    const evalDoc = evaluateDocumentClipsAtTime(page.document, project.animations, 500);
    const p = evalDoc.nodes.find((n) => n.id === parentFrame.id)!;
    const a = evalDoc.nodes.find((n) => n.id === childA.id)!;
    const b = evalDoc.nodes.find((n) => n.id === childB.id)!;
    expect(p.x).toBeCloseTo(180, 1);
    expect(a.x).toBeCloseTo(200, 1);
    expect(a.rotation).toBeCloseTo(45, 1);
    expect(b.x).toBeCloseTo(300, 1);
    expect(b.rotation).toBeCloseTo(0, 1);

    // CSS: parent translates +160px, childA ONLY rotates (no translate -> zero double transform!), childB has no animation rule
    const css = compilePageAnimationsCss(project, page);
    const kfParent = extractKeyframesBlock(css, 'folio-kf-clip-parent-move-parent-frame');
    const kfChildA = extractKeyframesBlock(css, 'folio-kf-clip-child-spin-child-a');
    expect(kfParent).toContain('translate(160px, 0px)');
    expect(kfChildA).toContain('rotate(90deg)');
    expect(kfChildA).not.toContain('translate(');
    expect(css).not.toContain('child-b');
  });

  it('Kasus E: isolates multi-transform clips cleanly across two sibling Component Instances with identical source clip IDs', () => {
    const compCard: RectNode = {
      ...createRectNode(1),
      id: 'badge',
      name: 'Badge',
      x: 20,
      y: 20,
      width: 60,
      height: 60,
    };
    const rawComp = {
      ...buildComponentDefinitionFromNodes([compCard], [compCard.id], 'Animated Badge')!,
      id: 'comp-badge',
    };
    const compChildId = rawComp.document.nodes[0].id;

    let cMove = makeClip('clip-shared-move', rawComp.id, 'Shared Move', 1000, true, true);
    cMove = addKeyframes(cMove, compChildId, 'x', [
      { timeMs: 0, value: rawComp.document.nodes[0].x, easing: 'linear' },
      { timeMs: 1000, value: rawComp.document.nodes[0].x + 80, easing: 'linear' },
    ]);

    let cRot = makeClip('clip-shared-rot', rawComp.id, 'Shared Rot', 2000, true, true);
    cRot = addKeyframes(cRot, compChildId, 'rotation', [
      { timeMs: 0, value: 0, easing: 'linear' },
      { timeMs: 2000, value: 180, easing: 'linear' },
    ]);

    let cScale = makeClip('clip-shared-scale', rawComp.id, 'Shared Scale', 1500, true, true);
    cScale = addKeyframes(cScale, compChildId, 'scale', [
      { timeMs: 0, value: 1, easing: 'linear' },
      { timeMs: 1500, value: 1.5, easing: 'linear' },
    ]);

    const comp = {
      ...rawComp,
      animations: [cMove, cRot, cScale],
    };

    const instA = {
      ...createComponentInstance(comp, 60, 80),
      id: 'inst-alpha',
    };
    const instB = {
      ...createComponentInstance(comp, 340, 80),
      id: 'inst-beta',
    };

    const { project, page } = makeBaseProject([instA, instB]);
    project.components = [comp];

    // 1. Component evaluator at t = 500ms composes all 3 clips
    const evalCompDoc = evaluateComponentDocumentAtTime(comp.document, comp.animations, 500);
    const evalBadge = evalCompDoc.nodes[0];
    expect(evalBadge.x + evalBadge.width / 2).toBeCloseTo(rawComp.document.nodes[0].x + 40 + 30, 1);
    expect(evalBadge.rotation).toBeCloseTo(45, 1);
    expect(evalBadge.width).toBeCloseTo(60 * (1 + 0.5 / 3), 1);

    // 2. Compiled CSS has strictly scoped @keyframes & selectors per instance (zero cross-instance leakage)
    const css = compilePageAnimationsCss(project, page);
    expect(css).toContain('@property --folio-tx');
    const scopedIdA = `inst-alpha__${compChildId}`;
    const scopedIdB = `inst-beta__${compChildId}`;
    expect(css).toContain(`[data-folio-id="${scopedIdA}"] { --folio-tx: 0px;`);
    expect(css).toContain(`[data-folio-id="${scopedIdB}"] { --folio-tx: 0px;`);
    expect(css).toContain('folio-kf-inst-alpha-clip-shared-move-');
    expect(css).toContain('folio-kf-inst-beta-clip-shared-move-');
    expect(css).toContain('folio-kf-inst-alpha-clip-shared-rot-');
    expect(css).toContain('folio-kf-inst-beta-clip-shared-rot-');
    expect(css).toContain('folio-kf-inst-alpha-clip-shared-scale-');
    expect(css).toContain('folio-kf-inst-beta-clip-shared-scale-');

    // 3. React TSX + HTML5 + SVG frame export all include both scoped instances cleanly
    const compiledWeb = compileFolioProject(project);
    const webCss = compiledWeb.files.find((f) => f.path.endsWith('.css'))?.content ?? '';
    expect(webCss).toContain(`[data-folio-id="${scopedIdA}"]`);
    expect(webCss).toContain(`[data-folio-id="${scopedIdB}"]`);

    const frameSvg = serializeDocumentToSvgString(page.document, project.components, {
      animationTimeMs: 500,
    });
    expect(frameSvg).toContain('rotate(45');

    const smilSvg = serializeDocumentToSvgString(page.document, project.components, {
      embedAnimations: true,
    });
    expect(smilSvg).toContain('type="translate"');
    expect(smilSvg).toContain('type="rotate"');
    expect(smilSvg).toContain('type="scale"');
  });

  it('Kasus F: handles separate X+Y clips, static rotation + constraint centering, Motion Path + rotation/scale, triggered layering, mask sync, reduced motion, and preserves single-clip fast path', () => {
    // 1. Single-transform-clip fast path MUST NOT emit @property
    const singleBox: RectNode = {
      ...createRectNode(1),
      id: 'single-box',
      name: 'Single Box',
      x: 40,
      y: 40,
      width: 100,
      height: 100,
    };
    const singleSetup = makeBaseProject([singleBox]);
    let singleClip = makeClip('clip-only-x', singleSetup.page.id, 'Only X', 1000, false, true);
    singleClip = addKeyframes(singleClip, singleBox.id, 'x', [
      { timeMs: 0, value: 40, easing: 'linear' },
      { timeMs: 1000, value: 140, easing: 'linear' },
    ]);
    let singleOpacityClip = makeClip('clip-only-op', singleSetup.page.id, 'Only Opacity', 1000, false, true);
    singleOpacityClip = addKeyframes(singleOpacityClip, singleBox.id, 'opacity', [
      { timeMs: 0, value: 0.2, easing: 'linear' },
      { timeMs: 1000, value: 1, easing: 'linear' },
    ]);
    singleSetup.project.animations = [singleClip, singleOpacityClip];

    const singleCss = compilePageAnimationsCss(singleSetup.project, singleSetup.page);
    expect(singleCss).not.toContain('@property --folio-tx');
    expect(singleCss).toContain('transform: translate(100px, 0px);');

    // 2. Separate X + Y clips, static rotation + centered Auto-Layout constraint, Motion Path + scale, mask sync, triggered layering
    const autoParent = {
      ...createFrameNode(1),
      id: 'auto-parent',
      name: 'Auto Parent',
      x: 0,
      y: 0,
      width: 600,
      height: 400,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        gap: 12,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        justify: 'start' as const,
        align: 'start' as const,
      },
    };
    const centeredRotatedBox: RectNode = {
      ...createRectNode(2),
      id: 'centered-rot-box',
      name: 'Centered Rot Box',
      parentId: autoParent.id,
      x: 250,
      y: 100,
      width: 100,
      height: 80,
      rotation: 30,
      layoutChild: {
        position: 'absolute',
        constraints: { horizontal: 'center', vertical: 'top' },
      },
    };
    const maskClippedTarget: RectNode = {
      ...createRectNode(3),
      id: 'clipped-by-centered',
      name: 'Clipped Target',
      x: 240,
      y: 90,
      width: 120,
      height: 100,
      clipMaskBaseId: centeredRotatedBox.id,
    };
    const mpNode: RectNode = {
      ...createRectNode(4),
      id: 'mp-node',
      name: 'Motion Path Node',
      x: 100,
      y: 300,
      width: 40,
      height: 40,
    };
    const complex = makeBaseProject([autoParent, centeredRotatedBox, maskClippedTarget, mpNode]);

    // Clip 1: X (autoplay) on centeredRotatedBox
    let cX = makeClip('clip-cx', complex.page.id, 'CX', 1000, true, true);
    cX = addKeyframes(cX, centeredRotatedBox.id, 'x', [
      { timeMs: 0, value: 250, easing: 'linear' },
      { timeMs: 1000, value: 350, easing: 'linear' },
    ]);

    // Clip 2: Y (triggered via Node Logic, autoplay: false) on centeredRotatedBox
    let cY = makeClip('clip-cy', complex.page.id, 'CY', 1000, false, false);
    cY = addKeyframes(cY, centeredRotatedBox.id, 'y', [
      { timeMs: 0, value: 100, easing: 'linear' },
      { timeMs: 1000, value: 180, easing: 'linear' },
    ]);

    // Clip 3: Motion Path (autoOrient: false) on mpNode
    const cMp: AnimationClip = {
      ...makeClip('clip-mp', complex.page.id, 'MP', 1000, true, true),
      motionPaths: [
        {
          id: 'mp-1',
          targetNodeId: mpNode.id,
          points: [
            { id: 'pt-1', x: 120, y: 320, pointType: 'corner' },
            { id: 'pt-2', x: 320, y: 320, pointType: 'corner' },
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

    // Clip 4: Separate rotation + scale on mpNode
    let cMpSpinScale = makeClip('clip-mp-rs', complex.page.id, 'MP RS', 2000, true, true);
    cMpSpinScale = addKeyframes(cMpSpinScale, mpNode.id, 'rotation', [
      { timeMs: 0, value: 0, easing: 'linear' },
      { timeMs: 2000, value: 180, easing: 'linear' },
    ]);
    cMpSpinScale = addKeyframes(cMpSpinScale, mpNode.id, 'scale', [
      { timeMs: 0, value: 1, easing: 'linear' },
      { timeMs: 2000, value: 1.5, easing: 'linear' },
    ]);

    complex.project.animations = [cX, cY, cMp, cMpSpinScale];

    const complexCss = compilePageAnimationsCss(complex.project, complex.page);

    // Preserves static rotation (--folio-rot: 30deg) AND centered constraint (translateX(-50%) BEFORE translate(var(--folio-tx), ...))
    expect(complexCss).toContain(
      '[data-folio-id="centered-rot-box"] { --folio-tx: 0px; --folio-ty: 0px; --folio-rot: 30deg; --folio-sx: 1; --folio-sy: 1; transform: translateX(-50%) translate(var(--folio-tx), var(--folio-ty)) rotate(var(--folio-rot)) scale(var(--folio-sx), var(--folio-sy)); }',
    );
    // Mask base sync also uses composed custom properties
    expect(complexCss).toContain(
      '[data-folio-mask-base="centered-rot-box"] { --folio-tx: 0px; --folio-ty: 0px; --folio-rot: 30deg; --folio-sx: 1; --folio-sy: 1; transform-box: fill-box; transform-origin: center; transform: translate(var(--folio-tx), var(--folio-ty)) rotate(var(--folio-rot)) scale(var(--folio-sx), var(--folio-sy)); }',
    );
    // X clip writes ONLY --folio-tx; Y clip writes ONLY --folio-ty
    const kfCX = extractKeyframesBlock(complexCss, 'folio-kf-clip-cx-centered-rot-box');
    const kfCY = extractKeyframesBlock(complexCss, 'folio-kf-clip-cy-centered-rot-box');
    expect(kfCX).toContain('--folio-tx:');
    expect(kfCX).not.toContain('--folio-ty:');
    expect(kfCX).not.toContain('--folio-rot:');
    expect(kfCY).toContain('--folio-ty:');
    expect(kfCY).not.toContain('--folio-tx:');
    expect(kfCY).not.toContain('--folio-rot:');

    // Triggering non-autoplay clip-cy layers ON TOP of active autoplay clip-cx!
    expect(complexCss).toContain(
      '.folio-anim-play-clip-cy [data-folio-id="centered-rot-box"], [data-folio-id="centered-rot-box"].folio-anim-play-clip-cy { animation: folio-kf-clip-cx-centered-rot-box 1000ms linear infinite none, folio-kf-clip-cy-centered-rot-box 1000ms linear 1 both;',
    );

    // Motion Path (autoOrient: false) writes ONLY --folio-tx & --folio-ty; clip-mp-rs writes ONLY --folio-rot, --folio-sx, --folio-sy
    const kfMp = extractKeyframesBlock(complexCss, 'folio-kf-clip-mp-mp-node');
    const kfMpRs = extractKeyframesBlock(complexCss, 'folio-kf-clip-mp-rs-mp-node');
    expect(kfMp).toContain('--folio-tx:');
    expect(kfMp).toContain('--folio-ty:');
    expect(kfMp).not.toContain('--folio-rot:');
    expect(kfMp).not.toContain('--folio-sx:');
    expect(kfMpRs).toContain('--folio-rot:');
    expect(kfMpRs).toContain('--folio-sx:');
    expect(kfMpRs).not.toContain('--folio-tx:');
    expect(kfMpRs).not.toContain('--folio-ty:');

    // prefers-reduced-motion safeguard preserved
    expect(complexCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(complexCss).toContain('animation: none !important;');

    // SVG SMIL does not double static rotation when a rotation clip coexists with an x clip
    let cRotStatic = makeClip('clip-rot-static', complex.page.id, 'Rot Static', 1000, true, true);
    cRotStatic = addKeyframes(cRotStatic, centeredRotatedBox.id, 'rotation', [
      { timeMs: 0, value: 30, easing: 'linear' },
      { timeMs: 1000, value: 90, easing: 'linear' },
    ]);
    const staticRotSmil = buildNodeSvgSmilAnimationsForClips(
      centeredRotatedBox,
      [cX, cRotStatic],
      complex.page.document.nodes,
    );
    expect(staticRotSmil).not.toBeNull();
    const rotateTagCount = (staticRotSmil!.wrapperSmilMarkup.match(/type="rotate"/g) ?? []).length;
    expect(rotateTagCount).toBe(1);

    // SVG SMIL does NOT double static rotation when TWO non-rotation clips (x + y) target a statically rotated node
    const twoNonRotSmil = buildNodeSvgSmilAnimationsForClips(
      centeredRotatedBox,
      [cX, cY],
      complex.page.document.nodes,
    );
    expect(twoNonRotSmil).not.toBeNull();
    expect(twoNonRotSmil!.replacesStaticTransform).toBe(true);
    const twoNonRotRotateCount = (twoNonRotSmil!.wrapperSmilMarkup.match(/type="rotate"/g) ?? []).length;
    expect(twoNonRotRotateCount).toBe(1);

    // React TSX specificity guard: Component child with static rotation + 2 transform clips emits
    // (0, 3, 0) selector `[data-folio-component] [data-folio-id="..."][data-folio-id="..."]`
    // so Component.css `.fc-comp .fc-child { transform: rotate(30deg); }` (0, 2, 0) cannot override composition.
    const rotCompChild: RectNode = {
      ...createRectNode(20),
      id: 'rot-child',
      name: 'Rotated Child',
      x: 10,
      y: 10,
      width: 50,
      height: 50,
      rotation: 30,
    };
    const rawRotComp = {
      ...buildComponentDefinitionFromNodes([rotCompChild], [rotCompChild.id], 'Rotated Badge')!,
      id: 'comp-rot-badge',
    };
    const rotChildId = rawRotComp.document.nodes[0].id;
    let rcMove = makeClip('rc-move', rawRotComp.id, 'RC Move', 1000, true, true);
    rcMove = addKeyframes(rcMove, rotChildId, 'x', [
      { timeMs: 0, value: rawRotComp.document.nodes[0].x, easing: 'linear' },
      { timeMs: 1000, value: rawRotComp.document.nodes[0].x + 60, easing: 'linear' },
    ]);
    let rcScale = makeClip('rc-scale', rawRotComp.id, 'RC Scale', 1000, true, true);
    rcScale = addKeyframes(rcScale, rotChildId, 'scale', [
      { timeMs: 0, value: 1, easing: 'linear' },
      { timeMs: 1000, value: 1.5, easing: 'linear' },
    ]);
    const rotComp = { ...rawRotComp, animations: [rcMove, rcScale] };
    const rotInst = { ...createComponentInstance(rotComp, 100, 100), id: 'rot-inst' };
    const reactSpecProj = makeBaseProject([rotInst]);
    reactSpecProj.project.components = [rotComp];

    const reactSpecFiles = compileFolioProject(reactSpecProj.project, { target: 'react' }).files;
    const compCssFile = reactSpecFiles.find(
      (f) => f.path.startsWith('src/components/') && f.path.endsWith('.css'),
    );
    const pageCssFile = reactSpecFiles.find(
      (f) =>
        f.path.startsWith('src/styles/') &&
        f.path.endsWith('.css') &&
        !f.path.endsWith('tokens.css') &&
        !f.path.endsWith('global.css'),
    );
    expect(compCssFile).toBeTruthy();
    expect(pageCssFile).toBeTruthy();
    expect(compCssFile!.content).toContain('rotate(30deg)');
    const scopedRotChild = `rot-inst__${rotChildId}`;
    expect(pageCssFile!.content).toContain(
      `[data-folio-component] [data-folio-id="${scopedRotChild}"][data-folio-id="${scopedRotChild}"]`,
    );
    expect(pageCssFile!.content).toContain('--folio-rot: 30deg;');
  });
});
