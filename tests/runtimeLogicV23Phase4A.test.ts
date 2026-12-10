import { describe, expect, it } from 'vitest';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioDocument,
  FrameNode,
  RectNode,
} from '../src/core/document/types';
import {
  applyMatrixToPoint,
  computeAncestorChainMatrix,
  computeNodeWorldMatrix,
  computeNodesVisualWorldBounds,
  decomposeMatrix2D,
  formatNodeCssTransformOrigin,
  getNodeVisualTransform,
  parseCssTransformToMatrix,
  transformBoxToWorldCorners,
} from '../src/core/transform';
import { applyAnimatedPosesToDocument } from '../src/engines/animation/evaluator/poseApplication';
import { resolveNodeEffectiveSvgTransform } from '../src/engines/canvas/transformUtils';
import {
  getNodeBasePropertyValue,
  type PrototypeNodeOverride,
} from '../src/engines/prototype/overrideResolution';
import {
  compensateRuntimeTransformForOriginSwitch,
  computeVisualTransformDelta,
} from '../src/engines/prototype/transformValue';
import { normalizeRuntimeTransformOriginCss } from '../src/engines/prototype/runtimeSetLayerAction';
import {
  buildVisualBoundsOptionsFromOverrides,
  computeFitContentComponentView,
} from '../src/app/workspace/canvasViewState';

function makeFrame(id: string, overrides: Partial<FrameNode> = {}): FrameNode {
  return {
    id,
    name: id,
    type: 'frame',
    x: 100,
    y: 100,
    width: 200,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#1e293b',
      stroke: '#38bdf8',
      strokeWidth: 2,
      radius: 8,
    },
    ...overrides,
  };
}

function makeRect(id: string, overrides: Partial<RectNode> = {}): RectNode {
  return {
    id,
    name: id,
    type: 'rect',
    x: 120,
    y: 120,
    width: 80,
    height: 40,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#6366f1',
      stroke: '#ffffff',
      strokeWidth: 1,
      radius: 4,
    },
    ...overrides,
  };
}

function makeInstance(
  id: string,
  componentId: string,
  overrides: Partial<ComponentInstanceNode> = {},
): ComponentInstanceNode {
  return {
    id,
    name: id,
    type: 'component-instance',
    componentId,
    overrides: {},
    x: 100,
    y: 100,
    width: 100,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    ...overrides,
  };
}

function makeDoc(nodes: DesignNode[], width = 800, height = 600): FolioDocument {
  return {
    id: 'doc-4a',
    name: 'Phase 4A Doc',
    width,
    height,
    background: '#0f172a',
    nodes,
  };
}

