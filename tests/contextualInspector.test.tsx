import { describe, expect, it, vi } from 'vitest';
import { createRef } from 'preact';

const hookMocks = vi.hoisted(() => ({
  useState: vi.fn((initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    vi.fn(),
  ]),
  useEffect: vi.fn(),
  useLayoutEffect: vi.fn(),
  useRef: vi.fn((initial: unknown) => ({ current: initial })),
  useMemo: vi.fn((factory: () => unknown) => factory()),
  useCallback: vi.fn((fn: unknown) => fn),
}));

vi.mock('preact/hooks', () => hookMocks);

import {
  createEllipseNode,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FrameNode,
  GroupNode,
  ImageNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { isResponsiveOverrides, validateProject } from '../src/core/document/validation';
import { createStarPathPoints } from '../src/core/document/vector';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import {
  InspectorPanel,
  getDefaultInspectorOpenSections,
  type InspectorPanelProps,
} from '../src/app/InspectorPanel';
import { resolveInspectorContext, resolveInspectorTypeTag } from '../src/app/workspace/inspectorContext';
import { buildReplacedImageNode } from '../src/app/workspace/useMediaAndFontsLifecycle';
import {
  countBreakpointOverrides,
  countTotalResponsiveOverrides,
  getEffectiveResponsiveSnapshot,
  patchBreakpointOverride,
  resetBreakpointField,
  resetSingleBreakpoint,
} from '../src/app/workspace/inspectorResponsiveHelpers';
import { InspectorAppearanceSection } from '../src/app/workspace/InspectorAppearanceSection';
import { InspectorTypographySection } from '../src/app/workspace/InspectorTypographySection';
import { InspectorResponsiveSemanticSection } from '../src/app/workspace/InspectorResponsiveSemanticSection';
import { InspectorSizePositionSection } from '../src/app/workspace/InspectorSizePositionSection';
import { InspectorModernEffectsSection } from '../src/app/workspace/InspectorModernEffectsSection';
import {
  InspectorAdvancedSection,
  countActiveAdvancedSettings,
} from '../src/app/workspace/InspectorAdvancedSection';
import { InspectorComponentLogicSection } from '../src/app/workspace/InspectorComponentLogicSection';
import { getComponentOverrideTargets } from '../src/core/document/components';
import { resolveEffectiveNodeForBreakpoint } from '../src/engines/layout/autoLayout';
import { buildLivePreviewHtml, compileFolioProject } from '../src/engines/codegen';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';

import inspectorPanelSource from '../src/app/InspectorPanel.tsx?raw';
import inspectorAdvancedSource from '../src/app/workspace/InspectorAdvancedSection.tsx?raw';
import inspectorResponsiveSource from '../src/app/workspace/InspectorResponsiveSemanticSection.tsx?raw';
import inspectorAppearanceSource from '../src/app/workspace/InspectorAppearanceSection.tsx?raw';
import inspectorTypographySource from '../src/app/workspace/InspectorTypographySection.tsx?raw';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown> & { children?: unknown };
}

function collectElements(
  node: unknown,
  predicate: (el: VNodeLike) => boolean,
  out: VNodeLike[] = [],
): VNodeLike[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectElements(item, predicate, out);
    return out;
  }
  const vnode = node as VNodeLike;
  if (typeof vnode.type === 'function') {
    const rendered = (vnode.type as (props: Record<string, unknown>) => unknown)(vnode.props ?? {});
    collectElements(rendered, predicate, out);
    return out;
  }
  if (
    typeof vnode.type === 'object' &&
    vnode.type !== null &&
    'type' in (vnode.type as Record<string, unknown>) &&
    typeof (vnode.type as { type: unknown }).type === 'function'
  ) {
    const innerFn = (vnode.type as { type: (props: Record<string, unknown>) => unknown }).type;
    collectElements(innerFn(vnode.props ?? {}), predicate, out);
    return out;
  }
  if (predicate(vnode)) out.push(vnode);
  const children = vnode.props?.children;
  if (children !== undefined && children !== null) {
    collectElements(children, predicate, out);
  }
  return out;
}

function collectText(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  const vnode = node as VNodeLike;
  if (typeof vnode.type === 'function') {
    return collectText((vnode.type as (props: Record<string, unknown>) => unknown)(vnode.props ?? {}));
  }
  if (
    typeof vnode.type === 'object' &&
    vnode.type !== null &&
    'type' in (vnode.type as Record<string, unknown>) &&
    typeof (vnode.type as { type: unknown }).type === 'function'
  ) {
    return collectText(
      (vnode.type as { type: (props: Record<string, unknown>) => unknown }).type(vnode.props ?? {}),
    );
  }
  return collectText(vnode.props?.children);
}

function createBaseInspectorProps(overrides: Partial<InspectorPanelProps> = {}): InspectorPanelProps {
  return {
    visible: true,
    width: 300,
    isResizing: false,
    resizeHandleRef: createRef<HTMLDivElement>(),
    activeEditorId: 'main',
    selectedNode: null,
    selectedNodes: [],
    selectedCount: 0,
    canRemoveFromCanvas: false,
    selectedInstanceComponent: null,
    editingMasterComponent: null,
    instanceOverrideTargets: null,
    activeBreakpoint: 'desktop',
    designTokens: createDefaultDesignTokens(),
    assets: [],
    defaultFillColor: '#00E5FF',
    renderIcon: () => <span />,
    onStartResize: vi.fn(),
    onResizeDoubleClick: vi.fn(),
    onResizeKeyDown: vi.fn(),
    onCommitEdit: vi.fn(),
    onHoverHint: vi.fn(),
    onRemoveFromCanvas: vi.fn(),
    onUpdateSelected: vi.fn(),
    onUpdateSelectedStyle: vi.fn(),
    onApplyAutoLayout: vi.fn(),
    onConvertFrameLayoutMode: vi.fn(),
    onSwitchBreakpoint: vi.fn(),
    onUpdateInstanceOverride: vi.fn(),
    onUpdateInstanceVariant: vi.fn(),
    onUpdateInstanceSlot: vi.fn(),
    onUpdateMasterContract: vi.fn(),
    onToggleComponentNodeLogic: vi.fn(),
    onResetInstanceOverrides: vi.fn(),
    onDetachInstance: vi.fn(),
    onConvertToPath: vi.fn(),
    onTogglePathClosed: vi.fn(),
    onSimplifyPath: vi.fn(),
    onChooseTool: vi.fn(),
    onQuickAdd: vi.fn(),
    onDuplicateSelection: vi.fn(),
    onCopySelection: vi.fn(),
    ...overrides,
  };
}

function makeImageNode(id = 'img-1', assetId = 'asset-1', name = 'Hero Photo', width = 320, height = 200): ImageNode {
  return {
    id,
    type: 'image',
    name,
    assetId,
    x: 40,
    y: 40,
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    naturalWidth: width,
    naturalHeight: height,
    style: {
      fit: 'cover',
      radius: 8,
    },
  };
}

function makeGroupNode(id = 'grp-1'): GroupNode {
  return {
    id,
    type: 'group',
    name: 'Card Group',
    x: 10,
    y: 10,
    width: 220,
    height: 140,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
  };
}

function makeInstanceNode(componentId = 'comp-btn', name = 'Primary Button'): ComponentInstanceNode {
  return {
    id: 'inst-1',
    type: 'component-instance',
    name,
    componentId,
    x: 24,
    y: 24,
    width: 160,
    height: 44,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    overrides: {},
  };
}

function makePathNode(id = 'path-1'): PathNode {
  return {
    id,
    type: 'path',
    name: 'Star Path',
    x: 20,
    y: 30,
    width: 140,
    height: 140,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: createStarPathPoints(140, 140, 5, 0.45),
    closed: true,
    style: {
      fill: '#1E293B',
      stroke: '#00E5FF',
      strokeWidth: 3,
      trimStart: 0,
      trimEnd: 100,
      trimOffset: 0,
      trimMode: 'simultaneous',
    },
  };
}

