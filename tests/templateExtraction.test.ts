import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteTemplatePackageRecord,
  listTemplatePackageRecords,
  loadTemplatePackageRecord,
  saveTemplatePackageRecord,
} from '../src/core/persistence/indexedDb';
import {
  createEmptyDocument,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type AssetReference,
  type ComponentDefinition,
  type ComponentInstanceNode,
  type EllipseNode,
  type FolioPage,
  type FolioProject,
  type FrameNode,
  type GroupNode,
  type ImageNode,
  type LogicGraph,
  type RectNode,
  type RigDefinition,
  type TextNode,
} from '../src/core/document/types';
import {
  createTemplatePackageFromExtraction,
  deriveTemplateManifest,
  extractAnimationTemplateContent,
  extractBundleTemplateContent,
  extractComponentTemplateContent,
  extractNodeSelectionTemplateContent,
  extractPageTemplateContent,
  publishTemplateVersion,
  saveTemplateDraft,
  validateTemplatePackageRecord,
} from '../src/core/templates';

const NOW = '2026-12-02T10:00:00.000Z';

function buildRichNativeFixtureProject(): FolioProject {
  const base = createInitialProject('Template Extraction Fixture');
  const homePageBase = base.pages[0];

  const heroImageAsset: AssetReference = {
    id: 'asset-hero-img',
    name: 'hero-banner.png',
    kind: 'image',
    mimeType: 'image/png',
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    createdAt: NOW,
  };
  const brandFontAsset: AssetReference = {
    id: 'asset-font-brand',
    name: 'BrandSans.woff2',
    kind: 'font',
    mimeType: 'font/woff2',
    source: 'data:font/woff2;base64,d09GMgABAAAAAA==',
    createdAt: NOW,
  };
  const badgeImageAsset: AssetReference = {
    id: 'asset-badge-img',
    name: 'badge-icon.png',
    kind: 'image',
    mimeType: 'image/png',
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    createdAt: NOW,
  };
  const unusedImageAsset: AssetReference = {
    id: 'asset-unused-about',
    name: 'about-photo.png',
    kind: 'image',
    mimeType: 'image/png',
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    createdAt: NOW,
  };

  // Nested Leaf Component: Badge (uses badgeImageAsset)
  const badgeImgNode: ImageNode = {
    id: 'badge-img-node',
    type: 'image',
    name: 'Badge Icon',
    assetId: badgeImageAsset.id,
    x: 4,
    y: 4,
    width: 24,
    height: 24,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fit: 'contain', radius: 4, stroke: 'transparent', strokeWidth: 0 },
  };
  const badgeComponent: ComponentDefinition = {
    id: 'comp-badge',
    name: 'Status Badge',
    scope: 'global',
    createdAt: NOW,
    updatedAt: NOW,
    document: {
      ...createEmptyDocument('Status Badge Doc', 32, 32),
      nodes: [badgeImgNode],
    },
  };

  // Parent Component Master: Card (nests Badge + embedded Rig + Animation + State Machine)
  const cardBgNode: RectNode = {
    ...createRectNode(0),
    id: 'card-bg',
    name: 'Card Surface',
    x: 0,
    y: 0,
    width: 280,
    height: 160,
  };
  const cardNestedBadge: ComponentInstanceNode = {
    id: 'card-badge-inst',
    type: 'component-instance',
    name: 'Badge Instance',
    componentId: badgeComponent.id,
    x: 16,
    y: 16,
    width: 32,
    height: 32,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    overrides: {},
  };
  const cardRig: RigDefinition = {
    id: 'rig-card',
    name: 'Card Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-card-root',
    rootAnchor: { x: 140, y: 80, rotationDeg: 0, pinned: false },
    bones: [
      {
        id: 'bone-card-root',
        name: 'Card Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, stretch: false, squashStretch: false },
      },
    ],
    bindings: [
      {
        id: 'bind-card-bg',
        kind: 'rigid',
        boneId: 'bone-card-root',
        targetNodeId: cardBgNode.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const cardHoverClip: AnimationClip = {
    id: 'clip-card-hover',
    name: 'Card Hover',
    pageId: 'component',
    durationMs: 320,
    loop: false,
    autoplay: false,
    tracks: [
      {
        id: 'tr-card-opacity',
        targetNodeId: cardBgNode.id,
        property: 'opacity',
        keyframes: [
          { id: 'kf-c1', timeMs: 0, value: 0.9, easing: 'ease-out' },
          { id: 'kf-c2', timeMs: 320, value: 1, easing: 'ease-out' },
        ],
      },
    ],
    boneTracks: [
      {
        id: 'bt-card-root',
        rigId: cardRig.id,
        boneId: 'bone-card-root',
        keyframes: [
          { id: 'bkf-c1', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'ease-out' },
          { id: 'bkf-c2', timeMs: 320, pose: { rotationDeg: 8 }, easing: 'ease-out' },
        ],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const cardStateMachine: AnimationStateMachine = {
    id: 'sm-card',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Card State Machine',
    pageId: 'component',
    enabled: true,
    defaultStateId: 'st-card-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'p-hover', name: 'isHovered', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'st-card-idle', name: 'Idle', clipId: null, playbackMode: 'hold', speed: 1 },
      { id: 'st-card-hover', name: 'Hover', clipId: cardHoverClip.id, playbackMode: 'hold', speed: 1 },
    ],
    transitions: [
      {
        id: 't-card-hover',
        fromStateId: 'st-card-idle',
        toStateId: 'st-card-hover',
        conditions: [{ id: 'c-hover', parameterId: 'p-hover', op: 'isTrue' }],
        hasExitTime: false,
        durationMs: 120,
        easing: 'ease-out',
        interruptionPolicy: 'any',
        priority: 10,
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const cardComponent: ComponentDefinition = {
    id: 'comp-card',
    name: 'Interactive Card',
    scope: 'global',
    createdAt: NOW,
    updatedAt: NOW,
    document: {
      ...createEmptyDocument('Interactive Card Doc', 280, 160),
      nodes: [cardBgNode, cardNestedBadge],
      rigs: [cardRig],
    },
    animations: [cardHoverClip],
    stateMachines: [cardStateMachine],
  };

  // Home Page Nodes: Group -> Frame -> Rect + Text (custom font) + Image + Clipped Layer + Component Instance + Unrelated Node
  const heroGroup: GroupNode = {
    id: 'node-hero-group',
    type: 'group',
    name: 'Hero Group',
    x: 40,
    y: 40,
    width: 640,
    height: 360,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
  };
  const heroFrame: FrameNode = {
    id: 'node-hero-frame',
    type: 'frame',
    name: 'Hero Frame',
    parentId: heroGroup.id,
    x: 60,
    y: 60,
    width: 600,
    height: 320,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    clipContent: true,
    style: { fill: '#111827', stroke: '#334155', strokeWidth: 1, radius: 16 },
  };
  const heroRect: RectNode = {
    ...createRectNode(1),
    id: 'node-hero-rect',
    name: 'Hero Accent',
    parentId: heroFrame.id,
    x: 80,
    y: 80,
    width: 140,
    height: 80,
  };
  const heroTitle: TextNode = {
    ...createTextNode(2),
    id: 'node-hero-title',
    name: 'Hero Headline',
    parentId: heroFrame.id,
    text: 'Editable Native Work',
    x: 80,
    y: 180,
    width: 340,
    height: 48,
    style: {
      fill: '#ffffff',
      fontFamily: '"BrandSans", system-ui, sans-serif',
      fontSize: 32,
      fontWeight: 700,
      letterSpacing: 0,
      lineHeight: 1.2,
      textAlign: 'left',
    },
  };
  const maskBaseCircle: EllipseNode = {
    id: 'node-mask-base',
    type: 'ellipse',
    name: 'Avatar Mask Base',
    x: 440,
    y: 80,
    width: 120,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fill: '#0f172a', stroke: 'transparent', strokeWidth: 0 },
  };
  const clippedHeroImage: ImageNode = {
    id: 'node-clipped-photo',
    type: 'image',
    name: 'Masked Hero Photo',
    assetId: heroImageAsset.id,
    clipMaskBaseId: maskBaseCircle.id,
    x: 430,
    y: 70,
    width: 140,
    height: 140,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fit: 'cover', radius: 0, stroke: 'transparent', strokeWidth: 0 },
  };
  const homeCardInstance: ComponentInstanceNode = {
    id: 'node-card-inst-1',
    type: 'component-instance',
    name: 'Primary Card',
    parentId: heroGroup.id,
    componentId: cardComponent.id,
    x: 80,
    y: 260,
    width: 280,
    height: 160,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    overrides: {},
  };
  const footerUnselectedRect: RectNode = {
    ...createRectNode(3),
    id: 'node-footer-box',
    name: 'Footer Strip',
    x: 0,
    y: 780,
    width: 1440,
    height: 80,
  };

  const heroRig: RigDefinition = {
    id: 'rig-hero',
    name: 'Hero Character Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-hero-spine',
    rootAnchor: { x: 150, y: 120, rotationDeg: 0, pinned: false },
    bones: [
      {
        id: 'bone-hero-spine',
        name: 'Spine',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 80 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, stretch: false, squashStretch: false },
      },
      {
        id: 'bone-hero-arm',
        name: 'Arm',
        parentBoneId: 'bone-hero-spine',
        restPose: { x: 0, y: 80, rotationDeg: 15, length: 50 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, stretch: false, squashStretch: false },
      },
    ],
    bindings: [
      {
        id: 'bind-hero-rect',
        kind: 'rigid',
        boneId: 'bone-hero-spine',
        targetNodeId: heroRect.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      },
      {
        id: 'bind-footer',
        kind: 'rigid',
        boneId: 'bone-hero-arm',
        targetNodeId: footerUnselectedRect.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const homePage: FolioPage = {
    ...homePageBase,
    id: 'page-home',
    name: 'Home',
    route: '/',
    document: {
      ...homePageBase.document,
      id: 'doc-home',
      name: 'Home Document',
      nodes: [
        heroGroup,
        heroFrame,
        heroRect,
        heroTitle,
        maskBaseCircle,
        clippedHeroImage,
        homeCardInstance,
        footerUnselectedRect,
      ],
      rigs: [heroRig],
    },
  };

  const aboutImageNode: ImageNode = {
    id: 'node-about-photo',
    type: 'image',
    name: 'About Photo',
    assetId: unusedImageAsset.id,
    x: 40,
    y: 40,
    width: 300,
    height: 200,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fit: 'cover', radius: 8, stroke: 'transparent', strokeWidth: 0 },
  };
  const aboutPage: FolioPage = {
    id: 'page-about',
    name: 'About',
    route: '/about',
    document: {
      ...createEmptyDocument('About Document', 1440, 900),
      id: 'doc-about',
      nodes: [aboutImageNode],
    },
  };

  // Page Animations & State Machine
  const heroIdleClip: AnimationClip = {
    id: 'clip-hero-idle',
    name: 'Hero Idle',
    pageId: homePage.id,
    durationMs: 600,
    loop: true,
    autoplay: true,
    tracks: [
      {
        id: 'tr-hero-opacity',
        targetNodeId: heroRect.id,
        property: 'opacity',
        keyframes: [
          { id: 'kf-hi-1', timeMs: 0, value: 0.85, easing: 'ease-in-out' },
          { id: 'kf-hi-2', timeMs: 600, value: 1, easing: 'ease-in-out' },
        ],
      },
      {
        id: 'tr-footer-opacity',
        targetNodeId: footerUnselectedRect.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-ft-1', timeMs: 0, value: 1, easing: 'linear' }],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const heroActiveClip: AnimationClip = {
    id: 'clip-hero-active',
    name: 'Hero Active',
    pageId: homePage.id,
    durationMs: 500,
    loop: false,
    autoplay: false,
    tracks: [
      {
        id: 'tr-hero-x',
        targetNodeId: heroRect.id,
        property: 'x',
        keyframes: [
          { id: 'kf-ha-1', timeMs: 0, value: 80, easing: 'ease-out' },
          { id: 'kf-ha-2', timeMs: 500, value: 160, easing: 'ease-out' },
        ],
      },
    ],
    boneTracks: [
      {
        id: 'bt-hero-spine',
        rigId: heroRig.id,
        boneId: 'bone-hero-spine',
        keyframes: [
          { id: 'bkf-h1', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'ease-out' },
          { id: 'bkf-h2', timeMs: 500, pose: { rotationDeg: 25 }, easing: 'ease-out' },
        ],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const aboutClip: AnimationClip = {
    id: 'clip-about-fade',
    name: 'About Fade',
    pageId: aboutPage.id,
    durationMs: 400,
    loop: false,
    autoplay: false,
    tracks: [
      {
        id: 'tr-about-op',
        targetNodeId: aboutImageNode.id,
        property: 'opacity',
        keyframes: [{ id: 'kf-ab-1', timeMs: 0, value: 1, easing: 'linear' }],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const heroStateMachine: AnimationStateMachine = {
    id: 'sm-hero',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Hero Controller',
    pageId: homePage.id,
    enabled: true,
    defaultStateId: 'st-hero-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'p-hero-active', name: 'isActive', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'st-hero-idle', name: 'Idle', clipId: heroIdleClip.id, playbackMode: 'loop', speed: 1 },
      { id: 'st-hero-active', name: 'Active', clipId: heroActiveClip.id, playbackMode: 'hold', speed: 1 },
    ],
    transitions: [
      {
        id: 't-hero-go',
        fromStateId: 'st-hero-idle',
        toStateId: 'st-hero-active',
        conditions: [{ id: 'c-hero-go', parameterId: 'p-hero-active', op: 'isTrue' }],
        hasExitTime: false,
        durationMs: 180,
        easing: 'ease-out',
        interruptionPolicy: 'any',
        priority: 10,
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  // Logic Graphs (including a raw secret header to verify secret hygiene during extraction)
  const homeLogicGraph: LogicGraph = {
    id: 'graph-home',
    name: 'Home Interaction',
    scope: 'page',
    targetId: homePage.id,
    nodes: [
      {
        id: 'ln-home-click',
        type: 'event.on-click',
        x: 40,
        y: 40,
        data: { targetNodeId: heroRect.id },
      },
      {
        id: 'ln-home-sm',
        type: 'action.media-animation',
        x: 280,
        y: 40,
        data: { targetKind: 'state-machine', stateMachineId: heroStateMachine.id, parameterId: 'p-hero-active', value: true },
      },
    ],
    connections: [
      {
        id: 'lc-home-1',
        sourceNodeId: 'ln-home-click',
        sourcePortId: 'exec',
        targetNodeId: 'ln-home-sm',
        targetPortId: 'exec',
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const cardLogicGraph: LogicGraph = {
    id: 'graph-comp-card',
    name: 'Card API & Hover',
    scope: 'component',
    targetId: cardComponent.id,
    networkSettings: {
      baseUrl: 'https://api.example.com',
      globalHeaders: 'Authorization: Bearer raw-super-secret-token-123\nX-App: Folio',
      authSecretRef: 'FOLIO_CARD_KEY',
    },
    nodes: [
      {
        id: 'ln-card-click',
        type: 'event.on-click',
        x: 20,
        y: 20,
        data: { targetNodeId: cardBgNode.id },
      },
    ],
    connections: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const aboutLogicGraph: LogicGraph = {
    id: 'graph-about',
    name: 'About Interaction',
    scope: 'page',
    targetId: aboutPage.id,
    nodes: [
      {
        id: 'ln-about-click',
        type: 'event.on-click',
        x: 20,
        y: 20,
        data: { targetNodeId: aboutImageNode.id },
      },
    ],
    connections: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  return {
    ...base,
    activePageId: homePage.id,
    pages: [homePage, aboutPage],
    components: [cardComponent, badgeComponent],
    assets: [heroImageAsset, brandFontAsset, badgeImageAsset, unusedImageAsset],
    animations: [heroIdleClip, heroActiveClip, aboutClip],
    stateMachines: [heroStateMachine],
    logicGraphs: [homeLogicGraph, cardLogicGraph, aboutLogicGraph],
  };
}

describe('Template Extraction Layer V1', () => {
  it('extracts a full native Page with transitive components, animations, state machines, rigs, sanitized logic graphs, and required assets only', () => {
    const project = buildRichNativeFixtureProject();
    const extraction = extractPageTemplateContent(project, { pageId: 'page-home' });

    expect(extraction.suggestedKind).toBe('page');
    expect(extraction.content.pages?.map((p) => p.id)).toEqual(['page-home']);
    expect(extraction.content.components?.map((c) => c.id)).toEqual(['comp-card', 'comp-badge']);
    expect(extraction.content.animations?.map((a) => a.id)).toEqual(['clip-hero-idle', 'clip-hero-active']);
    expect(extraction.content.stateMachines?.map((sm) => sm.id)).toEqual(['sm-hero']);
    expect(extraction.content.pages?.[0].document.rigs?.map((r) => r.id)).toEqual(['rig-hero']);
    expect(extraction.content.logicGraphs?.map((g) => g.id)).toEqual(['graph-home', 'graph-comp-card']);

    // Required assets: hero image, BrandSans custom font, and nested badge image; unrelated about photo MUST be excluded.
    expect(extraction.content.assets?.map((a) => a.id)).toEqual([
      'asset-hero-img',
      'asset-font-brand',
      'asset-badge-img',
    ]);

    // Network secrets in extracted logic graphs MUST be sanitized without leaking raw tokens.
    const extractedCardGraph = extraction.content.logicGraphs?.find((g) => g.id === 'graph-comp-card');
    expect(extractedCardGraph?.networkSettings?.globalHeaders ?? '').not.toContain('raw-super-secret-token-123');
    expect(extractedCardGraph?.networkSettings?.authSecretRef).toBe('FOLIO_CARD_KEY');

    // Manifest accurately reflects both top-level and embedded component animations/stateMachines/rigs.
    expect(extraction.manifest).toEqual({
      pageCount: 1,
      componentCount: 2,
      nodeCount: 8 + 2 + 1, // 8 page nodes + 2 card nodes + 1 badge node
      logicGraphCount: 2,
      logicNodeCount: 3,
      animationCount: 3, // clip-hero-idle, clip-hero-active, embedded clip-card-hover
      stateMachineCount: 2, // sm-hero, embedded sm-card
      rigCount: 2, // rig-hero (page), rig-card (component)
      assetCount: 3,
    });

    const record = createTemplatePackageFromExtraction(extraction, {
      ownerType: 'admin',
      id: 'tpl-page-home',
      now: NOW,
      metadata: {
        name: 'Landing Hero Page',
        author: 'FOLIO Team',
        releaseDate: '2026-12-02',
        kind: 'page',
      },
    });
    expect(record.draft.metadata.kind).toBe('page');
    expect(record.draft.manifest).toEqual(extraction.manifest);
    expect(validateTemplatePackageRecord(record)).toEqual([]);
  });

  it('extracts a Component Master with nested component, embedded animation/state machine/rig, logic graph, and preserves primary kind="component"', () => {
    const project = buildRichNativeFixtureProject();
    const extraction = extractComponentTemplateContent(project, { componentId: 'comp-card' });

    expect(extraction.suggestedKind).toBe('component');
    expect(extraction.content.pages).toBeUndefined();
    expect(extraction.content.components?.map((c) => c.id)).toEqual(['comp-card', 'comp-badge']);
    expect(extraction.content.components?.[0].animations?.map((a) => a.id)).toEqual(['clip-card-hover']);
    expect(extraction.content.components?.[0].stateMachines?.map((sm) => sm.id)).toEqual(['sm-card']);
    expect(extraction.content.components?.[0].document.rigs?.map((r) => r.id)).toEqual(['rig-card']);
    expect(extraction.content.logicGraphs?.map((g) => g.id)).toEqual(['graph-comp-card']);
    expect(extraction.content.assets?.map((a) => a.id)).toEqual(['asset-badge-img']);

    // Manifest reports embedded animations/stateMachines/rigs while author's primary kind stays "component".
    expect(extraction.manifest).toEqual({
      pageCount: 0,
      componentCount: 2,
      nodeCount: 3,
      logicGraphCount: 1,
      logicNodeCount: 1,
      animationCount: 1,
      stateMachineCount: 1,
      rigCount: 1,
      assetCount: 1,
    });

    const record = createTemplatePackageFromExtraction(extraction, {
      ownerType: 'admin',
      id: 'tpl-comp-card',
      now: NOW,
      metadata: {
        name: 'Interactive Card Master',
        author: 'FOLIO Admin',
        releaseDate: '2026-12-02',
        kind: 'component',
      },
    });
    expect(record.draft.metadata.kind).toBe('component');
    expect(record.draft.manifest).toEqual(deriveTemplateManifest(record.draft.content));
    expect(validateTemplatePackageRecord(record)).toEqual([]);
  });

  it('extracts Canvas Node selections while preserving parent-child hierarchy, clipping masks, scoped tracks/rigs, state machines, and stripping dangling external refs', () => {
    const project = buildRichNativeFixtureProject();

    // 1. Selecting the Hero Group pulls its entire descendant subtree (Frame, Rect, Title, Card Instance)
    const groupExtraction = extractNodeSelectionTemplateContent(project, {
      pageId: 'page-home',
      nodeIds: ['node-hero-group'],
    });

    expect(groupExtraction.suggestedKind).toBe('node');
    expect(groupExtraction.content.nodes?.map((n) => n.id)).toEqual([
      'node-hero-group',
      'node-hero-frame',
      'node-hero-rect',
      'node-hero-title',
      'node-card-inst-1',
    ]);
    // Parent-child links inside the extracted subset remain intact
    const extractedFrame = groupExtraction.content.nodes?.find((n) => n.id === 'node-hero-frame');
    const extractedRect = groupExtraction.content.nodes?.find((n) => n.id === 'node-hero-rect');
    expect(extractedFrame?.parentId).toBe('node-hero-group');
    expect(extractedRect?.parentId).toBe('node-hero-frame');

    // Transitive components & BrandSans custom font + nested badge image are resolved
    expect(groupExtraction.content.components?.map((c) => c.id)).toEqual(['comp-card', 'comp-badge']);
    expect(groupExtraction.content.assets?.map((a) => a.id)).toEqual(['asset-font-brand', 'asset-badge-img']);

    // Page clips are filtered cleanly so footer tracks targeting unselected nodes are excluded
    const extractedIdle = groupExtraction.content.animations?.find((c) => c.id === 'clip-hero-idle');
    expect(extractedIdle?.tracks.map((t) => t.targetNodeId)).toEqual(['node-hero-rect']);

    // Rig bindings are filtered cleanly to extracted nodes only (footer binding excluded)
    const extractedHeroRig = groupExtraction.content.rigs?.find((r) => r.id === 'rig-hero');
    expect(extractedHeroRig?.bindings.map((b) => b.targetNodeId)).toEqual(['node-hero-rect']);
    expect(extractedHeroRig?.bones).toHaveLength(2);

    // State machine & logic graphs targeting extracted nodes/components are preserved
    expect(groupExtraction.content.stateMachines?.map((sm) => sm.id)).toEqual(['sm-hero']);
    expect(groupExtraction.content.logicGraphs?.map((g) => g.id)).toEqual(['graph-home', 'graph-comp-card']);

    const groupRecord = createTemplatePackageFromExtraction(groupExtraction, {
      ownerType: 'admin',
      metadata: {
        name: 'Hero Section Group',
        author: 'FOLIO Admin',
        releaseDate: '2026-12-02',
      },
    });
    expect(groupRecord.draft.metadata.kind).toBe('node');
    expect(validateTemplatePackageRecord(groupRecord)).toEqual([]);

    // 2. Selecting ONLY a child inside a Frame strips its external dangling parentId safely
    const leafExtraction = extractNodeSelectionTemplateContent(project, {
      pageId: 'page-home',
      nodeIds: ['node-hero-title'],
    });
    expect(leafExtraction.content.nodes?.map((n) => n.id)).toEqual(['node-hero-title']);
    expect(leafExtraction.content.nodes?.[0].parentId).toBeUndefined();
    expect(leafExtraction.content.assets?.map((a) => a.id)).toEqual(['asset-font-brand']);

    // 3. Selecting a clipped layer preserves its clipMaskBaseId by pulling the base mask layer
    const clippedExtraction = extractNodeSelectionTemplateContent(project, {
      pageId: 'page-home',
      nodeIds: ['node-clipped-photo'],
    });
    expect(clippedExtraction.content.nodes?.map((n) => n.id)).toEqual([
      'node-mask-base',
      'node-clipped-photo',
    ]);
    expect(clippedExtraction.content.nodes?.[1].clipMaskBaseId).toBe('node-mask-base');
    expect(clippedExtraction.content.assets?.map((a) => a.id)).toEqual(['asset-hero-img']);

    // 4. Opting out of pulling clipping mask bases strips the external dangling clipMaskBaseId cleanly
    const unmaskedExtraction = extractNodeSelectionTemplateContent(project, {
      pageId: 'page-home',
      nodeIds: ['node-clipped-photo'],
      includeClippingMaskBases: false,
    });
    expect(unmaskedExtraction.content.nodes?.map((n) => n.id)).toEqual(['node-clipped-photo']);
    expect(unmaskedExtraction.content.nodes?.[0].clipMaskBaseId).toBeUndefined();

    // 5. Extracting selected nodes directly from a Component Master canvas
    const compNodeExtraction = extractNodeSelectionTemplateContent(project, {
      componentId: 'comp-card',
      nodeIds: ['card-bg'],
    });
    expect(compNodeExtraction.content.nodes?.map((n) => n.id)).toEqual(['card-bg']);
    expect(compNodeExtraction.content.animations?.map((a) => a.id)).toEqual(['clip-card-hover']);
    expect(compNodeExtraction.content.stateMachines?.map((sm) => sm.id)).toEqual(['sm-card']);
    expect(compNodeExtraction.content.rigs?.map((r) => r.id)).toEqual(['rig-card']);
  });

  it('extracts Animation Clips, State Machines (auto-resolving clip & bone-rig dependencies), and Rigs across Page and Component scopes', () => {
    const project = buildRichNativeFixtureProject();

    // Selecting ONLY the page state machine automatically pulls both referenced clips AND rig-hero via boneTracks!
    const pageAnimExtraction = extractAnimationTemplateContent(project, {
      source: { scope: 'page', pageId: 'page-home' },
      stateMachineIds: ['sm-hero'],
    });

    expect(pageAnimExtraction.suggestedKind).toBe('animation');
    expect(pageAnimExtraction.content.stateMachines?.map((sm) => sm.id)).toEqual(['sm-hero']);
    expect(pageAnimExtraction.content.animations?.map((c) => c.id)).toEqual([
      'clip-hero-idle',
      'clip-hero-active',
    ]);
    expect(pageAnimExtraction.content.rigs?.map((r) => r.id)).toEqual(['rig-hero']);
    expect(pageAnimExtraction.manifest).toEqual({
      pageCount: 0,
      componentCount: 0,
      nodeCount: 0,
      logicGraphCount: 0,
      logicNodeCount: 0,
      animationCount: 2,
      stateMachineCount: 1,
      rigCount: 1,
      assetCount: 0,
    });

    const animRecord = createTemplatePackageFromExtraction(pageAnimExtraction, {
      ownerType: 'admin',
      id: 'tpl-anim-hero',
      now: NOW,
      metadata: {
        name: 'Hero State Machine Preset',
        author: 'FOLIO Motion',
        releaseDate: '2026-12-02',
        kind: 'animation',
      },
    });
    expect(validateTemplatePackageRecord(animRecord)).toEqual([]);

    // Component scope animation extraction
    const compAnimExtraction = extractAnimationTemplateContent(project, {
      source: { scope: 'component', componentId: 'comp-card' },
      stateMachineIds: ['sm-card'],
    });
    expect(compAnimExtraction.content.stateMachines?.map((sm) => sm.id)).toEqual(['sm-card']);
    expect(compAnimExtraction.content.animations?.map((c) => c.id)).toEqual(['clip-card-hover']);
    expect(compAnimExtraction.content.rigs?.map((r) => r.id)).toEqual(['rig-card']);
  });

  it('extracts multi-category Bundles with deduplication and works seamlessly with draft revisions and version publishing', () => {
    const project = buildRichNativeFixtureProject();

    const bundleExtraction = extractBundleTemplateContent(project, {
      pageIds: ['page-about'],
      componentIds: ['comp-card'],
      nodeSelections: [{ pageId: 'page-home', nodeIds: ['node-clipped-photo'] }],
      stateMachineIds: ['sm-hero'],
      logicGraphIds: ['graph-home'],
    });

    expect(bundleExtraction.suggestedKind).toBe('bundle');
    expect(bundleExtraction.content.pages?.map((p) => p.id)).toEqual(['page-about']);
    expect(bundleExtraction.content.components?.map((c) => c.id)).toEqual(['comp-card', 'comp-badge']);
    expect(bundleExtraction.content.nodes?.map((n) => n.id)).toEqual([
      'node-mask-base',
      'node-clipped-photo',
    ]);
    expect(bundleExtraction.content.stateMachines?.map((sm) => sm.id)).toEqual(['sm-hero']);
    expect(bundleExtraction.content.rigs?.map((r) => r.id)).toEqual(['rig-hero']);
    expect(bundleExtraction.content.assets?.map((a) => a.id)).toEqual([
      'asset-unused-about',
      'asset-badge-img',
      'asset-hero-img',
    ]);

    const initial = createTemplatePackageFromExtraction(bundleExtraction, {
      ownerType: 'admin',
      id: 'tpl-bundle-kit',
      now: NOW,
      metadata: {
        name: 'Starter Motion Kit',
        author: 'FOLIO Team',
        releaseDate: '2026-12-02',
        kind: 'bundle',
      },
    });
    expect(validateTemplatePackageRecord(initial)).toEqual([]);

    // Publish v1.0.0 -> update draft under same ID -> republish v1.0.1
    const published = publishTemplateVersion(initial, 'official', '2026-12-02T11:00:00.000Z');
    const updatedDraft = saveTemplateDraft(
      published,
      { ...initial.draft.metadata, name: 'Starter Motion Kit v2' },
      bundleExtraction.content,
      '2026-12-02T12:00:00.000Z',
    );
    expect(updatedDraft.id).toBe('tpl-bundle-kit');
    expect(updatedDraft.currentVersion).toBe('1.0.0');
    expect(updatedDraft.draft.revision).toBe(2);
    expect(validateTemplatePackageRecord(updatedDraft)).toEqual([]);
  });

  it('never mutates the source project during extraction or when extracted outputs are later edited', () => {
    const project = buildRichNativeFixtureProject();
    const originalSnapshot = structuredClone(project);

    const pageRes = extractPageTemplateContent(project, { pageId: 'page-home' });
    const compRes = extractComponentTemplateContent(project, { componentId: 'comp-card' });
    const nodeRes = extractNodeSelectionTemplateContent(project, {
      pageId: 'page-home',
      nodeIds: ['node-hero-group', 'node-clipped-photo'],
    });
    const animRes = extractAnimationTemplateContent(project, {
      source: { scope: 'page', pageId: 'page-home' },
      stateMachineIds: ['sm-hero'],
    });
    const bundleRes = extractBundleTemplateContent(project, {
      pageIds: ['page-home'],
      componentIds: ['comp-card'],
    });

    // Source project must remain byte-for-byte identical immediately after all extractions.
    expect(project).toEqual(originalSnapshot);

    // Mutate every extracted structure aggressively and verify source remains untouched.
    pageRes.content.pages![0].name = 'MUTATED PAGE';
    pageRes.content.pages![0].document.nodes[0].name = 'MUTATED NODE';
    pageRes.content.pages![0].document.rigs![0].bones[0].restPose.length = 9999;
    compRes.content.components![0].name = 'MUTATED COMP';
    compRes.content.components![0].animations![0].durationMs = 9999;
    nodeRes.content.nodes![0].x = -9999;
    animRes.content.stateMachines![0].name = 'MUTATED SM';
    bundleRes.content.assets![0].name = 'MUTATED ASSET';

    expect(project).toEqual(originalSnapshot);
  });

  it('throws clear, actionable errors for empty or invalid selections across every extractor', () => {
    const project = buildRichNativeFixtureProject();

    expect(() => extractPageTemplateContent(project, { pageIds: [] })).toThrow(
      /select at least one page/i,
    );
    expect(() => extractPageTemplateContent(project, { pageId: 'page-missing' })).toThrow(
      /Page "page-missing" was not found/i,
    );
    expect(() => extractPageTemplateContent({ ...project, pages: [] })).toThrow(/no pages/i);

    expect(() => extractComponentTemplateContent(project, { componentIds: [] })).toThrow(
      /select at least one component/i,
    );
    expect(() => extractComponentTemplateContent(project, { componentId: 'comp-missing' })).toThrow(
      /Component "comp-missing" was not found/i,
    );

    expect(() =>
      extractNodeSelectionTemplateContent(project, { pageId: 'page-home', nodeIds: [] }),
    ).toThrow(/select at least one node/i);
    expect(() =>
      extractNodeSelectionTemplateContent(project, {
        pageId: 'page-home',
        nodeIds: ['node-does-not-exist'],
      }),
    ).toThrow(/Selected node "node-does-not-exist" was not found/i);
    expect(() =>
      extractNodeSelectionTemplateContent(project, {
        componentId: 'comp-missing',
        nodeIds: ['card-bg'],
      }),
    ).toThrow(/Component "comp-missing" was not found/i);

    expect(() => extractAnimationTemplateContent(project, {})).toThrow(
      /select at least one animation clip, state machine, or rig/i,
    );
    expect(() =>
      extractAnimationTemplateContent(project, {
        source: { scope: 'page', pageId: 'page-home' },
        animationIds: ['clip-missing'],
      }),
    ).toThrow(/Animation clip "clip-missing" was not found/i);
    expect(() =>
      extractAnimationTemplateContent(project, {
        source: { scope: 'page', pageId: 'page-home' },
        stateMachineIds: ['sm-missing'],
      }),
    ).toThrow(/Animation state machine "sm-missing" was not found/i);
    expect(() =>
      extractAnimationTemplateContent(project, {
        source: { scope: 'page', pageId: 'page-home' },
        rigIds: ['rig-missing'],
      }),
    ).toThrow(/Rig "rig-missing" was not found/i);

    expect(() => extractBundleTemplateContent(project, {})).toThrow(
      /select at least one item to extract a bundle/i,
    );
    expect(() =>
      extractBundleTemplateContent(project, { logicGraphIds: ['graph-missing'] }),
    ).toThrow(/Logic graph "graph-missing" was not found/i);
    expect(() =>
      extractBundleTemplateContent(project, { assetIds: ['asset-missing'] }),
    ).toThrow(/Asset "asset-missing" was not found/i);
  });

  describe('IndexedDB v3 Template Persistence Round-Trip', () => {
    const originalIndexedDb = globalThis.indexedDB;

    afterEach(() => {
      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: originalIndexedDb,
      });
    });

    function installInMemoryIndexedDb(): void {
      const stores = new Map<string, Map<string, unknown>>();
      let currentVersion = 0;

      const createFakeDb = () => ({
        objectStoreNames: {
          contains: (name: string) => stores.has(name),
        },
        createObjectStore: (name: string) => {
          if (!stores.has(name)) stores.set(name, new Map());
          return {};
        },
        transaction: (storeName: string) => {
          const store = stores.get(storeName);
          if (!store) throw new Error(`Missing object store "${storeName}"`);
          let aborted = false;
          const tx: {
            oncomplete: ((ev?: Event) => void) | null;
            onerror: ((ev?: Event) => void) | null;
            onabort: ((ev?: Event) => void) | null;
            error: unknown;
            abort: () => void;
            objectStore: () => unknown;
          } = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            error: null,
            abort: () => {
              aborted = true;
              queueMicrotask(() => tx.onabort?.());
            },
            objectStore: () => ({
              put: (value: { id: string }) => {
                store.set(value.id, structuredClone(value));
                queueMicrotask(() => {
                  if (!aborted) tx.oncomplete?.();
                });
                return {};
              },
              get: (key: string) => {
                const req: { result: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
                  result: store.has(key) ? structuredClone(store.get(key)) : undefined,
                  onsuccess: null,
                  onerror: null,
                };
                queueMicrotask(() => {
                  req.onsuccess?.();
                  if (!aborted) tx.oncomplete?.();
                });
                return req;
              },
              getAll: () => {
                const req: { result: unknown[]; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
                  result: [...store.values()].map((item) => structuredClone(item)),
                  onsuccess: null,
                  onerror: null,
                };
                queueMicrotask(() => {
                  req.onsuccess?.();
                  if (!aborted) tx.oncomplete?.();
                });
                return req;
              },
              delete: (key: string) => {
                store.delete(key);
                queueMicrotask(() => {
                  if (!aborted) tx.oncomplete?.();
                });
                return {};
              },
            }),
          };
          return tx;
        },
        close: () => {},
      });

      const fakeFactory = {
        open: (_name: string, version?: number) => {
          const req: {
            result: unknown;
            error: unknown;
            onupgradeneeded: (() => void) | null;
            onsuccess: (() => void) | null;
            onerror: (() => void) | null;
          } = {
            result: null,
            error: null,
            onupgradeneeded: null,
            onsuccess: null,
            onerror: null,
          };
          queueMicrotask(() => {
            const db = createFakeDb();
            req.result = db;
            const targetVersion = version ?? 1;
            if (targetVersion > currentVersion) {
              currentVersion = targetVersion;
              req.onupgradeneeded?.();
            }
            req.onsuccess?.();
          });
          return req;
        },
      };

      Object.defineProperty(globalThis, 'indexedDB', {
        configurable: true,
        writable: true,
        value: fakeFactory,
      });
    }

    it('persists, reloads, filters, updates under same ID, and enforces delete guards on extracted packages', async () => {
      installInMemoryIndexedDb();
      const project = buildRichNativeFixtureProject();

      const pageRecord = createTemplatePackageFromExtraction(
        extractPageTemplateContent(project, { pageId: 'page-home' }),
        {
          ownerType: 'admin',
          id: 'tpl-idb-page',
          now: '2026-12-02T10:00:00.000Z',
          metadata: {
            name: 'Home Landing Page',
            author: 'FOLIO Admin',
            releaseDate: '2026-12-02',
            kind: 'page',
          },
        },
      );
      const compRecord = createTemplatePackageFromExtraction(
        extractComponentTemplateContent(project, { componentId: 'comp-card' }),
        {
          ownerType: 'admin',
          id: 'tpl-idb-comp',
          now: '2026-12-02T11:00:00.000Z',
          metadata: {
            name: 'Card Master',
            author: 'FOLIO Admin',
            releaseDate: '2026-12-02',
            kind: 'component',
          },
        },
      );

      await saveTemplatePackageRecord(pageRecord);
      await saveTemplatePackageRecord(compRecord);

      const loadedPage = await loadTemplatePackageRecord('tpl-idb-page');
      expect(loadedPage).toEqual(pageRecord);
      expect(validateTemplatePackageRecord(loadedPage)).toEqual([]);

      const allListed = await listTemplatePackageRecords();
      expect(allListed.map((r) => r.id)).toEqual(['tpl-idb-comp', 'tpl-idb-page']);

      const onlyComponents = await listTemplatePackageRecords({ kind: 'component' });
      expect(onlyComponents.map((r) => r.id)).toEqual(['tpl-idb-comp']);

      // Draft deletion succeeds for unpublished private draft
      await deleteTemplatePackageRecord('tpl-idb-comp');
      expect(await loadTemplatePackageRecord('tpl-idb-comp')).toBeNull();

      // Published official template cannot be hard-deleted
      const publishedPage = publishTemplateVersion(pageRecord, 'official', '2026-12-02T12:00:00.000Z');
      await saveTemplatePackageRecord(publishedPage);
      await expect(deleteTemplatePackageRecord('tpl-idb-page')).rejects.toThrow(
        /archived instead of deleted/i,
      );
    });
  });

  it('prunes Node Logic nodes, connections, and frames referencing unselected external nodes during node selection extraction', () => {
    const project = buildRichNativeFixtureProject();
    const homeGraph = project.logicGraphs.find((g) => g.id === 'graph-home')!;
    homeGraph.nodes.push(
      {
        id: 'ln-footer-click',
        type: 'event.on-click',
        x: 40,
        y: 220,
        data: { targetNodeId: 'node-footer-unselected' },
      },
      {
        id: 'ln-footer-action',
        type: 'action.toggle-visibility',
        x: 280,
        y: 220,
        data: { targetNodeId: 'node-footer-unselected' },
      },
    );
    homeGraph.connections.push({
      id: 'lc-footer-1',
      sourceNodeId: 'ln-footer-click',
      sourcePortId: 'out',
      targetNodeId: 'ln-footer-action',
      targetPortId: 'in',
    });
    homeGraph.frames = [
      {
        id: 'frame-mixed',
        title: 'Mixed Frame',
        color: '#3b82f6',
        childNodeIds: ['ln-home-click', 'ln-footer-click'],
        bounds: { x: 0, y: 0, width: 400, height: 300 },
        isBaked: false,
      },
      {
        id: 'frame-footer-only',
        title: 'Footer Frame',
        color: '#64748b',
        childNodeIds: ['ln-footer-click', 'ln-footer-action'],
        bounds: { x: 0, y: 200, width: 400, height: 120 },
        isBaked: false,
      },
    ];

    const result = extractNodeSelectionTemplateContent(project, {
      pageId: 'page-home',
      nodeIds: ['node-hero-rect'],
    });

    const extractedGraph = result.content.logicGraphs?.find((g) => g.id === 'graph-home');
    expect(extractedGraph).toBeDefined();
    // Valid hero flow is preserved
    expect(extractedGraph!.nodes.map((n) => n.id)).toEqual(['ln-home-click', 'ln-home-sm']);
    expect(extractedGraph!.connections.map((c) => c.id)).toEqual(['lc-home-1']);
    // Unselected footer logic nodes and connections are stripped cleanly
    expect(JSON.stringify(extractedGraph)).not.toContain('node-footer-unselected');
    expect(JSON.stringify(extractedGraph)).not.toContain('ln-footer-click');
    // Frames drop unselected childNodeIds and omit completely emptied frames
    expect(extractedGraph!.frames?.map((f) => f.id)).toEqual(['frame-mixed']);
    expect(extractedGraph!.frames?.[0].childNodeIds).toEqual(['ln-home-click']);
  });
});
