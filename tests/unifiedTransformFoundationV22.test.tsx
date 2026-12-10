import type { VNode } from 'preact';
import { describe, expect, it, vi } from 'vitest';

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    vi.fn(),
  ]),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => ({ current: initial })),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import {
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import {
  canNodeOwnAutoLayout,
  isAutoLayoutContainerNode,
} from '../src/core/document/layers';
import { validateProject } from '../src/core/document/validation';
import type {
  AnimationClip,
  DesignNode,
  FolioDocument,
  FrameNode,
  GroupNode,
  LogicNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import {
  IDENTITY_MATRIX,
  REFERENCE_ORIGIN_LIST,
  applyHierarchicalTransformToNodeBounds,
  applyMatrixToPoint,
  buildHierarchicalDeltaMatrix,
  compensateLocalTransformForOriginSwitch,
  composeTransformAroundPivot,
  computeNodesVisualWorldBounds,
  computePositionPatchForReferenceOrigin,
  computeResizePatchForReferenceOrigin,
  computeRotationPatchForReferenceOrigin,
  decomposeMatrix2D,
  documentToViewportOffset,
  getAnchorCoordinatesForOrigin,
  invertMatrix,
  multiplyMatrices,
  normalizeReferenceOrigin,
  resolveOriginPointInBox,
  scaleNodeHierarchy,
  toCssTransformOrigin,
  transformBoxToWorldAABB,
  viewportOffsetToDocument,
} from '../src/core/transform';
import { resizeNodes } from '../src/engines/canvas/geometry';
import { isAutoLayoutContainer } from '../src/engines/canvas/autoLayoutHandles';
import {
  applyAnimatedPosesToDocument,
  evaluateClipAtTime,
  isMotionEvaluatedNodes,
} from '../src/engines/animation/evaluator';
import {
  computeAutoLayoutNodes,
  computeFrameModeConversion,
  createDefaultAutoLayout,
} from '../src/engines/layout/autoLayout';
import { planLayerMoveTransaction } from '../src/engines/layout/reparentingTransaction';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { evaluateWorkspacePlaybackDocumentWithRigs } from '../src/app/workspace/useMotionPlayback';
import { resolveInspectorContext } from '../src/app/workspace/inspectorContext';
import {
  computeCenteredComponentView,
  computeFitContentComponentView,
} from '../src/app/workspace/canvasViewState';
import {
  computeTransformPreviewOverlayGeometry,
  hitTestTransformPreviewTarget,
  solveTransformPreviewRotateDrag,
  solveTransformPreviewScaleDrag,
} from '../src/app/workspace/nodeLogicTransformHandles';
import { NodeLogicTransformPreview } from '../src/app/workspace/NodeLogicTransformPreview';
import { createPrototypeRuntime } from '../src/engines/prototype/runtime';
import { buildLivePreviewLogicScript } from '../src/engines/prototype/codegen';

function findVNodeByTestId(node: unknown, testId: string): VNode<Record<string, unknown>> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findVNodeByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if (vnode.props && vnode.props['data-testid'] === testId) {
    return vnode;
  }
  if (vnode.props && 'children' in vnode.props) {
    return findVNodeByTestId(vnode.props.children, testId);
  }
  return null;
}

function collectVNodeText(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectVNodeText).join('');
  if (typeof node === 'object' && 'props' in node) {
    const props = (node as VNode<Record<string, unknown>>).props;
    return props && 'children' in props ? collectVNodeText(props.children) : '';
  }
  return '';
}