function makeFlexParent(): FrameNode {
  const frame = createFrameNode(0);
  frame.id = 'frame-flex';
  frame.name = 'Flex Stack';
  frame.layout = {
    mode: 'flex',
    direction: 'row',
    wrap: 'nowrap',
    gap: 16,
    padding: { top: 20, right: 20, bottom: 20, left: 20 },
    paddingMode: 'uniform',
    justifyContent: 'start',
    alignItems: 'center',
    gridColumns: 2,
    overflow: 'hidden',
  };
  return frame;
}

function makeGridParent(): FrameNode {
  const frame = createFrameNode(1);
  frame.id = 'frame-grid';
  frame.name = 'Grid Frame';
  frame.layout = {
    mode: 'grid',
    direction: 'row',
    wrap: 'nowrap',
    gap: 12,
    padding: { top: 16, right: 16, bottom: 16, left: 16 },
    paddingMode: 'uniform',
    justifyContent: 'start',
    alignItems: 'stretch',
    gridColumns: 3,
    overflow: 'hidden',
  };
  return frame;
}

describe('Contextual Inspector — Pure Context Resolver', () => {
  it('resolves distinct, relevant section sets and ordering for all 7 object categories', () => {
    const text = createTextNode(0);
    const frame = makeFlexParent();
    const image = makeImageNode('img-ctx', 'asset-1', 'Hero Photo', 320, 200);
    const rect = createRectNode(0);
    const ellipse = createEllipseNode(0);
    const path = makePathNode();
    const group = makeGroupNode();
    const instance = makeInstanceNode('comp-1', 'Card Instance');

    // Text standalone: no appearance, no container layout
    const textCtx = resolveInspectorContext({ selectedNode: text, parentNode: null });
    expect(textCtx.category).toBe('text');
    expect(textCtx.showTypographySection).toBe(true);
    expect(textCtx.showAppearanceSection).toBe(false);
    expect(textCtx.showLayoutSection).toBe(false);
    expect(textCtx.visibleSectionIds).toEqual([
      'size-position',
      'text',
      'modern-effects',
      'responsive-semantic',
      'advanced',
    ]);

    // Text inside Flex parent: gains Flex Item layout section
    const textInFlex = resolveInspectorContext({ selectedNode: text, parentNode: frame });
    expect(textInFlex.showLayoutSection).toBe(true);
    expect(textInFlex.sectionMeta['layout-frame'].title).toBe('Flex Item');
    expect(textInFlex.visibleSectionIds).toContain('layout-frame');

    // Frame: leads with Size & Position -> Auto-Layout & Frame -> Fill, Border & Radius
    const frameCtx = resolveInspectorContext({ selectedNode: frame, parentNode: null });
    expect(frameCtx.category).toBe('frame');
    expect(frameCtx.sectionMeta['layout-frame'].title).toBe('Auto-Layout & Frame');
    expect(frameCtx.visibleSectionIds.slice(0, 3)).toEqual([
      'size-position',
      'layout-frame',
      'appearance',
    ]);

    // Image standalone: Image & Style, no Text, no Layout
    const imgCtx = resolveInspectorContext({ selectedNode: image, parentNode: null });
    expect(imgCtx.category).toBe('image');
    expect(imgCtx.sectionMeta.appearance.title).toBe('Image & Style');
    expect(imgCtx.showLayoutSection).toBe(false);
    expect(imgCtx.showTypographySection).toBe(false);

    // Image inside Grid parent: gains Grid Item section
    const imgInGrid = resolveInspectorContext({
      selectedNode: image,
      parentNode: makeGridParent(),
    });
    expect(imgInGrid.showLayoutSection).toBe(true);
    expect(imgInGrid.sectionMeta['layout-frame'].title).toBe('Grid Item');

    // Shape (Rect vs Ellipse): standalone hides Layout; Ellipse title omits Radius
    const rectCtx = resolveInspectorContext({ selectedNode: rect, parentNode: null });
    expect(rectCtx.category).toBe('shape');
    expect(rectCtx.sectionMeta.appearance.title).toBe('Fill, Border & Radius');
    expect(rectCtx.showLayoutSection).toBe(false);

    const ellipseCtx = resolveInspectorContext({ selectedNode: ellipse, parentNode: null });
    expect(ellipseCtx.sectionMeta.appearance.title).toBe('Fill & Border');

    // Path: Fill, Stroke & Trim + Vector & Logic + Trim Path flag
    const pathCtx = resolveInspectorContext({ selectedNode: path, parentNode: null });
    expect(pathCtx.category).toBe('path');
    expect(pathCtx.showTrimPath).toBe(true);
    expect(pathCtx.sectionMeta.appearance.title).toBe('Fill, Stroke & Trim');
    expect(pathCtx.sectionMeta['component-logic'].title).toBe('Vector & Logic');

    // Group: hides Appearance, hides Effects, hides Rotation
    const groupCtx = resolveInspectorContext({ selectedNode: group, parentNode: null });
    expect(groupCtx.category).toBe('group');
    expect(groupCtx.showAppearanceSection).toBe(false);
    expect(groupCtx.showEffectsSection).toBe(false);
    expect(groupCtx.showRotation).toBe(false);
    expect(groupCtx.visibleSectionIds).not.toContain('appearance');
    expect(groupCtx.visibleSectionIds).not.toContain('modern-effects');

    // Component Instance: leads with Component & Overrides, hides empty Appearance
    const instCtx = resolveInspectorContext({ selectedNode: instance, parentNode: null });
    expect(instCtx.category).toBe('component-instance');
    expect(instCtx.visibleSectionIds[0]).toBe('component-logic');
    expect(instCtx.sectionMeta['component-logic'].title).toBe('Component & Overrides');
    expect(instCtx.visibleSectionIds).not.toContain('appearance');
  });
});

