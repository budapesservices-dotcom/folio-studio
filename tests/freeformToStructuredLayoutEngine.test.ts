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

describe('Freeform-to-Structured Layout V1 — Final Integration, Data-Safety & Geometry Hardening', () => {
  it('A1: unified groupLayers() routes multi-root selection through Structure Inference across Horizontal Flex, Vertical Flex, Nested Flex, Grid, Overlay, and Freeform + 1-step Undo/Redo + Ungroup', () => {
    const baseText = createTextNode(0);

    // 1. Horizontal Flex: two side-by-side buttons -> Group with Flex Row
    const runGroupCase = (nodes: DesignNode[], ids: string[]) => {
      const project = createInitialProject();
      getActivePage(project).document.nodes = nodes;
      const store = createCanonicalEditorStore(createEditorState(project));
      const client = createMainCanvasCommandClient(store);
      const res = client.groupLayers(ids);
      return { store, client, res };
    };

    const btn1: RectNode = { ...createRectNode(0), id: 'g-btn-1', name: 'Primary', x: 80, y: 100, width: 120, height: 40 };
    const btn2: RectNode = { ...createRectNode(1), id: 'g-btn-2', name: 'Secondary', x: 216, y: 100, width: 120, height: 40 };
    const horiz = runGroupCase([btn1, btn2], ['g-btn-1', 'g-btn-2']);
    expect(horiz.res.status).toBe('applied');
    expect(horiz.store.getSnapshot().editorState.past.length).toBe(1);
    const hNodes = horiz.store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(hNodes);
    const hGroup = hNodes.find((n) => n.id === horiz.store.getSnapshot().editorState.selectedNodeIds[0]) as GroupNode;
    expect(hGroup.type).toBe('group');
    expect(hGroup.layout?.mode).toBe('flex');
    expect(hGroup.layout?.direction).toBe('row');
    expect(hGroup.layout?.gap).toBe(16);
    expect(hGroup.layout?.structuredOrigin).toBe('flex');
    assertGlobalGeometryPreserved([btn1, btn2], hNodes, ['g-btn-1', 'g-btn-2'], 0.5);

    // Undo (1 step) -> Redo (1 step) -> Ungroup
    expect(horiz.client.undo().status).toBe('applied');
    expect(horiz.store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(2);
    expect(horiz.client.redo().status).toBe('applied');
    expect(horiz.store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(3);
    expect(horiz.client.ungroupLayers([hGroup.id]).status).toBe('applied');
    const afterUngroup = horiz.store.getSnapshot().editorState.project.pages[0].document.nodes;
    expect(afterUngroup.length).toBe(2);
    expect(afterUngroup.every((n) => !n.parentId)).toBe(true);
    assertGlobalGeometryPreserved([btn1, btn2], afterUngroup, ['g-btn-1', 'g-btn-2'], 0.5);

    // 2. Vertical Flex: Title, paragraph, button stacked vertically
    const vTitle: TextNode = { ...baseText, id: 'v-t', x: 60, y: 60, width: 280, height: 32, text: 'Heading' };
    const vPara: TextNode = { ...baseText, id: 'v-p', x: 60, y: 108, width: 280, height: 48, text: 'Short body copy' };
    const vBtn: RectNode = { ...createRectNode(0), id: 'v-b', x: 60, y: 172, width: 120, height: 40 };
    const vert = runGroupCase([vTitle, vPara, vBtn], ['v-t', 'v-p', 'v-b']);
    expect(vert.res.status).toBe('applied');
    const vNodes = vert.store.getSnapshot().editorState.project.pages[0].document.nodes;
    const vGroup = vNodes.find((n) => n.id === vert.store.getSnapshot().editorState.selectedNodeIds[0]) as GroupNode;
    expect(vGroup.type).toBe('group');
    expect(vGroup.layout?.mode).toBe('flex');
    expect(vGroup.layout?.direction).toBe('column');
    expect(vGroup.layout?.gap).toBe(16);
    assertGlobalGeometryPreserved([vTitle, vPara, vBtn], vNodes, ['v-t', 'v-p', 'v-b'], 0.5);

    // 3. Nested Flex: Title + Paragraph + two side-by-side buttons -> Column Group + inner Row Group
    const nTitle: TextNode = { ...baseText, id: 'n-t', x: 60, y: 60, width: 260, height: 28, text: 'Nested Card' };
    const nBody: TextNode = { ...baseText, id: 'n-p', x: 60, y: 104, width: 260, height: 40, text: 'Description text' };
    const nB1: RectNode = { ...createRectNode(0), id: 'n-b1', x: 60, y: 160, width: 120, height: 40 };
    const nB2: RectNode = { ...createRectNode(1), id: 'n-b2', x: 196, y: 160, width: 120, height: 40 };
    const nested = runGroupCase([nTitle, nBody, nB1, nB2], ['n-t', 'n-p', 'n-b1', 'n-b2']);
    expect(nested.res.status).toBe('applied');
    expect(nested.store.getSnapshot().editorState.past.length).toBe(1);
    const nNodes = nested.store.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(nNodes);
    const nOuter = nNodes.find((n) => n.id === nested.store.getSnapshot().editorState.selectedNodeIds[0]) as GroupNode;
    expect(nOuter.type).toBe('group');
    expect(nOuter.layout?.mode).toBe('flex');
    expect(nOuter.layout?.direction).toBe('column');
    const nB1Out = nNodes.find((n) => n.id === 'n-b1')!;
    const nB2Out = nNodes.find((n) => n.id === 'n-b2')!;
    expect(nB1Out.parentId).toBe(nB2Out.parentId);
    expect(nB1Out.parentId).not.toBe(nOuter.id);
    const innerRow = nNodes.find((n) => n.id === nB1Out.parentId) as GroupNode;
    expect(innerRow.type).toBe('group');
    expect(innerRow.layout?.mode).toBe('flex');
    expect(innerRow.layout?.direction).toBe('row');
    assertGlobalGeometryPreserved([nTitle, nBody, nB1, nB2], nNodes, ['n-t', 'n-p', 'n-b1', 'n-b2'], 0.5);

    // 4. Grid: 6 uniform cards (3 cols x 2 rows) -> Group with Grid (3 columns)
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
    const gridRun = runGroupCase(cards, cards.map((c) => c.id));
    expect(gridRun.res.status).toBe('applied');
    const gNodes = gridRun.store.getSnapshot().editorState.project.pages[0].document.nodes;
    const gGroup = gNodes.find((n) => n.id === gridRun.store.getSnapshot().editorState.selectedNodeIds[0]) as GroupNode;
    expect(gGroup.type).toBe('group');
    expect(gGroup.layout?.mode).toBe('grid');
    expect(gGroup.layout?.gridColumns).toBe(3);
    expect(gGroup.layout?.structuredOrigin).toBe('grid');
    assertGlobalGeometryPreserved(cards, gNodes, cards.map((c) => c.id), 0.5);

    // 5. Overlay: Text over Image -> Group with local Overlay
    const ovImg: RectNode = { ...createRectNode(0), id: 'ov-photo', name: 'Hero Photo', x: 60, y: 60, width: 320, height: 200 };
    const ovTitle: TextNode = { ...baseText, id: 'ov-head', name: 'Hero Headline', x: 84, y: 170, width: 220, height: 32, text: 'Summer Drop' };
    const ovRun = runGroupCase([ovImg, ovTitle], ['ov-photo', 'ov-head']);
    expect(ovRun.res.status).toBe('applied');
    const ovNodes = ovRun.store.getSnapshot().editorState.project.pages[0].document.nodes;
    const ovGroup = ovNodes.find((n) => n.id === ovRun.store.getSnapshot().editorState.selectedNodeIds[0]) as GroupNode;
    expect(ovGroup.type).toBe('group');
    expect(ovGroup.layout?.mode).toBe('none');
    expect(ovGroup.layout?.structuredOrigin).toBe('overlay');
    assertGlobalGeometryPreserved([ovImg, ovTitle], ovNodes, ['ov-photo', 'ov-head'], 0.5);

    // 6. Ambiguous Freeform: two diagonal boxes -> Group with Freeform (not guessed Flex!)
    const fA: RectNode = { ...createRectNode(0), id: 'f-a', x: 40, y: 40, width: 90, height: 50 };
    const fB: RectNode = { ...createRectNode(1), id: 'f-b', x: 260, y: 210, width: 90, height: 50 };
    const ffRun = runGroupCase([fA, fB], ['f-a', 'f-b']);
    expect(ffRun.res.status).toBe('applied');
    const ffNodes = ffRun.store.getSnapshot().editorState.project.pages[0].document.nodes;
    const ffGroup = ffNodes.find((n) => n.id === ffRun.store.getSnapshot().editorState.selectedNodeIds[0]) as GroupNode;
    expect(ffGroup.type).toBe('group');
    expect(ffGroup.layout?.mode).toBe('none');
    expect(ffGroup.layout?.structuredOrigin).toBe('freeform');
    assertGlobalGeometryPreserved([fA, fB], ffNodes, ['f-a', 'f-b'], 0.5);
  });

  it('A2: Global Toolbar menu path, Component Canvas client, selection safety (parent+child, hidden/off-canvas, locked rejection, external clip mask, legacy single-root wrap)', () => {
    // 1. Global Toolbar menu action (`buildGlobalToolbarMenuActions().onGroup`) uses unified structured engine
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
    expect(tbGroup.layout?.mode).toBe('flex');
    expect(tbGroup.layout?.direction).toBe('row');

    // 2. Component Canvas client uses identical unified Group engine
    const compProject = createInitialProject();
    const compClient = createComponentCanvasCommandClient(
      createCanonicalEditorStore(createEditorState(compProject), { workspace: 'component' }),
    );
    const c1: RectNode = { ...createRectNode(0), id: 'cc-1', x: 20, y: 20, width: 80, height: 36 };
    const c2: RectNode = { ...createRectNode(1), id: 'cc-2', x: 112, y: 20, width: 80, height: 36 };
    expect(compClient.createNodes([c1, c2]).status).toBe('applied');
    const ccRes = compClient.groupLayers(['cc-1', 'cc-2']);
    expect(ccRes.status).toBe('applied');
    const ccNodes = compClient.getActiveAstView().getPaintOrder();
    const ccGroup = ccNodes.find((n) => n.type === 'group') as GroupNode;
    expect(ccGroup.layout?.mode).toBe('flex');
    expect(ccGroup.layout?.direction).toBe('row');

    // 3. Selection safety: hidden + off-canvas roots, parent+child simultaneous selection, external clip mask, locked rejection
    const safeProject = createInitialProject();
    const pFrame: FrameNode = { ...createFrameNode(40, 40, 120, 60), id: 'safe-parent' };
    const pChild: RectNode = { ...createRectNode(0), id: 'safe-child', parentId: 'safe-parent', x: 50, y: 50, width: 40, height: 30 };
    const sibVis: RectNode = { ...createRectNode(1), id: 'safe-vis', x: 180, y: 40, width: 120, height: 60 };
    const sibHidden: RectNode = { ...createRectNode(2), id: 'safe-hidden', x: 320, y: 40, width: 60, height: 40, visible: false };
    const sibHiddenChild: RectNode = { ...createRectNode(3), id: 'safe-hidden-child', parentId: 'safe-hidden', x: 330, y: 45, width: 20, height: 20 };
    const extClipped: RectNode = { ...createRectNode(4), id: 'safe-clipped', x: 180, y: 40, width: 120, height: 60, clipMaskBaseId: 'safe-vis' };
    const lockedItem: RectNode = { ...createRectNode(5), id: 'safe-locked', x: 40, y: 140, width: 100, height: 40, locked: true };

    getActivePage(safeProject).document.nodes = [
      pFrame,
      pChild,
      sibVis,
      sibHidden,
      sibHiddenChild,
      extClipped,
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

    // Grouping parent + child + visible sibling + hidden root preserves ALL layers, descendants, and rebinds external clip mask
    const safeRes = safeClient.groupLayers(['safe-parent', 'safe-child', 'safe-vis', 'safe-hidden']);
    expect(safeRes.status).toBe('applied');
    const safeAfter = safeStore.getSnapshot().editorState.project.pages[0].document.nodes;
    assertValidHierarchy(safeAfter);
    const safeGroupId = safeStore.getSnapshot().editorState.selectedNodeIds[0];
    expect(safeAfter.find((n) => n.id === 'safe-parent')!.parentId).toBe(safeGroupId);
    expect(safeAfter.find((n) => n.id === 'safe-child')!.parentId).toBe('safe-parent'); // no duplicate!
    expect(safeAfter.find((n) => n.id === 'safe-vis')!.parentId).toBe(safeGroupId);
    expect(safeAfter.find((n) => n.id === 'safe-hidden')!.parentId).toBe(safeGroupId); // NOT dropped!
    expect(safeAfter.find((n) => n.id === 'safe-hidden')!.visible).toBe(false);
    expect(safeAfter.find((n) => n.id === 'safe-hidden-child')!.parentId).toBe('safe-hidden');
    expect(safeAfter.find((n) => n.id === 'safe-clipped')!.clipMaskBaseId).toBe(safeGroupId);

    // Legacy single-root plain Group wrapping is preserved when not created by structured engine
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

      // 1. Initial Group
      const first = client.groupLayers(ids);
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

      // 3. Repeat Group on container itself -> ZERO duplicate wrapper, ZERO mutation
      const repeatSelf = client.groupLayers([rootId]);
      expect(repeatSelf.changed).toBe(false);
      expect(store.getSnapshot().projectRevision).toBe(revBeforeRepeat);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.map((n) => n.id)).toEqual(orderAfterFirst);

      // 4. Select ALL direct children inside wrapper and run Group again -> ZERO duplicate wrapper
      const directChildIds = store
        .getSnapshot()
        .editorState.project.pages[0].document.nodes.filter((n) => n.parentId === rootId)
        .map((n) => n.id);
      const repeatChildren = client.groupLayers(directChildIds);
      expect(repeatChildren.changed).toBe(false);
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);

      // 5. Run Auto-Layout Construction on the resulting Group -> isAlreadyStructured = true, 0 synthesizedFrames
      const containerPlan = planAutoLayoutConstruction(
        store.getSnapshot().editorState.project.pages[0].document.nodes,
        rootId,
      )!;
      expect(containerPlan.isAlreadyStructured).toBe(true);
      expect(containerPlan.synthesizedFrames).toHaveLength(0);

      // 6. Undo (rename) + Undo (group) + Redo (group) -> repeat Group STILL idempotent!
      expect(client.undo().status).toBe('applied'); // undo rename
      expect(client.undo().status).toBe('applied'); // undo group
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(nodes.length);
      expect(client.redo().status).toBe('applied'); // redo group
      expect(store.getSnapshot().editorState.project.pages[0].document.nodes.length).toBe(countAfterFirst);
      const repeatAfterRedo = client.groupLayers([rootId]);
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

    // Grouping contiguous [hf-b, hf-c] uses actual solved visual geometry and leaves hf-a, hf-d, and parent at 0px jump!
    const hGroupRes = hClient.groupLayers(['hf-b', 'hf-c']);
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
    const nonContigRes = hClient.groupLayers(['hf-a', 'hf-d']);
    expect(nonContigRes.status).toBe('rejected');
    expect(nonContigRes.code).toBe('VISUAL_INSPECTION_BLOCKED');
    expect(JSON.stringify(hStore.getSnapshot().editorState.project.pages[0].document.nodes)).toBe(beforeReject);

    // 2. Active Grid parent: grouping contiguous cells [g1, g2] sets gridColumnSpan: 2 and leaves g3..g6 at 0px jump!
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

    const gridGroupRes = gClient.groupLayers(['al-gc-0', 'al-gc-1']);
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
    expect(nfPlan.visualInspection.passed).toBe(true);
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
    expect(flopClient.groupLayers(['t-grp', 't-sib']).status).toBe('applied');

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
