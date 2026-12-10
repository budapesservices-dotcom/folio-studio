import { describe, expect, it } from 'vitest';
import { computeResizeArtboardToContent } from '../src/app/workspace/canvasViewState';
import { NodeShape } from '../src/engines/canvas/artwork';
import type { VNode } from 'preact';
import {
  createFrameNode,
  createInitialProject,
  createLineNode,
  createRectNode,
} from '../src/core/document/factory';
import { getProjectDesignTokens } from '../src/core/document/tokens';
import type { PathNode } from '../src/core/document/types';
import { computeArrowheadSize, resolveArrowPathGeometry } from '../src/core/document/vector';
import { computeNodesVisualWorldBounds } from '../src/core/transform';
import { computeContourTrimIntervals, getNodeContourLengths, intervalsToSvgStrokeDash } from '../src/core/document/pathStudio';
import { buildInlineSvgMarkup } from '../src/engines/codegen/inlineSvgCompiler';
import { buildInlineJsxSvgLines } from '../src/engines/codegen/reactSvgMarkup';
import { applyAutoLayoutToNodes } from '../src/engines/layout/autoLayout';
import { computeFrameModeConversionWithSolver } from '../src/engines/layout/frameConversion';


function collectVNodes(value: unknown, predicate: (vnode: VNode<Record<string, unknown>>) => boolean,
  found: Array<VNode<Record<string, unknown>>> = []): Array<VNode<Record<string, unknown>>> {
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) { for (const item of value) collectVNodes(item,predicate,found); return found; }
  const vnode=value as VNode<Record<string, unknown>>;
  if (!('type' in vnode) || !('props' in vnode)) return found;
  if(predicate(vnode))found.push(vnode);
  collectVNodes(vnode.props?.children,predicate,found);
  return found;
}