describe('Contextual Inspector — Rendered UI & Progressive Disclosure', () => {
  it('renders Text Inspector with Typography, Text Color & Text Wrap, and hides Border/Radius/Image Fit', () => {
    const text = createTextNode(0);
    const vnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: text,
        selectedNodes: [text],
        selectedCount: 1,
        scopedNodes: [text],
      }),
    );

    const sections = collectElements(vnode, (el) => typeof el.props?.['data-accordion-id'] === 'string');
    const sectionIds = sections.map((el) => el.props?.['data-accordion-id']);
    expect(sectionIds).toEqual([
      'size-position',
      'text',
      'modern-effects',
      'responsive-semantic',
      'advanced',
    ]);

    const wrapBtn = collectElements(vnode, (el) => el.props?.['data-testid'] === 'inspector-text-wrap-wrap');
    const nowrapBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'inspector-text-wrap-nowrap',
    );
    const textColorInput = collectElements(
      vnode,
      (el) => el.props?.['aria-label'] === 'Text color picker',
    );
    expect(wrapBtn.length).toBe(1);
    expect(nowrapBtn.length).toBe(1);
    expect(textColorInput.length).toBe(1);

    const fullText = collectText(vnode);
    expect(fullText).not.toContain('Image Fit');
    expect(fullText).not.toContain('Corner Radius');
  });

  it('renders Image Inspector with Image Fit + Alt Text, without Typography', () => {
    const img = makeImageNode('img-render', 'asset-1', 'Product Shot', 400, 260);
    const vnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: img,
        selectedNodes: [img],
        selectedCount: 1,
        scopedNodes: [img],
      }),
    );

    const altInput = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'inspector-image-alt-input',
    );
    expect(altInput.length).toBe(1);
    const fullText = collectText(vnode);
    expect(fullText).toContain('Image & Style');
    expect(fullText).toContain('Alt Text');
    expect(fullText).not.toContain('Font Family');
  });

  it('renders Path Inspector with Trim Path section and Vector & Logic', () => {
    const path = makePathNode();
    const vnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: path,
        selectedNodes: [path],
        selectedCount: 1,
        scopedNodes: [path],
      }),
    );

    const trimSection = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'path-trim-section',
    );
    expect(trimSection.length).toBe(1);
    const fullText = collectText(vnode);
    expect(fullText).toContain('Fill, Stroke & Trim');
    expect(fullText).toContain('Vector & Logic');
  });

  it('renders Group Inspector without Rotation, Fill/Border/Radius, or empty Effects', () => {
    const group = makeGroupNode('grp-render');
    const child = createRectNode(0);
    child.parentId = group.id;

    const vnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: group,
        selectedNodes: [group],
        selectedCount: 1,
        scopedNodes: [group, child],
      }),
    );

    const sections = collectElements(vnode, (el) => typeof el.props?.['data-accordion-id'] === 'string');
    const sectionIds = sections.map((el) => el.props?.['data-accordion-id']);
    expect(sectionIds).not.toContain('appearance');
    expect(sectionIds).not.toContain('modern-effects');

    const rotInputs = collectElements(vnode, (el) => el.props?.ariaLabel === 'Rotation angle');
    expect(rotInputs.length).toBe(0);
  });

  it('renders Component Instance Inspector leading with Component & Overrides and no empty Appearance', () => {
    const now = new Date().toISOString();
    const compDef: ComponentDefinition = {
      id: 'comp-btn',
      name: 'Primary Button',
      createdAt: now,
      updatedAt: now,
      document: {
        id: 'doc-comp-btn',
        name: 'Primary Button',
        width: 160,
        height: 44,
        background: '#0F172A',
        nodes: [createRectNode(0)],
      },
      variants: [
        {
          id: 'axis-style',
          name: 'Style',
          defaultOptionId: 'opt-default',
          options: [
            { id: 'opt-default', label: 'Default', overrides: {} },
            { id: 'opt-outline', label: 'Outline', overrides: {} },
          ],
        },
      ],
      slots: [],
    };
    const instance = makeInstanceNode('comp-btn', 'Primary Button');
    const vnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: instance,
        selectedNodes: [instance],
        selectedCount: 1,
        scopedNodes: [instance],
        selectedInstanceComponent: compDef,
      }),
    );

    const sections = collectElements(vnode, (el) => typeof el.props?.['data-accordion-id'] === 'string');
    expect(sections[0]?.props?.['data-accordion-id']).toBe('component-logic');
    expect(sections.map((el) => el.props?.['data-accordion-id'])).not.toContain('appearance');
  });

  it('keeps Advanced collapsed by default while retaining every power-user feature inside InspectorAdvancedSection', () => {
    const frame = makeFlexParent();
    frame.semanticTag = 'section';
    frame.htmlId = 'hero-sec';
    frame.className = 'hero-grid';
    frame.ariaLabel = 'Hero showcase';
    frame.cursor = 'pointer';
    frame.layoutChild = {
      widthMode: 'fixed',
      heightMode: 'fixed',
      position: 'sticky',
      zIndex: 20,
      maxWidth: 1280,
    };

    expect(countActiveAdvancedSettings(frame)).toBeGreaterThanOrEqual(7);

    const advVnode = InspectorAdvancedSection({
      selectedNode: frame,
      parentNode: null,
      designTokens: createDefaultDesignTokens(),
      onUpdateSelected: vi.fn(),
      onApplyAutoLayout: vi.fn(),
      onCommitEdit: vi.fn(),
    });

    const text = collectText(advVnode);
    expect(text).toContain('Accessibility');
    expect(text).toContain('Semantic HTML Tag');
    expect(text).toContain('HTML Attributes');
    expect(text).toContain('Web Interaction');
    expect(text).toContain('Positioning & Constraints');
    expect(text).toContain('Design Token Bindings');
  });

  it('renders Multi-selection and Narrow Inspector (248px) cleanly', () => {
    const a = createRectNode(0);
    const b = createTextNode(1);
    const multiVnode = InspectorPanel(
      createBaseInspectorProps({
        width: 248,
        selectedNode: null,
        selectedNodes: [a, b],
        selectedCount: 2,
      }),
    );
    expect(collectText(multiVnode)).toContain('2');

    const narrowSingle = InspectorPanel(
      createBaseInspectorProps({
        width: 248,
        selectedNode: a,
        selectedNodes: [a],
        selectedCount: 1,
        scopedNodes: [a],
      }),
    );
    expect(collectText(narrowSingle)).toContain('Size & Position');
  });

  it('maintains strict Zero-Typing discipline across all new and updated Inspector files', () => {
    for (const src of [
      inspectorPanelSource,
      inspectorAdvancedSource,
      inspectorResponsiveSource,
      inspectorAppearanceSource,
      inspectorTypographySource,
    ]) {
      expect(src).not.toMatch(/type=["']number["']/);
      expect(src).not.toMatch(/<textarea[\s>]/i);
    }
  });
});

describe('Capability A — Image Alt Text (UI, .flop, HTML/CSS & React Parity)', () => {
  it('supports editing, decorative alt="", and resetting alt while staying distinct from aria-label', () => {
    const img = makeImageNode('img-alt-ui', 'asset-hero', 'Hero Banner', 480, 300);
    const onUpdateSelected = vi.fn();
    const onCommitEdit = vi.fn();

    const vnode = InspectorAppearanceSection({
      selectedNode: img,
      activeState: 'default',
      designTokens: createDefaultDesignTokens(),
      defaultFillColor: '#00E5FF',
      onUpdateSelected,
      onUpdateSelectedStyle: vi.fn(),
      onConvertToPath: vi.fn(),
      onCommitEdit,
    });

    const altInput = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'inspector-image-alt-input',
    )[0];
    expect(altInput).toBeDefined();

    // Edit alt text via onInput/oninput + commit via onBlur/onfocusout (preact/compat normalizes JSX events)
    const fireInput = (altInput.props?.onInput ?? altInput.props?.oninput) as (e: {
      currentTarget: { value: string };
    }) => void;
    const fireBlur = (altInput.props?.onBlur ?? altInput.props?.onfocusout) as () => void;
    expect(typeof fireInput).toBe('function');
    expect(typeof fireBlur).toBe('function');
    fireInput({ currentTarget: { value: 'Founder presenting Folio Studio' } });
    fireBlur();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({ alt: 'Founder presenting Folio Studio' });
    expect(onCommitEdit).toHaveBeenCalled();

    // Mark decorative -> alt: ""
    const decoBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'inspector-image-alt-decorative-btn',
    )[0];
    (decoBtn.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({ alt: '' });

    // When alt is set, Reset button clears back to undefined
    const vnodeWithAlt = InspectorAppearanceSection({
      selectedNode: { ...img, alt: 'Custom alt' },
      activeState: 'default',
      designTokens: createDefaultDesignTokens(),
      defaultFillColor: '#00E5FF',
      onUpdateSelected,
      onUpdateSelectedStyle: vi.fn(),
      onConvertToPath: vi.fn(),
      onCommitEdit,
    });
    const resetBtn = collectElements(
      vnodeWithAlt,
      (el) => el.props?.['data-testid'] === 'inspector-image-alt-reset-btn',
    )[0];
    (resetBtn.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({ alt: undefined });
  });

  it('persists ImageNode.alt in .flop v2 and exports accurate HTML and React alt attributes', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    project.assets = [
      {
        id: 'asset-photo',
        name: 'studio.png',
        kind: 'image',
        mimeType: 'image/png',
        source: 'data:image/png;base64,iVBORw0KGgo=',
        createdAt: new Date().toISOString(),
        width: 320,
        height: 200,
      },
    ];
    const informativeImg: ImageNode = {
      ...makeImageNode('img-informative', 'asset-photo', 'Layer Photo', 320, 200),
      alt: 'Team working at studio desk',
      ariaLabel: 'Primary hero media',
    };
    const decorativeImg: ImageNode = {
      ...makeImageNode('img-decorative', 'asset-photo', 'Divider Graphic', 320, 20),
      alt: '',
    };
    page.document.nodes = [informativeImg, decorativeImg];

    // .flop v2 round-trip validation
    const validated = validateProject(JSON.parse(JSON.stringify(project)));
    expect(validated.ok).toBe(true);
    if (!validated.ok || !validated.project) return;
    const roundTripped = validated.project;
    const roundTrippedNodes = roundTripped.pages[0].document.nodes;
    expect((roundTrippedNodes[0] as ImageNode).alt).toBe('Team working at studio desk');
    expect((roundTrippedNodes[0] as ImageNode).ariaLabel).toBe('Primary hero media');
    expect((roundTrippedNodes[1] as ImageNode).alt).toBe('');

    // HTML/CSS export
    const compiled = compilePageHtmlCss(roundTripped, roundTripped.pages[0]);
    expect(compiled.htmlFile.content).toContain('alt="Team working at studio desk"');
    expect(compiled.htmlFile.content).toContain('aria-label="Primary hero media"');
    expect(compiled.htmlFile.content).toContain('alt=""');

    // React export
    const reactFiles = compileReactProjectFiles(roundTripped, roundTripped.pages[0].id);
    const pageTsx = reactFiles.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';
    expect(pageTsx).toContain('alt="Team working at studio desk"');
    expect(pageTsx).toContain('aria-label="Primary hero media"');
    expect(pageTsx).toContain('alt=""');
  });
});

