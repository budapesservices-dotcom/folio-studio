import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import type { DesignNode, FolioDocument, FrameNode, RectNode } from '../src/core/document/types';
import {
  computeAutoPageHeight,
  computeContentFitHeight,
  computeNodeRotatedAabb,
  computePageHeightMetrics,
  resolveDocumentHeightMode,
  resolveDocumentMinHeight,
} from '../src/engines/canvas/pageHeight';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';

function makeRect(overrides: Partial<RectNode> = {}): RectNode {
  return {
    id: overrides.id ?? 'rect-1',
    type: 'rect',
    name: overrides.name ?? 'Card',
    x: overrides.x ?? 100,
    y: overrides.y ?? 100,
    width: overrides.width ?? 300,
    height: overrides.height ?? 200,
    rotation: overrides.rotation ?? 0,
    opacity: overrides.opacity ?? 1,
    visible: overrides.visible ?? true,
    locked: overrides.locked ?? false,
    onCanvas: overrides.onCanvas ?? true,
    style: overrides.style ?? {
      fill: '#3b82f6',
      stroke: 'none',
      strokeWidth: 0,
      radius: 8,
    },
    ...(overrides.parentId !== undefined ? { parentId: overrides.parentId } : {}),
    ...(overrides.layoutChild !== undefined ? { layoutChild: overrides.layoutChild } : {}),
    ...(overrides.excludeFromAutoHeight !== undefined
      ? { excludeFromAutoHeight: overrides.excludeFromAutoHeight }
      : {}),
  };
}

function makeFrame(overrides: Partial<FrameNode> = {}): FrameNode {
  return {
    id: overrides.id ?? 'frame-1',
    type: 'frame',
    name: overrides.name ?? 'Section',
    x: overrides.x ?? 0,
    y: overrides.y ?? 0,
    width: overrides.width ?? 1440,
    height: overrides.height ?? 600,
    rotation: overrides.rotation ?? 0,
    opacity: overrides.opacity ?? 1,
    visible: overrides.visible ?? true,
    locked: overrides.locked ?? false,
    onCanvas: overrides.onCanvas ?? true,
    style: overrides.style ?? {
      fill: '#f8fafc',
      stroke: 'none',
      strokeWidth: 0,
      radius: 0,
    },
    ...(overrides.layout !== undefined ? { layout: overrides.layout } : {}),
    ...(overrides.layoutChild !== undefined ? { layoutChild: overrides.layoutChild } : {}),
    ...(overrides.excludeFromAutoHeight !== undefined
      ? { excludeFromAutoHeight: overrides.excludeFromAutoHeight }
      : {}),
  };
}

function makeDoc(overrides: Partial<FolioDocument> = {}): FolioDocument {
  return {
    id: overrides.id ?? 'doc-test',
    name: overrides.name ?? 'Test Page',
    width: overrides.width ?? 1440,
    height: overrides.height ?? 900,
    background: overrides.background ?? '#ffffff',
    nodes: overrides.nodes ?? [],
    ...(overrides.heightMode !== undefined ? { heightMode: overrides.heightMode } : {}),
    ...(overrides.minHeight !== undefined ? { minHeight: overrides.minHeight } : {}),
  };
}

