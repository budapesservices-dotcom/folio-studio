import { describe, expect, it } from 'vitest';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioDocument,
  FolioPage,
  FolioProject,
  FrameNode,
  RectNode,
} from '../src/core/document/types';
import {
  applyMatrixToPoint,
  computeNodeWorldMatrix,
  createTranslationMatrix,
  decomposeMatrix2D,
  multiplyMatrices,
  parseCssTransformToMatrix,
  resolveCssOrReferenceOriginPoint,
  transformBoxToWorldCorners,
} from '../src/core/transform';
import { applyAutoLayoutToNodes } from '../src/engines/layout/autoLayout';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { toCssClassName } from '../src/engines/codegen/sanitize';

function makeFrame(id: string, overrides: Partial<FrameNode> = {}): FrameNode {
  return {
    id,
    name: id,
    type: 'frame',
    x: 100,
    y: 100,
    width: 300,
    height: 200,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#1e293b',
      stroke: 'transparent',
      strokeWidth: 0,
      radius: 8,
    },
    ...overrides,
  };
}

function makeRect(id: string, overrides: Partial<RectNode> = {}): RectNode {
  return {
    id,
    name: id,
    type: 'rect',
    x: 120,
    y: 120,
    width: 80,
    height: 40,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#6366f1',
      stroke: 'transparent',
      strokeWidth: 0,
      radius: 4,
    },
    ...overrides,
  };
}

function makeInstance(
  id: string,
  componentId: string,
  overrides: Partial<ComponentInstanceNode> = {},
): ComponentInstanceNode {
  return {
    id,
    name: id,
    type: 'component-instance',
    componentId,
    overrides: {},
    x: 100,
    y: 100,
    width: 120,
    height: 80,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    ...overrides,
  };
}

function makeProject(
  nodes: DesignNode[],
  components: ComponentDefinition[] = [],
): { project: FolioProject; page: FolioPage } {
  const doc: FolioDocument = {
    id: 'doc-4b',
    name: 'Phase 4B Doc',
    width: 1200,
    height: 800,
    background: '#0f172a',
    nodes,
  };
  const page: FolioPage = {
    id: 'page-1',
    name: 'Home',
    route: '/',
    document: doc,
  };
  const project = {
    version: 2,
    metadata: {
      id: 'proj-4b',
      name: 'Folio Phase 4B',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    activePageId: page.id,
    pages: [page],
    components,
    assets: [],
    logicGraphs: [],
    animations: [],
    codeModules: [],
  } as unknown as FolioProject;
  return { project, page };
}

function extractCssRuleDecls(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = re.exec(css);
  if (!match) return {};
  const decls: Record<string, string> = {};
  for (const rawLine of match[1].split(';')) {
    const idx = rawLine.indexOf(':');
    if (idx === -1) continue;
    const prop = rawLine.slice(0, idx).trim().toLowerCase();
    const val = rawLine.slice(idx + 1).trim();
    if (prop) decls[prop] = val;
  }
  return decls;
}

function parsePx(raw: string | undefined): number {
  if (!raw) return 0;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))px$/i.exec(raw.trim());
  return m ? Number(m[1]) : 0;
}