describe('Capability B — Text Wrapping (Wrap / No Wrap) Parity', () => {
  it('toggles textWrap in Typography Inspector and compiles white-space parity across HTML/CSS, React & .flop', () => {
    const textNode: TextNode = createTextNode(0);
    textNode.id = 'txt-wrap-test';
    textNode.text = 'Hello Folio Studio';

    const onUpdateSelectedStyle = vi.fn();
    const onUpdateExtendedStyle = vi.fn();
    const onCommitEdit = vi.fn();

    const vnode = InspectorTypographySection({
      selectedNode: textNode,
      onUpdateSelectedStyle,
      onUpdateExtendedStyle,
      onCommitEdit,
    });

    const nowrapBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'inspector-text-wrap-nowrap',
    )[0];
    (nowrapBtn.props?.onClick as () => void)();
    expect(onUpdateSelectedStyle).toHaveBeenCalledWith({ textWrap: 'nowrap' });
    expect(onCommitEdit).toHaveBeenCalled();

    const project = createInitialProject();
    const page = getActivePage(project);
    const nowrapNode: TextNode = {
      ...textNode,
      id: 'txt-nowrap',
      style: { ...textNode.style, textWrap: 'nowrap' },
    };
    const wrapNode: TextNode = {
      ...createTextNode(1),
      id: 'txt-wrap',
      style: { ...textNode.style, textWrap: 'wrap' },
    };
    page.document.nodes = [nowrapNode, wrapNode];

    const validated = validateProject(JSON.parse(JSON.stringify(project)));
    expect(validated.ok).toBe(true);
    if (!validated.ok || !validated.project) return;
    const roundTripped = validated.project;
    expect((roundTripped.pages[0].document.nodes[0] as TextNode).style.textWrap).toBe('nowrap');
    expect((roundTripped.pages[0].document.nodes[1] as TextNode).style.textWrap).toBe('wrap');

    const compiled = compilePageHtmlCss(roundTripped, roundTripped.pages[0]);
    expect(compiled.pageCssContent).toContain('white-space: pre;');
    expect(compiled.pageCssContent).toContain('white-space: pre-wrap;');

    const reactExport = compileFolioProject(roundTripped, {
      target: 'react',
      pageId: roundTripped.pages[0].id,
    });
    const combinedCss = reactExport.files
      .filter((f) => f.path.endsWith('.css'))
      .map((f) => f.content)
      .join('\n');
    expect(combinedCss).toContain('white-space: pre;');
    expect(combinedCss).toContain('white-space: pre-wrap;');

    // Live Preview HTML also carries white-space parity
    const previewHtml = buildLivePreviewHtml(roundTripped, {
      pageId: roundTripped.pages[0].id,
    });
    expect(previewHtml).toContain('white-space: pre;');
    expect(previewHtml).toContain('white-space: pre-wrap;');
  });
});

describe('Capability C & D — Responsive Overrides, Breakpoint Isolation & Reset/Inherit', () => {
  it('enforces Desktop -> Tablet -> Mobile inheritance without cross-breakpoint corruption', () => {
    const frame = makeFlexParent();
    frame.width = 960;
    frame.height = 420;
    frame.visible = true;

    let resp = patchBreakpointOverride(frame.responsive, 'tablet', {
      width: 680,
      layoutDirection: 'column',
      gap: 12,
      padding: { top: 12, right: 12, bottom: 12, left: 12 },
    });
    resp = patchBreakpointOverride(resp, 'mobile', {
      width: 340,
      visible: false,
      gap: 8,
    });

    const updated: FrameNode = { ...frame, responsive: resp };

    // Desktop base remains untouched
    expect(updated.width).toBe(960);
    expect(updated.visible).toBe(true);
    expect(updated.layout?.direction).toBe('row');
    expect(updated.layout?.gap).toBe(16);

    // Tablet snapshot
    const tabletSnap = getEffectiveResponsiveSnapshot(updated, 'tablet');
    expect(tabletSnap.width.value).toBe(680);
    expect(tabletSnap.width.source).toBe('overridden');
    expect(tabletSnap.height.value).toBe(420);
    expect(tabletSnap.height.source).toBe('inherited-desktop');
    expect(tabletSnap.layoutDirection.value).toBe('column');
    expect(tabletSnap.gap.value).toBe(12);

    // Mobile inherits Tablet's layoutDirection & padding, uses its own width/visible/gap
    const mobileSnap = getEffectiveResponsiveSnapshot(updated, 'mobile');
    expect(mobileSnap.width.value).toBe(340);
    expect(mobileSnap.width.source).toBe('overridden');
    expect(mobileSnap.visible.value).toBe(false);
    expect(mobileSnap.layoutDirection.value).toBe('column');
    expect(mobileSnap.layoutDirection.source).toBe('inherited-tablet');
    expect(mobileSnap.gap.value).toBe(8);

    // AutoLayout effective breakpoint resolver matches snapshot
    const effTablet = resolveEffectiveNodeForBreakpoint(updated, 'tablet');
    expect(effTablet.width).toBe(680);
    expect(effTablet.layout?.direction).toBe('column');
    expect(effTablet.layout?.gap).toBe(12);

    const effMobile = resolveEffectiveNodeForBreakpoint(updated, 'mobile');
    expect(effMobile.width).toBe(340);
    expect(effMobile.visible).toBe(false);
    expect(effMobile.layout?.direction).toBe('column');
    expect(effMobile.layout?.gap).toBe(8);

    // Reset single field on Tablet (gap) keeps width/direction/padding on Tablet AND keeps Mobile intact
    const afterFieldReset = resetBreakpointField(updated.responsive, 'tablet', 'gap');
    expect(afterFieldReset?.tablet?.gap).toBeUndefined();
    expect(afterFieldReset?.tablet?.width).toBe(680);
    expect(afterFieldReset?.mobile?.width).toBe(340);

    // Reset entire Tablet breakpoint keeps Mobile overrides intact
    const afterTabletReset = resetSingleBreakpoint(afterFieldReset, 'tablet');
    expect(afterTabletReset?.tablet).toBeUndefined();
    expect(afterTabletReset?.mobile?.width).toBe(340);
    expect(afterTabletReset?.mobile?.gap).toBe(8);
    expect(countBreakpointOverrides(afterTabletReset, 'tablet')).toBe(0);
    expect(countBreakpointOverrides(afterTabletReset, 'mobile')).toBe(3);
    expect(countTotalResponsiveOverrides(afterTabletReset)).toBe(3);
  });

  it('compiles Tablet hide + Mobile show and Grid/Flex responsive overrides into HTML/CSS and React CSS', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    const grid = makeGridParent();
    grid.id = 'grid-resp';
    grid.responsive = {
      tablet: {
        visible: false,
        gridColumns: 2,
        gap: 10,
        padding: { top: 12, right: 12, bottom: 12, left: 12 },
      },
      mobile: {
        visible: true,
        gridColumns: 1,
        gap: 6,
      },
    };
    page.document.nodes = [grid];

    const validated = validateProject(JSON.parse(JSON.stringify(project)));
    expect(validated.ok).toBe(true);
    if (!validated.ok || !validated.project) return;
    const roundTripped = validated.project;

    const compiled = compilePageHtmlCss(roundTripped, roundTripped.pages[0]);
    expect(compiled.pageCssContent).toContain('@media (max-width: 768px)');
    expect(compiled.pageCssContent).toContain('display: none;');
    expect(compiled.pageCssContent).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));');
    expect(compiled.pageCssContent).toContain('@media (max-width: 390px)');
    // Mobile visible: true MUST emit display: grid to override tablet display: none
    expect(compiled.pageCssContent).toContain('display: grid;');
    expect(compiled.pageCssContent).toContain('grid-template-columns: repeat(1, minmax(0, 1fr));');

    const reactExport = compileFolioProject(roundTripped, {
      target: 'react',
      pageId: roundTripped.pages[0].id,
    });
    const reactCss = reactExport.files
      .filter((f) => f.path.endsWith('.css'))
      .map((f) => f.content)
      .join('\n');
    expect(reactCss).toContain('@media (max-width: 768px)');
    expect(reactCss).toContain('@media (max-width: 390px)');
    expect(reactCss).toContain('display: grid;');
    expect(reactCss).toContain('grid-template-columns: repeat(1, minmax(0, 1fr));');
  });

  it('renders Responsive Editor controls and fires per-field, per-breakpoint, and Reset All actions', () => {
    const frame = makeFlexParent();
    frame.responsive = {
      tablet: { width: 640, gap: 10 },
      mobile: { width: 320 },
    };
    const onUpdateSelected = vi.fn();
    const onApplyAutoLayout = vi.fn();
    const onCommitEdit = vi.fn();

    const vnode = InspectorResponsiveSemanticSection({
      selectedNode: frame,
      activeBreakpoint: 'tablet',
      onUpdateSelected,
      onApplyAutoLayout,
      onCommitEdit,
    });

    // Reset Tablet preserves Mobile
    const resetBpBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'responsive-reset-breakpoint-btn',
    )[0];
    expect(resetBpBtn).toBeDefined();
    (resetBpBtn.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({
      responsive: { mobile: { width: 320 } },
    });
    // Editing/resetting Tablet overrides must NOT invoke Desktop applyAutoLayout
    expect(onApplyAutoLayout).not.toHaveBeenCalled();

    // Reset single field (gap) on Tablet preserves Tablet width & Mobile
    const resetGapBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'responsive-reset-gap-tablet',
    )[0];
    (resetGapBtn.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({
      responsive: { tablet: { width: 640 }, mobile: { width: 320 } },
    });

    // Reset All clears responsive completely
    const resetAllBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'responsive-reset-all-btn',
    )[0];
    (resetAllBtn.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({ responsive: undefined });
  });

  it('exposes inline Reset controls for Rotation, Opacity, and Effects', () => {
    const rect: RectNode = {
      ...createRectNode(0),
      rotation: 35,
      opacity: 0.6,
      effects: [{ id: 'fx-1', type: 'layer-blur', radius: 10, visible: true }],
      blendMode: 'multiply',
    };
    const onUpdateSelected = vi.fn();
    const onCommitEdit = vi.fn();

    const sizeVnode = InspectorSizePositionSection({
      selectedNode: rect,
      parentNode: null,
      onUpdateSelected,
      onApplyAutoLayout: vi.fn(),
      onCommitEdit,
    });
    const resetRot = collectElements(
      sizeVnode,
      (el) => el.props?.['data-testid'] === 'inspector-reset-rotation-btn',
    )[0];
    const resetOpacity = collectElements(
      sizeVnode,
      (el) => el.props?.['data-testid'] === 'inspector-reset-opacity-btn',
    )[0];
    expect(resetRot).toBeDefined();
    expect(resetOpacity).toBeDefined();
    (resetRot.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({ rotation: 0 });
    (resetOpacity.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({ opacity: 1 });

    const fxVnode = InspectorModernEffectsSection({
      selectedNode: rect,
      activeState: 'default',
      onUpdateSelected,
      onCommitEdit,
    });
    const resetFx = collectElements(
      fxVnode,
      (el) => el.props?.['data-testid'] === 'inspector-reset-effects-btn',
    )[0];
    expect(resetFx).toBeDefined();
    (resetFx.props?.onClick as () => void)();
    expect(onUpdateSelected).toHaveBeenLastCalledWith({
      effects: undefined,
      cssFilters: undefined,
      blendMode: undefined,
    });
  });
});

