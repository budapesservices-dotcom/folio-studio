import { describe, expect, it, vi } from 'vitest';
import {
  createEllipseNode,
  createEmptyDocument,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { createDefaultDesignTokens, getProjectDesignTokens } from '../src/core/document/tokens';
import { requireValidProject } from '../src/core/document/validation';
import type {
  ComponentInstanceNode,
  DesignNode,
  DesignTokenCollection,
  EllipseNode,
  FrameNode,
  GroupNode,
  ImageNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import {
  createComponentCanvasCommandClient,
  createMainCanvasCommandClient,
} from '../src/app/mainCanvasCommandClient';
import { buildGlobalToolbarMenuActions } from '../src/app/workspace/globalMenuActions';
import {
  applyAutoLayoutToNodes,
  computeAutoLayoutNodes,
  computeSelectionSourceSignature,
  inferSpatialLayoutTree,
  inspectAutoLayoutConstruction,
  planAutoLayoutConstruction,
  planStructuredLayoutFromSelection,
  shouldPromoteChildToFillWidth,
  validateStructuredSelectionCommit,
  type InferredFlexGroup,
} from '../src/engines/layout';

function assertGlobalGeometryPreserved(
  beforeNodes: readonly DesignNode[],
  afterNodes: readonly DesignNode[],
  nodeIds: readonly string[],
  tolerancePx = 1,
): void {
  const beforeById = new Map(beforeNodes.map((n) => [n.id, n]));
  const afterById = new Map(afterNodes.map((n) => [n.id, n]));

  for (const id of nodeIds) {
    const before = beforeById.get(id);
    const after = afterById.get(id);
    expect(after, `node ${id} must exist after conversion`).toBeDefined();
    expect(before, `node ${id} must exist before conversion`).toBeDefined();
    if (!before || !after) continue;

    expect(Math.abs(after.x - before.x), `${id}.x`).toBeLessThanOrEqual(tolerancePx);
    expect(Math.abs(after.y - before.y), `${id}.y`).toBeLessThanOrEqual(tolerancePx);
    expect(Math.abs(after.width - before.width), `${id}.width`).toBeLessThanOrEqual(tolerancePx);
    expect(Math.abs(after.height - before.height), `${id}.height`).toBeLessThanOrEqual(tolerancePx);
    expect(after.rotation, `${id}.rotation`).toBe(before.rotation);
    expect(after.opacity, `${id}.opacity`).toBe(before.opacity);
  }
}

function assertValidHierarchy(nodes: readonly DesignNode[]): void {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const indexById = new Map(nodes.map((n, i) => [n.id, i]));
  for (const node of nodes) {
    if (node.parentId) {
      expect(byId.has(node.parentId), `orphan parentId ${node.parentId} on ${node.id}`).toBe(true);
      expect(node.parentId).not.toBe(node.id);
      // Parent appears before child in canonical paint order
      expect(indexById.get(node.parentId)!).toBeLessThan(indexById.get(node.id)!);
    }
  }
}

describe('Freeform-to-Structured Layout Engine V1 — End-to-End Foundation', () => {
  it('1/7/8/9/17: infers Horizontal Flex (Icon + Text, row of buttons, and gap-clustered Navbar with space-between) with 0px global geometry jump', () => {
    const baseText = createTextNode(0);

    // 1A. Icon + Text row (different heights, vertically centered)
    const icon: RectNode = {
      ...createRectNode(0),
      id: 'h-icon',
      name: 'Icon',
      x: 100,
      y: 108,
      width: 24,
      height: 24,
    };
    const label: TextNode = {
      ...baseText,
      id: 'h-label',
      name: 'Label',
      x: 136, // gap = 12
      y: 100, // height 40 => centerY = 120 === icon centerY (108 + 12 = 120)
      width: 140,
      height: 40,
      text: 'Dashboard',
      style: { ...baseText.style, fontSize: 16 },
    };

    const inferredIconText = inferSpatialLayoutTree([icon, label]);
    expect(inferredIconText.kind).toBe('flex');
    if (inferredIconText.kind === 'flex') {
      expect(inferredIconText.direction).toBe('row');
      expect(inferredIconText.gap).toBe(12);
      expect(inferredIconText.alignItems).toBe('center');
    }

    // 1B. Navbar with gap clustering: Logo on left + 2 nav links clustered on right
    const navbarFrame: FrameNode = {
      ...createFrameNode(40, 40, 640, 80),
      id: 'navbar',
      name: 'Navbar',
    };
    const logo: RectNode = {
      ...createRectNode(0),
      id: 'nav-logo',
      parentId: 'navbar',
      x: 64, // left pad = 24
      y: 62, // height 36 => centerY = 80
      width: 96,
      height: 36,
    };
    const link1: RectNode = {
      ...createRectNode(1),
      id: 'nav-link-1',
      parentId: 'navbar',
      x: 472, // gap from logo = 312
      y: 66, // height 28 => centerY = 80
      width: 64,
      height: 28,
    };
    const link2: RectNode = {
      ...createRectNode(2),
      id: 'nav-link-2',
      parentId: 'navbar',
      x: 552, // gap from link1 = 16; right = 616 (right pad = 680 - 616 = 64 -> asymmetric!)
      y: 66,
      width: 64,
      height: 28,
    };

    const navNodes: DesignNode[] = [navbarFrame, logo, link1, link2];
    const navPlan = planAutoLayoutConstruction(navNodes, 'navbar')!;
    expect(navPlan.rootMode).toBe('flex');
    expect(navPlan.rootDirection).toBe('row');
    expect(navPlan.isMultiLevel).toBe(true);
    expect(navPlan.synthesizedFrames.length).toBe(1); // Only wraps [link1, link2], NOT logo!
    expect(navPlan.rootPadding).toEqual({ top: 22, right: 64, bottom: 22, left: 24 });
    expect(navPlan.visualInspection.passed).toBe(true);
    expect(navPlan.visualInspection.maxDisplacementPx).toBe(0);
    assertGlobalGeometryPreserved(navNodes, navPlan.previewNodes, ['nav-logo', 'nav-link-1', 'nav-link-2'], 0.5);
  });

  it('2/7/8/9/10/11/12: infers Vertical Flex (Heading + Paragraph + CTA with alignSelf, full-width Fill promotion, and preserved min/max constraints)', () => {
    const baseText = createTextNode(0);
    const card: FrameNode = {
      ...createFrameNode(60, 60, 360, 320),
      id: 'v-card',
      name: 'Feature Card',
    };
    const heading: TextNode = {
      ...baseText,
      id: 'v-heading',
      parentId: 'v-card',
      x: 84, // left pad 24
      y: 80, // top pad 20
      width: 240,
      height: 32,
      text: 'Structured Design',
      style: { ...baseText.style, fontSize: 22, fontWeight: 700 },
    };
    const fullDivider: RectNode = {
      ...createRectNode(0),
      id: 'v-bar',
      parentId: 'v-card',
      x: 84,
      y: 128, // gap 16
      width: 300, // spans full inner width [84..384] -> right pad = 420 - 384 = 36 (asymmetric!)
      height: 80,
    };
    const rightCta: RectNode = {
      ...createRectNode(1),
      id: 'v-cta',
      parentId: 'v-card',
      x: 264, // right-aligned to 384 (264 + 120 = 384) -> alignSelf: 'end'
      y: 224, // gap 16
      width: 120,
      height: 44,
      layoutChild: { minWidth: 100, maxWidth: 180 },
    };

    const initial: DesignNode[] = [card, heading, fullDivider, rightCta];
    const plan = planAutoLayoutConstruction(initial, 'v-card')!;
    expect(plan.rootMode).toBe('flex');
    expect(plan.rootDirection).toBe('column');
    expect(plan.rootGap).toBe(16);
    expect(plan.rootPadding).toEqual({ top: 20, right: 36, bottom: 112, left: 24 });
    expect(plan.synthesizedFrames.length).toBe(0); // zero unnecessary wrappers
    expect(plan.visualInspection.passed).toBe(true);
    expect(plan.visualInspection.maxDisplacementPx).toBe(0);

    const solvedBar = plan.previewNodes.find((n) => n.id === 'v-bar')!;
    const solvedCta = plan.previewNodes.find((n) => n.id === 'v-cta')!;
    expect(solvedBar.layoutChild?.widthMode).toBe('fill'); // provably full-width bar promoted to fill
    expect(solvedCta.layoutChild?.alignSelf).toBe('end');
    expect(solvedCta.layoutChild?.minWidth).toBe(100);
    expect(solvedCta.layoutChild?.maxWidth).toBe(180);
    assertGlobalGeometryPreserved(initial, plan.previewNodes, ['v-heading', 'v-bar', 'v-cta'], 0.5);

    // Responsive verification: widening the structured container grows Fill bar while Fixed CTA stays right-aligned at 120px!
    const widened = plan.previewNodes.map((n) => (n.id === 'v-card' ? { ...n, width: 460 } : n));
    const reSolved = computeAutoLayoutNodes(widened);
    expect(reSolved.find((n) => n.id === 'v-bar')!.width).toBe(400); // 460 - 24 - 36
    const reCta = reSolved.find((n) => n.id === 'v-cta')!;
    expect(reCta.width).toBe(120);
    expect(reCta.x + reCta.width).toBe(60 + 460 - 36);
  });

  it('3/17/18: infers 3-level Recursive Nested Flex Hero Section (Row -> Left Column [Title, Line1, Line2, Buttons Row] + Right Illustration) with 0px jump, atomic commit, Undo/Redo, and .flop round-trip', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    const baseText = createTextNode(0);

    const hero: FrameNode = {
      ...createFrameNode(40, 40, 760, 320),
      id: 'hero-section',
      name: 'Hero Section',
    };
    const title: TextNode = {
      ...baseText,
      id: 'hero-title',
      parentId: 'hero-section',
      x: 80,
      y: 80,
      width: 340,
      height: 44,
      text: 'Design freely, ship cleanly',
      style: { ...baseText.style, fontSize: 28, fontWeight: 700, letterSpacing: -1.5, lineHeight: 1.12 },
    };
    const sub1: TextNode = {
      ...baseText,
      id: 'hero-sub-1',
      parentId: 'hero-section',
      x: 80,
      y: 140, // gap 16
      width: 320,
      height: 24,
      text: 'Draw visually on the infinite canvas.',
      style: { ...baseText.style, fontSize: 15 },
    };
    const sub2: TextNode = {
      ...baseText,
      id: 'hero-sub-2',
      parentId: 'hero-section',
      x: 80,
      y: 180, // gap 16
      width: 300,
      height: 24,
      text: 'FOLIO builds responsive Flex automatically.',
      style: { ...baseText.style, fontSize: 15 },
    };
    const primaryBtn: RectNode = {
      ...createRectNode(0),
      id: 'hero-btn-primary',
      parentId: 'hero-section',
      x: 80,
      y: 220, // gap 16
      width: 140,
      height: 44,
    };
    const secondaryBtn: RectNode = {
      ...createRectNode(1),
      id: 'hero-btn-secondary',
      parentId: 'hero-section',
      x: 236, // gap 16 beside primaryBtn
      y: 220,
      width: 120,
      height: 44,
    };
    const illustration: RectNode = {
      ...createRectNode(2),
      id: 'hero-illustration',
      parentId: 'hero-section',
      x: 480, // gap 60 from left column (80+340=420)
      y: 80,
      width: 280,
      height: 240,
    };

    const initialNodes: DesignNode[] = [
      hero,
      title,
      sub1,
      sub2,
      primaryBtn,
      secondaryBtn,
      illustration,
    ];
    page.document.nodes = initialNodes;

    const plan = planAutoLayoutConstruction(initialNodes, 'hero-section')!;
    expect(plan.rootMode).toBe('flex');
    expect(plan.rootDirection).toBe('row');
    expect(plan.isMultiLevel).toBe(true);
    // Synthesizes EXACTLY 2 wrappers: Left Column + Buttons Row (no wrapper around single illustration or single text lines!)
    expect(plan.synthesizedFrames.length).toBe(2);
    expect(plan.visualInspection.passed).toBe(true);
    expect(plan.visualInspection.maxDisplacementPx).toBe(0);

    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);
    const commitRes = client.commitAutoLayoutConstruction(plan);
    expect(commitRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.past.length).toBe(1);

    const committedNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(committedNodes);
    assertGlobalGeometryPreserved(
      initialNodes,
      committedNodes,
      ['hero-title', 'hero-sub-1', 'hero-sub-2', 'hero-btn-primary', 'hero-btn-secondary', 'hero-illustration'],
      0.5,
    );

    // Verify 3-level parent-child tree: Hero (Row) -> Left Column (Col) -> Buttons Row (Row) -> Btn1 & Btn2
    const leftCol = committedNodes.find((n) => n.id === plan.synthesizedFrames[0].id) as FrameNode;
    const btnRow = committedNodes.find((n) => n.id === plan.synthesizedFrames[1].id) as FrameNode;
    expect(leftCol.parentId).toBe('hero-section');
    expect(leftCol.layout?.direction).toBe('column');
    expect(btnRow.parentId).toBe(leftCol.id);
    expect(btnRow.layout?.direction).toBe('row');
    expect(committedNodes.find((n) => n.id === 'hero-btn-primary')!.parentId).toBe(btnRow.id);
    expect(committedNodes.find((n) => n.id === 'hero-btn-secondary')!.parentId).toBe(btnRow.id);
    expect(committedNodes.find((n) => n.id === 'hero-illustration')!.parentId).toBe('hero-section');

    // .flop serialization & schema validation round-trip
    const serializedFlop = JSON.stringify(store.getSnapshot().editorState.project);
    const reloadedProject = requireValidProject(JSON.parse(serializedFlop));
    expect(reloadedProject.pages[0].document.nodes.length).toBe(committedNodes.length);

    // 1-step Undo & Redo
    expect(client.undo().status).toBe('applied');
    const undone = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(undone.length).toBe(initialNodes.length);
    expect(undone.find((n) => n.id === 'hero-btn-primary')!.parentId).toBe('hero-section');

    expect(client.redo().status).toBe('applied');
    const redone = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(redone.length).toBe(committedNodes.length);
    assertGlobalGeometryPreserved(
      initialNodes,
      redone,
      ['hero-title', 'hero-sub-1', 'hero-sub-2', 'hero-btn-primary', 'hero-btn-secondary', 'hero-illustration'],
      0.5,
    );
  });

  it('4: detects regular 3x2 Grid cleanly and does NOT force Grid onto irregular 2-row layouts', () => {
    const cards: RectNode[] = [];
    for (let r = 0; r < 2; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        cards.push({
          ...createRectNode(r * 3 + c),
          id: `grid-${r}-${c}`,
          x: 60 + c * (120 + 16),
          y: 60 + r * (80 + 20),
          width: 120,
          height: 80,
        });
      }
    }
    const inferredGrid = inferSpatialLayoutTree(cards);
    expect(inferredGrid.kind).toBe('grid');
    if (inferredGrid.kind === 'grid') {
      expect(inferredGrid.columns).toBe(3);
      expect(inferredGrid.columnGap).toBe(16);
      expect(inferredGrid.rowGap).toBe(20);
    }

    // Irregular 2 rows (different widths/columns) must infer Nested Flex, NOT Grid
    const irregular: RectNode[] = [
      { ...createRectNode(0), id: 'ir-1', x: 60, y: 60, width: 100, height: 40 },
      { ...createRectNode(1), id: 'ir-2', x: 176, y: 60, width: 220, height: 40 },
      { ...createRectNode(2), id: 'ir-3', x: 60, y: 120, width: 200, height: 40 },
      { ...createRectNode(3), id: 'ir-4', x: 276, y: 120, width: 120, height: 40 },
    ];
    const inferredIrregular = inferSpatialLayoutTree(irregular);
    expect(inferredIrregular.kind).toBe('flex');
    expect((inferredIrregular as InferredFlexGroup).direction).toBe('column');
  });

  it('5/14: detects standalone Overlay (Text over Image) AND local Overlay sub-cluster inside a Hero Flex without flattening, preserving Z-order and clipping', () => {
    const baseText = createTextNode(0);

    // 5A. Standalone Text over Image overlay
    const photo: ImageNode = {
      id: 'ov-photo',
      type: 'image',
      name: 'Hero Photo',
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      assetId: 'asset-hero',
      style: { fit: 'cover' },
    };
    const caption: TextNode = {
      ...baseText,
      id: 'ov-caption',
      name: 'Caption',
      x: 124,
      y: 240,
      width: 220,
      height: 36,
      text: 'Overlaid Headline',
      style: { ...baseText.style, fontSize: 18, fill: '#ffffff' },
    };
    const standaloneOverlay = inferSpatialLayoutTree([photo, caption]);
    expect(standaloneOverlay.kind).toBe('overlay');
    if (standaloneOverlay.kind === 'overlay') {
      expect(standaloneOverlay.baseNodeId).toBe('ov-photo');
      expect(standaloneOverlay.children.map((c) => c.nodeId)).toEqual(['ov-photo', 'ov-caption']);
    }

    // 5B. Local Overlay (Image + Caption) sitting beside a Text column inside a Hero Frame
    const section: FrameNode = {
      ...createFrameNode(40, 40, 720, 280),
      id: 'ov-hero',
      clipContent: true,
    };
    const leftHeading: TextNode = {
      ...baseText,
      id: 'ov-left-h',
      parentId: 'ov-hero',
      x: 80,
      y: 80,
      width: 260,
      height: 36,
      text: 'Editorial Feature',
      style: { ...baseText.style, fontSize: 22 },
    };
    const leftBody: TextNode = {
      ...baseText,
      id: 'ov-left-b',
      parentId: 'ov-hero',
      x: 80,
      y: 132,
      width: 260,
      height: 60,
      text: 'Supporting story beside an overlaid photo card.',
      style: { ...baseText.style, fontSize: 14 },
    };
    const rightCardImg: RectNode = {
      ...createRectNode(0),
      id: 'ov-right-img',
      parentId: 'ov-hero',
      x: 400,
      y: 80,
      width: 300,
      height: 200,
    };
    const rightOverlayLabel: TextNode = {
      ...baseText,
      id: 'ov-right-text',
      parentId: 'ov-hero',
      x: 420,
      y: 230,
      width: 180,
      height: 30,
      text: 'Featured Story',
      style: { ...baseText.style, fontSize: 16 },
    };

    const heroNodes: DesignNode[] = [
      section,
      leftHeading,
      leftBody,
      rightCardImg,
      rightOverlayLabel,
    ];
    const plan = planAutoLayoutConstruction(heroNodes, 'ov-hero')!;
    expect(plan.rootMode).toBe('flex');
    expect(plan.rootDirection).toBe('row');
    expect(plan.visualInspection.passed).toBe(true);
    expect(plan.visualInspection.maxDisplacementPx).toBe(0);
    expect(plan.visualInspection.intentionalOverlapsPreserved).toBe(true);

    // Verify local Overlay wrapper was synthesized with mode: 'none' and exact Z-order preserved
    const overlayWrapper = plan.synthesizedFrames.find((f) => f.layout?.mode === 'none');
    expect(overlayWrapper).toBeDefined();
    const imgIdx = plan.previewNodes.findIndex((n) => n.id === 'ov-right-img');
    const lblIdx = plan.previewNodes.findIndex((n) => n.id === 'ov-right-text');
    expect(imgIdx).toBeLessThan(lblIdx);
    expect(plan.previewNodes[imgIdx].parentId).toBe(overlayWrapper!.id);
    expect(plan.previewNodes[lblIdx].parentId).toBe(overlayWrapper!.id);
    assertGlobalGeometryPreserved(
      heroNodes,
      plan.previewNodes,
      ['ov-left-h', 'ov-left-b', 'ov-right-img', 'ov-right-text'],
      0.5,
    );
  });

  it('6/20: falls back safely to Freeform on ambiguous/diagonal layouts without guessing broken Flex and blocks unsafe commits atomically', () => {
    const project = createInitialProject();
    const page = getActivePage(project);

    const frame: FrameNode = {
      ...createFrameNode(40, 40, 500, 400),
      id: 'ambig-frame',
    };
    // Diagonal scattered shapes with zero X/Y alignment
    const d1: RectNode = { ...createRectNode(0), id: 'diag-1', parentId: 'ambig-frame', x: 60, y: 60, width: 80, height: 50 };
    const d2: RectNode = { ...createRectNode(1), id: 'diag-2', parentId: 'ambig-frame', x: 240, y: 190, width: 80, height: 50 };
    const d3: RectNode = { ...createRectNode(2), id: 'diag-3', parentId: 'ambig-frame', x: 400, y: 330, width: 80, height: 50 };

    const inferred = inferSpatialLayoutTree([d1, d2, d3]);
    expect(inferred.kind).toBe('freeform');

    page.document.nodes = [frame, d1, d2, d3];
    const plan = planAutoLayoutConstruction(page.document.nodes, 'ambig-frame')!;
    expect(plan.rootMode).toBe('none');
    expect(plan.inferredKind).toBe('freeform');
    expect(plan.synthesizedFrames).toHaveLength(0);
    expect(plan.visualInspection.status).toBe('BLOCKED');
    expect(plan.fallbackReason).toBeTruthy();

    // Attempting to commit an ambiguous blocked plan rejects atomically without mutating document or history
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);
    const beforeJson = JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes);
    const res = client.commitAutoLayoutConstruction(plan);
    expect(res.status).toBe('rejected');
    expect(res.code).toBe('VISUAL_INSPECTION_BLOCKED');
    expect(store.getSnapshot().editorState.past.length).toBe(0);
    expect(JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeJson);
  });

  it('13/14/16/17/18/19: structures a Freeform canvas selection (with rotation, styling, shadows, clipping, assets, component instances, and existing Group descendants) in 1 atomic Undo/Redo step and prevents duplicate wrappers on repeat', () => {
    const project = createInitialProject();
    const nowIso = new Date().toISOString();
    project.assets = [
      ...project.assets,
      {
        id: 'asset-card-1',
        name: 'thumb.png',
        kind: 'image',
        mimeType: 'image/png',
        source: 'data:image/png;base64,iVBORw0KGgo=',
        createdAt: nowIso,
      },
    ];
    const ctaDoc = createEmptyDocument('Primary CTA', 140, 44);
    ctaDoc.nodes = [
      {
        ...createTextNode(0),
        id: 'label',
        name: 'CTA Label',
        x: 12,
        y: 8,
        width: 116,
        height: 28,
        text: 'Default CTA',
      },
    ];
    project.components = [
      ...project.components,
      {
        id: 'comp-cta-1',
        name: 'Primary CTA',
        document: ctaDoc,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];

    const page = getActivePage(project);
    const rotatedBadge: EllipseNode = {
      ...createEllipseNode(0),
      id: 'sel-rotated',
      name: 'Rotated Accent',
      x: 100,
      y: 100,
      width: 48,
      height: 48,
      rotation: 22.5,
      opacity: 0.85,
      style: {
        fill: '#f97316',
        stroke: '#111827',
        strokeWidth: 2,
      },
      effects: [
        {
          id: 'fx-shadow-1',
          type: 'drop-shadow',
          x: 0,
          y: 4,
          blur: 12,
          spread: 0,
          color: '#00000040',
          visible: true,
        },
      ],
    };
    const thumbImg: ImageNode = {
      id: 'sel-img',
      type: 'image',
      name: 'Thumb',
      x: 164, // gap 16
      y: 100,
      width: 64,
      height: 48,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      assetId: 'asset-card-1',
      style: { fit: 'cover', radius: 8 },
    };
    const ctaInst: ComponentInstanceNode = {
      id: 'sel-comp',
      type: 'component-instance',
      name: 'CTA Instance',
      x: 244, // gap 16
      y: 102, // height 44 -> centerY = 124 === 100 + 24
      width: 140,
      height: 44,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      componentId: 'comp-cta-1',
      overrides: { label: { text: 'Buy Now' } },
    };
    const existingGroup: GroupNode = {
      id: 'sel-group',
      type: 'group',
      name: 'Inner Group',
      x: 100,
      y: 168, // row 2 below the row of 3 (gap 20)
      width: 284,
      height: 40,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const groupChild: RectNode = {
      ...createRectNode(1),
      id: 'sel-group-child',
      parentId: 'sel-group',
      x: 110,
      y: 176,
      width: 100,
      height: 24,
    };
    const unrelatedExternal: RectNode = {
      ...createRectNode(2),
      id: 'sel-external',
      x: 720,
      y: 500,
      width: 90,
      height: 50,
    };

    const initialNodes: DesignNode[] = [
      rotatedBadge,
      thumbImg,
      ctaInst,
      existingGroup,
      groupChild,
      unrelatedExternal,
    ];
    page.document.nodes = initialNodes;

    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const res = client.constructStructuredLayoutFromSelection([
      'sel-rotated',
      'sel-img',
      'sel-comp',
      'sel-group',
    ]);
    expect(res.status).toBe('applied');
    expect(store.getSnapshot().editorState.past.length).toBe(1);

    const after = store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(after);
    assertGlobalGeometryPreserved(
      initialNodes,
      after,
      ['sel-rotated', 'sel-img', 'sel-comp', 'sel-group', 'sel-group-child', 'sel-external'],
      0.5,
    );

    // Verify all node-specific properties survived untouched
    const outRotated = after.find((n) => n.id === 'sel-rotated') as EllipseNode;
    expect(outRotated.rotation).toBe(22.5);
    expect(outRotated.opacity).toBe(0.85);
    expect(outRotated.effects?.[0]?.type).toBe('drop-shadow');
    expect(outRotated.layoutChild?.widthMode).not.toBe('fill');

    const outImg = after.find((n) => n.id === 'sel-img') as ImageNode;
    expect(outImg.assetId).toBe('asset-card-1');

    const outComp = after.find((n) => n.id === 'sel-comp') as ComponentInstanceNode;
    expect(outComp.componentId).toBe('comp-cta-1');
    expect(outComp.overrides.label?.text).toBe('Buy Now');

    // Existing Group descendant stayed attached to its Group!
    expect(after.find((n) => n.id === 'sel-group-child')!.parentId).toBe('sel-group');

    // Repeated operation on the resulting structured root produces ZERO duplicate wrappers!
    const rootId = store.getSnapshot().editorState.selectedNodeIds[0];
    const countBeforeRepeat = after.length;
    const repeatRes = client.constructStructuredLayoutFromSelection([rootId]);
    expect(repeatRes.changed).toBe(false);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countBeforeRepeat);

    // Repeated planAutoLayoutConstruction on the same root produces 0 synthesizedFrames!
    const repeatContainerPlan = planAutoLayoutConstruction(
      store.getSnapshot().editorState.project.pages[0].document.nodes,
      rootId,
    )!;
    expect(repeatContainerPlan.isAlreadyStructured).toBe(true);
    expect(repeatContainerPlan.synthesizedFrames).toHaveLength(0);

    // 1-step Undo restores exact original 6 nodes; 1-step Redo restores structured tree
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(initialNodes.length);
    expect(client.redo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countBeforeRepeat);
  });

  it('15/18/20: multi-element Freeform reparenting into Flex preserves nested Row/Overlay structure in 1 atomic Undo/Redo step, avoids redundant wrappers, and rejects overflowing reparenting atomically', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    const baseText = createTextNode(0);

    const mainFlex: FrameNode = {
      ...createFrameNode(40, 40, 420, 320),
      id: 'main-flex',
      name: 'Hero Stack',
      clipContent: true,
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
    const existingHeader: TextNode = {
      ...baseText,
      id: 'mf-header',
      parentId: 'main-flex',
      x: 60,
      y: 60,
      width: 200,
      height: 28,
      text: 'Welcome Section',
      style: { ...baseText.style, fontSize: 18 },
      layoutChild: { widthMode: 'hug', heightMode: 'hug' },
    };

    // Freeform composition drawn outside: Subtitle + 2 side-by-side buttons
    const freeSub: TextNode = {
      ...baseText,
      id: 'free-sub',
      x: 560,
      y: 100,
      width: 240,
      height: 24,
      text: 'Choose your action below',
      style: { ...baseText.style, fontSize: 14 },
    };
    const freeBtn1: RectNode = {
      ...createRectNode(0),
      id: 'free-btn-1',
      x: 560,
      y: 140,
      width: 120,
      height: 40,
    };
    const freeBtn2: RectNode = {
      ...createRectNode(1),
      id: 'free-btn-2',
      x: 696, // 16px right of freeBtn1
      y: 140,
      width: 120,
      height: 40,
    };

    // Oversized pair that cannot fit inside 380px innerWidth of main-flex (240 + 16 + 240 = 496 > 380)
    const wideA: RectNode = { ...createRectNode(2), id: 'wide-a', x: 560, y: 260, width: 240, height: 40 };
    const wideB: RectNode = { ...createRectNode(3), id: 'wide-b', x: 816, y: 260, width: 240, height: 40 };

    page.document.nodes = [mainFlex, existingHeader, freeSub, freeBtn1, freeBtn2, wideA, wideB];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    // 1. Atomic rejection when multi-element structured composition overflows target Flex content bounds
    const beforeRejectJson = JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes);
    const overflowRes = client.moveLayers(['wide-a', 'wide-b'], 'main-flex', 'inside');
    expect(overflowRes.status).toBe('rejected');
    expect(overflowRes.code).toBe('LAYOUT_OVERFLOW_UNSAFE');
    expect(overflowRes.changed).toBe(false);
    expect(store.getSnapshot().editorState.past.length).toBe(0);
    expect(JSON.stringify(store.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeRejectJson);

    // 2. Valid multi-element Freeform reparenting: freeSub goes directly into main-flex, ONLY [freeBtn1, freeBtn2] gets wrapped in 1 Row wrapper!
    const moveRes = client.moveLayers(['free-sub', 'free-btn-1', 'free-btn-2'], 'main-flex', 'inside');
    expect(moveRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.past.length).toBe(1);

    const afterMove = store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(afterMove);
    // Exactly 1 synthesized Row wrapper added (no redundant Column-in-Column wrapper!)
    expect(afterMove.length).toBe(8);
    expect(afterMove.find((n) => n.id === 'free-sub')!.parentId).toBe('main-flex');

    const btn1After = afterMove.find((n) => n.id === 'free-btn-1')!;
    const btn2After = afterMove.find((n) => n.id === 'free-btn-2')!;
    expect(btn1After.parentId).toBe(btn2After.parentId);
    expect(btn1After.parentId).not.toBe('main-flex');
    // Side-by-side relationship preserved inside main-flex padding!
    expect(btn1After.y).toBe(btn2After.y);
    expect(btn2After.x - (btn1After.x + btn1After.width)).toBe(16);
    expect(btn2After.x + btn2After.width).toBeLessThanOrEqual(40 + 420 - 20 + 0.5);

    // 3. 1-step Undo removes synthesized wrapper cleanly and restores exact original coordinates
    expect(client.undo().status).toBe('applied');
    const afterUndo = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterUndo.length).toBe(7);
    expect(afterUndo.find((n) => n.id === 'free-btn-1')!.parentId).toBeUndefined();
    expect(afterUndo.find((n) => n.id === 'free-btn-1')!.x).toBe(560);

    // 4. 1-step Redo restores the exact nested Row inside main-flex
    expect(client.redo().status).toBe('applied');
    const afterRedo = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterRedo.length).toBe(8);
    expect(afterRedo.find((n) => n.id === 'free-btn-1')!.y).toBe(
      afterRedo.find((n) => n.id === 'free-btn-2')!.y,
    );
  });

  it('16: planStructuredLayoutFromSelection builds a local Overlay Frame for overlapping selection and Freeform Frame for ambiguous selection with 0px jump', () => {
    const baseText = createTextNode(0);

    const cardBg: RectNode = { ...createRectNode(0), id: 'ov-bg', x: 100, y: 100, width: 220, height: 140 };
    const cardLabel: TextNode = { ...baseText, id: 'ov-lbl', x: 120, y: 150, width: 160, height: 28, text: 'Overlay Text' };
    const overlayPlan = planStructuredLayoutFromSelection([cardBg, cardLabel], ['ov-bg', 'ov-lbl'])!;
    expect(overlayPlan.inferredKind).toBe('overlay');
    expect(overlayPlan.rootMode).toBe('none');
    expect(overlayPlan.visualInspection.passed).toBe(true);
    expect(overlayPlan.visualInspection.maxDisplacementPx).toBe(0);

    const diagA: RectNode = { ...createRectNode(0), id: 'da', x: 50, y: 50, width: 80, height: 40 };
    const diagB: RectNode = { ...createRectNode(1), id: 'db', x: 260, y: 210, width: 80, height: 40 };
    const ambigPlan = planStructuredLayoutFromSelection([diagA, diagB], ['da', 'db'])!;
    expect(ambigPlan.inferredKind).toBe('freeform');
    expect(ambigPlan.rootMode).toBe('none');
    expect(ambigPlan.visualInspection.passed).toBe(true);
    expect(ambigPlan.visualInspection.maxDisplacementPx).toBe(0);
  });
});