describe('Smart Auto-Growing Page Height Engine', () => {
  it('defaults omitted heightMode to fixed for 100% backward compatibility', () => {
    const doc = makeDoc({
      height: 900,
      nodes: [makeRect({ id: 'tall', y: 1200, height: 400 })],
    });

    expect(resolveDocumentHeightMode(doc)).toBe('fixed');
    expect(resolveDocumentMinHeight(doc)).toBe(900);
    expect(computeAutoPageHeight(doc)).toBe(900);

    const metrics = computePageHeightMetrics(doc);
    expect(metrics.mode).toBe('fixed');
    expect(metrics.effectiveHeight).toBe(900);
    expect(metrics.exceedsMinHeight).toBe(false);
  });

  it('expands downward in auto mode without mutating any node coordinates and shrinks back to minHeight', () => {
    const lowerCard = makeRect({ id: 'lower', x: 200, y: 1100, width: 400, height: 320 });
    const doc = makeDoc({
      height: 900,
      heightMode: 'auto',
      minHeight: 800,
      nodes: [lowerCard],
    });

    const expanded = computePageHeightMetrics(doc);
    expect(expanded.mode).toBe('auto');
    expect(expanded.effectiveHeight).toBe(1420);
    expect(expanded.minHeight).toBe(800);
    expect(expanded.exceedsMinHeight).toBe(true);
    // Node coordinates must never be mutated
    expect(lowerCard.x).toBe(200);
    expect(lowerCard.y).toBe(1100);

    // Moving node back up shrinks smoothly to minHeight floor
    const movedUpDoc = makeDoc({
      height: 900,
      heightMode: 'auto',
      minHeight: 800,
      nodes: [makeRect({ id: 'lower', x: 200, y: 120, width: 400, height: 320 })],
    });
    const contracted = computePageHeightMetrics(movedUpDoc);
    expect(contracted.effectiveHeight).toBe(800);
    expect(contracted.exceedsMinHeight).toBe(false);
  });

  it('computes rotated node AABB accurately for auto page height', () => {
    // 200x200 square centered at (500, 900), rotated 45deg -> half-diagonal = 100 * sqrt(2) ~= 141.42
    // bottom = 900 + 141.421356 = 1041.42 -> ceil = 1042
    const rotatedNode = makeRect({
      id: 'rot',
      x: 400,
      y: 800,
      width: 200,
      height: 200,
      rotation: 45,
    });

    const aabb = computeNodeRotatedAabb(rotatedNode);
    expect(aabb).not.toBeNull();
    expect(aabb!.maxY).toBeCloseTo(900 + 100 * Math.SQRT2, 3);

    const doc = makeDoc({
      height: 900,
      heightMode: 'auto',
      minHeight: 900,
      nodes: [rotatedNode],
    });
    expect(computeAutoPageHeight(doc)).toBe(Math.ceil(900 + 100 * Math.SQRT2));
  });

  it('applies Smart Filter to exclude off-canvas, hidden, fixed, above-top, and opted-out elements', () => {
    const hiddenParent = makeFrame({ id: 'hidden-parent', visible: false, y: 100, height: 200 });
    const childOfHidden = makeRect({ id: 'hidden-child', parentId: 'hidden-parent', y: 2000, height: 300 });

    const fixedParent = makeFrame({
      id: 'fixed-parent',
      y: 100,
      height: 200,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed', position: 'fixed' },
    });
    const childOfFixed = makeRect({ id: 'fixed-child', parentId: 'fixed-parent', y: 2200, height: 300 });

    const excludedParent = makeFrame({ id: 'excl-parent', excludeFromAutoHeight: true, y: 100, height: 200 });
    const childOfExcluded = makeRect({ id: 'excl-child', parentId: 'excl-parent', y: 2400, height: 300 });

    const nodes: DesignNode[] = [
      // Qualifying node ending at y = 1050
      makeRect({ id: 'valid', x: 100, y: 850, width: 300, height: 200 }),
      // Excluded: onCanvas === false
      makeRect({ id: 'off-list', onCanvas: false, y: 1800, height: 400 }),
      // Excluded: visible === false & descendant
      hiddenParent,
      childOfHidden,
      // Excluded: fixed position & descendant
      fixedParent,
      childOfFixed,
      // Excluded: excludeFromAutoHeight === true & descendant
      excludedParent,
      childOfExcluded,
      // Excluded: off-canvas staging left (maxX <= 0)
      makeRect({ id: 'left-stage', x: -350, y: 1900, width: 300, height: 300 }),
      // Excluded: off-canvas staging right (minX >= doc.width)
      makeRect({ id: 'right-stage', x: 1440, y: 1900, width: 300, height: 300 }),
      // Excluded: completely above top edge (maxY <= 0)
      makeRect({ id: 'above-top', x: 200, y: -300, width: 200, height: 250 }),
    ];

    const doc = makeDoc({
      width: 1440,
      height: 900,
      heightMode: 'auto',
      minHeight: 900,
      nodes,
    });

    const metrics = computePageHeightMetrics(doc);
    expect(metrics.qualifyingNodeCount).toBe(1);
    expect(metrics.effectiveHeight).toBe(1050);
  });

  it('enforces grow-only stability while dragging and shrinks cleanly on pointer-up', () => {
    const doc = makeDoc({
      height: 900,
      heightMode: 'auto',
      minHeight: 900,
      nodes: [makeRect({ id: 'box', y: 1400, height: 200 })],
    });

    // 1. Initial expanded height = 1600
    const initial = computeAutoPageHeight(doc);
    expect(initial).toBe(1600);

    // 2. While dragging node upward to y = 950 (bottom = 1150), keep previousHeight = 1600
    const draggedUpNodes = [makeRect({ id: 'box', y: 950, height: 200 })];
    const duringDragUp = computeAutoPageHeight(doc, {
      nodes: draggedUpNodes,
      isDragging: true,
      previousHeight: initial,
    });
    expect(duringDragUp).toBe(1600);

    // 3. While dragging node further downward to y = 1700 (bottom = 1900), grow smoothly
    const draggedDownNodes = [makeRect({ id: 'box', y: 1700, height: 200 })];
    const duringDragDown = computeAutoPageHeight(doc, {
      nodes: draggedDownNodes,
      isDragging: true,
      previousHeight: initial,
    });
    expect(duringDragDown).toBe(1900);

    // 4. On pointer-up (isDragging: false), shrink cleanly to 1150
    const afterRelease = computeAutoPageHeight(doc, {
      nodes: draggedUpNodes,
      isDragging: false,
      previousHeight: duringDragDown,
    });
    expect(afterRelease).toBe(1150);
  });

  it('computes 1-click content fit height for both populated and empty pages', () => {
    const populated = makeDoc({
      height: 900,
      heightMode: 'auto',
      minHeight: 900,
      nodes: [makeRect({ id: 'a', y: 40, height: 480 })],
    });
    expect(computeContentFitHeight(populated)).toBe(520);

    const empty = makeDoc({
      height: 900,
      heightMode: 'auto',
      minHeight: 720,
      nodes: [],
    });
    expect(computeContentFitHeight(empty)).toBe(720);
  });
});

