import { describe, expect, it } from 'vitest';
import {
  createEllipseNode,
  createEmptyDocument,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { requireValidProject } from '../src/core/document/validation';
import type {
  ComponentInstanceNode,
  DesignNode,
  EllipseNode,
  FrameNode,
  GroupNode,
  ImageNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import {
  computeAutoLayoutNodes,
  inferSpatialLayoutTree,
  planAutoLayoutConstruction,
  planStructuredLayoutFromSelection,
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
      style: { ...baseText.style, fontSize: 28, fontWeight: 700 },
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
