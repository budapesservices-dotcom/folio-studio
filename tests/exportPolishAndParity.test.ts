import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import {
  createEllipseNode,
  createEmptyDocument,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
  createVectorPathNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { getProjectDesignTokens } from '../src/core/document/tokens';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  FolioPage,
  FolioProject,
  LogicGraph,
  VectorAnchorPoint,
} from '../src/core/document/types';
import { compileFolioProject } from '../src/engines/codegen';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { buildCompiledProjectBundle } from '../src/engines/codegen/projectBundle';
import type { ZipArchiveEntry } from '../src/engines/codegen/zipArchive';
import { buildLivePreviewLogicScript } from '../src/engines/prototype/codegen';
import { createSurface3DFromPreset } from '../src/engines/effects3d';
import { createReactTsxHarness } from './helpers/parityRuntimeHarness';

function readZipEntryText(entries: readonly ZipArchiveEntry[], path: string): string {
  const entry = entries.find((e) => e.path === path);
  if (!entry) {
    throw new Error(`Expected bundle entry "${path}" not found`);
  }
  return typeof entry.content === 'string'
    ? entry.content
    : new TextDecoder().decode(entry.content);
}

function makePoints(coords: ReadonlyArray<[number, number]>, prefix: string): VectorAnchorPoint[] {
  return coords.map(([x, y], i) => ({
    id: `${prefix}-${i}`,
    x,
    y,
    pointType: 'corner',
  }));
}

