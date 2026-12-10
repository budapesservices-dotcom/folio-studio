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
  createFrameNode,
  createInitialProject,
  createLineNode,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { getProjectDesignTokens } from '../src/core/document/tokens';
import { computeTextVisualBounds as computeTextVisualBoundsForTest } from '../src/core/document/typography';
import { computeAutoLayoutHandles } from '../src/engines/canvas/autoLayoutHandles';
import { inferSpatialLayoutTree } from '../src/engines/layout/autoConstruct/structureInference';
import type {
  DesignNode,
  EllipseNode,
  FrameNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import {
  createCanonicalEditorStore,
  type CanonicalEditorStore,
} from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { computeProjectDelta } from '../src/engines/history/deltaHistory';
import {
  buildAutoLayoutConstructionReplacementPayload,
  classifyChildrenFlowRoles,
  computeAutoLayoutNodes,
  computeAutoLayoutSourceSignature,
  computeFrameModeConversion,
  inspectAutoLayoutConstruction,
  normalizeChildForFlex,
  planAutoLayoutConstruction,
  planLayerMoveTransaction,
  previewAutoLayoutConstruction,
  validateAutoLayoutConstructionCommit,
} from '../src/engines/layout';
import { AutoLayoutConstructionPreviewCard } from '../src/app/workspace/AutoLayoutConstructionPreviewCard';

describe('Flex & Reparenting Safety, Zero-Jump Base Conversion, and Automatic Layout Construction', () => {
  describe('1. Flex & Reparenting Safety (Manually Resized Text, Long Paragraphs, Absolute Objects, Badges & Decorations)', () => {
    it('preserves user-authored width and height on manually resized text nodes when reparenting into Flex or converting to Flex', () => {
      const flexCard: FrameNode = {
        ...createFrameNode(100, 100, 360, 240),
        id: 'flex-card',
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
      // User manually resized this text box in Freeform to 260x64
      const manualText: TextNode = {
        ...baseText,
        id: 'manual-heading',
        x: 500,
        y: 300,
        width: 260,
        height: 64,
        text: 'Custom Box',
        style: { ...baseText.style, fontSize: 18 },
      };

      const movePlan = planLayerMoveTransaction(
        [flexCard, manualText],
        ['manual-heading'],
        'flex-card',
        'inside',
      );
      expect(movePlan.moved).toBe(true);
      const movedManual = movePlan.nextNodes.find((n) => n.id === 'manual-heading') as TextNode;
      expect(movedManual.parentId).toBe('flex-card');
      expect(movedManual.width).toBe(260);
      expect(movedManual.height).toBe(64);
      expect(movedManual.layoutChild?.widthMode).toBe('fixed');
      expect(movedManual.layoutChild?.heightMode).toBe('fixed');
      expect(movedManual.x).toBe(120);
      expect(movedManual.y).toBe(120);
    });

    it('wraps long paragraphs cleanly inside narrower Flex containers and expands height on manually constrained paragraph boxes', () => {
      const narrowStack: FrameNode = {
        ...createFrameNode(80, 80, 300, 320),
        id: 'narrow-stack',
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

      const baseText = createTextNode(0);
      const paragraphContent =
        'This is a long multi-line paragraph that must wrap cleanly within the target Flex container width without exploding into a single wide horizontal line or overlapping the button below.';

      // Case A: Factory 560x100 text box holding a long paragraph reparented into a 300px stack (innerWidth = 260)
      const factoryParagraph: TextNode = {
        ...baseText,
        id: 'factory-para',
        x: 500,
        y: 200,
        width: 560,
        height: 100,
        text: paragraphContent,
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.4 },
      };

      const movePlanA = planLayerMoveTransaction(
        [narrowStack, factoryParagraph],
        ['factory-para'],
        'narrow-stack',
        'inside',
      );
      const solvedFactoryPara = movePlanA.nextNodes.find((n) => n.id === 'factory-para') as TextNode;
      expect(solvedFactoryPara.width).toBeLessThanOrEqual(260);
      expect(solvedFactoryPara.height).toBeGreaterThan(60);
      expect(solvedFactoryPara.layoutChild?.heightMode).toBe('hug');

      // Case B: Manually narrowed 220x32 text box holding a long paragraph
      const manualParagraph: TextNode = {
        ...baseText,
        id: 'manual-para',
        width: 220,
        height: 32,
        text: paragraphContent,
        style: { ...baseText.style, fontSize: 16, lineHeight: 1.4 },
      };
      const normalizedManualPara = normalizeChildForFlex(manualParagraph, {
        fromDifferentParent: true,
        previousParentMode: 'none',
        maxMeasureWidth: 260,
      });
      // Preserves manual 220px width while expanding height to fit wrapped lines
      expect(normalizedManualPara.width).toBe(220);
      expect(normalizedManualPara.layoutChild?.widthMode).toBe('fixed');
      expect(normalizedManualPara.layoutChild?.heightMode).toBe('hug');
      expect(normalizedManualPara.height).toBeGreaterThan(60);
    });

    it('preserves explicit position:absolute and constraints when reparenting an absolute object into Flex or Grid', () => {
      const targetFlex: FrameNode = {
        ...createFrameNode(100, 100, 340, 220),
        id: 'flex-host',
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 12,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const inFlowCard: RectNode = {
        ...createRectNode(0),
        id: 'flow-card',
        parentId: 'flex-host',
        x: 120,
        y: 120,
        width: 200,
        height: 60,
      };
      const pinnedRibbon: RectNode = {
        ...createRectNode(1),
        id: 'abs-ribbon',
        x: 380,
        y: 120,
        width: 48,
        height: 24,
        layoutChild: {
          position: 'absolute',
          constraints: { horizontal: 'right', vertical: 'top' },
          zIndex: 10,
        },
      };

      const plan = planLayerMoveTransaction(
        [targetFlex, inFlowCard, pinnedRibbon],
        ['abs-ribbon'],
        'flex-host',
        'inside',
      );
      expect(plan.moved).toBe(true);
      const solvedCard = plan.nextNodes.find((n) => n.id === 'flow-card')!;
      const solvedRibbon = plan.nextNodes.find((n) => n.id === 'abs-ribbon')!;

      expect(solvedRibbon.parentId).toBe('flex-host');
      expect(solvedRibbon.layoutChild?.position).toBe('absolute');
      expect(solvedRibbon.layoutChild?.constraints).toEqual({
        horizontal: 'right',
        vertical: 'top',
      });
      // Pinned to top-right inside padding box: 100 + 340 - 20 - 48 = 372, y = 120
      expect(solvedRibbon.x).toBe(372);
      expect(solvedRibbon.y).toBe(120);
      // In-flow sibling was not pushed or displaced
      expect(solvedCard.x).toBe(120);
      expect(solvedCard.y).toBe(120);
    });

    it('classifies and pins background decorations, floating decorations, and corner badges as position:absolute without disturbing flow siblings', () => {
      const cardFrame: FrameNode = {
        ...createFrameNode(100, 100, 320, 220),
        id: 'profile-card',
      };
      // 1. Full-bleed background backdrop decoration covering 100% of the card behind content
      const bgDeco: RectNode = {
        ...createRectNode(0),
        id: 'bg-backdrop',
        name: 'Background Decoration',
        parentId: 'profile-card',
        x: 100,
        y: 100,
        width: 320,
        height: 220,
      };
      // 2. Avatar image box at (124, 124, 64x64)
      const avatar: RectNode = {
        ...createRectNode(1),
        id: 'avatar-box',
        name: 'Avatar',
        parentId: 'profile-card',
        x: 124,
        y: 124,
        width: 64,
        height: 64,
      };
      // 3. Status notification badge overlapping top-right corner of Avatar at (174, 118, 18x18)
      const statusBadge: EllipseNode = {
        ...createEllipseNode(0),
        id: 'status-badge',
        name: 'Status Badge',
        parentId: 'profile-card',
        x: 174,
        y: 118,
        width: 18,
        height: 18,
      };
      // 4. Action button below Avatar at (124, 204, 140x40)
      const followBtn: RectNode = {
        ...createRectNode(2),
        id: 'follow-btn',
        name: 'Follow Button',
        parentId: 'profile-card',
        x: 124,
        y: 204,
        width: 140,
        height: 40,
      };
      // 5. Floating corner badge pinned near top-right of card at (356, 116, 48x20)
      const cornerTag: RectNode = {
        ...createRectNode(3),
        id: 'pro-badge',
        name: 'PRO Badge',
        parentId: 'profile-card',
        x: 356,
        y: 116,
        width: 48,
        height: 20,
      };

      const roles = classifyChildrenFlowRoles(cardFrame, [
        bgDeco,
        avatar,
        statusBadge,
        followBtn,
        cornerTag,
      ]);

      expect(roles.get('bg-backdrop')?.role).toBe('background-decoration');
      expect(roles.get('status-badge')?.role).toBe('corner-badge');
      expect(roles.get('pro-badge')?.role).toBe('corner-badge');
      expect(roles.get('avatar-box')?.isOutOfFlow).toBe(false);
      expect(roles.get('follow-btn')?.isOutOfFlow).toBe(false);

      const converted = computeFrameModeConversion(
        [cardFrame, bgDeco, avatar, statusBadge, followBtn, cornerTag],
        'profile-card',
        'flex',
      );
      expect(converted).not.toBeNull();
      expect(converted!.detectedDirection).toBe('column');
      expect(converted!.estimatedGap).toBe(16); // 204 - (124 + 64) = 16
      expect(converted!.pinnedOutOfFlowIds).toEqual([
        'bg-backdrop',
        'status-badge',
        'pro-badge',
      ]);

      const byId = new Map(converted!.nextNodes.map((n) => [n.id, n]));
      // Zero jump on all 5 children (both in-flow and out-of-flow pinned)!
      expect(byId.get('bg-backdrop')?.x).toBe(100);
      expect(byId.get('bg-backdrop')?.y).toBe(100);
      expect(byId.get('bg-backdrop')?.layoutChild?.position).toBe('absolute');

      expect(byId.get('avatar-box')?.x).toBe(124);
      expect(byId.get('avatar-box')?.y).toBe(124);

      expect(byId.get('status-badge')?.x).toBe(174);
      expect(byId.get('status-badge')?.y).toBe(118);
      expect(byId.get('status-badge')?.layoutChild?.position).toBe('absolute');

      expect(byId.get('follow-btn')?.x).toBe(124);
      expect(byId.get('follow-btn')?.y).toBe(204);

      expect(byId.get('pro-badge')?.x).toBe(356);
      expect(byId.get('pro-badge')?.y).toBe(116);
      expect(byId.get('pro-badge')?.layoutChild?.position).toBe('absolute');
    });
  });

  describe('2. Zero-Jump Base Conversion (Exact 4-Side Padding, Gap, Alignment & Position Invariance)', () => {
    it('preserves exact 0px jump for start, center, and end cross-axis alignments even with asymmetric container padding', () => {
      // Column frame where children are centered around x = 230 inside [100..420] (leftInset = 50, rightInset = 90)
      const colFrame: FrameNode = {
        ...createFrameNode(100, 100, 320, 240),
        id: 'asym-center-col',
      };
      const pill: RectNode = {
        ...createRectNode(0),
        id: 'pill',
        parentId: 'asym-center-col',
        x: 190, // center = 190 + 40 = 230
        y: 128,
        width: 80,
        height: 28,
      };
      const cta: RectNode = {
        ...createRectNode(1),
        id: 'cta',
        parentId: 'asym-center-col',
        x: 150, // center = 150 + 80 = 230
        y: 176, // gap = 176 - 156 = 20
        width: 160,
        height: 44,
      };

      const res = computeFrameModeConversion([colFrame, pill, cta], 'asym-center-col', 'flex')!;
      const solvedFrame = res.nextNodes.find((n) => n.id === 'asym-center-col') as FrameNode;
      const solvedPill = res.nextNodes.find((n) => n.id === 'pill')!;
      const solvedCta = res.nextNodes.find((n) => n.id === 'cta')!;

      expect(solvedFrame.layout?.alignItems).toBe('center');
      expect(solvedFrame.layout?.padding).toEqual({
        top: 28,
        right: 110,
        bottom: 120,
        left: 50,
      });
      // Exact 0px jump despite asymmetric left (50) and right (90) insets
      expect(solvedPill.x).toBe(190);
      expect(solvedPill.y).toBe(128);
      expect(solvedCta.x).toBe(150);
      expect(solvedCta.y).toBe(176);

      // And if container is switched to hug on both axes, its width and height remain 320x240 (0px container jump)
      const hugFrame: FrameNode = {
        ...solvedFrame,
        layoutChild: { widthMode: 'hug', heightMode: 'hug' },
      };
      const solvedHug = computeAutoLayoutNodes([hugFrame, solvedPill, solvedCta]);
      const hugOut = solvedHug.find((n) => n.id === 'asym-center-col')!;
      expect(hugOut.width).toBe(320);
      expect(hugOut.height).toBe(240);
    });
  });

  describe('3. Automatic Layout Construction Engine, Visual Inspection & Atomic Commit', () => {
    it('constructs a multi-level nested Auto-Layout hierarchy (Column + 2 nested Rows + pinned badge/backdrop) with 0px visual displacement', () => {
      const project = createInitialProject();
      const page = getActivePage(project);

      const card: FrameNode = {
        ...createFrameNode(100, 100, 360, 260),
        id: 'feature-card',
        name: 'Feature Card',
      };
      // Background decoration
      const backdrop: RectNode = {
        ...createRectNode(0),
        id: 'card-bg',
        name: 'Card Backdrop',
        parentId: 'feature-card',
        x: 100,
        y: 100,
        width: 360,
        height: 260,
      };
      // Header Row items at y = 124 (center-aligned vertically: icon 32x32 at y=124, title 160x24 at y=128)
      const headerIcon: RectNode = {
        ...createRectNode(1),
        id: 'hdr-icon',
        name: 'Header Icon',
        parentId: 'feature-card',
        x: 124,
        y: 124,
        width: 32,
        height: 32,
      };
      const headerTitle: RectNode = {
        ...createRectNode(2),
        id: 'hdr-title',
        name: 'Header Title',
        parentId: 'feature-card',
        x: 168, // gap = 12
        y: 128,
        width: 160,
        height: 24,
      };
      // Overlapping badge on Header Icon at (144, 118, 16x16)
      const iconBadge: EllipseNode = {
        ...createEllipseNode(0),
        id: 'hdr-badge',
        name: 'Notification Badge',
        parentId: 'feature-card',
        x: 144,
        y: 118,
        width: 16,
        height: 16,
      };
      // Body block at y = 176 (vertical gap from header [124..156] is 20px)
      const bodyBlock: RectNode = {
        ...createRectNode(3),
        id: 'body-copy',
        name: 'Body Copy',
        parentId: 'feature-card',
        x: 124,
        y: 176,
        width: 312,
        height: 60,
      };
      // Footer Row buttons at y = 256 (vertical gap from body [176..236] is 20px)
      const cancelBtn: RectNode = {
        ...createRectNode(4),
        id: 'btn-cancel',
        name: 'Cancel Button',
        parentId: 'feature-card',
        x: 124,
        y: 256,
        width: 100,
        height: 40,
      };
      const confirmBtn: RectNode = {
        ...createRectNode(5),
        id: 'btn-confirm',
        name: 'Confirm Button',
        parentId: 'feature-card',
        x: 238, // gap = 14
        y: 256,
        width: 120,
        height: 40,
      };

      const initialNodes: DesignNode[] = [
        card,
        backdrop,
        headerIcon,
        headerTitle,
        iconBadge,
        bodyBlock,
        cancelBtn,
        confirmBtn,
      ];
      page.document.nodes = initialNodes;

      // 1. Preview & inspect before commit
      const plan = previewAutoLayoutConstruction(initialNodes, 'feature-card', {
        allowNestedConstruction: true,
      });
      expect(plan).not.toBeNull();
      expect(plan!.isMultiLevel).toBe(true);
      expect(plan!.rootMode).toBe('flex');
      expect(plan!.rootDirection).toBe('column');
      expect(plan!.rootGap).toBe(20);
      expect(plan!.synthesizedFrames.length).toBe(2);
      expect(plan!.pinnedOutOfFlow.map((p) => p.nodeId)).toEqual(['card-bg', 'hdr-badge']);

      // Visual inspection MUST pass with 0px displacement across all 7 children!
      expect(plan!.visualInspection.passed).toBe(true);
      expect(plan!.visualInspection.maxDisplacementPx).toBe(0);
      expect(plan!.visualInspection.zeroJumpNodeCount).toBe(7);
      expect(plan!.visualInspection.totalInspectedNodeCount).toBe(7);
      expect(plan!.visualInspection.containerBoundsStable).toBe(true);
      expect(plan!.visualInspection.noUnintendedOverlaps).toBe(true);

      // 2. Commit atomically via Native Command Engine and verify 1-step Undo/Redo
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);
      const payload = buildAutoLayoutConstructionReplacementPayload(initialNodes, plan!);

      const commitRes = client.replaceNodes(
        [...payload.removeIds],
        [...payload.insertNodes],
        'Construct multi-level Auto-Layout',
        [...payload.selectIds],
      );
      expect(commitRes.status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(1);

      const committedNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      expect(committedNodes.length).toBe(initialNodes.length + 2);
      const headerRowFrame = plan!.synthesizedFrames[0];
      const footerRowFrame = plan!.synthesizedFrames[1];
      expect(committedNodes.find((n) => n.id === 'hdr-icon')?.parentId).toBe(headerRowFrame.id);
      expect(committedNodes.find((n) => n.id === 'hdr-title')?.parentId).toBe(headerRowFrame.id);
      expect(committedNodes.find((n) => n.id === 'btn-cancel')?.parentId).toBe(footerRowFrame.id);
      expect(committedNodes.find((n) => n.id === 'btn-confirm')?.parentId).toBe(footerRowFrame.id);

      // 1 Undo restores the exact original 8 Freeform nodes
      expect(client.undo().status).toBe('applied');
      const undoneNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      expect(undoneNodes.length).toBe(initialNodes.length);
      expect(undoneNodes.find((n) => n.id === 'feature-card')?.layout).toBeUndefined();
      expect(undoneNodes.find((n) => n.id === 'hdr-icon')?.parentId).toBe('feature-card');
    });

    it('recognizes a 2x2 uniform Freeform card arrangement as a 2-column CSS Grid with 0px visual displacement', () => {
      const gridBox: FrameNode = {
        ...createFrameNode(50, 50, 360, 260),
        id: 'bento-freeform',
      };
      // 2x2 grid inside 20px padding, 20px columnGap, 20px rowGap: each card 150x100
      const c1: RectNode = {
        ...createRectNode(0),
        id: 'g1',
        parentId: 'bento-freeform',
        x: 70,
        y: 70,
        width: 150,
        height: 100,
      };
      const c2: RectNode = {
        ...createRectNode(1),
        id: 'g2',
        parentId: 'bento-freeform',
        x: 240,
        y: 70,
        width: 150,
        height: 100,
      };
      const c3: RectNode = {
        ...createRectNode(2),
        id: 'g3',
        parentId: 'bento-freeform',
        x: 70,
        y: 190,
        width: 150,
        height: 100,
      };
      const c4: RectNode = {
        ...createRectNode(3),
        id: 'g4',
        parentId: 'bento-freeform',
        x: 240,
        y: 190,
        width: 150,
        height: 100,
      };

      const plan = planAutoLayoutConstruction([gridBox, c1, c2, c3, c4], 'bento-freeform')!;
      expect(plan.rootMode).toBe('grid');
      expect(plan.gridColumns).toBe(2);
      expect(plan.columnGap).toBe(20);
      expect(plan.rowGap).toBe(20);
      expect(plan.visualInspection.passed).toBe(true);
      expect(plan.visualInspection.maxDisplacementPx).toBe(0);
    });

    it('keeps a local nested Stack Frame when the overall Freeform arrangement is irregular', () => {
      const frame: FrameNode = {
        ...createFrameNode(40, 40, 400, 320),
        id: 'irregular-root',
        name: 'Irregular Composition',
      };
      const top: RectNode = {
        ...createRectNode(0),
        id: 'irregular-top',
        parentId: frame.id,
        x: 60,
        y: 60,
        width: 120,
        height: 40,
      };
      const bottom: RectNode = {
        ...createRectNode(1),
        id: 'irregular-bottom',
        parentId: frame.id,
        x: 60,
        y: 116,
        width: 120,
        height: 40,
      };
      // This third item is intentionally offset. It prevents the whole composition
      // from becoming one valid Stack, but must not erase the clean local column.
      const offset: RectNode = {
        ...createRectNode(2),
        id: 'irregular-offset',
        parentId: frame.id,
        x: 260,
        y: 260,
        width: 100,
        height: 50,
      };

      const inferred = inferSpatialLayoutTree([top, bottom, offset]);
      expect(inferred.kind).toBe('freeform');
      if (inferred.kind !== 'freeform') return;
      expect(inferred.children.some((child) => child.kind === 'flex')).toBe(true);

      const project = createInitialProject();
      getActivePage(project).document.nodes = [frame, top, bottom, offset];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);
      const liveNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const plan = previewAutoLayoutConstruction(liveNodes, frame.id)!;

      expect(plan.rootMode).toBe('none');
      expect(plan.inferredKind).toBe('freeform');
      expect(plan.isMultiLevel).toBe(true);
      expect(plan.synthesizedFrames).toHaveLength(1);
      expect(
        plan.visualInspection.passed,
        plan.visualInspection.blockingReasons.join('\n'),
      ).toBe(true);

      const nestedFrame = plan.synthesizedFrames[0];
      expect(nestedFrame.parentId).toBe(frame.id);
      expect(plan.previewNodes.find((node) => node.id === top.id)?.parentId).toBe(nestedFrame.id);
      expect(plan.previewNodes.find((node) => node.id === bottom.id)?.parentId).toBe(nestedFrame.id);
      expect(plan.previewNodes.find((node) => node.id === offset.id)?.parentId).toBe(frame.id);
      expect(plan.previewNodes.find((node) => node.id === top.id)?.x).toBe(top.x);
      expect(plan.previewNodes.find((node) => node.id === top.id)?.y).toBe(top.y);
      expect(plan.previewNodes.find((node) => node.id === bottom.id)?.y).toBe(bottom.y);

      const committed = client.commitAutoLayoutConstruction(plan);
      expect(committed.status).toBe('applied');
      const after = store.getSnapshot().editorState.project.pages[0].document.nodes;
      expect(after.find((node) => node.id === top.id)?.parentId).toBe(nestedFrame.id);
      expect(after.find((node) => node.id === bottom.id)?.parentId).toBe(nestedFrame.id);
      expect(after.find((node) => node.id === offset.id)?.parentId).toBe(frame.id);
      expect(after.find((node) => node.id === frame.id)?.layout?.mode).toBe('none');

      expect(client.undo().status).toBe('applied');
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toHaveLength(4);

      // The same partial structure must also be recognized through Frame drop inference.
      const drop = client.moveLayers([top.id, bottom.id, offset.id], frame.id, 'inside');
      expect(drop.status).toBe('applied');
      const afterDrop = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const dropNested = afterDrop.find(
        (node) => node.type === 'frame' && node.id !== frame.id,
      ) as FrameNode | undefined;
      expect(dropNested?.layout?.mode).toBe('flex');
      expect(dropNested?.layout?.direction).toBe('column');
      expect(afterDrop.find((node) => node.id === top.id)?.parentId).toBe(dropNested?.id);
      expect(afterDrop.find((node) => node.id === bottom.id)?.parentId).toBe(dropNested?.id);
      expect(afterDrop.find((node) => node.id === offset.id)?.parentId).toBe(frame.id);
      expect(afterDrop.find((node) => node.id === frame.id)?.layout?.mode ?? 'none').toBe('none');
    });

    it('flags visual inspection warnings when a forced layout shifts a layer beyond the displacement tolerance', () => {
      const container: FrameNode = {
        ...createFrameNode(0, 0, 300, 200),
        id: 'warn-box',
      };
      const childA: RectNode = {
        ...createRectNode(0),
        id: 'a',
        name: 'Card A',
        parentId: 'warn-box',
        x: 20,
        y: 20,
        width: 100,
        height: 50,
      };
      const shiftedChildA: RectNode = {
        ...childA,
        x: 45, // shifted 25px right
      };

      const report = inspectAutoLayoutConstruction(
        container,
        [childA],
        [container, shiftedChildA],
        4,
      );
      expect(report.passed).toBe(false);
      expect(report.maxDisplacementPx).toBe(25);
      expect(report.warnings.length).toBeGreaterThan(0);
      expect(report.warnings[0]).toContain('Card A');
    });

    it('renders AutoLayoutConstructionPreviewCard with visual inspection status and triggers preview, commit, and cancel callbacks', () => {
      const card: FrameNode = {
        ...createFrameNode(0, 0, 300, 200),
        id: 'ui-card',
        name: 'UI Card',
      };
      const item1: RectNode = {
        ...createRectNode(0),
        id: 'i1',
        parentId: 'ui-card',
        x: 20,
        y: 20,
        width: 100,
        height: 40,
      };
      const item2: RectNode = {
        ...createRectNode(1),
        id: 'i2',
        parentId: 'ui-card',
        x: 20,
        y: 76,
        width: 100,
        height: 40,
      };

      const plan = planAutoLayoutConstruction([card, item1, item2], 'ui-card')!;

      const previewCalls: Array<{ id: string; nested?: boolean }> = [];
      const committedPlans: unknown[] = [];
      let cancelledCount = 0;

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

      const activeVNode = h(AutoLayoutConstructionPreviewCard, {
        containerId: 'ui-card',
        plan,
        allowNestedConstruction: true,
        onPreview: (id, opts) => previewCalls.push({ id, nested: opts?.allowNestedConstruction }),
        onCommit: (p) => committedPlans.push(p),
        onCancel: () => {
          cancelledCount += 1;
        },
      });

      const badge = collectByTestId(activeVNode, 'autolayout-visual-status-badge')[0];
      expect(badge?.props?.children).toBe('ZERO JUMP · PASS');

      const flatBtn = collectByTestId(activeVNode, 'autolayout-depth-flat-btn')[0];
      (flatBtn?.props?.onClick as () => void)();
      expect(previewCalls).toEqual([{ id: 'ui-card', nested: false }]);

      const commitBtn = collectByTestId(activeVNode, 'autolayout-commit-btn')[0];
      (commitBtn?.props?.onClick as () => void)();
      expect(committedPlans).toHaveLength(1);

      const cancelBtn = collectByTestId(activeVNode, 'autolayout-cancel-btn')[0];
      (cancelBtn?.props?.onClick as () => void)();
      expect(cancelledCount).toBe(1);
    });

    it('enforces all 10 P1 Visual Preservation scenarios: size change at fixed position, position shift, container overflow, padding breach, new overlap, overlay/badge shift, container resize, disabled UI commit button on BLOCKED, engine commit rejection on BLOCKED/stale plans, and 1-step Undo/Redo on safe commit', () => {
      const container: FrameNode = {
        ...createFrameNode(100, 100, 320, 220),
        id: 'vp-card',
        name: 'Visual Card',
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 12,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };
      const itemA: RectNode = {
        ...createRectNode(0),
        id: 'vp-a',
        name: 'Header Box',
        parentId: 'vp-card',
        x: 120,
        y: 120,
        width: 280,
        height: 48,
      };
      const itemB: RectNode = {
        ...createRectNode(1),
        id: 'vp-b',
        name: 'Body Box',
        parentId: 'vp-card',
        x: 120,
        y: 180,
        width: 280,
        height: 60,
      };
      const cornerBadge: RectNode = {
        ...createRectNode(2),
        id: 'vp-badge',
        name: 'Status Badge',
        parentId: 'vp-card',
        x: 360,
        y: 112,
        width: 44,
        height: 20,
        layoutChild: { position: 'absolute' },
      };

      // 1. Position stays fixed (dx=0, dy=0) but width/height changes beyond tolerance -> BLOCKED
      const resizedAtSameOrigin: RectNode = {
        ...itemA,
        width: 190, // dw = -90px while x=120, y=120 stays 0px jump!
      };
      const rep1 = inspectAutoLayoutConstruction(
        container,
        [itemA, itemB],
        [container, resizedAtSameOrigin, itemB],
        4,
      );
      expect(rep1.maxDisplacementPx).toBe(0);
      expect(rep1.maxSizeDeltaPx).toBe(90);
      expect(rep1.status).toBe('BLOCKED');
      expect(rep1.passed).toBe(false);
      expect(rep1.blockingReasons.some((r) => r.includes('size changed'))).toBe(true);

      // 2. Size stays fixed (dw=0, dh=0) but position shifts beyond tolerance -> BLOCKED
      const shiftedPos: RectNode = {
        ...itemA,
        x: 138, // dx = +18px
      };
      const rep2 = inspectAutoLayoutConstruction(
        container,
        [itemA],
        [container, shiftedPos],
        4,
      );
      expect(rep2.maxSizeDeltaPx).toBe(0);
      expect(rep2.maxDisplacementPx).toBe(18);
      expect(rep2.status).toBe('BLOCKED');
      expect(rep2.passed).toBe(false);

      // 3. Object exits container bounds -> BLOCKED
      const overflowingNode: RectNode = {
        ...itemA,
        x: 200,
        width: 260, // right edge 460 > container right 420
      };
      const rep3 = inspectAutoLayoutConstruction(
        container,
        [overflowingNode],
        [container, overflowingNode],
        4,
      );
      expect(rep3.noContentOverflow).toBe(false);
      expect(rep3.status).toBe('BLOCKED');
      expect(rep3.passed).toBe(false);

      // 4. Object penetrates container padding (inside container 100..420, but right edge 412 > contentRight 400) -> BLOCKED
      const paddingBreachNode: RectNode = {
        ...itemA,
        x: 120,
        width: 292, // 120 + 292 = 412 > 400 (penetrates 20px right padding by 12px)
      };
      const rep4 = inspectAutoLayoutConstruction(
        container,
        [paddingBreachNode],
        [container, paddingBreachNode],
        4,
      );
      expect(rep4.noPaddingBreach).toBe(false);
      expect(rep4.noContentOverflow).toBe(false);
      expect(rep4.status).toBe('BLOCKED');
      expect(rep4.passed).toBe(false);

      // 5. New unintended overlap appears between previously disjoint in-flow siblings -> BLOCKED
      const collidingB: RectNode = {
        ...itemB,
        y: 140, // collides with itemA (120..168)
      };
      const rep5 = inspectAutoLayoutConstruction(
        container,
        [itemA, itemB],
        [container, itemA, collidingB],
        100, // even with generous displacement tolerance, new overlap MUST block
      );
      expect(rep5.noUnintendedOverlaps).toBe(false);
      expect(rep5.status).toBe('BLOCKED');
      expect(rep5.passed).toBe(false);

      // 6. Badge / overlay shifts position or loses intentional overlap -> BLOCKED
      const shiftedBadge: RectNode = {
        ...cornerBadge,
        x: 310, // shifted 50px left
      };
      const rep6 = inspectAutoLayoutConstruction(
        container,
        [itemA, cornerBadge],
        [container, itemA, shiftedBadge],
        4,
      );
      expect(rep6.outOfFlowStable).toBe(false);
      expect(rep6.status).toBe('BLOCKED');
      expect(rep6.passed).toBe(false);

      // 7. Container changes size unexpectedly -> BLOCKED
      const mutatedContainer: FrameNode = {
        ...container,
        width: 380,
      };
      const rep7 = inspectAutoLayoutConstruction(
        container,
        [itemA],
        [mutatedContainer, itemA],
        4,
      );
      expect(rep7.containerBoundsStable).toBe(false);
      expect(rep7.status).toBe('BLOCKED');
      expect(rep7.passed).toBe(false);

      // 8. UI Commit button is disabled when status === 'BLOCKED', shows BLOCKED badge (never PASS), and Cancel still works
      const safePlan = planAutoLayoutConstruction([container, itemA, itemB, cornerBadge], 'vp-card')!;
      expect(safePlan.visualInspection.status).toBe('PASS');
      expect(safePlan.visualInspection.passed).toBe(true);

      const blockedPlan = {
        ...safePlan,
        previewNodes: [container, resizedAtSameOrigin, itemB, cornerBadge],
        visualInspection: rep1,
      };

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

      const blockedCommits: unknown[] = [];
      let blockedCancelCount = 0;
      const blockedVNode = h(AutoLayoutConstructionPreviewCard, {
        containerId: 'vp-card',
        plan: blockedPlan,
        allowNestedConstruction: true,
        onPreview: () => {},
        onCommit: (p) => blockedCommits.push(p),
        onCancel: () => {
          blockedCancelCount += 1;
        },
      });

      const blockedBadge = collectByTestId(blockedVNode, 'autolayout-visual-status-badge')[0];
      expect(String(blockedBadge?.props?.children)).toContain('BLOCKED');
      expect(String(blockedBadge?.props?.children)).not.toContain('PASS');

      const blockedCommitBtn = collectByTestId(blockedVNode, 'autolayout-commit-btn')[0];
      expect(blockedCommitBtn?.props?.disabled).toBe(true);
      expect(blockedCommitBtn?.props?.['aria-disabled']).toBe(true);
      (blockedCommitBtn?.props?.onClick as () => void)();
      expect(blockedCommits).toHaveLength(0);

      const blockedCancelBtn = collectByTestId(blockedVNode, 'autolayout-cancel-btn')[0];
      (blockedCancelBtn?.props?.onClick as () => void)();
      expect(blockedCancelCount).toBe(1);

      // 9. Direct commit to engine / CommandClient is rejected when BLOCKED (even if visualInspection.passed is spoofed!) or when plan is stale
      const project = createInitialProject();
      const page = getActivePage(project);
      page.document.nodes = [container, itemA, itemB, cornerBadge];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      const rejectedBlocked = client.commitAutoLayoutConstruction(blockedPlan);
      expect(rejectedBlocked.status).toBe('rejected');
      expect(rejectedBlocked.code).toBe('VISUAL_INSPECTION_BLOCKED');
      expect(rejectedBlocked.changed).toBe(false);
      expect(store.getSnapshot().editorState.past.length).toBe(0);

      // Even if a caller tampers with visualInspection to claim PASS while previewNodes contain the 90px size change, engine re-verification blocks it!
      const spoofedPlan = {
        ...blockedPlan,
        visualInspection: {
          ...rep1,
          status: 'PASS' as const,
          passed: true,
        },
      };
      const rejectedSpoofed = client.commitAutoLayoutConstruction(spoofedPlan);
      expect(rejectedSpoofed.status).toBe('rejected');
      expect(rejectedSpoofed.code).toBe('VISUAL_INSPECTION_BLOCKED');
      expect(store.getSnapshot().editorState.past.length).toBe(0);

      // Stale plan check: if a child moves before commit, committing the old plan is rejected with STALE_PLAN
      const mutatedLiveNodes: DesignNode[] = [
        container,
        { ...itemA, x: 140 },
        itemB,
        cornerBadge,
      ];
      const stalePayload = buildAutoLayoutConstructionReplacementPayload(
        mutatedLiveNodes,
        safePlan,
      );
      expect(stalePayload.removeIds).toEqual([]);
      expect(stalePayload.insertNodes).toEqual([]);

      // 10. Safe construction plan commits cleanly via Native CommandClient in 1 atomic Undo/Redo step
      const appliedSafe = client.commitAutoLayoutConstruction(safePlan);
      expect(appliedSafe.status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(1);

      expect(client.undo().status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(0);
      expect(client.redo().status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(1);
    });
  });

  describe('4. Stale Plan Protection (Full Persistent Node, Layout & Design Token Guard)', () => {
    function createStaleProtectionFixture() {
      const project = createInitialProject();
      const page = getActivePage(project);
      const baseTokens = project.designTokens!;
      const primaryColorToken = baseTokens.tokens.find((t) => t.category === 'color')!;
      const secondaryColorToken =
        baseTokens.tokens.find((t) => t.category === 'color' && t.id !== primaryColorToken.id) ??
        primaryColorToken;

      const container: FrameNode = {
        ...createFrameNode(100, 100, 320, 260),
        id: 'stale-card',
        name: 'Stale Guard Card',
        clipContent: false,
        layout: {
          mode: 'none',
          direction: 'column',
          wrap: 'nowrap',
          justifyContent: 'start',
          alignItems: 'start',
          gap: 12,
          padding: { top: 20, right: 20, bottom: 20, left: 20 },
        },
      };

      const boxA: RectNode = {
        ...createRectNode(0),
        id: 'stale-box',
        name: 'Color Box',
        parentId: 'stale-card',
        x: 120,
        y: 120,
        width: 280,
        height: 48,
        rotation: 0,
        tokenBindings: {
          fill: primaryColorToken.id,
        },
      };

      const baseText = createTextNode(0);
      const heading: TextNode = {
        ...baseText,
        id: 'stale-heading',
        name: 'Heading Text',
        parentId: 'stale-card',
        x: 120,
        y: 180,
        width: 220,
        height: 32,
        text: 'Stable Title',
        style: {
          ...baseText.style,
          fontFamily: 'Inter',
          fontSize: 16,
          fontWeight: 500,
          lineHeight: 1.4,
        },
        layoutChild: {
          widthMode: 'fixed',
          heightMode: 'fixed',
          constraints: { horizontal: 'left', vertical: 'top' },
          zIndex: 1,
        },
      };

      const nestedFrame: FrameNode = {
        ...createFrameNode(120, 224, 280, 36),
        id: 'stale-nested',
        name: 'Nested Row',
        parentId: 'stale-card',
        layout: {
          mode: 'flex',
          direction: 'row',
          justifyContent: 'start',
          alignItems: 'center',
          gap: 8,
          padding: { top: 4, right: 4, bottom: 4, left: 4 },
        },
      };

      page.document.nodes = [container, boxA, heading, nestedFrame];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      const liveNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const plan = previewAutoLayoutConstruction(liveNodes, 'stale-card', {
        tokens: store.getSnapshot().editorState.project.designTokens,
      })!;
      expect(plan).not.toBeNull();
      expect(plan.visualInspection.passed).toBe(true);

      return {
        store,
        client,
        plan,
        container,
        boxA,
        heading,
        nestedFrame,
        primaryColorToken,
        secondaryColorToken,
      };
    }

    it('produces deterministic signatures regardless of object key order and explicit undefined properties', () => {
      const containerA: FrameNode = {
        ...createFrameNode(10, 20, 300, 200),
        id: 'det-card',
        style: {
          fill: '#ffffff',
          stroke: '#111111',
          strokeWidth: 1,
          radius: 8,
          opacity: undefined,
        } as FrameNode['style'],
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 12,
          padding: { top: 16, right: 16, bottom: 16, left: 16 },
          alignItems: 'start',
        },
      };
      const containerB: FrameNode = {
        ...createFrameNode(10, 20, 300, 200),
        id: 'det-card',
        style: {
          radius: 8,
          strokeWidth: 1,
          stroke: '#111111',
          fill: '#ffffff',
        },
        layout: {
          alignItems: 'start',
          padding: { left: 16, bottom: 16, right: 16, top: 16 },
          gap: 12,
          direction: 'column',
          mode: 'flex',
        },
      };
      const childA: RectNode = {
        ...createRectNode(0),
        id: 'det-child',
        parentId: 'det-card',
        x: 26,
        y: 36,
        width: 100,
        height: 40,
      };

      const sigA = computeAutoLayoutSourceSignature([containerA, childA], 'det-card');
      const sigB = computeAutoLayoutSourceSignature([containerB, childA], 'det-card');
      expect(sigA).not.toBeNull();
      expect(sigA).toBe(sigB);
    });

    it('rejects Commit with STALE_PLAN when color/style changes after Preview without overwriting document or history', () => {
      const { store, client, plan, boxA } = createStaleProtectionFixture();
      const updatedBox: RectNode = {
        ...boxA,
        style: { ...boxA.style, fill: '#ef4444', stroke: '#991b1b' },
      };
      expect(client.replaceNode(updatedBox, 'Change box fill color').status).toBe('applied');
      const historyBefore = store.getSnapshot().editorState.past.length;
      const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

      const commitRes = client.commitAutoLayoutConstruction(plan);
      expect(commitRes.status).toBe('rejected');
      expect(commitRes.code).toBe('STALE_PLAN');
      expect(commitRes.changed).toBe(false);
      expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      const liveBox = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find((n) => n.id === 'stale-box') as RectNode;
      expect(liveBox.style.fill).toBe('#ef4444');
      expect(liveBox.style.stroke).toBe('#991b1b');
    });

    it('rejects Commit with STALE_PLAN when font/typography changes after Preview without overwriting document or history', () => {
      const { store, client, plan, heading } = createStaleProtectionFixture();
      const updatedHeading: TextNode = {
        ...heading,
        style: {
          ...heading.style,
          fontFamily: 'Playfair Display',
          fontWeight: 700,
          fontSize: 20,
        },
      };
      expect(client.replaceNode(updatedHeading, 'Change heading font').status).toBe('applied');
      const historyBefore = store.getSnapshot().editorState.past.length;
      const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

      const commitRes = client.commitAutoLayoutConstruction(plan);
      expect(commitRes.status).toBe('rejected');
      expect(commitRes.code).toBe('STALE_PLAN');
      expect(commitRes.changed).toBe(false);
      expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      const liveHeading = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find(
          (n) => n.id === 'stale-heading',
        ) as TextNode;
      expect(liveHeading.style.fontFamily).toBe('Playfair Display');
      expect(liveHeading.style.fontWeight).toBe(700);
      expect(liveHeading.style.fontSize).toBe(20);
    });

    it('rejects Commit with STALE_PLAN when rotation changes after Preview without overwriting document or history', () => {
      const { store, client, plan, boxA } = createStaleProtectionFixture();
      const rotatedBox: RectNode = {
        ...boxA,
        rotation: 18,
      };
      expect(client.replaceNode(rotatedBox, 'Rotate box').status).toBe('applied');
      const historyBefore = store.getSnapshot().editorState.past.length;
      const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

      const commitRes = client.commitAutoLayoutConstruction(plan);
      expect(commitRes.status).toBe('rejected');
      expect(commitRes.code).toBe('STALE_PLAN');
      expect(commitRes.changed).toBe(false);
      expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      const liveBox = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find((n) => n.id === 'stale-box') as RectNode;
      expect(liveBox.rotation).toBe(18);
    });

    it('rejects Commit with STALE_PLAN when node tokenBindings or bound Design Token values / active theme change after Preview', () => {
      // Subcase A: Node tokenBindings changed after Preview
      {
        const { store, client, plan, boxA, secondaryColorToken } = createStaleProtectionFixture();
        const reboundBox: RectNode = {
          ...boxA,
          tokenBindings: {
            ...boxA.tokenBindings,
            stroke: secondaryColorToken.id,
          },
        };
        expect(client.replaceNode(reboundBox, 'Bind stroke token').status).toBe('applied');
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }

      // Subcase B: Bound Design Token value mutated via updateDesignTokens (node untouched)
      {
        const { store, client, plan, primaryColorToken } = createStaleProtectionFixture();
        const currentTokens = store.getSnapshot().editorState.project.designTokens!;
        const mutatedTokens = {
          ...currentTokens,
          tokens: currentTokens.tokens.map((token) =>
            token.id === primaryColorToken.id
              ? {
                  ...token,
                  value: { kind: 'literal' as const, value: '#10b981' },
                }
              : token,
          ),
        };
        expect(client.updateDesignTokens(mutatedTokens, undefined, 'Update primary color token').status).toBe(
          'applied',
        );
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }

      // Subcase C: Active theme switched in Design Tokens (node untouched)
      {
        const { store, client, plan } = createStaleProtectionFixture();
        const currentTokens = store.getSnapshot().editorState.project.designTokens!;
        const alternateTheme = currentTokens.themes.find(
          (theme) => theme.id !== currentTokens.activeThemeId,
        );
        const nextThemeId = alternateTheme ? alternateTheme.id : 'theme-alt';
        const themedTokens = {
          ...currentTokens,
          activeThemeId: nextThemeId,
          themes: alternateTheme
            ? currentTokens.themes
            : [...currentTokens.themes, { id: nextThemeId, name: 'Alt Theme' }],
        };
        expect(client.updateDesignTokens(themedTokens, undefined, 'Switch active theme').status).toBe(
          'applied',
        );
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }
    });

    it('rejects Commit with STALE_PLAN when layout properties or metadata change after Preview without overwriting document or history', () => {
      // Subcase A: Container layout property not covered by geometry-only signatures (alignItems / justifyContent)
      {
        const { store, client, plan, container } = createStaleProtectionFixture();
        const updatedContainer: FrameNode = {
          ...container,
          layout: {
            ...container.layout!,
            alignItems: 'center',
            justifyContent: 'space-between',
          },
        };
        expect(client.replaceNode(updatedContainer, 'Update container alignment').status).toBe(
          'applied',
        );
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }

      // Subcase B: Child layoutChild constraints & zIndex changed after Preview
      {
        const { store, client, plan, heading } = createStaleProtectionFixture();
        const updatedHeading: TextNode = {
          ...heading,
          layoutChild: {
            ...heading.layoutChild,
            constraints: { horizontal: 'right', vertical: 'bottom' },
            zIndex: 9,
          },
        };
        expect(client.replaceNode(updatedHeading, 'Update child constraints').status).toBe('applied');
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }

      // Subcase C: Direct child nested Frame layout changed after Preview
      {
        const { store, client, plan, nestedFrame } = createStaleProtectionFixture();
        const updatedNested: FrameNode = {
          ...nestedFrame,
          layout: {
            ...nestedFrame.layout!,
            gap: 24,
            justifyContent: 'end',
          },
        };
        expect(client.replaceNode(updatedNested, 'Update nested child layout').status).toBe('applied');
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }

      // Subcase D: Metadata (name / clipContent) changed after Preview
      {
        const { store, client, plan, container } = createStaleProtectionFixture();
        const renamedContainer: FrameNode = {
          ...container,
          name: 'Renamed Card',
          clipContent: true,
        };
        expect(client.replaceNode(renamedContainer, 'Rename container').status).toBe('applied');
        const historyBefore = store.getSnapshot().editorState.past.length;
        const nodesBefore = store.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(nodesBefore);
      }
    });

    it('rejects plans with missing, empty, or malformed sourceSignature with STALE_PLAN instead of falling back to weak validation', () => {
      const { store, client, plan } = createStaleProtectionFixture();
      const liveNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const liveTokens = store.getSnapshot().editorState.project.designTokens;

      const invalidPlans = [
        { ...plan, sourceSignature: undefined },
        { ...plan, sourceSignature: '' },
        { ...plan, sourceSignature: 'stale-card|100|100|320|260::legacy-format' },
      ];

      for (const badPlan of invalidPlans) {
        const directValidation = validateAutoLayoutConstructionCommit(liveNodes, badPlan, {
          tokens: liveTokens,
        });
        expect(directValidation.ok).toBe(false);
        if (!directValidation.ok) {
          expect(directValidation.code).toBe('STALE_PLAN');
        }

        const payload = buildAutoLayoutConstructionReplacementPayload(liveNodes, badPlan, {
          tokens: liveTokens,
        });
        expect(payload.removeIds).toEqual([]);
        expect(payload.insertNodes).toEqual([]);

        const commitRes = client.commitAutoLayoutConstruction(badPlan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(store.getSnapshot().editorState.past.length).toBe(0);
      }
    });

    it('commits cleanly in 1 atomic Undo/Redo step when neither nodes nor bound Design Tokens changed after Preview', () => {
      const { store, client, plan } = createStaleProtectionFixture();

      const commitRes = client.commitAutoLayoutConstruction(plan);
      expect(commitRes.status).toBe('applied');
      expect(commitRes.changed).toBe(true);
      expect(store.getSnapshot().editorState.past.length).toBe(1);
      const committedContainer = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find((n) => n.id === 'stale-card');
      expect(committedContainer?.layout?.mode).toBe('flex');

      expect(client.undo().status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(0);
      const undoneContainer = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.find((n) => n.id === 'stale-card');
      expect(undoneContainer?.layout?.mode).toBe('none');
      expect(client.redo().status).toBe('applied');
      expect(store.getSnapshot().editorState.past.length).toBe(1);
    });

    it('uses consistent fallback Design Tokens on legacy projects without project.designTokens (allows unchanged Commit, rejects post-Preview token changes with STALE_PLAN)', () => {
      function createLegacyTokenBoundFixture() {
        const project = createInitialProject();
        delete project.designTokens;
        expect(project.designTokens).toBeUndefined();

        const fallbackTokens = getProjectDesignTokens(project);
        const primaryColorToken = fallbackTokens.tokens.find((t) => t.category === 'color')!;
        const secondaryColorToken =
          fallbackTokens.tokens.find(
            (t) => t.category === 'color' && t.id !== primaryColorToken.id,
          ) ?? primaryColorToken;

        const container: FrameNode = {
          ...createFrameNode(80, 80, 320, 180),
          id: 'legacy-card',
          name: 'Legacy Card',
          layout: {
            mode: 'none',
            direction: 'column',
            wrap: 'nowrap',
            justifyContent: 'start',
            alignItems: 'start',
            gap: 12,
            padding: { top: 20, right: 20, bottom: 20, left: 20 },
          },
        };
        const tokenBoundChild: RectNode = {
          ...createRectNode(0),
          id: 'legacy-token-box',
          name: 'Token Box',
          parentId: 'legacy-card',
          x: 100,
          y: 100,
          width: 280,
          height: 48,
          tokenBindings: {
            fill: primaryColorToken.id,
          },
        };
        const sibling: RectNode = {
          ...createRectNode(1),
          id: 'legacy-sibling',
          name: 'Sibling Box',
          parentId: 'legacy-card',
          x: 100,
          y: 160,
          width: 280,
          height: 48,
        };

        const page = getActivePage(project);
        page.document.nodes = [container, tokenBoundChild, sibling];

        // Lightweight legacy store snapshot mirroring a pre-token-collection project
        // that carries node tokenBindings while project.designTokens is undefined.
        let currentState = createEditorState(project);
        let revision = 0;
        const legacyStore: CanonicalEditorStore = {
          workspace: 'main',
          getSnapshot: () => ({ editorState: currentState, projectRevision: revision }),
          subscribe: () => () => {},
          subscribeChanges: () => () => {},
          commitEditorTransition: () => ({
            status: 'committed',
            snapshot: { editorState: currentState, projectRevision: revision },
          }),
          dispatchLegacyAction: () => ({
            status: 'committed',
            snapshot: { editorState: currentState, projectRevision: revision },
          }),
          withMutationLock: async (op) => op({}),
        };

        const client = createMainCanvasCommandClient(legacyStore);
        const replaceSpy = vi.fn(
          (
            removeIds: readonly string[],
            insertNodes: readonly DesignNode[],
          ) => {
            const removeSet = new Set(removeIds);
            const activePage = getActivePage(currentState.project);
            const remaining = activePage.document.nodes.filter((n) => !removeSet.has(n.id));
            const nextNodes = [...remaining, ...insertNodes];
            const nextProject = {
              ...currentState.project,
              pages: currentState.project.pages.map((p) =>
                p.id === activePage.id
                  ? { ...p, document: { ...p.document, nodes: nextNodes } }
                  : p,
              ),
            };
            currentState = {
              ...currentState,
              past: [...currentState.past, computeProjectDelta(currentState.project, nextProject)],
              project: nextProject,
            };
            revision += 1;
            return {
              protocolVersion: 1 as const,
              commandId: 'legacy-replace',
              status: 'applied' as const,
              code: 'APPLIED',
              message: 'Applied legacy replacement.',
              projectId: currentState.project.metadata.id,
              projectRevisionBefore: revision - 1,
              projectRevisionAfter: revision,
              changed: true,
              affectedDocuments: [],
              affectedNodes: [],
              warnings: [],
            };
          },
        );
        client.replaceNodes = replaceSpy;

        const liveProject = legacyStore.getSnapshot().editorState.project;
        expect(liveProject.designTokens).toBeUndefined();
        const liveNodes = liveProject.pages[0].document.nodes;

        // Mirrors useDesignSystemActions Preview token resolution via getProjectDesignTokens(project)
        const plan = previewAutoLayoutConstruction(liveNodes, 'legacy-card', {
          tokens: getProjectDesignTokens(liveProject),
        })!;
        expect(plan).not.toBeNull();
        expect(plan.visualInspection.passed).toBe(true);

        return {
          legacyStore,
          client,
          replaceSpy,
          plan,
          tokenBoundChild,
          fallbackTokens,
          primaryColorToken,
          secondaryColorToken,
          setProject(nextProject: typeof currentState.project) {
            currentState = {
              ...currentState,
              past: [...currentState.past, computeProjectDelta(currentState.project, nextProject)],
              project: nextProject,
            };
            revision += 1;
          },
        };
      }

      // 1. Legacy project without project.designTokens (with token-bound node) commits cleanly when unchanged
      {
        const { legacyStore, client, replaceSpy, plan } = createLegacyTokenBoundFixture();
        const liveProject = legacyStore.getSnapshot().editorState.project;
        const liveNodes = liveProject.pages[0].document.nodes;

        // Passing undefined tokens still fails closed with STALE_PLAN (protection intact)
        const undefinedTokensValidation = validateAutoLayoutConstructionCommit(liveNodes, plan, {
          tokens: undefined,
        });
        expect(undefinedTokensValidation.ok).toBe(false);
        if (!undefinedTokensValidation.ok) {
          expect(undefinedTokensValidation.code).toBe('STALE_PLAN');
        }

        // MainCanvasCommandClient uses getProjectDesignTokens(project) -> matches Preview & commits
        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('applied');
        expect(commitRes.changed).toBe(true);
        expect(replaceSpy).toHaveBeenCalledTimes(1);
        expect(legacyStore.getSnapshot().editorState.past.length).toBe(1);
        const committedContainer = legacyStore
          .getSnapshot()
          .editorState.project.pages[0].document.nodes.find((n) => n.id === 'legacy-card');
        expect(committedContainer?.layout?.mode).toBe('flex');
      }

      // 2. Legacy project rejects Commit with STALE_PLAN if bound Design Token value changes after Preview
      {
        const { legacyStore, client, replaceSpy, plan, fallbackTokens, primaryColorToken, setProject } =
          createLegacyTokenBoundFixture();
        const mutatedTokens = {
          ...fallbackTokens,
          tokens: fallbackTokens.tokens.map((token) =>
            token.id === primaryColorToken.id
              ? {
                  ...token,
                  value: { kind: 'literal' as const, value: '#f97316' },
                }
              : token,
          ),
        };
        setProject({
          ...legacyStore.getSnapshot().editorState.project,
          designTokens: mutatedTokens,
        });
        const historyBefore = legacyStore.getSnapshot().editorState.past.length;
        const nodesBefore = legacyStore.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(replaceSpy).not.toHaveBeenCalled();
        expect(legacyStore.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(legacyStore.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(
          nodesBefore,
        );
      }

      // 3. Legacy project rejects Commit with STALE_PLAN if node tokenBindings change after Preview
      {
        const {
          legacyStore,
          client,
          replaceSpy,
          plan,
          tokenBoundChild,
          secondaryColorToken,
          setProject,
        } = createLegacyTokenBoundFixture();
        const currentProject = legacyStore.getSnapshot().editorState.project;
        const activePage = getActivePage(currentProject);
        const reboundChild: RectNode = {
          ...tokenBoundChild,
          tokenBindings: {
            fill: secondaryColorToken.id,
          },
        };
        setProject({
          ...currentProject,
          pages: currentProject.pages.map((p) =>
            p.id === activePage.id
              ? {
                  ...p,
                  document: {
                    ...p.document,
                    nodes: p.document.nodes.map((n) =>
                      n.id === reboundChild.id ? reboundChild : n,
                    ),
                  },
                }
              : p,
          ),
        });
        const historyBefore = legacyStore.getSnapshot().editorState.past.length;
        const nodesBefore = legacyStore.getSnapshot().editorState.project.pages[0].document.nodes;

        const commitRes = client.commitAutoLayoutConstruction(plan);
        expect(commitRes.status).toBe('rejected');
        expect(commitRes.code).toBe('STALE_PLAN');
        expect(commitRes.changed).toBe(false);
        expect(replaceSpy).not.toHaveBeenCalled();
        expect(legacyStore.getSnapshot().editorState.past.length).toBe(historyBefore);
        expect(legacyStore.getSnapshot().editorState.project.pages[0].document.nodes).toEqual(
          nodesBefore,
        );
      }

      // 4. Real CanonicalEditorStore with legacy project (project.designTokens === undefined) commits cleanly end-to-end
      {
        const legacyUnboundProject = createInitialProject();
        delete legacyUnboundProject.designTokens;
        const container: FrameNode = {
          ...createFrameNode(60, 60, 300, 160),
          id: 'legacy-real-card',
          name: 'Legacy Real Card',
        };
        const childA: RectNode = {
          ...createRectNode(0),
          id: 'legacy-real-a',
          parentId: 'legacy-real-card',
          x: 80,
          y: 80,
          width: 260,
          height: 44,
        };
        const childB: RectNode = {
          ...createRectNode(1),
          id: 'legacy-real-b',
          parentId: 'legacy-real-card',
          x: 80,
          y: 136,
          width: 260,
          height: 44,
        };
        getActivePage(legacyUnboundProject).document.nodes = [container, childA, childB];

        const realStore = createCanonicalEditorStore(createEditorState(legacyUnboundProject));
        const realClient = createMainCanvasCommandClient(realStore);
        const liveProject = realStore.getSnapshot().editorState.project;
        expect(liveProject.designTokens).toBeUndefined();

        const plan = previewAutoLayoutConstruction(
          liveProject.pages[0].document.nodes,
          'legacy-real-card',
          { tokens: getProjectDesignTokens(liveProject) },
        )!;
        const res = realClient.commitAutoLayoutConstruction(plan);
        expect(res.status).toBe('applied');
        expect(res.changed).toBe(true);
        expect(realStore.getSnapshot().editorState.past.length).toBe(1);
      }
    });
  });

  it('auto-structures a compact text + underline + arrow button without treating the underline as a Stack item', () => {
    const frame: FrameNode = {
      ...createFrameNode(24, 24, 176, 49),
      id: 'button-frame',
      name: 'Button',
      clipContent: true,
      layout: {
        mode: 'none',
        direction: 'column',
        wrap: 'nowrap',
        gap: 12,
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
        justifyContent: 'start',
        alignItems: 'start',
      },
    };
    const baseText = createTextNode(0);
    const label: TextNode = {
      ...baseText,
      id: 'button-label',
      name: 'Text',
      x: 34.05,
      y: 17,
      width: 120,
      height: 56,
      text: 'Shop Now',
      style: {
        ...baseText.style,
        fontFamily: 'Inter, system-ui, sans-serif',
        fontSize: 25,
        fontWeight: 300,
        lineHeight: 1.25,
        letterSpacing: -0.5,
        textAlign: 'center',
        verticalAlign: 'middle',
      },
    };
    const underline: PathNode = {
      ...createLineNode(32, 62.77, 156.10139465332031, 63.06, {
        stroke: '#000000',
        strokeWidth: 1,
      }),
      id: 'button-underline',
      name: 'Line',
      width: 124.10139465332031,
      height: 1,
    };
    const arrow: PathNode = {
      ...createLineNode(170.22, 44.5, 192.93572875976562, 44.5, {
        arrowEnd: true,
        stroke: '#000000',
        strokeWidth: 1,
      }),
      id: 'button-arrow',
      name: 'Arrow',
    };

    const roles = classifyChildrenFlowRoles(frame, [label, underline, arrow]);
    expect(roles.get(underline.id)).toMatchObject({
      isOutOfFlow: true,
      role: 'floating-decoration',
    });
    const inferred = inferSpatialLayoutTree([label, arrow], {
      tolerancePx: 4,
      parentContentBounds: {
        x: label.x,
        y: label.y,
        width: arrow.x + arrow.width - label.x,
        height: Math.max(label.y + label.height, arrow.y + arrow.height) - label.y,
      },
    });
    expect(inferred.kind).toBe('flex');

    const result = planLayerMoveTransaction(
      [frame, label, underline, arrow],
      [label.id, underline.id, arrow.id],
      frame.id,
      'inside',
    );

    expect(result.moved).toBe(true);
    expect(result.blocked).not.toBe(true);
    const nextById = new Map(result.nextNodes.map((node) => [node.id, node]));
    const convertedFrame = nextById.get(frame.id) as FrameNode;
    const convertedLabel = nextById.get(label.id) as TextNode;
    const convertedUnderline = nextById.get(underline.id) as PathNode;
    const convertedArrow = nextById.get(arrow.id) as PathNode;

    expect(convertedFrame.layout?.mode).toBe('flex');
    expect(convertedFrame.layout?.direction).toBe('row');
    expect(convertedFrame.layout?.gap).toBeCloseTo(16, 0);
    expect(convertedFrame.layout?.padding?.top).toBe(0);
    expect(convertedFrame.layout?.padding?.bottom).toBe(0);
    expect(convertedFrame.layout?.padding?.right).toBeGreaterThanOrEqual(0);
    expect(convertedFrame.layout?.padding?.left).toBeGreaterThanOrEqual(0);

    expect(convertedLabel.parentId).toBe(frame.id);
    expect(convertedLabel.width).toBeCloseTo(label.width, 2);
    expect(convertedLabel.height).toBeLessThan(label.height);
    expect(convertedLabel.layoutChild?.widthMode).toBe('fixed');
    expect(convertedLabel.layoutChild?.heightMode).toBe('hug');
    expect(convertedArrow.parentId).toBe(frame.id);
    expect(convertedUnderline.parentId).toBe(frame.id);
    expect(convertedUnderline.layoutChild?.position).toBe('absolute');

    // Once the inferred Frame is truly a Stack, the actual Canvas handle geometry
    // must expose one horizontal gap and all four padding edges; the absolute
    // underline must not create a second gap slot.
    const handles = computeAutoLayoutHandles(convertedFrame, result.nextNodes, 1);
    expect(handles).not.toBeNull();
    expect(handles!.paddingHandles.map((handle) => handle.edge)).toEqual([
      'top', 'bottom', 'left', 'right',
    ]);
    expect(handles!.gapHandles).toHaveLength(1);
    expect(handles!.gapHandles[0].axis).toBe('horizontal');

    // The text layout box can extend outside the clipped Frame; visible glyphs must fit.
    const glyphBounds = computeTextVisualBoundsForTest(convertedLabel);
    expect(glyphBounds.x).toBeGreaterThanOrEqual(convertedFrame.x - 1);
    expect(glyphBounds.y).toBeGreaterThanOrEqual(convertedFrame.y - 1);
    expect(glyphBounds.x + glyphBounds.width).toBeLessThanOrEqual(
      convertedFrame.x + convertedFrame.width + 1,
    );
    expect(glyphBounds.y + glyphBounds.height).toBeLessThanOrEqual(
      convertedFrame.y + convertedFrame.height + 1,
    );
    const underlineGap = convertedUnderline.y - (glyphBounds.y + glyphBounds.height);
    expect(underlineGap).toBeGreaterThanOrEqual(-1);
    expect(underlineGap).toBeLessThanOrEqual(6);

    // A user-authored fixed text box must not use the compact-default glyph exception,
    // even when its dimensions happen to match a factory preset.
    const explicitlyFixedLabel: TextNode = {
      ...label,
      id: 'button-fixed-label',
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };
    const incorrectlyShrunkFixedLabel: TextNode = {
      ...explicitlyFixedLabel,
      height: Math.max(1, explicitlyFixedLabel.height - 24),
      layoutChild: { widthMode: 'fixed', heightMode: 'hug' },
    };
    const fixedTextInspection = inspectAutoLayoutConstruction(
      frame,
      [explicitlyFixedLabel],
      [frame, incorrectlyShrunkFixedLabel],
      4,
      { allowTextGlyphBoundsForClippedContainer: true },
    );
    expect(fixedTextInspection.passed).toBe(false);
    expect(fixedTextInspection.blockingReasons.some((reason) => reason.includes('size changed'))).toBe(true);

    // Recovery path for an older .flop file where the children are already parented
    // to a Freeform Frame but the earlier conversion did not complete.
    const alreadyParentedNodes: DesignNode[] = [
      frame,
      { ...label, parentId: frame.id },
      { ...underline, parentId: frame.id },
      { ...arrow, parentId: frame.id },
    ];
    const retry = planLayerMoveTransaction(
      alreadyParentedNodes,
      [label.id, underline.id, arrow.id],
      frame.id,
      'inside',
    );
    expect(retry.moved).toBe(true);
    const retriedFrame = retry.nextNodes.find((node) => node.id === frame.id) as FrameNode;
    expect(retriedFrame.layout?.mode).toBe('flex');
    expect(retry.replacementPayload?.selectIds).toEqual([frame.id]);
    const retryHandles = computeAutoLayoutHandles(retriedFrame, retry.nextNodes, 1);
    expect(retryHandles?.paddingHandles).toHaveLength(4);
    expect(retryHandles?.gapHandles).toHaveLength(1);
  });

});