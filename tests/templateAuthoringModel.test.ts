import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type ComponentDefinition,
  type FolioPage,
  type FolioProject,
  type LogicGraph,
  type RigDefinition,
} from '../src/core/document/types';
import {
  createTemplatePackageFromExtraction,
} from '../src/core/templates/templateExtraction';
import {
  publishTemplateVersion,
  saveTemplateDraft,
} from '../src/core/templates/templatePackage';
import {
  checkKindCompatibilityWithContent,
  createAuthoringFormStateFromRecord,
  createInitialAuthoringFormState,
  extractContentForAuthoringSource,
  filterAdminTemplateRecords,
  formatLocalDateInputValue,
  formatManifestIndicators,
  getDefaultExtractionSourceConfig,
  getNextOfficialVersionLabel,
  isValidReleaseDateString,
  toTemplateMetadata,
  validateAuthoringFormState,
  type TemplateAuthoringWorkspaceContext,
} from '../src/app/workspace/templateAuthoringModel';

const TEST_NOW = '2026-12-01T00:00:00.000Z';

function createRichTestProject(): FolioProject {
  const base = createInitialProject('Launch Showcase');
  const rig: RigDefinition = {
    id: 'rig-hero',
    name: 'Hero Arm',
    schemaVersion: 1,
    rootBoneId: 'bone-root',
    rootAnchor: { x: 100, y: 100, rotationDeg: 0, pinned: false },
    bones: [
      {
        id: 'bone-root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, stretch: false, squashStretch: false },
      },
    ],
    bindings: [
      {
        id: 'bind-1',
        kind: 'rigid',
        boneId: 'bone-root',
        targetNodeId: 'node-card',
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      },
    ],
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
  };

  const componentClip: AnimationClip = {
    id: 'clip-comp-hover',
    name: 'Card Hover',
    pageId: 'component',
    durationMs: 400,
    loop: false,
    autoplay: false,
    tracks: [
      {
        id: 'trk-comp-1',
        targetNodeId: 'comp-rect-1',
        property: 'opacity',
        keyframes: [
          { id: 'kf-1', timeMs: 0, value: 0.85, easing: 'linear' },
          { id: 'kf-2', timeMs: 400, value: 1, easing: 'ease-out' },
        ],
      },
    ],
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
  };

  const componentSm: AnimationStateMachine = {
    id: 'sm-comp-1',
    name: 'Card Interaction SM',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: 'component',
    enabled: true,
    defaultStateId: 'st-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'p-hover', name: 'isHovered', type: 'boolean', defaultValue: false }],
    states: [
      {
        id: 'st-idle',
        name: 'Idle',
        clipId: 'clip-comp-hover',
        playbackMode: 'hold',
        speed: 1,
      },
    ],
    transitions: [],
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
  };

  const component: ComponentDefinition = {
    id: 'comp-hero-card',
    name: 'Interactive Hero Card',
    scope: 'global',
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
    document: {
      id: 'doc-comp-1',
      name: 'Interactive Hero Card',
      width: 320,
      height: 200,
      background: '#ffffff',
      nodes: [
        {
          id: 'comp-rect-1',
          type: 'rect',
          name: 'Card Surface',
          x: 0,
          y: 0,
          width: 320,
          height: 200,
          rotation: 0,
          opacity: 1,
          visible: true,
          locked: false,
          onCanvas: true,
          style: { fill: '#1e293b', stroke: '#334155', strokeWidth: 1, radius: 12 },
        },
      ],
      rigs: [],
    },
    animations: [componentClip],
    stateMachines: [componentSm],
  };

  const pageClip: AnimationClip = {
    id: 'clip-page-intro',
    name: 'Page Entrance',
    pageId: 'page-home',
    durationMs: 600,
    loop: false,
    autoplay: false,
    tracks: [
      {
        id: 'trk-page-1',
        targetNodeId: 'node-card',
        property: 'opacity',
        keyframes: [
          { id: 'pkf-1', timeMs: 0, value: 0, easing: 'linear' },
          { id: 'pkf-2', timeMs: 600, value: 1, easing: 'ease-out' },
        ],
      },
    ],
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
  };

  const pageLogic: LogicGraph = {
    id: 'lg-comp-1',
    name: 'Card Click Logic',
    scope: 'component',
    targetId: 'comp-hero-card',
    nodes: [
      {
        id: 'ln-1',
        type: 'event.on-click',
        x: 40,
        y: 40,
        data: { targetNodeId: 'comp-rect-1' },
      },
    ],
    connections: [],
    createdAt: TEST_NOW,
    updatedAt: TEST_NOW,
  };

  const page: FolioPage = {
    ...base.pages[0],
    id: 'page-home',
    name: 'Landing Page',
    route: '/',
    document: {
      ...base.pages[0].document,
      id: 'doc-home',
      name: 'Landing Page',
      width: 1280,
      height: 720,
      nodes: [
        {
          id: 'node-card',
          type: 'rect',
          name: 'Hero Panel',
          x: 64,
          y: 64,
          width: 480,
          height: 320,
          rotation: 0,
          opacity: 1,
          visible: true,
          locked: false,
          onCanvas: true,
          style: { fill: '#0f172a', stroke: '#334155', strokeWidth: 1, radius: 16 },
        },
        {
          id: 'node-instance',
          type: 'component-instance',
          name: 'Hero Card Instance',
          componentId: 'comp-hero-card',
          x: 600,
          y: 64,
          width: 320,
          height: 200,
          rotation: 0,
          opacity: 1,
          visible: true,
          locked: false,
          onCanvas: true,
          overrides: {},
        },
      ],
      rigs: [rig],
    },
  };

  return {
    ...base,
    activePageId: 'page-home',
    pages: [page],
    components: [component],
    animations: [pageClip],
    stateMachines: [],
    logicGraphs: [pageLogic],
    assets: [],
  };
}