describe('Batch 1 Audit — Vector Arrow Shaft Separation', () => {
  it('keeps Trim Path strokes and dash metrics on the shortened arrow shaft', () => {
    for (const trimEnd of [25, 50, 75]) {
      const base=createLineNode(0,0,180,0,{arrowEnd:true,strokeWidth:4});
      const arrow:PathNode={...base,style:{...base.style,trimStart:0,trimEnd}};
      const shafts=collectVNodes(NodeShape({node:arrow}),v=>v.type==='path' && v.props['data-arrow-trimmed-shaft']==='true');
      const geometry=resolveArrowPathGeometry(arrow.points,false,{arrowEnd:true,strokeWidth:arrow.style.strokeWidth});
      const shaftLength=getNodeContourLengths({...arrow,points:geometry.shaftPoints,subpaths:[]})[0] ?? 0;
      const intervals=computeContourTrimIntervals([shaftLength],0,trimEnd,0,'simultaneous')[0] ?? [];
      const expectedDash=intervalsToSvgStrokeDash(shaftLength,intervals);
      expect(shafts).toHaveLength(1);
      expect(shafts[0].props.d).toBe(geometry.shaftD);
      expect(shafts[0].props['stroke-dasharray']).toBe(expectedDash.dasharray);
      expect(shafts[0].props['stroke-dashoffset']).toBe(expectedDash.dashoffset);
      expect(geometry.shaftD).not.toBe('');
    }
  });


  const cases: ReadonlyArray<{ label: string; sx: number; sy: number; ex: number; ey: number }> = [
    { label: 'horizontal left->right', sx: 0, sy: 0, ex: 200, ey: 0 },
    { label: 'horizontal right->left (reversed)', sx: 200, sy: 0, ex: 0, ey: 0 },
    { label: 'vertical top->bottom', sx: 0, sy: 0, ex: 0, ey: 180 },
    { label: 'vertical bottom->top (reversed)', sx: 0, sy: 180, ex: 0, ey: 0 },
    { label: 'diagonal down-right', sx: 0, sy: 0, ex: 160, ey: 120 },
    { label: 'diagonal up-left (reversed)', sx: 160, sy: 120, ex: 0, ey: 0 },
  ];

  for (const tc of cases) {
    it(`trims shaft cleanly to arrowhead base for ${tc.label}`, () => {
      const node = createLineNode(tc.sx, tc.sy, tc.ex, tc.ey, { arrowEnd: true, strokeWidth: 4 });
      const geom = resolveArrowPathGeometry(node.points, false, {
        arrowEnd: true,
        strokeWidth: node.style.strokeWidth,
      });
      const expectedSize = computeArrowheadSize(4);

      expect(geom.heads).toHaveLength(1);
      const head = geom.heads[0];
      const origTip = node.points[node.points.length - 1];
      const shaftEnd = geom.shaftPoints[geom.shaftPoints.length - 1];

      // Tip remains at exact endpoint; shaft ends right at arrowhead baseCenter
      expect(head.tip.x).toBeCloseTo(origTip.x, 1);
      expect(head.tip.y).toBeCloseTo(origTip.y, 1);
      expect(shaftEnd.x).toBeCloseTo(head.baseCenter.x, 1);
      expect(shaftEnd.y).toBeCloseTo(head.baseCenter.y, 1);
      expect(Math.hypot(origTip.x - shaftEnd.x, origTip.y - shaftEnd.y)).toBeCloseTo(expectedSize, 1);
    });
  }

  it('trims both ends for double-headed arrows and preserves separate polygon in HTML & React codegen', () => {
    const base = createLineNode(0, 0, 200, 100, { arrowEnd: true, strokeWidth: 3 });
    const node: PathNode = { ...base, style: { ...base.style, arrowStart: true, arrowEnd: true } };
    const geom = resolveArrowPathGeometry(node.points, false, {
      arrowStart: true,
      arrowEnd: true,
      strokeWidth: 3,
    });
    expect(geom.heads).toHaveLength(2);
    const startHead = geom.heads.find((h) => h.kind === 'start')!;
    const endHead = geom.heads.find((h) => h.kind === 'end')!;
    expect(geom.shaftPoints[0].x).toBeCloseTo(startHead.baseCenter.x, 1);
    expect(geom.shaftPoints[0].y).toBeCloseTo(startHead.baseCenter.y, 1);
    expect(geom.shaftPoints[1].x).toBeCloseTo(endHead.baseCenter.x, 1);
    expect(geom.shaftPoints[1].y).toBeCloseTo(endHead.baseCenter.y, 1);

    const tokens = getProjectDesignTokens(createInitialProject('Arrow'));
    const htmlSvg = buildInlineSvgMarkup(node, tokens, '').join('\n');
    const reactSvg = buildInlineJsxSvgLines(node, tokens, '').join('\n');
    expect(htmlSvg).toContain(`d="${geom.shaftD}"`);
    expect(htmlSvg).toContain('<polygon');
    expect(reactSvg).toContain(geom.shaftD);
    expect(reactSvg).toContain('<polygon');
  });

  it('splits curved Bezier arrows cleanly without piercing the arrowhead', () => {
    const curved: PathNode = {
      ...createLineNode(0, 0, 200, 0, { arrowEnd: true, strokeWidth: 3 }),
      points: [
        { id: 'p0', x: 0, y: 0, pointType: 'smooth', handleOut: { x: 60, y: -80 } },
        { id: 'p1', x: 200, y: 0, pointType: 'smooth', handleIn: { x: 140, y: 80 } },
      ],
    };
    const geom = resolveArrowPathGeometry(curved.points, false, {
      arrowEnd: true,
      strokeWidth: 3,
    });
    expect(geom.heads).toHaveLength(1);
    expect(geom.shaftD).toContain('C ');
    const shaftEnd = geom.shaftPoints[geom.shaftPoints.length - 1];
    expect(Math.hypot(200 - shaftEnd.x, 0 - shaftEnd.y)).toBeGreaterThan(geom.arrowSize * 0.8);
  });
});

describe('Batch 1 Audit — Component Canvas Resize Artboard to Content', () => {
  it('shrinks oversized artboard tightly to scaled/rotated content with margin and zero clipping', () => {
    const parent = {
      ...createFrameNode(0),
      id: 'comp-frame',
      x: 200,
      y: 160,
      width: 400,
      height: 200,
      scaleX: 0.5,
      scaleY: 0.5,
      transformOrigin: 'top-left' as const,
    };
    const child = {
      ...createRectNode(1),
      id: 'comp-child',
      parentId: parent.id,
      x: 220,
      y: 180,
      width: 120,
      height: 80,
    };

    const plan = computeResizeArtboardToContent(
      { width: 1200, height: 900, nodes: [parent, child] },
      { margin: 24 },
    );
    expect(plan).not.toBeNull();
    // Visual bounds of 400x200 scaled 0.5x = 200x100 -> + 48px margin = 248x148
    expect(plan!.width).toBe(248);
    expect(plan!.height).toBe(148);

    // Proportions and scale preserved intact; visual bounds sit cleanly inside [0..width, 0..height]
    const nextParent = plan!.nodes.find((n) => n.id === parent.id)!;
    expect(nextParent.scaleX).toBe(0.5);
    expect(nextParent.width).toBe(400);
    const nextBounds = computeNodesVisualWorldBounds(plan!.nodes)!;
    expect(nextBounds.x).toBeCloseTo(24, 1);
    expect(nextBounds.y).toBeCloseTo(24, 1);
    expect(nextBounds.x + nextBounds.width).toBeCloseTo(plan!.width - 24, 1);
    expect(nextBounds.y + nextBounds.height).toBeCloseTo(plan!.height - 24, 1);
  });

  it('refuses a fitted result that would silently clip content beyond the artboard maximum', () => {
    const oversized={...createRectNode(0),x:0,y:0,width:9000,height:120};
    const plan=computeResizeArtboardToContent({width:1200,height:900,nodes:[oversized]},{margin:24});
    expect(plan).not.toBeNull();
    expect(plan!.exceedsMaximum).toBe(true);
    expect(plan!.width).toBe(8192);
    expect(plan!.contentBounds.width).toBe(9000);
  });
});