describe('V2.3 Phase 4B — HTML/CSS & React Codegen Parity', () => {
  it('emits persistent scaleX/scaleY, visualOffset, rotation, and customPivot transform-origin in HTML/CSS and React export', () => {
    const heroBox = makeRect('hero-box', {
      x: 150,
      y: 120,
      width: 200,
      height: 100,
      rotation: 15,
      scaleX: 1.5,
      scaleY: 0.75,
      visualOffset: { x: 20, y: -10 },
      customPivot: { x: 0.25, y: 0.75 },
    });
    const { project, page } = makeProject([heroBox]);
    const compiled = compilePageHtmlCss(project, page);
    const cls = toCssClassName('f', heroBox.name, heroBox.id);
    const decls = extractCssRuleDecls(compiled.pageCssContent, `.${cls}`);

    expect(decls['left']).toBe('150px');
    expect(decls['top']).toBe('120px');
    expect(decls['width']).toBe('200px');
    expect(decls['height']).toBe('100px');
    expect(decls['transform']).toBe('translate(20px, -10px) rotate(15deg) scale(1.5, 0.75)');
    expect(decls['transform-origin']).toBe('25% 75%');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const homePageTsx = reactFiles.find((f) => f.path === 'src/pages/HomePage.tsx');
    expect(homePageTsx).toBeDefined();
    expect(homePageTsx!.content).toContain(`className="${cls}"`);
  });

  it('keeps Stack (Flex) and Grid children with visualOffset in normal flow and matches computeNodeWorldMatrix 4 world corners', () => {
    const stack = makeFrame('flex-stack', {
      x: 100,
      y: 100,
      width: 400,
      height: 120,
      layout: {
        mode: 'flex',
        direction: 'row',
        gap: 16,
        padding: { top: 12, right: 12, bottom: 12, left: 12 },
        alignItems: 'center',
        justifyContent: 'start',
        wrap: 'nowrap',
      },
    });
    const childA = makeRect('flow-child-a', {
      parentId: 'flex-stack',
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      visualOffset: { x: 24, y: -12 },
      rotation: 10,
      scaleX: 1.25,
      scaleY: 1.25,
      customPivot: { x: 0.25, y: 0.5 },
    });
    const childB = makeRect('flow-child-b', {
      parentId: 'flex-stack',
      x: 0,
      y: 0,
      width: 80,
      height: 40,
    });

    const { project, page } = makeProject([stack, childA, childB]);
    const compiled = compilePageHtmlCss(project, page);
    const clsA = toCssClassName('f', childA.name, childA.id);
    const clsB = toCssClassName('f', childB.name, childB.id);
    const declsA = extractCssRuleDecls(compiled.pageCssContent, `.${clsA}`);
    const declsB = extractCssRuleDecls(compiled.pageCssContent, `.${clsB}`);

    // Child A remains strictly in flex flow (position: relative, no absolute left/top) and uses CSS transform for visualOffset
    expect(declsA['position']).toBe('relative');
    expect(declsA['left']).toBeUndefined();
    expect(declsA['top']).toBeUndefined();
    expect(declsA['transform']).toBe('translate(24px, -12px) rotate(10deg) scale(1.25)');
    expect(declsA['transform-origin']).toBe('25% 50%');

    // Sibling B remains untouched in flow
    expect(declsB['position']).toBe('relative');
    expect(declsB['transform']).toBeUndefined();

    // Verify 4 world corners from flex slot + exported CSS transform match computeNodeWorldMatrix
    const solved = applyAutoLayoutToNodes([stack, childA, childB]);
    const solvedMap = new Map(solved.map((n) => [n.id, n]));
    const solvedA = solvedMap.get('flow-child-a')!;
    const canvasCorners = transformBoxToWorldCorners(solvedA, computeNodeWorldMatrix(solvedA, solvedMap));
    const cssPivot = resolveCssOrReferenceOriginPoint(solvedA, declsA['transform-origin']);
    const cssMatrix = parseCssTransformToMatrix(
      declsA['transform'],
      cssPivot.x,
      cssPivot.y,
      solvedA.width,
      solvedA.height,
    );
    const cssCorners = transformBoxToWorldCorners(solvedA, cssMatrix);
    for (let i = 0; i < 4; i += 1) {
      expect(cssCorners[i].x).toBeCloseTo(canvasCorners[i].x, 1);
      expect(cssCorners[i].y).toBeCloseTo(canvasCorners[i].y, 1);
    }
  });

  it('emits visual-only clipping (overflow: hidden) when clipContent is enabled on Frames and Shape Containers', () => {
    const clippedFrame = makeFrame('clipped-frame', {
      x: 50,
      y: 50,
      width: 200,
      height: 120,
      clipContent: true,
    });
    const unclippedFrame = makeFrame('unclipped-frame', {
      x: 300,
      y: 50,
      width: 200,
      height: 120,
      clipContent: false,
    });
    const clippedShapeContainer = makeRect('clipped-shape', {
      x: 550,
      y: 50,
      width: 140,
      height: 100,
      isContainer: true,
      clipContent: true,
    });

    const { project, page } = makeProject([clippedFrame, unclippedFrame, clippedShapeContainer]);
    const compiled = compilePageHtmlCss(project, page);

    const clippedDecls = extractCssRuleDecls(
      compiled.pageCssContent,
      `.${toCssClassName('f', clippedFrame.name, clippedFrame.id)}`,
    );
    const unclippedDecls = extractCssRuleDecls(
      compiled.pageCssContent,
      `.${toCssClassName('f', unclippedFrame.name, unclippedFrame.id)}`,
    );
    const shapeDecls = extractCssRuleDecls(
      compiled.pageCssContent,
      `.${toCssClassName('f', clippedShapeContainer.name, clippedShapeContainer.id)}`,
    );

    expect(clippedDecls['overflow']).toBe('hidden');
    expect(clippedDecls['isolation']).toBe('isolate');
    expect(unclippedDecls['overflow']).toBeUndefined();
    expect(shapeDecls['overflow']).toBe('hidden');
    expect(shapeDecls['isolation']).toBe('isolate');
  });

  it('matches all 4 world corners (< 0.05px) and preserves affine shear for nested rotated + non-uniformly scaled hierarchy', () => {
    const parent = makeFrame('scaled-parent', {
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      rotation: 20,
      scaleX: 2,
      scaleY: 0.5,
      visualOffset: { x: 15, y: -10 },
      customPivot: { x: 0.25, y: 0.75 },
    });
    const child = makeRect('rotated-child', {
      parentId: 'scaled-parent',
      x: 140,
      y: 130,
      width: 80,
      height: 40,
      rotation: 30,
      scaleX: 1.5,
      scaleY: 1.2,
      visualOffset: { x: 10, y: 5 },
      transformOrigin: 'bottom-right',
    });

    const { project, page } = makeProject([parent, child]);
    const compiled = compilePageHtmlCss(project, page);
    const parentDecls = extractCssRuleDecls(
      compiled.pageCssContent,
      `.${toCssClassName('f', parent.name, parent.id)}`,
    );
    const childDecls = extractCssRuleDecls(
      compiled.pageCssContent,
      `.${toCssClassName('f', child.name, child.id)}`,
    );

    expect(parentDecls['transform']).toBe('translate(15px, -10px) rotate(20deg) scale(2, 0.5)');
    expect(parentDecls['transform-origin']).toBe('25% 75%');
    expect(childDecls['left']).toBe('40px');
    expect(childDecls['top']).toBe('30px');
    expect(childDecls['transform']).toBe('translate(10px, 5px) rotate(30deg) scale(1.5, 1.2)');
    expect(childDecls['transform-origin']).toBe('100% 100%');

    // Simulate exact browser CSS nested DOM matrix composition: M_dom_parent * M_dom_child
    const pLeft = parsePx(parentDecls['left']);
    const pTop = parsePx(parentDecls['top']);
    const pPivotLocal = resolveCssOrReferenceOriginPoint(
      { x: 0, y: 0, width: parent.width, height: parent.height },
      parentDecls['transform-origin'],
    );
    const pDomMatrix = multiplyMatrices(
      createTranslationMatrix(pLeft, pTop),
      parseCssTransformToMatrix(parentDecls['transform'], pPivotLocal.x, pPivotLocal.y, parent.width, parent.height),
    );

    const cLeft = parsePx(childDecls['left']);
    const cTop = parsePx(childDecls['top']);
    const cPivotLocal = resolveCssOrReferenceOriginPoint(
      { x: 0, y: 0, width: child.width, height: child.height },
      childDecls['transform-origin'],
    );
    const cDomMatrix = multiplyMatrices(
      createTranslationMatrix(cLeft, cTop),
      parseCssTransformToMatrix(childDecls['transform'], cPivotLocal.x, cPivotLocal.y, child.width, child.height),
    );

    const domWorldMatrix = multiplyMatrices(pDomMatrix, cDomMatrix);
    const localBoxCorners = [
      { x: 0, y: 0 },
      { x: child.width, y: 0 },
      { x: child.width, y: child.height },
      { x: 0, y: child.height },
    ];
    const domWorldCorners = localBoxCorners.map((pt) => applyMatrixToPoint(domWorldMatrix, pt));

    const nodeById = new Map<string, DesignNode>([
      [parent.id, parent],
      [child.id, child],
    ]);
    const kernelWorldMatrix = computeNodeWorldMatrix(child, nodeById);
    const kernelWorldCorners = transformBoxToWorldCorners(child, kernelWorldMatrix);

    // True affine shear preserved in both Kernel and DOM CSS
    expect(Math.abs(decomposeMatrix2D(kernelWorldMatrix).skewXDeg)).toBeGreaterThan(5);
    expect(Math.abs(decomposeMatrix2D(domWorldMatrix).skewXDeg)).toBeGreaterThan(5);

    for (let i = 0; i < 4; i += 1) {
      expect(domWorldCorners[i].x).toBeCloseTo(kernelWorldCorners[i].x, 1);
      expect(domWorldCorners[i].y).toBeCloseTo(kernelWorldCorners[i].y, 1);
    }
  });

  it('exports persistent V2.3 transforms cleanly across Component Master stylesheets and scaled Component Instances in HTML/CSS & React', () => {
    const innerRect = makeRect('badge-inner', {
      x: 10,
      y: 10,
      width: 60,
      height: 30,
      scaleX: 1.2,
      scaleY: 0.8,
      visualOffset: { x: 6, y: -4 },
      customPivot: { x: 0, y: 1 },
    });
    const comp: ComponentDefinition = {
      id: 'comp-pill',
      name: 'Pill Badge',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'comp-pill-doc',
        name: 'Pill Badge Doc',
        width: 120,
        height: 80,
        background: 'transparent',
        nodes: [innerRect],
      },
    };
    const inst = makeInstance('pill-inst', 'comp-pill', {
      x: 200,
      y: 150,
      width: 120,
      height: 80,
      scaleX: 1.5,
      scaleY: 1.5,
      visualOffset: { x: 12, y: 8 },
      transformOrigin: 'top-left',
    });
    const compSnapshot = JSON.stringify(comp);

    const { project, page } = makeProject([inst], [comp]);
    const htmlCompiled = compilePageHtmlCss(project, page);
    const instCls = toCssClassName('f', inst.name, inst.id);
    const instDecls = extractCssRuleDecls(htmlCompiled.pageCssContent, `.${instCls}`);
    expect(instDecls['transform']).toBe('translate(12px, 8px) scale(1.5)');
    expect(instDecls['transform-origin']).toBe('0% 0%');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const compCssFile = reactFiles.find((f) => f.path === 'src/components/PillBadge.css');
    const compTsxFile = reactFiles.find((f) => f.path === 'src/components/PillBadge.tsx');
    expect(compCssFile).toBeDefined();
    expect(compTsxFile).toBeDefined();
    expect(compCssFile!.content).toContain('transform: translate(6px, -4px) scale(1.2, 0.8);');
    expect(compCssFile!.content).toContain('transform-origin: 0% 100%;');

    // Master Component AST is never mutated by codegen
    expect(JSON.stringify(comp)).toBe(compSnapshot);
  });
});
