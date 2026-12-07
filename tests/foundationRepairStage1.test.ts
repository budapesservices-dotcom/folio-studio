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
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type {
  DesignNode,
  FrameNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import {
  applyAutoLayoutToNodes,
  computeAutoLayoutNodes,
  computeFrameModeConversion,
  normalizeChildForFlex,
  normalizeChildForFreeform,
  normalizeChildForGrid,
  planLayerMoveTransaction,
} from '../src/engines/layout';
import { InspectorFrameLayoutSection } from '../src/app/workspace/InspectorFrameLayoutSection';
import { InspectorSizePositionSection } from '../src/app/workspace/InspectorSizePositionSection';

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
});