describe('Batch 1 Audit — Nested Stack & Grid Gap/Padding Reflow', () => {
  it('infers true columns and measured gaps for a regular 4×4 Freeform-to-Grid conversion', () => {
    const frame={...createFrameNode(0,0,520,420),id:'freeform-grid-frame',
      layout:{mode:'none' as const,direction:'row' as const,gap:12,padding:{top:16,right:16,bottom:16,left:16}}};
    const cells=Array.from({length:16},(_,index)=>{
      const column=index%4,row=Math.floor(index/4);
      return {...createRectNode(index),id:`freeform-grid-cell-${index}`,parentId:frame.id,
        x:40+column*112,y:30+row*84,width:88,height:64};
    });
    const result=computeFrameModeConversionWithSolver([frame,...cells],frame.id,'grid',candidate=>[...candidate]);
    expect(result).not.toBeNull();
    const converted=result!.nextNodes.find(node=>node.id===frame.id)!;
    expect(converted.layout?.mode).toBe('grid');
    expect(converted.layout?.gridColumns).toBe(4);
    expect(converted.layout?.columnGap).toBe(24);
    expect(converted.layout?.rowGap).toBe(20);
    expect(converted.layout?.padding).toEqual({top:30,left:40,right:40,bottom:30});
    expect(result!.childOrderIds).toEqual(cells.map(cell=>cell.id));
  });

  it('recognizes a one-item partial final row without collapsing the three-column grid', () => {
    const frame={...createFrameNode(0,0,520,320),id:'partial-grid-frame',
      layout:{mode:'none' as const,direction:'row' as const,gap:12,padding:{top:16,right:16,bottom:16,left:16}}};
    const cells=Array.from({length:7},(_,index)=>{
      const column=index<6?index%3:0,row=Math.floor(index/3);
      return {...createRectNode(index),id:`partial-grid-cell-${index}`,parentId:frame.id,
        x:40+column*112,y:30+row*84,width:88,height:64};
    });
    const result=computeFrameModeConversionWithSolver([frame,...cells],frame.id,'grid',candidate=>[...candidate]);
    expect(result).not.toBeNull();
    expect(result!.nextNodes.find(node=>node.id===frame.id)?.layout?.gridColumns).toBe(3);
    expect(result!.childOrderIds).toEqual(cells.map(cell=>cell.id));
  });


  it('recomputes direct child and nested subtree positions when gap and padding change', () => {
    const outer = {
      ...createFrameNode(0),
      id: 'outer-stack',
      x: 100,
      y: 100,
      width: 600,
      height: 400,
      layout: {
        mode: 'flex' as const,
        direction: 'column' as const,
        wrap: 'nowrap' as const,
        justifyContent: 'start' as const,
        alignItems: 'start' as const,
        gap: 20,
        padding: { top: 24, right: 24, bottom: 24, left: 30 },
      },
    };
    const innerGrid = {
      ...createFrameNode(1),
      id: 'inner-grid',
      parentId: outer.id,
      x: 0,
      y: 0,
      width: 400,
      height: 120,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 16,
        columnGap: 16,
        rowGap: 12,
        gridColumns: 2,
        padding: { top: 10, right: 10, bottom: 10, left: 10 },
      },
    };
    const g1 = { ...createRectNode(2), id: 'g1', parentId: innerGrid.id, x: 0, y: 0, width: 100, height: 40 };
    const g2 = { ...createRectNode(3), id: 'g2', parentId: innerGrid.id, x: 0, y: 0, width: 100, height: 40 };
    const footer = { ...createRectNode(4), id: 'footer', parentId: outer.id, x: 0, y: 0, width: 200, height: 50 };

    const solved = applyAutoLayoutToNodes([outer, innerGrid, g1, g2, footer]);
    const byId = new Map(solved.map((n) => [n.id, n]));
    expect(byId.get('inner-grid')!.x).toBe(130);
    expect(byId.get('inner-grid')!.y).toBe(124);
    expect(byId.get('footer')!.y).toBe(124 + 120 + 20);
    expect(byId.get('g1')!.x).toBe(130 + 10);
    expect(byId.get('g2')!.x).toBeCloseTo(130 + 10 + byId.get('g1')!.width + 16, 1);
  });
});
