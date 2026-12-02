import { describe, expect, it } from 'vitest';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createWorkspaceCommandClient } from '../src/app/mainCanvasCommandClient';
import { createComponentInstance } from '../src/core/document/components';
import { createEmptyDocument, createInitialProject } from '../src/core/document/factory';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type AssetReference,
  type ComponentDefinition,
  type FolioPage,
  type FolioProject,
  type ImageNode,
  type LogicGraph,
  type RectNode,
  type RigDefinition,
  type TextNode,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import {
  buildTemplateApplyPlan,
  getAvailableTemplateApplyModes,
} from '../src/core/templates/templateApply';
import {
  createTemplatePackageFromExtraction,
  extractAnimationTemplateContent,
  extractBundleTemplateContent,
  extractComponentTemplateContent,
  extractNodeSelectionTemplateContent,
  extractPageTemplateContent,
} from '../src/core/templates/templateExtraction';

const NOW = '2026-12-02T12:00:00.000Z';

function buildFixtureProject(): FolioProject {
  const project = createInitialProject('Template Apply Fixture');
  const homeBase = project.pages[0];

  const heroAsset: AssetReference = {
    id: 'asset-hero-img',
    kind: 'image',
    name: 'hero.png',
    mimeType: 'image/png',
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    sha256: 'a'.repeat(64),
    width: 640,
    height: 360,
    createdAt: NOW,
  };

  // Nested components: icon inside card
  const iconRect: RectNode = {
    id: 'node-icon-shape',
    type: 'rect',
    name: 'Icon Shape',
    x: 4,
    y: 4,
    width: 24,
    height: 24,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fill: '#3b82f6', stroke: 'transparent', strokeWidth: 0, radius: 6 },
  };
  const iconComponent: ComponentDefinition = {
    id: 'comp-icon',
    name: 'Badge Icon',
    scope: 'global',
    createdAt: NOW,
    updatedAt: NOW,
    document: {
      ...createEmptyDocument('Badge Icon Master', 32, 32),
      id: 'doc-comp-icon',
      nodes: [iconRect],
    },
  };

  const cardBg: RectNode = {
    id: 'node-card-bg',
    type: 'rect',
    name: 'Card BG',
    x: 0,
    y: 0,
    width: 280,
    height: 160,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fill: '#182032', stroke: '#334155', strokeWidth: 1, radius: 12 },
  };
  const nestedIconInstance = {
    ...createComponentInstance(iconComponent, 16, 16),
    id: 'node-card-icon-inst',
  };
  const cardCompClip: AnimationClip = {
    id: 'clip-card-pulse',
    name: 'Card Pulse',
    pageId: 'component-master',
    durationMs: 600,
    loop: true,
    autoplay: true,
    tracks: [
      {
        id: 'tr-card-op',
        targetNodeId: cardBg.id,
        property: 'opacity',
        keyframes: [
          { id: 'kf-c1', timeMs: 0, value: 0.9, easing: 'ease-in-out' },
          { id: 'kf-c2', timeMs: 600, value: 1, easing: 'ease-in-out' },
        ],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const cardComponent: ComponentDefinition = {
    id: 'comp-card',
    name: 'Metric Card',
    scope: 'global',
    createdAt: NOW,
    updatedAt: NOW,
    document: {
      ...createEmptyDocument('Metric Card Master', 280, 160),
      id: 'doc-comp-card',
      nodes: [cardBg, nestedIconInstance],
    },
    animations: [cardCompClip],
  };

  const heroRect: RectNode = {
    id: 'node-hero-rect',
    type: 'rect',
    name: 'Hero Panel',
    x: 80,
    y: 60,
    width: 480,
    height: 220,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fill: '#2563eb', stroke: 'transparent', strokeWidth: 0, radius: 16 },
  };
  const heroHeading: TextNode = {
    id: 'node-hero-title',
    type: 'text',
    name: 'Hero Heading',
    x: 112,
    y: 100,
    width: 320,
    height: 44,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    text: 'Build Visually with FOLIO',
    style: {
      fill: '#ffffff',
      fontFamily: 'Inter',
      fontSize: 28,
      fontWeight: 700,
      lineHeight: 1.2,
      letterSpacing: 0,
      textAlign: 'left',
    },
  };
  const heroImage: ImageNode = {
    id: 'node-hero-image',
    type: 'image',
    name: 'Hero Image',
    assetId: heroAsset.id,
    x: 600,
    y: 60,
    width: 240,
    height: 160,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: { fit: 'cover', radius: 10, stroke: 'transparent', strokeWidth: 0 },
  };
  const cardInstance = {
    ...createComponentInstance(cardComponent, 80, 320),
    id: 'node-home-card-inst',
  };

  const heroRig: RigDefinition = {
    id: 'rig-hero',
    name: 'Hero Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-hero-root',
    rootAnchor: { x: 80, y: 60, rotationDeg: 0, pinned: false },
    bones: [
      {
        id: 'bone-hero-root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 90, scaleX: 1, scaleY: 1 },
        joint: { type: 'hinge' },
        capabilities: { anchor: true, rigid: true, stretch: false, squashStretch: false },
      },
    ],
    bindings: [
      {
        id: 'bind-hero-rect',
        kind: 'rigid',
        boneId: 'bone-hero-root',
        targetNodeId: heroRect.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const homePage: FolioPage = {
    ...homeBase,
    id: 'page-home',
    name: 'Home',
    route: '/',
    document: {
      ...homeBase.document,
      id: 'doc-home',
      nodes: [heroRect, heroHeading, heroImage, cardInstance],
      rigs: [heroRig],
    },
  };

  const heroClip: AnimationClip = {
    id: 'clip-hero-enter',
    name: 'Hero Enter',
    pageId: homePage.id,
    durationMs: 800,
    loop: false,
    autoplay: true,
    tracks: [
      {
        id: 'tr-hero-opacity',
        targetNodeId: heroRect.id,
        property: 'opacity',
        keyframes: [
          { id: 'kf-h1', timeMs: 0, value: 0, easing: 'ease-out' },
          { id: 'kf-h2', timeMs: 800, value: 1, easing: 'ease-out' },
        ],
      },
      {
        id: 'tr-hero-x',
        targetNodeId: heroRect.id,
        property: 'x',
        keyframes: [
          { id: 'kf-hx1', timeMs: 0, value: 40, easing: 'ease-out' },
          { id: 'kf-hx2', timeMs: 800, value: 80, easing: 'ease-out' },
        ],
      },
    ],
    boneTracks: [
      {
        id: 'bt-hero-root',
        rigId: heroRig.id,
        boneId: 'bone-hero-root',
        keyframes: [
          { id: 'bkf-1', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'ease-out' },
          { id: 'bkf-2', timeMs: 800, pose: { rotationDeg: 18 }, easing: 'ease-out' },
        ],
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const heroSm: AnimationStateMachine = {
    id: 'sm-hero',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: 'Hero State Machine',
    pageId: homePage.id,
    enabled: true,
    defaultStateId: 'st-enter',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'param-go', name: 'go', type: 'boolean', defaultValue: true }],
    states: [
      { id: 'st-enter', name: 'Enter', clipId: heroClip.id, playbackMode: 'once', speed: 1 },
    ],
    transitions: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const homeGraph: LogicGraph = {
    id: 'graph-home',
    name: 'Home Interactions',
    scope: 'page',
    targetId: homePage.id,
    nodes: [
      {
        id: 'ln-click',
        type: 'event.on-click',
        x: 40,
        y: 40,
        data: { targetNodeId: heroRect.id },
      },
      {
        id: 'ln-play',
        type: 'action.media-animation',
        x: 260,
        y: 40,
        data: {
          targetKind: 'state-machine',
          stateMachineId: heroSm.id,
          clipId: heroClip.id,
          targetNodeId: heroRect.id,
        },
      },
    ],
    connections: [
      {
        id: 'lc-1',
        sourceNodeId: 'ln-click',
        sourcePortId: 'out',
        targetNodeId: 'ln-play',
        targetPortId: 'in',
      },
    ],
    variables: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const cardGraph: LogicGraph = {
    id: 'graph-card',
    name: 'Card Click Logic',
    scope: 'component',
    targetId: cardComponent.id,
    nodes: [
      {
        id: 'ln-card-click',
        type: 'event.on-click',
        x: 20,
        y: 20,
        data: { targetNodeId: cardBg.id },
      },
    ],
    connections: [],
    variables: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  return {
    ...project,
    activePageId: homePage.id,
    pages: [homePage],
    components: [iconComponent, cardComponent],
    assets: [heroAsset],
    animations: [heroClip],
    stateMachines: [heroSm],
    logicGraphs: [homeGraph, cardGraph],
  };
}

function createWorkspaceHarness(initialProject: FolioProject) {
  const store = createCanonicalEditorStore(createEditorState(initialProject), {
    workspace: 'main',
  });
  const client = createWorkspaceCommandClient(store, 'main');
  return { store, client };
}

describe('Template Apply Engine V1 (Reverse Adapter + Atomic Native Undo/Redo)', () => {
  it('offers appropriate apply modes for each template category', () => {
    const fixture = buildFixtureProject();

    const pageModes = getAvailableTemplateApplyModes(
      extractPageTemplateContent(fixture, { pageId: 'page-home' }).content,
      'page',
      false,
    );
    expect(pageModes[0]?.mode).toBe('page');

    const compModes = getAvailableTemplateApplyModes(
      extractComponentTemplateContent(fixture, { componentId: 'comp-card' }).content,
      'component',
      false,
    );
    expect(compModes.map((m) => m.mode)).toEqual(['component-with-instance', 'component-rack']);

    const animModes = getAvailableTemplateApplyModes(
      extractAnimationTemplateContent(fixture, {
        source: { scope: 'page', pageId: 'page-home' },
        animationIds: ['clip-hero-enter'],
        stateMachineIds: ['sm-hero'],
        rigIds: ['rig-hero'],
      }).content,
      'animation',
      true,
    );
    expect(animModes[0]?.mode).toBe('animation');
    expect(animModes[0]?.label).toContain('Selected Layer');
  });

  it('applies a full Page template with zero ID/route collisions, passes project validation, and supports 1-step Undo/Redo', () => {
    const sourceProject = buildFixtureProject();
    const extracted = extractPageTemplateContent(sourceProject, { pageId: 'page-home' });
    const record = createTemplatePackageFromExtraction(extracted, {
      ownerType: 'admin',
      id: 'tpl-apply-page',
      now: NOW,
      metadata: {
        name: 'Hero Landing Page',
        author: 'FOLIO Admin',
        releaseDate: '2026-12-02',
        kind: 'page',
      },
    });
    const recordSnapshot = JSON.stringify(record);

    // Apply into the SAME project (maximum collision stress test!)
    const { store, client } = createWorkspaceHarness(structuredClone(sourceProject));
    const beforeProject = structuredClone(store.getSnapshot().editorState.project);

    const plan = buildTemplateApplyPlan(beforeProject, record, {
      mode: 'page',
      activePageId: beforeProject.activePageId,
      now: NOW,
    });

    expect(plan.resolvedMode).toBe('page');
    expect(plan.pagesToCreate).toHaveLength(1);
    expect(plan.pagesToCreate[0].id).not.toBe('page-home');
    expect(plan.pagesToCreate[0].route).not.toBe('/');
    expect(plan.componentsToCreate).toHaveLength(2);
    // Topological order: nested child component before outer parent component (collision-safe names)
    expect(plan.componentsToCreate[0].name).toBe('Badge Icon (2)');
    expect(plan.componentsToCreate[1].name).toBe('Metric Card (2)');
    // Existing asset with identical sha256 is deduplicated
    expect(plan.assetsToUpsert).toHaveLength(0);
    expect(plan.animationsToCreate).toHaveLength(1);
    expect(plan.stateMachinesToCreate).toHaveLength(1);
    expect(plan.logicGraphsToCreate.length).toBeGreaterThanOrEqual(1);

    const tx = client.applyTemplatePlan(plan);
    expect(tx.status).toBe('applied');

    const afterApply = store.getSnapshot().editorState.project;
    expect(validateProject(afterApply).ok).toBe(true);
    expect(afterApply.pages).toHaveLength(beforeProject.pages.length + 1);
    expect(afterApply.activePageId).toBe(plan.pagesToCreate[0].id);
    expect(afterApply.components).toHaveLength(beforeProject.components.length + 2);
    expect(afterApply.animations).toHaveLength(beforeProject.animations!.length + 1);
    expect(afterApply.stateMachines).toHaveLength(beforeProject.stateMachines!.length + 1);

    // Verify cross-references inside the newly created page point to NEW IDs (not original IDs)
    const newPage = afterApply.pages.find((p) => p.id === plan.pagesToCreate[0].id)!;
    const newHeroId = plan.idMap.nodes['node-hero-rect'];
    const newClip = afterApply.animations!.find((c) => c.id === plan.animationsToCreate[0].id)!;
    expect(newClip.pageId).toBe(newPage.id);
    expect(newClip.tracks.every((t) => t.targetNodeId === newHeroId)).toBe(true);
    expect(newClip.boneTracks?.[0].rigId).toBe(plan.idMap.rigs['rig-hero']);

    const newPageGraph = afterApply.logicGraphs.find(
      (g) => g.scope === 'page' && g.targetId === newPage.id,
    )!;
    expect(newPageGraph.nodes[0].data.targetNodeId).toBe(newHeroId);
    expect(newPageGraph.nodes[1].data.stateMachineId).toBe(plan.idMap.stateMachines['sm-hero']);

    // Single-step atomic Undo restores the exact pre-apply project!
    const undoRes = client.undo();
    expect(undoRes.status).toBe('applied');
    const afterUndo = store.getSnapshot().editorState.project;
    expect(afterUndo.pages).toHaveLength(beforeProject.pages.length);
    expect(afterUndo.activePageId).toBe(beforeProject.activePageId);
    expect(afterUndo.components).toHaveLength(beforeProject.components.length);
    expect(afterUndo.animations).toHaveLength(beforeProject.animations!.length);
    expect(afterUndo.stateMachines).toHaveLength(beforeProject.stateMachines!.length);
    expect(afterUndo.logicGraphs).toHaveLength(beforeProject.logicGraphs.length);

    // Single-step Redo restores the full applied page template!
    const redoRes = client.redo();
    expect(redoRes.status).toBe('applied');
    const afterRedo = store.getSnapshot().editorState.project;
    expect(afterRedo.pages).toHaveLength(beforeProject.pages.length + 1);
    expect(afterRedo.activePageId).toBe(plan.pagesToCreate[0].id);
    expect(afterRedo.components).toHaveLength(beforeProject.components.length + 2);
    expect(validateProject(afterRedo).ok).toBe(true);

    // Source template package was never mutated
    expect(JSON.stringify(record)).toBe(recordSnapshot);
  });

  it('inserts a Component template into Component Rack + linked instance on Canvas and supports Undo/Redo', () => {
    const sourceProject = buildFixtureProject();
    const record = createTemplatePackageFromExtraction(
      extractComponentTemplateContent(sourceProject, { componentId: 'comp-card' }),
      {
        ownerType: 'admin',
        id: 'tpl-apply-comp',
        now: NOW,
        metadata: {
          name: 'Metric Card Kit',
          author: 'FOLIO Admin',
          releaseDate: '2026-12-02',
          kind: 'component',
        },
      },
    );

    const targetProject = createInitialProject('Blank Target Project');
    targetProject.pages[0].document.nodes = [];
    const { store, client } = createWorkspaceHarness(targetProject);

    // Mode 1: component-with-instance
    const plan = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'component-with-instance',
      activePageId: targetProject.activePageId,
      now: NOW,
    });
    expect(plan.componentsToCreate).toHaveLength(2);
    expect(plan.nodesToCreate).toHaveLength(1);
    expect(plan.nodesToCreate[0].type).toBe('component-instance');
    expect(plan.logicGraphsToCreate).toHaveLength(1);
    expect(plan.logicGraphsToCreate[0].scope).toBe('component');

    const tx = client.applyTemplatePlan(plan);
    expect(tx.status).toBe('applied');
    const after = store.getSnapshot().editorState.project;
    expect(validateProject(after).ok).toBe(true);
    expect(after.components).toHaveLength(2);
    expect(after.pages[0].document.nodes).toHaveLength(1);
    const createdInstance = after.pages[0].document.nodes[0];
    expect(createdInstance.type).toBe('component-instance');
    if (createdInstance.type === 'component-instance') {
      expect(after.components.some((c) => c.id === createdInstance.componentId)).toBe(true);
    }

    // Undo removes both components, logic graph, and canvas instance atomically
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.components).toHaveLength(0);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toHaveLength(0);
    expect(store.getSnapshot().editorState.project.logicGraphs).toHaveLength(0);

    // Mode 2: component-rack only (no canvas instance created)
    const rackPlan = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'component-rack',
      activePageId: targetProject.activePageId,
      now: NOW,
    });
    expect(rackPlan.componentsToCreate).toHaveLength(2);
    expect(rackPlan.nodesToCreate).toHaveLength(0);
    expect(client.applyTemplatePlan(rackPlan).status).toBe('applied');
    expect(store.getSnapshot().editorState.project.components).toHaveLength(2);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toHaveLength(0);
  });

  it('inserts a Canvas Node Selection template with remapped rigs, animations, state machines, and logic graphs + Undo/Redo', () => {
    const sourceProject = buildFixtureProject();
    const record = createTemplatePackageFromExtraction(
      extractNodeSelectionTemplateContent(sourceProject, {
        pageId: 'page-home',
        nodeIds: ['node-hero-rect'],
      }),
      {
        ownerType: 'admin',
        id: 'tpl-apply-node',
        now: NOW,
        metadata: {
          name: 'Animated Hero Block',
          author: 'FOLIO Admin',
          releaseDate: '2026-12-02',
          kind: 'node',
        },
      },
    );

    const targetProject = createInitialProject('Canvas Target');
    targetProject.pages[0].document.nodes = [];
    const { store, client } = createWorkspaceHarness(targetProject);

    const plan = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'nodes',
      activePageId: targetProject.activePageId,
      now: NOW,
    });
    expect(plan.nodesToCreate).toHaveLength(1);
    expect(plan.rigsToCreate).toHaveLength(1);
    expect(plan.animationsToCreate).toHaveLength(1);
    expect(plan.stateMachinesToCreate).toHaveLength(1);
    expect(plan.logicGraphsToCreate).toHaveLength(1);

    expect(client.applyTemplatePlan(plan).status).toBe('applied');
    const after = store.getSnapshot().editorState.project;
    expect(validateProject(after).ok).toBe(true);
    expect(after.pages[0].document.nodes).toHaveLength(1);
    expect(after.pages[0].document.rigs).toHaveLength(1);
    expect(after.pages[0].document.rigs![0].bindings[0].targetNodeId).toBe(
      after.pages[0].document.nodes[0].id,
    );
    expect(after.animations![0].tracks[0].targetNodeId).toBe(after.pages[0].document.nodes[0].id);

    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes).toHaveLength(0);
    expect(store.getSnapshot().editorState.project.pages[0].document.rigs ?? []).toHaveLength(0);
    expect(store.getSnapshot().editorState.project.animations ?? []).toHaveLength(0);
  });

  it('retargets Animation / Rig / State Machine templates onto a selected target layer without dangling references', () => {
    const sourceProject = buildFixtureProject();
    const record = createTemplatePackageFromExtraction(
      extractAnimationTemplateContent(sourceProject, {
        source: { scope: 'page', pageId: 'page-home' },
        animationIds: ['clip-hero-enter'],
        stateMachineIds: ['sm-hero'],
        rigIds: ['rig-hero'],
      }),
      {
        ownerType: 'admin',
        id: 'tpl-apply-anim',
        now: NOW,
        metadata: {
          name: 'Hero Entrance Motion',
          author: 'FOLIO Admin',
          releaseDate: '2026-12-02',
          kind: 'animation',
        },
      },
    );

    const targetProject = createInitialProject('Animation Target');
    const targetRect: RectNode = {
      id: 'node-target-box',
      type: 'rect',
      name: 'Target Box',
      x: 120,
      y: 120,
      width: 200,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      style: { fill: '#10b981', stroke: 'transparent', strokeWidth: 0, radius: 10 },
    };
    targetProject.pages[0].document.nodes = [targetRect];

    const { store, client } = createWorkspaceHarness(targetProject);
    const plan = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'animation',
      activePageId: targetProject.activePageId,
      selectedNodeIds: [targetRect.id],
      now: NOW,
    });

    expect(plan.resolvedMode).toBe('animation');
    expect(plan.rigsToCreate).toHaveLength(1);
    expect(plan.rigsToCreate[0].bindings[0].targetNodeId).toBe(targetRect.id);
    expect(plan.animationsToCreate).toHaveLength(1);
    expect(plan.animationsToCreate[0].tracks.every((t) => t.targetNodeId === targetRect.id)).toBe(
      true,
    );
    expect(plan.stateMachinesToCreate).toHaveLength(1);

    expect(client.applyTemplatePlan(plan).status).toBe('applied');
    const after = store.getSnapshot().editorState.project;
    expect(validateProject(after).ok).toBe(true);
    expect(after.animations).toHaveLength(1);
    expect(after.stateMachines).toHaveLength(1);
    expect(after.pages[0].document.rigs).toHaveLength(1);

    // Undo removes applied motion cleanly
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.animations ?? []).toHaveLength(0);
    expect(store.getSnapshot().editorState.project.stateMachines ?? []).toHaveLength(0);
    expect(store.getSnapshot().editorState.project.pages[0].document.rigs ?? []).toHaveLength(0);
  });

  it('applies a Bundle template twice in a row with zero ID or route collisions', () => {
    const sourceProject = buildFixtureProject();
    const record = createTemplatePackageFromExtraction(
      extractBundleTemplateContent(sourceProject, {
        pageIds: ['page-home'],
        componentIds: ['comp-card'],
      }),
      {
        ownerType: 'admin',
        id: 'tpl-apply-bundle',
        now: NOW,
        metadata: {
          name: 'Full Starter Bundle',
          author: 'FOLIO Admin',
          releaseDate: '2026-12-02',
          kind: 'bundle',
        },
      },
    );

    const { store, client } = createWorkspaceHarness(createInitialProject('Multi-Apply Target'));

    const plan1 = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'bundle',
      now: NOW,
    });
    expect(client.applyTemplatePlan(plan1).status).toBe('applied');

    const plan2 = buildTemplateApplyPlan(store.getSnapshot().editorState.project, record, {
      mode: 'bundle',
      now: NOW,
    });
    expect(client.applyTemplatePlan(plan2).status).toBe('applied');

    const finalProject = store.getSnapshot().editorState.project;
    expect(validateProject(finalProject).ok).toBe(true);
    expect(finalProject.pages).toHaveLength(3); // Initial Home + 2 applied pages
    const routes = finalProject.pages.map((p) => p.route);
    expect(new Set(routes).size).toBe(routes.length);
    const pageIds = finalProject.pages.map((p) => p.id);
    expect(new Set(pageIds).size).toBe(pageIds.length);
    const compIds = finalProject.components.map((c) => c.id);
    expect(new Set(compIds).size).toBe(compIds.length);
  });
});