describe('Freeform-to-Structured Layout V1 — Plain Group Preservation, Data-Safety & Geometry Hardening', () => {
  it('A1: groupLayers() ALWAYS performs plain grouping across rows, columns, nested blocks, grids, overlays, and freeform (never infers Flex/Grid/Overlay or adds Gap/Padding) + 1-step Undo/Redo + Ungroup', () => {
    const baseText = createTextNode(0);

    const runGroupCase = (nodes: DesignNode[], ids: string[]) => {
      const project = createInitialProject();
      getActivePage(project).document.nodes = nodes;
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);
      const res = client.groupLayers(ids);
      return { store, client, res };
    };

    const assertPlainGroup = (
      nodes: DesignNode[],
      ids: string[],
    ): {
      store: ReturnType<typeof createCanonicalEditorStore>;
      client: ReturnType<typeof createMainCanvasCommandClient>;
      group: GroupNode;
    } => {
      const run = runGroupCase(nodes, ids);
      expect(run.res.status).toBe('applied');
      expect(run.store.getSnapshot().editorState.past.length).toBe(1);
      const after = run.store.getSnapshot().editorState.project.pages[0].document.nodes;
      assertValidHierarchy(after);
      // Only 1 GroupNode added — zero extra Flex/Grid/Overlay wrapper frames!
      expect(after.length).toBe(nodes.length + 1);
      const group = after.find(
        (n) => n.id === run.store.getSnapshot().editorState.selectedNodeIds[0],
      ) as GroupNode;
      expect(group.type).toBe('group');
      expect(group.layout).toBeUndefined();
      // Every grouped child keeps exact original coordinates and direct parentId = group.id
      for (const id of ids) {
        const child = after.find((n) => n.id === id)!;
        expect(child.parentId).toBe(group.id);
      }
      assertGlobalGeometryPreserved(nodes, after, ids, 0);
      return { store: run.store, client: run.client, group };
    };

    // 1. Two side-by-side buttons -> plain Group (NO Flex Row, NO Gap/Padding)
    const btn1: RectNode = { ...createRectNode(0), id: 'g-btn-1', name: 'Primary', x: 80, y: 100, width: 120, height: 40 };
    const btn2: RectNode = { ...createRectNode(1), id: 'g-btn-2', name: 'Secondary', x: 216, y: 100, width: 120, height: 40 };
    const horiz = assertPlainGroup([btn1, btn2], ['g-btn-1', 'g-btn-2']);

    // Undo (1 step) -> Redo (1 step) -> Ungroup
    expect(horiz.client.undo().status).toBe('applied');
    expect(horiz.store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(2);
    expect(horiz.client.redo().status).toBe('applied');
    expect(horiz.store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(3);
    expect(horiz.client.ungroupLayers([horiz.group.id]).status).toBe('applied');
    const afterUngroup = horiz.store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterUngroup.length).toBe(2);
    expect(afterUngroup.every((n) => !n.parentId)).toBe(true);
    assertGlobalGeometryPreserved([btn1, btn2], afterUngroup, ['g-btn-1', 'g-btn-2'], 0);

    // 2. Vertically stacked elements -> plain Group (NO Flex Column)
    const vTitle: TextNode = { ...baseText, id: 'v-t', x: 60, y: 60, width: 280, height: 32, text: 'Heading' };
    const vPara: TextNode = { ...baseText, id: 'v-p', x: 60, y: 108, width: 280, height: 48, text: 'Short body copy' };
    const vBtn: RectNode = { ...createRectNode(0), id: 'v-b', x: 60, y: 172, width: 120, height: 40 };
    assertPlainGroup([vTitle, vPara, vBtn], ['v-t', 'v-p', 'v-b']);

    // 3. Nested card composition -> plain Group (NO inner Row wrapper)
    const nTitle: TextNode = { ...baseText, id: 'n-t', x: 60, y: 60, width: 260, height: 28, text: 'Nested Card' };
    const nBody: TextNode = { ...baseText, id: 'n-p', x: 60, y: 104, width: 260, height: 40, text: 'Description text' };
    const nB1: RectNode = { ...createRectNode(0), id: 'n-b1', x: 60, y: 160, width: 120, height: 40 };
    const nB2: RectNode = { ...createRectNode(1), id: 'n-b2', x: 196, y: 160, width: 120, height: 40 };
    assertPlainGroup([nTitle, nBody, nB1, nB2], ['n-t', 'n-p', 'n-b1', 'n-b2']);

    // 4. 6 uniform cards -> plain Group (NO Grid)
    const cards: RectNode[] = [];
    for (let r = 0; r < 2; r += 1) {
      for (let c = 0; c < 3; c += 1) {
        cards.push({
          ...createRectNode(r * 3 + c),
          id: `grid-c-${r}-${c}`,
          x: 40 + c * 136,
          y: 40 + r * 116,
          width: 120,
          height: 100,
        });
      }
    }
    assertPlainGroup(cards, cards.map((c) => c.id));

    // 5. Overlapping text on image -> plain Group (NO Overlay structuredOrigin)
    const ovImg: RectNode = { ...createRectNode(0), id: 'ov-photo', name: 'Hero Photo', x: 60, y: 60, width: 320, height: 200 };
    const ovTitle: TextNode = { ...baseText, id: 'ov-head', name: 'Hero Headline', x: 84, y: 170, width: 220, height: 32, text: 'Summer Drop' };
    assertPlainGroup([ovImg, ovTitle], ['ov-photo', 'ov-head']);
  });

  it('A2: Global Toolbar menu path, Component Canvas client, and plain Group safety (locked rejection, hidden children, single-root wrap)', () => {
    // 1. Global Toolbar menu action (`buildGlobalToolbarMenuActions().onGroup`) performs plain Group
    const project = createInitialProject();
    const page = getActivePage(project);
    const a: RectNode = { ...createRectNode(0), id: 'tb-a', x: 40, y: 40, width: 100, height: 40 };
    const b: RectNode = { ...createRectNode(1), id: 'tb-b', x: 160, y: 40, width: 100, height: 40 };
    page.document.nodes = [a, b];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const menuActions = buildGlobalToolbarMenuActions({
      activeEditorId: 'main',
      focusedDocument: store.getSnapshot().editorState.project.pages[0].document,
      focusedSelectedNodeIds: ['tb-a', 'tb-b'],
      focusedSelectedNodes: [a, b],
      canUndo: false,
      canRedo: false,
      hasClipboard: false,
      activeToolId: 'select',
      designTokens: getProjectDesignTokens(store.getSnapshot().editorState.project),
      focusedCommandClient: client,
      setActiveZoom: vi.fn(),
      onCut: vi.fn(),
      onCopy: vi.fn(),
      onPaste: vi.fn(),
      onDuplicate: vi.fn(),
      onSelectTool: vi.fn(),
      onPathfinder: vi.fn(),
      onConvertToPath: vi.fn(),
      onRotate90: vi.fn(),
      onUpdateDesignTokens: vi.fn(),
      onNotice: vi.fn(),
    });
    expect(menuActions.canGroup).toBe(true);
    menuActions.onGroup();
    const afterToolbarGroup = store.getSnapshot().editorState.project.pages[0].document.nodes;
    const tbGroup = afterToolbarGroup.find((n) => n.type === 'group') as GroupNode;
    expect(tbGroup).toBeDefined();
    expect(tbGroup.layout).toBeUndefined();
    expect(afterToolbarGroup.length).toBe(3);

    // 2. Component Canvas client ALSO performs plain Group
    const compProject = createInitialProject();
    const compClient = createComponentCanvasCommandClient(
      createCanonicalEditorStore(createEditorState(compProject), { workspace: 'component' }),
    );
    const c1: RectNode = { ...createRectNode(0), id: 'cc-1', x: 20, y: 20, width: 80, height: 36 };
    const c2: RectNode = { ...createRectNode(1), id: 'cc-2', x: 112, y: 20, width: 80, height: 36 };
    expect(compClient.createNodes([c1, c2]).status).toBe('applied');
    const ccBeforeCount = compClient.getActiveAstView().getPaintOrder().length;
    const ccRes = compClient.groupLayers(['cc-1', 'cc-2']);
    expect(ccRes.status).toBe('applied');
    const ccNodes = compClient.getActiveAstView().getPaintOrder();
    const ccGroup = ccNodes.find((n) => n.type === 'group') as GroupNode;
    expect(ccGroup.layout).toBeUndefined();
    expect(ccNodes.length).toBe(ccBeforeCount + 1);

    // 3. Selection safety on plain Group: locked rejection, parent+child selection, hidden child preservation
    const safeProject = createInitialProject();
    const pFrame: FrameNode = { ...createFrameNode(40, 40, 120, 60), id: 'safe-parent' };
    const pChild: RectNode = { ...createRectNode(0), id: 'safe-child', parentId: 'safe-parent', x: 50, y: 50, width: 40, height: 30 };
    const sibVis: RectNode = { ...createRectNode(1), id: 'safe-vis', x: 180, y: 40, width: 120, height: 60 };
    const sibHidden: RectNode = { ...createRectNode(2), id: 'safe-hidden', x: 320, y: 40, width: 60, height: 40, visible: false };
    const sibHiddenChild: RectNode = { ...createRectNode(3), id: 'safe-hidden-child', parentId: 'safe-hidden', x: 330, y: 45, width: 20, height: 20 };
    const lockedItem: RectNode = { ...createRectNode(5), id: 'safe-locked', x: 40, y: 140, width: 100, height: 40, locked: true };

    getActivePage(safeProject).document.nodes = [
      pFrame,
      pChild,
      sibVis,
      sibHidden,
      sibHiddenChild,
      lockedItem,
    ];
    const safeStore = createCanonicalEditorStore(createEditorState(safeProject));
    const onRejected = vi.fn();
    const safeClient = createMainCanvasCommandClient(safeStore, { onRejected });

    // Locked target rejected explicitly without mutating document
    const beforeLockedJson = JSON.stringify(safeStore.getSnapshot().editorState.project.pages[0].document.nodes);
    const lockedRes = safeClient.groupLayers(['safe-vis', 'safe-locked']);
    expect(lockedRes.status).toBe('rejected');
    expect(lockedRes.code).toBe('LOCKED_TARGET');
    expect(lockedRes.changed).toBe(false);
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(safeStore.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeLockedJson);

    // Grouping parent + child + visible sibling + hidden root preserves ALL layers & descendants as plain Group
    const safeRes = safeClient.groupLayers(['safe-parent', 'safe-child', 'safe-vis', 'safe-hidden']);
    expect(safeRes.status).toBe('applied');
    const safeAfter = safeStore.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(safeAfter);
    const safeGroupId = safeStore.getSnapshot().editorState.selectedNodeIds[0];
    expect(safeAfter.find((n) => n.id === safeGroupId)!.layout).toBeUndefined();
    expect(safeAfter.find((n) => n.id === 'safe-parent')!.parentId).toBe(safeGroupId);
    expect(safeAfter.find((n) => n.id === 'safe-child')!.parentId).toBe('safe-parent');
    expect(safeAfter.find((n) => n.id === 'safe-vis')!.parentId).toBe(safeGroupId);
    expect(safeAfter.find((n) => n.id === 'safe-hidden')!.parentId).toBe(safeGroupId);
    expect(safeAfter.find((n) => n.id === 'safe-hidden')!.visible).toBe(false);
    expect(safeAfter.find((n) => n.id === 'safe-hidden-child')!.parentId).toBe('safe-hidden');

    // Legacy single-root plain Group wrapping is preserved
    const legacyProject = createInitialProject();
    const legacyGroup: GroupNode = {
      id: 'legacy-g',
      type: 'group',
      name: 'Legacy Group',
      x: 40,
      y: 40,
      width: 100,
      height: 50,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const legacyChild: RectNode = { ...createRectNode(0), id: 'legacy-c', parentId: 'legacy-g', x: 40, y: 40, width: 100, height: 50 };
    getActivePage(legacyProject).document.nodes = [legacyGroup, legacyChild];
    const legacyStore = createCanonicalEditorStore(createEditorState(legacyProject));
    const legacyClient = createMainCanvasCommandClient(legacyStore);
    const legacyRes = legacyClient.groupLayers(['legacy-g']);
    expect(legacyRes.status).toBe('applied');
    const legacyAfter = legacyStore.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(legacyAfter.filter((n) => n.type === 'group')).toHaveLength(2);
  });

  it('B: Stale Preview Protection rejects old plans after ANY persisted mutation (text, fill, effects, asset, component override, parent layout, relevant sibling, token, active theme) while ignoring truly irrelevant edits', () => {
    const baseText = createTextNode(0);
    const tokensBase = createDefaultDesignTokens();
    const customTokens: DesignTokenCollection = {
      ...tokensBase,
      activeThemeId: 'theme-light',
      tokens: [
        ...tokensBase.tokens,
        {
          id: 'tok-brand-fill',
          name: 'brand.fill',
          category: 'color',
          layer: 'semantic',
          value: { kind: 'literal', value: '#2563EB' },
          themeValues: {
            'theme-light': { kind: 'literal', value: '#2563EB' },
            'theme-dark': { kind: 'literal', value: '#60A5FA' },
          },
        },
        {
          id: 'tok-unused-color',
          name: 'unused.color',
          category: 'color',
          layer: 'semantic',
          value: { kind: 'literal', value: '#10B981' },
        },
      ],
    };

    const parentFlex: FrameNode = {
      ...createFrameNode(20, 20, 680, 140),
      id: 'st-parent',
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
    const txtNode: TextNode = {
      ...baseText,
      id: 'st-txt',
      parentId: 'st-parent',
      x: 40,
      y: 40,
      width: 140,
      height: 36,
      text: 'Initial Title',
      style: { ...baseText.style, fill: '#111827', fontSize: 16 },
      tokenBindings: { fill: 'tok-brand-fill' },
    };
    const imgNode: ImageNode = {
      id: 'st-img',
      type: 'image',
      name: 'Photo',
      parentId: 'st-parent',
      assetId: 'asset-a',
      x: 196,
      y: 40,
      width: 120,
      height: 80,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      naturalWidth: 120,
      naturalHeight: 80,
      style: { fit: 'cover', radius: 8 },
    };
    const compNode: ComponentInstanceNode = {
      id: 'st-comp',
      type: 'component-instance',
      name: 'CTA',
      parentId: 'st-parent',
      componentId: 'comp-1',
      x: 332,
      y: 40,
      width: 120,
      height: 40,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: { label: { text: 'Go' } },
    };
    const relevantSibling: RectNode = {
      ...createRectNode(0),
      id: 'st-sib',
      parentId: 'st-parent',
      x: 468,
      y: 40,
      width: 120,
      height: 40,
    };
    const unrelatedTopLevel: RectNode = {
      ...createRectNode(1),
      id: 'st-unrelated',
      x: 900,
      y: 900,
      width: 80,
      height: 40,
    };

    const baseNodes: DesignNode[] = [
      parentFlex,
      txtNode,
      imgNode,
      compNode,
      relevantSibling,
      unrelatedTopLevel,
    ];
    const selectedIds = ['st-txt', 'st-img', 'st-comp'];
    const plan = planStructuredLayoutFromSelection(baseNodes, selectedIds, {
      tokens: customTokens,
    })!;
    expect(plan).toBeTruthy();
    expect(plan.visualInspection.passed).toBe(true);

    // Unmodified commit validation succeeds
    expect(validateStructuredSelectionCommit(baseNodes, plan, { tokens: customTokens }).ok).toBe(true);

    // Every single relevant mutation MUST reject with STALE_PLAN:
    const mutations: Array<{ label: string; nodes: DesignNode[]; tokens?: DesignTokenCollection }> = [
      {
        label: 'text content',
        nodes: baseNodes.map((n) => (n.id === 'st-txt' ? { ...n, text: 'Edited Title' } : n)),
      },
      {
        label: 'style fill',
        nodes: baseNodes.map((n) =>
          n.id === 'st-txt' && n.type === 'text'
            ? { ...n, style: { ...n.style, fill: '#EF4444' } }
            : n,
        ),
      },
      {
        label: 'effects drop-shadow',
        nodes: baseNodes.map((n) =>
          n.id === 'st-img'
            ? {
                ...n,
                effects: [{ id: 'ef-1', type: 'drop-shadow', x: 0, y: 4, blur: 12, color: 'rgba(0,0,0,0.2)', visible: true }],
              }
            : n,
        ),
      },
      {
        label: 'image assetId',
        nodes: baseNodes.map((n) => (n.id === 'st-img' ? { ...n, assetId: 'asset-b' } : n)),
      },
      {
        label: 'component override',
        nodes: baseNodes.map((n) =>
          n.id === 'st-comp' && n.type === 'component-instance'
            ? { ...n, overrides: { label: { text: 'Updated CTA' } } }
            : n,
        ),
      },
      {
        label: 'parent layout gap',
        nodes: baseNodes.map((n) =>
          n.id === 'st-parent' && n.layout
            ? { ...n, layout: { ...n.layout, gap: 28 } }
            : n,
        ),
      },
      {
        label: 'relevant sibling size',
        nodes: baseNodes.map((n) => (n.id === 'st-sib' ? { ...n, width: 220 } : n)),
      },
      {
        label: 'bound design token value',
        nodes: baseNodes,
        tokens: {
          ...customTokens,
          tokens: customTokens.tokens.map((t) =>
            t.id === 'tok-brand-fill'
              ? { ...t, value: { kind: 'literal', value: '#9333EA' }, themeValues: { 'theme-light': { kind: 'literal', value: '#9333EA' } } }
              : t,
          ),
        },
      },
      {
        label: 'active theme switch',
        nodes: baseNodes,
        tokens: { ...customTokens, activeThemeId: 'theme-dark' },
      },
    ];

    for (const m of mutations) {
      const check = validateStructuredSelectionCommit(m.nodes, plan, {
        tokens: m.tokens ?? customTokens,
      });
      expect(check.ok, `Mutation "${m.label}" must reject stale plan`).toBe(false);
      if (!check.ok) {
        expect(check.code, `Mutation "${m.label}" code`).toBe('STALE_PLAN');
      }
    }

    // End-to-end via MainCanvasCommandClient: stale commit does NOT mutate document or Undo history, and fresh preview commits cleanly
    const project = createInitialProject();
    project.designTokens = customTokens;
    const nowIso = new Date().toISOString();
    project.assets = [
      { id: 'asset-a', name: 'A.png', kind: 'image', mimeType: 'image/png', source: 'data:image/png;base64,AA==', createdAt: nowIso },
    ];
    project.components = [
      {
        id: 'comp-1',
        name: 'CTA',
        document: {
          ...createEmptyDocument('CTA', 120, 40),
          nodes: [{ ...baseText, id: 'label', x: 0, y: 0, width: 120, height: 40, text: 'Go' }],
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    getActivePage(project).document.nodes = baseNodes;
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const livePlan = planStructuredLayoutFromSelection(
      store.getSnapshot().editorState.project.pages[0].document.nodes,
      selectedIds,
      { tokens: getProjectDesignTokens(store.getSnapshot().editorState.project) },
    )!;
    // Edit text after preview
    expect(client.replaceNode({ ...txtNode, text: 'Changed After Preview' }).status).toBe('applied');
    const revBeforeStale = store.getSnapshot().projectRevision;
    const staleCommit = client.commitStructuredLayoutFromSelection(livePlan);
    expect(staleCommit.status).toBe('rejected');
    expect(staleCommit.code).toBe('STALE_PLAN');
    expect(store.getSnapshot().projectRevision).toBe(revBeforeStale);

    // Fresh preview after edit commits cleanly!
    const freshPlan = planStructuredLayoutFromSelection(
      store.getSnapshot().editorState.project.pages[0].document.nodes,
      selectedIds,
      { tokens: getProjectDesignTokens(store.getSnapshot().editorState.project) },
    )!;
    expect(client.commitStructuredLayoutFromSelection(freshPlan).status).toBe('applied');

    // Truly irrelevant edits (unrelated top-level node & unused design token) do NOT invalidate preview!
    const topNodes: DesignNode[] = [
      { ...createRectNode(0), id: 'rel-1', x: 40, y: 40, width: 100, height: 40 },
      { ...createRectNode(1), id: 'rel-2', x: 156, y: 40, width: 100, height: 40 },
      unrelatedTopLevel,
    ];
    const sigBefore = computeSelectionSourceSignature(topNodes, ['rel-1', 'rel-2'], customTokens);
    const nodesWithUnrelatedEdit = topNodes.map((n) =>
      n.id === 'st-unrelated' ? { ...n, x: 960, name: 'Moved Footer' } : n,
    );
    const tokensWithUnusedEdit: DesignTokenCollection = {
      ...customTokens,
      tokens: customTokens.tokens.map((t) =>
        t.id === 'tok-unused-color'
          ? { ...t, value: { kind: 'literal', value: '#F59E0B' } }
          : t,
      ),
    };
    expect(
      computeSelectionSourceSignature(nodesWithUnrelatedEdit, ['rel-1', 'rel-2'], tokensWithUnusedEdit),
    ).toBe(sigBefore);
  });

  it('C: Idempotency holds across Flex, Grid, Overlay, AND Freeform (including renamed wrappers, inner child re-selection, Auto-Layout Construction, and Undo/Redo cycles)', () => {
    const baseText = createTextNode(0);

    const verifyIdempotentKind = (
      nodes: DesignNode[],
      ids: string[],
      expectedOrigin: 'flex' | 'grid' | 'overlay' | 'freeform',
      customRenamedTitle: string,
    ) => {
      const project = createInitialProject();
      getActivePage(project).document.nodes = nodes;
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      // 1. Initial structured construction
      const first = client.constructStructuredLayoutFromSelection(ids, { rootContainerType: 'group' });
      expect(first.status).toBe('applied');
      const rootId = store.getSnapshot().editorState.selectedNodeIds[0];
      const afterFirst = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const root = afterFirst.find((n) => n.id === rootId)!;
      expect(root.layout?.structuredOrigin).toBe(expectedOrigin);
      const countAfterFirst = afterFirst.length;
      const orderAfterFirst = afterFirst.map((n) => n.id);

      // 2. Rename container (proves idempotency NEVER depends on node.name!)
      expect(client.renameNodes([{ nodeId: rootId, name: customRenamedTitle }]).status).toBe('applied');
      const revBeforeRepeat = store.getSnapshot().projectRevision;

      // 3. Repeat construction on container itself -> ZERO duplicate wrapper, ZERO mutation
      const repeatSelf = client.constructStructuredLayoutFromSelection([rootId], {
        rootContainerType: 'group',
      });
      expect(repeatSelf.changed).toBe(false);
      expect(store.getSnapshot().projectRevision).toBe(revBeforeRepeat);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.map((n) => n.id)).toEqual(orderAfterFirst);

      // 4. Select ALL direct children inside wrapper and run construction again -> ZERO duplicate wrapper
      const directChildIds = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.filter((n) => n.parentId === rootId)
        .map((n) => n.id);
      const repeatChildren = client.constructStructuredLayoutFromSelection(directChildIds, {
        rootContainerType: 'group',
      });
      expect(repeatChildren.changed).toBe(false);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);

      // 5. Run Auto-Layout Construction on the resulting Group -> isAlreadyStructured = true, 0 synthesizedFrames
      const containerPlan = planAutoLayoutConstruction(
        store.getSnapshot().editorState.project.pages[0].document.nodes,
        rootId,
      )!;
      expect(containerPlan.isAlreadyStructured).toBe(true);
      expect(containerPlan.synthesizedFrames).toHaveLength(0);

      // 6. Undo (rename) + Undo (construct) + Redo (construct) -> repeat STILL idempotent!
      expect(client.undo().status).toBe('applied'); // undo rename
      expect(client.undo().status).toBe('applied'); // undo construct
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(nodes.length);
      expect(client.redo().status).toBe('applied'); // redo construct
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);
      const repeatAfterRedo = client.constructStructuredLayoutFromSelection([rootId], {
        rootContainerType: 'group',
      });
      expect(repeatAfterRedo.changed).toBe(false);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);
    };

    // Flex
    verifyIdempotentKind(
      [
        { ...createRectNode(0), id: 'id-f1', x: 40, y: 40, width: 100, height: 40 },
        { ...createRectNode(1), id: 'id-f2', x: 156, y: 40, width: 100, height: 40 },
      ],
      ['id-f1', 'id-f2'],
      'flex',
      'Action Bar',
    );

    // Grid
    verifyIdempotentKind(
      [
        { ...createRectNode(0), id: 'id-g1', x: 40, y: 40, width: 100, height: 80 },
        { ...createRectNode(1), id: 'id-g2', x: 156, y: 40, width: 100, height: 80 },
        { ...createRectNode(2), id: 'id-g3', x: 40, y: 136, width: 100, height: 80 },
        { ...createRectNode(3), id: 'id-g4', x: 156, y: 136, width: 100, height: 80 },
      ],
      ['id-g1', 'id-g2', 'id-g3', 'id-g4'],
      'grid',
      'Cards Grid',
    );

    // Overlay
    verifyIdempotentKind(
      [
        { ...createRectNode(0), id: 'id-o1', x: 40, y: 40, width: 240, height: 160 },
        { ...baseText, id: 'id-o2', x: 64, y: 120, width: 180, height: 28, text: 'Overlay Heading' },
      ],
      ['id-o1', 'id-o2'],
      'overlay',
      'Hero Banner',
    );

    // Freeform
    verifyIdempotentKind(
      [
        { ...createRectNode(0), id: 'id-ff1', x: 40, y: 40, width: 80, height: 40 },
        { ...createRectNode(1), id: 'id-ff2', x: 240, y: 180, width: 80, height: 40 },
      ],
      ['id-ff1', 'id-ff2'],
      'freeform',
      'Custom Collage',
    );

    // Plain hand-drawn Frame with `layout.mode === 'none'` (NO structuredOrigin) is NOT treated as already constructed
    const plainFreeformFrame: FrameNode = {
      ...createFrameNode(20, 20, 300, 120),
      id: 'plain-ff',
      layout: { mode: 'none', direction: 'column', gap: 0, padding: { top: 0, right: 0, bottom: 0, left: 0 } },
    };
    const p1: RectNode = { ...createRectNode(0), id: 'pf-1', parentId: 'plain-ff', x: 40, y: 40, width: 100, height: 40 };
    const p2: RectNode = { ...createRectNode(1), id: 'pf-2', parentId: 'plain-ff', x: 160, y: 40, width: 100, height: 40 };
    const plainPlan = planAutoLayoutConstruction([plainFreeformFrame, p1, p2], 'plain-ff')!;
    expect(plainPlan.isAlreadyStructured).not.toBe(true);
    expect(plainPlan.rootMode).toBe('flex');
    expect(plainPlan.rootDirection).toBe('row');
  });

  it('D/E: Geometry Source of Truth inside active Auto-Layout (Flex, Grid, Nested Flex, Hug/Fill/min-max, Group descendants, tokens, mixed parents) & Freeform fallback text geometry consistency', () => {
    const baseText = createTextNode(0);

    // 1. Horizontal Flex parent with STALE raw child coordinates + Fill + minWidth + unselected sibling
    const hFlexParent: FrameNode = {
      ...createFrameNode(100, 100, 600, 120),
      id: 'al-hflex',
      layout: {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'center',
        gap: 16,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    // Intentionally give stale raw (0, 0) coordinates — solver must be the geometry source of truth!
    const hfA: RectNode = { ...createRectNode(0), id: 'hf-a', parentId: 'al-hflex', x: 0, y: 0, width: 100, height: 40 };
    const hfB: RectNode = {
      ...createRectNode(1),
      id: 'hf-b',
      parentId: 'al-hflex',
      x: 0,
      y: 0,
      width: 50,
      height: 40,
      layoutChild: { widthMode: 'fill', flexGrow: 1, minWidth: 80 },
    };
    const hfC: RectNode = {
      ...createRectNode(2),
      id: 'hf-c',
      parentId: 'al-hflex',
      x: 0,
      y: 0,
      width: 50,
      height: 40,
      layoutChild: { widthMode: 'fill', flexGrow: 1, minWidth: 80 },
    };
    const hfD: RectNode = { ...createRectNode(3), id: 'hf-d', parentId: 'al-hflex', x: 0, y: 0, width: 120, height: 40 };

    const hProject = createInitialProject();
    getActivePage(hProject).document.nodes = [hFlexParent, hfA, hfB, hfC, hfD];
    const hSolvedBefore = computeAutoLayoutNodes([hFlexParent, hfA, hfB, hfC, hfD], { breakpoint: 'desktop' });
    const hStore = createCanonicalEditorStore(createEditorState(hProject));
    const hClient = createMainCanvasCommandClient(hStore);

    // Constructing structured layout for contiguous [hf-b, hf-c] uses actual solved visual geometry and leaves hf-a, hf-d, and parent at 0px jump!
    const hGroupRes = hClient.constructStructuredLayoutFromSelection(['hf-b', 'hf-c'], {
      rootContainerType: 'group',
    });
    expect(hGroupRes.status).toBe('applied');
    const hSolvedAfter = computeAutoLayoutNodes(
      hStore.getSnapshot().editorState.project.pages[0].document.nodes,
      { breakpoint: 'desktop' },
    );
    assertValidHierarchy(hStore.getSnapshot().editorState.project.pages[0].document.nodes);
    assertGlobalGeometryPreserved(hSolvedBefore, hSolvedAfter, ['al-hflex', 'hf-a', 'hf-b', 'hf-c', 'hf-d'], 1);

    // Non-contiguous [hf-a, hf-d] inside active Flex parent MUST reject atomically without mutating document!
    expect(hClient.undo().status).toBe('applied');
    const beforeReject = JSON.stringify(hStore.getSnapshot().editorState.project.pages[0].document.nodes);
    const nonContigRes = hClient.constructStructuredLayoutFromSelection(['hf-a', 'hf-d'], {
      rootContainerType: 'group',
    });
    expect(nonContigRes.status).toBe('rejected');
    expect(nonContigRes.code).toBe('VISUAL_INSPECTION_BLOCKED');
    expect(JSON.stringify(hStore.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeReject);

    // 2. Active Grid parent: structuring contiguous cells [g1, g2] sets gridColumnSpan: 2 and leaves g3..g6 at 0px jump!
    const gridParent: FrameNode = {
      ...createFrameNode(40, 40, 440, 260),
      id: 'al-grid',
      layout: {
        mode: 'grid',
        direction: 'row',
        gridColumnsMode: 'fixed',
        gridColumns: 3,
        gridRowsMode: 'auto',
        gap: 16,
        columnGap: 16,
        rowGap: 16,
        alignItems: 'stretch',
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const gCells: RectNode[] = Array.from({ length: 6 }, (_, i) => ({
      ...createRectNode(i),
      id: `al-gc-${i}`,
      parentId: 'al-grid',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
    }));
    const gProject = createInitialProject();
    getActivePage(gProject).document.nodes = [gridParent, ...gCells];
    const gSolvedBefore = computeAutoLayoutNodes([gridParent, ...gCells], { breakpoint: 'desktop' });
    const gStore = createCanonicalEditorStore(createEditorState(gProject));
    const gClient = createMainCanvasCommandClient(gStore);

    const gridGroupRes = gClient.constructStructuredLayoutFromSelection(['al-gc-0', 'al-gc-1'], {
      rootContainerType: 'group',
    });
    expect(gridGroupRes.status).toBe('applied');
    const gAfterNodes = gStore.getSnapshot().editorState.project.pages[0].document.nodes;
    const gWrapperId = gStore.getSnapshot().editorState.selectedNodeIds[0];
    expect(gAfterNodes.find((n) => n.id === gWrapperId)?.layoutChild?.gridColumnSpan).toBe(2);
    const gSolvedAfter = computeAutoLayoutNodes(gAfterNodes, { breakpoint: 'desktop' });
    assertGlobalGeometryPreserved(
      gSolvedBefore,
      gSolvedAfter,
      ['al-grid', ...gCells.map((c) => c.id)],
      1,
    );

    // 3. Nested Flex + Group with descendants + token-bound typography inside active Auto-Layout parent
    const tokCol = createDefaultDesignTokens();
    const outerCol: FrameNode = {
      ...createFrameNode(40, 40, 420, 320),
      id: 'nf-outer',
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
    const topBanner: RectNode = { ...createRectNode(0), id: 'nf-top', parentId: 'nf-outer', x: 0, y: 0, width: 380, height: 48 };
    const subGrp: GroupNode = {
      id: 'nf-grp',
      type: 'group',
      name: 'Icon Badge',
      parentId: 'nf-outer',
      x: 0,
      y: 0,
      width: 160,
      height: 44,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const subGrpChild: RectNode = { ...createRectNode(1), id: 'nf-grp-dot', parentId: 'nf-grp', x: 10, y: 10, width: 24, height: 24 };
    const tokText: TextNode = {
      ...baseText,
      id: 'nf-tok-text',
      parentId: 'nf-outer',
      x: 0,
      y: 0,
      width: 240,
      height: 28,
      text: 'Token Heading',
      tokenBindings: { fill: tokCol.tokens[0]?.id },
    };
    const footerSib: RectNode = { ...createRectNode(2), id: 'nf-foot', parentId: 'nf-outer', x: 0, y: 0, width: 200, height: 36 };

    const nfNodes = [outerCol, topBanner, subGrp, subGrpChild, tokText, footerSib];
    const nfSolvedBefore = computeAutoLayoutNodes(nfNodes, { breakpoint: 'desktop', tokens: tokCol });
    const nfPlan = planStructuredLayoutFromSelection(nfNodes, ['nf-grp', 'nf-tok-text'], {
      tokens: tokCol,
      rootContainerType: 'group',
    })!;
    expect(nfPlan.visualInspection.passed, JSON.stringify(nfPlan.visualInspection, null, 2)).toBe(true);
    const nfSolvedAfter = computeAutoLayoutNodes(nfPlan.previewNodes, { breakpoint: 'desktop', tokens: tokCol });
    assertValidHierarchy(nfPlan.previewNodes);
    assertGlobalGeometryPreserved(
      nfSolvedBefore,
      nfSolvedAfter,
      ['nf-outer', 'nf-top', 'nf-grp', 'nf-grp-dot', 'nf-tok-text', 'nf-foot'],
      1,
    );

    // 4. Mixed parents: Freeform mixed parents succeed cleanly; pulling from active Flex parent shifting siblings rejects atomically
    const ffP1: FrameNode = { ...createFrameNode(20, 20, 180, 120), id: 'mp-ff1' };
    const ffC1: RectNode = { ...createRectNode(0), id: 'mp-c1', parentId: 'mp-ff1', x: 40, y: 40, width: 100, height: 40 };
    const ffP2: FrameNode = { ...createFrameNode(220, 20, 180, 120), id: 'mp-ff2' };
    const ffC2: RectNode = { ...createRectNode(1), id: 'mp-c2', parentId: 'mp-ff2', x: 240, y: 40, width: 100, height: 40 };
    const mixedFreeformPlan = planStructuredLayoutFromSelection([ffP1, ffC1, ffP2, ffC2], ['mp-c1', 'mp-c2'], {
      rootContainerType: 'group',
    })!;
    expect(mixedFreeformPlan.visualInspection.passed).toBe(true);
    expect(mixedFreeformPlan.parentId).toBeUndefined();

    // Pulling one item out of an active Flex parent while another sibling stays behind shifts the remaining sibling -> BLOCKED!
    const activeFlexP: FrameNode = {
      ...createFrameNode(20, 20, 320, 100),
      id: 'mp-flex',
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
    const inFlex1: RectNode = { ...createRectNode(0), id: 'mp-if1', parentId: 'mp-flex', x: 40, y: 40, width: 100, height: 40 };
    const inFlex2: RectNode = { ...createRectNode(1), id: 'mp-if2', parentId: 'mp-flex', x: 156, y: 40, width: 100, height: 40 };
    const outFree: RectNode = { ...createRectNode(2), id: 'mp-out', x: 400, y: 40, width: 100, height: 40 };
    const mixedFlexPlan = planStructuredLayoutFromSelection([activeFlexP, inFlex1, inFlex2, outFree], ['mp-if1', 'mp-out'], {
      rootContainerType: 'group',
    })!;
    expect(mixedFlexPlan.visualInspection.passed).toBe(false);
    expect(mixedFlexPlan.visualInspection.affectedSiblingsStable).toBe(false);

    // 5. Section E: Freeform fallback with default 560x100 Text node MUST compute wrapper bounds from actual child geometry (zero mismatch/normalization!)
    const unconfigText: TextNode = {
      ...baseText,
      id: 'ff-560-text',
      x: 40,
      y: 40,
      width: 560,
      height: 100,
      text: 'Hi',
    };
    const diagBox: RectNode = {
      ...createRectNode(0),
      id: 'ff-diag-box',
      x: 680,
      y: 260,
      width: 100,
      height: 50,
    };
    const ffFallbackPlan = planStructuredLayoutFromSelection([unconfigText, diagBox], ['ff-560-text', 'ff-diag-box'], {
      rootContainerType: 'group',
    })!;
    expect(ffFallbackPlan.inferredKind).toBe('freeform');
    expect(ffFallbackPlan.rootMode).toBe('none');
    expect(ffFallbackPlan.visualInspection.passed).toBe(true);
    expect(ffFallbackPlan.visualInspection.maxDisplacementPx).toBe(0);
    expect(ffFallbackPlan.visualInspection.maxSizeDeltaPx).toBe(0);
    const ffWrapper = ffFallbackPlan.previewNodes.find((n) => n.id === ffFallbackPlan.rootContainerId)!;
    const ffTextOut = ffFallbackPlan.previewNodes.find((n) => n.id === 'ff-560-text')!;
    // Wrapper width spans exact 40..780 = 740px and text stays untouched at 560x100 (NO shrinking!)
    expect(ffWrapper.x).toBe(40);
    expect(ffWrapper.y).toBe(40);
    expect(ffWrapper.width).toBe(740);
    expect(ffWrapper.height).toBe(270);
    expect(ffTextOut.width).toBe(560);
    expect(ffTextOut.height).toBe(100);
  });

  it('F/G/H: Stronger Visual Inspector, Conservative Inference Edge Cases (chained/grazing overlap, unequal Grid, aspectRatioLocked, Z-order), Fail-Closed Tampered Commit & .flop round-trip', () => {
    const baseText = createTextNode(0);

    // 1. Chained overlap of 3 boxes (A overlaps B, B overlaps C, A & C disjoint) -> Freeform, NOT Overlay!
    const chA: RectNode = { ...createRectNode(0), id: 'ch-a', x: 0, y: 0, width: 120, height: 80 };
    const chB: RectNode = { ...createRectNode(1), id: 'ch-b', x: 90, y: 20, width: 120, height: 80 };
    const chC: RectNode = { ...createRectNode(2), id: 'ch-c', x: 180, y: 40, width: 120, height: 80 };
    const chained = inferSpatialLayoutTree([chA, chB, chC]);
    expect(chained.kind).toBe('freeform');

    // 2. Slight grazing overlap (10px of 120px width = 8%) -> Freeform, NOT Overlay!
    const grA: RectNode = { ...createRectNode(0), id: 'gr-a', x: 0, y: 0, width: 120, height: 80 };
    const grB: RectNode = { ...createRectNode(1), id: 'gr-b', x: 110, y: 0, width: 120, height: 80 };
    const grazing = inferSpatialLayoutTree([grA, grB]);
    expect(grazing.kind).toBe('freeform');

    // 3. True small corner badge on card -> Overlay!
    const cardBase: RectNode = { ...createRectNode(0), id: 'cb-card', x: 40, y: 40, width: 220, height: 140 };
    const cornerBadge: RectNode = { ...createRectNode(1), id: 'cb-badge', name: 'Status Badge', x: 220, y: 32, width: 52, height: 24 };
    expect(inferSpatialLayoutTree([cardBase, cornerBadge]).kind).toBe('overlay');

    // 4. Irregular Grid (col 0 = 100px, col 1 = 260px) MUST NOT be misclassified as equal-track fixed Grid!
    const irrCards: RectNode[] = [
      { ...createRectNode(0), id: 'irr-1', x: 40, y: 40, width: 100, height: 80 },
      { ...createRectNode(1), id: 'irr-2', x: 156, y: 40, width: 260, height: 80 },
      { ...createRectNode(2), id: 'irr-3', x: 40, y: 136, width: 100, height: 80 },
      { ...createRectNode(3), id: 'irr-4', x: 156, y: 136, width: 260, height: 80 },
    ];
    const irrTree = inferSpatialLayoutTree(irrCards);
    expect(irrTree.kind).not.toBe('grid');
    expect(irrTree.kind).toBe('flex');

    // 5. shouldPromoteChildToFillWidth refuses aspectRatioLocked shapes and Freeform Groups
    const lockedRatioRect: RectNode = {
      ...createRectNode(0),
      id: 'ar-rect',
      x: 40,
      y: 40,
      width: 300,
      height: 150,
      aspectRatioLocked: true,
    };
    const ffGrp: GroupNode = {
      id: 'ff-grp-no-fill',
      type: 'group',
      name: 'Art',
      x: 40,
      y: 40,
      width: 300,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const parentBounds = { x: 40, y: 40, width: 300, height: 300 };
    expect(shouldPromoteChildToFillWidth(lockedRatioRect, 'column', parentBounds, 2, true)).toBe(false);
    expect(shouldPromoteChildToFillWidth(ffGrp, 'column', parentBounds, 2, true)).toBe(false);

    // 6. Stronger Visual Inspector catches fill mutation, rotation mutation, and inverted Z-order!
    const vContainer = { ...createFrameNode(0, 0, 300, 200), id: 'vi-c' };
    const vImg: RectNode = { ...createRectNode(0), id: 'vi-bg', parentId: 'vi-c', x: 20, y: 20, width: 200, height: 140, rotation: 15 };
    const vTxt: TextNode = { ...baseText, id: 'vi-txt', parentId: 'vi-c', x: 40, y: 60, width: 140, height: 28, text: 'Keep Me' };

    const mutatedStyleReport = inspectAutoLayoutConstruction(
      vContainer,
      [vImg, vTxt],
      [vContainer, vImg, { ...vTxt, text: 'Tampered!' }],
      4,
    );
    expect(mutatedStyleReport.passed).toBe(false);
    expect(mutatedStyleReport.visualPropertiesPreserved).toBe(false);

    const mutatedRotReport = inspectAutoLayoutConstruction(
      vContainer,
      [vImg, vTxt],
      [vContainer, { ...vImg, rotation: 0 }, vTxt],
      4,
    );
    expect(mutatedRotReport.passed).toBe(false);
    expect(mutatedRotReport.visualPropertiesPreserved).toBe(false);

    const invertedZReport = inspectAutoLayoutConstruction(
      vContainer,
      [vImg, vTxt],
      [vContainer, vTxt, vImg], // Z-order inverted for overlapping pair!
      4,
    );
    expect(invertedZReport.passed).toBe(false);
    expect(invertedZReport.zOrderPreserved).toBe(false);

    // 7. Fail-closed commit validation rejects tampered payloads (missing descendant, colliding synthesized ID, parent cycle)
    const grpA: GroupNode = {
      id: 't-grp',
      type: 'group',
      name: 'Sub',
      x: 40,
      y: 40,
      width: 100,
      height: 40,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const grpChild: RectNode = { ...createRectNode(0), id: 't-child', parentId: 't-grp', x: 45, y: 45, width: 40, height: 30 };
    const sibB: RectNode = { ...createRectNode(1), id: 't-sib', x: 156, y: 40, width: 100, height: 40 };
    const tamperNodes: DesignNode[] = [grpA, grpChild, sibB];
    const validPlan = planStructuredLayoutFromSelection(tamperNodes, ['t-grp', 't-sib'], {
      rootContainerType: 'group',
    })!;
    expect(validateStructuredSelectionCommit(tamperNodes, validPlan).ok).toBe(true);

    // Tamper 1: drop descendant `t-child`
    const droppedChildPlan = {
      ...validPlan,
      previewNodes: validPlan.previewNodes.filter((n) => n.id !== 't-child'),
    };
    const dropCheck = validateStructuredSelectionCommit(tamperNodes, droppedChildPlan);
    expect(dropCheck.ok).toBe(false);
    if (!dropCheck.ok) expect(dropCheck.code).toBe('INVALID_PLAN');

    // Tamper 2: inject parent cycle (root points to its own child)
    const cyclePlan = {
      ...validPlan,
      previewNodes: validPlan.previewNodes.map((n) =>
        n.id === validPlan.rootContainerId ? { ...n, parentId: 't-sib' } : n,
      ),
    };
    const cycleCheck = validateStructuredSelectionCommit(tamperNodes, cyclePlan);
    expect(cycleCheck.ok).toBe(false);
    if (!cycleCheck.ok) expect(cycleCheck.code).toBe('INVALID_PLAN');

    // 8. `.flop` serialization round-trip with `structuredOrigin` + legacy `.flop` without `structuredOrigin`
    const flopProject = createInitialProject();
    getActivePage(flopProject).document.nodes = tamperNodes;
    const flopStore = createCanonicalEditorStore(createEditorState(flopProject));
    const flopClient = createMainCanvasCommandClient(flopStore);
    expect(
      flopClient.constructStructuredLayoutFromSelection(['t-grp', 't-sib'], {
        rootContainerType: 'group',
      }).status,
    ).toBe('applied');

    const serialized = JSON.stringify(flopStore.getSnapshot().editorState.project);
    const reloaded = requireValidProject(JSON.parse(serialized));
    expect(JSON.stringify(reloaded)).toBe(serialized);
    const reloadedGroup = reloaded.pages[0].document.nodes.find((n) => n.type === 'group' && !n.parentId)!;
    expect(reloadedGroup.layout?.structuredOrigin).toBe('flex');

    // Legacy .flop without structuredOrigin stays 100% valid
    const legacyClone = JSON.parse(serialized);
    const legacyG = legacyClone.pages[0].document.nodes.find((n: DesignNode) => n.id === reloadedGroup.id);
    delete legacyG.layout.structuredOrigin;
    expect(() => requireValidProject(legacyClone)).not.toThrow();
  });
});

describe('Layer Panel Drag-and-Drop into Flex — Freeform-to-Structured Trigger (6A–6E)', () => {
  const makeColumnFlex = (id: string, width = 520, height = 560, gap = 16, pad = 20): FrameNode => ({
    ...createFrameNode(40, 40, width, height),
    id,
    name: 'Main Flex Stack',
    layout: {
      mode: 'flex',
      direction: 'column',
      wrap: 'nowrap',
      justifyContent: 'start',
      alignItems: 'start',
      gap,
      padding: { top: pad, right: pad, bottom: pad, left: pad },
    },
  });

  it('6B-1: Dragging multiple loose Freeform layers (Title + 2 side-by-side buttons) into an existing Flex Column builds a real nested Row Flex, preserves existing children, and supports 1-step Undo/Redo', () => {
    const baseText = createTextNode(0);
    const mainFlex = makeColumnFlex('flex-col');
    const existingHeader: RectNode = {
      ...createRectNode(0),
      id: 'existing-header',
      name: 'Existing Header',
      parentId: 'flex-col',
      x: 60,
      y: 60,
      width: 300,
      height: 44,
    };
    const ffTitle: TextNode = {
      ...baseText,
      id: 'ff-title',
      name: 'Card Title',
      x: 620,
      y: 120,
      width: 240,
      height: 32,
      text: 'Card Title',
      style: { ...baseText.style, fontSize: 24, fontWeight: 700 },
    };
    const ffBtnL: RectNode = {
      ...createRectNode(1),
      id: 'ff-btn-l',
      name: 'Btn Left',
      x: 620,
      y: 168,
      width: 120,
      height: 40,
    };
    const ffBtnR: RectNode = {
      ...createRectNode(2),
      id: 'ff-btn-r',
      name: 'Btn Right',
      x: 756,
      y: 168,
      width: 120,
      height: 40,
    };

    const project = createInitialProject();
    getActivePage(project).document.nodes = [mainFlex, existingHeader, ffTitle, ffBtnL, ffBtnR];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const dropRes = client.moveLayers(['ff-title', 'ff-btn-l', 'ff-btn-r'], 'flex-col', 'inside');
    expect(dropRes.status).toBe('applied');
    // Atomic 1-step transaction
    expect(store.getSnapshot().editorState.past.length).toBe(1);

    const after = store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(after);
    // Zero position: 'absolute' shortcuts anywhere
    expect(after.some((n) => n.layoutChild?.position === 'absolute')).toBe(false);

    // Existing Header stays intact inside Main Flex Stack
    expect(after.find((n) => n.id === 'existing-header')?.parentId).toBe('flex-col');
    // Card Title becomes direct child of Column Flex (no redundant Column-in-Column wrapper!)
    expect(after.find((n) => n.id === 'ff-title')?.parentId).toBe('flex-col');
    // Btn Left + Btn Right share a synthesized nested Row Flex with active gap=16
    const btnLAfter = after.find((n) => n.id === 'ff-btn-l')!;
    const btnRAfter = after.find((n) => n.id === 'ff-btn-r')!;
    expect(btnLAfter.parentId).toBe(btnRAfter.parentId);
    expect(btnLAfter.parentId).not.toBe('flex-col');
    const rowWrapper = after.find((n) => n.id === btnLAfter.parentId)!;
    expect(rowWrapper.parentId).toBe('flex-col');
    expect(rowWrapper.layout?.mode).toBe('flex');
    expect(rowWrapper.layout?.direction).toBe('row');
    expect(rowWrapper.layout?.gap).toBe(16);
    expect(Math.round(btnRAfter.x - (btnLAfter.x + btnLAfter.width))).toBe(16);
    expect(Math.round(btnLAfter.y)).toBe(Math.round(btnRAfter.y));

    // 1-step Undo restores exact original pre-drop state; 1-step Redo restores nested Flex
    expect(client.undo().status).toBe('applied');
    const undone = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(undone.length).toBe(5);
    expect(undone.find((n) => n.id === 'ff-btn-l')?.parentId).toBeUndefined();
    expect(undone.find((n) => n.id === 'ff-btn-l')?.x).toBe(620);

    expect(client.redo().status).toBe('applied');
    const redone = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(redone.find((n) => n.id === 'ff-btn-l')?.parentId).toBe(rowWrapper.id);
  });

  it('6B-2: Dragging a plain Freeform GroupNode (from Ctrl+G), a padded Freeform FrameNode (nested Flex), and a 2x2 Grid FrameNode into Flex converts their internal layout cleanly with real Gap & Padding', () => {
    const baseText = createTextNode(0);

    // 1. Plain Group created by groupLayers() -> verify layout === undefined -> drag into Flex -> STAYS plain GroupNode (NEVER turned into Flex/Grid!)
    const mainFlex = makeColumnFlex('flex-col');
    const g1: RectNode = { ...createRectNode(0), id: 'grp-b1', x: 600, y: 80, width: 110, height: 40 };
    const g2: RectNode = { ...createRectNode(1), id: 'grp-b2', x: 726, y: 80, width: 110, height: 40 };

    const p1 = createInitialProject();
    getActivePage(p1).document.nodes = [mainFlex, g1, g2];
    const s1 = createCanonicalEditorStore(createEditorState(p1));
    const c1 = createMainCanvasCommandClient(s1);

    expect(c1.groupLayers(['grp-b1', 'grp-b2']).status).toBe('applied');
    const groupId = s1.getSnapshot().editorState.selectedNodeIds[0];
    expect(s1.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === groupId)?.layout).toBeUndefined();

    expect(c1.moveLayers([groupId], 'flex-col', 'inside').status).toBe('applied');
    const afterGroupDrop = s1.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(afterGroupDrop);
    const movedGroup = afterGroupDrop.find((n) => n.id === groupId)!;
    expect(movedGroup.type).toBe('group');
    expect(movedGroup.parentId).toBe('flex-col');
    expect(movedGroup.layout).toBeUndefined();
    // Undo restores plain Group outside Flex with layout === undefined!
    expect(c1.undo().status).toBe('applied');
    const undoneGroup = s1.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === groupId)!;
    expect(undoneGroup.parentId).toBeUndefined();
    expect(undoneGroup.layout).toBeUndefined();

    // 2. Freeform Frame with real 16px padding + Title + 2 side-by-side buttons -> converts to padded Column Flex + inner Row Flex!
    const cardFrame: FrameNode = { ...createFrameNode(600, 60, 288, 120), id: 'ff-card', name: 'Freeform Card' };
    const cardTitle: TextNode = { ...baseText, id: 'fc-title', parentId: 'ff-card', x: 616, y: 76, width: 200, height: 28, text: 'Card Head' };
    const cardB1: RectNode = { ...createRectNode(0), id: 'fc-b1', parentId: 'ff-card', x: 616, y: 120, width: 120, height: 44 };
    const cardB2: RectNode = { ...createRectNode(1), id: 'fc-b2', parentId: 'ff-card', x: 752, y: 120, width: 120, height: 44 };
    const p2 = createInitialProject();
    getActivePage(p2).document.nodes = [makeColumnFlex('flex-col'), cardFrame, cardTitle, cardB1, cardB2];
    const s2 = createCanonicalEditorStore(createEditorState(p2));
    const c2 = createMainCanvasCommandClient(s2);

    expect(c2.moveLayers(['ff-card'], 'flex-col', 'inside').status).toBe('applied');
    const afterCard = s2.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(afterCard);
    const convertedCard = afterCard.find((n) => n.id === 'ff-card')!;
    expect(convertedCard.parentId).toBe('flex-col');
    expect(convertedCard.layout?.mode).toBe('flex');
    expect(convertedCard.layout?.direction).toBe('column');
    expect(convertedCard.layout?.gap).toBe(16);
    expect(convertedCard.layout?.padding).toEqual({ top: 16, right: 16, bottom: 16, left: 16 });
    const fcB1After = afterCard.find((n) => n.id === 'fc-b1')!;
    const fcB2After = afterCard.find((n) => n.id === 'fc-b2')!;
    expect(fcB1After.parentId).toBe(fcB2After.parentId);
    const innerRow = afterCard.find((n) => n.id === fcB1After.parentId)!;
    expect(innerRow.parentId).toBe('ff-card');
    expect(innerRow.layout?.mode).toBe('flex');
    expect(innerRow.layout?.direction).toBe('row');
    expect(innerRow.layout?.gap).toBe(16);

    // 3. Freeform 2x2 uniform card Frame -> converts to active Grid (2 columns, gap=16, padding=12) inside Flex!
    const gridFrame: FrameNode = { ...createFrameNode(600, 60, 240, 200), id: 'ff-grid-card', name: 'Freeform 2x2' };
    const gc1: RectNode = { ...createRectNode(0), id: 'gc-1', parentId: 'ff-grid-card', x: 612, y: 72, width: 100, height: 80 };
    const gc2: RectNode = { ...createRectNode(1), id: 'gc-2', parentId: 'ff-grid-card', x: 728, y: 72, width: 100, height: 80 };
    const gc3: RectNode = { ...createRectNode(2), id: 'gc-3', parentId: 'ff-grid-card', x: 612, y: 168, width: 100, height: 80 };
    const gc4: RectNode = { ...createRectNode(3), id: 'gc-4', parentId: 'ff-grid-card', x: 728, y: 168, width: 100, height: 80 };
    const p3 = createInitialProject();
    getActivePage(p3).document.nodes = [makeColumnFlex('flex-col'), gridFrame, gc1, gc2, gc3, gc4];
    const s3 = createCanonicalEditorStore(createEditorState(p3));
    const c3 = createMainCanvasCommandClient(s3);

    expect(c3.moveLayers(['ff-grid-card'], 'flex-col', 'inside').status).toBe('applied');
    const afterGrid = s3.getSnapshot().editorState.project.pages[0].document.nodes;
    const convertedGrid = afterGrid.find((n) => n.id === 'ff-grid-card')!;
    expect(convertedGrid.parentId).toBe('flex-col');
    expect(convertedGrid.layout?.mode).toBe('grid');
    expect(convertedGrid.layout?.gridColumns).toBe(2);
    expect(convertedGrid.layout?.columnGap).toBe(16);
    expect(convertedGrid.layout?.rowGap).toBe(16);
    expect(convertedGrid.layout?.padding).toEqual({ top: 12, right: 12, bottom: 12, left: 12 });
  });

  it('6B-3: Partial overlap + siblings creates a local Overlay ONLY for the overlapping pair (never whole-container Overlay), and ambiguous diagonal drop stays local Freeform with zero position:absolute shortcuts', () => {
    const baseText = createTextNode(0);

    // 1. Partial overlap (cardBg + cornerBadge) + normal sibling (captionBelow)
    const cardBg: RectNode = { ...createRectNode(0), id: 'po-bg', x: 600, y: 60, width: 220, height: 140 };
    const badge: RectNode = { ...createRectNode(1), id: 'po-badge', name: 'New Badge', x: 760, y: 56, width: 52, height: 24 };
    const caption: TextNode = { ...baseText, id: 'po-cap', x: 600, y: 216, width: 220, height: 28, text: 'Product Title' };

    const p1 = createInitialProject();
    getActivePage(p1).document.nodes = [makeColumnFlex('flex-col'), cardBg, badge, caption];
    const s1 = createCanonicalEditorStore(createEditorState(p1));
    const c1 = createMainCanvasCommandClient(s1);

    expect(c1.moveLayers(['po-bg', 'po-badge', 'po-cap'], 'flex-col', 'inside').status).toBe('applied');
    const afterPo = s1.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(afterPo);
    expect(afterPo.some((n) => n.layoutChild?.position === 'absolute')).toBe(false);

    // Caption stays a direct Flex flow child of flex-col (NOT swallowed into Overlay!)
    expect(afterPo.find((n) => n.id === 'po-cap')?.parentId).toBe('flex-col');
    // Only bg + badge share the local Overlay wrapper
    const bgAfter = afterPo.find((n) => n.id === 'po-bg')!;
    const badgeAfter = afterPo.find((n) => n.id === 'po-badge')!;
    expect(bgAfter.parentId).toBe(badgeAfter.parentId);
    expect(bgAfter.parentId).not.toBe('flex-col');
    const overlayWrapper = afterPo.find((n) => n.id === bgAfter.parentId)!;
    expect(overlayWrapper.parentId).toBe('flex-col');
    expect(overlayWrapper.layout?.mode).toBe('none');
    expect(overlayWrapper.layout?.structuredOrigin).toBe('overlay');

    // 2. Ambiguous diagonal pair -> local Freeform wrapper, leaves keep pre-move layoutChild undefined
    const d1: RectNode = { ...createRectNode(0), id: 'amb-1', x: 600, y: 60, width: 80, height: 40 };
    const d2: RectNode = { ...createRectNode(1), id: 'amb-2', x: 780, y: 180, width: 80, height: 40 };
    const p2 = createInitialProject();
    getActivePage(p2).document.nodes = [makeColumnFlex('flex-col'), d1, d2];
    const s2 = createCanonicalEditorStore(createEditorState(p2));
    const c2 = createMainCanvasCommandClient(s2);

    expect(c2.moveLayers(['amb-1', 'amb-2'], 'flex-col', 'inside').status).toBe('applied');
    const afterAmb = s2.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterAmb.some((n) => n.layoutChild?.position === 'absolute')).toBe(false);
    const amb1 = afterAmb.find((n) => n.id === 'amb-1')!;
    const amb2 = afterAmb.find((n) => n.id === 'amb-2')!;
    expect(amb1.parentId).toBe(amb2.parentId);
    expect(amb1.layoutChild).toBeUndefined();
    expect(amb2.layoutChild).toBeUndefined();
    const ffWrapper = afterAmb.find((n) => n.id === amb1.parentId)!;
    expect(ffWrapper.layout?.mode).toBe('none');
    expect(ffWrapper.layout?.structuredOrigin).toBe('freeform');
  });

  it('6C: ComponentInstanceNode (with Freeform master) dragged into Flex stays intact as component-instance (never unpacked), structures into nested Flex when paired, and works inside Component Canvas', () => {
    const baseText = createTextNode(0);
    const nowIso = new Date().toISOString();

    const makeProjectWithFreeformComponent = () => {
      const project = createInitialProject();
      project.components = [
        {
          id: 'comp-freeform-card',
          name: 'Freeform Card Component',
          document: {
            ...createEmptyDocument('Freeform Card Component', 180, 96),
            nodes: [
              { ...createRectNode(0), id: 'master-bg', x: 0, y: 0, width: 180, height: 96 },
              { ...baseText, id: 'master-title', x: 16, y: 16, width: 148, height: 24, text: 'Card Title' },
              { ...createRectNode(1), id: 'master-cta', x: 16, y: 52, width: 92, height: 28 },
            ],
          },
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ];
      return project;
    };

    // 1. Single ComponentInstanceNode dragged into Column Flex -> stays intact component-instance!
    const p1 = makeProjectWithFreeformComponent();
    const instSingle: ComponentInstanceNode = {
      id: 'inst-1',
      type: 'component-instance',
      name: 'Pricing Card',
      componentId: 'comp-freeform-card',
      x: 620,
      y: 80,
      width: 180,
      height: 96,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: { 'master-title': { text: 'Pro Plan' } },
    };
    const existingTop: RectNode = { ...createRectNode(0), id: 'top-bar', parentId: 'flex-col', x: 60, y: 60, width: 320, height: 40 };
    getActivePage(p1).document.nodes = [makeColumnFlex('flex-col'), existingTop, instSingle];
    const s1 = createCanonicalEditorStore(createEditorState(p1));
    const c1 = createMainCanvasCommandClient(s1);

    expect(c1.moveLayers(['inst-1'], 'flex-col', 'inside').status).toBe('applied');
    const after1 = s1.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(after1);
    const movedInst = after1.find((n) => n.id === 'inst-1') as ComponentInstanceNode;
    expect(movedInst.type).toBe('component-instance');
    expect(movedInst.componentId).toBe('comp-freeform-card');
    expect(movedInst.overrides).toEqual({ 'master-title': { text: 'Pro Plan' } });
    expect(movedInst.parentId).toBe('flex-col');
    // Master layers NEVER leaked/unpacked into page layers!
    expect(after1.some((n) => n.id.startsWith('master-'))).toBe(false);
    // Positioned cleanly by Flex Column solver: x = 40+20 = 60, y = 40+20+40+16 = 116
    expect(Math.round(movedInst.x)).toBe(60);
    expect(Math.round(movedInst.y)).toBe(116);

    // 2. Two side-by-side ComponentInstanceNodes dragged into Column Flex -> nested Row Flex with both instances intact!
    const p2 = makeProjectWithFreeformComponent();
    const instA: ComponentInstanceNode = { ...instSingle, id: 'inst-a', name: 'Card A', x: 620, y: 80, width: 180, height: 96 };
    const instB: ComponentInstanceNode = { ...instSingle, id: 'inst-b', name: 'Card B', x: 816, y: 80, width: 180, height: 96 };
    getActivePage(p2).document.nodes = [makeColumnFlex('flex-col'), instA, instB];
    const s2 = createCanonicalEditorStore(createEditorState(p2));
    const c2 = createMainCanvasCommandClient(s2);

    expect(c2.moveLayers(['inst-a', 'inst-b'], 'flex-col', 'inside').status).toBe('applied');
    const after2 = s2.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(after2);
    const aOut = after2.find((n) => n.id === 'inst-a') as ComponentInstanceNode;
    const bOut = after2.find((n) => n.id === 'inst-b') as ComponentInstanceNode;
    expect(aOut.type).toBe('component-instance');
    expect(bOut.type).toBe('component-instance');
    expect(aOut.parentId).toBe(bOut.parentId);
    const compRow = after2.find((n) => n.id === aOut.parentId)!;
    expect(compRow.parentId).toBe('flex-col');
    expect(compRow.layout?.mode).toBe('flex');
    expect(compRow.layout?.direction).toBe('row');
    expect(compRow.layout?.gap).toBe(16);
    expect(after2.some((n) => n.id.startsWith('master-'))).toBe(false);

    // 3. Component Canvas: dragging 2 side-by-side Freeform rects into a Column Flex builds nested Row Flex
    const compProject = createInitialProject();
    const compClient = createComponentCanvasCommandClient(
      createCanonicalEditorStore(createEditorState(compProject), { workspace: 'component' }),
    );
    const ccFlex = makeColumnFlex('cc-flex', 400, 300);
    const ccR1: RectNode = { ...createRectNode(0), id: 'cc-r1', x: 480, y: 60, width: 100, height: 36 };
    const ccR2: RectNode = { ...createRectNode(1), id: 'cc-r2', x: 596, y: 60, width: 100, height: 36 };
    expect(compClient.createNodes([ccFlex, ccR1, ccR2]).status).toBe('applied');
    expect(compClient.moveLayers(['cc-r1', 'cc-r2'], 'cc-flex', 'inside').status).toBe('applied');
    const ccAfter = compClient.getActiveAstView().getPaintOrder();
    const ccR1Out = ccAfter.find((n) => n.id === 'cc-r1')!;
    const ccR2Out = ccAfter.find((n) => n.id === 'cc-r2')!;
    expect(ccR1Out.parentId).toBe(ccR2Out.parentId);
    const ccRow = ccAfter.find((n) => n.id === ccR1Out.parentId)!;
    expect(ccRow.layout?.mode).toBe('flex');
    expect(ccRow.layout?.direction).toBe('row');
    expect(ccRow.layout?.gap).toBe(16);
  });

  it('6D: Gap and Padding on resulting Flex and Nested Flex are genuinely active — mutating Gap/Padding recalculates real canvas coordinates + supports Undo/Redo', () => {
    const mainFlex = makeColumnFlex('flex-col', 520, 420, 16, 20);
    const r1: RectNode = { ...createRectNode(0), id: 'gp-1', x: 600, y: 80, width: 100, height: 40 };
    const r2: RectNode = { ...createRectNode(1), id: 'gp-2', x: 716, y: 80, width: 100, height: 40 };
    const r3: RectNode = { ...createRectNode(2), id: 'gp-3', x: 600, y: 136, width: 216, height: 40 };

    const project = createInitialProject();
    getActivePage(project).document.nodes = [mainFlex, r1, r2, r3];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    expect(client.moveLayers(['gp-1', 'gp-2', 'gp-3'], 'flex-col', 'inside').status).toBe('applied');
    const afterDrop = store.getSnapshot().editorState.project.pages[0].document.nodes;
    const rowId = afterDrop.find((n) => n.id === 'gp-1')!.parentId!;
    const rowBefore = afterDrop.find((n) => n.id === rowId)!;
    const r3Before = afterDrop.find((n) => n.id === 'gp-3')!;
    expect(Math.round(rowBefore.x)).toBe(60); // 40 + pad 20
    expect(Math.round(rowBefore.y)).toBe(60);
    expect(Math.round(r3Before.y)).toBe(116); // 60 + 40 + gap 16

    // Edit Main Flex gap (16 -> 32) and padding (20 -> 36) like Inspector commitContainerLayout
    const flexNode = afterDrop.find((n) => n.id === 'flex-col')!;
    const mutatedNodes = applyAutoLayoutToNodes(
      afterDrop.map((n) =>
        n.id === 'flex-col' && n.layout
          ? {
              ...n,
              layout: {
                ...n.layout,
                gap: 32,
                padding: { top: 36, right: 36, bottom: 36, left: 36 },
              },
            }
          : n,
      ),
      'flex-col',
    );
    const changedNodes = mutatedNodes.filter(
      (n) => n.id === flexNode.id || n.parentId === 'flex-col' || n.parentId === rowId,
    );
    expect(
      client.replaceNodes(
        changedNodes.map((n) => n.id),
        changedNodes,
        'Update Flex gap & padding',
      ).status,
    ).toBe('applied');

    const afterEdit = store.getSnapshot().editorState.project.pages[0].document.nodes;
    const rowAfter = afterEdit.find((n) => n.id === rowId)!;
    const r3After = afterEdit.find((n) => n.id === 'gp-3')!;
    expect(Math.round(rowAfter.x)).toBe(76); // 40 + pad 36 (+16px)
    expect(Math.round(rowAfter.y)).toBe(76);
    expect(Math.round(r3After.y)).toBe(148); // 76 + 40 + gap 32 (+32px)

    // Edit nested Row Flex gap (16 -> 28)
    const afterRowEdit = applyAutoLayoutToNodes(
      afterEdit.map((n) =>
        n.id === rowId && n.layout ? { ...n, layout: { ...n.layout, gap: 28 } } : n,
      ),
      rowId,
    );
    const r1Nested = afterRowEdit.find((n) => n.id === 'gp-1')!;
    const r2Nested = afterRowEdit.find((n) => n.id === 'gp-2')!;
    expect(Math.round(r2Nested.x - (r1Nested.x + r1Nested.width))).toBe(28);

    // Undo restores previous Main Flex gap/padding coordinates
    expect(client.undo().status).toBe('applied');
    const afterUndo = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(Math.round(afterUndo.find((n) => n.id === rowId)!.x)).toBe(60);
    expect(Math.round(afterUndo.find((n) => n.id === 'gp-3')!.y)).toBe(116);
  });

  it('6E: Regressions — mixed text typography never shrinks, non-Flex drag is completely unchanged, overflowing drop rejects atomically, and .flop round-trips cleanly', () => {
    const baseText = createTextNode(0);

    // 1. Mixed text typography & manual widths are preserved (never silently shrunk!)
    const h1: TextNode = {
      ...baseText,
      id: 'tx-h1',
      x: 620,
      y: 60,
      width: 300,
      height: 44,
      text: 'Hero Headline',
      style: { ...baseText.style, fontSize: 32, fontWeight: 700, lineHeight: 1.2 },
    };
    const body: TextNode = {
      ...baseText,
      id: 'tx-body',
      x: 620,
      y: 120,
      width: 320,
      height: 48,
      text: 'Supporting body paragraph copy.',
      style: { ...baseText.style, fontSize: 14, fontWeight: 400, lineHeight: 1.5 },
    };
    const p1 = createInitialProject();
    getActivePage(p1).document.nodes = [makeColumnFlex('flex-col'), h1, body];
    const s1 = createCanonicalEditorStore(createEditorState(p1));
    const c1 = createMainCanvasCommandClient(s1);

    expect(c1.moveLayers(['tx-h1', 'tx-body'], 'flex-col', 'inside').status).toBe('applied');
    const afterTx = s1.getSnapshot().editorState.project.pages[0].document.nodes;
    const h1Out = afterTx.find((n) => n.id === 'tx-h1') as TextNode;
    const bodyOut = afterTx.find((n) => n.id === 'tx-body') as TextNode;
    expect(h1Out.style.fontSize).toBe(32);
    expect(h1Out.style.fontWeight).toBe(700);
    expect(h1Out.width).toBe(300);
    expect(bodyOut.style.fontSize).toBe(14);
    expect(bodyOut.width).toBe(320);

    // 2. Drop into plain GroupNode or before/after a Freeform Frame -> ZERO inference, ZERO wrappers, exact coordinates preserved
    const plainGroup: GroupNode = {
      id: 'plain-group',
      type: 'group',
      name: 'Plain Group',
      x: 40,
      y: 40,
      width: 480,
      height: 300,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const nf1: RectNode = { ...createRectNode(0), id: 'nf-1', x: 600, y: 80, width: 100, height: 40 };
    const nf2: RectNode = { ...createRectNode(1), id: 'nf-2', x: 716, y: 80, width: 100, height: 40 };
    const p2 = createInitialProject();
    getActivePage(p2).document.nodes = [plainGroup, nf1, nf2];
    const s2 = createCanonicalEditorStore(createEditorState(p2));
    const c2 = createMainCanvasCommandClient(s2);

    expect(c2.moveLayers(['nf-1', 'nf-2'], 'plain-group', 'inside').status).toBe('applied');
    const afterPlainGroup = s2.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterPlainGroup.length).toBe(3); // zero synthesized wrappers
    expect(afterPlainGroup.find((n) => n.id === 'plain-group')?.layout).toBeUndefined();
    expect(afterPlainGroup.find((n) => n.id === 'nf-1')?.parentId).toBe('plain-group');
    expect(afterPlainGroup.find((n) => n.id === 'nf-2')?.parentId).toBe('plain-group');
    expect(afterPlainGroup.find((n) => n.id === 'nf-1')?.x).toBe(600);
    expect(afterPlainGroup.find((n) => n.id === 'nf-2')?.x).toBe(716);

    // 3. Oversized wide drop into narrow fixed Flex container -> rejected atomically with zero mutation
    const narrowFlex = makeColumnFlex('narrow-flex', 180, 200, 16, 20); // inner width = 140
    const wideA: RectNode = { ...createRectNode(0), id: 'wa', x: 500, y: 60, width: 120, height: 40 };
    const wideB: RectNode = { ...createRectNode(1), id: 'wb', x: 636, y: 60, width: 120, height: 40 }; // row width = 256 > 140!
    const p3 = createInitialProject();
    getActivePage(p3).document.nodes = [narrowFlex, wideA, wideB];
    const s3 = createCanonicalEditorStore(createEditorState(p3));
    const c3 = createMainCanvasCommandClient(s3);
    const beforeNarrowJson = JSON.stringify(s3.getSnapshot().editorState.project.pages[0].document.nodes);
    const revBeforeNarrow = s3.getSnapshot().projectRevision;

    const rejectRes = c3.moveLayers(['wa', 'wb'], 'narrow-flex', 'inside');
    expect(rejectRes.status).toBe('rejected');
    expect(s3.getSnapshot().projectRevision).toBe(revBeforeNarrow);
    expect(JSON.stringify(s3.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeNarrowJson);

    // 4. `.flop` serialization round-trip preserves Flex drop result cleanly
    const serialized = JSON.stringify(s1.getSnapshot().editorState.project);
    const reloaded = requireValidProject(JSON.parse(serialized));
    expect(JSON.stringify(reloaded)).toBe(serialized);
  });
});

describe('Freeform-to-Structured V2 — Automatic Freeform Frame Inference & Recursive Frame Generation (7A–7K)', () => {
  const makeFreeformFrame = (id: string, x = 40, y = 40, width = 640, height = 560): FrameNode => {
    const f = createFrameNode(x, y, width, height, { name: `Freeform ${id}` });
    return { ...f, id };
  };

  it('V2-A/B: Dropping Freeform objects inside a Freeform Frame (layout===undefined) automatically infers Stack Row and Stack Column — both inside-placed, outside-dragged, and incremental drops', () => {
    // 1. Inside-placed Row (3 buttons inside Freeform Frame -> Stack Row, gap=16, uniform pad=20)
    const rowFrame = makeFreeformFrame('ff-row', 40, 40, 500, 160);
    expect(rowFrame.layout).toBeUndefined();
    const r1: RectNode = { ...createRectNode(0), id: 'r-1', x: 60, y: 60, width: 100, height: 40 };
    const r2: RectNode = { ...createRectNode(1), id: 'r-2', x: 176, y: 60, width: 100, height: 40 };
    const r3: RectNode = { ...createRectNode(2), id: 'r-3', x: 292, y: 60, width: 100, height: 40 };

    const pRow = createInitialProject();
    getActivePage(pRow).document.nodes = [rowFrame, r1, r2, r3];
    const sRow = createCanonicalEditorStore(createEditorState(pRow));
    const cRow = createMainCanvasCommandClient(sRow);

    expect(cRow.moveLayers(['r-1', 'r-2', 'r-3'], 'ff-row', 'inside').status).toBe('applied');
    expect(sRow.getSnapshot().editorState.past.length).toBe(1);
    const afterRow = sRow.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(afterRow);
    expect(afterRow.length).toBe(4); // 0 unnecessary child Frames
    const solvedRowFrame = afterRow.find((n) => n.id === 'ff-row')!;
    expect(solvedRowFrame.layout?.mode).toBe('flex');
    expect(solvedRowFrame.layout?.direction).toBe('row');
    expect(solvedRowFrame.layout?.gap).toBe(16);
    expect(solvedRowFrame.layout?.padding).toEqual({ top: 20, right: 20, bottom: 20, left: 20 });
    assertGlobalGeometryPreserved([r1, r2, r3], afterRow, ['r-1', 'r-2', 'r-3'], 0.5);

    // 1-step Undo restores Freeform Frame (layout === undefined)!
    expect(cRow.undo().status).toBe('applied');
    expect(sRow.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'ff-row')?.layout).toBeUndefined();
    expect(cRow.redo().status).toBe('applied');
    expect(sRow.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'ff-row')?.layout?.direction).toBe('row');

    // 2. Outside-dragged Column into empty Freeform Frame -> Stack Column, gap=14, uniform pad=20
    const colFrame = makeFreeformFrame('ff-col', 40, 40, 360, 320);
    const c1: RectNode = { ...createRectNode(0), id: 'c-1', x: 520, y: 80, width: 220, height: 40 };
    const c2: RectNode = { ...createRectNode(1), id: 'c-2', x: 520, y: 134, width: 220, height: 40 };
    const c3: RectNode = { ...createRectNode(2), id: 'c-3', x: 520, y: 188, width: 220, height: 40 };

    const pCol = createInitialProject();
    getActivePage(pCol).document.nodes = [colFrame, c1, c2, c3];
    const sCol = createCanonicalEditorStore(createEditorState(pCol));
    const cCol = createMainCanvasCommandClient(sCol);

    expect(cCol.moveLayers(['c-1', 'c-2', 'c-3'], 'ff-col', 'inside').status).toBe('applied');
    const afterCol = sCol.getSnapshot().editorState.project.pages[0].document.nodes;
    const solvedColFrame = afterCol.find((n) => n.id === 'ff-col')!;
    expect(solvedColFrame.layout?.mode).toBe('flex');
    expect(solvedColFrame.layout?.direction).toBe('column');
    expect(solvedColFrame.layout?.gap).toBe(14);
    expect(solvedColFrame.layout?.padding).toEqual({ top: 20, right: 20, bottom: 20, left: 20 });
    expect(Math.round(afterCol.find((n) => n.id === 'c-1')!.x)).toBe(60);
    expect(Math.round(afterCol.find((n) => n.id === 'c-2')!.y - (afterCol.find((n) => n.id === 'c-1')!.y + 40))).toBe(14);

    // 3. Incremental drop: Freeform Frame already has 1 child -> dropping 2nd item analyzes ALL children -> becomes Stack Row!
    const incFrame = makeFreeformFrame('ff-inc', 40, 40, 420, 140);
    const existingItem: RectNode = { ...createRectNode(0), id: 'inc-1', parentId: 'ff-inc', x: 60, y: 60, width: 120, height: 40 };
    const newItem: RectNode = { ...createRectNode(1), id: 'inc-2', x: 196, y: 60, width: 120, height: 40 };

    const pInc = createInitialProject();
    getActivePage(pInc).document.nodes = [incFrame, existingItem, newItem];
    const sInc = createCanonicalEditorStore(createEditorState(pInc));
    const cInc = createMainCanvasCommandClient(sInc);

    expect(cInc.moveLayers(['inc-2'], 'ff-inc', 'inside').status).toBe('applied');
    const afterInc = sInc.getSnapshot().editorState.project.pages[0].document.nodes;
    const solvedInc = afterInc.find((n) => n.id === 'ff-inc')!;
    expect(solvedInc.layout?.mode).toBe('flex');
    expect(solvedInc.layout?.direction).toBe('row');
    expect(solvedInc.layout?.gap).toBe(16);
  });

  it('V2-C/D: Dropping 2x2, 3x2, 4x4, and 4x3 Freeform grids into a Freeform Frame classifies exact Grid columns/rows/gaps with ZERO child wrapper Frames', () => {
    const runGridDropTest = (cols: number, rows: number, fromOutside: boolean) => {
      const cardW = 100;
      const cardH = 80;
      const colGap = 16;
      const rowGap = 12;
      const pad = 20;
      const unionW = cols * cardW + (cols - 1) * colGap;
      const unionH = rows * cardH + (rows - 1) * rowGap;
      const frame = makeFreeformFrame(
        `grid-${cols}x${rows}`,
        40,
        40,
        unionW + pad * 2,
        unionH + pad * 2,
      );
      const originX = fromOutside ? 800 : 40 + pad;
      const originY = fromOutside ? 80 : 40 + pad;
      const cards: RectNode[] = [];
      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          cards.push({
            ...createRectNode(r * cols + c),
            id: `g-${cols}x${rows}-${r}-${c}`,
            x: originX + c * (cardW + colGap),
            y: originY + r * (cardH + rowGap),
            width: cardW,
            height: cardH,
          });
        }
      }
      const project = createInitialProject();
      getActivePage(project).document.nodes = [frame, ...cards];
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);

      expect(client.moveLayers(cards.map((c) => c.id), frame.id, 'inside').status).toBe('applied');
      const after = store.getSnapshot().editorState.project.pages[0].document.nodes;
      assertValidHierarchy(after);
      // STRICT: zero extra child Frames created (1 Frame + cols*rows cards)!
      expect(after.length).toBe(1 + cols * rows);
      const outFrame = after.find((n) => n.id === frame.id)!;
      expect(outFrame.layout?.mode).toBe('grid');
      expect(outFrame.layout?.gridColumns).toBe(cols);
      expect(outFrame.layout?.gridRows).toBe(rows);
      expect(outFrame.layout?.columnGap).toBe(colGap);
      expect(outFrame.layout?.rowGap).toBe(rowGap);
      expect(outFrame.layout?.padding).toEqual({ top: pad, right: pad, bottom: pad, left: pad });
      expect(after.some((n) => n.layoutChild?.position === 'absolute')).toBe(false);

      // Every card stays directly inside the Grid Frame
      for (const c of cards) {
        expect(after.find((n) => n.id === c.id)?.parentId).toBe(frame.id);
      }
      if (!fromOutside) {
        assertGlobalGeometryPreserved(cards, after, cards.map((c) => c.id), 0.5);
      }
    };

    runGridDropTest(2, 2, false);
    runGridDropTest(3, 2, false);
    runGridDropTest(4, 4, false);
    runGridDropTest(4, 3, false);
    // Also test 4x4 dragged from OUTSIDE into an empty Freeform Frame!
    runGridDropTest(4, 4, true);
  });

  it('V2-E: Dropping a mixed Hero composition (Title + Paragraph + 2 Buttons left, Image right) into a Freeform Frame recursively generates Stack Row -> Stack Column Frame -> Button Row Frame while keeping Image standalone', () => {
    const baseText = createTextNode(0);
    const heroFrame = makeFreeformFrame('ff-hero', 40, 40, 640, 280);

    // Realistic Hero with mixed vertical spacing (Title->Para 12px, Para->Buttons 28px) + right Image
    const title: TextNode = { ...baseText, id: 'h-title', name: 'Hero Title', x: 64, y: 64, width: 280, height: 36, text: 'Build Visual Apps', style: { ...baseText.style, fontSize: 28, fontWeight: 700 } };
    const para: TextNode = { ...baseText, id: 'h-para', name: 'Hero Body', x: 64, y: 112, width: 280, height: 48, text: 'Design freely, structure automatically.', style: { ...baseText.style, fontSize: 15, fontWeight: 400 } };
    const btn1: RectNode = { ...createRectNode(0), id: 'h-btn1', name: 'Primary CTA', x: 64, y: 188, width: 132, height: 40 };
    const btn2: RectNode = { ...createRectNode(1), id: 'h-btn2', name: 'Secondary CTA', x: 212, y: 188, width: 132, height: 40 };
    const heroImg: RectNode = { ...createRectNode(2), id: 'h-img', name: 'Hero Image', x: 376, y: 64, width: 280, height: 224 };

    const project = createInitialProject();
    getActivePage(project).document.nodes = [heroFrame, title, para, btn1, btn2, heroImg];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    expect(
      client.moveLayers(['h-title', 'h-para', 'h-btn1', 'h-btn2', 'h-img'], 'ff-hero', 'inside').status,
    ).toBe('applied');
    expect(store.getSnapshot().editorState.past.length).toBe(1);

    const after = store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(after);
    expect(after.some((n) => n.layoutChild?.position === 'absolute')).toBe(false);

    // Root Hero Frame becomes Stack Row
    const outHero = after.find((n) => n.id === 'ff-hero')!;
    expect(outHero.layout?.mode).toBe('flex');
    expect(outHero.layout?.direction).toBe('row');
    expect(outHero.layout?.gap).toBe(32);

    // Hero Image stays a direct standalone child of Root Hero Frame (no single-item wrapper!)
    expect(after.find((n) => n.id === 'h-img')?.parentId).toBe('ff-hero');

    // Left Column is a real synthesized child FrameNode (type === 'frame', Stack Column)
    const directHeroChildren = after.filter((n) => n.parentId === 'ff-hero');
    expect(directHeroChildren.length).toBe(2);
    const leftColFrame = directHeroChildren.find((n) => n.id !== 'h-img')!;
    expect(leftColFrame.type).toBe('frame');
    expect(leftColFrame.layout?.mode).toBe('flex');
    expect(leftColFrame.layout?.direction).toBe('column');

    // Two side-by-side buttons share a real synthesized child FrameNode (type === 'frame', Stack Row, gap=16)
    const b1Out = after.find((n) => n.id === 'h-btn1')!;
    const b2Out = after.find((n) => n.id === 'h-btn2')!;
    expect(b1Out.parentId).toBe(b2Out.parentId);
    const btnRowFrame = after.find((n) => n.id === b1Out.parentId)!;
    expect(btnRowFrame.type).toBe('frame');
    expect(btnRowFrame.parentId).toBe(leftColFrame.id);
    expect(btnRowFrame.layout?.mode).toBe('flex');
    expect(btnRowFrame.layout?.direction).toBe('row');
    expect(btnRowFrame.layout?.gap).toBe(16);

    // Visual geometry preserved within tolerance
    assertGlobalGeometryPreserved([title, para, btn1, btn2, heroImg], after, ['h-title', 'h-para', 'h-btn1', 'h-btn2', 'h-img'], 1);
  });

  it('V2-F/G/H/I: Irregular patterns stay Freeform; Frame-in-Frame infers recursively on 2+ levels; Group stays Group; ComponentInstance stays intact; before/after never infers; Component Canvas & Inspector edits + .flop work', () => {
    const baseText = createTextNode(0);

    // 1. Irregular scattered pattern -> Freeform Frame stays Freeform (layout === undefined), zero wrappers!
    const irregFrame = makeFreeformFrame('ff-irreg', 40, 40, 500, 360);
    const ir1: RectNode = { ...createRectNode(0), id: 'ir-1', x: 60, y: 60, width: 90, height: 40 };
    const ir2: RectNode = { ...createRectNode(1), id: 'ir-2', x: 240, y: 170, width: 110, height: 50 };
    const ir3: RectNode = { ...createRectNode(2), id: 'ir-3', x: 110, y: 290, width: 80, height: 40 };
    const pIr = createInitialProject();
    getActivePage(pIr).document.nodes = [irregFrame, ir1, ir2, ir3];
    const sIr = createCanonicalEditorStore(createEditorState(pIr));
    const cIr = createMainCanvasCommandClient(sIr);

    expect(cIr.moveLayers(['ir-1', 'ir-2', 'ir-3'], 'ff-irreg', 'inside').status).toBe('applied');
    const afterIr = sIr.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterIr.length).toBe(4);
    expect(afterIr.find((n) => n.id === 'ff-irreg')?.layout).toBeUndefined();
    assertGlobalGeometryPreserved([ir1, ir2, ir3], afterIr, ['ir-1', 'ir-2', 'ir-3'], 0);

    // 2. Frame-inside-Frame (2 levels): Outer Freeform Frame receives Title + Inner Freeform Frame (with 2 side-by-side buttons)
    const outerFf = makeFreeformFrame('ff-outer', 40, 40, 360, 220);
    const heading: TextNode = { ...baseText, id: 'f2-head', x: 60, y: 60, width: 260, height: 28, text: 'Nested Frames' };
    const innerFf = makeFreeformFrame('ff-inner', 60, 104, 288, 72);
    const inB1: RectNode = { ...createRectNode(0), id: 'f2-b1', parentId: 'ff-inner', x: 76, y: 120, width: 120, height: 40 };
    const inB2: RectNode = { ...createRectNode(1), id: 'f2-b2', parentId: 'ff-inner', x: 212, y: 120, width: 120, height: 40 };

    const pF2 = createInitialProject();
    getActivePage(pF2).document.nodes = [outerFf, heading, innerFf, inB1, inB2];
    const sF2 = createCanonicalEditorStore(createEditorState(pF2));
    const cF2 = createMainCanvasCommandClient(sF2);

    expect(cF2.moveLayers(['f2-head', 'ff-inner'], 'ff-outer', 'inside').status).toBe('applied');
    const afterF2 = sF2.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(afterF2);
    const outOuter = afterF2.find((n) => n.id === 'ff-outer')!;
    const outInner = afterF2.find((n) => n.id === 'ff-inner')!;
    expect(outOuter.layout?.mode).toBe('flex');
    expect(outOuter.layout?.direction).toBe('column');
    expect(outOuter.layout?.gap).toBe(16);
    expect(outInner.layout?.mode).toBe('flex');
    expect(outInner.layout?.direction).toBe('row');
    expect(outInner.layout?.gap).toBe(16);
    expect(outInner.layout?.padding).toEqual({ top: 16, right: 16, bottom: 16, left: 16 });
    // 1-step Undo reverts BOTH outer & inner back to Freeform!
    expect(cF2.undo().status).toBe('applied');
    expect(sF2.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'ff-outer')?.layout).toBeUndefined();
    expect(sF2.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'ff-inner')?.layout).toBeUndefined();

    // 3. Group + ComponentInstance inside Freeform Frame: Group stays Group, ComponentInstance stays intact, Frame becomes Stack Column!
    const nowIso = new Date().toISOString();
    const pMix = createInitialProject();
    pMix.components = [
      {
        id: 'comp-v2',
        name: 'V2 Card',
        document: {
          ...createEmptyDocument('V2 Card', 200, 64),
          nodes: [
            { ...createRectNode(0), id: 'm-bg', x: 0, y: 0, width: 200, height: 64 },
            { ...baseText, id: 'm-lbl', x: 12, y: 12, width: 160, height: 24, text: 'Hello' },
          ],
        },
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    ];
    const mixFrame = makeFreeformFrame('ff-mix', 40, 40, 360, 260);
    const grp: GroupNode = {
      id: 'mix-grp',
      type: 'group',
      name: 'Plain Pair Group',
      x: 60,
      y: 60,
      width: 200,
      height: 44,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const grpC1: RectNode = { ...createRectNode(0), id: 'mg-1', parentId: 'mix-grp', x: 60, y: 60, width: 92, height: 44 };
    const grpC2: RectNode = { ...createRectNode(1), id: 'mg-2', parentId: 'mix-grp', x: 168, y: 60, width: 92, height: 44 };
    const inst: ComponentInstanceNode = {
      id: 'mix-inst',
      type: 'component-instance',
      name: 'V2 Card Instance',
      componentId: 'comp-v2',
      x: 60,
      y: 120,
      width: 200,
      height: 64,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: { 'm-lbl': { text: 'Custom' } },
    };
    getActivePage(pMix).document.nodes = [mixFrame, grp, grpC1, grpC2, inst];
    const sMix = createCanonicalEditorStore(createEditorState(pMix));
    const cMix = createMainCanvasCommandClient(sMix);

    expect(cMix.moveLayers(['mix-grp', 'mix-inst'], 'ff-mix', 'inside').status).toBe('applied');
    const afterMix = sMix.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterMix.find((n) => n.id === 'ff-mix')?.layout?.mode).toBe('flex');
    expect(afterMix.find((n) => n.id === 'ff-mix')?.layout?.direction).toBe('column');
    expect(afterMix.find((n) => n.id === 'ff-mix')?.layout?.gap).toBe(16);
    // Group MUST remain plain Group (never Flex/Grid!)
    expect(afterMix.find((n) => n.id === 'mix-grp')?.type).toBe('group');
    expect(afterMix.find((n) => n.id === 'mix-grp')?.layout).toBeUndefined();
    // ComponentInstance MUST remain intact (never unpacked!)
    const outInst = afterMix.find((n) => n.id === 'mix-inst') as ComponentInstanceNode;
    expect(outInst.type).toBe('component-instance');
    expect(outInst.componentId).toBe('comp-v2');
    expect(outInst.overrides).toEqual({ 'm-lbl': { text: 'Custom' } });
    expect(afterMix.some((n) => n.id.startsWith('m-'))).toBe(false);

    // 4. before / after drop on Freeform Frame NEVER runs inference
    const baFrame = makeFreeformFrame('ff-ba', 40, 40, 320, 140);
    const ba1: RectNode = { ...createRectNode(0), id: 'ba-1', x: 60, y: 60, width: 100, height: 40 };
    const ba2: RectNode = { ...createRectNode(1), id: 'ba-2', x: 176, y: 60, width: 100, height: 40 };
    const pBa = createInitialProject();
    getActivePage(pBa).document.nodes = [baFrame, ba1, ba2];
    const sBa = createCanonicalEditorStore(createEditorState(pBa));
    const cBa = createMainCanvasCommandClient(sBa);
    expect(cBa.moveLayers(['ba-1', 'ba-2'], 'ff-ba', 'before').status).toBe('applied');
    expect(sBa.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'ff-ba')?.layout).toBeUndefined();

    // 5. Component Canvas shares identical Freeform Frame inference
    const compProj = createInitialProject();
    const compClient = createComponentCanvasCommandClient(
      createCanonicalEditorStore(createEditorState(compProj), { workspace: 'component' }),
    );
    const ccFf = makeFreeformFrame('cc-ff', 20, 20, 320, 120);
    const cc1: RectNode = { ...createRectNode(0), id: 'cc-i1', x: 40, y: 40, width: 100, height: 40 };
    const cc2: RectNode = { ...createRectNode(1), id: 'cc-i2', x: 156, y: 40, width: 100, height: 40 };
    expect(compClient.createNodes([ccFf, cc1, cc2]).status).toBe('applied');
    expect(compClient.moveLayers(['cc-i1', 'cc-i2'], 'cc-ff', 'inside').status).toBe('applied');
    const ccOut = compClient.getActiveAstView().getPaintOrder().find((n) => n.id === 'cc-ff')!;
    expect(ccOut.layout?.mode).toBe('flex');
    expect(ccOut.layout?.direction).toBe('row');
    expect(ccOut.layout?.gap).toBe(16);

    // 6. Active Direction flip (column -> row) and .flop round-trip on converted Freeform Frame
    const flipped = applyAutoLayoutToNodes(
      afterMix.map((n) =>
        n.id === 'ff-mix' && n.layout ? { ...n, layout: { ...n.layout, direction: 'row' } } : n,
      ),
      'ff-mix',
    );
    expect(Math.round(flipped.find((n) => n.id === 'mix-inst')!.y)).toBe(
      Math.round(flipped.find((n) => n.id === 'mix-grp')!.y),
    );
    expect(flipped.find((n) => n.id === 'mix-inst')!.x).toBeGreaterThan(
      flipped.find((n) => n.id === 'mix-grp')!.x + 190,
    );

    const flopJson = JSON.stringify(sMix.getSnapshot().editorState.project);
    const flopReloaded = requireValidProject(JSON.parse(flopJson));
    expect(JSON.stringify(flopReloaded)).toBe(flopJson);
  });
});

describe('Freeform-to-Structured V2.1 — Incremental Drop Intelligence & Legacy Group Safety (Tests 1–6)', () => {
  const makeFreeformFrame = (id: string, x = 40, y = 40, width = 520, height = 360): FrameNode => {
    const f = createFrameNode(x, y, width, height, { name: `Freeform ${id}` });
    return { ...f, id };
  };

  it('Test 1 — Incremental Row: Freeform Frame stays Freeform after 1st object, becomes Stack Row when 2nd object drops from outside Frame bounds, preserving existing object geometry + 1-step Undo', () => {
    const frame = makeFreeformFrame('inc-row-f', 40, 40, 440, 160);
    const itemA: RectNode = { ...createRectNode(0), id: 'ir-a', x: 60, y: 60, width: 120, height: 40 };
    // Item B starts far OUTSIDE the right edge of Frame (frameRight = 480) but horizontally aligned with A (y = 60)
    const itemB: RectNode = { ...createRectNode(1), id: 'ir-b', x: 640, y: 60, width: 120, height: 40 };

    const project = createInitialProject();
    getActivePage(project).document.nodes = [frame, itemA, itemB];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    // Step 1: Drop 1st object -> Frame MUST stay Freeform!
    expect(client.moveLayers(['ir-a'], 'inc-row-f', 'inside').status).toBe('applied');
    const after1 = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(after1.find((n) => n.id === 'inc-row-f')?.layout).toBeUndefined();
    expect(after1.find((n) => n.id === 'ir-a')?.parentId).toBe('inc-row-f');
    expect(after1.find((n) => n.id === 'ir-a')?.x).toBe(60);
    expect(after1.find((n) => n.id === 'ir-a')?.y).toBe(60);

    // Step 2: Drop 2nd object from OUTSIDE Frame bounds -> Frame automatically becomes Stack Row!
    expect(client.moveLayers(['ir-b'], 'inc-row-f', 'inside').status).toBe('applied');
    const after2 = store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(after2);
    expect(after2.length).toBe(3); // zero unnecessary wrappers
    const outFrame = after2.find((n) => n.id === 'inc-row-f')!;
    expect(outFrame.layout?.mode).toBe('flex');
    expect(outFrame.layout?.direction).toBe('row');
    expect(outFrame.layout?.gap).toBe(16);
    expect(outFrame.layout?.padding).toEqual({ top: 20, right: 20, bottom: 20, left: 20 });

    // Existing object A stays at EXACT (60, 60) (0px shift!), new object B placed cleanly at (196, 60)
    const outA = after2.find((n) => n.id === 'ir-a')!;
    const outB = after2.find((n) => n.id === 'ir-b')!;
    expect(Math.round(outA.x)).toBe(60);
    expect(Math.round(outA.y)).toBe(60);
    expect(Math.round(outB.x)).toBe(196);
    expect(Math.round(outB.y)).toBe(60);
    expect(Math.round(outB.x - (outA.x + outA.width))).toBe(16);

    // 1-step Undo restores Freeform Frame with only itemA inside!
    expect(client.undo().status).toBe('applied');
    const undone = store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(undone.find((n) => n.id === 'inc-row-f')?.layout).toBeUndefined();
    expect(undone.find((n) => n.id === 'ir-b')?.parentId).toBeUndefined();
    expect(undone.find((n) => n.id === 'ir-b')?.x).toBe(640);

    // Ambiguous diagonal drop from outside (neither X-aligned nor Y-aligned) stays Freeform!
    const diagFrame = makeFreeformFrame('inc-diag-f', 40, 40, 440, 240);
    const dA: RectNode = { ...createRectNode(0), id: 'id-a', parentId: 'inc-diag-f', x: 60, y: 60, width: 100, height: 40 };
    const dB: RectNode = { ...createRectNode(1), id: 'id-b', x: 660, y: 420, width: 100, height: 40 };
    const pDiag = createInitialProject();
    getActivePage(pDiag).document.nodes = [diagFrame, dA, dB];
    const sDiag = createCanonicalEditorStore(createEditorState(pDiag));
    const cDiag = createMainCanvasCommandClient(sDiag);
    expect(cDiag.moveLayers(['id-b'], 'inc-diag-f', 'inside').status).toBe('applied');
    const afterDiag = sDiag.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterDiag.find((n) => n.id === 'inc-diag-f')?.layout).toBeUndefined();
    expect(afterDiag.find((n) => n.id === 'id-a')?.x).toBe(60);
    expect(afterDiag.find((n) => n.id === 'id-a')?.y).toBe(60);
  });

  it('Test 2 — Incremental Column: Freeform Frame stays Freeform after 1st object, becomes Stack Column when 2nd object drops from outside bottom edge of Frame', () => {
    const frame = makeFreeformFrame('inc-col-f', 40, 40, 320, 260);
    const itemA: RectNode = { ...createRectNode(0), id: 'ic-a', x: 60, y: 60, width: 200, height: 40 };
    // Item B starts OUTSIDE bottom edge of Frame (frameBottom = 300), vertically aligned with A (x = 60)
    const itemB: RectNode = { ...createRectNode(1), id: 'ic-b', x: 60, y: 420, width: 200, height: 40 };

    const project = createInitialProject();
    getActivePage(project).document.nodes = [frame, itemA, itemB];
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    expect(client.moveLayers(['ic-a'], 'inc-col-f', 'inside').status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'inc-col-f')?.layout).toBeUndefined();

    expect(client.moveLayers(['ic-b'], 'inc-col-f', 'inside').status).toBe('applied');
    const after = store.getSnapshot().editorState.project.pages[0].document.nodes;
    const outFrame = after.find((n) => n.id === 'inc-col-f')!;
    expect(outFrame.layout?.mode).toBe('flex');
    expect(outFrame.layout?.direction).toBe('column');
    expect(outFrame.layout?.gap).toBe(16);
    expect(Math.round(after.find((n) => n.id === 'ic-a')!.x)).toBe(60);
    expect(Math.round(after.find((n) => n.id === 'ic-a')!.y)).toBe(60);
    expect(Math.round(after.find((n) => n.id === 'ic-b')!.x)).toBe(60);
    expect(Math.round(after.find((n) => n.id === 'ic-b')!.y)).toBe(116);
  });

  it('Test 3 — Incremental Grid 4x4: builds Grid 4 cols x 4 rows cleanly both card-by-card (16 drops) AND row-by-row from outside (4 drops) with ZERO unnecessary child Frames', () => {
    const cardW = 80;
    const cardH = 60;
    const colGap = 16;
    const rowGap = 12;
    const pad = 20;
    const frameW = 4 * cardW + 3 * colGap + pad * 2; // 408
    const frameH = 4 * cardH + 3 * rowGap + pad * 2; // 316

    // 3A. Card-by-card (16 incremental drops inside Freeform Frame -> Freeform -> Stack Row -> Grid 4 cols -> 4x4 Grid!)
    const fCard = makeFreeformFrame('inc-grid-1x1', 40, 40, frameW, frameH);
    const cards16: RectNode[] = [];
    for (let r = 0; r < 4; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        cards16.push({
          ...createRectNode(r * 4 + c),
          id: `ig1-${r}-${c}`,
          x: 60 + c * (cardW + colGap),
          y: 60 + r * (cardH + rowGap),
          width: cardW,
          height: cardH,
        });
      }
    }
    const p1 = createInitialProject();
    getActivePage(p1).document.nodes = [fCard, ...cards16];
    const s1 = createCanonicalEditorStore(createEditorState(p1));
    const c1 = createMainCanvasCommandClient(s1);

    for (let i = 0; i < cards16.length; i += 1) {
      expect(c1.moveLayers([cards16[i].id], fCard.id, 'inside').status).toBe('applied');
      const liveFrame = s1.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === fCard.id)!;
      if (i === 0) {
        expect(liveFrame.layout).toBeUndefined();
      } else if (i <= 3) {
        expect(liveFrame.layout?.mode).toBe('flex');
        expect(liveFrame.layout?.direction).toBe('row');
      } else {
        expect(liveFrame.layout?.mode).toBe('grid');
        expect(liveFrame.layout?.gridColumns).toBe(4);
      }
    }

    const final1x1 = s1.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(final1x1);
    expect(final1x1.length).toBe(17); // 1 Frame + 16 cards — ZERO child wrapper Frames!
    const out1x1 = final1x1.find((n) => n.id === fCard.id)!;
    expect(out1x1.layout?.mode).toBe('grid');
    expect(out1x1.layout?.gridColumns).toBe(4);
    expect(out1x1.layout?.gridRows).toBe(4);
    expect(out1x1.layout?.columnGap).toBe(colGap);
    expect(out1x1.layout?.rowGap).toBe(rowGap);
    for (const card of cards16) {
      const out = final1x1.find((n) => n.id === card.id)!;
      expect(out.parentId).toBe(fCard.id);
      expect(Math.round(out.width)).toBe(cardW);
      expect(Math.round(out.height)).toBe(cardH);
    }

    // 3B. Row-by-row from OUTSIDE Frame bounds (4 batches of 4 cards each -> Stack Row -> Grid 4 cols x 4 rows!)
    const fRowBatch = makeFreeformFrame('inc-grid-4x4-out', 40, 40, frameW, 340);
    const outCards: RectNode[] = [];
    for (let r = 0; r < 4; r += 1) {
      for (let c = 0; c < 4; c += 1) {
        outCards.push({
          ...createRectNode(r * 4 + c),
          id: `igo-${r}-${c}`,
          x: 600 + c * (cardW + colGap),
          y: 60 + r * (cardH + colGap),
          width: cardW,
          height: cardH,
        });
      }
    }
    const p2 = createInitialProject();
    getActivePage(p2).document.nodes = [fRowBatch, ...outCards];
    const s2 = createCanonicalEditorStore(createEditorState(p2));
    const c2 = createMainCanvasCommandClient(s2);

    // Drop Row 0 -> Stack Row
    expect(c2.moveLayers(['igo-0-0', 'igo-0-1', 'igo-0-2', 'igo-0-3'], fRowBatch.id, 'inside').status).toBe('applied');
    expect(s2.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === fRowBatch.id)?.layout?.mode).toBe('flex');

    // Drop Row 1 from outside -> upgrades to Grid 4 cols x 2 rows!
    expect(c2.moveLayers(['igo-1-0', 'igo-1-1', 'igo-1-2', 'igo-1-3'], fRowBatch.id, 'inside').status).toBe('applied');
    const afterRow1 = s2.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterRow1.find((n) => n.id === fRowBatch.id)?.layout?.mode).toBe('grid');
    expect(afterRow1.find((n) => n.id === fRowBatch.id)?.layout?.gridColumns).toBe(4);
    expect(afterRow1.find((n) => n.id === fRowBatch.id)?.layout?.gridRows).toBe(2);

    // Drop Row 2 & Row 3 from outside -> Grid 4 cols x 4 rows, ZERO child wrapper Frames!
    expect(c2.moveLayers(['igo-2-0', 'igo-2-1', 'igo-2-2', 'igo-2-3'], fRowBatch.id, 'inside').status).toBe('applied');
    expect(c2.moveLayers(['igo-3-0', 'igo-3-1', 'igo-3-2', 'igo-3-3'], fRowBatch.id, 'inside').status).toBe('applied');
    const finalOut = s2.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(finalOut.length).toBe(17); // 1 Frame + 16 cards — ZERO extra wrapper Frames!
    expect(finalOut.find((n) => n.id === fRowBatch.id)?.layout?.mode).toBe('grid');
    expect(finalOut.find((n) => n.id === fRowBatch.id)?.layout?.gridColumns).toBe(4);
    expect(finalOut.find((n) => n.id === fRowBatch.id)?.layout?.gridRows).toBe(4);
  });

  it('Test 4 & Test 6 — Adding object to an already auto-inferred Stack Frame appends cleanly with 0 redundant wrappers; Legacy Group with .layout loads and round-trips .flop intact', () => {
    // Test 4: Freeform Frame -> inferred Stack Row -> add 3rd object -> stays Stack Row with 3 direct children!
    const frame = makeFreeformFrame('active-stack-f', 40, 40, 560, 160);
    const a: RectNode = { ...createRectNode(0), id: 'as-a', x: 60, y: 60, width: 100, height: 40 };
    const b: RectNode = { ...createRectNode(1), id: 'as-b', x: 176, y: 60, width: 100, height: 40 };
    const c: RectNode = { ...createRectNode(2), id: 'as-c', x: 700, y: 60, width: 100, height: 40 };

    const p4 = createInitialProject();
    getActivePage(p4).document.nodes = [frame, a, b, c];
    const s4 = createCanonicalEditorStore(createEditorState(p4));
    const c4 = createMainCanvasCommandClient(s4);

    expect(c4.moveLayers(['as-a', 'as-b'], 'active-stack-f', 'inside').status).toBe('applied');
    expect(s4.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'active-stack-f')?.layout?.direction).toBe('row');

    expect(c4.moveLayers(['as-c'], 'active-stack-f', 'inside').status).toBe('applied');
    const after4 = s4.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(after4.length).toBe(4); // ZERO redundant wrappers!
    expect(after4.find((n) => n.id === 'active-stack-f')?.layout?.mode).toBe('flex');
    expect(after4.find((n) => n.id === 'active-stack-f')?.layout?.direction).toBe('row');
    expect(after4.find((n) => n.id === 'as-c')?.parentId).toBe('active-stack-f');
    expect(Math.round(after4.find((n) => n.id === 'as-c')!.x)).toBe(292);

    // Test 6: Legacy Group carrying old `.layout` property loads cleanly via requireValidProject without deleting data
    const legacyProj = createInitialProject();
    const legacyGroup: GroupNode = {
      id: 'legacy-grp-layout',
      type: 'group',
      name: 'Legacy Stack Group',
      x: 40,
      y: 40,
      width: 240,
      height: 60,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      layout: {
        mode: 'flex',
        direction: 'row',
        gap: 12,
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
      },
    };
    const legacyChild: RectNode = { ...createRectNode(0), id: 'lg-c1', parentId: 'legacy-grp-layout', x: 48, y: 48, width: 100, height: 40 };
    getActivePage(legacyProj).document.nodes = [legacyGroup, legacyChild];
    const serialized = JSON.stringify(legacyProj);
    const reloaded = requireValidProject(JSON.parse(serialized));
    const reloadedGrp = reloaded.pages[0].document.nodes.find((n) => n.id === 'legacy-grp-layout') as GroupNode;
    expect(reloadedGrp.type).toBe('group');
    expect(reloadedGrp.layout?.mode).toBe('flex');
    expect(reloadedGrp.layout?.gap).toBe(12);
  });
});
