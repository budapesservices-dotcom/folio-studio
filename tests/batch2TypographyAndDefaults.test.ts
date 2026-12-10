import { planLayerMoveTransaction } from '../src/engines/layout/reparentingTransaction';
import { describe, expect, it } from 'vitest';
import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createLineNode,
  createPolygonNode,
  createRectNode,
  createStarNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { CURATED_FONT_FAMILIES, collectProjectGoogleFontFaces, ensureStudioPreviewGoogleFontsLoaded } from '../src/core/document/fonts';
import { computeTextVisualBounds, measureTextIntrinsicBounds, measureTextLineWidth } from '../src/core/document/typography';
import { DEFAULT_CANVAS_TOOL_OPTIONS } from '../src/core/tools/operationContract/types';
import { getVisualSelectionBounds } from '../src/engines/canvas/geometry';

describe('Batch 2 Audit — Default Colors, Typography, Weights & Visual Contour', () => {
  it('uses glyph bounds for intrinsic no-wrap text, but keeps fixed-width and wrapped layout bounds', () => {
    const base = createTextNode(0);
    const text = 'Hi';
    const intrinsic = measureTextIntrinsicBounds(text, {
      fontSize: base.style.fontSize,
      fontFamily: base.style.fontFamily,
      fontWeight: base.style.fontWeight,
      lineHeight: base.style.lineHeight,
      letterSpacing: base.style.letterSpacing,
      textWrap: 'nowrap',
    });
    const intrinsicText = {
      ...base,
      x: 100,
      y: 200,
      text,
      width: Math.max(24, Math.ceil(intrinsic.width)),
      height: Math.max(24, Math.ceil(intrinsic.height)),
      style: { ...base.style, textWrap: 'nowrap' as const },
    };
    const intrinsicSelection = getVisualSelectionBounds([intrinsicText]);
    const visual = computeTextVisualBounds(intrinsicText);
    expect(intrinsicSelection).toEqual({ x: visual.x, y: visual.y, width: visual.width, height: visual.height });
    expect(intrinsicSelection!.width).toBeLessThan(100);

    const fixedNoWrap = { ...intrinsicText, width: 560, height: 160 };
    expect(getVisualSelectionBounds([fixedNoWrap])).toEqual({ x: 100, y: 200, width: 560, height: 160 });

    const wrapped = { ...fixedNoWrap, style: { ...fixedNoWrap.style, textWrap: 'wrap' as const } };
    expect(getVisualSelectionBounds([wrapped])).toEqual({ x: 100, y: 200, width: 560, height: 160 });
  });

  it('collects only the actual curated Google Font weights used by project text', () => {
    const project = createInitialProject('Font faces');
    const base = createTextNode(0);
    project.pages[0].document.nodes = [
      { ...base, id: 'font-light', style: { ...base.style, fontWeight: 300 } },
      { ...base, id: 'font-medium', style: { ...base.style, fontWeight: 500 } },
    ];
    expect(collectProjectGoogleFontFaces(project)).toEqual([
      { family: 'Inter', weight: 300 },
      { family: 'Inter', weight: 500 },
    ]);
  });

  it('requests Light, Regular and Medium faces for Inter Inspector previews', () => {
    expect(ensureStudioPreviewGoogleFontsLoaded(['Inter'])).toContain('family=Inter:wght@300;400;500');
  });


  it('defaults basic shapes, text, and drawing tools to #000000 while keeping Frame neutral', () => {
    expect(createRectNode(0).style.fill).toBe('#000000');
    expect(createEllipseNode(0).style.fill).toBe('#000000');
    expect(createTriangleNode(0, 0, 100, 100).style.fill).toBe('#000000');
    expect(createPolygonNode(0, 0, 100, 100).style.fill).toBe('#000000');
    expect(createStarNode(0, 0, 100, 100).style.fill).toBe('#000000');
    expect(createLineNode(0, 0, 100, 0, { arrowEnd: true }).style.stroke).toBe('#000000');
    expect(createTextNode(0).style.fill).toBe('#000000');

    expect(DEFAULT_CANVAS_TOOL_OPTIONS.fillColor).toBe('#000000');
    expect(DEFAULT_CANVAS_TOOL_OPTIONS.strokeColor).toBe('#000000');
    expect(DEFAULT_CANVAS_TOOL_OPTIONS.brushColor).toBe('#000000');
    expect(DEFAULT_CANVAS_TOOL_OPTIONS.paintBucketColor).toBe('#000000');

    // Frame stays neutral container
    expect(createFrameNode().style.fill).toBe('#FFFFFF');
  });

  it('creates Text nodes with Inter, Medium size, Regular weight, Center/Middle align, and tight intrinsic bounds', () => {
    const t = createTextNode(0);
    expect(t.style.fontFamily).toContain('Inter');
    expect(t.style.fontSize).toBe(24);
    expect(t.style.fontWeight).toBe(400);
    expect(t.style.textAlign).toBe('center');
    expect(t.style.verticalAlign).toBe('middle');
    expect(t.width).toBeLessThan(300);
    expect(t.height).toBeLessThan(60);
  });

  it('registers weight 300 on Inter and distinguishes 300 / 400 / 500 in fallback width metrics', () => {
    const inter = CURATED_FONT_FAMILIES.find((f) => f.family === 'Inter');
    expect(inter?.weights).toContain(300);
    expect(inter?.weights).toContain(400);
    expect(inter?.weights).toContain(500);

    const w300 = measureTextLineWidth('Typography Weight Check', {
      fontSize: 24,
      fontFamily: 'Inter, system-ui, sans-serif',
      fontWeight: 300,
      letterSpacing: 0,
    });
    const w400 = measureTextLineWidth('Typography Weight Check', {
      fontSize: 24,
      fontFamily: 'Inter, system-ui, sans-serif',
      fontWeight: 400,
      letterSpacing: 0,
    });
    const w500 = measureTextLineWidth('Typography Weight Check', {
      fontSize: 24,
      fontFamily: 'Inter, system-ui, sans-serif',
      fontWeight: 500,
      letterSpacing: 0,
    });
    expect(w300).toBeLessThan(w400);
    expect(w400).toBeLessThan(w500);
  });

  it('hugs visible centered/middle text inside an oversized box via computeTextVisualBounds', () => {
    const t = {
      ...createTextNode(0),
      x: 100,
      y: 200,
      width: 560,
      height: 160,
      text: 'Hi',
    };
    const bounds = computeTextVisualBounds(t);
    expect(bounds.width).toBeLessThan(100);
    expect(bounds.height).toBeLessThan(50);
    // Centered horizontally and vertically inside 560x160 box
    expect(bounds.x + bounds.width / 2).toBeCloseTo(100 + 280, 0);
    expect(bounds.y + bounds.height / 2).toBeGreaterThan(240);
    expect(bounds.y + bounds.height / 2).toBeLessThan(320);
  });
  it('auto-structures click-drawn text + line + arrow dropped into a Frame without ghost-box overlap', () => {
    const frame = { ...createFrameNode(20, 20, 184, 140), id: 'frame-shop' };
    const textBase = createTextNode(0);
    const shopText = {
      ...textBase,
      id: 'txt-shop',
      x: 34,
      y: 62,
      width: 108,
      height: 28,
      text: 'Shop Now',
      style: { ...textBase.style, fontSize: 20 },
    };
    const underline = { ...createLineNode(34, 94, 140, 94, { strokeWidth: 2 }), id: 'line-sub' };
    const arrow = {
      ...createLineNode(152, 76, 178, 76, { arrowEnd: true, strokeWidth: 2 }),
      id: 'arrow-cta',
    };

    const plan = planLayerMoveTransaction(
      [frame, shopText, underline, arrow],
      ['txt-shop', 'line-sub', 'arrow-cta'],
      'frame-shop',
      'inside',
    );
    const nextFrame = plan.nextNodes.find((n) => n.id === 'frame-shop');
    expect(plan.moved).toBe(true);
    expect(plan.blocked).toBe(false);
    expect(nextFrame?.layout?.mode).toBe('flex');
  });
});
