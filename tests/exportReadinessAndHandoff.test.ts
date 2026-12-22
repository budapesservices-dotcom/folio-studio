import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { getProjectDesignTokens } from '../src/core/document/tokens';
import type {
  ComponentDefinition,
  FolioPage,
  FolioProject,
  ImageNode,
  LogicGraph,
} from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import {
  analyzeReactLogicUsage,
  auditProjectExportReadiness,
  buildCompiledProjectBundle,
  compileFolioProject,
  generateDeveloperHandoffMarkdown,
  generateW3cDesignTokensJson,
  type CompiledCodeFileLanguage,
  type ExportReadinessReport,
} from '../src/engines/codegen';
import type { ZipArchiveEntry } from '../src/engines/codegen/zipArchive';

function readZipEntryText(entries: readonly ZipArchiveEntry[], path: string): string {
  const entry = entries.find((e) => e.path === path);
  if (!entry) {
    throw new Error(`Expected bundle entry "${path}" not found`);
  }
  return typeof entry.content === 'string'
    ? entry.content
    : new TextDecoder().decode(entry.content);
}

function makeRichProjectFixture(): {
  project: FolioProject;
  staticTextId: string;
  interactiveBtnId: string;
  extensionBoxId: string;
  genericRectId: string;
} {
  const project = createInitialProject('Handoff Demo App');
  const page = getActivePage(project);
  const tokens = getProjectDesignTokens(project);
  const primaryColorToken = tokens.tokens.find((t) => t.category === 'color');
  const now = new Date().toISOString();

  const heroTitle = {
    ...createTextNode(0),
    id: 'node-hero-title',
    name: 'Hero Title',
    text: 'Ship clean code from FOLIO',
    semanticTag: 'h1' as const,
    x: 40,
    y: 40,
    width: 420,
    height: 48,
    style: {
      ...createTextNode(0).style,
      fill: '#111827',
    },
    ...(primaryColorToken ? { tokenBindings: { fill: primaryColorToken.id } } : {}),
  };

  const interactiveBtn = {
    ...createFrameNode(40, 120, 180, 44, { name: 'Primary CTA' }),
    id: 'node-cta-btn',
    semanticTag: 'button' as const,
    ariaLabel: 'Get started',
    style: { fill: '#4c8dff', stroke: '#00000000', strokeWidth: 0, radius: 8 },
  };

  const extensionBox = {
    ...createRectNode(0),
    id: 'node-ext-card',
    name: 'Highlight Card',
    x: 40,
    y: 200,
    width: 300,
    height: 160,
    style: { fill: '#ffffff', stroke: '#00000000', strokeWidth: 0, radius: 12 },
  };

  const genericRect = {
    ...createRectNode(1),
    id: 'node-generic-rect',
    name: 'Rectangle 1',
    x: 380,
    y: 200,
    width: 200,
    height: 120,
    style: { fill: '#e5e7eb', stroke: '#00000000', strokeWidth: 0, radius: 6 },
  };

  page.document.nodes = [heroTitle, interactiveBtn, extensionBox, genericRect];

  // Add a second page with a broken image reference so multi-page readiness catches it
  const missingImg: ImageNode = {
    id: 'node-broken-img',
    type: 'image',
    name: 'Hero Photo',
    parentId: null,
    x: 24,
    y: 24,
    width: 320,
    height: 200,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    assetId: 'missing-asset-id',
    alt: 'Product preview',
    style: { fit: 'cover', stroke: '#00000000', strokeWidth: 0, radius: 0 },
  };
  const secondPage: FolioPage = {
    id: 'page-about',
    name: 'About',
    route: '/about',
    document: {
      ...createEmptyDocument('About'),
      nodes: [missingImg],
    },
  };
  project.pages.push(secondPage);

  // Add a Master Component with variants + slots
  const buttonLabel = {
    ...createTextNode(0),
    id: 'comp-btn-label',
    name: 'Button Label',
    text: 'Continue',
    x: 16,
    y: 10,
    width: 100,
    height: 24,
    style: {
      ...createTextNode(0).style,
      fill: '#ffffff',
    },
  };
  const buttonComp: ComponentDefinition = {
    id: 'comp-primary-button',
    name: 'ActionButton',
    createdAt: now,
    updatedAt: now,
    document: {
      ...createEmptyDocument('ActionButton', 140, 44),
      nodes: [buttonLabel],
    },
    variants: [
      {
        id: 'axis-tone',
        name: 'Tone',
        defaultOptionId: 'opt-primary',
        options: [
          { id: 'opt-primary', label: 'Primary', overrides: {} },
          { id: 'opt-ghost', label: 'Ghost', overrides: {} },
        ],
      },
    ],
    slots: [
      {
        id: 'slot-label',
        name: 'Label',
        targetNodeId: buttonLabel.id,
        defaultText: 'Continue',
      },
    ],
  };
  project.components.push(buttonComp);

  // Add Node Logic referencing interactiveBtn + a simulated HTTP node
  const logicGraph: LogicGraph = {
    id: 'graph-home-cta',
    name: 'CTA Click Flow',
    scope: 'page',
    targetId: page.id,
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'ln-trig',
        type: 'trigger.ui-event',
        x: 0,
        y: 0,
        data: { event: 'click', targetNodeId: interactiveBtn.id },
      },
      {
        id: 'ln-http',
        type: 'network.http',
        x: 240,
        y: 0,
        data: { method: 'GET', url: 'https://api.example.com/status', executionMode: 'simulated' },
      },
    ],
    connections: [
      {
        id: 'conn-1',
        sourceNodeId: 'ln-trig',
        sourcePortId: 'out',
        targetNodeId: 'ln-http',
        targetPortId: 'in',
      },
    ],
  };
  project.logicGraphs.push(logicGraph);

  // Add a CSS Extension anchored to extensionBox
  project.codeModules = [
    {
      id: 'ext-1',
      path: 'extensions/highlight-card.css',
      language: 'css',
      mapping: 'extension',
      targetNodeId: extensionBox.id,
      targetPageId: page.id,
      content: `[data-folio-id="${extensionBox.id}"] { box-shadow: 0 8px 24px rgba(0,0,0,0.12); }\n`,
      updatedAt: now,
    },
  ];

  return {
    project,
    staticTextId: heroTitle.id,
    interactiveBtnId: interactiveBtn.id,
    extensionBoxId: extensionBox.id,
    genericRectId: genericRect.id,
  };
}