describe('Path Trim Path Codegen Parity & Undo/Redo Integration', () => {
  it('compiles Path Trim Path attributes into HTML/CSS and React SVG exports', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    const path = makePathNode('path-trim');
    path.style.trimStart = 15;
    path.style.trimEnd = 80;
    path.style.trimOffset = 10;
    page.document.nodes = [path];

    const compiled = compilePageHtmlCss(project, page);
    expect(compiled.htmlFile.content).toContain('data-folio-trim-contour="0"');
    expect(compiled.htmlFile.content).toContain('stroke-dasharray="');
    expect(compiled.htmlFile.content).toContain('stroke-dashoffset="');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const pageTsx = reactFiles.find((f) => f.path.startsWith('src/pages/'))?.content ?? '';
    expect(pageTsx).toContain('data-folio-trim-contour="0"');
    expect(pageTsx).toContain('strokeDasharray=');
    expect(pageTsx).toContain('strokeDashoffset=');
  });

  it('commits Image Alt Text, Text Wrap, and Responsive overrides cleanly through Undo / Redo', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    const img = makeImageNode('img-undo', 'asset-1', 'Card Cover', 300, 200);
    const txt = createTextNode(1);
    const frame = makeFlexParent();
    page.document.nodes = [img, txt, frame];

    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);
    const readNodes = (): DesignNode[] =>
      getActivePage(store.getSnapshot().editorState.project).document.nodes;

    // 1. Update Image Alt Text -> Undo -> Redo
    client.selectNodes([img.id]);
    client.editNode({ ...img, alt: 'Accessible card cover' }, 'inspector-alt');
    client.commitEdit();
    expect((readNodes()[0] as ImageNode).alt).toBe('Accessible card cover');
    client.undo();
    expect((readNodes()[0] as ImageNode).alt).toBeUndefined();
    client.redo();
    expect((readNodes()[0] as ImageNode).alt).toBe('Accessible card cover');

    // 2. Update Text Wrap -> Undo -> Redo
    client.selectNodes([txt.id]);
    client.editNode(
      { ...txt, style: { ...txt.style, textWrap: 'nowrap' } },
      'inspector-text-wrap',
    );
    client.commitEdit();
    expect((readNodes()[1] as TextNode).style.textWrap).toBe('nowrap');
    client.undo();
    expect((readNodes()[1] as TextNode).style.textWrap).not.toBe('nowrap');
    client.redo();
    expect((readNodes()[1] as TextNode).style.textWrap).toBe('nowrap');

    // 3. Responsive Override -> Reset -> Undo
    client.selectNodes([frame.id]);
    const frameWithResp: FrameNode = {
      ...frame,
      responsive: {
        tablet: { layoutDirection: 'column', gap: 8 },
        mobile: { visible: false },
      },
    };
    client.editNode(frameWithResp, 'inspector-responsive');
    client.commitEdit();
    expect(readNodes()[2].responsive?.tablet?.gap).toBe(8);

    const afterTabletReset: FrameNode = {
      ...(readNodes()[2] as FrameNode),
      responsive: resetSingleBreakpoint(readNodes()[2].responsive, 'tablet'),
    };
    client.editNode(afterTabletReset, 'inspector-responsive-reset');
    client.commitEdit();
    expect(readNodes()[2].responsive?.tablet).toBeUndefined();
    expect(readNodes()[2].responsive?.mobile?.visible).toBe(false);

    client.undo();
    expect(readNodes()[2].responsive?.tablet?.gap).toBe(8);
  });

  it('renders Live Preview HTML with custom alt, decorative alt="", and distinct aria-label', () => {
    const project = createInitialProject();
    const page = getActivePage(project);
    const customImg = makeImageNode('img-prev-1', 'asset-prev-1', 'Hero', 320, 200);
    customImg.alt = 'Studio preview hero';
    customImg.ariaLabel = 'Hero showcase region';
    const decoImg = makeImageNode('img-prev-2', 'asset-prev-2', 'Divider', 320, 20);
    decoImg.alt = '';
    project.assets = [
      {
        id: 'asset-prev-1',
        name: 'hero.png',
        kind: 'image',
        mimeType: 'image/png',
        source: 'data:image/png;base64,iVBORw0KGgo=',
        createdAt: new Date().toISOString(),
        width: 320,
        height: 200,
      },
      {
        id: 'asset-prev-2',
        name: 'divider.png',
        kind: 'image',
        mimeType: 'image/png',
        source: 'data:image/png;base64,iVBORw0KGgo=',
        createdAt: new Date().toISOString(),
        width: 320,
        height: 20,
      },
    ];
    page.document.nodes = [customImg, decoImg];

    const previewHtml = buildLivePreviewHtml(project, { pageId: page.id });
    expect(previewHtml).toContain('alt="Studio preview hero"');
    expect(previewHtml).toContain('aria-label="Hero showcase region"');
    expect(previewHtml).toContain('alt=""');
  });

  it('renders Component Instance Overrides without duplicating Node Logic toggle', () => {
    const masterRect = createRectNode(0);
    masterRect.id = 'btn-bg';
    masterRect.name = 'Background';
    masterRect.style.fill = '#4F46E5';
    const masterText = createTextNode(1);
    masterText.id = 'btn-label';
    masterText.name = 'Label';
    masterText.text = 'Submit';

    const now = new Date().toISOString();
    const master: ComponentDefinition = {
      id: 'comp-cta',
      name: 'CTA Button',
      scope: 'global',
      createdAt: now,
      updatedAt: now,
      document: {
        id: 'doc-comp-cta',
        name: 'CTA Button',
        width: 180,
        height: 48,
        background: '#111827',
        nodes: [masterRect, masterText],
      },
      variants: [],
      slots: [],
      nodeLogicEnabled: false,
    };

    const instance: ComponentInstanceNode = {
      id: 'inst-cta-1',
      type: 'component-instance',
      name: 'CTA Button Instance',
      componentId: master.id,
      x: 40,
      y: 40,
      width: 180,
      height: 48,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {
        'btn-label': { text: 'Get Started' },
      },
    };

    const targets = getComponentOverrideTargets(master);
    const onUpdateInstanceOverride = vi.fn();
    const onCommitEdit = vi.fn();

    const vnode = InspectorComponentLogicSection({
      activeEditorId: 'main',
      selectedNode: instance,
      scopedNodes: [instance],
      selectedInstanceComponent: master,
      editingMasterComponent: null,
      instanceOverrideTargets: targets,
      onUpdateInstanceOverride,
      onUpdateInstanceVariant: vi.fn(),
      onUpdateInstanceSlot: vi.fn(),
      onUpdateMasterContract: vi.fn(),
      onToggleComponentNodeLogic: vi.fn(),
      onResetInstanceOverrides: vi.fn(),
      onDetachInstance: vi.fn(),
      onCommitEdit,
      onConvertToPath: vi.fn(),
      onTogglePathClosed: vi.fn(),
      onSimplifyPath: vi.fn(),
      onChooseTool: vi.fn(),
    });

    const textInput = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'instance-override-text-input',
    )[0];
    const fillInput = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'instance-override-fill-input',
    )[0];
    const resetTextBtn = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'instance-override-reset-text',
    )[0];

    expect(textInput).toBeDefined();
    expect(textInput.props?.value).toBe('Get Started');
    expect(fillInput).toBeDefined();
    expect(resetTextBtn).toBeDefined();

    // Inline reset clears only the overridden text field
    (resetTextBtn.props?.onClick as () => void)();
    expect(onUpdateInstanceOverride).toHaveBeenCalledWith('btn-label', { text: undefined });
    expect(onCommitEdit).toHaveBeenCalled();

    // No duplicate "Node Logic Enabled" toggle alongside InspectorComponentContractSection
    const duplicateToggle = collectElements(
      vnode,
      (el) => el.type === 'span' && el.props?.children === 'Node Logic Enabled',
    );
    expect(duplicateToggle).toHaveLength(0);
  });

  it('excludes per-side box border toggle on Ellipse while preserving it on Rectangle', () => {
    const ellipse = createEllipseNode(0);
    const rect = createRectNode(1);

    const emptyTokens = { activeThemeId: 'default', themes: [], tokens: [] };
    const ellipseVnode = InspectorAppearanceSection({
      selectedNode: ellipse,
      activeState: 'default',
      designTokens: emptyTokens,
      defaultFillColor: '#3B82F6',
      onUpdateSelected: vi.fn(),
      onUpdateSelectedStyle: vi.fn(),
      onConvertToPath: vi.fn(),
      onCommitEdit: vi.fn(),
    });
    const rectVnode = InspectorAppearanceSection({
      selectedNode: rect,
      activeState: 'default',
      designTokens: emptyTokens,
      defaultFillColor: '#3B82F6',
      onUpdateSelected: vi.fn(),
      onUpdateSelectedStyle: vi.fn(),
      onConvertToPath: vi.fn(),
      onCommitEdit: vi.fn(),
    });

    expect(
      collectElements(ellipseVnode, (el) => el.props?.['aria-label'] === 'Border side mode'),
    ).toHaveLength(0);
    expect(
      collectElements(rectVnode, (el) => el.props?.['aria-label'] === 'Border side mode'),
    ).toHaveLength(1);
  });

  it('shows consistent inheritance source tags on Responsive Dimensions and Padding', () => {
    const frame = makeFlexParent();
    frame.responsive = {
      tablet: { width: 640, padding: { top: 12, right: 12, bottom: 12, left: 12 } },
    };

    const mobileVnode = InspectorResponsiveSemanticSection({
      selectedNode: frame,
      activeBreakpoint: 'mobile',
      onUpdateSelected: vi.fn(),
      onApplyAutoLayout: vi.fn(),
      onCommitEdit: vi.fn(),
    });

    const sourceTags = collectElements(
      mobileVnode,
      (el) => typeof el.props?.class === 'string' && el.props.class.includes('folio-bp-source-tag'),
    ).map((el) => String(el.props?.children ?? ''));

    // Mobile inherits width and padding from Tablet, while Visibility/Direction/Gap inherit from Desktop
    expect(sourceTags.filter((t) => t === 'From Tablet').length).toBeGreaterThanOrEqual(2);
    expect(sourceTags.filter((t) => t === 'From Desktop').length).toBeGreaterThanOrEqual(2);
  });
});