describe('V2.3 Phase 4A — Animation/Motion, Prototype Runtime, Node Logic & Fit Content Parity', () => {
  it('composes animation playback cleanly over persistent scaleX/scaleY, visualOffset, and customPivot with exact shear and zero AST mutation', () => {
    const parent = makeFrame('parent', {
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      scaleX: 2,
      scaleY: 0.5,
      visualOffset: { x: 20, y: 10 },
      customPivot: { x: 0, y: 0 }, // Top-left pivot (100, 100)
    });
    const child = makeRect('child', {
      parentId: 'parent',
      x: 120,
      y: 120,
      width: 80,
      height: 40,
      rotation: 30,
      transformOrigin: 'center',
    });
    const baseDoc = makeDoc([parent, child]);
    const baseSnapshot = JSON.stringify(baseDoc);

    // Animate parent: +30px X translation, 1.5x uniform scale, 15deg rotation
    const playedDoc = applyAnimatedPosesToDocument(baseDoc, {
      parent: {
        x: 130,
        y: 100,
        scaleX: 1.5,
        scaleY: 1.5,
        rotation: 15,
      },
    });

    // Base AST is strictly untouched (clean reset when playback stops)
    expect(JSON.stringify(baseDoc)).toBe(baseSnapshot);
    expect(getNodeVisualTransform(baseDoc.nodes[0])).toBeUndefined();
    expect(getNodeVisualTransform(baseDoc.nodes[1])).toBeUndefined();

    const playedMap = new Map(playedDoc.nodes.map((n) => [n.id, n]));
    const playedParent = playedMap.get('parent')!;
    const playedChild = playedMap.get('child')!;

    // Parent slot fields stay unbaked; world matrix reflects additive offset (20+30=50, 10),
    // multiplicative scale (2*1.5=3, 0.5*1.5=0.75), rotation 15deg around customPivot (100, 100)
    expect(playedParent.x).toBe(100);
    expect(playedParent.width).toBe(200);
    const parentWorld = computeNodeWorldMatrix(playedParent, playedMap);
    const parentDecomp = decomposeMatrix2D(parentWorld);
    expect(parentDecomp.scaleX).toBeCloseTo(3, 3);
    expect(parentDecomp.scaleY).toBeCloseTo(0.75, 3);
    expect(parentDecomp.rotationDeg).toBeCloseTo(15, 2);
    const parentPivotLanded = applyMatrixToPoint(parentWorld, { x: 100, y: 100 });
    expect(parentPivotLanded.x).toBeCloseTo(150, 2);
    expect(parentPivotLanded.y).toBeCloseTo(110, 2);

    // Child under non-uniformly scaled parent (3x, 0.75x) with 30deg own rotation preserves exact affine shear
    const childWorld = computeNodeWorldMatrix(playedChild, playedMap);
    const childVisual = getNodeVisualTransform(playedChild);
    expect(childVisual).toBeDefined();
    expect(childVisual!.hasShear).toBe(true);
    expect(Math.abs(decomposeMatrix2D(childWorld).skewXDeg)).toBeGreaterThan(5);

    // Canvas SVG transform matches computeNodeWorldMatrix identically (zero double-rotation/scaling)
    const { svgTransform } = resolveNodeEffectiveSvgTransform(playedChild, undefined, '', playedMap);
    expect(svgTransform).toBeDefined();
    const parsedSvgMatrix = parseCssTransformToMatrix(svgTransform!, 0, 0);
    const worldCorners = transformBoxToWorldCorners(playedChild, childWorld);
    const svgCorners = transformBoxToWorldCorners(playedChild, parsedSvgMatrix);
    for (let i = 0; i < 4; i += 1) {
      expect(svgCorners[i].x).toBeCloseTo(worldCorners[i].x, 1);
      expect(svgCorners[i].y).toBeCloseTo(worldCorners[i].y, 1);
    }
  });

  it('composes PrototypeNodeOverride runtime transforms over persistent V2.3 transforms and resets cleanly when cleared', () => {
    const parent = makeFrame('p-rt', {
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      scaleX: 2,
      scaleY: 0.5,
      transformOrigin: 'top-left',
    });
    const child = makeRect('c-rt', {
      parentId: 'p-rt',
      x: 120,
      y: 120,
      width: 100,
      height: 50,
      scaleX: 1.5,
      scaleY: 1.5,
      visualOffset: { x: 10, y: 20 },
      customPivot: { x: 0.25, y: 0.5 },
    });
    const nodes: DesignNode[] = [parent, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Base property value reflects persistent V2.3 transform
    expect(getNodeBasePropertyValue(child, 'transform')).toBe('translate(10px, 20px) scale(1.5)');
    expect(formatNodeCssTransformOrigin(child)).toBe('25% 50%');
    expect(normalizeRuntimeTransformOriginCss('25% 50%')).toBe('25% 50%');
    expect(normalizeRuntimeTransformOriginCss('top-left')).toBe('0% 0%');

    const overrides: Record<string, PrototypeNodeOverride> = {
      'c-rt': {
        transform: 'translateX(30px) rotate(30deg) scale(2)',
      },
    };

    const worldWithOverride = computeNodeWorldMatrix(child, nodeById, {
      cssTransformsById: { 'c-rt': overrides['c-rt'].transform },
    });
    const { svgTransform, hasOverrideTransform } = resolveNodeEffectiveSvgTransform(
      child,
      overrides,
      '',
      nodeById,
    );
    expect(hasOverrideTransform).toBe(true);
    expect(svgTransform).toBeDefined();

    // SVG matrix matches computeNodeWorldMatrix across all 4 world corners (exact shear preserved)
    const svgMatrix = parseCssTransformToMatrix(svgTransform!, 0, 0);
    const cWorld = transformBoxToWorldCorners(child, worldWithOverride);
    const cSvg = transformBoxToWorldCorners(child, svgMatrix);
    for (let i = 0; i < 4; i += 1) {
      expect(cSvg[i].x).toBeCloseTo(cWorld[i].x, 1);
      expect(cSvg[i].y).toBeCloseTo(cWorld[i].y, 1);
    }
    expect(Math.abs(decomposeMatrix2D(worldWithOverride).skewXDeg)).toBeGreaterThan(5);

    // Clearing runtime override restores exact persistent V2.3 world matrix
    const cleared = resolveNodeEffectiveSvgTransform(child, { 'c-rt': { transform: '' } }, '', nodeById);
    expect(cleared.hasOverrideTransform).toBe(false);
    const baseWorld = computeNodeWorldMatrix(child, nodeById);
    const clearedMatrix = parseCssTransformToMatrix(cleared.svgTransform!, 0, 0);
    const baseCorners = transformBoxToWorldCorners(child, baseWorld);
    const clearedCorners = transformBoxToWorldCorners(child, clearedMatrix);
    for (let i = 0; i < 4; i += 1) {
      expect(clearedCorners[i].x).toBeCloseTo(baseCorners[i].x, 1);
      expect(clearedCorners[i].y).toBeCloseTo(baseCorners[i].y, 1);
    }
  });

  it('keeps Set-in-Canvas deltas drift-free inside scaled/rotated ancestors and zero-jump on runtime origin switch', () => {
    const scaledParent = makeFrame('p-logic', {
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      scaleX: 2,
      scaleY: 0.5,
      rotation: 30,
      transformOrigin: 'top-left',
    });
    const target = makeRect('t-logic', {
      parentId: 'p-logic',
      x: 100,
      y: 100,
      width: 120,
      height: 60,
      scaleX: 1.5,
      scaleY: 0.8,
      visualOffset: { x: 12, y: -8 },
      rotation: 20,
      customPivot: { x: 0.25, y: 0.75 },
    });
    const nodeById = new Map<string, DesignNode>([
      [scaledParent.id, scaledParent],
      [target.id, target],
    ]);

    // 1) Dragging +60px X, +40px Y in world space inside scaled+rotated parent maps 1:1 with zero drift
    const parentWorld = computeAncestorChainMatrix(target, nodeById);
    const delta = computeVisualTransformDelta({ x: 100, y: 100 }, { x: 160, y: 140 }, parentWorld);
    const beforePt = applyMatrixToPoint(
      computeNodeWorldMatrix(target, nodeById),
      { x: target.x, y: target.y },
    );
    const afterPt = applyMatrixToPoint(
      computeNodeWorldMatrix(target, nodeById, {
        cssTransformsById: {
          [target.id]: `translate(${delta.translateX}px, ${delta.translateY}px)`,
        },
      }),
      { x: target.x, y: target.y },
    );
    expect(afterPt.x - beforePt.x).toBeCloseTo(60, 0);
    expect(afterPt.y - beforePt.y).toBeCloseTo(40, 0);

    // 2) Zero-jump origin switch from customPivot (25% 75%) -> top-left (0% 0%) on scaled+offset+rotated node
    const initialCss = 'translate(24px, -16px) rotate(35deg) scale(1.4, 0.7)';
    const beforeSwitchM = computeNodeWorldMatrix(target, nodeById, {
      cssTransformsById: { [target.id]: initialCss },
    });
    const beforeCorners = transformBoxToWorldCorners(target, beforeSwitchM);

    const switched = compensateRuntimeTransformForOriginSwitch({
      node: target,
      rawTransform: initialCss,
      toOrigin: '0% 0%',
    });
    expect(switched.supported).toBe(true);
    const afterSwitchM = computeNodeWorldMatrix(target, nodeById, {
      cssTransformsById: { [target.id]: switched.transform },
      transformOriginsById: { [target.id]: 'top-left' },
    });
    const afterCorners = transformBoxToWorldCorners(target, afterSwitchM);
    for (let i = 0; i < 4; i += 1) {
      expect(afterCorners[i].x).toBeCloseTo(beforeCorners[i].x, 1);
      expect(afterCorners[i].y).toBeCloseTo(beforeCorners[i].y, 1);
    }
  });

  it('measures Fit Content visual world bounds accurately for scaled, offset, rotated, clipped, runtime-overridden, and component-instance nodes without mutating AST', () => {
    const masterComp: ComponentDefinition = {
      id: 'comp-badge',
      name: 'Badge',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'comp-badge-doc',
        name: 'Badge Doc',
        width: 100,
        height: 100,
        background: 'transparent',
        nodes: [
          makeRect('badge-bg', {
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            scaleX: 1.5,
            scaleY: 1,
            transformOrigin: 'top-left',
          }),
        ],
      },
    };

    const scaledBox = makeRect('scaled-box', {
      x: 100,
      y: 100,
      width: 100,
      height: 50,
      scaleX: 2,
      scaleY: 2,
      visualOffset: { x: 50, y: -25 },
      transformOrigin: 'top-left', // visual box: [150..350, 75..175]
    });
    const inst = makeInstance('badge-inst', 'comp-badge', {
      x: 400,
      y: 100,
      width: 100,
      height: 100,
      scaleX: 2,
      scaleY: 1,
      transformOrigin: 'top-left', // inner 150px wide * 2x instance scale = 300px -> [400..700, 100..200]
    });
    const doc = makeDoc([scaledBox, inst], 800, 600);
    const snapshot = JSON.stringify(doc);

    const bounds = computeNodesVisualWorldBounds(doc.nodes, { components: [masterComp] })!;
    expect(bounds.x).toBeCloseTo(150, 1);
    expect(bounds.y).toBeCloseTo(75, 1);
    expect(bounds.width).toBeCloseTo(550, 1); // 700 - 150
    expect(bounds.height).toBeCloseTo(125, 1); // 200 - 75

    // Runtime override shifts scaled-box further left via buildVisualBoundsOptionsFromOverrides
    const rtOpts = buildVisualBoundsOptionsFromOverrides(
      { 'scaled-box': { transform: 'translateX(-100px)' } },
      [masterComp],
    );
    const rtBounds = computeNodesVisualWorldBounds(doc.nodes, rtOpts)!;
    expect(rtBounds.x).toBeCloseTo(50, 1);
    expect(rtBounds.width).toBeCloseTo(650, 1);

    // Fit Content view frames the transformed content cleanly and never mutates AST
    const view = computeFitContentComponentView(doc, 1000, 700, rtOpts);
    expect(view.zoom).toBeGreaterThan(0.15);
    expect(view.zoom).toBeLessThanOrEqual(8);
    expect(JSON.stringify(doc)).toBe(snapshot);
  });
});