describe('HTML/CSS Compiler Page Height Output', () => {
  it('preserves exact legacy fixed page height output when heightMode is omitted or fixed', () => {
    const project = createInitialProject();
    const page = project.pages[0];
    page.document.height = 960;
    page.document.nodes = [makeRect({ id: 'r1', x: 40, y: 1200, width: 240, height: 200 })];

    const compiled = compilePageHtmlCss(project, page);
    expect(compiled.pageCssContent).toContain('min-height: 960px;');
    expect(compiled.pageCssContent).not.toContain('height: auto;');
  });

  it('emits min-height + height: auto for auto-mode pages with Auto Layout roots', () => {
    const project = createInitialProject();
    const page = project.pages[0];
    page.document.heightMode = 'auto';
    page.document.minHeight = 820;
    page.document.nodes = [
      makeFrame({
        id: 'root-stack',
        x: 0,
        y: 0,
        width: 1440,
        height: 1200,
        layout: {
          mode: 'flex',
          direction: 'column',
          gap: 24,
          padding: { top: 40, right: 40, bottom: 40, left: 40 },
          alignItems: 'stretch',
          justifyContent: 'start',
        },
      }),
    ];

    const compiled = compilePageHtmlCss(project, page);
    expect(compiled.pageCssContent).toContain('min-height: 820px;');
    expect(compiled.pageCssContent).toContain('height: auto;');
  });

  it('emits computed auto min-height for auto-mode pages with freeform/mixed roots (no collapse to 0px)', () => {
    const project = createInitialProject();
    const page = project.pages[0];
    page.document.height = 900;
    page.document.heightMode = 'auto';
    page.document.minHeight = 800;
    page.document.nodes = [
      makeRect({ id: 'hero', x: 80, y: 100, width: 400, height: 200 }),
      makeRect({ id: 'footer', x: 80, y: 1300, width: 400, height: 240 }),
    ];

    const compiled = compilePageHtmlCss(project, page);
    expect(compiled.pageCssContent).toContain('min-height: 1540px;');
    expect(compiled.pageCssContent).not.toContain('height: auto;');
  });
});