describe('FOLIO V2.2 — Unified Transform Foundation & Layout Integrity', () => {
  describe('J1. Unified Transform Kernel (2D affine matrices, hierarchy, visual bounds, viewport)', () => {
    it('composes, inverts, decomposes, and round-trips local <-> world coordinates across 3 nesting levels', () => {
      const mGrand = composeTransformAroundPivot({
        pivotX: 100,
        pivotY: 100,
        translateX: 40,
        translateY: -20,
        rotationDeg: 30,
        scaleX: 1.5,
        scaleY: 1.5,
      });
      const mParent = composeTransformAroundPivot({
        pivotX: 150,
        pivotY: 140,
        translateX: 15,
        translateY: 25,
        rotationDeg: -45,
        scaleX: 0.8,
        scaleY: 1.2,
      });
      const mChild = composeTransformAroundPivot({
        pivotX: 160,
        pivotY: 160,
        translateX: 10,
        translateY: 5,
        rotationDeg: 15,
        scaleX: 1.1,
        scaleY: 1.1,
      });

      const world = multiplyMatrices(multiplyMatrices(mGrand, mParent), mChild);
      const inv = invertMatrix(world);
      expect(inv).not.toBeNull();

      const localPt = { x: 182.5, y: 147.25 };
      const worldPt = applyMatrixToPoint(world, localPt);
      const roundTrip = applyMatrixToPoint(inv!, worldPt);
      expect(roundTrip.x).toBeCloseTo(localPt.x, 4);
      expect(roundTrip.y).toBeCloseTo(localPt.y, 4);

      const decomposed = decomposeMatrix2D(
        composeTransformAroundPivot({
          pivotX: 0,
          pivotY: 0,
          translateX: 50,
          translateY: -30,
          rotationDeg: 60,
          scaleX: 2,
          scaleY: 1.5,
        }),
      );
      expect(decomposed.translateX).toBeCloseTo(50, 3);
      expect(decomposed.translateY).toBeCloseTo(-30, 3);
      expect(decomposed.rotationDeg).toBeCloseTo(60, 2);
      expect(decomposed.scaleX).toBeCloseTo(2, 3);
      expect(decomposed.scaleY).toBeCloseTo(1.5, 3);
    });

    it('computes tight visual world AABB for rotated, scaled, nested, and negative-coordinate nodes', () => {
      const rotated: RectNode = {
        ...createRectNode(0),
        id: 'rot-sq',
        x: -150,
        y: -80,
        width: 100,
        height: 100,
        rotation: 45,
      };
      const bounds = computeNodesVisualWorldBounds([rotated]);
      expect(bounds).not.toBeNull();
      expect(bounds!.width).toBeCloseTo(141.42, 1);
      expect(bounds!.height).toBeCloseTo(141.42, 1);
      expect(bounds!.x + bounds!.width / 2).toBeCloseTo(-100, 1);
      expect(bounds!.y + bounds!.height / 2).toBeCloseTo(-30, 1);

      const scaledAabb = transformBoxToWorldAABB(
        { x: 0, y: 0, width: 100, height: 50 },
        composeTransformAroundPivot({ pivotX: 50, pivotY: 25, scaleX: 2, scaleY: 3 }),
      );
      expect(scaledAabb).toEqual({ x: -50, y: -50, width: 200, height: 150 });
    });

    it('round-trips Document <-> Viewport coordinates cleanly', () => {
      const vp = {
        zoom: 1.75,
        panX: -120,
        panY: 64,
        docWidth: 420,
        viewportContentWidth: 836,
      };
      const docCenter = { x: 210, y: 140 };
      const pt = { x: 315, y: 42 };
      const vpOffset = documentToViewportOffset(pt, docCenter, vp);
      const back = viewportOffsetToDocument(vpOffset, docCenter, vp);
      expect(back.x).toBeCloseTo(pt.x, 4);
      expect(back.y).toBeCloseTo(pt.y, 4);
    });
  });

  describe('J2. Frame Resize vs Scale Tool (K) + Parent Scale Animation Inheritance', () => {
    it('separates Frame Resize (bounds only) from Scale Tool K (entire hierarchy including gap/padding/fontSize/radius)', () => {
      const frame: FrameNode = {
        ...createFrameNode(0),
        id: 'f-card',
        x: 100,
        y: 100,
        width: 200,
        height: 100,
        style: { ...createFrameNode(0).style, radius: 12, strokeWidth: 2 },
        layout: {
          ...createDefaultAutoLayout('flex'),
          direction: 'row',
          gap: 16,
          padding: { top: 12, right: 12, bottom: 12, left: 12 },
        },
      };
      const childRect: RectNode = {
        ...createRectNode(1),
        id: 'r-child',
        parentId: 'f-card',
        x: 112,
        y: 112,
        width: 60,
        height: 40,
        style: { ...createRectNode(1).style, radius: 8, strokeWidth: 2 },
      };
      const childText: TextNode = {
        ...createTextNode(2),
        id: 't-child',
        parentId: 'f-card',
        x: 188,
        y: 112,
        width: 80,
        height: 30,
        style: { ...createTextNode(2).style, fontSize: 16 },
      };

      const resizedFrameOnly = resizeNodes(
        [frame],
        { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
        'e',
        100,
        0,
        { uniformScale: false },
      );
      expect(resizedFrameOnly[0].width).toBe(300);
      expect(resizedFrameOnly[0].height).toBe(100);
      expect(resizedFrameOnly[0].layout?.gap).toBe(16);
      expect(resizedFrameOnly[0].layout?.padding.left).toBe(12);
      expect(childRect.width).toBe(60);

      const scaledAll = scaleNodeHierarchy(
        [frame, childRect, childText],
        { x: 100, y: 100, width: 200, height: 100 },
        { scaleX: 2, scaleY: 2, origin: 'top-left', scaleVisualProps: true },
      );
      const sFrame = scaledAll[0] as FrameNode;
      const sRect = scaledAll[1] as RectNode;
      const sText = scaledAll[2] as TextNode;

      expect(sFrame.x).toBe(100);
      expect(sFrame.y).toBe(100);
      expect(sFrame.width).toBe(400);
      expect(sFrame.height).toBe(200);
      expect(sFrame.layout?.gap).toBe(32);
      expect(sFrame.layout?.padding).toEqual({ top: 24, right: 24, bottom: 24, left: 24 });
      expect(sFrame.style.radius).toBe(24);
      expect(sFrame.style.strokeWidth).toBe(4);

      expect(sRect.x).toBe(124);
      expect(sRect.y).toBe(124);
      expect(sRect.width).toBe(120);
      expect(sRect.height).toBe(80);
      expect(sRect.style.radius).toBe(16);
      expect(sRect.style.strokeWidth).toBe(4);

      expect(sText.x).toBe(276);
      expect(sText.y).toBe(124);
      expect(sText.style.fontSize).toBe(32);
    });

    it('propagates animated parent scale, rotation, Reference Origin, and multi-level nesting deterministically to descendants', () => {
      const grandFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'grand',
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        transformOrigin: 'top-left',
      };
      const parentFrame: FrameNode = {
        ...createFrameNode(1),
        id: 'parent',
        parentId: 'grand',
        x: 20,
        y: 20,
        width: 100,
        height: 100,
        transformOrigin: 'top-left',
      };
      const childBox: RectNode = {
        ...createRectNode(2),
        id: 'child',
        parentId: 'parent',
        x: 40,
        y: 30,
        width: 20,
        height: 20,
        style: { ...createRectNode(2).style, radius: 4 },
      };
      const childText: TextNode = {
        ...createTextNode(3),
        id: 'label',
        parentId: 'parent',
        x: 40,
        y: 60,
        width: 40,
        height: 16,
        style: { ...createTextNode(3).style, fontSize: 12 },
      };

      const doc: FolioDocument = {
        id: 'doc-scale-inh',
        name: 'Scale Inheritance',
        width: 800,
        height: 600,
        background: '#ffffff',
        nodes: [grandFrame, parentFrame, childBox, childText],
      };

      const evaluated = applyAnimatedPosesToDocument(doc, {
        grand: { scale: 2 },
        parent: { scale: 1.5 },
        child: { scale: 0.5 },
      });

      const eGrand = evaluated.nodes.find((n) => n.id === 'grand')!;
      const eParent = evaluated.nodes.find((n) => n.id === 'parent')!;
      const eChild = evaluated.nodes.find((n) => n.id === 'child') as RectNode;
      const eLabel = evaluated.nodes.find((n) => n.id === 'label') as TextNode;

      expect(eGrand.x).toBeCloseTo(0, 2);
      expect(eGrand.y).toBeCloseTo(0, 2);
      expect(eGrand.width).toBeCloseTo(400, 2);

      expect(eParent.x).toBeCloseTo(40, 2);
      expect(eParent.y).toBeCloseTo(40, 2);
      expect(eParent.width).toBeCloseTo(300, 2);

      expect(eChild.width).toBeCloseTo(30, 2);
      expect(eChild.height).toBeCloseTo(30, 2);
      expect(eChild.x + eChild.width / 2).toBeCloseTo(130, 1);
      expect(eChild.y + eChild.height / 2).toBeCloseTo(100, 1);

      expect(eLabel.width).toBeCloseTo(120, 2);
      expect(eLabel.style.fontSize).toBeCloseTo(36, 1);
    });
  });

  describe('J3. Motion vs Auto-Layout Non-Collision (Flex Gap Crossing & Canvas/Export Parity)', () => {
    it('allows an animated child inside a Flex Frame to glide across a Flex Gap without Auto-Layout resetting it, matching CSS Export', () => {
      const project = createInitialProject('Flex Gap Motion Test');
      const page = getActivePage(project);

      const navFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'nav-flex',
        name: 'Nav Bar',
        x: 40,
        y: 40,
        width: 360,
        height: 64,
        layout: {
          ...createDefaultAutoLayout('flex'),
          direction: 'row',
          gap: 32,
          padding: { top: 12, right: 16, bottom: 12, left: 16 },
        },
      };
      const tab1: RectNode = {
        ...createRectNode(1),
        id: 'tab-1',
        name: 'Tab 1',
        parentId: 'nav-flex',
        x: 0,
        y: 0,
        width: 80,
        height: 40,
      };
      const tab2: RectNode = {
        ...createRectNode(2),
        id: 'tab-2',
        name: 'Tab 2',
        parentId: 'nav-flex',
        x: 0,
        y: 0,
        width: 80,
        height: 40,
      };
      const underline: RectNode = {
        ...createRectNode(3),
        id: 'tab-underline',
        name: 'Underline',
        parentId: 'nav-flex',
        x: 56,
        y: 52,
        width: 80,
        height: 4,
      };

      page.document.nodes = [navFrame, tab1, tab2, underline];

      const now = new Date().toISOString();
      const clip: AnimationClip = {
        id: 'clip-underline',
        name: 'Slide Underline Across Flex Gap',
        pageId: page.id,
        durationMs: 1000,
        loop: false,
        autoplay: true,
        createdAt: now,
        updatedAt: now,
        tracks: [
          {
            id: 'tr-underline-x',
            targetNodeId: 'tab-underline',
            property: 'x',
            keyframes: [
              { id: 'kf0', timeMs: 0, value: 56, easing: 'linear' },
              { id: 'kf1', timeMs: 1000, value: 168, easing: 'linear' },
            ],
          },
        ],
      };
      project.animations = [clip];

      const playbackAt500 = evaluateWorkspacePlaybackDocumentWithRigs({
        document: page.document,
        activeClip: clip,
        playheadMs: 500,
        isMotionSurfaceActive: true,
        isPlaying: true,
        previewActive: true,
      });

      expect(isMotionEvaluatedNodes(playbackAt500.document.nodes)).toBe(true);
      const midUnderline = playbackAt500.document.nodes.find((n) => n.id === 'tab-underline')!;
      const midTab1 = playbackAt500.document.nodes.find((n) => n.id === 'tab-1')!;
      const midTab2 = playbackAt500.document.nodes.find((n) => n.id === 'tab-2')!;

      expect(midTab1.x).toBe(56);
      expect(midTab2.x).toBe(168);
      expect(midUnderline.x).toBeCloseTo(112, 1);

      expect(page.document.nodes.find((n) => n.id === 'nav-flex')?.layout?.mode).toBe('flex');
      expect(page.document.nodes.find((n) => n.id === 'nav-flex')?.layout?.gap).toBe(32);

      const compiled = compilePageHtmlCss(project, page);
      expect(compiled.cssFile.content).toContain('display: flex;');
      expect(compiled.cssFile.content).toContain('gap: 32px;');
      expect(compiled.cssFile.content).toContain('@keyframes folio-kf-clip-underline-tab-underline');
      expect(compiled.cssFile.content).toContain('translate(');
    });
  });

  describe('J4. Consistent 9-Point Reference Origin Across All Operations & .flop Persistence', () => {
    it('pins world anchor across all 9 Reference Origins for X/Y, W/H (rotated & unrotated), Rotation, and zero-jump Origin Switch', () => {
      const box = { x: 100, y: 200, width: 120, height: 80 };

      for (const origin of REFERENCE_ORIGIN_LIST) {
        const anchor = getAnchorCoordinatesForOrigin(box, origin);
        const patchX = computePositionPatchForReferenceOrigin(box, origin, 'x', anchor.x + 25);
        const patchY = computePositionPatchForReferenceOrigin(box, origin, 'y', anchor.y - 15);
        expect(patchX.x).toBeCloseTo(125, 2);
        expect(patchY.y).toBeCloseTo(185, 2);

        for (const rot of [0, 30]) {
          const oldAnchorLocal = resolveOriginPointInBox(box, origin);
          const oldMatrix = composeTransformAroundPivot({
            pivotX: box.x + box.width / 2,
            pivotY: box.y + box.height / 2,
            rotationDeg: rot,
          });
          const oldWorldAnchor = applyMatrixToPoint(oldMatrix, oldAnchorLocal);

          const resized = computeResizePatchForReferenceOrigin(box, origin, 180, 110, rot);
          const newAnchorLocal = resolveOriginPointInBox(resized, origin);
          const newMatrix = composeTransformAroundPivot({
            pivotX: resized.x + resized.width / 2,
            pivotY: resized.y + resized.height / 2,
            rotationDeg: rot,
          });
          const newWorldAnchor = applyMatrixToPoint(newMatrix, newAnchorLocal);
          expect(newWorldAnchor.x).toBeCloseTo(oldWorldAnchor.x, 1);
          expect(newWorldAnchor.y).toBeCloseTo(oldWorldAnchor.y, 1);
        }

        const beforePivot = resolveOriginPointInBox(box, origin);
        const rotPatch = computeRotationPatchForReferenceOrigin(box, 0, 90, origin);
        const afterBox = { x: rotPatch.x, y: rotPatch.y, width: box.width, height: box.height };
        const afterMatrix = composeTransformAroundPivot({
          pivotX: afterBox.x + afterBox.width / 2,
          pivotY: afterBox.y + afterBox.height / 2,
          rotationDeg: rotPatch.rotation,
        });
        const afterWorldPivot = applyMatrixToPoint(afterMatrix, resolveOriginPointInBox(afterBox, origin));
        expect(afterWorldPivot.x).toBeCloseTo(beforePivot.x, 1);
        expect(afterWorldPivot.y).toBeCloseTo(beforePivot.y, 1);

        const switched = compensateLocalTransformForOriginSwitch({
          bounds: box,
          translateX: 20,
          translateY: -10,
          rotationDeg: 35,
          scaleX: 1.4,
          scaleY: 0.8,
          fromOrigin: 'center',
          toOrigin: origin,
        });
        const mBefore = composeTransformAroundPivot({
          pivotX: resolveOriginPointInBox(box, 'center').x,
          pivotY: resolveOriginPointInBox(box, 'center').y,
          translateX: 20,
          translateY: -10,
          rotationDeg: 35,
          scaleX: 1.4,
          scaleY: 0.8,
        });
        const mAfter = composeTransformAroundPivot({
          pivotX: resolveOriginPointInBox(box, origin).x,
          pivotY: resolveOriginPointInBox(box, origin).y,
          translateX: switched.translateX,
          translateY: switched.translateY,
          rotationDeg: 35,
          scaleX: 1.4,
          scaleY: 0.8,
        });
        const cornerBefore = applyMatrixToPoint(mBefore, { x: box.x, y: box.y });
        const cornerAfter = applyMatrixToPoint(mAfter, { x: box.x, y: box.y });
        expect(cornerAfter.x).toBeCloseTo(cornerBefore.x, 1);
        expect(cornerAfter.y).toBeCloseTo(cornerBefore.y, 1);
      }
    });

    it('validates and persists DesignNode.transformOrigin in .flop and emits matching CSS transform-origin', () => {
      const project = createInitialProject('Origin Persistence');
      const page = getActivePage(project);
      const rect: RectNode = {
        ...createRectNode(0),
        id: 'origin-rect',
        x: 60,
        y: 60,
        width: 100,
        height: 60,
        rotation: 20,
        transformOrigin: 'bottom-right',
      };
      page.document.nodes = [rect];

      expect(validateProject(project).ok).toBe(true);
      const css = compilePageHtmlCss(project, page).cssFile.content;
      expect(css).toContain(`transform-origin: ${toCssTransformOrigin('bottom-right')};`);
    });
  });

  describe('J5. Node Logic "Set in Canvas" Direct Manipulation & Runtime/Export Parity', () => {
    it('computes transformed overlay handles, inverse-matrix hit-testing, direct scale drag, and direct rotate drag', () => {
      const target: RectNode = {
        ...createRectNode(0),
        id: 'card',
        x: 100,
        y: 100,
        width: 100,
        height: 80,
      };
      const startVals = {
        translateX: 20,
        translateY: 10,
        rotate: 45,
        scaleX: 1,
        scaleY: 1,
        uniformScale: true,
      };

      const geom = computeTransformPreviewOverlayGeometry(target, startVals, 'center', 1);
      expect(geom.scaleHandles).toHaveLength(8);
      expect(geom.transformedCenter.x).toBeCloseTo(170, 1);
      expect(geom.transformedCenter.y).toBeCloseTo(150, 1);

      expect(hitTestTransformPreviewTarget(geom.transformedCenter, target, startVals, 'center')).toBe(true);
      expect(hitTestTransformPreviewTarget({ x: 10, y: 10 }, target, startVals, 'center')).toBe(false);

      const seHandle = geom.scaleHandles.find((h) => h.id === 'se')!.point;
      const doubledTarget = {
        x: geom.transformedOriginPoint.x + (seHandle.x - geom.transformedOriginPoint.x) * 2,
        y: geom.transformedOriginPoint.y + (seHandle.y - geom.transformedOriginPoint.y) * 2,
      };
      const scaledVals = solveTransformPreviewScaleDrag({
        targetNode: target,
        startValues: startVals,
        origin: 'center',
        handle: 'se',
        startWorldPoint: seHandle,
        currentWorldPoint: doubledTarget,
      });
      expect(scaledVals.scaleX).toBeCloseTo(2, 2);
      expect(scaledVals.scaleY).toBeCloseTo(2, 2);

      const rotatedVals = solveTransformPreviewRotateDrag({
        targetNode: target,
        startValues: { ...startVals, rotate: 0 },
        origin: 'center',
        startWorldPoint: { x: 170, y: 80 },
        currentWorldPoint: { x: 240, y: 150 },
        shiftKey: true,
      });
      expect(rotatedVals.rotate).toBe(90);
    });

    it('renders interactive Move, Scale, Rotate handles and Reference Origin pin in NodeLogicTransformPreview', () => {
      const target: RectNode = {
        ...createRectNode(0),
        id: 'box-1',
        name: 'Hero Box',
        x: 80,
        y: 80,
        width: 120,
        height: 80,
      };
      const doc: FolioDocument = {
        id: 'doc-nl',
        name: 'NL Preview',
        width: 400,
        height: 300,
        background: '#ffffff',
        nodes: [target],
      };
      const logicNode: LogicNode = {
        id: 'nl-set-transform',
        type: 'action.set-layer',
        x: 100,
        y: 100,
        data: {
          targetMode: 'override',
          targetNodeId: 'box-1',
          property: 'transform',
          transform: 'translate(20px, 10px) rotate(15deg) scale(1.2)',
          transformOrigin: 'top-left',
        },
      };
      const onUpdateNodeData = vi.fn();
      const tree = NodeLogicTransformPreview({
        document: doc,
        components: [],
        logicNode,
        ownerLabel: 'Page 1',
        onUpdateNodeData,
        onClose: vi.fn(),
      });

      expect(findVNodeByTestId(tree, 'nl-transform-target-box')).toBeTruthy();
      expect(findVNodeByTestId(tree, 'nl-transform-origin-pin')).toBeTruthy();
      expect(findVNodeByTestId(tree, 'nl-transform-rotate-handle')).toBeTruthy();
      expect(findVNodeByTestId(tree, 'nl-transform-scale-handle-se')).toBeTruthy();
      expect(findVNodeByTestId(tree, 'nl-transform-scale-handle-e')).toBeTruthy();

      const readoutText = collectVNodeText(findVNodeByTestId(tree, 'nl-transform-preview-readout'));
      expect(readoutText).toContain('Rot 15°');
      expect(readoutText).toContain('Scale 1.2×');

      const resetBtn = findVNodeByTestId(tree, 'nl-transform-preview-reset');
      (resetBtn?.props?.onClick as () => void)();
      expect(onUpdateNodeData).toHaveBeenCalledWith('nl-set-transform', {
        transform: 'scale(1)',
        transformOrigin: 'center',
      });
    });

    it('propagates transformOrigin in Prototype Runtime and Live Preview Export', () => {
      const project = createInitialProject('NL Transform Origin Runtime');
      const page = getActivePage(project);
      const rect: RectNode = {
        ...createRectNode(0),
        id: 'target-rect',
        x: 50,
        y: 50,
        width: 100,
        height: 60,
      };
      page.document.nodes = [rect];
      const now = new Date().toISOString();
      project.logicGraphs = [
        {
          id: 'g-1',
          name: 'Transform Graph',
          scope: 'page',
          targetId: page.id,
          createdAt: now,
          updatedAt: now,
          nodes: [
            {
              id: 'ev-click',
              type: 'event.on-click',
              x: 0,
              y: 0,
              data: { targetNodeId: 'target-rect', mode: 'click' },
            },
            {
              id: 'act-tr',
              type: 'action.set-layer',
              x: 240,
              y: 0,
              data: {
                targetMode: 'override',
                targetNodeId: 'target-rect',
                property: 'transform',
                transform: 'rotate(30deg) scale(1.25)',
                transformOrigin: 'top-left',
              },
            },
          ],
          connections: [
            {
              id: 'e-1',
              sourceNodeId: 'ev-click',
              sourcePortId: 'exec',
              targetNodeId: 'act-tr',
              targetPortId: 'exec',
            },
          ],
        },
      ];

      const runtime = createPrototypeRuntime(project);
      const snap = runtime.dispatchNodeEvent('target-rect', 'click');
      expect(snap.nodeOverrides['target-rect']?.transform).toBe('rotate(30deg) scale(1.25)');
      expect(snap.nodeOverrides['target-rect']?.transformOrigin).toBe('0% 0%');

      const liveScript = buildLivePreviewLogicScript(project, page);
      expect(liveScript).toContain('transformOrigin');
    });
  });

  describe('J6. Fit Content for Component Canvas (Non-Destructive, Transform-Aware)', () => {
    it('frames and centers small corner, spread, negative/outside, rotated, and empty Component Canvas scenes without mutating artboard or nodes', () => {
      const emptyDoc: FolioDocument = {
        id: 'comp-empty',
        name: 'Empty',
        width: 420,
        height: 280,
        background: '#fff',
        nodes: [],
      };
      expect(computeFitContentComponentView(emptyDoc, 900, 560)).toEqual(
        computeCenteredComponentView(420, 280, 900, 560),
      );

      const cornerRect: RectNode = {
        ...createRectNode(0),
        id: 'corner-icon',
        x: 360,
        y: 220,
        width: 40,
        height: 40,
      };
      const cornerDoc: FolioDocument = { ...emptyDoc, nodes: [cornerRect] };
      const cornerSnapshot = JSON.stringify(cornerDoc);
      const cornerView = computeFitContentComponentView(cornerDoc, 900, 560);
      expect(cornerView.zoom).toBeGreaterThan(2);
      expect(cornerView.pan.x).toBeLessThan(0);
      expect(cornerView.pan.y).toBeLessThan(0);
      expect(JSON.stringify(cornerDoc)).toBe(cornerSnapshot);

      const negRect: RectNode = {
        ...createRectNode(1),
        id: 'neg-obj',
        x: -240,
        y: -140,
        width: 80,
        height: 80,
      };
      const negDoc: FolioDocument = { ...emptyDoc, nodes: [negRect] };
      const negView = computeFitContentComponentView(negDoc, 900, 560);
      expect(negView.pan.x).toBeGreaterThan(0);
      expect(negView.pan.y).toBeGreaterThan(0);
      expect(negDoc.width).toBe(420);
      expect(negDoc.height).toBe(280);
      expect(negDoc.nodes[0].x).toBe(-240);

      const unrotDoc: FolioDocument = {
        ...emptyDoc,
        nodes: [{ ...createRectNode(2), id: 'sq', x: 160, y: 90, width: 100, height: 100, rotation: 0 }],
      };
      const rotDoc: FolioDocument = {
        ...emptyDoc,
        nodes: [{ ...createRectNode(2), id: 'sq', x: 160, y: 90, width: 100, height: 100, rotation: 45 }],
      };
      const unrotView = computeFitContentComponentView(unrotDoc, 900, 560);
      const rotView = computeFitContentComponentView(rotDoc, 900, 560);
      expect(rotView.zoom).toBeLessThan(unrotView.zoom);

      const withHiddenDoc: FolioDocument = {
        ...emptyDoc,
        nodes: [
          cornerRect,
          { ...createRectNode(3), id: 'hidden-far', x: 5000, y: 5000, width: 200, height: 200, visible: false },
        ],
      };
      expect(computeFitContentComponentView(withHiddenDoc, 900, 560)).toEqual(cornerView);
    });
  });

  describe('J7. Layout Integrity V2.2 (H1 Legacy Group Non-Container + H2 Incremental Drop Protection)', () => {
    it('H1: preserves legacy Group.layout on disk while ignoring it as Flex/Grid container in solver, handles, inspector, conversion, and HTML/CSS export', () => {
      const project = createInitialProject('Legacy Group Integrity');
      const page = getActivePage(project);

      const legacyGroup: GroupNode = {
        id: 'legacy-group',
        type: 'group',
        name: 'Legacy Flex Group',
        x: 50,
        y: 50,
        width: 300,
        height: 120,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        onCanvas: true,
        layout: {
          ...createDefaultAutoLayout('flex'),
          direction: 'row',
          gap: 24,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const gChildA: RectNode = {
        ...createRectNode(1),
        id: 'g-child-a',
        parentId: 'legacy-group',
        x: 62,
        y: 88,
        width: 40,
        height: 40,
      };
      const gChildB: RectNode = {
        ...createRectNode(2),
        id: 'g-child-b',
        parentId: 'legacy-group',
        x: 215,
        y: 64,
        width: 40,
        height: 40,
      };
      page.document.nodes = [legacyGroup, gChildA, gChildB];

      expect(validateProject(project).ok).toBe(true);
      expect(legacyGroup.layout?.mode).toBe('flex');

      expect(canNodeOwnAutoLayout(legacyGroup)).toBe(false);
      expect(isAutoLayoutContainerNode(legacyGroup)).toBe(false);
      expect(isAutoLayoutContainer(legacyGroup)).toBe(false);

      const solved = computeAutoLayoutNodes(page.document.nodes);
      expect(solved.find((n) => n.id === 'g-child-a')?.x).toBe(62);
      expect(solved.find((n) => n.id === 'g-child-a')?.y).toBe(88);
      expect(solved.find((n) => n.id === 'g-child-b')?.x).toBe(215);
      expect(solved.find((n) => n.id === 'g-child-b')?.y).toBe(64);
      expect(solved.find((n) => n.id === 'legacy-group')?.layout?.mode).toBe('flex');

      expect(computeFrameModeConversion(page.document.nodes, 'legacy-group', 'flex')).toBeNull();

      const groupCtx = resolveInspectorContext({ selectedNode: legacyGroup, parentNode: null });
      expect(groupCtx.isContainer).toBe(false);
      expect(groupCtx.showLayoutSection).toBe(false);
      const childCtx = resolveInspectorContext({ selectedNode: gChildA, parentNode: legacyGroup });
      expect(childCtx.isInsideAutoLayout).toBe(false);
      expect(childCtx.parentLayoutMode).toBe('none');

      const compiled = compilePageHtmlCss(project, page);
      expect(compiled.cssFile.content).not.toContain('display: flex;');
      expect(compiled.cssFile.content).not.toContain('display: grid;');

      const outerFlex: FrameNode = {
        ...createFrameNode(3),
        id: 'outer-flex',
        x: 0,
        y: 0,
        width: 400,
        height: 200,
        layout: {
          ...createDefaultAutoLayout('flex'),
          direction: 'row',
          gap: 16,
          padding: { top: 10, right: 10, bottom: 10, left: 10 },
        },
      };
      const groupAsFlexChild: GroupNode = {
        ...legacyGroup,
        parentId: 'outer-flex',
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed', alignSelf: 'center' },
      };
      const asChildCtx = resolveInspectorContext({
        selectedNode: groupAsFlexChild,
        parentNode: outerFlex,
      });
      expect(asChildCtx.isContainer).toBe(false);
      expect(asChildCtx.isInsideAutoLayout).toBe(true);
      expect(asChildCtx.showLayoutSection).toBe(true);
    });

    it('H2: incremental drop NEVER shifts existing children even when an existing child sits partially or fully outside Frame bounds', () => {
      const frame: FrameNode = {
        ...createFrameNode(0),
        id: 'target-frame',
        x: 200,
        y: 200,
        width: 300,
        height: 200,
      };
      const existingOutsideChild: RectNode = {
        ...createRectNode(1),
        id: 'existing-partial-out',
        parentId: 'target-frame',
        x: 150,
        y: 230,
        width: 80,
        height: 60,
      };
      const enteringObj: RectNode = {
        ...createRectNode(2),
        id: 'entering-obj',
        x: 560,
        y: 230,
        width: 80,
        height: 60,
      };

      const nodes: DesignNode[] = [frame, existingOutsideChild, enteringObj];
      const tx = planLayerMoveTransaction(nodes, ['entering-obj'], 'target-frame', 'inside');
      expect(tx).not.toBeNull();

      const afterExisting = tx!.nextNodes.find((n) => n.id === 'existing-partial-out')!;
      const afterFrame = tx!.nextNodes.find((n) => n.id === 'target-frame')!;
      expect(afterExisting.x).toBe(150);
      expect(afterExisting.y).toBe(230);
      expect(afterFrame.layout?.mode ?? 'none').toBe('none');
    });

    it('H2: incremental drop still infers Stack Row when existing child is cleanly inside Frame and keeps existing child at 0px shift', () => {
      const frame: FrameNode = {
        ...createFrameNode(0),
        id: 'frame-in',
        x: 100,
        y: 100,
        width: 360,
        height: 160,
      };
      const existingInside: RectNode = {
        ...createRectNode(1),
        id: 'inside-a',
        parentId: 'frame-in',
        x: 120,
        y: 130,
        width: 100,
        height: 80,
      };
      const enteringFromOutside: RectNode = {
        ...createRectNode(2),
        id: 'outside-b',
        x: 520,
        y: 130,
        width: 100,
        height: 80,
      };

      const tx = planLayerMoveTransaction(
        [frame, existingInside, enteringFromOutside],
        ['outside-b'],
        'frame-in',
        'inside',
      );
      expect(tx).not.toBeNull();
      const afterFrame = tx!.nextNodes.find((n) => n.id === 'frame-in')!;
      const afterA = tx!.nextNodes.find((n) => n.id === 'inside-a')!;
      const afterB = tx!.nextNodes.find((n) => n.id === 'outside-b')!;

      expect(afterFrame.layout?.mode).toBe('flex');
      expect(afterFrame.layout?.direction).toBe('row');
      expect(afterA.x).toBe(120);
      expect(afterA.y).toBe(130);
      expect(afterB.x).toBeGreaterThan(afterA.x + afterA.width - 1);
      expect(afterB.x + afterB.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    });
  });

  it('normalizes ReferenceOrigin inputs across canonical names, compact codes, and CSS keywords', () => {
    expect(normalizeReferenceOrigin('tl')).toBe('top-left');
    expect(normalizeReferenceOrigin('100% 100%')).toBe('bottom-right');
    expect(normalizeReferenceOrigin('left bottom')).toBe('bottom-left');
    expect(normalizeReferenceOrigin('center')).toBe('center');
    const idDelta = buildHierarchicalDeltaMatrix({
      baseBounds: { x: 0, y: 0, width: 100, height: 100 },
    });
    expect(idDelta).toEqual(IDENTITY_MATRIX);
    const noop = applyHierarchicalTransformToNodeBounds({
      baseBounds: { x: 10, y: 20, width: 50, height: 40 },
      baseRotationDeg: 0,
      ancestorDeltaMatrix: IDENTITY_MATRIX,
    });
    expect(noop.x).toBe(10);
    expect(noop.y).toBe(20);
    expect(typeof evaluateClipAtTime).toBe('function');
  });
});
