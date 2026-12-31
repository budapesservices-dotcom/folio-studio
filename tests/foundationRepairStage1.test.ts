import { describe, expect, it, vi } from 'vitest';
import { h } from 'preact';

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
  createEllipseNode,
  createEmptyDocument,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  ComponentInstanceNode,
  DesignNode,
  EllipseNode,
  FrameNode,
  GroupNode,
  ImageNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { createToolOperationExecutor } from '../src/app/toolOperationExecutor';
import { createToolOperation } from '../src/core/tools/operationContract';
import { evaluateToolOperation } from '../src/engines/canvas/geometryEngine';
import {
  applyAutoLayoutToNodes,
  computeAutoLayoutNodes,
  computeFrameModeConversion,
  formatManualTextOverflowNotice,
  normalizeChildForFlex,
  normalizeChildForFreeform,
  normalizeChildForGrid,
  planLayerMoveTransaction,
} from '../src/engines/layout';
import { getLayerFrameClipAncestorIds } from '../src/core/document/layers';
import { resolveLayerPanelDropPosition } from '../src/app/workspace/layerOperations';
import { InspectorFrameLayoutSection } from '../src/app/workspace/InspectorFrameLayoutSection';
import { InspectorPageSettingsSection } from '../src/app/workspace/InspectorPageSettingsSection';
import { InspectorSizePositionSection } from '../src/app/workspace/InspectorSizePositionSection';
import {
  CanvasBottomHeightBar,
  ViewportFoldGuide,
} from '../src/engines/canvas/pageHeight';