function makeToggleComponentFixture(): {
  project: FolioProject;
  compId: string;
  inst1Id: string;
  inst2Id: string;
  bgId: string;
  sunId: string;
  moonId: string;
  starPathId: string;
} {
  const project = createInitialProject('Export Polish Suite');
  const page = getActivePage(project);
  const tokens = getProjectDesignTokens(project);
  const compId = 'comp-toggle';
  const bgId = 'node-bg';
  const sunId = 'node-sun';
  const moonId = 'node-moon';
  const starPathId = 'node-star';

  const bg = {
    ...createRectNode(0),
    id: bgId,
    name: 'Pill Background',
    x: 0,
    y: 0,
    width: 160,
    height: 72,
    visible: true,
    style: { ...createRectNode(0).style, fill: '#38bdf8', radius: 36 },
  };
  const sun = {
    ...createEllipseNode(1),
    id: sunId,
    name: 'Sun Orb',
    x: 10,
    y: 10,
    width: 52,
    height: 52,
    visible: true,
    style: { ...createEllipseNode(1).style, fill: '#fde047' },
  };
  const moon = {
    ...createEllipseNode(2),
    id: moonId,
    name: 'Moon Orb',
    x: 98,
    y: 10,
    width: 52,
    height: 52,
    visible: false,
    style: { ...createEllipseNode(2).style, fill: '#e2e8f0' },
  };
  const baseStar = createVectorPathNode(
    makePoints(
      [
        [16, 0],
        [20, 12],
        [32, 16],
        [20, 20],
        [16, 32],
        [12, 20],
        [0, 16],
        [12, 12],
      ],
      'star',
    ),
    {
      id: starPathId,
      name: 'Star Sparkle',
      closed: true,
      fill: '#ffffff',
      stroke: 'none',
      strokeWidth: 0,
      fillRule: 'evenodd',
    },
  );
  const star = {
    ...baseStar,
    x: 24,
    y: 18,
    width: 32,
    height: 32,
    visible: true,
    surface3d: createSurface3DFromPreset('tactile-button'),
  };

  const now = new Date().toISOString();
  const compGraph: LogicGraph = {
    id: 'graph-toggle',
    name: 'Toggle Logic',
    scope: 'component',
    targetId: compId,
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'ev-click',
        type: 'event.on-click',
        x: 0,
        y: 0,
        data: { targetNodeId: bgId, mode: 'click' },
      },
      {
        id: 'st-toggle',
        type: 'state.toggle',
        x: 200,
        y: 0,
        data: { initialValue: false },
      },
      {
        id: 'br-mode',
        type: 'logic.branch',
        x: 320,
        y: 0,
        data: { mode: 'if-else' },
      },
      {
        id: 'act-night',
        type: 'action.set-variant',
        x: 460,
        y: 0,
        data: { targetNodeId: compId, axisId: 'axis-mode', optionId: 'opt-night' },
      },
      {
        id: 'act-day',
        type: 'action.set-variant',
        x: 460,
        y: 140,
        data: { targetNodeId: compId, axisId: 'axis-mode', optionId: 'opt-day' },
      },
      {
        id: 'act-theme-dark',
        type: 'action.system-form',
        x: 640,
        y: 0,
        data: { action: 'set-theme', themeId: tokens.themes[1]?.id ?? 'theme-dark' },
      },
    ],
    connections: [
      { id: 'c1', sourceNodeId: 'ev-click', sourcePortId: 'exec', targetNodeId: 'st-toggle', targetPortId: 'exec' },
      { id: 'c2', sourceNodeId: 'st-toggle', sourcePortId: 'next', targetNodeId: 'br-mode', targetPortId: 'exec' },
      { id: 'c3', sourceNodeId: 'st-toggle', sourcePortId: 'value', targetNodeId: 'br-mode', targetPortId: 'condition' },
      { id: 'c4', sourceNodeId: 'br-mode', sourcePortId: 'true', targetNodeId: 'act-night', targetPortId: 'exec' },
      { id: 'c5', sourceNodeId: 'br-mode', sourcePortId: 'false', targetNodeId: 'act-day', targetPortId: 'exec' },
      { id: 'c6', sourceNodeId: 'act-night', sourcePortId: 'next', targetNodeId: 'act-theme-dark', targetPortId: 'exec' },
    ],
  };

  const component: ComponentDefinition = {
    id: compId,
    name: 'ThemeToggle',
    nodeLogicEnabled: true,
    createdAt: now,
    updatedAt: now,
    document: {
      ...createEmptyDocument('ThemeToggle', 160, 72),
      background: 'transparent',
      nodes: [bg, sun, moon, star],
    },
    variants: [
      {
        id: 'axis-mode',
        name: 'Variant',
        defaultOptionId: 'opt-day',
        options: [
          {
            id: 'opt-day',
            label: 'Default',
            overrides: {
              // bg is ALWAYS visible in both variants -> must NOT generate dead variantHidden!
              [bgId]: { visible: true, fill: '#38bdf8' },
              [sunId]: { visible: true },
              [moonId]: { visible: false },
            },
          },
          {
            id: 'opt-night',
            label: 'Night',
            overrides: {
              [bgId]: { visible: true, fill: '#0f172a' },
              [sunId]: { visible: false },
              [moonId]: { visible: true },
            },
          },
        ],
      },
    ],
  };

  const inst1Id = 'inst-toggle-1';
  const inst2Id = 'inst-toggle-2';
  const inst1: ComponentInstanceNode = {
    id: inst1Id,
    type: 'component-instance',
    name: 'Theme Toggle Primary',
    componentId: compId,
    x: 100,
    y: 120,
    width: 240, // Scaled -> triggers interactive wrapper in React export
    height: 108,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    parentId: null,
    overrides: {},
    variantSelection: { 'axis-mode': 'opt-day' },
  };
  const inst2: ComponentInstanceNode = {
    id: inst2Id,
    type: 'component-instance',
    name: 'Theme Toggle Secondary',
    componentId: compId,
    x: 420,
    y: 120,
    width: 240,
    height: 108,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    parentId: null,
    overrides: {},
    variantSelection: { 'axis-mode': 'opt-day' },
  };

  project.components = [component];
  project.logicGraphs = [compGraph];
  page.document.nodes = [inst1, inst2];

  return { project, compId, inst1Id, inst2Id, bgId, sunId, moonId, starPathId };
}