describe('Export Readiness & Clean Developer Handoff', () => {
  it('generates valid W3C DTCG tokens.json with multi-theme metadata', () => {
    const { project } = makeRichProjectFixture();
    const raw = generateW3cDesignTokensJson(project);
    const parsed = JSON.parse(raw) as Record<string, unknown>;

    expect(parsed.$schema).toBe('https://tr.designtokens.org/format/');
    expect(parsed.color).toBeTruthy();
    const colorGroup = parsed.color as Record<string, Record<string, unknown>>;
    const firstToken = Object.values(colorGroup)[0];
    expect(firstToken.$type).toBe('color');
    expect(typeof firstToken.$value).toBe('string');

    const extensions = firstToken.$extensions as Record<string, Record<string, unknown>>;
    const folioExt = extensions['com.folio.studio'];
    expect(typeof folioExt.cssVar).toBe('string');
    expect(folioExt.themes).toBeTruthy();
  });

  it('generates HANDOFF.md with routes, design tokens, component contracts, and export profile', () => {
    const { project } = makeRichProjectFixture();
    const md = generateDeveloperHandoffMarkdown(project, {
      target: 'react',
      exportProfile: 'clean-production',
    });

    expect(md).toContain('# Handoff Demo App — Developer Handoff Guide');
    expect(md).toContain('Clean Production');
    expect(md).toContain('`/about`');
    expect(md).toContain('### `ActionButton`');
    expect(md).toContain('`Tone`: `"Primary"` | `"Ghost"`');
    expect(md).toContain('`Label`');
    expect(md).toContain('tokens.json');
  });

  it('strips data-folio-id from static elements in Clean Production HTML/CSS while preserving Logic & Extension anchors', () => {
    const { project, staticTextId, interactiveBtnId, extensionBoxId } = makeRichProjectFixture();

    const synced = compileFolioProject(project, {
      target: 'html-css',
      exportProfile: 'studio-synced',
      includeAllPages: true,
    });
    const syncedHtml = synced.files.find((f) => f.path === 'pages/index.html')?.content ?? '';
    expect(syncedHtml).toContain(`data-folio-id="${staticTextId}"`);
    expect(syncedHtml).toContain(`data-folio-id="${interactiveBtnId}"`);
    expect(syncedHtml).toContain(`data-folio-id="${extensionBoxId}"`);

    const clean = compileFolioProject(project, {
      target: 'html-css',
      exportProfile: 'clean-production',
      includeAllPages: true,
    });
    const cleanHtml = clean.files.find((f) => f.path === 'pages/index.html')?.content ?? '';
    expect(cleanHtml).not.toContain(`data-folio-id="${staticTextId}"`);
    expect(cleanHtml).toContain(`data-folio-id="${interactiveBtnId}"`);
    expect(cleanHtml).toContain(`data-folio-id="${extensionBoxId}"`);
  });

  it('strips data-folio-id from static elements in Clean Production React TSX while preserving Logic & Extension anchors', () => {
    const { project, staticTextId, interactiveBtnId, extensionBoxId } = makeRichProjectFixture();

    const clean = compileFolioProject(project, {
      target: 'react',
      exportProfile: 'clean-production',
      includeAllPages: true,
    });
    const pageTsx = clean.files.find((f) => f.path.startsWith('src/pages/') && f.path.endsWith('.tsx'))?.content ?? '';
    expect(pageTsx).not.toContain(`data-folio-id="${staticTextId}"`);
    expect(pageTsx).toContain(`data-folio-id="${interactiveBtnId}"`);
    expect(pageTsx).toContain(`data-folio-id="${extensionBoxId}"`);

    const compTsx = clean.files.find((f) => f.path === 'src/components/ActionButton.tsx')?.content ?? '';
    expect(compTsx).not.toContain('data-folio-id="comp-btn-label"');
  });

  it('audits multi-page Export Readiness across accessibility, naming hygiene, assets, runtime, and tokens', () => {
    const { project, genericRectId } = makeRichProjectFixture();
    const report = auditProjectExportReadiness(project, { target: 'react' });

    expect(report.pageCount).toBe(2);
    expect(report.componentCount).toBe(1);
    expect(report.status).toBe('needs-attention');

    // Naming hygiene catches "Rectangle 1"
    const namingItem = report.items.find(
      (item) => item.category === 'naming' && item.nodeId === genericRectId,
    );
    expect(namingItem).toBeTruthy();
    expect(namingItem?.severity).toBe('warning');

    // Asset audit catches missing image binary on page 2
    const assetBlocker = report.items.find(
      (item) => item.category === 'assets' && item.severity === 'blocker' && item.pageId === 'page-about',
    );
    expect(assetBlocker).toBeTruthy();

    // Runtime transparency catches simulated HTTP node
    const runtimeNote = report.items.find((item) => item.category === 'runtime');
    expect(runtimeNote).toBeTruthy();

    // Token coverage is calculated accurately (between 0 and 100)
    expect(report.bindablePropertyCount).toBeGreaterThan(0);
    expect(report.boundPropertyCount).toBeGreaterThanOrEqual(1);
    expect(report.tokenCoveragePercent).toBeGreaterThanOrEqual(0);
    expect(report.tokenCoveragePercent).toBeLessThanOrEqual(100);
  });

  it('bundles HANDOFF.md and tokens.json inside both HTML/CSS and React ZIP archives and honors Clean Production', async () => {
    const { project, staticTextId, interactiveBtnId } = makeRichProjectFixture();

    const htmlZip = await buildCompiledProjectBundle(project, {
      target: 'html-css',
      exportProfile: 'clean-production',
    });
    expect(readZipEntryText(htmlZip.entries, 'HANDOFF.md')).toContain('Clean Production');
    expect(() => JSON.parse(readZipEntryText(htmlZip.entries, 'tokens.json'))).not.toThrow();
    const zippedHtml = readZipEntryText(htmlZip.entries, 'pages/index.html');
    expect(zippedHtml).not.toContain(`data-folio-id="${staticTextId}"`);
    expect(zippedHtml).toContain(`data-folio-id="${interactiveBtnId}"`);

    const reactZip = await buildCompiledProjectBundle(project, {
      target: 'react',
      exportProfile: 'clean-production',
    });
    expect(readZipEntryText(reactZip.entries, 'HANDOFF.md')).toContain('React + TypeScript + Vite');
    expect(() => JSON.parse(readZipEntryText(reactZip.entries, 'tokens.json'))).not.toThrow();
  });

  it('emits HANDOFF.md (markdown) and tokens.json (json) from compileFolioProject without widening storage CodeModuleLanguage', () => {
    const { project } = makeRichProjectFixture();

    const compiledReact = compileFolioProject(project, {
      target: 'react',
      exportProfile: 'clean-production',
    });
    const handoffFile = compiledReact.files.find((f) => f.path === 'HANDOFF.md');
    const tokensFile = compiledReact.files.find((f) => f.path === 'tokens.json');
    expect(handoffFile).toBeDefined();
    expect(tokensFile).toBeDefined();
    const handoffLang: CompiledCodeFileLanguage | undefined = handoffFile?.language;
    const tokensLang: CompiledCodeFileLanguage | undefined = tokensFile?.language;
    expect(handoffLang).toBe('markdown');
    expect(tokensLang).toBe('json');
    expect(handoffFile?.content).toContain('Clean Production');
    expect(() => JSON.parse(tokensFile?.content ?? '')).not.toThrow();

    // Storage CodeModuleRecord.language remains strictly 'html' | 'css' | 'tsx' | 'ts' | 'js'
    const invalidJsonModuleProject = structuredClone(project);
    invalidJsonModuleProject.codeModules = [
      ...(invalidJsonModuleProject.codeModules ?? []),
      {
        id: 'mod-invalid-json',
        path: 'custom/tokens.json',
        language: 'json' as unknown as 'ts',
        mapping: 'custom',
        content: '{}',
        updatedAt: new Date().toISOString(),
      },
    ];
    expect(validateProject(invalidJsonModuleProject).ok).toBe(false);

    const invalidMarkdownModuleProject = structuredClone(project);
    invalidMarkdownModuleProject.codeModules = [
      ...(invalidMarkdownModuleProject.codeModules ?? []),
      {
        id: 'mod-invalid-md',
        path: 'custom/notes.md',
        language: 'markdown' as unknown as 'ts',
        mapping: 'custom',
        content: '# Notes',
        updatedAt: new Date().toISOString(),
      },
    ];
    expect(validateProject(invalidMarkdownModuleProject).ok).toBe(false);
  });

  it('exposes Export Readiness and React Logic Analyzer public APIs through src/engines/codegen/index.ts', () => {
    const { project } = makeRichProjectFixture();
    const report: ExportReadinessReport = auditProjectExportReadiness(project, { target: 'react' });
    expect(report.pageCount).toBe(2);
    expect(report.status).toBe('needs-attention');

    const flags = analyzeReactLogicUsage({
      graphs: [
        {
          id: 'g-1',
          nodes: [
            { id: 'e1', type: 'event.on-click', data: { targetNodeId: 'btn-1' } },
            { id: 'a1', type: 'action.set-text', data: { targetNodeId: 'lbl-1', text: 'Done' } },
          ],
          connections: [
            { sourceNodeId: 'e1', sourcePortId: 'exec', targetNodeId: 'a1', targetPortId: 'exec' },
          ],
        },
      ],
      variableTypes: {},
      variablePersist: {},
      variableComputed: {},
      hasSetLayerTimingFns: false,
      hasToastAction: false,
      hasThemeAction: false,
      hasNavigation: false,
      hasAnimationAction: false,
      hasVariantTargets: false,
      usesLiveHttp: false,
      usesStorage: false,
      usesComputed: false,
      needsDomTargetLookup: false,
      needsFindFolioEl: false,
    });
    expect(flags.usedNodeTypes.has('event.on-click')).toBe(true);
    expect(flags.usedNodeTypes.has('action.set-text')).toBe(true);
    expect(flags.usesHttp).toBe(false);
    expect(flags.usesDelay).toBe(false);
    expect(flags.usesRegex).toBe(false);
  });
});