describe('Template Authoring & Admin Library Model', () => {
  it('validates required metadata fields and calendar release date format strictly', () => {
    expect(isValidReleaseDateString('2026-12-02')).toBe(true);
    expect(isValidReleaseDateString('2026-02-30')).toBe(false);
    expect(isValidReleaseDateString('12/02/2026')).toBe(false);
    expect(formatLocalDateInputValue(new Date(2026, 11, 2))).toBe('2026-12-02');

    const emptyResult = validateAuthoringFormState({
      name: '   ',
      author: '',
      releaseDate: 'invalid',
      kind: 'page',
      description: '',
    });
    expect(emptyResult.valid).toBe(false);
    expect(emptyResult.fieldErrors.name).toMatch(/required/i);
    expect(emptyResult.fieldErrors.author).toMatch(/required/i);
    expect(emptyResult.fieldErrors.releaseDate).toMatch(/YYYY-MM-DD/);

    const validResult = validateAuthoringFormState({
      name: 'Interactive Hero Card',
      author: 'FOLIO Design Team',
      releaseDate: '2026-12-02',
      kind: 'component',
      description: 'Reusable animated hero card.',
    });
    expect(validResult.valid).toBe(true);
    expect(validResult.summary).toBeNull();
  });

  it('extracts Component with embedded animation, state machine, and logic while preserving primary kind="component"', () => {
    const project = createRichTestProject();
    const snapshotBefore = structuredClone(project);
    const context: TemplateAuthoringWorkspaceContext = {
      activePageId: 'page-home',
      activeWorkspace: 'component',
      editingComponentId: 'comp-hero-card',
      selectedNodeIds: [],
    };

    const source = getDefaultExtractionSourceConfig(project, context);
    expect(source.mode).toBe('component');
    expect(source.componentId).toBe('comp-hero-card');

    const outcome = extractContentForAuthoringSource(project, context, source);
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    const form = createInitialAuthoringFormState(project, context, source, new Date(2026, 11, 2));
    expect(form.kind).toBe('component');
    expect(form.releaseDate).toBe('2026-12-02');

    const indicators = formatManifestIndicators(outcome.result.manifest, form.kind);
    expect(indicators.all).toContain('1 component');
    expect(indicators.all).toContain('1 animation');
    expect(indicators.all).toContain('1 state machine');
    expect(indicators.all).toContain('1 logic graph (1 node)');
    expect(indicators.secondary).not.toContain('1 component');
    expect(indicators.secondary).toContain('1 animation');
    expect(indicators.secondary).toContain('1 state machine');

    const record = createTemplatePackageFromExtraction(outcome.result, {
      ownerType: 'admin',
      metadata: toTemplateMetadata({ ...form, author: 'Studio Admin' }),
      now: '2026-12-02T12:00:00.000Z',
    });
    expect(record.draft.metadata.kind).toBe('component');
    expect(record.draft.manifest.animationCount).toBe(1);
    expect(record.draft.manifest.stateMachineCount).toBe(1);
    expect(record.draft.manifest.logicGraphCount).toBe(1);
    expect(project).toEqual(snapshotBefore);
  });

  it('returns clear errors when extracting empty Canvas selection or incompatible primary category', () => {
    const project = createRichTestProject();
    const context: TemplateAuthoringWorkspaceContext = {
      activePageId: 'page-home',
      activeWorkspace: 'main',
      editingComponentId: null,
      selectedNodeIds: [],
    };

    const selectionSource = {
      ...getDefaultExtractionSourceConfig(project, context),
      mode: 'selection' as const,
    };
    const selectionOutcome = extractContentForAuthoringSource(project, context, selectionSource);
    expect(selectionOutcome.ok).toBe(false);
    if (!selectionOutcome.ok) {
      expect(selectionOutcome.error).toMatch(/Select one or more layers/i);
    }

    const pageSource = {
      ...getDefaultExtractionSourceConfig(project, context),
      mode: 'page' as const,
    };
    const pageOutcome = extractContentForAuthoringSource(project, context, pageSource);
    expect(pageOutcome.ok).toBe(true);
    if (pageOutcome.ok) {
      expect(checkKindCompatibilityWithContent('page', pageOutcome.result.content)).toBeNull();
      expect(checkKindCompatibilityWithContent('node', { pages: pageOutcome.result.content.pages })).toMatch(
        /Primary category "Node" requires/i,
      );
    }
  });

  it('supports same-ID draft editing, Official version bumping, and Admin library filtering', () => {
    const project = createRichTestProject();
    const context: TemplateAuthoringWorkspaceContext = {
      activePageId: 'page-home',
      activeWorkspace: 'main',
      editingComponentId: null,
      selectedNodeIds: ['node-card'],
    };

    const pageOutcome = extractContentForAuthoringSource(project, context, {
      ...getDefaultExtractionSourceConfig(project, context),
      mode: 'page',
    });
    const compOutcome = extractContentForAuthoringSource(project, context, {
      ...getDefaultExtractionSourceConfig(project, context),
      mode: 'component',
    });
    expect(pageOutcome.ok && compOutcome.ok).toBe(true);
    if (!pageOutcome.ok || !compOutcome.ok) return;

    const draftPage = createTemplatePackageFromExtraction(pageOutcome.result, {
      id: 'tpl-page-1',
      ownerType: 'admin',
      metadata: {
        name: 'SaaS Landing Page',
        author: 'Studio Admin',
        releaseDate: '2026-12-02',
        kind: 'page',
      },
      now: '2026-12-02T10:00:00.000Z',
    });

    const publishedV1 = publishTemplateVersion(draftPage, 'official', '2026-12-02T10:05:00.000Z');
    expect(publishedV1.currentVersion).toBe('1.0.0');
    expect(getNextOfficialVersionLabel(publishedV1.currentVersion)).toBe('1.0.1');

    const hydratedForm = createAuthoringFormStateFromRecord(publishedV1);
    const editedSameId = saveTemplateDraft(
      publishedV1,
      toTemplateMetadata({ ...hydratedForm, name: 'SaaS Landing Page Revamped' }),
      publishedV1.draft.content,
      '2026-12-02T10:10:00.000Z',
    );
    expect(editedSameId.id).toBe('tpl-page-1');
    expect(editedSameId.draft.revision).toBe(2);
    expect(editedSameId.versions[0].metadata.name).toBe('SaaS Landing Page');

    const privateComp = createTemplatePackageFromExtraction(compOutcome.result, {
      id: 'tpl-comp-1',
      ownerType: 'admin',
      metadata: {
        name: 'Interactive Hero Card',
        author: 'Motion Lead',
        releaseDate: '2026-12-03',
        kind: 'component',
      },
      now: '2026-12-02T11:00:00.000Z',
    });

    const all = [editedSameId, privateComp];
    expect(
      filterAdminTemplateRecords(all, {
        searchQuery: '',
        publicationFilter: 'official',
        kindFilter: 'all',
      }).map((r) => r.id),
    ).toEqual(['tpl-page-1']);

    expect(
      filterAdminTemplateRecords(all, {
        searchQuery: 'motion lead',
        publicationFilter: 'private',
        kindFilter: 'component',
      }).map((r) => r.id),
    ).toEqual(['tpl-comp-1']);
  });
});