describe('Inspector Complete Audit — Honest A11y, Responsive Expansion, Image Focal/Replace, Section & Overrides', () => {
  it('renders honest 4-state Automated Accessibility Checks (Not Checked, Issues Found, Partial, Passed) and Page Overview', () => {
    const imgNoAlt = makeImageNode('img-a11y', 'asset-1', 'Hero Shot', 320, 200);
    const onFocusImageAlt = vi.fn();
    const onSelectNode = vi.fn();

    // 1. Not Checked when project/page context is absent (never false pass!)
    const notCheckedVnode = InspectorAdvancedSection({
      selectedNode: imgNoAlt,
      parentNode: null,
      designTokens: createDefaultDesignTokens(),
      onUpdateSelected: vi.fn(),
      onApplyAutoLayout: vi.fn(),
      onCommitEdit: vi.fn(),
    });
    const notCheckedText = collectText(notCheckedVnode);
    expect(notCheckedText).toContain('Automated Accessibility Checks');
    expect(notCheckedText).toContain('Not Checked');
    expect(notCheckedText).not.toContain('WCAG AA & Semantic checks passed');

    // 2. Issues Found on ImageNode without alt + Edit Alt Text jump action
    const project = createInitialProject('A11y UI Test');
    const page = getActivePage(project);
    page.document.background = '#FFFFFF';
    page.document.nodes = [imgNoAlt];

    const issuesVnode = InspectorAdvancedSection({
      selectedNode: imgNoAlt,
      parentNode: null,
      designTokens: createDefaultDesignTokens(),
      project,
      activePageId: page.id,
      onUpdateSelected: vi.fn(),
      onApplyAutoLayout: vi.fn(),
      onFocusImageAlt,
      onSelectNode,
      onCommitEdit: vi.fn(),
    });
    expect(collectText(issuesVnode)).toContain('Issues Found');
    const editAltBtn = collectElements(
      issuesVnode,
      (el) => el.props?.['data-testid'] === 'inspector-a11y-edit-alt-btn',
    )[0];
    expect(editAltBtn).toBeDefined();
    (editAltBtn.props?.onClick as () => void)();
    expect(onFocusImageAlt).toHaveBeenCalledTimes(1);

    // 3. Passed state with clean H1 + informative alt
    const h1: TextNode = {
      ...createTextNode(0),
      id: 'clean-h1',
      name: 'Title',
      text: 'Accessible Headline',
      semanticTag: 'h1',
      style: { ...createTextNode(0).style, fontSize: 36, fontWeight: 700, fill: '#111827' },
    };
    const imgWithAlt: ImageNode = { ...imgNoAlt, alt: 'Product showcase' };
    page.document.nodes = [h1, imgWithAlt];
    const passedVnode = InspectorAdvancedSection({
      selectedNode: imgWithAlt,
      parentNode: null,
      designTokens: createDefaultDesignTokens(),
      project,
      activePageId: page.id,
      onUpdateSelected: vi.fn(),
      onApplyAutoLayout: vi.fn(),
      onCommitEdit: vi.fn(),
    });
    const passedText = collectText(passedVnode);
    expect(passedText).toContain('Passed');
    expect(passedText).not.toContain('WCAG AA & Semantic checks passed');
    expect(
      collectElements(
        passedVnode,
        (el) => el.props?.['data-testid'] === 'inspector-a11y-page-overview',
      ),
    ).toHaveLength(1);
  });

  it('validates, resolves, snapshots, and exports expanded Responsive Overrides with 100% Canvas + HTML/CSS + React parity', () => {
    const project = createInitialProject('Responsive Expansion Parity');
    const page = getActivePage(project);
    project.assets = [
      {
        id: 'asset-resp',
        name: 'banner.png',
        kind: 'image',
        mimeType: 'image/png',
        source: 'data:image/png;base64,iVBORw0KGgo=',
        createdAt: new Date().toISOString(),
        width: 800,
        height: 400,
      },
    ];

    const container: FrameNode = {
      ...makeFlexParent(),
      id: 'resp-container',
      responsive: {
        tablet: {
          layoutDirection: 'column',
          layoutWrap: 'wrap',
          justifyContent: 'center',
          alignItems: 'center',
          gap: 16,
        },
        mobile: {
          justifyContent: 'start',
        },
      },
    };
    const textChild: TextNode = {
      ...createTextNode(1),
      id: 'resp-heading',
      parentId: 'resp-container',
      name: 'Hero Heading',
      text: 'Responsive Typography',
      layoutChild: { widthMode: 'fixed', heightMode: 'hug', alignSelf: 'auto', flexGrow: 0 },
      responsive: {
        tablet: {
          fontSize: 28,
          lineHeight: 1.25,
          letterSpacing: 0.5,
          textAlign: 'center',
          textWrap: 'nowrap',
          widthMode: 'fill',
          alignSelf: 'center',
          flexGrow: 1,
        },
        mobile: {
          fontSize: 22,
          textWrap: 'wrap',
        },
      },
    };
    const imageChild: ImageNode = {
      ...makeImageNode('resp-img', 'asset-resp', 'Hero Visual', 480, 300),
      parentId: 'resp-container',
      alt: 'Responsive banner',
      style: { fit: 'cover', objectPositionX: 50, objectPositionY: 25, stroke: '#00000000', strokeWidth: 0, radius: 12 },
      responsive: {
        tablet: { objectFit: 'contain', objectPositionX: 20, objectPositionY: 80 },
      },
    };

    expect(isResponsiveOverrides(container.responsive)).toBe(true);
    expect(isResponsiveOverrides(textChild.responsive)).toBe(true);
    expect(isResponsiveOverrides(imageChild.responsive)).toBe(true);
    expect(isResponsiveOverrides({ mobile: { objectPositionX: 150 } })).toBe(false);

    // Canvas effective node resolution
    const mobileText = resolveEffectiveNodeForBreakpoint(textChild, 'mobile') as TextNode;
    expect(mobileText.style.fontSize).toBe(22);
    expect(mobileText.style.lineHeight).toBe(1.25); // inherited from tablet
    expect(mobileText.style.textAlign).toBe('center'); // inherited from tablet
    expect(mobileText.style.textWrap).toBe('wrap'); // overridden on mobile
    expect(mobileText.layoutChild?.widthMode).toBe('fill');
    expect(mobileText.layoutChild?.alignSelf).toBe('center');

    const tabletImg = resolveEffectiveNodeForBreakpoint(imageChild, 'tablet') as ImageNode;
    expect(tabletImg.style.fit).toBe('contain');
    expect(tabletImg.style.objectPositionX).toBe(20);
    expect(tabletImg.style.objectPositionY).toBe(80);

    // Inspector snapshot inheritance chain + per-field reset
    const mobileSnap = getEffectiveResponsiveSnapshot(textChild, 'mobile');
    expect(mobileSnap.fontSize.value).toBe(22);
    expect(mobileSnap.fontSize.source).toBe('overridden');
    expect(mobileSnap.textAlign.value).toBe('center');
    expect(mobileSnap.textAlign.source).toBe('inherited-tablet');

    const afterReset = resetBreakpointField(textChild.responsive, 'mobile', 'fontSize');
    expect(afterReset?.mobile?.fontSize).toBeUndefined();
    expect(afterReset?.mobile?.textWrap).toBe('wrap');
    expect(afterReset?.tablet?.fontSize).toBe(28);

    // .flop validation + HTML/CSS + React CSS parity
    page.document.nodes = [container, textChild, imageChild];
    expect(validateProject(project).ok).toBe(true);

    const htmlCompiled = compilePageHtmlCss(project, page);
    const htmlCss = htmlCompiled.cssFile.content;
    const reactExport = compileFolioProject(project, { target: 'react', pageId: page.id });
    const reactCss = reactExport.files
      .filter((f) => f.path.endsWith('.css'))
      .map((f) => f.content)
      .join('\n');
    expect(reactCss.length).toBeGreaterThan(0);
    for (const css of [htmlCss, reactCss]) {
      expect(css).toContain('object-position: 50% 25%;');
      expect(css).toContain('flex-wrap: wrap;');
      expect(css).toContain('justify-content: center;');
      expect(css).toContain('font-size: 28px;');
      expect(css).toContain('font-size: 22px;');
      expect(css).toContain('text-align: center;');
      expect(css).toContain('object-fit: contain;');
      expect(css).toContain('object-position: 20% 80%;');
      expect(css).toContain('align-self: center;');
    }
  });

  it('supports Image Focal Position UI and Replace Image asset preservation helper', () => {
    const img: ImageNode = {
      ...makeImageNode('img-focal', 'asset-old', 'Product Photo', 400, 260),
      x: 44,
      y: 88,
      rotation: 12,
      opacity: 0.9,
      alt: 'Existing accessible description',
      naturalWidth: 800,
      naturalHeight: 520,
      style: { fit: 'cover', objectPositionX: 25, objectPositionY: 75, stroke: '#111827', strokeWidth: 2, radius: 16 },
    };
    const onUpdateSelectedStyle = vi.fn();
    const vnode = InspectorAppearanceSection({
      selectedNode: img,
      activeState: 'default',
      designTokens: createDefaultDesignTokens(),
      assets: [
        {
          id: 'asset-old',
          name: 'old-photo.png',
          kind: 'image',
          mimeType: 'image/png',
          source: 'data:image/png;base64,AAAA',
          createdAt: new Date().toISOString(),
          width: 800,
          height: 520,
        },
      ],
      defaultFillColor: '#00E5FF',
      onUpdateSelected: vi.fn(),
      onUpdateSelectedStyle,
      onReplaceImageFile: vi.fn(),
      onCommitEdit: vi.fn(),
    });

    expect(collectElements(vnode, (el) => el.props?.['data-testid'] === 'inspector-image-replace-btn')).toHaveLength(1);
    const topLeftFocal = collectElements(
      vnode,
      (el) => el.props?.['data-testid'] === 'inspector-focal-0-0',
    )[0];
    expect(topLeftFocal).toBeDefined();
    (topLeftFocal.props?.onClick as () => void)();
    expect(onUpdateSelectedStyle).toHaveBeenCalledWith({ objectPositionX: 0, objectPositionY: 0 });

    // Pure Replace Image helper preserves node ID, geometry, styles, and alt (when keepAlt !== false)
    const newAsset = {
      id: 'asset-new',
      name: 'new-hero.webp',
      kind: 'image' as const,
      mimeType: 'image/webp',
      source: 'data:image/webp;base64,BBBB',
      createdAt: new Date().toISOString(),
      width: 1600,
      height: 900,
    };
    const replacedKeepAlt = buildReplacedImageNode(img, newAsset, { keepAlt: true });
    expect(replacedKeepAlt.id).toBe('img-focal');
    expect(replacedKeepAlt.x).toBe(44);
    expect(replacedKeepAlt.y).toBe(88);
    expect(replacedKeepAlt.width).toBe(400);
    expect(replacedKeepAlt.height).toBe(260);
    expect(replacedKeepAlt.style).toEqual(img.style);
    expect(replacedKeepAlt.assetId).toBe('asset-new');
    expect(replacedKeepAlt.naturalWidth).toBe(1600);
    expect(replacedKeepAlt.alt).toBe('Existing accessible description');

    const replacedNewAlt = buildReplacedImageNode(img, newAsset, { keepAlt: false });
    expect(replacedNewAlt.alt).toBe('new-hero');
  });

  it('distinguishes Section Identity, opens layout accordion for Flex/Grid children by default, and supports stroke & visibility component overrides', () => {
    const sectionFrame: FrameNode = {
      ...createFrameNode(0),
      id: 'sec-hero',
      name: 'Hero Section',
      isSection: true,
      semanticTag: 'section',
      htmlId: 'hero',
    };
    expect(resolveInspectorTypeTag(sectionFrame)).toBe('SECTION');
    const secCtx = resolveInspectorContext({ selectedNode: sectionFrame, parentNode: null });
    expect(secCtx.sectionMeta['layout-frame'].title).toBe('Section Layout');

    const advSec = InspectorAdvancedSection({
      selectedNode: sectionFrame,
      parentNode: null,
      designTokens: createDefaultDesignTokens(),
      onUpdateSelected: vi.fn(),
      onApplyAutoLayout: vi.fn(),
      onCommitEdit: vi.fn(),
    });
    const advSecText = collectText(advSec);
    expect(advSecText).toContain('Section Anchor & HTML Attributes');
    expect(advSecText).toContain('Link to this section with #hero');

    // Smart defaults: Text outside Flex has layout-frame closed; inside Flex/Grid has layout-frame open
    expect(getDefaultInspectorOpenSections('text')['layout-frame']).toBe(false);
    expect(getDefaultInspectorOpenSections('text', { parentLayoutMode: 'flex' })['layout-frame']).toBe(true);
    expect(getDefaultInspectorOpenSections('image', { parentLayoutMode: 'grid' })['layout-frame']).toBe(true);
    expect(getDefaultInspectorOpenSections('text', { parentLayoutMode: 'flex' }).advanced).toBe(false);

    // Component Instance stroke & visibility overrides
    const fillNode = createRectNode(0);
    fillNode.id = 'comp-bg';
    const textNode = createTextNode(1);
    textNode.id = 'comp-txt';
    const instance = makeInstanceNode('comp-card', 'Card Instance');
    const onUpdateInstanceOverride = vi.fn();

    const compVnode = InspectorComponentLogicSection({
      activeEditorId: 'main',
      selectedNode: instance,
      scopedNodes: [instance],
      selectedInstanceComponent: null,
      editingMasterComponent: null,
      instanceOverrideTargets: { fillNode, textNode },
      onUpdateInstanceOverride,
      onUpdateInstanceVariant: vi.fn(),
      onUpdateInstanceSlot: vi.fn(),
      onUpdateMasterContract: vi.fn(),
      onResetInstanceOverrides: vi.fn(),
      onDetachInstance: vi.fn(),
      onCommitEdit: vi.fn(),
      onConvertToPath: vi.fn(),
      onTogglePathClosed: vi.fn(),
      onSimplifyPath: vi.fn(),
      onChooseTool: vi.fn(),
    });

    const strokeInput = collectElements(
      compVnode,
      (el) => el.props?.['data-testid'] === 'instance-override-stroke-input',
    )[0];
    expect(strokeInput).toBeDefined();
    const fireStroke = (strokeInput.props?.onInput ?? strokeInput.props?.oninput) as (e: {
      currentTarget: { value: string };
    }) => void;
    fireStroke({ currentTarget: { value: '#EF4444' } });
    expect(onUpdateInstanceOverride).toHaveBeenCalledWith('comp-bg', { stroke: '#EF4444' });

    const toggleVisBtn = collectElements(
      compVnode,
      (el) => el.props?.['data-testid'] === 'instance-override-toggle-text-visible',
    )[0];
    expect(toggleVisBtn).toBeDefined();
    (toggleVisBtn.props?.onClick as () => void)();
    expect(onUpdateInstanceOverride).toHaveBeenCalledWith('comp-txt', { visible: false });
  });

  it('V2.1 Tests 5 & 6 — Plain Group & Legacy Group never show Frame Mode/Stack/Grid owner controls, while Group inside Stack shows only Flex Item child controls', () => {
    // 1. Standalone plain Group: NO layout-frame section, NO Frame Mode / Stack / Grid owner controls
    const plainGroup = makeGroupNode('grp-v21-plain');
    const child = createRectNode(0);
    child.parentId = plainGroup.id;

    const plainCtx = resolveInspectorContext({ selectedNode: plainGroup, parentNode: null });
    expect(plainCtx.showLayoutSection).toBe(false);
    expect(plainCtx.visibleSectionIds).not.toContain('layout-frame');

    const plainVnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: plainGroup,
        selectedNodes: [plainGroup],
        selectedCount: 1,
        scopedNodes: [plainGroup, child],
      }),
    );
    const plainSections = collectElements(
      plainVnode,
      (el) => typeof el.props?.['data-accordion-id'] === 'string',
    ).map((el) => el.props?.['data-accordion-id']);
    expect(plainSections).not.toContain('layout-frame');
    expect(
      collectElements(plainVnode, (el) => el.props?.['aria-label'] === 'Dual-mode frame switch'),
    ).toHaveLength(0);

    // 2. Plain Group INSIDE a Stack Frame: shows Flex Item child controls ONLY (NO Frame Mode / Stack / Grid owner switch)
    const stackParent = makeFlexParent();
    const groupInStack: GroupNode = { ...plainGroup, id: 'grp-v21-in-stack', parentId: stackParent.id };
    const inStackCtx = resolveInspectorContext({
      selectedNode: groupInStack,
      parentNode: stackParent,
    });
    expect(inStackCtx.showLayoutSection).toBe(true);
    expect(inStackCtx.sectionMeta['layout-frame'].title).toBe('Flex Item');

    const inStackVnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: groupInStack,
        selectedNodes: [groupInStack],
        selectedCount: 1,
        scopedNodes: [stackParent, groupInStack, { ...child, parentId: groupInStack.id }],
      }),
    );
    expect(
      collectElements(inStackVnode, (el) => el.props?.['aria-label'] === 'Dual-mode frame switch'),
    ).toHaveLength(0);
    expect(
      collectElements(inStackVnode, (el) => el.props?.['aria-label'] === 'Child align self').length,
    ).toBeGreaterThan(0);

    // 3. Legacy Group carrying old `.layout` property: preserves `.layout` data, exposes ZERO Frame Mode / Stack / Grid owner controls
    const legacyGroup: GroupNode = {
      ...makeGroupNode('grp-v21-legacy'),
      layout: {
        mode: 'flex',
        direction: 'row',
        gap: 12,
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
      },
    };
    const legacyCtx = resolveInspectorContext({ selectedNode: legacyGroup, parentNode: null });
    expect(legacyCtx.showLayoutSection).toBe(false);
    expect(legacyCtx.visibleSectionIds).not.toContain('layout-frame');

    const legacyVnode = InspectorPanel(
      createBaseInspectorProps({
        selectedNode: legacyGroup,
        selectedNodes: [legacyGroup],
        selectedCount: 1,
        scopedNodes: [legacyGroup, { ...child, parentId: legacyGroup.id }],
      }),
    );
    expect(
      collectElements(legacyVnode, (el) => el.props?.['aria-label'] === 'Dual-mode frame switch'),
    ).toHaveLength(0);
    expect(
      collectElements(legacyVnode, (el) => el.props?.ariaLabel === 'Stack Gap'),
    ).toHaveLength(0);
    // Legacy `.layout` data stays untouched on the node object!
    expect(legacyGroup.layout?.mode).toBe('flex');
    expect(legacyGroup.layout?.gap).toBe(12);
  });
});