describe('Export Polish & Parity (React Wave 1 + HTML/CSS Parity + Vanilla Storage Fix)', () => {
  it('A.1 & A.2: generates concise resolveNodeStyle helper, eliminates dead variantHidden_*, and compiles with strict TypeScript', () => {
    const fx = makeToggleComponentFixture();
    const compiled = compileFolioProject(fx.project, { target: 'react' });
    const compFile = compiled.files.find((f) => f.path === 'src/components/ThemeToggle.tsx');
    expect(compFile).toBeDefined();
    const tsx = compFile!.content;

    // 1. Emits compact resolveNodeStyle & isNodeHidden helpers instead of 15x repeated inline logicOverrides
    expect(tsx).toContain('const resolveNodeStyle = (');
    expect(tsx).toContain('style={resolveNodeStyle(');
    const divLinesWithRawOverrides = tsx
      .split('\n')
      .filter((line) => line.trimStart().startsWith('<div ') && line.includes('logicOverrides?.[scopedId('));
    expect(divLinesWithRawOverrides).toEqual([]);

    // 2. Dead variantHidden elimination:
    // - Never emits legacy `let variantHidden_N = false; if (...) variantHidden_N = false;`
    expect(tsx).not.toContain('variantHidden_');
    // - Only 2 nodes (sun, moon) can actually be hidden -> emits concise `const isHidden_1` & `const isHidden_2` (NOT a 3rd for bg!)
    expect(tsx).toContain('const isHidden_1 = variant === "Night";');
    expect(tsx).toContain('const isHidden_2 = variant === "Default";');
    expect(tsx).not.toContain('isHidden_3');

    // 3. Strict TypeScript transpilation with zero diagnostics
    const check = ts.transpileModule(tsx, {
      fileName: compFile!.path,
      reportDiagnostics: true,
      compilerOptions: {
        jsx: ts.JsxEmit.React,
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
      },
    });
    expect(check.diagnostics ?? []).toEqual([]);

    // 4. Behavioral verification: clicking instance 1 toggles its variant independently of instance 2
    const harness = createReactTsxHarness(fx.project, getActivePage(fx.project).id);
    expect(harness.getAttr(fx.inst1Id, 'data-variant-variant')).toBe('Default');
    expect(harness.getAttr(fx.inst2Id, 'data-variant-variant')).toBe('Default');
    harness.click(`${fx.inst1Id}__${fx.bgId}`);
    expect(harness.getAttr(fx.inst1Id, 'data-variant-variant')).toBe('Night');
    expect(harness.getAttr(fx.inst2Id, 'data-variant-variant')).toBe('Default');
  });

  it('A.3: scopes SVG 3D <filter> IDs per React component instance with svgScopeId and removes hardcoded filter: url(#...) from Component.css', () => {
    const fx = makeToggleComponentFixture();
    const compiled = compileFolioProject(fx.project, { target: 'react' });
    const compFile = compiled.files.find((f) => f.path === 'src/components/ThemeToggle.tsx')!;
    const compCss = compiled.files.find((f) => f.path === 'src/components/ThemeToggle.css')!;

    // Component TSX imports useId, scopes <filter id={`...-${svgScopeId}`}>, and applies scoped inline filter style
    expect(compFile.content).toContain("import React, { useId } from 'react';");
    expect(compFile.content).toContain('<filter id={`themetoggle--s3d--node-star-${svgScopeId}`}');
    expect(compFile.content).toContain('filter: `url(#themetoggle--s3d--node-star-${svgScopeId})`');

    // Component CSS does NOT contain unscoped hardcoded filter: url(#...--s3d--...)
    expect(compCss.content).not.toContain('--s3d--');

    // Two instances on the same page produce distinct runtime SVG <filter> IDs and matching inline style filters
    const harness = createReactTsxHarness(fx.project, getActivePage(fx.project).id);
    const filterNodes = harness.findAll((n) => n.type === 'filter');
    expect(filterNodes.length).toBe(2);
    const idA = String(filterNodes[0].props.id);
    const idB = String(filterNodes[1].props.id);
    expect(idA).not.toBe(idB);
    expect(idA).toContain('themetoggle--s3d--node-star-');
    expect(idB).toContain('themetoggle--s3d--node-star-');

    const star1Style = harness.getStyle(`${fx.inst1Id}__${fx.starPathId}`);
    const star2Style = harness.getStyle(`${fx.inst2Id}__${fx.starPathId}`);
    expect(star1Style.filter).toBe(`url(#${idA})`);
    expect(star2Style.filter).toBe(`url(#${idB})`);
  });

  it('A.4: emits strictly ONE canonical data-folio-id and data-folio-component per wrapped React component instance', () => {
    const fx = makeToggleComponentFixture();
    const harness = createReactTsxHarness(fx.project, getActivePage(fx.project).id);

    const inst1Matches = harness.findAll((n) => n.props['data-folio-id'] === fx.inst1Id);
    const inst2Matches = harness.findAll((n) => n.props['data-folio-id'] === fx.inst2Id);
    expect(inst1Matches.length).toBe(1);
    expect(inst2Matches.length).toBe(1);

    const compMatches = harness.findAll((n) => n.props['data-folio-component'] === fx.compId);
    // Exactly 2 instances on the page -> strictly 2 elements with data-folio-component (NOT 4!)
    expect(compMatches.length).toBe(2);
  });

  it('A.5 & A.6: emits clean direct-render single-route App.tsx (keeping FOLIO_APP_ROUTES) and theme-aware body in React index.html', async () => {
    const fx = makeToggleComponentFixture();
    const reactBundle = await buildCompiledProjectBundle(fx.project, { target: 'react' });
    const appTsx = readZipEntryText(reactBundle.entries, 'src/App.tsx');
    const indexHtml = readZipEntryText(reactBundle.entries, 'index.html');

    // Single-route App.tsx omits unused hooks, handleNavigate, and switch while preserving FOLIO_APP_ROUTES
    expect(appTsx).toContain("import React from 'react';");
    expect(appTsx).toContain('export const FOLIO_APP_ROUTES');
    expect(appTsx).toContain('export function App()');
    expect(appTsx).toContain('return <MainPagePage />;');
    expect(appTsx).not.toContain('handleNavigate');
    expect(appTsx).not.toContain('switch (activeRoute)');
    expect(appTsx).not.toContain('useState');

    // React index.html binds html, body background/color to design token variables
    expect(indexHtml).toContain('background: var(--surface-canvas, #f5f2ec);');
    expect(indexHtml).toContain('color: var(--text-primary, #1d1f28);');

    // Multi-route project retains full SPA router
    const multiProject = createInitialProject('Multi Route App');
    const secondPage: FolioPage = {
      id: 'page-pricing',
      name: 'Pricing',
      route: '/pricing',
      document: createEmptyDocument('Pricing', 1440, 900),
    };
    multiProject.pages.push(secondPage);
    const multiCompiled = compileFolioProject(multiProject, { target: 'react' });
    const multiApp = multiCompiled.files.find((f) => f.path === 'src/App.tsx')!;
    expect(multiApp.content).toContain('handleNavigate');
    expect(multiApp.content).toContain('switch (activeRoute)');
    expect(multiApp.content).toContain('popstate');
  });

  it('B.1: vanilla JS Node Logic runtime always defines sandbox-safe getSafeStorage with in-memory fallback and zero ReferenceError', () => {
    const project = createInitialProject('Vanilla Storage Test');
    const page = getActivePage(project);
    const btn = { ...createRectNode(0), id: 'btn-save', name: 'Save Btn' };
    const out = { ...createTextNode(1), id: 'txt-out', name: 'Output', text: 'initial' };
    page.document.nodes = [btn, out];
    const now = new Date().toISOString();

    // 1. Even a graph WITHOUT storage nodes must define getSafeStorage (so unconditional branches never reference an undefined symbol)
    project.logicGraphs = [
      {
        id: 'g-simple',
        name: 'Simple Theme',
        scope: 'page',
        targetId: page.id,
        createdAt: now,
        updatedAt: now,
        nodes: [
          { id: 'ev1', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: 'btn-save', mode: 'click' } },
          { id: 'act1', type: 'action.set-layer', x: 200, y: 0, data: { targetNodeId: 'txt-out', property: 'text', value: 'clicked' } },
        ],
        connections: [
          { id: 'e1', sourceNodeId: 'ev1', sourcePortId: 'exec', targetNodeId: 'act1', targetPortId: 'exec' },
        ],
      },
    ];
    const simpleScript = buildLivePreviewLogicScript(project, page)!;
    expect(simpleScript).toContain('function getSafeStorage(scope)');

    // 2. Runtime execution of storage.set + source.context(storage) works even when window.localStorage throws SecurityError
    project.logicGraphs = [
      {
        id: 'g-storage',
        name: 'Storage Flow',
        scope: 'page',
        targetId: page.id,
        createdAt: now,
        updatedAt: now,
        nodes: [
          { id: 'ev1', type: 'event.on-click', x: 0, y: 0, data: { targetNodeId: 'btn-save', mode: 'click' } },
          { id: 'st-set', type: 'action.system-form', x: 200, y: 0, data: { action: 'storage.set', storageKey: 'pref-mode', storageScope: 'local', value: 'midnight' } },
          { id: 'src-ctx', type: 'source.context', x: 200, y: 120, data: { contextKind: 'storage', storageKey: 'pref-mode', storageScope: 'local' } },
          { id: 'act-txt', type: 'action.set-layer', x: 440, y: 0, data: { targetNodeId: 'txt-out', property: 'text' } },
        ],
        connections: [
          { id: 'c1', sourceNodeId: 'ev1', sourcePortId: 'exec', targetNodeId: 'st-set', targetPortId: 'exec' },
          { id: 'c2', sourceNodeId: 'st-set', sourcePortId: 'next', targetNodeId: 'act-txt', targetPortId: 'exec' },
          { id: 'c3', sourceNodeId: 'src-ctx', sourcePortId: 'value', targetNodeId: 'act-txt', targetPortId: 'value' },
        ],
      },
    ];
    const storageScript = buildLivePreviewLogicScript(project, page)!;
    expect(storageScript).toContain('function getSafeStorage(scope)');

    const listeners = new Map<string, Array<() => void>>();
    const outEl = {
      id: 'txt-out',
      tagName: 'DIV',
      textContent: 'initial',
      style: {} as Record<string, string>,
      getAttribute: (a: string) => (a === 'data-folio-id' ? 'txt-out' : null),
      addEventListener: () => {},
      setAttribute: () => {},
      removeAttribute: () => {},
    };
    const btnEl = {
      id: 'btn-save',
      tagName: 'DIV',
      textContent: '',
      style: {} as Record<string, string>,
      getAttribute: (a: string) => (a === 'data-folio-id' ? 'btn-save' : null),
      addEventListener: (ev: string, cb: () => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(cb);
        listeners.set(ev, list);
      },
      setAttribute: () => {},
      removeAttribute: () => {},
    };
    const elements = [btnEl, outEl];
    const sandboxWindow: Record<string, unknown> = {
      innerWidth: 1440,
      innerHeight: 900,
      location: { href: 'http://localhost/', search: '', pathname: '/' },
      addEventListener: () => {},
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
    };
    Object.defineProperty(sandboxWindow, 'localStorage', {
      get() {
        throw new Error('SecurityError: sandboxed iframe blocked localStorage');
      },
    });
    const mockDoc = {
      documentElement: { setAttribute: () => {}, removeAttribute: () => {}, getAttribute: () => null },
      addEventListener: () => {},
      querySelector: (sel: string) => {
        const m = /\[data-folio-id="([^"]+)"\]/.exec(sel);
        return m ? elements.find((e) => e.id === m[1]) ?? null : null;
      },
      querySelectorAll: (sel: string) => (sel === '[data-folio-id]' ? elements : []),
    };

    const run = new Function('window', 'document', 'navigator', storageScript);
    expect(() => run(sandboxWindow, mockDoc, {})).not.toThrow();
    for (const cb of listeners.get('click') ?? []) {
      expect(() => cb()).not.toThrow();
    }
    expect(outEl.textContent).toBe('midnight');
  });

  it('B.2, B.3, B.4: HTML/CSS ZIP wires Node Logic <script> + theme-aware body + SVG fill-rule="evenodd" + merged @media across both exports', async () => {
    const fx = makeToggleComponentFixture();
    const htmlBundle = await buildCompiledProjectBundle(fx.project, { target: 'html-css' });
    const pageHtml = readZipEntryText(htmlBundle.entries, 'pages/index.html');
    const pageCss = readZipEntryText(htmlBundle.entries, 'styles/index.css');

    // B.2: Component instance with Node Logic injects <script> into pages/index.html & sets theme-aware html, body
    expect(pageHtml).toContain('<script>');
    expect(pageHtml).toContain('FOLIO Node Logic v1 Runtime');
    expect(pageHtml).toContain('function getSafeStorage(scope)');
    expect(pageCss).toContain('background: var(--surface-canvas, #f5f2ec);');
    expect(pageCss).toContain('color: var(--text-primary, #1d1f28);');

    // B.3: Explicit fillRule="evenodd" preserved in HTML/CSS export
    expect(pageHtml).toContain('fill-rule="evenodd"');

    // B.3 (compound subpath without explicit fillRule): also emits fill-rule="evenodd" matching React export
    const compoundProject = createInitialProject('Compound Path & Static Export');
    const compoundPage = getActivePage(compoundProject);
    const baseDonut = createVectorPathNode(
      makePoints(
        [
          [0, 0],
          [100, 0],
          [100, 100],
          [0, 100],
        ],
        'outer',
      ),
      {
        id: 'donut-path',
        name: 'Donut',
        closed: true,
        fill: '#2563eb',
      },
    );
    const donut = {
      ...baseDonut,
      x: 50,
      y: 50,
      width: 100,
      height: 100,
      subpaths: [
        {
          id: 'hole-1',
          points: makePoints(
            [
              [25, 25],
              [75, 25],
              [75, 75],
              [25, 75],
            ],
            'inner',
          ),
          closed: true,
        },
      ],
    };
    compoundPage.document.nodes = [donut];

    const staticHtmlBundle = await buildCompiledProjectBundle(compoundProject, { target: 'html-css' });
    const staticPageHtml = readZipEntryText(staticHtmlBundle.entries, 'pages/index.html');
    const staticPageCss = readZipEntryText(staticHtmlBundle.entries, 'styles/index.css');

    // Strictly ZERO <script> when page has no logic/interactions/3D/rigs/morphs
    expect(staticPageHtml).not.toContain('<script');
    // Compound subpath preserves fill-rule="evenodd"
    expect(staticPageHtml).toContain('fill-rule="evenodd"');

    // B.4: Merged viewport scaling @media rule in BOTH HTML/CSS and React CSS exports
    expect(staticPageCss).toContain('@media (max-width: 1439px), (min-width: 1441px)');
    expect(staticPageCss).not.toContain('@media (min-width: 1441px)');

    const reactCompiled = compileFolioProject(compoundProject, { target: 'react' });
    const reactPageCss = reactCompiled.files.find((f) => f.path === 'src/styles/index.css')!;
    expect(reactPageCss.content).toContain('@media (max-width: 1439px), (min-width: 1441px)');
    expect(reactPageCss.content).not.toContain('@media (min-width: 1441px)');

    // Also verify compilePageHtmlCss helper directly
    const directPage = compilePageHtmlCss(compoundProject, compoundPage);
    expect(directPage.cssFile.content).toContain('@media (max-width: 1439px), (min-width: 1441px)');
    expect(directPage.cssFile.content).toContain('background: var(--surface-canvas, #f5f2ec);');
    expect(createFrameNode(0, 0, 100, 100).type).toBe('frame');
  });
});