describe('Native Command Client document.set-size with heightMode & minHeight', () => {
  it('applies heightMode and minHeight via document.set-size and restores on undo/redo', () => {
    const project = createInitialProject();
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const res = client.setDocumentHeightConfig({
      heightMode: 'auto',
      minHeight: 760,
    });
    expect(res.status).toBe('applied');
    client.commitEdit();

    const activeAfter = store.getSnapshot().editorState.project.pages[0].document;
    expect(activeAfter.heightMode).toBe('auto');
    expect(activeAfter.minHeight).toBe(760);

    client.undo();
    const activeUndone = store.getSnapshot().editorState.project.pages[0].document;
    expect(activeUndone.heightMode).toBeUndefined();
    expect(activeUndone.minHeight).toBeUndefined();

    client.redo();
    const activeRedone = store.getSnapshot().editorState.project.pages[0].document;
    expect(activeRedone.heightMode).toBe('auto');
    expect(activeRedone.minHeight).toBe(760);
  });

  it('resolves Auto-Layout (Flex/Grid) container and child positions when computing auto page height', () => {
    // A Hug-height Flex column container placed at y = 700 with three 120px children and 20px gap + 24px top/bottom padding:
    // Unsolved container height is 100 (so 700 + 100 = 800 <= minHeight 900).
    // Solved container height is 24 + 120*3 + 20*2 + 24 = 448 => bottom = 700 + 448 = 1148 > 900!
    const hugFlexFrame = makeFrame({
      id: 'flex-section',
      x: 100,
      y: 700,
      width: 600,
      height: 100,
      layout: {
        mode: 'flex',
        direction: 'column',
        wrap: 'nowrap',
        gap: 20,
        padding: { top: 24, right: 24, bottom: 24, left: 24 },
        justifyContent: 'start',
        alignItems: 'start',
      },
      layoutChild: {
        widthMode: 'fixed',
        heightMode: 'hug',
      },
    });
    const c1 = makeRect({ id: 'c1', parentId: 'flex-section', x: 0, y: 0, width: 200, height: 120 });
    const c2 = makeRect({ id: 'c2', parentId: 'flex-section', x: 0, y: 0, width: 200, height: 120 });
    const c3 = makeRect({ id: 'c3', parentId: 'flex-section', x: 0, y: 0, width: 200, height: 120 });

    const doc = makeDoc({
      width: 1440,
      height: 900,
      heightMode: 'auto',
      minHeight: 900,
      nodes: [hugFlexFrame, c1, c2, c3],
    });

    const metrics = computePageHeightMetrics(doc);
    expect(metrics.effectiveHeight).toBe(1148);
    expect(metrics.isExpanded).toBe(true);
  });

  it('renders InspectorPageSettingsSection only for main editor empty state and never for component editor', async () => {
    const { InspectorEmptyStateView } = await import('../src/app/workspace/InspectorSelectionStates');
    const doc = makeDoc({
      width: 1440,
      height: 900,
      heightMode: 'auto',
      minHeight: 900,
      nodes: [makeRect({ id: 'n1', y: 1100, height: 250 })],
    });

    const patches: Array<Record<string, unknown>> = [];
    const mainView = InspectorEmptyStateView({
      activeEditorId: 'main',
      editingMasterComponent: null,
      renderIcon: () => null as unknown as preact.JSX.Element,
      onQuickAdd: () => {},
      hasImageInsert: false,
      onTriggerImagePicker: () => {},
      focusedDocument: doc,
      onUpdatePageHeight: (patch) => patches.push(patch as Record<string, unknown>),
    });

    const compView = InspectorEmptyStateView({
      activeEditorId: 'component',
      editingMasterComponent: null,
      renderIcon: () => null as unknown as preact.JSX.Element,
      onQuickAdd: () => {},
      hasImageInsert: false,
      onTriggerImagePicker: () => {},
      focusedDocument: doc,
      onUpdatePageHeight: (patch) => patches.push(patch as Record<string, unknown>),
    });

    const hasTestId = (node: unknown, targetTestId: string): boolean => {
      if (!node || typeof node !== 'object') return false;
      if (Array.isArray(node)) return node.some((item) => hasTestId(item, targetTestId));
      const vnode = node as { type?: unknown; props?: Record<string, unknown> };
      if (vnode.props?.['data-testid'] === targetTestId) return true;
      if (typeof vnode.type === 'function') {
        try {
          const rendered = (vnode.type as (p: Record<string, unknown>) => unknown)(vnode.props ?? {});
          if (hasTestId(rendered, targetTestId)) return true;
        } catch {
          // Hook component fallback: inspect function name
          if ((vnode.type as { name?: string }).name === 'InspectorPageSettingsSection') {
            return targetTestId === 'inspector-page-settings-section';
          }
        }
      }
      return hasTestId(vnode.props?.children, targetTestId);
    };

    expect(hasTestId(mainView, 'inspector-page-settings-section')).toBe(true);
    expect(hasTestId(compView, 'inspector-page-settings-section')).toBe(false);
  });

  it('grows Auto height dynamically when new content is added via Native Commands and coalesces multi-step height drag into 1 atomic Undo/Redo without mutating any node layout', () => {
    const project = createInitialProject();
    const page = project.pages[0];
    page.document.height = 900;
    page.document.heightMode = 'auto';
    page.document.minHeight = 900;
    const initialHero = makeRect({ id: 'hero-top', x: 100, y: 120, width: 400, height: 220 });
    page.document.nodes = [initialHero];

    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    expect(computeAutoPageHeight(store.getSnapshot().editorState.project.pages[0].document)).toBe(900);

    // 1. Adding lower content via Native Commands increases auto effective height without altering existing node positions
    const lowerFooter = makeRect({ id: 'lower-footer', x: 100, y: 1250, width: 400, height: 200 });
    expect(client.createNodes([lowerFooter], 'Add footer section').status).toBe('applied');

    const docAfterAdd = store.getSnapshot().editorState.project.pages[0].document;
    expect(computeAutoPageHeight(docAfterAdd)).toBe(1450);
    expect(docAfterAdd.nodes.find((n) => n.id === 'hero-top')?.x).toBe(100);
    expect(docAfterAdd.nodes.find((n) => n.id === 'hero-top')?.y).toBe(120);

    // 2. Coalesced multi-step bottom handle drag commits as 1 single Undo/Redo entry and leaves all node layouts intact
    const historyBeforeDrag = store.getSnapshot().editorState.past.length;
    expect(
      client.setDocumentHeightConfig({
        minHeight: 1520,
        coalesceKey: 'canvas-bottom-height-drag',
      }).status,
    ).toBe('applied');
    expect(
      client.setDocumentHeightConfig({
        minHeight: 1640,
        coalesceKey: 'canvas-bottom-height-drag',
      }).status,
    ).toBe('applied');
    client.commitEdit();

    expect(store.getSnapshot().editorState.past.length).toBe(historyBeforeDrag + 1);
    const docAfterDrag = store.getSnapshot().editorState.project.pages[0].document;
    expect(docAfterDrag.minHeight).toBe(1640);
    expect(computeAutoPageHeight(docAfterDrag)).toBe(1640);
    // Node coordinates must remain completely untouched by document height changes
    expect(docAfterDrag.nodes.find((n) => n.id === 'hero-top')?.y).toBe(120);
    expect(docAfterDrag.nodes.find((n) => n.id === 'lower-footer')?.y).toBe(1250);

    // 1 single Undo restores minHeight back to 900 (auto height falls back to contentBottom 1450)
    expect(client.undo().status).toBe('applied');
    const docUndone = store.getSnapshot().editorState.project.pages[0].document;
    expect(docUndone.minHeight).toBe(900);
    expect(computeAutoPageHeight(docUndone)).toBe(1450);

    // 1 single Redo reapplies minHeight 1640
    expect(client.redo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages[0].document.minHeight).toBe(1640);

    // 3. Switch to Fixed mode + Fit to content + Undo/Redo
    const fitted = computeContentFitHeight(store.getSnapshot().editorState.project.pages[0].document);
    expect(fitted).toBe(1450);
    expect(client.setDocumentHeightConfig({ heightMode: 'fixed', height: fitted }).status).toBe('applied');
    const fixedDoc = store.getSnapshot().editorState.project.pages[0].document;
    expect(fixedDoc.heightMode).toBe('fixed');
    expect(fixedDoc.height).toBe(1450);
    expect(computeAutoPageHeight(fixedDoc)).toBe(1450);

    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.pages[0].document.heightMode).toBe('auto');
  });

  it('keeps Component Canvas master documents strictly isolated from Main Canvas Auto-Grow height changes', () => {
    const project = createInitialProject();
    project.components = [
      {
        id: 'comp-card',
        name: 'Card Master',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        document: makeDoc({
          id: 'doc-comp-card',
          name: 'Card Master',
          width: 360,
          height: 240,
          nodes: [makeRect({ id: 'comp-bg', x: 0, y: 0, width: 360, height: 240 })],
        }),
      },
    ];

    const store = createCanonicalEditorStore(createEditorState(project));
    const mainClient = createMainCanvasCommandClient(store);

    // Enable Auto-Grow and resize Main Canvas page height
    expect(
      mainClient.setDocumentHeightConfig({ heightMode: 'auto', minHeight: 1200 }).status,
    ).toBe('applied');
    mainClient.commitEdit();

    const snapshot = store.getSnapshot().editorState.project;
    expect(snapshot.pages[0].document.heightMode).toBe('auto');
    expect(snapshot.pages[0].document.minHeight).toBe(1200);

    // Component master document MUST remain completely untouched (fixed 360x240, no heightMode/minHeight mutation)
    const masterDoc = snapshot.components[0].document;
    expect(masterDoc.width).toBe(360);
    expect(masterDoc.height).toBe(240);
    expect(masterDoc.heightMode).toBeUndefined();
    expect(masterDoc.minHeight).toBeUndefined();
    expect(masterDoc.nodes[0].height).toBe(240);
  });
});

