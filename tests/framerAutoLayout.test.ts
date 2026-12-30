import { describe, expect, it } from 'vitest';
import { createEllipseNode, createFrameNode, createInitialProject, createRectNode, createTextNode } from '../src/core/document/factory';
import { getActiveDocument, getActivePage } from '../src/core/document/project';
import type { DesignNode, FolioDocument, FrameNode, RectNode, TextNode } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { getEffectiveLayerStates, getLayerFrameClipAncestorIds } from '../src/core/document/layers';
import { applyAutoLayoutToNodes, computeAutoLayoutNodes, computeFrameModeConversion } from '../src/engines/layout/autoLayout';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { hitTestNodesAtPoint } from '../src/engines/canvas/hitTest';
import { selectTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import {
  areInspectorFrameLayoutPropsEqual,
  buildUniformPaddingValues,
} from '../src/app/workspace/InspectorFrameLayoutSection';
import { clearLayoutTokenBindings } from '../src/core/document/tokens';
import { normalizeChildForFlex, normalizeChildForGrid } from '../src/engines/layout/childNormalization';

function makeFrame(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  layout: FrameNode['layout'],
  extra: Partial<FrameNode> = {},
): FrameNode {
  return {
    ...createFrameNode(0),
    id,
    name: id,
    x,
    y,
    width,
    height,
    layout,
    ...extra,
  };
}

function makeRect(
  id: string,
  parentId: string,
  width: number,
  height: number,
  extra: Partial<RectNode> = {},
): RectNode {
  return {
    ...createRectNode(0),
    id,
    name: id,
    parentId,
    x: 0,
    y: 0,
    width,
    height,
    ...extra,
  };
}

describe('Framer-Grade Frame Auto-Layout Engine', () => {
  it('resolves nested 2-pass Hug (Fit Content) containers accurately bottom-up then top-down', () => {
    const outer = makeFrame(
      'outer-hug',
      100,
      80,
      50,
      50,
      {
        mode: 'flex',
        direction: 'column',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'start',
        gap: 16,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
      { layoutChild: { widthMode: 'hug', heightMode: 'hug' } },
    );

    const inner = makeFrame(
      'inner-hug',
      0,
      0,
      40,
      40,
      {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'center',
        gap: 10,
        padding: { top: 8, right: 12, bottom: 8, left: 12 },
      },
      { parentId: 'outer-hug', layoutChild: { widthMode: 'hug', heightMode: 'hug' } },
    );

    const pillA = makeRect('pill-a', 'inner-hug', 60, 24);
    const pillB = makeRect('pill-b', 'inner-hug', 90, 32);
    const footer = makeRect('footer', 'outer-hug', 120, 40);

    const solved = computeAutoLayoutNodes([outer, inner, pillA, pillB, footer]);
    const outerOut = solved.find((n) => n.id === 'outer-hug')!;
    const innerOut = solved.find((n) => n.id === 'inner-hug')!;
    const pillAOut = solved.find((n) => n.id === 'pill-a')!;
    const pillBOut = solved.find((n) => n.id === 'pill-b')!;
    const footerOut = solved.find((n) => n.id === 'footer')!;

    // Inner Hug: width = 12 + 60 + 10 + 90 + 12 = 184; height = 8 + 32 + 8 = 48
    expect(innerOut.width).toBe(184);
    expect(innerOut.height).toBe(48);

    // Outer Hug: width = 20 + max(184, 120) + 20 = 224; height = 20 + 48 + 16 + 40 + 20 = 144
    expect(outerOut.width).toBe(224);
    expect(outerOut.height).toBe(144);

    // Child coordinates resolved after 2-pass reflow
    expect(innerOut.x).toBe(120);
    expect(innerOut.y).toBe(100);
    expect(pillAOut.x).toBe(132);
    expect(pillBOut.x).toBe(202);
    expect(footerOut.x).toBe(120);
    expect(footerOut.y).toBe(164); // 100 + 48 + 16
  });

  it('collapses empty nested Fit-content Stack frames to their padding box before space-between placement', () => {
    const header = makeFrame('header', 40, 80, 1000, 96, {
      mode: 'flex',
      direction: 'row',
      wrap: 'nowrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 10,
      padding: { top: 0, right: 120, bottom: 0, left: 120 },
      overflow: 'clip',
    });

    const childLayout: NonNullable<FrameNode['layout']> = {
      mode: 'flex',
      direction: 'row',
      wrap: 'nowrap',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 10,
      padding: { top: 16, right: 16, bottom: 16, left: 16 },
      overflow: 'clip',
    };
    const leftEmpty = makeFrame('header-empty-left', 0, 0, 140, 80, childLayout, {
      parentId: header.id,
      layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      style: { ...createFrameNode(0).style, fill: '#e34d4d' },
    });
    const centerEmpty = makeFrame('header-empty-center', 0, 0, 140, 80, childLayout, {
      parentId: header.id,
      layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      style: { ...createFrameNode(0).style, fill: '#3b82f6' },
    });
    const logoFrame = makeFrame('header-logo', 0, 0, 140, 80, childLayout, {
      parentId: header.id,
      layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      style: { ...createFrameNode(0).style, fill: '#14a37f' },
    });
    const logo = makeRect('header-logo-mark', logoFrame.id, 24, 24, {
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    });

    const source = [header, leftEmpty, centerEmpty, logoFrame, logo];
    const canvasSolved = computeAutoLayoutNodes(source);
    const previewSolved = applyAutoLayoutToNodes(source);
    const byId = (nodes: readonly DesignNode[], id: string) => nodes.find((node) => node.id === id)!;
    const geometry = (nodes: readonly DesignNode[]) => nodes.map((node) => ({
      id: node.id,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    }));

    // Empty Fit frames keep only their own 16px padding on each side.
    for (const id of ['header-empty-left', 'header-empty-center']) {
      expect(byId(canvasSolved, id).width).toBe(32);
      expect(byId(canvasSolved, id).height).toBe(32);
    }
    // The logo frame hugs its real 24x24 content plus 16px padding on all sides.
    expect(byId(canvasSolved, 'header-logo').width).toBe(56);
    expect(byId(canvasSolved, 'header-logo').height).toBe(56);

    // 760px content width, item widths 32 + 32 + 56, and space-between
    // resolve to the same stable x positions in Canvas and Live Preview.
    expect(byId(canvasSolved, 'header-empty-left').x).toBe(160);
    expect(byId(canvasSolved, 'header-empty-center').x).toBe(512);
    expect(byId(canvasSolved, 'header-logo').x).toBe(864);
    expect(geometry(previewSolved)).toEqual(geometry(canvasSolved));

    const project = createInitialProject();
    getActivePage(project).document.nodes = source;
    const compiled = compilePageHtmlCss(project, getActivePage(project));
    expect(compiled.cssFile.content).toContain('justify-content: space-between;');
    expect(compiled.cssFile.content).toContain('width: fit-content;');
    expect(compiled.cssFile.content).toContain('height: fit-content;');
    expect(compiled.cssFile.content).toContain('padding: 16px;');
    expect(compiled.cssFile.content).toContain('overflow: clip;');
  });

  it('collapses empty Fit-content Grid frames to their padding box', () => {
    const emptyGrid = makeFrame('empty-fit-grid', 20, 30, 180, 90, {
      mode: 'grid',
      direction: 'row',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'stretch',
      gridColumns: 2,
      gap: 10,
      padding: { top: 8, right: 12, bottom: 8, left: 12 },
      overflow: 'clip',
    }, {
      layoutChild: { widthMode: 'hug', heightMode: 'hug' },
    });

    const solved = computeAutoLayoutNodes([emptyGrid])[0];
    expect(solved.width).toBe(24);
    expect(solved.height).toBe(16);
  });

  it('distributes children cleanly with space-evenly in Stack containers', () => {
    const row = makeFrame('even-row', 0, 0, 340, 100, {
      mode: 'flex',
      direction: 'row',
      wrap: 'nowrap',
      justifyContent: 'space-evenly',
      alignItems: 'center',
      gap: 0,
      padding: { top: 10, right: 20, bottom: 10, left: 20 },
    });
    // Inner width = 300; two 60px children => remaining 180 / 3 slots = 60px each
    const a = makeRect('a', 'even-row', 60, 40);
    const b = makeRect('b', 'even-row', 60, 40);

    const solved = computeAutoLayoutNodes([row, a, b]);
    const aOut = solved.find((n) => n.id === 'a')!;
    const bOut = solved.find((n) => n.id === 'b')!;

    expect(aOut.x).toBe(80); // padLeft(20) + 60
    expect(bOut.x).toBe(200); // 80 + 60 + 60
  });

  it('clears stale visual translations when in-flow Frame/Ellipse nodes enter Stack and Grid, while preserving absolute children', () => {
    const stack = makeFrame('incoming-stack', 100, 60, 300, 240, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap: 0,
      padding: { top: 50, right: 24, bottom: 20, left: 30 },
    });
    const incomingFrame = {
      ...createFrameNode(0),
      id: 'incoming-frame',
      parentId: stack.id,
      x: 130,
      y: 60,
      width: 60,
      height: 32,
      visualOffset: { x: 18, y: -70 },
    };
    const normalizedFrame = normalizeChildForFlex(incomingFrame, { fromDifferentParent: true });
    expect(normalizedFrame.visualOffset).toBeUndefined();
    expect(normalizedFrame.layoutChild?.position).toBe('relative');
    const solvedStack = computeAutoLayoutNodes([stack, normalizedFrame]);
    const solvedFrame = solvedStack.find((node) => node.id === 'incoming-frame')!;
    expect(solvedFrame.x).toBe(130);
    expect(solvedFrame.y).toBe(110);

    const grid = makeFrame('incoming-grid', 360, 60, 280, 220, {
      mode: 'grid',
      direction: 'row',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'stretch',
      gridColumns: 1,
      gap: 0,
      columnGap: 0,
      rowGap: 0,
      padding: { top: 40, right: 20, bottom: 20, left: 30 },
    });
    const sourceEllipse = createEllipseNode(0);
    const incomingEllipse = {
      ...sourceEllipse,
      id: 'incoming-ellipse',
      parentId: grid.id,
      x: 390,
      y: 60,
      width: 28,
      height: 28,
      visualOffset: { x: 14, y: -90 },
    };
    const normalizedEllipse = normalizeChildForGrid(incomingEllipse, { fromDifferentParent: true });
    expect(normalizedEllipse.visualOffset).toBeUndefined();
    expect(normalizedEllipse.layoutChild?.position).toBe('relative');
    const solvedGrid = computeAutoLayoutNodes([grid, normalizedEllipse]);
    const solvedEllipse = solvedGrid.find((node) => node.id === 'incoming-ellipse')!;
    expect(solvedEllipse.x).toBe(390);
    expect(solvedEllipse.y).toBe(100);

    const absoluteChild = {
      ...incomingEllipse,
      id: 'absolute-decoration',
      layoutChild: { position: 'absolute' as const },
    };
    const normalizedAbsolute = normalizeChildForGrid(absoluteChild, { fromDifferentParent: true });
    expect(normalizedAbsolute.visualOffset).toEqual({ x: 14, y: -90 });
  });

  it('keeps Pad: 0 and Gap: 0 exact in solved Stack geometry and emitted CSS, and clips overflow at the Frame edge', () => {
    const zeroFrame = makeFrame('zero-spacing-stack', 80, 60, 260, 180, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap: 0,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
      paddingMode: 'uniform',
      overflow: 'clip',
    }, { clipContent: true });
    const first = makeRect('zero-first', zeroFrame.id, 80, 20);
    const second = makeRect('zero-second', zeroFrame.id, 80, 20);
    const solved = computeAutoLayoutNodes([zeroFrame, first, second]);
    expect(solved.find((node) => node.id === 'zero-first')?.x).toBe(80);
    expect(solved.find((node) => node.id === 'zero-first')?.y).toBe(60);
    expect(solved.find((node) => node.id === 'zero-second')?.y).toBe(80);
    expect(getLayerFrameClipAncestorIds(solved, 'zero-first')).toEqual(['zero-spacing-stack']);

    const project = createInitialProject();
    getActivePage(project).document.nodes = solved;
    const roundTripped = JSON.parse(JSON.stringify(project));
    expect(validateProject(roundTripped).ok).toBe(true);
    const compiled = compilePageHtmlCss(roundTripped, getActivePage(roundTripped));
    expect(compiled.cssFile.content).toContain('gap: 0px;');
    expect(compiled.cssFile.content).toContain('padding: 0px;');
    expect(compiled.cssFile.content).toContain('overflow: clip;');
  });

  it('Uniform padding overwrites every prior side and manual spacing edits clear only their matching token bindings', () => {
    expect(buildUniformPaddingValues({
      top: 0,
      right: 24,
      bottom: 40,
      left: 12,
    })).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });

    expect(clearLayoutTokenBindings({
      fill: 'color-primary',
      gap: 'spacing-12',
      padding: 'spacing-24',
    }, { padding: true, gap: true })).toEqual({
      fill: 'color-primary',
    });
  });

  it('supports weighted Fill (fr) and Relative (%) sizing with Min/Max bounds', () => {
    const stack = makeFrame('sizing-row', 0, 0, 440, 200, {
      mode: 'flex',
      direction: 'row',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap: 20,
      padding: { top: 20, right: 20, bottom: 20, left: 20 },
    });
    // Inner width = 400; inner height = 160
    // relItem: 25% of 400 = 100px width, 50% of 160 = 80px height
    const relItem = makeRect('rel', 'sizing-row', 50, 50, {
      layoutChild: {
        widthMode: 'relative',
        widthPercent: 25,
        heightMode: 'relative',
        heightPercent: 50,
      },
    });
    // Remaining for fill: 400 - 100 - 2*20 = 260 split 1fr : 3fr => initial 65 & 195;
    // fill-3 clamps at maxWidth: 160 and the unused 35px redistributes to fill-1 => 100 & 160 (total 260)
    const fill1 = makeRect('fill-1', 'sizing-row', 40, 40, {
      layoutChild: { widthMode: 'fill', flexGrow: 1, heightMode: 'fixed' },
    });
    const fill3 = makeRect('fill-3', 'sizing-row', 40, 40, {
      layoutChild: { widthMode: 'fill', flexGrow: 3, maxWidth: 160, heightMode: 'fixed' },
    });

    const solved = computeAutoLayoutNodes([stack, relItem, fill1, fill3]);
    const relOut = solved.find((n) => n.id === 'rel')!;
    const f1Out = solved.find((n) => n.id === 'fill-1')!;
    const f3Out = solved.find((n) => n.id === 'fill-3')!;

    expect(relOut.width).toBe(100);
    expect(relOut.height).toBe(80);
    expect(f1Out.width).toBe(100); // absorbs 35px surplus after fill-3 clamps to maxWidth: 160
    expect(f3Out.width).toBe(160); // clamped by maxWidth: 160
  });

  it('pins position:absolute children via constraints without disturbing in-flow Stack siblings', () => {
    const card = makeFrame('card', 100, 100, 320, 200, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap: 12,
      padding: { top: 20, right: 20, bottom: 20, left: 20 },
    });
    const title = makeRect('title', 'card', 180, 32);
    const body = makeRect('body', 'card', 240, 48);
    const badge = makeRect('badge', 'card', 40, 24, {
      layoutChild: {
        position: 'absolute',
        constraints: { horizontal: 'right', vertical: 'top' },
        zIndex: 12,
      },
    });
    const centerOrb = makeRect('orb', 'card', 30, 30, {
      layoutChild: {
        position: 'absolute',
        constraints: { horizontal: 'center', vertical: 'center' },
      },
    });

    const solved = computeAutoLayoutNodes([card, title, badge, body, centerOrb]);
    const titleOut = solved.find((n) => n.id === 'title')!;
    const bodyOut = solved.find((n) => n.id === 'body')!;
    const badgeOut = solved.find((n) => n.id === 'badge')!;
    const orbOut = solved.find((n) => n.id === 'orb')!;

    // In-flow siblings ignore badge & orb completely
    expect(titleOut.x).toBe(120);
    expect(titleOut.y).toBe(120);
    expect(bodyOut.x).toBe(120);
    expect(bodyOut.y).toBe(164); // 120 + 32 + 12

    // Badge pinned top-right inside padding box: 100 + 320 - 20 - 40 = 360, y = 120
    expect(badgeOut.x).toBe(360);
    expect(badgeOut.y).toBe(120);

    // Center orb pinned to center of container: x = 100 + (320 - 30)/2 = 245, y = 100 + (200 - 30)/2 = 185
    expect(orbOut.x).toBe(245);
    expect(orbOut.y).toBe(185);
  });

  it('packs Grid children with gridColumnSpan across columns cleanly', () => {
    const grid = makeFrame('bento', 0, 0, 340, 300, {
      mode: 'grid',
      direction: 'row',
      gridColumns: 3,
      gap: 10,
      columnGap: 10,
      rowGap: 12,
      padding: { top: 10, right: 10, bottom: 10, left: 10 },
      alignItems: 'stretch',
    });
    // Inner width = 320; 3 cols with 2*10 = 20 gap => 100px per column
    const hero = makeRect('hero', 'bento', 50, 80, {
      layoutChild: { gridColumnSpan: 2, widthMode: 'fill', heightMode: 'fixed' },
    });
    const side = makeRect('side', 'bento', 50, 80);
    const nextRow = makeRect('next-row', 'bento', 50, 60);

    const solved = computeAutoLayoutNodes([grid, hero, side, nextRow]);
    const heroOut = solved.find((n) => n.id === 'hero')!;
    const sideOut = solved.find((n) => n.id === 'side')!;
    const nextOut = solved.find((n) => n.id === 'next-row')!;

    expect(heroOut.x).toBe(10);
    expect(heroOut.y).toBe(10);
    expect(heroOut.width).toBe(210); // 100 + 10 + 100

    expect(sideOut.x).toBe(230); // 10 + 210 + 10
    expect(sideOut.y).toBe(10);
    expect(sideOut.width).toBe(100);

    expect(nextOut.x).toBe(10);
    expect(nextOut.y).toBe(102); // 10 + 80 + 12
    expect(nextOut.width).toBe(100);
  });

  it('respects layout.overflow for canvas clipping and passes .flop validation + HTML/CSS codegen', () => {
    const project = createInitialProject();
    const page = getActivePage(project);

    const visibleFrame = makeFrame(
      'frame-visible',
      0,
      0,
      400,
      200,
      {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'space-evenly',
        alignItems: 'center',
        gap: 16,
        padding: { top: 12, right: 24, bottom: 12, left: 24 },
        paddingMode: 'per-side',
        overflow: 'visible',
      },
      { clipContent: false },
    );

    const scrollGrid = makeFrame(
      'frame-scroll-grid',
      0,
      240,
      400,
      200,
      {
        mode: 'grid',
        direction: 'row',
        gridColumns: 3,
        gap: 12,
        columnGap: 12,
        rowGap: 16,
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
        paddingMode: 'uniform',
        overflow: 'scroll',
      },
      { clipContent: true },
    );

    const fillChild = makeRect('child-fill', 'frame-visible', 100, 40, {
      layoutChild: { widthMode: 'fill', flexGrow: 2, heightMode: 'relative', heightPercent: 50 },
    });
    const absChild = makeRect('child-abs', 'frame-visible', 32, 32, {
      layoutChild: {
        position: 'absolute',
        constraints: { horizontal: 'right', vertical: 'top' },
        zIndex: 15,
      },
    });
    const spanChild = makeRect('child-span', 'frame-scroll-grid', 100, 60, {
      layoutChild: { gridColumnSpan: 2, widthMode: 'fill', heightMode: 'fixed' },
    });

    page.document.nodes = [visibleFrame, fillChild, absChild, scrollGrid, spanChild];

    // Canvas clipping respects overflow: visible vs scroll
    expect(getLayerFrameClipAncestorIds(page.document.nodes, 'child-fill')).toEqual([]);
    expect(getLayerFrameClipAncestorIds(page.document.nodes, 'child-span')).toEqual([
      'frame-scroll-grid',
    ]);

    // Round-trip JSON + project schema validation passes cleanly
    const roundTripped = JSON.parse(JSON.stringify(project));
    const validation = validateProject(roundTripped);
    expect(validation.ok).toBe(true);

    // 1:1 HTML/CSS Codegen emits all Framer Auto-Layout CSS rules
    const compiled = compilePageHtmlCss(roundTripped, getActivePage(roundTripped));
    const css = compiled.cssFile.content;
    expect(css).toContain('justify-content: space-evenly;');
    expect(css).toContain('overflow: visible;');
    expect(css).toContain('overflow: auto;');
    expect(css).toContain('flex: 2 1 0%;');
    expect(css).toContain('height: 50%;');
    expect(css).toContain('position: absolute;');
    expect(css).toContain('z-index: 15;');
    expect(css).toContain('grid-column: span 2;');
  });

  it('positions a reparented default TextNode across all 9 alignment cells (top/middle/bottom × left/center/right) after converting Frame from Freeform to Flex', () => {
    const freeformFrame = makeFrame('flex-card', 100, 100, 320, 220, undefined);
    // Text initially created outside the Frame (560x100 default box, far outside frame at x=600, y=500)
    // and then reparented into the Frame via the Layers tab
    const outsideText: TextNode = {
      ...createTextNode(1),
      id: 'txt-hello',
      parentId: 'flex-card',
      x: 600,
      y: 500,
      text: 'Hello Flex',
    };

    const converted = computeFrameModeConversion([freeformFrame, outsideText], 'flex-card', 'flex');
    expect(converted).not.toBeNull();
    const flexFrame = converted!.nextNodes.find((n) => n.id === 'flex-card') as FrameNode;
    const solvedTextStart = converted!.nextNodes.find((n) => n.id === 'txt-hello') as TextNode;

    // Default conversion uses alignItems: 'start' and measures tight intrinsic text bounds (< innerWidth/innerHeight)
    expect(flexFrame.layout?.mode).toBe('flex');
    expect(flexFrame.layout?.alignItems).toBe('start');
    expect(solvedTextStart.width).toBeLessThan(260);
    expect(solvedTextStart.height).toBeLessThan(80);
    expect(solvedTextStart.x).toBe(116); // 100 + padLeft(16)
    expect(solvedTextStart.y).toBe(116); // 100 + padTop(16)

    // Test all 9 cells of the 3x3 alignment matrix in column direction
    const vPositions: Record<'start' | 'center' | 'end', number> = { start: 0, center: 0, end: 0 };
    const hPositions: Record<'start' | 'center' | 'end', number> = { start: 0, center: 0, end: 0 };

    for (const v of ['start', 'center', 'end'] as const) {
      for (const h of ['start', 'center', 'end'] as const) {
        const updatedFrame: FrameNode = {
          ...flexFrame,
          layout: {
            ...flexFrame.layout!,
            direction: 'column',
            justifyContent: v,
            alignItems: h,
          },
        };
        const solved = applyAutoLayoutToNodes([updatedFrame, solvedTextStart], 'flex-card');
        const txt = solved.find((n) => n.id === 'txt-hello')!;
        vPositions[v] = txt.y;
        hPositions[h] = txt.x;
      }
    }

    // Vertical: Top < Middle < Bottom
    expect(vPositions.start).toBe(116);
    expect(vPositions.center).toBeGreaterThan(vPositions.start + 40);
    expect(vPositions.end).toBeGreaterThan(vPositions.center + 40);

    // Horizontal: Left < Center < Right
    expect(hPositions.start).toBe(116);
    expect(hPositions.center).toBeGreaterThan(hPositions.start + 15);
    expect(hPositions.end).toBeGreaterThan(hPositions.center + 15);
  });

  it('keeps a single in-flow Text child locked to its Flex container during canvas drag and prevents clipped children from hijacking hits on a second Flex container', () => {
    const flex1 = makeFrame('flex-1', 80, 80, 260, 160, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 12,
      padding: { top: 16, right: 16, bottom: 16, left: 16 },
    });
    const text1: TextNode = {
      ...createTextNode(1),
      id: 'text-1',
      parentId: 'flex-1',
      text: 'Locked Label',
    };
    const flex2 = makeFrame('flex-2', 420, 80, 260, 160, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'center',
      alignItems: 'center',
      gap: 12,
      padding: { top: 16, right: 16, bottom: 16, left: 16 },
    });

    // Even if a child in flex-1 is temporarily positioned outside flex-1 over flex-2 (clipped by flex-1),
    // hitTestNodesAtPoint at flex-2's coordinates must hit flex-2, NEVER the clipped child of flex-1.
    const clippedTextInFlex1: TextNode = {
      ...text1,
      x: 430,
      y: 90,
      width: 240,
      height: 100,
    };
    const rawNodes: DesignNode[] = [flex1, clippedTextInFlex1, flex2];
    const layerStates = getEffectiveLayerStates(rawNodes);
    const hitOnFlex2 = hitTestNodesAtPoint(rawNodes, { x: 460, y: 120 }, layerStates);
    expect(hitOnFlex2).toBe('flex-2');

    // Solve auto-layout for flex-1 + text-1 + flex-2
    const solvedNodes = applyAutoLayoutToNodes([flex1, text1, flex2]);
    const solvedFlex1 = solvedNodes.find((n) => n.id === 'flex-1')!;
    const solvedText1 = solvedNodes.find((n) => n.id === 'text-1')!;

    // Dragging when the pointer hits the single in-flow child `text-1` moves `flex-1` and `text-1` locked together
    const document: FolioDocument = { ...getActiveDocument(createInitialProject()), nodes: solvedNodes };
    const ctx: CanvasToolContext = {
      document,
      canvasNodes: solvedNodes,
      selectableNodes: solvedNodes,
      otherNodes: solvedNodes,
      selectedNodeIds: ['flex-1'],
      selectedNodes: [solvedFlex1],
      selectionBounds: null,
      zoom: 1,
      pan: { x: 0, y: 0 },
      viewportWidth: 1280,
      session: null,
    };
    const makePtr = (x: number, y: number, targetNodeId: string | null = null, modifiers: Partial<CanvasToolPointerInput> = {}): CanvasToolPointerInput => ({
      pointerId: 1,
      button: 0,
      point: { x, y },
      clientX: x,
      clientY: y,
      viewportAnchor: { x: 0, y: 0 },
      targetNodeId,
      resizeHandle: null,
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      ...modifiers,
    });

    // Layout mode (including Ctrl-only drag) must not write a free visual offset.
    const childDown = selectTool.onPointerDown(
      makePtr(solvedText1.x + 10, solvedText1.y + 10, 'text-1'),
      ctx,
    );
    const childMoved = selectTool.onPointerMove(
      makePtr(solvedText1.x + 110, solvedText1.y + 70, 'text-1', { ctrlKey: true }),
      { ...ctx, session: childDown.session ?? null },
    );
    const childUp = selectTool.onPointerUp(
      makePtr(solvedText1.x + 110, solvedText1.y + 70, 'text-1', { ctrlKey: true }),
      { ...ctx, session: childMoved.session ?? null },
    );
    expect(childUp.commitNodes).toBeUndefined();

    // Ctrl+Alt+Drag is the explicit visual-translate override (visualOffset -> CSS translateX/Y).
    const offsetDown = selectTool.onPointerDown(
      makePtr(solvedText1.x + 10, solvedText1.y + 10, 'text-1'),
      ctx,
    );
    const offsetMoved = selectTool.onPointerMove(
      makePtr(solvedText1.x + 110, solvedText1.y + 70, 'text-1', { ctrlKey: true, altKey: true }),
      { ...ctx, session: offsetDown.session ?? null },
    );
    const offsetUp = selectTool.onPointerUp(
      makePtr(solvedText1.x + 110, solvedText1.y + 70, 'text-1', { ctrlKey: true, altKey: true }),
      { ...ctx, session: offsetMoved.session ?? null },
    );
    expect(offsetUp.commitNodes).toHaveLength(1);
    const offsetText1 = offsetUp.commitNodes!.find((n) => n.id === 'text-1')!;
    expect(offsetText1.x).toBe(solvedText1.x);
    expect(offsetText1.y).toBe(solvedText1.y);
    expect(offsetText1.visualOffset).toEqual({ x: 100, y: 60 });

    // Dragging the Flex container `flex-1` itself still moves `flex-1` and `text-1` locked together
    const down = selectTool.onPointerDown(
      makePtr(solvedFlex1.x + 10, solvedFlex1.y + 10, 'flex-1'),
      ctx,
    );
    const moved = selectTool.onPointerMove(
      makePtr(solvedFlex1.x + 110, solvedFlex1.y + 70, 'flex-1'),
      { ...ctx, session: down.session ?? null },
    );
    const up = selectTool.onPointerUp(
      makePtr(solvedFlex1.x + 110, solvedFlex1.y + 70, 'flex-1'),
      { ...ctx, session: moved.session ?? null },
    );

    expect(up.commitNodes).toBeDefined();
    const committedFlex1 = up.commitNodes!.find((n) => n.id === 'flex-1')!;
    const committedText1 = up.commitNodes!.find((n) => n.id === 'text-1')!;
    expect(committedFlex1.x - solvedFlex1.x).toBe(100);
    expect(committedFlex1.y - solvedFlex1.y).toBe(60);
    expect(committedText1.x - solvedText1.x).toBe(100);
    expect(committedText1.y - solvedText1.y).toBe(60);
  });

  it('re-renders InspectorFrameLayoutSection when a Flex container moves on canvas so 9-box edits never snap the container back to its old coordinates', () => {
    const beforeMove = makeFrame('flex-move', 100, 100, 320, 200, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap: 12,
      padding: { top: 16, right: 16, bottom: 16, left: 16 },
    });
    const afterMove: FrameNode = {
      ...beforeMove,
      x: 480,
      y: 340,
    };

    const noop = () => {};
    const baseProps = {
      selectedNode: beforeMove,
      parentNode: null,
      activeBreakpoint: 'desktop' as const,
      onUpdateSelected: noop,
      onApplyAutoLayout: noop,
      onConvertFrameLayoutMode: noop,
      onCommitEdit: noop,
      onHoverHint: noop,
    };

    // Moving the Frame changes selectedNode.x / selectedNode.y -> comparator MUST return false so memo refreshes props
    expect(
      areInspectorFrameLayoutPropsEqual(baseProps, {
        ...baseProps,
        selectedNode: afterMove,
      }),
    ).toBe(false);
  });

  it('places Hug text accurately across all 9 alignment cells in both row and column directions while staying strictly inside uniform, per-side, zero, and asymmetric padding', () => {
    const paddingCases = [
      { name: 'uniform', padding: { top: 16, right: 16, bottom: 16, left: 16 } },
      { name: 'zero', padding: { top: 0, right: 0, bottom: 0, left: 0 } },
      { name: 'asymmetric', padding: { top: 8, right: 40, bottom: 28, left: 12 } },
    ] as const;

    const axisValues = ['start', 'center', 'end'] as const;

    for (const padCase of paddingCases) {
      for (const direction of ['row', 'column', 'row-reverse', 'column-reverse'] as const) {
        const isRow = direction === 'row' || direction === 'row-reverse';
        const frame = makeFrame('frame-9box', 50, 60, 360, 240, {
          mode: 'flex',
          direction,
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 12,
          padding: padCase.padding,
        });
        const textNode: TextNode = {
          ...createTextNode(1),
          id: 'txt-9box',
          parentId: 'frame-9box',
          text: 'Badge',
          style: {
            ...createTextNode(1).style,
            fontSize: 20,
          },
          layoutChild: {
            widthMode: 'hug',
            heightMode: 'hug',
          },
        };

        const contentX = frame.x + padCase.padding.left;
        const contentY = frame.y + padCase.padding.top;
        const innerW = frame.width - padCase.padding.left - padCase.padding.right;
        const innerH = frame.height - padCase.padding.top - padCase.padding.bottom;

        const recordedX: Record<'start' | 'center' | 'end', number> = { start: 0, center: 0, end: 0 };
        const recordedY: Record<'start' | 'center' | 'end', number> = { start: 0, center: 0, end: 0 };

        for (const vAlign of axisValues) {
          for (const hAlign of axisValues) {
            const justifyContent = isRow ? hAlign : vAlign;
            const alignItems = isRow ? vAlign : hAlign;
            const testFrame: FrameNode = {
              ...frame,
              layout: {
                ...frame.layout!,
                justifyContent,
                alignItems,
              },
            };
            const solved = computeAutoLayoutNodes([testFrame, textNode]);
            const solvedTxt = solved.find((n) => n.id === 'txt-9box')!;

            // Must stay strictly within the container's padded content box
            expect(solvedTxt.x).toBeGreaterThanOrEqual(contentX);
            expect(solvedTxt.y).toBeGreaterThanOrEqual(contentY);
            expect(solvedTxt.x + solvedTxt.width).toBeLessThanOrEqual(contentX + innerW);
            expect(solvedTxt.y + solvedTxt.height).toBeLessThanOrEqual(contentY + innerH);

            // Verify exact alignment formula
            const expectedX =
              hAlign === 'start'
                ? contentX
                : hAlign === 'center'
                  ? Math.round((contentX + (innerW - solvedTxt.width) / 2) * 100) / 100
                  : Math.round((contentX + innerW - solvedTxt.width) * 100) / 100;
            const expectedY =
              vAlign === 'start'
                ? contentY
                : vAlign === 'center'
                  ? Math.round((contentY + (innerH - solvedTxt.height) / 2) * 100) / 100
                  : Math.round((contentY + innerH - solvedTxt.height) * 100) / 100;

            expect(solvedTxt.x).toBe(expectedX);
            expect(solvedTxt.y).toBe(expectedY);

            recordedX[hAlign] = solvedTxt.x;
            recordedY[vAlign] = solvedTxt.y;
          }
        }

        expect(recordedX.start).toBeLessThan(recordedX.center);
        expect(recordedX.center).toBeLessThan(recordedX.end);
        expect(recordedY.start).toBeLessThan(recordedY.center);
        expect(recordedY.center).toBeLessThan(recordedY.end);
      }
    }
  });

  it('never shifts an explicitly oversized Fixed child to negative offsets outside top/left padding when centered or end-aligned', () => {
    const frame = makeFrame('small-frame', 100, 100, 200, 120, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'center',
      alignItems: 'end',
      gap: 8,
      padding: { top: 20, right: 20, bottom: 20, left: 20 },
    });
    // Explicitly fixed text node (width: 300, height: 150) larger than innerWidth (160) × innerHeight (80)
    const fixedOversizedText: TextNode = {
      ...createTextNode(1),
      id: 'oversized-fixed',
      parentId: 'small-frame',
      width: 300,
      height: 150,
      text: 'Explicit Fixed Oversized Box',
      layoutChild: {
        widthMode: 'fixed',
        heightMode: 'fixed',
      },
    };

    const solved = computeAutoLayoutNodes([frame, fixedOversizedText]);
    const out = solved.find((n) => n.id === 'oversized-fixed')!;

    // Explicit fixed size is preserved without silent mutation
    expect(out.width).toBe(300);
    expect(out.height).toBe(150);
    // Clamped at contentX (120) and contentY (120), never shifted to < 120 by negative freeSpace/crossOffset
    expect(out.x).toBe(120);
    expect(out.y).toBe(120);
  });

  it('re-measures wrapped height of a Hug-height text node when its width is constrained or stretched in a narrow Flex container', () => {
    const narrowFrame = makeFrame('narrow-col', 0, 0, 180, 300, {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'stretch',
      gap: 12,
      padding: { top: 16, right: 16, bottom: 16, left: 16 },
    });
    const longText: TextNode = {
      ...createTextNode(1),
      id: 'long-wrap-txt',
      parentId: 'narrow-col',
      text: 'This is a long sentence that wraps across multiple lines inside a narrow flex container',
      style: {
        ...createTextNode(1).style,
        fontSize: 20,
        lineHeight: 1.3,
      },
      layoutChild: {
        widthMode: 'fill',
        heightMode: 'hug',
      },
    };

    const solved = computeAutoLayoutNodes([narrowFrame, longText]);
    const outTxt = solved.find((n) => n.id === 'long-wrap-txt')!;

    // Inner width = 180 - 32 = 148
    expect(outTxt.width).toBe(148);
    // Single line height at 20px * 1.3 is 26px; wrapped multiline height must be >= 3 lines (> 70px)
    expect(outTxt.height).toBeGreaterThan(70);
  });
});