describe('Stage 1 — Foundation Repair: Atomic Reparenting, Flex Child Normalization, Grid Sizing & Non-Jumping Base Conversion', () => {
  describe('1. Atomic Reparenting Transactions', () => {
    it('commits reparenting into a Flex container + child normalization + Auto-Layout reflow in 1 atomic Undo/Redo step', () => {
      const project = createInitialProject();
      const page = getActivePage(project);

      const flexFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'stack-target',
        name: 'Target Stack',
        x: 100,
        y: 100,
        width: 360,
        height: 240,
        layout: {
          mode: 'flex',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 16,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };

      const existingCard: RectNode = {
        ...createRectNode(0),
        id: 'card-1',
        parentId: 'stack-target',
        x: 120,
        y: 120,
        width: 200,
        height: 48,
      };

      // Unconfigured factory text node on root artboard (560x100 at x=600, y=500)
      const baseText = createTextNode(0);
      const freeText: TextNode = {
        ...baseText,
        id: 'free-text',
        x: 600,
        y: 500,
        width: 560,
        height: 100,
        text: 'Reparented Heading',
        style: { ...baseText.style, fontSize: 20 },
      };

      page.document.nodes = [flexFrame, existingCard, freeText];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      const moveRes = client.moveLayers(['free-text'], 'stack-target', 'inside');
      expect(moveRes.status).toBe('applied');

      // Only 1 history entry must have been recorded for both the move and the layout reflow
      const afterMoveState = store.getSnapshot().editorState;
      expect(afterMoveState.past.length).toBe(1);

      const afterMoveNodes = afterMoveState.project.pages[0].document.nodes;
      const movedText = afterMoveNodes.find((n) => n.id === 'free-text') as TextNode;
      expect(movedText.parentId).toBe('stack-target');
      expect(movedText.layoutChild?.widthMode).toBe('hug');
      expect(movedText.layoutChild?.heightMode).toBe('hug');
      expect(movedText.width).toBeLessThan(320);
      expect(movedText.height).toBeLessThan(60);
      // Positioned cleanly below card-1 inside stack-target: 120 + 48 + 16 = 184
      expect(movedText.x).toBe(120);
      expect(movedText.y).toBe(184);

      // 1 single Undo reverts BOTH the reparenting AND the geometry/layoutChild normalization
      expect(client.undo().status).toBe('applied');
      const afterUndoNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const restoredText = afterUndoNodes.find((n) => n.id === 'free-text') as TextNode;
      expect(restoredText.parentId).toBeUndefined();
      expect(restoredText.x).toBe(600);
      expect(restoredText.y).toBe(500);
      expect(restoredText.width).toBe(560);
      expect(restoredText.height).toBe(100);
      expect(restoredText.layoutChild).toBeUndefined();

      // 1 single Redo reapplies both reparenting and reflow
      expect(client.redo().status).toBe('applied');
      const afterRedoNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const redoneText = afterRedoNodes.find((n) => n.id === 'free-text') as TextNode;
      expect(redoneText.parentId).toBe('stack-target');
      expect(redoneText.x).toBe(120);
      expect(redoneText.y).toBe(184);
      expect(redoneText.layoutChild?.widthMode).toBe('hug');
    });

    it('reflows BOTH the source Hug Flex container and target Hug Flex container when moving a child between containers', () => {
      const sourceStack: FrameNode = {
        ...createFrameNode(0),
        id: 'source-stack',
        x: 40,
        y: 40,
        width: 200,
        height: 164,
        layoutChild: { widthMode: 'fixed', heightMode: 'hug' },
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 12,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };
      const itemA: RectNode = {
        ...createRectNode(0),
        id: 'item-a',
        parentId: 'source-stack',
        x: 56,
        y: 56,
        width: 168,
        height: 40,
      };
      const itemB: RectNode = {
        ...createRectNode(1),
        id: 'item-b',
        parentId: 'source-stack',
        x: 56,
        y: 108,
        width: 168,
        height: 40,
      };
      const itemC: RectNode = {
        ...createRectNode(2),
        id: 'item-c',
        parentId: 'source-stack',
        x: 56,
        y: 160,
        width: 168,
        height: 40,
      };

      const targetStack: FrameNode = {
        ...createFrameNode(1),
        id: 'target-stack',
        x: 320,
        y: 40,
        width: 240,
        height: 72,
        layoutChild: { widthMode: 'fixed', heightMode: 'hug' },
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 10,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };
      const targetItem1: RectNode = {
        ...createRectNode(3),
        id: 'target-1',
        parentId: 'target-stack',
        x: 336,
        y: 56,
        width: 208,
        height: 40,
      };

      const initialNodes: DesignNode[] = [
        sourceStack,
        itemA,
        itemB,
        itemC,
        targetStack,
        targetItem1,
      ];

      // Move middle item-b from source-stack into target-stack
      const plan = planLayerMoveTransaction(
        initialNodes,
        ['item-b'],
        'target-stack',
        'inside',
      );
      expect(plan.moved).toBe(true);

      const solvedSource = plan.nextNodes.find((n) => n.id === 'source-stack')!;
      const solvedItemC = plan.nextNodes.find((n) => n.id === 'item-c')!;
      const solvedTarget = plan.nextNodes.find((n) => n.id === 'target-stack')!;
      const solvedItemB = plan.nextNodes.find((n) => n.id === 'item-b')!;

      // Source container closed the gap: item-c moved up to y = 56 + 40 + 12 = 108
      expect(solvedItemC.y).toBe(108);
      // Source hug container shrunk from 3 items to 2 items: 16 + 40 + 12 + 40 + 16 = 124
      expect(solvedSource.height).toBe(124);

      // Target container placed item-b at y = 56 + 40 + 10 = 106 and expanded hug height to 16 + 40 + 10 + 40 + 16 = 122
      expect(solvedItemB.parentId).toBe('target-stack');
      expect(solvedItemB.x).toBe(336);
      expect(solvedItemB.y).toBe(106);
      expect(solvedTarget.height).toBe(122);
    });

    it('preserves solved visual coordinates and normalizes fill/grid props when reparenting out of Auto-Layout to Freeform', () => {
      const gridFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'grid-parent',
        x: 100,
        y: 100,
        width: 432,
        height: 240,
        layout: {
          mode: 'grid',
          direction: 'row',
          gridColumnsMode: 'fixed',
          gridColumns: 2,
          gap: 16,
          columnGap: 16,
          rowGap: 16,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };
      const gridChild: RectNode = {
        ...createRectNode(0),
        id: 'grid-card',
        parentId: 'grid-parent',
        // Stale pre-solve coordinates that differ from actual solved Grid cell
        x: 10,
        y: 10,
        width: 50,
        height: 80,
        layoutChild: {
          widthMode: 'fill',
          heightMode: 'fixed',
          gridColumnSpan: 2,
          gridColumnSpanFull: true,
        },
      };
      const freeformTarget: FrameNode = {
        ...createFrameNode(1),
        id: 'freeform-box',
        x: 600,
        y: 100,
        width: 400,
        height: 300,
      };

      const plan = planLayerMoveTransaction(
        [gridFrame, gridChild, freeformTarget],
        ['grid-card'],
        'freeform-box',
        'inside',
      );
      expect(plan.moved).toBe(true);
      const movedCard = plan.nextNodes.find((n) => n.id === 'grid-card')!;
      expect(movedCard.parentId).toBe('freeform-box');
      // Preserves solved visual width (432 - 32 = 400) and solved position (116, 116)
      expect(movedCard.x).toBe(116);
      expect(movedCard.y).toBe(116);
      expect(movedCard.width).toBe(400);
      expect(movedCard.layoutChild?.widthMode).toBe('fixed');
      expect(movedCard.layoutChild?.gridColumnSpan).toBeUndefined();
      expect(movedCard.layoutChild?.gridColumnSpanFull).toBeUndefined();
    });
  });

  describe('2. Normalization of Children Inserted into Flex & PathNode Scaling', () => {
    it('normalizes unconfigured factory text nodes, preserves manually resized text and explicit absolute positioning, and strips stale Grid spans when entering Flex', () => {
      const baseText = createTextNode(0);
      const factoryText: TextNode = {
        ...baseText,
        id: 'txt-factory',
        width: 560,
        height: 100,
        text: 'Compact Title',
        style: { ...baseText.style, fontSize: 18 },
        layoutChild: {
          gridColumnSpan: 2,
          gridRowSpan: 1,
        },
      };

      const normalizedFactory = normalizeChildForFlex(factoryText, {
        fromDifferentParent: true,
        previousParentMode: 'none',
        maxMeasureWidth: 300,
      });

      expect(normalizedFactory.layoutChild?.widthMode).toBe('hug');
      expect(normalizedFactory.layoutChild?.heightMode).toBe('hug');
      expect(normalizedFactory.layoutChild?.gridColumnSpan).toBeUndefined();
      expect(normalizedFactory.layoutChild?.gridRowSpan).toBeUndefined();
      expect(normalizedFactory.width).toBeLessThan(240);
      expect(normalizedFactory.height).toBeLessThan(64);

      // Manually resized text box (240x64) preserves its user-chosen dimensions
      const manualText: TextNode = {
        ...baseText,
        id: 'txt-manual',
        width: 240,
        height: 64,
        text: 'Compact Title',
        style: { ...baseText.style, fontSize: 18 },
      };
      const normalizedManual = normalizeChildForFlex(manualText, {
        fromDifferentParent: true,
        previousParentMode: 'none',
        maxMeasureWidth: 300,
      });
      expect(normalizedManual.width).toBe(240);
      expect(normalizedManual.height).toBe(64);
      expect(normalizedManual.layoutChild?.widthMode).toBe('fixed');
      expect(normalizedManual.layoutChild?.heightMode).toBe('fixed');

      // Explicit absolute child preserves position: 'absolute' and constraints
      const absoluteBadge: RectNode = {
        ...createRectNode(0),
        id: 'abs-badge',
        width: 48,
        height: 22,
        layoutChild: {
          position: 'absolute',
          constraints: { horizontal: 'right', vertical: 'top' },
          gridColumnSpan: 2,
        },
      };
      const normalizedAbs = normalizeChildForFlex(absoluteBadge, {
        fromDifferentParent: true,
        previousParentMode: 'none',
      });
      expect(normalizedAbs.layoutChild?.position).toBe('absolute');
      expect(normalizedAbs.layoutChild?.constraints).toEqual({
        horizontal: 'right',
        vertical: 'top',
      });
      expect(normalizedAbs.layoutChild?.gridColumnSpan).toBeUndefined();

      const gridNormalized = normalizeChildForGrid(factoryText, {
        fromDifferentParent: true,
        previousParentMode: 'none',
      });
      expect(gridNormalized.layoutChild?.heightMode).toBe('hug');

      const freeformNormalized = normalizeChildForFreeform({
        ...manualText,
        layoutChild: { widthMode: 'fill', heightMode: 'relative', gridColumnSpan: 2 },
      });
      expect(freeformNormalized.layoutChild?.widthMode).toBe('fixed');
      expect(freeformNormalized.layoutChild?.heightMode).toBe('fixed');
      expect(freeformNormalized.layoutChild?.gridColumnSpan).toBeUndefined();
    });

    it('scales PathNode vector anchor points proportionally when Flex or Grid resizes a PathNode', () => {
      const flexContainer: FrameNode = {
        ...createFrameNode(0),
        id: 'flex-path-box',
        x: 0,
        y: 0,
        width: 332,
        height: 232,
        layout: {
          mode: 'flex',
          direction: 'row',
          gap: 0,
          alignItems: 'stretch',
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };

      // Triangle created at 100x100 with points at (50,0), (100,100), (0,100)
      const triangle: PathNode = {
        ...createTriangleNode(0, 0, 100, 100),
        id: 'tri-fill',
        parentId: 'flex-path-box',
        layoutChild: {
          widthMode: 'fill',
          heightMode: 'fill',
        },
      };

      const solved = applyAutoLayoutToNodes([flexContainer, triangle], 'flex-path-box');
      const solvedTri = solved.find((n) => n.id === 'tri-fill') as PathNode;
      expect(solvedTri.width).toBe(300);
      expect(solvedTri.height).toBe(200);
      // Anchor points scaled 3x horizontally and 2x vertically
      expect(solvedTri.points[0].x).toBe(150);
      expect(solvedTri.points[0].y).toBe(0);
      expect(solvedTri.points[1].x).toBe(300);
      expect(solvedTri.points[1].y).toBe(200);
    });
  });

  describe('3. Grid Sizing & Inspector Grid Child Preservation', () => {
    it('supports widthMode hug, wrapped text heightMode hug, fixed/custom row tracks, and container widthMode hug in solveGridContainer', () => {
      const gridContainer: FrameNode = {
        ...createFrameNode(0),
        id: 'bento-grid',
        x: 50,
        y: 50,
        width: 440,
        height: 340,
        layout: {
          mode: 'grid',
          direction: 'row',
          gridColumnsMode: 'fixed',
          gridColumns: 2,
          gridRowsMode: 'custom',
          gridTemplateRows: '80px 1fr',
          gap: 20,
          columnGap: 20,
          rowGap: 20,
          alignItems: 'start',
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };

      // Child 1: Text with widthMode: 'hug' and heightMode: 'hug' inside a 190px column
      const baseBadge = createTextNode(0);
      const badgeText: TextNode = {
        ...baseBadge,
        id: 'grid-badge',
        parentId: 'bento-grid',
        width: 560,
        height: 100,
        text: 'PRO',
        style: { ...baseBadge.style, fontSize: 16 },
        layoutChild: {
          widthMode: 'hug',
          heightMode: 'hug',
        },
      };

      // Child 2: Default fill child in row 1 col 2
      const cardRight: RectNode = {
        ...createRectNode(0),
        id: 'grid-card-right',
        parentId: 'bento-grid',
        width: 80,
        height: 60,
      };

      // Child 3: Full-width child in row 2 (1fr row track -> 300 - 80 - 20 = 200px height) with heightMode: 'fill'
      const bottomBanner: RectNode = {
        ...createRectNode(1),
        id: 'grid-bottom',
        parentId: 'bento-grid',
        width: 100,
        height: 40,
        layoutChild: {
          gridColumnSpanFull: true,
          heightMode: 'fill',
        },
      };

      const solved = computeAutoLayoutNodes([gridContainer, badgeText, cardRight, bottomBanner]);
      const solvedBadge = solved.find((n) => n.id === 'grid-badge') as TextNode;
      const solvedRight = solved.find((n) => n.id === 'grid-card-right') as RectNode;
      const solvedBottom = solved.find((n) => n.id === 'grid-bottom') as RectNode;

      // Column track width is (400 - 20) / 2 = 190px.
      // Badge text hugs its short content width (< 100px) and intrinsic height (< 50px)
      expect(solvedBadge.width).toBeLessThan(100);
      expect(solvedBadge.height).toBeLessThan(50);
      // Card right defaults to widthMode: 'fill' -> 190px
      expect(solvedRight.width).toBe(190);
      // Row 2 starts after 20px top pad + 80px row 1 + 20px rowGap = 50 + 120 = 170
      expect(solvedBottom.y).toBe(170);
      expect(solvedBottom.width).toBe(400);
      // Row 2 has 1fr of remaining innerHeight (300 - 80 - 20 = 200px)
      expect(solvedBottom.height).toBe(200);
    });

    it('preserves default widthMode: fill when editing Grid child span or alignment in InspectorFrameLayoutSection and InspectorSizePositionSection', () => {
      const gridParent: FrameNode = {
        ...createFrameNode(0),
        id: 'grid-host',
        x: 0,
        y: 0,
        width: 500,
        height: 300,
        layout: {
          mode: 'grid',
          direction: 'row',
          gridColumnsMode: 'fixed',
          gridColumns: 3,
          gap: 16,
          columnGap: 16,
          rowGap: 16,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };

      // Unconfigured Grid child (layoutChild is undefined; solver treats widthMode as 'fill')
      const gridItem: RectNode = {
        ...createRectNode(0),
        id: 'grid-item-1',
        parentId: 'grid-host',
        x: 16,
        y: 16,
        width: 145,
        height: 100,
      };

      interface VNodeLike {
        type?: unknown;
        props?: Record<string, unknown> & { children?: unknown };
      }

      const collectElements = (
        node: unknown,
        predicate: (el: VNodeLike) => boolean,
        out: VNodeLike[] = [],
      ): VNodeLike[] => {
        if (!node || typeof node !== 'object') return out;
        if (Array.isArray(node)) {
          for (const item of node) collectElements(item, predicate, out);
          return out;
        }
        const vnode = node as VNodeLike;
        if (predicate(vnode)) out.push(vnode);
        if (typeof vnode.type === 'function') {
          const rendered = (vnode.type as (props: Record<string, unknown>) => unknown)(vnode.props ?? {});
          collectElements(rendered, predicate, out);
          return out;
        }
        if (
          typeof vnode.type === 'object' &&
          vnode.type !== null &&
          'type' in (vnode.type as Record<string, unknown>) &&
          typeof (vnode.type as { type: unknown }).type === 'function'
        ) {
          const innerFn = (vnode.type as { type: (props: Record<string, unknown>) => unknown }).type;
          collectElements(innerFn(vnode.props ?? {}), predicate, out);
          return out;
        }
        const children = vnode.props?.children;
        if (children !== undefined && children !== null) {
          collectElements(children, predicate, out);
        }
        return out;
      };

      const capturedPatches: Array<Partial<DesignNode>> = [];
      const frameVNode = h(InspectorFrameLayoutSection, {
        selectedNode: gridItem,
        parentNode: gridParent,
        onUpdateSelected: (patch) => {
          capturedPatches.push(patch);
        },
        onApplyAutoLayout: () => {},
        onCommitEdit: () => {},
      });

      const fullButtons = collectElements(
        frameVNode,
        (el) => el.type === 'button' && el.props?.children === 'Full Row',
      );
      expect(fullButtons.length).toBeGreaterThan(0);
      const onClick = fullButtons[0].props?.onClick as (() => void) | undefined;
      expect(typeof onClick).toBe('function');
      onClick!();

      expect(capturedPatches.length).toBe(1);
      const latestPatch = capturedPatches[0];
      expect(latestPatch.layoutChild?.gridColumnSpanFull).toBe(true);
      // Must keep widthMode as 'fill' (NOT clobber to 'fixed'!) so full-span item actually spans all columns
      expect(latestPatch.layoutChild?.widthMode).toBe('fill');

      // Also verify InspectorSizePositionSection shows 'fill' for the W input of an unconfigured Grid child
      const sizeVNode = h(InspectorSizePositionSection, {
        selectedNode: gridItem,
        parentNode: gridParent,
        showAdvancedPositioning: true,
        onUpdateSelected: () => {},
        onApplyAutoLayout: () => {},
        onCommitEdit: () => {},
      });
      const widthInputs = collectElements(
        sizeVNode,
        (el) => el.props?.ariaLabel === 'Width',
      );
      expect(widthInputs.length).toBe(1);
      expect(widthInputs[0].props?.unit).toBe('fill');
    });
  });

  describe('4. Non-Jumping Base Conversion (Padding, Gap, Alignment & Text Pre-Normalization)', () => {
    it('preserves visual padding insets and exact gap when converting Freeform -> Flex so children do not jump', () => {
      const frame: FrameNode = {
        ...createFrameNode(0),
        id: 'hero-freeform',
        x: 100,
        y: 100,
        width: 500,
        height: 200,
      };
      // Children placed with 28px left padding, 24px top padding, and 15px odd horizontal gap
      const box1: RectNode = {
        ...createRectNode(0),
        id: 'b1',
        parentId: 'hero-freeform',
        x: 128,
        y: 124,
        width: 120,
        height: 60,
      };
      const box2: RectNode = {
        ...createRectNode(1),
        id: 'b2',
        parentId: 'hero-freeform',
        x: 263, // 128 + 120 + 15
        y: 124,
        width: 120,
        height: 60,
      };

      const result = computeFrameModeConversion([frame, box1, box2], 'hero-freeform', 'flex');
      expect(result).not.toBeNull();
      expect(result!.detectedDirection).toBe('row');
      expect(result!.estimatedGap).toBe(15);

      const convertedFrame = result!.nextNodes.find((n) => n.id === 'hero-freeform') as FrameNode;
      const solved1 = result!.nextNodes.find((n) => n.id === 'b1')!;
      const solved2 = result!.nextNodes.find((n) => n.id === 'b2')!;

      expect(convertedFrame.layout?.padding.left).toBe(28);
      expect(convertedFrame.layout?.padding.top).toBe(24);
      // Zero jump: both children remain at their exact pre-conversion coordinates
      expect(solved1.x).toBe(128);
      expect(solved1.y).toBe(124);
      expect(solved2.x).toBe(263);
      expect(solved2.y).toBe(124);
    });

    it('infers cross-axis center alignment and symmetric padding when Freeform children are centered so they do not jump to the left edge', () => {
      const columnFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'centered-col',
        x: 100,
        y: 100,
        width: 300,
        height: 240,
      };
      // Horizontally centered around x = 250 (container midpoint: 100 + 150)
      const badge: RectNode = {
        ...createRectNode(0),
        id: 'c-badge',
        parentId: 'centered-col',
        x: 190,
        y: 130,
        width: 120,
        height: 32,
      };
      const button: RectNode = {
        ...createRectNode(1),
        id: 'c-button',
        parentId: 'centered-col',
        x: 150,
        y: 180,
        width: 200,
        height: 48,
      };

      const result = computeFrameModeConversion([columnFrame, badge, button], 'centered-col', 'flex');
      expect(result).not.toBeNull();
      expect(result!.detectedDirection).toBe('column');
      expect(result!.estimatedGap).toBe(18);

      const convertedFrame = result!.nextNodes.find((n) => n.id === 'centered-col') as FrameNode;
      const solvedBadge = result!.nextNodes.find((n) => n.id === 'c-badge')!;
      const solvedButton = result!.nextNodes.find((n) => n.id === 'c-button')!;

      expect(convertedFrame.layout?.alignItems).toBe('center');
      // Zero jump: badge stays at x=190, y=130 and button stays at x=150, y=180
      expect(solvedBadge.x).toBe(190);
      expect(solvedBadge.y).toBe(130);
      expect(solvedButton.x).toBe(150);
      expect(solvedButton.y).toBe(180);
    });

    it('normalizes 560x100 default text nodes BEFORE detecting direction and gap during Freeform -> Flex conversion', () => {
      const cardFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'text-card',
        x: 100,
        y: 100,
        width: 320,
        height: 220,
      };
      // Unconfigured 560x100 text box placed near top-left (x=124, y=124)
      const baseTitle = createTextNode(0);
      const titleText: TextNode = {
        ...baseTitle,
        id: 't-title',
        parentId: 'text-card',
        x: 124,
        y: 124,
        width: 560,
        height: 100,
        text: 'Short Title',
        style: { ...baseTitle.style, fontSize: 18 },
      };
      // Button placed below the text at (x=124, y=180)
      const ctaBtn: RectNode = {
        ...createRectNode(0),
        id: 't-btn',
        parentId: 'text-card',
        x: 124,
        y: 180,
        width: 140,
        height: 40,
      };

      const result = computeFrameModeConversion([cardFrame, titleText, ctaBtn], 'text-card', 'flex');
      expect(result).not.toBeNull();
      // Without pre-conversion text normalization, titleText's centerX would be 124 + 280 = 404 (spreadX = 210 > spreadY = 26),
      // falsely flipping the vertical card into a horizontal row!
      expect(result!.detectedDirection).toBe('column');
      expect(result!.childOrderIds).toEqual(['t-title', 't-btn']);
    });

    it('clears stale Grid columnGap and rowGap when converting a Frame from Grid to Flex', () => {
      const gridFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'grid-to-flex',
        x: 0,
        y: 0,
        width: 400,
        height: 200,
        layout: {
          mode: 'grid',
          direction: 'row',
          gridColumnsMode: 'fixed',
          gridColumns: 2,
          gap: 12,
          columnGap: 32,
          rowGap: 32,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };
      const c1: RectNode = {
        ...createRectNode(0),
        id: 'g-c1',
        parentId: 'grid-to-flex',
        x: 16,
        y: 16,
        width: 100,
        height: 50,
        layoutChild: { gridColumnSpan: 2 },
      };
      const c2: RectNode = {
        ...createRectNode(1),
        id: 'g-c2',
        parentId: 'grid-to-flex',
        x: 16,
        y: 98,
        width: 100,
        height: 50,
      };

      const result = computeFrameModeConversion([gridFrame, c1, c2], 'grid-to-flex', 'flex');
      expect(result).not.toBeNull();
      const convertedFrame = result!.nextNodes.find((n) => n.id === 'grid-to-flex') as FrameNode;
      expect(convertedFrame.layout?.mode).toBe('flex');
      expect(convertedFrame.layout?.columnGap).toBeUndefined();
      expect(convertedFrame.layout?.rowGap).toBeUndefined();

      const solvedC1 = result!.nextNodes.find((n) => n.id === 'g-c1')!;
      const solvedC2 = result!.nextNodes.find((n) => n.id === 'g-c2')!;
      expect(solvedC1.layoutChild?.gridColumnSpan).toBeUndefined();
      // Uses layout.gap (12px) instead of stale Grid columnGap (32px): 16 + 100 + 12 = 128
      expect(solvedC2.x).toBe(128);
    });
  });

  describe('5. Flex Reparenting Stability: Dual-Path Design Tokens, Multiline/Row Wrapping & Manual Overflow Safety', () => {
    it('produces identical token-resolved Flex layout geometry via mainCanvasCommandClient.moveLayers and toolOperationExecutor move-layer', () => {
      const buildScenario = () => {
        const project = createInitialProject();
        const existingTokens = project.designTokens ?? {
          activeThemeId: 'theme-light',
          themes: [{ id: 'theme-light', name: 'Light' }],
          tokens: [],
        };
        project.designTokens = {
          ...existingTokens,
          tokens: [
            ...existingTokens.tokens,
            {
              id: 'tok-space-xl-test',
              name: 'space.xl.test',
              layer: 'primitive',
              category: 'spacing',
              value: { kind: 'literal', value: 40, unit: 'px' },
            },
            {
              id: 'tok-font-display-test',
              name: 'font.display.test',
              layer: 'primitive',
              category: 'typography',
              value: { kind: 'literal', value: 36, unit: 'px' },
            },
          ],
        };

        const flexFrame: FrameNode = {
          ...createFrameNode(0),
          id: 'token-flex',
          name: 'Token Flex',
          x: 100,
          y: 100,
          width: 320,
          height: 240,
          layout: {
            mode: 'flex',
            direction: 'column',
            wrap: 'nowrap',
            justifyContent: 'start',
            alignItems: 'start',
            gap: 12,
            padding: { top: 8, right: 8, bottom: 8, left: 8 },
          },
          tokenBindings: {
            padding: 'tok-space-xl-test',
          },
        };

        const baseText = createTextNode(0);
        const tokenText: TextNode = {
          ...baseText,
          id: 'token-text',
          name: 'Token Heading',
          x: 520,
          y: 220,
          width: 560,
          height: 100,
          text: 'Design Token Driven Heading',
          style: { ...baseText.style, fontSize: 14 },
          tokenBindings: {
            fontSize: 'tok-font-display-test',
          },
        };

        const page = getActivePage(project);
        page.document.nodes = [flexFrame, tokenText];
        return project;
      };

      // Path 1: Layer Panel / mainCanvasCommandClient.moveLayers
      const storeA = createCanonicalEditorStore(createEditorState(buildScenario()));
      const clientA = createMainCanvasCommandClient(storeA);
      const resA = clientA.moveLayers(['token-text'], 'token-flex', 'inside');
      expect(resA.status).toBe('applied');
      const nodeA = storeA
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find((n) => n.id === 'token-text') as TextNode;

      // Path 2: Canvas / toolOperationExecutor move-layer
      const projectB = buildScenario();
      const storeB = createCanonicalEditorStore(createEditorState(projectB));
      const clientB = createMainCanvasCommandClient(storeB);
      const rawOp = createToolOperation(
        'select',
        'main',
        {
          kind: 'move-layer',
          nodeId: 'token-text',
          targetId: 'token-flex',
          position: 'inside',
        },
        { description: 'Reparent token text' },
      );
      const evalRes = evaluateToolOperation(rawOp, {
        document: storeB.getSnapshot().editorState.project.pages[0].document,
        selectedNodeIds: ['token-text'],
      });
      expect(evalRes.status).toBe('ready');
      if (evalRes.status !== 'ready') return;

      const executor = createToolOperationExecutor({
        workspace: 'main',
        commandClient: clientB,
        shell: {
          onSelectionChange: () => {},
          onPanChange: () => {},
          onZoomChange: () => {},
        },
      });
      const reports = executor.executeBatch([evalRes.operation]);
      expect(reports[0].status).toBe('applied');
      const nodeB = storeB
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find((n) => n.id === 'token-text') as TextNode;

      // Both paths must use the token-resolved padding (40px -> x=140, y=140, innerWidth=240)
      // and token-resolved typography (fontSize 36) consistently!
      expect(nodeA.x).toBe(140);
      expect(nodeA.y).toBe(140);
      expect(nodeA.width).toBeLessThanOrEqual(240);
      expect(nodeA.height).toBeGreaterThan(40);
      expect(nodeA.style.fontSize).toBe(14); // Literal style untouched; token binding preserved
      expect(nodeA.tokenBindings?.fontSize).toBe('tok-font-display-test');

      expect(nodeB.parentId).toBe(nodeA.parentId);
      expect(nodeB.x).toBe(nodeA.x);
      expect(nodeB.y).toBe(nodeA.y);
      expect(nodeB.width).toBe(nodeA.width);
      expect(nodeB.height).toBe(nodeA.height);
      expect(nodeB.layoutChild).toEqual(nodeA.layoutChild);
    });

    it('keeps unconfigured short multiline text tightly hugged and re-wraps long paragraphs cleanly inside padding', () => {
      const baseText = createTextNode(0);
      const shortMultiline: TextNode = {
        ...baseText,
        id: 'short-multi',
        width: 560,
        height: 100,
        text: 'Line 1\nLine 2',
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.4 },
      };

      const normShort = normalizeChildForFlex(shortMultiline, {
        fromDifferentParent: true,
        previousParentMode: 'none',
        maxMeasureWidth: 400,
      });
      expect(normShort.layoutChild?.widthMode).toBe('hug');
      expect(normShort.layoutChild?.heightMode).toBe('hug');
      // Must NOT inflate to 400px wrapLimit just because text contains '\n'
      expect(normShort.width).toBeLessThan(120);
      expect(normShort.height).toBeGreaterThan(36);

      // Long paragraph moved into a wide 700px Flex Frame stays widthMode: 'hug' so
      // later padding increases re-wrap it instead of overflowing right padding!
      const wideFlex: FrameNode = {
        ...createFrameNode(0),
        id: 'wide-flex',
        x: 50,
        y: 50,
        width: 700,
        height: 260,
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 12,
          alignItems: 'end',
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const longPara: TextNode = {
        ...baseText,
        id: 'long-para',
        x: 800,
        y: 80,
        width: 560,
        height: 100,
        text: 'This is a long multiline paragraph intended to wrap cleanly inside the Flex container content area even when padding grows or alignment changes.',
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.4 },
      };

      const plan = planLayerMoveTransaction([wideFlex, longPara], ['long-para'], 'wide-flex', 'inside');
      const movedPara = plan.nextNodes.find((n) => n.id === 'long-para') as TextNode;
      expect(movedPara.layoutChild?.widthMode).toBe('hug');
      expect(movedPara.layoutChild?.heightMode).toBe('hug');
      expect(movedPara.x).toBeGreaterThanOrEqual(70);
      expect(movedPara.x + movedPara.width).toBeLessThanOrEqual(730);

      // Now increase container horizontal padding to 220px each side (innerWidth = 260)
      const tighterFlex: FrameNode = {
        ...wideFlex,
        layout: {
          ...wideFlex.layout!,
          padding: { top: 20, right: 220, bottom: 20, left: 220 },
        },
      };
      const reSolved = applyAutoLayoutToNodes([tighterFlex, movedPara], 'wide-flex');
      const reSolvedPara = reSolved.find((n) => n.id === 'long-para') as TextNode;
      expect(reSolvedPara.x).toBeGreaterThanOrEqual(50 + 220);
      expect(reSolvedPara.x + reSolvedPara.width).toBeLessThanOrEqual(50 + 700 - 220 + 0.5);
      expect(reSolvedPara.height).toBeGreaterThan(movedPara.height);
    });

    it('wraps width-hug text inside remaining space in a fixed-width horizontal row Flex container with siblings', () => {
      const rowFlex: FrameNode = {
        ...createFrameNode(0),
        id: 'row-flex',
        x: 100,
        y: 100,
        width: 360,
        height: 180,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 16,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const iconBox: RectNode = {
        ...createRectNode(0),
        id: 'row-icon',
        parentId: 'row-flex',
        width: 160,
        height: 48,
      };
      const baseText = createTextNode(0);
      const rowText: TextNode = {
        ...baseText,
        id: 'row-text',
        parentId: 'row-flex',
        width: 280,
        height: 24,
        text: 'A descriptive horizontal label that should wrap inside remaining content space',
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.35 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };

      const solved = applyAutoLayoutToNodes([rowFlex, iconBox, rowText], 'row-flex');
      const solvedText = solved.find((n) => n.id === 'row-text') as TextNode;
      // Content area is x=[120, 440], icon occupies [120, 280], gap=16 -> text starts at 296, max right edge = 440
      expect(solvedText.x).toBe(296);
      expect(solvedText.x + solvedText.width).toBeLessThanOrEqual(440.5);
      expect(solvedText.height).toBeGreaterThan(40);
    });

    it('blocks unsafe manual fixed-size text reparenting into a smaller Flex container, preserving manual size, container clipping, document, and history while valid moves commit in 1 Undo/Redo step', () => {
      const project = createInitialProject();
      const page = getActivePage(project);

      const narrowFlex: FrameNode = {
        ...createFrameNode(0),
        id: 'narrow-flex',
        name: 'Narrow Stack',
        x: 100,
        y: 100,
        width: 340,
        height: 200,
        clipContent: true,
        layout: {
          mode: 'flex',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 12,
          padding: { top: 24, right: 24, bottom: 24, left: 24 },
        },
      };

      // Manually resized text box (470x90) larger than narrow-flex content width (292px)
      const baseText = createTextNode(0);
      const manualWideText: TextNode = {
        ...baseText,
        id: 'manual-wide-text',
        name: 'Description',
        x: 500,
        y: 300,
        width: 470,
        height: 90,
        text: 'Manual width text box.',
        style: { ...baseText.style, fontSize: 16 },
      };

      // Valid manually resized text box (220x48) that fits safely inside 292x152 content area
      const manualFittingText: TextNode = {
        ...baseText,
        id: 'manual-fit-text',
        name: 'Subheading',
        x: 500,
        y: 420,
        width: 220,
        height: 48,
        text: 'Manual fitting subheading.',
        style: { ...baseText.style, fontSize: 16 },
      };

      page.document.nodes = [narrowFlex, manualWideText, manualFittingText];

      const plan = planLayerMoveTransaction(
        page.document.nodes,
        ['manual-wide-text'],
        'narrow-flex',
        'inside',
      );
      expect(plan.moved).toBe(false);
      expect(plan.blocked).toBe(true);
      expect(plan.overflowIssues.length).toBe(1);
      expect(plan.overflowIssues[0].overflowsWidth).toBe(true);
      expect(plan.overflowIssues[0].containerClipsOverflow).toBe(true);
      expect(formatManualTextOverflowNotice(plan.overflowIssues)).toContain(
        'Operation blocked to preserve manual size and container clipping',
      );

      const rejectedNotices: string[] = [];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store, {
        onRejected: (res) => rejectedNotices.push(res.message),
      });

      // Scenario 12, 13, 14: Unsafe fixed-size text is rejected; manual size is NOT forced to Hug,
      // container clipping is preserved, and document + history are untouched.
      const moveRes = client.moveLayers(['manual-wide-text'], 'narrow-flex', 'inside');
      expect(moveRes.status).toBe('rejected');
      expect(moveRes.code).toBe('LAYOUT_OVERFLOW_UNSAFE');
      expect(moveRes.changed).toBe(false);
      expect(rejectedNotices.length).toBe(1);
      expect(rejectedNotices[0]).toContain('Cannot move "Description"');

      const afterReject = store.getSnapshot().editorState;
      expect(afterReject.past.length).toBe(0);
      const unchangedText = afterReject.project.pages[0].document.nodes.find(
        (n) => n.id === 'manual-wide-text',
      ) as TextNode;
      const unchangedContainer = afterReject.project.pages[0].document.nodes.find(
        (n) => n.id === 'narrow-flex',
      ) as FrameNode;

      expect(unchangedText.parentId).toBeUndefined();
      expect(unchangedText.x).toBe(500);
      expect(unchangedText.y).toBe(300);
      expect(unchangedText.width).toBe(470);
      expect(unchangedText.height).toBe(90);
      expect(unchangedContainer.clipContent).toBe(true);
      expect(unchangedContainer.layout?.overflow).toBeUndefined();

      // Scenario 15: Valid manual text move succeeds in 1 atomic Undo/Redo step while preserving manual size & container clipping
      const validRes = client.moveLayers(['manual-fit-text'], 'narrow-flex', 'inside');
      expect(validRes.status).toBe('applied');
      const afterValid = store.getSnapshot().editorState;
      expect(afterValid.past.length).toBe(1);
      const movedFit = afterValid.project.pages[0].document.nodes.find(
        (n) => n.id === 'manual-fit-text',
      ) as TextNode;
      const containerAfterValid = afterValid.project.pages[0].document.nodes.find(
        (n) => n.id === 'narrow-flex',
      ) as FrameNode;
      expect(movedFit.parentId).toBe('narrow-flex');
      expect(movedFit.width).toBe(220);
      expect(movedFit.height).toBe(48);
      expect(movedFit.layoutChild?.widthMode).toBe('fixed');
      expect(containerAfterValid.clipContent).toBe(true);

      expect(client.undo().status).toBe('applied');
      const undoneFit = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find(
          (n) => n.id === 'manual-fit-text',
        ) as TextNode;
      expect(undoneFit.parentId).toBeUndefined();
      expect(undoneFit.x).toBe(500);
      expect(undoneFit.y).toBe(420);

      expect(client.redo().status).toBe('applied');
      const redoneFit = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find(
          (n) => n.id === 'manual-fit-text',
        ) as TextNode;
      expect(redoneFit.parentId).toBe('narrow-flex');
      expect(redoneFit.x).toBe(124);
      expect(redoneFit.y).toBe(124);
    });

    it('covers all P1 Flex overflow safety scenarios: exact 360px/160px/16px/144px sharing, multiple siblings, wrap, vertical long text, asymmetric padding, alignments, fixed/fill/relative + hug, minWidth/maxWidth, and nested Flex', () => {
      const baseText = createTextNode(0);

      // Scenario 1 & 7: Exact audit case — Container 360px, L/R padding 20px (content 320px), Image 160px (fixed), Gap 16px, Text 240px (hug) -> Text gets <= 144px and never crosses x = 100 + 360 - 20 = 440
      const auditRow: FrameNode = {
        ...createFrameNode(0),
        id: 'audit-row',
        x: 100,
        y: 100,
        width: 360,
        height: 180,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 16,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const auditImg: RectNode = {
        ...createRectNode(0),
        id: 'audit-img',
        parentId: 'audit-row',
        width: 160,
        height: 90,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const auditText: TextNode = {
        ...baseText,
        id: 'audit-txt',
        parentId: 'audit-row',
        width: 240,
        height: 24,
        text: 'Long title text that initially wants 240px width in a 320px content box',
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.35 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const solved1 = applyAutoLayoutToNodes([auditRow, auditImg, auditText], 'audit-row');
      const s1Text = solved1.find((n) => n.id === 'audit-txt') as TextNode;
      expect(s1Text.x).toBe(296); // 100 + 20 + 160 + 16
      expect(s1Text.width).toBeLessThanOrEqual(144);
      expect(s1Text.x + s1Text.width).toBeLessThanOrEqual(440);
      expect(s1Text.height).toBeGreaterThan(24);

      // Scenario 2: Horizontal Flex with multiple siblings + short hug tag + long hug text (water-filling keeps short tag single-line and wraps long text)
      const iconA: RectNode = {
        ...createRectNode(0),
        id: 'icon-a',
        parentId: 'audit-row',
        width: 48,
        height: 48,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const shortTag: TextNode = {
        ...baseText,
        id: 'short-tag',
        parentId: 'audit-row',
        width: 44,
        height: 20,
        text: 'PRO',
        style: { ...baseText.style, fontSize: 14 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const longCopy: TextNode = {
        ...baseText,
        id: 'long-copy',
        parentId: 'audit-row',
        width: 260,
        height: 24,
        text: 'Detailed multi-word description sharing row space with multiple siblings cleanly',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.35 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const solved2 = applyAutoLayoutToNodes([auditRow, iconA, shortTag, longCopy], 'audit-row');
      const s2Tag = solved2.find((n) => n.id === 'short-tag') as TextNode;
      const s2Long = solved2.find((n) => n.id === 'long-copy') as TextNode;
      expect(s2Tag.width).toBeLessThanOrEqual(48);
      expect(s2Long.x + s2Long.width).toBeLessThanOrEqual(440);

      // Scenario 3: Horizontal Flex with wrap === 'wrap'
      const wrapRow: FrameNode = {
        ...auditRow,
        id: 'wrap-row',
        layout: {
          ...auditRow.layout!,
          wrap: 'wrap',
          rowGap: 12,
        },
        layoutChild: { widthMode: 'fixed', heightMode: 'hug' },
      };
      const wrapImg: RectNode = { ...auditImg, parentId: 'wrap-row' };
      const wrapTxt: TextNode = { ...auditText, parentId: 'wrap-row' };
      const solved3 = applyAutoLayoutToNodes([wrapRow, wrapImg, wrapTxt], 'wrap-row');
      const s3Img = solved3.find((n) => n.id === 'audit-img') as RectNode;
      const s3Txt = solved3.find((n) => n.id === 'audit-txt') as TextNode;
      // In wrap mode, 160 + 16 + 240 > 320 wraps the text onto line 2 at x = 120, y = 120 + 90 + 12 = 222
      expect(s3Img.x).toBe(120);
      expect(s3Img.y).toBe(120);
      expect(s3Txt.x).toBe(120);
      expect(s3Txt.y).toBe(222);
      expect(s3Txt.x + s3Txt.width).toBeLessThanOrEqual(440);

      // Scenario 4 & 5: Vertical Flex with long text + asymmetric padding (top: 12, right: 44, bottom: 28, left: 16)
      const asymCol: FrameNode = {
        ...createFrameNode(0),
        id: 'asym-col',
        x: 50,
        y: 50,
        width: 300,
        height: 240,
        layout: {
          mode: 'flex',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'stretch',
          gap: 10,
          padding: { top: 12, right: 44, bottom: 28, left: 16 },
        },
      };
      const colPara: TextNode = {
        ...baseText,
        id: 'col-para',
        parentId: 'asym-col',
        width: 480,
        height: 24,
        text: 'Vertical stack long text that stretches to asymmetric content width 240px and recalculates its wrapped height before positioning the fill sibling below.',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.4 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const colFillBox: RectNode = {
        ...createRectNode(0),
        id: 'col-fill',
        parentId: 'asym-col',
        width: 100,
        height: 20,
        layoutChild: { widthMode: 'fill', heightMode: 'fill' },
      };
      const solved4 = applyAutoLayoutToNodes([asymCol, colPara, colFillBox], 'asym-col');
      const s4Para = solved4.find((n) => n.id === 'col-para') as TextNode;
      const s4Fill = solved4.find((n) => n.id === 'col-fill') as RectNode;
      // Content box: x in [66, 306], y in [62, 262], innerWidth = 240, innerHeight = 200
      expect(s4Para.x).toBe(66);
      expect(s4Para.y).toBe(62);
      expect(s4Para.width).toBe(240);
      expect(s4Para.height).toBeGreaterThan(48);
      // Fill sibling starts immediately after wrapped paragraph + 10px gap and fills remaining height up to y = 262
      expect(s4Fill.x).toBe(66);
      expect(s4Fill.width).toBe(240);
      expect(s4Fill.y).toBe(62 + s4Para.height + 10);
      expect(s4Fill.y + s4Fill.height).toBeCloseTo(262, 0);

      // Scenario 6: Alignments start, center, end, stretch stay strictly within content box
      for (const alignMode of ['start', 'center', 'end', 'stretch'] as const) {
        const alignedFrame: FrameNode = {
          ...asymCol,
          id: `align-${alignMode}`,
          layout: { ...asymCol.layout!, alignItems: alignMode },
        };
        const childBox: RectNode = {
          ...createRectNode(0),
          id: 'child-box',
          parentId: alignedFrame.id,
          width: 120,
          height: 40,
          layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
        };
        const solvedAlign = applyAutoLayoutToNodes([alignedFrame, childBox], alignedFrame.id);
        const sChild = solvedAlign.find((n) => n.id === 'child-box') as RectNode;
        expect(sChild.x).toBeGreaterThanOrEqual(66);
        expect(sChild.x + sChild.width).toBeLessThanOrEqual(306);
        if (alignMode === 'start') expect(sChild.x).toBe(66);
        if (alignMode === 'center') expect(sChild.x).toBe(66 + (240 - 120) / 2);
        if (alignMode === 'end') expect(sChild.x).toBe(306 - 120);
        // An explicit fixed cross-axis size is not stretched by alignItems.
        if (alignMode === 'stretch') {
          expect(sChild.x).toBe(66);
          expect(sChild.width).toBe(120);
        }
      }

      // Scenario 8, 9, 10: Fill + Hug, Relative + Hug, and minWidth/maxWidth in horizontal Flex
      const comboRow: FrameNode = {
        ...auditRow,
        id: 'combo-row',
      };
      const relChild: RectNode = {
        ...createRectNode(0),
        id: 'rel-child',
        parentId: 'combo-row',
        width: 80,
        height: 40,
        layoutChild: { widthMode: 'relative', widthPercent: 25, heightMode: 'fixed' }, // 25% of 320 = 80px
      };
      const fillChild: RectNode = {
        ...createRectNode(1),
        id: 'fill-child',
        parentId: 'combo-row',
        width: 50,
        height: 40,
        layoutChild: { widthMode: 'fill', minWidth: 64, maxWidth: 120, heightMode: 'fixed' },
      };
      const hugTextCombo: TextNode = {
        ...baseText,
        id: 'hug-combo',
        parentId: 'combo-row',
        width: 260,
        height: 24,
        text: 'Wrapping text combined with relative and fill siblings respecting minWidth and maxWidth',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.35 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug', minWidth: 80, maxWidth: 160 },
      };
      const solvedCombo = applyAutoLayoutToNodes(
        [comboRow, relChild, fillChild, hugTextCombo],
        'combo-row',
      );
      const sRel = solvedCombo.find((n) => n.id === 'rel-child') as RectNode;
      const sFill = solvedCombo.find((n) => n.id === 'fill-child') as RectNode;
      const sHug = solvedCombo.find((n) => n.id === 'hug-combo') as TextNode;
      expect(sRel.width).toBe(80);
      expect(sFill.width).toBeGreaterThanOrEqual(64);
      expect(sHug.width).toBeGreaterThanOrEqual(80);
      expect(sHug.width).toBeLessThanOrEqual(144); // 320 - 80 (rel) - 64 (fill min) - 32 (2 gaps) = 144
      expect(sHug.x + sHug.width).toBeLessThanOrEqual(440);

      // Scenario 11: Nested Flex container (outer column constrains inner fill-width row, inner text wraps and expands inner hug height, outer column repositions footer below inner row and updates outer hug height)
      const outerStack: FrameNode = {
        ...createFrameNode(0),
        id: 'outer-stack',
        x: 0,
        y: 0,
        width: 320,
        height: 120,
        layout: {
          mode: 'flex',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'stretch',
          gap: 16,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
        layoutChild: { widthMode: 'fixed', heightMode: 'hug' },
      };
      const innerRow: FrameNode = {
        ...createFrameNode(1),
        id: 'inner-row',
        parentId: 'outer-stack',
        x: 16,
        y: 16,
        width: 600, // initially wide before top-down fill constraint (288px)
        height: 40,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 12,
          padding: { top: 8, right: 8, bottom: 8, left: 8 },
        },
        layoutChild: { widthMode: 'fill', heightMode: 'hug' },
      };
      const innerAvatar: RectNode = {
        ...createRectNode(0),
        id: 'inner-avatar',
        parentId: 'inner-row',
        width: 48,
        height: 48,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const innerBio: TextNode = {
        ...baseText,
        id: 'inner-bio',
        parentId: 'inner-row',
        width: 380,
        height: 22,
        text: 'Nested row biography text that wraps once the outer column constrains the inner row width to 288px.',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.4 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const outerFooter: RectNode = {
        ...createRectNode(1),
        id: 'outer-footer',
        parentId: 'outer-stack',
        width: 288,
        height: 36,
        layoutChild: { widthMode: 'fill', heightMode: 'fixed' },
      };

      const solvedNested = applyAutoLayoutToNodes([
        outerStack,
        innerRow,
        innerAvatar,
        innerBio,
        outerFooter,
      ]);
      const sOuter = solvedNested.find((n) => n.id === 'outer-stack') as FrameNode;
      const sInner = solvedNested.find((n) => n.id === 'inner-row') as FrameNode;
      const sBio = solvedNested.find((n) => n.id === 'inner-bio') as TextNode;
      const sFooter = solvedNested.find((n) => n.id === 'outer-footer') as RectNode;

      expect(sInner.width).toBe(288);
      // Inner row content width = 288 - 16 = 272; avatar = 48, gap = 12 -> bio width <= 212
      expect(sBio.width).toBeLessThanOrEqual(212);
      expect(sBio.x + sBio.width).toBeLessThanOrEqual(sInner.x + sInner.width - 8);
      expect(sInner.height).toBe(Math.max(48, sBio.height) + 16);
      // Footer sits strictly below the expanded inner row + 16px gap
      expect(sFooter.y).toBe(sInner.y + sInner.height + 16);
      expect(sOuter.height).toBe(16 + sInner.height + 16 + 36 + 16);
    });

    it('preserves explicit position: fixed and constraints when reparenting into a Flex container', () => {
      const flexFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'flex-pin-host',
        x: 100,
        y: 100,
        width: 400,
        height: 300,
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 12,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const fixedToast: RectNode = {
        ...createRectNode(0),
        id: 'fixed-toast',
        x: 340,
        y: 350,
        width: 120,
        height: 36,
        layoutChild: {
          position: 'fixed',
          constraints: { horizontal: 'right', vertical: 'bottom' },
        },
      };

      const plan = planLayerMoveTransaction(
        [flexFrame, fixedToast],
        ['fixed-toast'],
        'flex-pin-host',
        'inside',
      );
      const movedFixed = plan.nextNodes.find((n) => n.id === 'fixed-toast')!;
      expect(movedFixed.parentId).toBe('flex-pin-host');
      expect(movedFixed.layoutChild?.position).toBe('fixed');
      expect(movedFixed.layoutChild?.constraints).toEqual({
        horizontal: 'right',
        vertical: 'bottom',
      });
    });
  });

  describe('6. Stage 1 Regression Closure: Layer Panel Text Reparenting Visibility, Hug/9-Cell Padding Safety, Nested Flex & Auto-Grow UI', () => {
    it('keeps reparented Text visible inside Flex when dropped via Layer Panel onto Flex or onto an existing leaf sibling inside Flex (no accidental leaf nesting or clipping vanish)', () => {
      const project = createInitialProject();
      const page = getActivePage(project);

      const flexCard: FrameNode = {
        ...createFrameNode(0),
        id: 'lp-flex',
        name: 'Flex Stack',
        x: 100,
        y: 100,
        width: 340,
        height: 220,
        clipContent: true,
        layout: {
          mode: 'flex',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 12,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };

      const baseText = createTextNode(0);
      const existingTitle: TextNode = {
        ...baseText,
        id: 'lp-existing-title',
        name: 'Existing Title',
        parentId: 'lp-flex',
        x: 120,
        y: 120,
        width: 140,
        height: 28,
        text: 'Header',
        style: { ...baseText.style, fontSize: 18 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };

      // Newly created separate Text outside Flex at (700, 500)
      const outsideText: TextNode = {
        ...baseText,
        id: 'lp-outside-text',
        name: 'Moved Copy',
        x: 700,
        y: 500,
        width: 560,
        height: 100,
        text: 'Visible inside Flex',
        style: { ...baseText.style, fontSize: 18 },
      };

      page.document.nodes = [flexCard, existingTitle, outsideText];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      const rowRect = { top: 100, height: 28 };
      // Dropping in the middle (relativeY = 0.5) of a leaf Text sibling inside Flex MUST resolve to 'after', NOT 'inside' the Text!
      const dropPosOnLeaf = resolveLayerPanelDropPosition(
        store.getSnapshot().editorState.project.pages[0].document.nodes,
        'lp-existing-title',
        rowRect,
        114,
      );
      expect(dropPosOnLeaf).toBe('after');

      // Dropping in the middle of the Flex Frame itself still resolves to 'inside'
      const dropPosOnContainer = resolveLayerPanelDropPosition(
        store.getSnapshot().editorState.project.pages[0].document.nodes,
        'lp-flex',
        rowRect,
        114,
      );
      expect(dropPosOnContainer).toBe('inside');

      const moveRes = client.moveLayers(['lp-outside-text'], 'lp-existing-title', dropPosOnLeaf);
      expect(moveRes.status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(1);

      const afterNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const movedText = afterNodes.find((n) => n.id === 'lp-outside-text') as TextNode;
      expect(movedText).toBeDefined();
      expect(movedText.text).toBe('Visible inside Flex');
      expect(movedText.visible).toBe(true);
      expect(movedText.onCanvas).not.toBe(false);
      // Parent MUST be the Flex container (not the leaf title!)
      expect(movedText.parentId).toBe('lp-flex');
      // Zero orphan parent references across document
      const allIds = new Set(afterNodes.map((n) => n.id));
      for (const n of afterNodes) {
        if (n.parentId) expect(allIds.has(n.parentId)).toBe(true);
      }
      // Strictly inside the Flex container's content bounds and clip region (never clipped away!)
      expect(getLayerFrameClipAncestorIds(afterNodes, 'lp-outside-text')).toEqual(['lp-flex']);
      expect(movedText.x).toBeGreaterThanOrEqual(120);
      expect(movedText.x + movedText.width).toBeLessThanOrEqual(420);
      expect(movedText.y).toBeGreaterThanOrEqual(120);
      expect(movedText.y + movedText.height).toBeLessThanOrEqual(300);
      expect(movedText.width).toBeGreaterThan(20);
      expect(movedText.height).toBeGreaterThan(14);
    });

    it('keeps reparented Text strictly visible inside a clipped Hug Flex container across all 9 alignment cells and expands small empty Hug-width Flex containers cleanly', () => {
      const baseText = createTextNode(0);

      for (const direction of ['column', 'row'] as const) {
        for (const justifyContent of ['start', 'center', 'end'] as const) {
          for (const alignItems of ['start', 'center', 'end'] as const) {
            // Hug container starting at 320x220 with clipContent: true (would previously place text at stale end/center offset and clip it to invisible!)
            const hugFlex: FrameNode = {
              ...createFrameNode(0),
              id: `hug-${direction}-${justifyContent}-${alignItems}`,
              x: 100,
              y: 100,
              width: 320,
              height: 220,
              clipContent: true,
              layout: {
                mode: 'flex',
                direction,
                wrap: 'nowrap',
                justifyContent,
                alignItems,
                gap: 12,
                padding: { top: 16, right: 24, bottom: 20, left: 18 },
              },
              layoutChild: { widthMode: 'hug', heightMode: 'hug' },
            };

            const outsideText: TextNode = {
              ...baseText,
              id: 'hug-text',
              x: 640,
              y: 480,
              width: 560,
              height: 100,
              text: 'Stay Visible',
              style: { ...baseText.style, fontSize: 18 },
            };

            const plan = planLayerMoveTransaction(
              [hugFlex, outsideText],
              ['hug-text'],
              hugFlex.id,
              'inside',
            );
            expect(plan.moved).toBe(true);
            const solvedContainer = plan.nextNodes.find((n) => n.id === hugFlex.id) as FrameNode;
            const solvedText = plan.nextNodes.find((n) => n.id === 'hug-text') as TextNode;

            const contentLeft = solvedContainer.x + 18;
            const contentRight = solvedContainer.x + solvedContainer.width - 24;
            const contentTop = solvedContainer.y + 16;
            const contentBottom = solvedContainer.y + solvedContainer.height - 20;

            expect(solvedText.x).toBeGreaterThanOrEqual(contentLeft - 0.5);
            expect(solvedText.x + solvedText.width).toBeLessThanOrEqual(contentRight + 0.5);
            expect(solvedText.y).toBeGreaterThanOrEqual(contentTop - 0.5);
            expect(solvedText.y + solvedText.height).toBeLessThanOrEqual(contentBottom + 0.5);
          }
        }
      }

      // Small empty Hug-width Flex container (width=50) must expand horizontally to fit incoming text instead of crushing it to 18px wide!
      const tinyHugFlex: FrameNode = {
        ...createFrameNode(0),
        id: 'tiny-hug-flex',
        x: 100,
        y: 100,
        width: 50,
        height: 44,
        clipContent: true,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 8,
          padding: { top: 12, right: 16, bottom: 12, left: 16 },
        },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const buttonLabel: TextNode = {
        ...baseText,
        id: 'btn-label',
        x: 500,
        y: 300,
        width: 560,
        height: 100,
        text: 'Get Started Now',
        style: { ...baseText.style, fontSize: 16 },
      };

      const tinyPlan = planLayerMoveTransaction(
        [tinyHugFlex, buttonLabel],
        ['btn-label'],
        'tiny-hug-flex',
        'inside',
      );
      expect(tinyPlan.moved).toBe(true);
      const grownFlex = tinyPlan.nextNodes.find((n) => n.id === 'tiny-hug-flex') as FrameNode;
      const placedLabel = tinyPlan.nextNodes.find((n) => n.id === 'btn-label') as TextNode;
      expect(placedLabel.width).toBeGreaterThan(80);
      expect(grownFlex.width).toBeGreaterThanOrEqual(placedLabel.width + 32 - 0.5);
      expect(placedLabel.x).toBe(116);
      expect(placedLabel.x + placedLabel.width).toBeLessThanOrEqual(
        grownFlex.x + grownFlex.width - 16 + 0.5,
      );
    });

    it('enforces all 9 Flex placement cells strictly within asymmetric padding bounds for both short and long/multiline text in column and row directions', () => {
      const baseText = createTextNode(0);
      const pad = { top: 16, right: 32, bottom: 24, left: 20 };

      for (const direction of ['column', 'row'] as const) {
        const flex: FrameNode = {
          ...createFrameNode(0),
          id: `nine-cell-${direction}`,
          x: 80,
          y: 60,
          width: 360,
          height: 240,
          layout: {
            mode: 'flex',
            direction,
            wrap: 'nowrap',
            justifyContent: 'start',
            alignItems: 'start',
            gap: 12,
            padding: pad,
          },
        };
        const multilineText: TextNode = {
          ...baseText,
          id: 'nine-cell-text',
          parentId: flex.id,
          x: 0,
          y: 0,
          width: 560,
          height: 100,
          text: 'Line one of multiline copy\nLine two wraps safely within padding bounds',
          style: { ...baseText.style, fontSize: 15, fontWeight: 600, letterSpacing: -1.5, lineHeight: 1.35 },
          layoutChild: { widthMode: 'hug', heightMode: 'hug' },
        };

        const contentLeft = flex.x + pad.left;
        const contentRight = flex.x + flex.width - pad.right;
        const contentTop = flex.y + pad.top;
        const contentBottom = flex.y + flex.height - pad.bottom;

        const positions = new Set<string>();
        for (const justifyContent of ['start', 'center', 'end'] as const) {
          for (const alignItems of ['start', 'center', 'end'] as const) {
            const nextFlex: FrameNode = {
              ...flex,
              layout: { ...flex.layout!, justifyContent, alignItems },
            };
            const solved = applyAutoLayoutToNodes([nextFlex, multilineText], nextFlex.id);
            const txt = solved.find((n) => n.id === 'nine-cell-text') as TextNode;

            expect(txt.x).toBeGreaterThanOrEqual(contentLeft - 0.5);
            expect(txt.x + txt.width).toBeLessThanOrEqual(contentRight + 0.5);
            expect(txt.y).toBeGreaterThanOrEqual(contentTop - 0.5);
            expect(txt.y + txt.height).toBeLessThanOrEqual(contentBottom + 0.5);
            positions.add(`${Math.round(txt.x)},${Math.round(txt.y)}`);
          }
        }
        // Multiline text fits inside 308x200 content area with distinct placement coordinates across cells
        expect(positions.size).toBe(9);
      }

      // Crowded horizontal row where a fixed sibling already exceeds content width must not collapse hug text to 1px
      const crowdedRow: FrameNode = {
        ...createFrameNode(0),
        id: 'crowded-row',
        x: 50,
        y: 50,
        width: 300,
        height: 140,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 12,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
        },
      };
      const wideSibling: RectNode = {
        ...createRectNode(0),
        id: 'wide-sibling',
        parentId: 'crowded-row',
        width: 280,
        height: 48,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const crowdText: TextNode = {
        ...baseText,
        id: 'crowd-text',
        parentId: 'crowded-row',
        width: 120,
        height: 24,
        text: 'Readable Label',
        style: { ...baseText.style, fontSize: 16 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const solvedCrowded = applyAutoLayoutToNodes([crowdedRow, wideSibling, crowdText], 'crowded-row');
      const sCrowdText = solvedCrowded.find((n) => n.id === 'crowd-text') as TextNode;
      expect(sCrowdText.width).toBeGreaterThanOrEqual(24);
    });

    it('preserves unrelated external siblings and overlay items during Freeform -> Flex conversion and maintains nested Flex parent-child integrity on Layer Panel reparenting', () => {
      const project = createInitialProject();
      const page = getActivePage(project);

      const outerFlex: FrameNode = {
        ...createFrameNode(0),
        id: 'outer-flex',
        name: 'Outer Stack',
        x: 80,
        y: 80,
        width: 420,
        height: 320,
        layout: {
          mode: 'flex',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 16,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const innerFlex: FrameNode = {
        ...createFrameNode(1),
        id: 'inner-flex',
        name: 'Inner Row',
        x: 620,
        y: 120,
        width: 260,
        height: 80,
        layout: {
          mode: 'flex',
          direction: 'row',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'center',
          gap: 12,
          padding: { top: 12, right: 12, bottom: 12, left: 12 },
        },
      };
      const innerBadge: RectNode = {
        ...createRectNode(0),
        id: 'inner-badge',
        parentId: 'inner-flex',
        x: 632,
        y: 140,
        width: 40,
        height: 40,
      };
      const baseText = createTextNode(0);
      const innerLabel: TextNode = {
        ...baseText,
        id: 'inner-label',
        parentId: 'inner-flex',
        x: 684,
        y: 148,
        width: 120,
        height: 24,
        text: 'Nested Label',
        style: { ...baseText.style, fontSize: 16 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const untouchedExternal: RectNode = {
        ...createRectNode(1),
        id: 'untouched-external',
        x: 960,
        y: 420,
        width: 110,
        height: 55,
      };

      page.document.nodes = [outerFlex, innerFlex, innerBadge, innerLabel, untouchedExternal];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      const moveNestedRes = client.moveLayers(['inner-flex'], 'outer-flex', 'inside');
      expect(moveNestedRes.status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(1);

      const afterMove = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const movedInner = afterMove.find((n) => n.id === 'inner-flex') as FrameNode;
      const movedBadge = afterMove.find((n) => n.id === 'inner-badge') as RectNode;
      const movedLabel = afterMove.find((n) => n.id === 'inner-label') as TextNode;
      const externalAfter = afterMove.find((n) => n.id === 'untouched-external') as RectNode;

      // Nested parent-child chain stays intact with zero orphans
      expect(movedInner.parentId).toBe('outer-flex');
      expect(movedBadge.parentId).toBe('inner-flex');
      expect(movedLabel.parentId).toBe('inner-flex');

      // Geometry solved inside outerFlex and innerFlex padding bounds
      expect(movedInner.x).toBe(100);
      expect(movedInner.y).toBe(100);
      expect(movedBadge.x).toBe(112);
      expect(movedLabel.x).toBe(112 + 40 + 12);
      expect(movedLabel.x + movedLabel.width).toBeLessThanOrEqual(movedInner.x + movedInner.width - 12 + 0.5);

      // Unrelated node outside the Flex operation is completely untouched
      expect(externalAfter.x).toBe(960);
      expect(externalAfter.y).toBe(420);
      expect(externalAfter.width).toBe(110);
      expect(externalAfter.height).toBe(55);

      // 1-step Undo restores original hierarchy & coordinates
      expect(client.undo().status).toBe('applied');
      const undoneNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      expect(undoneNodes.find((n) => n.id === 'inner-flex')?.parentId).toBeUndefined();
      expect(undoneNodes.find((n) => n.id === 'inner-badge')?.parentId).toBe('inner-flex');
      expect(undoneNodes.find((n) => n.id === 'inner-label')?.parentId).toBe('inner-flex');
    });

    it('wires CanvasBottomHeightBar (drag scale, Auto/Fixed toggle, Fit, keyboard), ViewportFoldGuide, and InspectorPageSettingsSection accurately', () => {
      interface VNodeLike {
        type?: unknown;
        props?: Record<string, unknown> & { children?: unknown };
      }

      const collectByTestId = (
        node: unknown,
        testId: string,
        out: VNodeLike[] = [],
      ): VNodeLike[] => {
        if (!node || typeof node !== 'object') return out;
        if (Array.isArray(node)) {
          for (const item of node) collectByTestId(item, testId, out);
          return out;
        }
        const vnode = node as VNodeLike;
        if (vnode.props?.['data-testid'] === testId) out.push(vnode);
        if (typeof vnode.type === 'function') {
          const rendered = (vnode.type as (props: Record<string, unknown>) => unknown)(
            vnode.props ?? {},
          );
          collectByTestId(rendered, testId, out);
          return out;
        }
        if (vnode.props?.children !== undefined) {
          collectByTestId(vnode.props.children, testId, out);
        }
        return out;
      };

      const project = createInitialProject();
      const doc = getActivePage(project).document;
      doc.heightMode = 'auto';
      doc.minHeight = 900;
      doc.nodes = [
        {
          ...createRectNode(0),
          id: 'low-card',
          x: 120,
          y: 1120,
          width: 400,
          height: 240,
        },
      ];

      // 1. ViewportFoldGuide renders fold guide when expanded (1360 > 900) and hides when not expanded
      const expandedGuide = ViewportFoldGuide({
        docWidth: 1440,
        minHeight: 900,
        effectiveHeight: 1360,
        zoom: 1,
        invZoom: 2,
      });
      expect(expandedGuide).not.toBeNull();
      expect(collectByTestId(expandedGuide, 'viewport-fold-guide')).toHaveLength(1);

      const hiddenGuide = ViewportFoldGuide({
        docWidth: 1440,
        minHeight: 900,
        effectiveHeight: 900,
        zoom: 1,
        invZoom: 2,
      });
      expect(hiddenGuide).toBeNull();

      // 2. CanvasBottomHeightBar: Auto -> Fixed, Fit, drag handle with canvasUnitsPerPixel = 2, and keyboard ArrowDown
      const barUpdates: Array<{ patch: Record<string, unknown>; coalesceKey?: string }> = [];
      let barCommits = 0;
      // Use a persistent ref object for dragSessionRef across pointerDown/Move/Up in this render
      const dragRef = { current: null as unknown };
      hookMocks.useRef.mockReturnValueOnce(dragRef);

      const barVNode = h(CanvasBottomHeightBar, {
        document: doc,
        docWidth: 1440,
        effectiveHeight: 1360,
        zoom: 1,
        canvasUnitsPerPixel: 2,
        onUpdateDocumentHeight: (patch, opts) =>
          barUpdates.push({ patch: patch as Record<string, unknown>, coalesceKey: opts?.coalesceKey }),
        onCommitDocumentHeight: () => {
          barCommits += 1;
        },
      });

      const handleEl = collectByTestId(barVNode, 'canvas-bottom-height-handle')[0];
      expect(handleEl).toBeDefined();
      expect(handleEl.props?.tabIndex).toBe(0);

      // Drag down by 50 screen px with canvasUnitsPerPixel = 2 => +100 canvas px (1360 + 100 = 1460)
      (handleEl.props?.onPointerDown as (e: unknown) => void)({
        button: 0,
        pointerId: 1,
        clientY: 500,
        currentTarget: null,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
      (handleEl.props?.onPointerMove as (e: unknown) => void)({
        pointerId: 1,
        clientY: 550,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
      (handleEl.props?.onPointerUp as (e: unknown) => void)({
        pointerId: 1,
        currentTarget: null,
        stopPropagation: () => {},
      });

      expect(barUpdates[0]).toEqual({
        patch: { minHeight: 1460 },
        coalesceKey: 'canvas-bottom-height-drag',
      });
      expect(barCommits).toBe(1);

      // Click Fit -> fits minHeight to 1360 (1120 + 240)
      const fitBtn = collectByTestId(barVNode, 'canvas-height-fit')[0];
      (fitBtn.props?.onClick as () => void)();
      expect(barUpdates[1].patch).toEqual({ minHeight: 1360 });

      // Click Fixed -> switches to fixed mode locking height at effectiveHeight (1360)
      const fixedBtn = collectByTestId(barVNode, 'canvas-height-mode-fixed')[0];
      (fixedBtn.props?.onClick as () => void)();
      expect(barUpdates[2].patch).toEqual({ heightMode: 'fixed', height: 1360 });

      // Keyboard ArrowDown with Shift (+50px from minHeight 900 => 950)
      (handleEl.props?.onKeyDown as (e: unknown) => void)({
        key: 'ArrowDown',
        shiftKey: true,
        preventDefault: () => {},
        stopPropagation: () => {},
      });
      expect(barUpdates[3].patch).toEqual({ minHeight: 950 });
      expect(barCommits).toBe(2);

      // 3. InspectorPageSettingsSection: renders Auto-Grow summary and triggers Fixed switch & Fit Height
      const inspectorPatches: Array<Record<string, unknown>> = [];
      let inspectorCommits = 0;
      const inspVNode = h(InspectorPageSettingsSection, {
        document: doc,
        onUpdatePageHeight: (patch) => inspectorPatches.push(patch as Record<string, unknown>),
        onCommitEdit: () => {
          inspectorCommits += 1;
        },
      });
      const summary = collectByTestId(inspVNode, 'inspector-page-effective-height')[0];
      expect(String(summary?.props?.children)).toContain('1360px');
      expect(String(summary?.props?.children)).toContain('900px');

      const inspFitBtn = collectByTestId(inspVNode, 'inspector-page-height-fit-btn')[0];
      (inspFitBtn.props?.onClick as () => void)();
      expect(inspectorPatches[0]).toEqual({ heightMode: 'auto', minHeight: 1360 });
      expect(inspectorCommits).toBe(1);
    });
  });

  describe('7. Stage 1 Final Hardening: Flex Overflow Safety & Layer Panel Non-Container Drop Safety', () => {
    const makeRowFlex = (
      id: string,
      opts: {
        width?: number;
        height?: number;
        gap?: number;
        wrap?: 'nowrap' | 'wrap';
        padding?: { top: number; right: number; bottom: number; left: number };
        widthMode?: 'fixed' | 'hug';
        heightMode?: 'fixed' | 'hug';
        maxWidth?: number;
      } = {},
    ): FrameNode => ({
      ...createFrameNode(0),
      id,
      name: `Flex ${id}`,
      x: 40,
      y: 40,
      width: opts.width ?? 320,
      height: opts.height ?? 200,
      clipContent: true,
      layout: {
        mode: 'flex',
        direction: 'row',
        wrap: opts.wrap ?? 'nowrap',
        justifyContent: 'start',
        alignItems: 'start',
        gap: opts.gap ?? 12,
        padding: opts.padding ?? { top: 14, right: 34, bottom: 26, left: 18 },
      },
      layoutChild:
        opts.widthMode || opts.heightMode || opts.maxWidth !== undefined
          ? {
              widthMode: opts.widthMode ?? 'fixed',
              heightMode: opts.heightMode ?? 'fixed',
              ...(opts.maxWidth !== undefined ? { maxWidth: opts.maxWidth } : {}),
            }
          : undefined,
    });

    it('allocates row width deterministically for 1 fixed sibling + 1 Hug Text and multiple Hug Texts with differing minWidth/maxWidth, asymmetric padding, and long multiline paragraphs', () => {
      const baseText = createTextNode(0);
      // Asymmetric padding: left=18, right=34 => innerWidth = 320 - 52 = 268
      const pad = { top: 14, right: 34, bottom: 26, left: 18 };

      // 1. One fixed sibling (100px) + one long multiline Hug Text (gap=12 => budget=156px)
      const rowSingle = makeRowFlex('row-single', { width: 320, height: 240, gap: 12, padding: pad });
      const fixedBox: RectNode = {
        ...createRectNode(0),
        id: 'fixed-box',
        parentId: rowSingle.id,
        width: 100,
        height: 44,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const longPara: TextNode = {
        ...baseText,
        id: 'long-para',
        parentId: rowSingle.id,
        width: 560,
        height: 100,
        text: 'First line of a detailed paragraph\nSecond line continues with extra words that must wrap cleanly inside asymmetric padding',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.35 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };

      const solvedSingle = applyAutoLayoutToNodes([rowSingle, fixedBox, longPara], rowSingle.id);
      const sFixed = solvedSingle.find((n) => n.id === 'fixed-box') as RectNode;
      const sPara = solvedSingle.find((n) => n.id === 'long-para') as TextNode;
      expect(sFixed.width).toBe(100); // fixed sibling never silently shrunk
      expect(sPara.x).toBe(40 + 18 + 100 + 12);
      expect(sPara.x + sPara.width).toBeLessThanOrEqual(40 + 320 - 34 + 0.5);
      expect(sPara.width).toBeGreaterThanOrEqual(24);
      expect(sPara.height).toBeGreaterThan(60); // re-measured wrapped height

      // 2. Multiple Hug Texts in one row with differing minWidth & maxWidth (innerWidth=300, gap=10, totalGaps=20 => budget=280)
      const rowMulti = makeRowFlex('row-multi', {
        width: 352,
        height: 260,
        gap: 10,
        padding: pad,
      });
      const textA: TextNode = {
        ...baseText,
        id: 'hug-a',
        parentId: rowMulti.id,
        width: 240,
        height: 24,
        text: 'Primary constrained label with explicit minimum width',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.3 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug', minWidth: 120, maxWidth: 140 },
      };
      const textB: TextNode = {
        ...baseText,
        id: 'hug-b',
        parentId: rowMulti.id,
        width: 240,
        height: 24,
        text: 'Compact capped badge description text',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.3 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug', minWidth: 40, maxWidth: 70 },
      };
      const textC: TextNode = {
        ...baseText,
        id: 'hug-c',
        parentId: rowMulti.id,
        width: 240,
        height: 24,
        text: 'Flexible third hug text column absorbing remaining width safely',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.3 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug', minWidth: 30, maxWidth: 200 },
      };

      const solvedMulti = applyAutoLayoutToNodes([rowMulti, textA, textB, textC], rowMulti.id);
      const outA = solvedMulti.find((n) => n.id === 'hug-a') as TextNode;
      const outB = solvedMulti.find((n) => n.id === 'hug-b') as TextNode;
      const outC = solvedMulti.find((n) => n.id === 'hug-c') as TextNode;
      const multiContentRight = 40 + 352 - 34;

      expect(outA.width).toBeGreaterThanOrEqual(120);
      expect(outA.width).toBeLessThanOrEqual(140);
      expect(outB.width).toBeGreaterThanOrEqual(40);
      expect(outB.width).toBeLessThanOrEqual(70);
      expect(outC.width).toBeGreaterThanOrEqual(30);
      expect(outC.width).toBeLessThanOrEqual(200);
      expect(outC.x + outC.width).toBeLessThanOrEqual(multiContentRight + 0.5);
      // All 3 wrapped and re-measured height cleanly
      expect(outA.height).toBeGreaterThan(30);
      expect(outB.height).toBeGreaterThan(30);
      expect(outC.height).toBeGreaterThan(30);

      // 3. Multi-Fill items with differing minWidth & grow never overflow when sum(minWidth) <= remaining
      const rowFill = makeRowFlex('row-fill', { width: 252, height: 120, gap: 10, padding: pad }); // innerWidth=200
      const fillA: RectNode = {
        ...createRectNode(0),
        id: 'fill-min-a',
        parentId: rowFill.id,
        width: 40,
        height: 40,
        layoutChild: { widthMode: 'fill', flexGrow: 1, minWidth: 110, heightMode: 'fixed' },
      };
      const fillB: RectNode = {
        ...createRectNode(1),
        id: 'fill-min-b',
        parentId: rowFill.id,
        width: 40,
        height: 40,
        layoutChild: { widthMode: 'fill', flexGrow: 3, heightMode: 'fixed' },
      };
      const solvedFill = applyAutoLayoutToNodes([rowFill, fillA, fillB], rowFill.id);
      const outFillA = solvedFill.find((n) => n.id === 'fill-min-a')!;
      const outFillB = solvedFill.find((n) => n.id === 'fill-min-b')!;
      expect(outFillA.width).toBe(110);
      expect(outFillB.width).toBe(80); // remaining 190 - 110 = 80, exact zero overflow
      expect(outFillB.x + outFillB.width).toBeLessThanOrEqual(40 + 252 - 34 + 0.5);

      // 4. Multiple Hug Texts with large fontSize (minReadableW=48 + 24 = 72) in tight 80px budget must NOT overflow
      const rowTight = makeRowFlex('row-tight', { width: 242, height: 220, gap: 10, padding: pad }); // innerWidth=190
      const fixedSide: RectNode = {
        ...createRectNode(0),
        id: 'tight-fixed',
        parentId: rowTight.id,
        width: 90,
        height: 40,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      // Remaining after fixed(90) + 2 gaps(20) = 80px; bigText minReadable=48, smallText minReadable=24 => 72 <= 80
      const bigText: TextNode = {
        ...baseText,
        id: 'tight-big',
        parentId: rowTight.id,
        width: 200,
        height: 40,
        text: 'Big Heading Words',
        style: { ...baseText.style, fontSize: 32, lineHeight: 1.2 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const smallText: TextNode = {
        ...baseText,
        id: 'tight-small',
        parentId: rowTight.id,
        width: 240,
        height: 24,
        text: 'Longer secondary copy that previously caused overflow when bigText hit minReadableW',
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.2 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const solvedTight = applyAutoLayoutToNodes([rowTight, fixedSide, bigText, smallText], rowTight.id);
      const outTightFixed = solvedTight.find((n) => n.id === 'tight-fixed')!;
      const outTightBig = solvedTight.find((n) => n.id === 'tight-big')!;
      const outTightSmall = solvedTight.find((n) => n.id === 'tight-small')!;
      expect(outTightFixed.width).toBe(90);
      expect(outTightBig.width).toBeGreaterThanOrEqual(48);
      expect(outTightSmall.width).toBeGreaterThanOrEqual(24);
      expect(outTightSmall.x + outTightSmall.width).toBeLessThanOrEqual(40 + 242 - 34 + 0.5);
    });

    it('rejects reparenting atomically with LAYOUT_OVERFLOW_UNSAFE when fixed siblings, gaps, or Hug Text minWidth leave insufficient space in row nowrap (preserving document, fixed sibling, and history)', () => {
      const baseText = createTextNode(0);
      const pad = { top: 14, right: 34, bottom: 26, left: 18 }; // horizontal pad = 52

      const runRejectedMove = (
        label: string,
        row: FrameNode,
        existing: DesignNode[],
        incoming: TextNode,
      ) => {
        const project = createInitialProject();
        const page = getActivePage(project);
        page.document.nodes = [row, ...existing, incoming];

        const store = createCanonicalEditorStore(createEditorState(project));
        const rejectedMessages: string[] = [];
        const client = createMainCanvasCommandClient(store, {
          onRejected: (res) => rejectedMessages.push(res.message),
        });

        const beforeSnapshot = JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes);
        const res = client.moveLayers([incoming.id], row.id, 'inside');

        expect(res.status, label).toBe('rejected');
        expect(res.code, label).toBe('LAYOUT_OVERFLOW_UNSAFE');
        expect(res.changed, label).toBe(false);
        expect(rejectedMessages.length, label).toBe(1);
        expect(store.getSnapshot().editorState.past.length, label).toBe(0);
        expect(
          JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes),
          label,
        ).toBe(beforeSnapshot);
      };

      // Case A: Fixed sibling EXACTLY consumes content width (innerWidth = 268, fixed = 268)
      runRejectedMove(
        'exact fixed width',
        makeRowFlex('row-exact', { width: 320, height: 180, gap: 12, padding: pad }),
        [
          {
            ...createRectNode(0),
            id: 'exact-fixed',
            parentId: 'row-exact',
            width: 268,
            height: 44,
            layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
          },
        ],
        {
          ...baseText,
          id: 'inc-exact',
          name: 'Incoming Label',
          x: 600,
          y: 300,
          width: 560,
          height: 100,
          text: 'Cannot squeeze here',
          style: { ...baseText.style, fontSize: 16 },
        },
      );

      // Case B: Fixed sibling EXCEEDS content width (innerWidth = 268, fixed = 300)
      runRejectedMove(
        'fixed exceeds content width',
        makeRowFlex('row-over', { width: 320, height: 180, gap: 12, padding: pad }),
        [
          {
            ...createRectNode(0),
            id: 'over-fixed',
            parentId: 'row-over',
            width: 300,
            height: 44,
            layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
          },
        ],
        {
          ...baseText,
          id: 'inc-over',
          name: 'Overflowing Text',
          x: 600,
          y: 300,
          width: 560,
          height: 100,
          text: 'Blocked safely',
          style: { ...baseText.style, fontSize: 16 },
        },
      );

      // Case C: Gap consumes remaining space (innerWidth = 268, fixed = 240, gap = 28 => remaining = 0)
      runRejectedMove(
        'gap consumes remaining space',
        makeRowFlex('row-gap', { width: 320, height: 180, gap: 28, padding: pad }),
        [
          {
            ...createRectNode(0),
            id: 'gap-fixed',
            parentId: 'row-gap',
            width: 240,
            height: 44,
            layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
          },
        ],
        {
          ...baseText,
          id: 'inc-gap',
          name: 'Gap Blocked Text',
          x: 600,
          y: 300,
          width: 560,
          height: 100,
          text: 'No width left after gap',
          style: { ...baseText.style, fontSize: 16 },
        },
      );

      // Case D: Combined Hug Text minWidth exceeds available width (innerWidth = 268, gap = 12, 150 + 12 + 130 = 292 > 268)
      runRejectedMove(
        'combined Hug Text minWidth exceeds content width',
        makeRowFlex('row-minw', { width: 320, height: 220, gap: 12, padding: pad }),
        [
          {
            ...baseText,
            id: 'existing-minw',
            parentId: 'row-minw',
            width: 150,
            height: 28,
            text: 'Existing minWidth 150',
            style: { ...baseText.style, fontSize: 16 },
            layoutChild: { widthMode: 'hug', heightMode: 'hug', minWidth: 150 },
          },
        ],
        {
          ...baseText,
          id: 'inc-minw',
          name: 'MinWidth Text',
          x: 600,
          y: 300,
          width: 140,
          height: 28,
          text: 'Incoming minWidth 130',
          style: { ...baseText.style, fontSize: 16 },
          layoutChild: { widthMode: 'hug', heightMode: 'hug', minWidth: 130 },
        },
      );

      // Case E: Positive rawBudget that is still below combined readable minimum (innerWidth = 268, fixed = 216, 2 gaps = 24 => budget = 28 < 24+24 = 48)
      runRejectedMove(
        'positive rawBudget smaller than combined minReadableW',
        makeRowFlex('row-submin', { width: 320, height: 220, gap: 12, padding: pad }),
        [
          {
            ...createRectNode(0),
            id: 'submin-fixed',
            parentId: 'row-submin',
            width: 216,
            height: 44,
            layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
          },
          {
            ...baseText,
            id: 'submin-existing-text',
            parentId: 'row-submin',
            width: 100,
            height: 24,
            text: 'Existing Hug Text',
            style: { ...baseText.style, fontSize: 16 },
            layoutChild: { widthMode: 'hug', heightMode: 'hug' },
          },
        ],
        {
          ...baseText,
          id: 'inc-submin',
          name: 'Second Hug Text',
          x: 600,
          y: 300,
          width: 560,
          height: 100,
          text: 'Another Hug Text',
          style: { ...baseText.style, fontSize: 16 },
        },
      );

      // Existing non-transaction overflowing layout preserves fixed sibling width and does not crush Hug Text to 1px
      const existingRow = makeRowFlex('row-existing', { width: 320, height: 180, gap: 28, padding: pad });
      const existingFixed: RectNode = {
        ...createRectNode(0),
        id: 'exist-fixed',
        parentId: existingRow.id,
        width: 240,
        height: 44,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const existingHug: TextNode = {
        ...baseText,
        id: 'exist-hug',
        parentId: existingRow.id,
        width: 120,
        height: 24,
        text: 'Existing Readable Copy',
        style: { ...baseText.style, fontSize: 16 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const solvedExisting = applyAutoLayoutToNodes([existingRow, existingFixed, existingHug], existingRow.id);
      expect(solvedExisting.find((n) => n.id === 'exist-fixed')!.width).toBe(240);
      expect(solvedExisting.find((n) => n.id === 'exist-hug')!.width).toBeGreaterThanOrEqual(24);
    });

    it('handles row wrap vs nowrap and Hug parent vs Fixed parent cleanly without violating padding bounds', () => {
      const baseText = createTextNode(0);
      const pad = { top: 14, right: 34, bottom: 26, left: 18 }; // horizontal = 52, vertical = 40

      // 1. Row with wrap: incoming Hug Text wraps onto line 2 cleanly inside content bounds
      const wrapRow = makeRowFlex('row-wrap', {
        width: 320,
        height: 220,
        gap: 12,
        wrap: 'wrap',
        padding: pad,
      });
      const line1Fixed: RectNode = {
        ...createRectNode(0),
        id: 'wrap-fixed',
        parentId: wrapRow.id,
        width: 240,
        height: 44,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const incomingWrapText: TextNode = {
        ...baseText,
        id: 'wrap-text',
        x: 600,
        y: 300,
        width: 560,
        height: 100,
        text: 'Wraps cleanly onto second line within asymmetric padding',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.35 },
      };
      const wrapPlan = planLayerMoveTransaction(
        [wrapRow, line1Fixed, incomingWrapText],
        ['wrap-text'],
        wrapRow.id,
        'inside',
      );
      expect(wrapPlan.moved).toBe(true);
      expect(wrapPlan.blocked).toBe(false);
      const placedWrapText = wrapPlan.nextNodes.find((n) => n.id === 'wrap-text') as TextNode;
      expect(placedWrapText.y).toBeGreaterThanOrEqual(40 + 14 + 44 + 12 - 0.5);
      expect(placedWrapText.x).toBe(40 + 18);
      expect(placedWrapText.x + placedWrapText.width).toBeLessThanOrEqual(40 + 320 - 34 + 0.5);
      expect(placedWrapText.y + placedWrapText.height).toBeLessThanOrEqual(40 + 220 - 26 + 0.5);

      // 2. Unbounded Hug parent expands horizontally & vertically to fit fixed sibling + Hug Text
      const hugParent = makeRowFlex('row-hug-parent', {
        width: 120,
        height: 60,
        gap: 12,
        padding: pad,
        widthMode: 'hug',
        heightMode: 'hug',
      });
      const hugSibling: RectNode = {
        ...createRectNode(0),
        id: 'hug-sibling',
        parentId: hugParent.id,
        width: 160,
        height: 44,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const hugIncoming: TextNode = {
        ...baseText,
        id: 'hug-incoming',
        x: 600,
        y: 300,
        width: 560,
        height: 100,
        text: 'Expands Hug Parent Cleanly',
        style: { ...baseText.style, fontSize: 16 },
      };
      const hugPlan = planLayerMoveTransaction(
        [hugParent, hugSibling, hugIncoming],
        ['hug-incoming'],
        hugParent.id,
        'inside',
      );
      expect(hugPlan.moved).toBe(true);
      const solvedHugParent = hugPlan.nextNodes.find((n) => n.id === hugParent.id) as FrameNode;
      const solvedHugIncoming = hugPlan.nextNodes.find((n) => n.id === 'hug-incoming') as TextNode;
      expect(solvedHugParent.width).toBeGreaterThan(260);
      expect(solvedHugIncoming.x + solvedHugIncoming.width).toBeLessThanOrEqual(
        solvedHugParent.x + solvedHugParent.width - 34 + 0.5,
      );

      // 3. MaxWidth-bounded Hug parent wraps Hug Text within maxWidth when feasible, and blocks when infeasible
      const boundedHug = makeRowFlex('row-bounded-hug', {
        width: 120,
        height: 60,
        gap: 12,
        padding: pad,
        widthMode: 'hug',
        heightMode: 'hug',
        maxWidth: 320, // max innerWidth = 268
      });
      const boundedFixedOk: RectNode = {
        ...createRectNode(0),
        id: 'bounded-fixed-ok',
        parentId: boundedHug.id,
        width: 120,
        height: 44,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const boundedPlanOk = planLayerMoveTransaction(
        [boundedHug, boundedFixedOk, hugIncoming],
        ['hug-incoming'],
        boundedHug.id,
        'inside',
      );
      expect(boundedPlanOk.moved).toBe(true);
      const solvedBoundedHug = boundedPlanOk.nextNodes.find((n) => n.id === boundedHug.id) as FrameNode;
      const solvedBoundedText = boundedPlanOk.nextNodes.find((n) => n.id === 'hug-incoming') as TextNode;
      expect(solvedBoundedHug.width).toBeLessThanOrEqual(320);
      expect(solvedBoundedText.x + solvedBoundedText.width).toBeLessThanOrEqual(
        solvedBoundedHug.x + solvedBoundedHug.width - 34 + 0.5,
      );

      const boundedFixedTooWide: RectNode = {
        ...boundedFixedOk,
        id: 'bounded-fixed-wide',
        width: 268,
      };
      const boundedPlanBlocked = planLayerMoveTransaction(
        [boundedHug, boundedFixedTooWide, hugIncoming],
        ['hug-incoming'],
        boundedHug.id,
        'inside',
      );
      expect(boundedPlanBlocked.blocked).toBe(true);
      expect(boundedPlanBlocked.moved).toBe(false);
    });

    it('forbids Layer Panel inside drop on ALL non-container node types (Text, Image, ComponentInstance, plain Rect, plain Ellipse, plain Path, and missing target) while allowing Shape Container, Group, and Frame with valid hierarchy and Undo/Redo', () => {
      const project = createInitialProject();
      const page = getActivePage(project);

      const draggedText: TextNode = {
        ...createTextNode(0),
        id: 'drag-text',
        name: 'Dragged Text',
        x: 60,
        y: 60,
        width: 160,
        height: 36,
        text: 'Movable Label',
      };
      const targetText: TextNode = {
        ...createTextNode(1),
        id: 'target-text',
        name: 'Plain Text',
        x: 60,
        y: 120,
        width: 160,
        height: 36,
        text: 'Target Text',
      };
      const targetImage: ImageNode = {
        id: 'target-image',
        type: 'image',
        name: 'Photo',
        x: 60,
        y: 180,
        width: 120,
        height: 80,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        assetId: 'asset-demo-1',
        style: { fit: 'cover' },
      };
      const targetInstance: ComponentInstanceNode = {
        id: 'target-instance',
        type: 'component-instance',
        name: 'Button Instance',
        x: 60,
        y: 280,
        width: 140,
        height: 44,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        componentId: 'comp-demo-1',
        overrides: {},
      };
      const targetPlainRect: RectNode = {
        ...createRectNode(0),
        id: 'target-plain-rect',
        name: 'Plain Rect',
        x: 60,
        y: 340,
        width: 140,
        height: 60,
      };
      const targetPlainEllipse: EllipseNode = {
        ...createEllipseNode(0),
        id: 'target-plain-ellipse',
        name: 'Plain Ellipse',
        x: 60,
        y: 420,
        width: 100,
        height: 100,
      };
      const targetPlainPath: PathNode = {
        ...createTriangleNode(60, 540, 100, 80),
        id: 'target-plain-path',
        name: 'Plain Path',
      };
      const targetShapeContainer: RectNode = {
        ...createRectNode(1),
        id: 'target-shape-container',
        name: 'Shape Container',
        isContainer: true,
        clipContent: true,
        x: 280,
        y: 60,
        width: 220,
        height: 160,
      };
      const targetGroup: GroupNode = {
        id: 'target-group',
        type: 'group',
        name: 'Card Group',
        x: 280,
        y: 260,
        width: 220,
        height: 160,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
      };
      const targetFrame: FrameNode = {
        ...createFrameNode(0),
        id: 'target-frame',
        name: 'Target Frame',
        x: 280,
        y: 460,
        width: 260,
        height: 180,
      };
      const untouchedExternal: RectNode = {
        ...createRectNode(2),
        id: 'untouched-sibling',
        name: 'Untouched Sibling',
        x: 700,
        y: 400,
        width: 120,
        height: 70,
      };

      const initialNodes: DesignNode[] = [
        draggedText,
        targetText,
        targetImage,
        targetInstance,
        targetPlainRect,
        targetPlainEllipse,
        targetPlainPath,
        targetShapeContainer,
        targetGroup,
        targetFrame,
        untouchedExternal,
      ];

      const rowRect = { top: 100, height: 40 };

      // 1. All 6 non-container types + missing target NEVER resolve to 'inside'
      const nonContainerIds = [
        'target-text',
        'target-image',
        'target-instance',
        'target-plain-rect',
        'target-plain-ellipse',
        'target-plain-path',
        'missing-target-id',
      ];
      for (const id of nonContainerIds) {
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 110), `${id} upper`).toBe('before');
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 119), `${id} upper-mid`).toBe('before');
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 120), `${id} exact-mid`).toBe('after');
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 130), `${id} lower`).toBe('after');
      }

      // 2. All 3 valid container types resolve to 'inside' in middle zone and 'before'/'after' at edges
      const validContainerIds = ['target-shape-container', 'target-group', 'target-frame'];
      for (const id of validContainerIds) {
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 105), `${id} before`).toBe('before');
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 120), `${id} inside`).toBe('inside');
        expect(resolveLayerPanelDropPosition(initialNodes, id, rowRect, 136), `${id} after`).toBe('after');
      }

      // 3. End-to-end Layer Panel move execution + Undo/Redo across non-containers and containers
      const nowIso = new Date().toISOString();
      project.assets = [
        ...project.assets,
        {
          id: 'asset-demo-1',
          name: 'photo.png',
          kind: 'image',
          mimeType: 'image/png',
          source: 'data:image/png;base64,iVBORw0KGgo=',
          createdAt: nowIso,
        },
      ];
      project.components = [
        ...project.components,
        {
          id: 'comp-demo-1',
          name: 'Demo Button',
          document: createEmptyDocument('Demo Button', 140, 44),
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];
      page.document.nodes = initialNodes;
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      const assertNoOrphansAndUntouched = () => {
        const nodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
        const idSet = new Set(nodes.map((n) => n.id));
        expect(nodes.length).toBe(initialNodes.length);
        for (const n of nodes) {
          if (n.parentId) {
            expect(idSet.has(n.parentId)).toBe(true);
            expect(n.parentId).not.toBe(n.id);
          }
        }
        const ext = nodes.find((n) => n.id === 'untouched-sibling')!;
        expect(ext.parentId).toBeUndefined();
        expect(ext.x).toBe(700);
        expect(ext.y).toBe(400);
        expect(ext.width).toBe(120);
        expect(ext.height).toBe(70);
      };

      // Dropping draggedText onto the middle of every non-container reorders before/after, NEVER nests as child
      for (const id of nonContainerIds.filter((x) => x !== 'missing-target-id')) {
        const currentNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
        const pos = resolveLayerPanelDropPosition(currentNodes, id, rowRect, 120);
        expect(pos).toBe('after');
        const moveRes = client.moveLayers(['drag-text'], id, pos);
        expect(moveRes.status).toBe('applied');

        const afterMove = store.getSnapshot().editorState.project.pages[0].document.nodes;
        const moved = afterMove.find((n) => n.id === 'drag-text')!;
        expect(moved.parentId).toBeUndefined();
        expect(afterMove.some((n) => n.parentId === id)).toBe(false);
        assertNoOrphansAndUntouched();

        expect(client.undo().status).toBe('applied');
        const afterUndo = store.getSnapshot().editorState.project.pages[0].document.nodes;
        expect(afterUndo[0].id).toBe('drag-text');
        expect(afterUndo[0].parentId).toBeUndefined();
      }

      // Dropping draggedText onto the middle of Shape Container, Group, and Frame nests inside & cleanly Undoes/Redoes
      for (const id of validContainerIds) {
        const currentNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
        const pos = resolveLayerPanelDropPosition(currentNodes, id, rowRect, 120);
        expect(pos).toBe('inside');
        const moveRes = client.moveLayers(['drag-text'], id, pos);
        expect(moveRes.status).toBe('applied');

        const afterMove = store.getSnapshot().editorState.project.pages[0].document.nodes;
        const moved = afterMove.find((n) => n.id === 'drag-text')!;
        expect(moved.parentId).toBe(id);
        assertNoOrphansAndUntouched();

        expect(client.undo().status).toBe('applied');
        const afterUndo = store.getSnapshot().editorState.project.pages[0].document.nodes;
        expect(afterUndo.find((n) => n.id === 'drag-text')!.parentId).toBeUndefined();

        expect(client.redo().status).toBe('applied');
        expect(
          store.getSnapshot().editorState.project.pages[0].document.nodes.find(
            (n) => n.id === 'drag-text',
          )!.parentId,
        ).toBe(id);

        // Reset back for next container check
        expect(client.undo().status).toBe('applied');
      }
    });
  });

  describe('8. Flex Fill Allocator Water-Filling (Horizontal & Vertical Min/Max/Grow)', () => {
    const makeFillContainer = (
      id: string,
      direction: 'row' | 'column',
      contentMain: number,
      opts: {
        crossSize?: number;
        gap?: number;
        padding?: { top: number; right: number; bottom: number; left: number };
      } = {},
    ): FrameNode => {
      const pad = opts.padding ?? { top: 0, right: 0, bottom: 0, left: 0 };
      const crossSize = opts.crossSize ?? 120;
      const width = direction === 'row' ? contentMain + pad.left + pad.right : crossSize;
      const height = direction === 'column' ? contentMain + pad.top + pad.bottom : crossSize;
      return {
        ...createFrameNode(0),
        id,
        name: `Fill ${id}`,
        x: 20,
        y: 20,
        width,
        height,
        clipContent: true,
        layout: {
          mode: 'flex',
          direction,
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: opts.gap ?? 0,
          padding: pad,
        },
      };
    };

    const makeFillRect = (
      id: string,
      parentId: string,
      direction: 'row' | 'column',
      opts: {
        grow?: number;
        min?: number;
        max?: number;
      } = {},
    ): RectNode => ({
      ...createRectNode(0),
      id,
      name: id,
      parentId,
      width: 24,
      height: 24,
      layoutChild:
        direction === 'row'
          ? {
              widthMode: 'fill',
              heightMode: 'fixed',
              ...(opts.grow !== undefined ? { flexGrow: opts.grow } : {}),
              ...(opts.min !== undefined ? { minWidth: opts.min } : {}),
              ...(opts.max !== undefined ? { maxWidth: opts.max } : {}),
            }
          : {
              widthMode: 'fixed',
              heightMode: 'fill',
              ...(opts.grow !== undefined ? { flexGrow: opts.grow } : {}),
              ...(opts.min !== undefined ? { minHeight: opts.min } : {}),
              ...(opts.max !== undefined ? { maxHeight: opts.max } : {}),
            },
    });

    it('A/B/C: solves differing minWidth [40,25,25]->[40,30,30], weighted [1,2,1]->[30,60,30], and maxWidth surplus redistribution [30,45,45] without losing space', () => {
      // Case A: 100px, weights [1,1,1], mins [40,25,25], no maxWidth => [40,30,30]
      const rowA = makeFillContainer('fill-a', 'row', 100);
      const solvedA = computeAutoLayoutNodes([
        rowA,
        makeFillRect('a1', rowA.id, 'row', { grow: 1, min: 40 }),
        makeFillRect('a2', rowA.id, 'row', { grow: 1, min: 25 }),
        makeFillRect('a3', rowA.id, 'row', { grow: 1, min: 25 }),
      ]);
      const widthsA = ['a1', 'a2', 'a3'].map((id) => solvedA.find((n) => n.id === id)!.width);
      expect(widthsA).toEqual([40, 30, 30]);
      expect(widthsA.reduce((s, v) => s + v, 0)).toBe(100);

      // Case B: 120px, weights [1,2,1], no extra bounds => [30,60,30]
      const rowB = makeFillContainer('fill-b', 'row', 120);
      const solvedB = computeAutoLayoutNodes([
        rowB,
        makeFillRect('b1', rowB.id, 'row', { grow: 1 }),
        makeFillRect('b2', rowB.id, 'row', { grow: 2 }),
        makeFillRect('b3', rowB.id, 'row', { grow: 1 }),
      ]);
      const widthsB = ['b1', 'b2', 'b3'].map((id) => solvedB.find((n) => n.id === id)!.width);
      expect(widthsB).toEqual([30, 60, 30]);
      expect(widthsB.reduce((s, v) => s + v, 0)).toBe(120);

      // Case C: 120px, weights [1,1,1], maxWidth(A)=30 => surplus 10px redistributed equally to B & C => [30,45,45]
      const rowC = makeFillContainer('fill-c', 'row', 120);
      const solvedC = computeAutoLayoutNodes([
        rowC,
        makeFillRect('c1', rowC.id, 'row', { grow: 1, max: 30 }),
        makeFillRect('c2', rowC.id, 'row', { grow: 1 }),
        makeFillRect('c3', rowC.id, 'row', { grow: 1 }),
      ]);
      const widthsC = ['c1', 'c2', 'c3'].map((id) => solvedC.find((n) => n.id === id)!.width);
      expect(widthsC).toEqual([30, 45, 45]);
      expect(widthsC.reduce((s, v) => s + v, 0)).toBe(120);

      // Case C2: Weighted max redistribution with non-terminating decimals never exceeds budget (120px, weights [1,1,2], maxA=20)
      const rowC2 = makeFillContainer('fill-c2', 'row', 120);
      const solvedC2 = computeAutoLayoutNodes([
        rowC2,
        makeFillRect('c2-1', rowC2.id, 'row', { grow: 1, max: 20 }),
        makeFillRect('c2-2', rowC2.id, 'row', { grow: 1 }),
        makeFillRect('c2-3', rowC2.id, 'row', { grow: 2 }),
      ]);
      const widthsC2 = ['c2-1', 'c2-2', 'c2-3'].map((id) => solvedC2.find((n) => n.id === id)!.width);
      expect(widthsC2[0]).toBe(20);
      expect(widthsC2[1]).toBe(33.33);
      expect(widthsC2[2]).toBe(66.66);
      expect(widthsC2.reduce((s, v) => s + v, 0)).toBeLessThanOrEqual(120);
    });

    it('D/E/F/G: handles simultaneous/cascaded minimums, exact-fit minimums, infeasible minimums with atomic overflow rejection, and all-maxed ceilings', () => {
      // Case D1: Multiple minimum constraints active in the same pass (120px, mins [40,35,10,10] => [40,35,22.5,22.5])
      const rowD1 = makeFillContainer('fill-d1', 'row', 120);
      const solvedD1 = computeAutoLayoutNodes([
        rowD1,
        makeFillRect('d1', rowD1.id, 'row', { grow: 1, min: 40 }),
        makeFillRect('d2', rowD1.id, 'row', { grow: 1, min: 35 }),
        makeFillRect('d3', rowD1.id, 'row', { grow: 1, min: 10 }),
        makeFillRect('d4', rowD1.id, 'row', { grow: 1, min: 10 }),
      ]);
      const widthsD1 = ['d1', 'd2', 'd3', 'd4'].map((id) => solvedD1.find((n) => n.id === id)!.width);
      expect(widthsD1).toEqual([40, 35, 22.5, 22.5]);
      expect(widthsD1.reduce((s, v) => s + v, 0)).toBe(120);

      // Case D2: Cascaded multi-pass minimums (100px, mins [50,30,10] => [50,30,20])
      const rowD2 = makeFillContainer('fill-d2', 'row', 100);
      const solvedD2 = computeAutoLayoutNodes([
        rowD2,
        makeFillRect('dc1', rowD2.id, 'row', { grow: 1, min: 50 }),
        makeFillRect('dc2', rowD2.id, 'row', { grow: 1, min: 30 }),
        makeFillRect('dc3', rowD2.id, 'row', { grow: 1, min: 10 }),
      ]);
      const widthsD2 = ['dc1', 'dc2', 'dc3'].map((id) => solvedD2.find((n) => n.id === id)!.width);
      expect(widthsD2).toEqual([50, 30, 20]);
      expect(widthsD2.reduce((s, v) => s + v, 0)).toBe(100);

      // Case E: Minimum total exact match to available space (100px, mins [40,35,25])
      const rowE = makeFillContainer('fill-e', 'row', 100);
      const solvedE = computeAutoLayoutNodes([
        rowE,
        makeFillRect('e1', rowE.id, 'row', { grow: 1, min: 40 }),
        makeFillRect('e2', rowE.id, 'row', { grow: 1, min: 35 }),
        makeFillRect('e3', rowE.id, 'row', { grow: 1, min: 25 }),
      ]);
      const widthsE = ['e1', 'e2', 'e3'].map((id) => solvedE.find((n) => n.id === id)!.width);
      expect(widthsE).toEqual([40, 35, 25]);

      // Case F1: Existing layout where total min (100px) > available (80px) preserves all user minimums without NaN/negatives or shrinking fixed sibling
      const rowF = makeFillContainer('fill-f', 'row', 120);
      const fixedF: RectNode = {
        ...createRectNode(0),
        id: 'f-fixed',
        parentId: rowF.id,
        width: 40,
        height: 40,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const solvedF = computeAutoLayoutNodes([
        rowF,
        fixedF,
        makeFillRect('f1', rowF.id, 'row', { grow: 1, min: 40 }),
        makeFillRect('f2', rowF.id, 'row', { grow: 1, min: 35 }),
        makeFillRect('f3', rowF.id, 'row', { grow: 1, min: 25 }),
      ]);
      expect(solvedF.find((n) => n.id === 'f-fixed')!.width).toBe(40);
      const widthsF = ['f1', 'f2', 'f3'].map((id) => solvedF.find((n) => n.id === id)!.width);
      expect(widthsF).toEqual([40, 35, 25]);
      for (const w of widthsF) {
        expect(Number.isFinite(w) && w > 0).toBe(true);
      }

      // Case F2: Moving a new Fill item whose minWidth pushes sum(minWidth) > available space is rejected atomically with LAYOUT_OVERFLOW_UNSAFE
      const project = createInitialProject();
      const page = getActivePage(project);
      const rowFMove = makeFillContainer('fill-f-move', 'row', 80);
      const existingFill1 = makeFillRect('fm-1', rowFMove.id, 'row', { grow: 1, min: 40 });
      const existingFill2 = makeFillRect('fm-2', rowFMove.id, 'row', { grow: 1, min: 35 });
      const incomingFill3: RectNode = {
        ...createRectNode(1),
        id: 'fm-3',
        name: 'Incoming Min Fill',
        x: 400,
        y: 200,
        width: 40,
        height: 24,
        layoutChild: { widthMode: 'fill', flexGrow: 1, minWidth: 25, heightMode: 'fixed' },
      };
      page.document.nodes = [rowFMove, existingFill1, existingFill2, incomingFill3];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);
      const beforeNodesJson = JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes);

      const rejectRes = client.moveLayers(['fm-3'], rowFMove.id, 'inside');
      expect(rejectRes.status).toBe('rejected');
      expect(rejectRes.code).toBe('LAYOUT_OVERFLOW_UNSAFE');
      expect(rejectRes.changed).toBe(false);
      expect(store.getSnapshot().editorState.past.length).toBe(0);
      expect(JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeNodesJson);

      // Case G: All items reach maxWidth (200px available, maxes [40,50,60] => [40,50,60], stops at 150px)
      const rowG = makeFillContainer('fill-g', 'row', 200);
      const solvedG = computeAutoLayoutNodes([
        rowG,
        makeFillRect('g1', rowG.id, 'row', { grow: 1, max: 40 }),
        makeFillRect('g2', rowG.id, 'row', { grow: 1, max: 50 }),
        makeFillRect('g3', rowG.id, 'row', { grow: 1, max: 60 }),
      ]);
      const widthsG = ['g1', 'g2', 'g3'].map((id) => solvedG.find((n) => n.id === id)!.width);
      expect(widthsG).toEqual([40, 50, 60]);
      expect(widthsG.reduce((s, v) => s + v, 0)).toBe(150);
    });

    it('H/I/J: supports Vertical Flex minHeight/maxHeight, differing flexGrow weights, and combined Fixed + Hug Text + asymmetric padding + gap without overflow or wasted space', () => {
      // Case H: Vertical Flex with mixed minHeight & maxHeight (150px inner height, mins [60,20,20], maxes [Inf,30,Inf] => [60,30,60])
      const colH = makeFillContainer('fill-h', 'column', 150, {
        crossSize: 180,
        padding: { top: 12, right: 16, bottom: 20, left: 10 },
      });
      const solvedH = computeAutoLayoutNodes([
        colH,
        makeFillRect('h1', colH.id, 'column', { grow: 1, min: 60 }),
        makeFillRect('h2', colH.id, 'column', { grow: 1, min: 20, max: 30 }),
        makeFillRect('h3', colH.id, 'column', { grow: 1, min: 20 }),
      ]);
      const heightsH = ['h1', 'h2', 'h3'].map((id) => solvedH.find((n) => n.id === id)!.height);
      expect(heightsH).toEqual([60, 30, 60]);
      expect(heightsH.reduce((s, v) => s + v, 0)).toBe(150);
      const outH3 = solvedH.find((n) => n.id === 'h3')!;
      expect(outH3.y + outH3.height).toBeLessThanOrEqual(colH.y + colH.height - 20 + 0.5);

      // Vertical cascaded minHeight (130px, mins [70,40,10] => [70,40,20])
      const colH2 = makeFillContainer('fill-h2', 'column', 130);
      const solvedH2 = computeAutoLayoutNodes([
        colH2,
        makeFillRect('hc1', colH2.id, 'column', { grow: 1, min: 70 }),
        makeFillRect('hc2', colH2.id, 'column', { grow: 1, min: 40 }),
        makeFillRect('hc3', colH2.id, 'column', { grow: 1, min: 10 }),
      ]);
      expect(['hc1', 'hc2', 'hc3'].map((id) => solvedH2.find((n) => n.id === id)!.height)).toEqual([
        70, 40, 20,
      ]);

      // Case I: Differing flexGrow on every item — integer [1,2,3], fractional [0.5,1.5,2], and combined min/max [1,2,3]
      const rowI1 = makeFillContainer('fill-i1', 'row', 180);
      const solvedI1 = computeAutoLayoutNodes([
        rowI1,
        makeFillRect('i1-a', rowI1.id, 'row', { grow: 1 }),
        makeFillRect('i1-b', rowI1.id, 'row', { grow: 2 }),
        makeFillRect('i1-c', rowI1.id, 'row', { grow: 3 }),
      ]);
      expect(['i1-a', 'i1-b', 'i1-c'].map((id) => solvedI1.find((n) => n.id === id)!.width)).toEqual([
        30, 60, 90,
      ]);

      const rowI2 = makeFillContainer('fill-i2', 'row', 200);
      const solvedI2 = computeAutoLayoutNodes([
        rowI2,
        makeFillRect('i2-a', rowI2.id, 'row', { grow: 0.5 }),
        makeFillRect('i2-b', rowI2.id, 'row', { grow: 1.5 }),
        makeFillRect('i2-c', rowI2.id, 'row', { grow: 2 }),
      ]);
      expect(['i2-a', 'i2-b', 'i2-c'].map((id) => solvedI2.find((n) => n.id === id)!.width)).toEqual([
        25, 75, 100,
      ]);

      const rowI3 = makeFillContainer('fill-i3', 'row', 200);
      const solvedI3 = computeAutoLayoutNodes([
        rowI3,
        makeFillRect('i3-a', rowI3.id, 'row', { grow: 1, min: 50 }),
        makeFillRect('i3-b', rowI3.id, 'row', { grow: 2 }),
        makeFillRect('i3-c', rowI3.id, 'row', { grow: 3, max: 80 }),
      ]);
      const widthsI3 = ['i3-a', 'i3-b', 'i3-c'].map((id) => solvedI3.find((n) => n.id === id)!.width);
      expect(widthsI3).toEqual([50, 70, 80]);
      expect(widthsI3.reduce((s, v) => s + v, 0)).toBe(200);

      // Case J: Combined Fixed sibling + Hug Text + 3 Fill items + asymmetric padding + gap
      const pad = { top: 14, right: 34, bottom: 26, left: 18 };
      const gap = 12;
      const innerWidth = 440; // container width = 440 + 52 = 492
      const rowJ = makeFillContainer('fill-j', 'row', innerWidth, {
        crossSize: 180,
        gap,
        padding: pad,
      });
      const fixedJ: RectNode = {
        ...createRectNode(0),
        id: 'j-fixed',
        parentId: rowJ.id,
        width: 80,
        height: 40,
        layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
      };
      const baseText = createTextNode(0);
      const hugTextJ: TextNode = {
        ...baseText,
        id: 'j-hug-text',
        parentId: rowJ.id,
        width: 120,
        height: 24,
        text: 'Badge Label',
        style: { ...baseText.style, fontSize: 15, lineHeight: 1.3 },
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const fillJ1 = makeFillRect('j-fill-1', rowJ.id, 'row', { grow: 1, min: 90 });
      const fillJ2 = makeFillRect('j-fill-2', rowJ.id, 'row', { grow: 2, max: 60 });
      const fillJ3 = makeFillRect('j-fill-3', rowJ.id, 'row', { grow: 1, min: 30 });

      const solvedJ = computeAutoLayoutNodes([rowJ, fixedJ, hugTextJ, fillJ1, fillJ2, fillJ3]);
      const outJFixed = solvedJ.find((n) => n.id === 'j-fixed')!;
      const outJHug = solvedJ.find((n) => n.id === 'j-hug-text')!;
      const outJF1 = solvedJ.find((n) => n.id === 'j-fill-1')!;
      const outJF2 = solvedJ.find((n) => n.id === 'j-fill-2')!;
      const outJF3 = solvedJ.find((n) => n.id === 'j-fill-3')!;

      const contentRightJ = rowJ.x + rowJ.width - pad.right;
      const totalGapsJ = 4 * gap; // 5 items => 4 gaps = 48px
      const expectedFillBudgetJ = innerWidth - outJFixed.width - outJHug.width - totalGapsJ;
      const actualFillSumJ = outJF1.width + outJF2.width + outJF3.width;

      expect(outJFixed.width).toBe(80); // fixed sibling untouched
      expect(outJHug.width).toBeGreaterThan(24);
      expect(outJF1.width).toBeGreaterThanOrEqual(90);
      expect(outJF2.width).toBeLessThanOrEqual(60);
      expect(outJF3.width).toBeGreaterThanOrEqual(30);
      // Zero wasted space (within <= 0.05px rounding) and strictly inside asymmetric right padding
      expect(actualFillSumJ).toBeGreaterThanOrEqual(expectedFillBudgetJ - 0.05);
      expect(actualFillSumJ).toBeLessThanOrEqual(expectedFillBudgetJ + 0.01);
      expect(outJF3.x + outJF3.width).toBeLessThanOrEqual(contentRightJ + 0.5);
    });
  });
});
