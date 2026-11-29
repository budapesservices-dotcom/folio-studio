import { describe, expect, it, vi } from 'vitest';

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
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import {
  expandSelectedLayerIds,
  getEffectiveLayerStates,
  getLayerAncestorIds,
  getLayerAncestorIdsFromMap,
  getLayerPanelRows,
  getSelectedLayerRootIds,
} from '../src/core/document/layers';
import type { ComponentDefinition, DesignNode, GroupNode } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { LayersPanel, type LayersPanelProps } from '../src/app/workspace/LayersPanel';
import { filterLayerPanelRows } from '../src/app/workspace/layerOperations';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { buildLivePreviewHtml, compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { createNodeExtensionModule } from '../src/engines/codegen';
import { sanitizeCommentLabel, sanitizeCssTransformValue, sanitizeImageUrl } from '../src/engines/codegen/sanitize';
import {
  clearAssetMemoryCache,
  getAssetBytesByHash,
  hydrateProjectAssetsToStore,
  sanitizeSvgMarkup,
} from '../src/core/persistence/assetStore';
import {
  buildLivePreviewLogicScript,
  createLogicConnection,
  createLogicGraph,
  createLogicNode,
  createPrototypeRuntime,
  validateLogicGraphSemantics,
} from '../src/engines/prototype';

const RAW_SOURCES = import.meta.glob<string>(
  [
    '../src/app/InspectorPanel.tsx',
    '../src/app/workspace/LayersPanel.tsx',
  ],
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

function makeGroupNode(id: string, name: string): GroupNode {
  return {
    id,
    type: 'group',
    name,
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
  };
}

describe('Audit P1 Regression Suite', () => {
  it('P1-1: resets Inspector interactive state to default when selectedNode.id changes', () => {
    const inspectorSource = RAW_SOURCES['../src/app/InspectorPanel.tsx'] ?? '';
    expect(inspectorSource).toMatch(/useEffect\(\(\) => \{\s*setActiveState\('default'\);\s*\}, \[selectedNode\.id\]\);/);
  });

  it('P1-2: emits htmlId, safe custom className, and target=_blank rel=noopener noreferrer in React Master Component JSX', () => {
    const project = createInitialProject('Master Parity Audit');
    const linkNode: DesignNode = {
      ...createTextNode(0),
      id: 'master-link-1',
      name: 'Docs Link',
      text: 'Read Docs',
      semanticTag: 'a',
      href: 'https://folio.example.com/docs',
      linkTarget: '_blank',
      htmlId: 'master-docs-link',
      className: 'btn-primary is-external',
      visible: true,
    };
    const unsafeNode: DesignNode = {
      ...createRectNode(1),
      id: 'master-unsafe-1',
      name: 'Unsafe Attrs',
      htmlId: 'bad id"><script>',
      className: 'ok;bad<script>',
      visible: true,
    };

    const now = '2026-11-24T00:00:00.000Z';
    const master: ComponentDefinition = {
      id: 'comp-nav-card',
      name: 'NavCard',
      createdAt: now,
      updatedAt: now,
      document: {
        id: 'doc-comp-nav-card',
        name: 'NavCard',
        width: 320,
        height: 120,
        background: '#ffffff',
        nodes: [linkNode, unsafeNode],
      },
    };
    project.components.push(master);

    const reactFiles = compileReactProjectFiles(project);
    const compTsx = reactFiles.find((file) => file.path === 'src/components/NavCard.tsx');
    expect(compTsx).toBeDefined();
    const content = compTsx?.content ?? '';

    expect(content).toContain('id="master-docs-link"');
    expect(content).toMatch(/className="[^"]+ btn-primary is-external"/);
    expect(content).toContain('href="https://folio.example.com/docs"');
    expect(content).toContain('target="_blank"');
    expect(content).toContain('rel="noopener noreferrer"');
    expect(content).not.toContain('<script>');
    expect(content).not.toContain('bad id');
  });

  it('P1-3 & P1-6: precomputes O(N) lookup maps and disables drag-reorder during active search or layer rename in LayersPanel', () => {
    const layersSource = RAW_SOURCES['../src/app/workspace/LayersPanel.tsx'] ?? '';
    expect(layersSource).toContain('new Map<string, DesignNode>()');
    expect(layersSource).toContain('new Set<string>()');
    expect(layersSource).not.toContain('layerSourceNodes.find((item) => item.id === node.clipMaskBaseId)');
    expect(layersSource).not.toContain('layerSourceNodes.some((item) => item.clipMaskBaseId === node.id)');

    interface VNodeLike {
      type?: unknown;
      props?: Record<string, unknown> & { children?: unknown };
    }

    const collectVNodes = (node: unknown, predicate: (el: VNodeLike) => boolean, out: VNodeLike[] = []): VNodeLike[] => {
      if (!node || typeof node !== 'object') return out;
      if (Array.isArray(node)) {
        for (const item of node) collectVNodes(item, predicate, out);
        return out;
      }
      const vnode = node as VNodeLike;
      if (typeof vnode.type === 'function') {
        const typeWithInner = vnode.type as ((props: Record<string, unknown>) => unknown) & {
          type?: (props: Record<string, unknown>) => unknown;
        };
        const renderFn = typeof typeWithInner.type === 'function' ? typeWithInner.type : typeWithInner;
        collectVNodes(renderFn(vnode.props ?? {}), predicate, out);
        return out;
      }
      if (predicate(vnode)) out.push(vnode);
      if (vnode.props?.children !== undefined && vnode.props?.children !== null) {
        collectVNodes(vnode.props.children, predicate, out);
      }
      return out;
    };

    const nodeA: DesignNode = { ...createRectNode(0), id: 'layer-a', name: 'Hero Card' };
    const nodeB: DesignNode = { ...createTextNode(1), id: 'layer-b', name: 'Subtitle' };
    const nodes: DesignNode[] = [nodeA, nodeB];
    const rows = getLayerPanelRows(nodes, []);
    const effectiveStates = getEffectiveLayerStates(nodes);

    const makePanelProps = (overrides: Partial<LayersPanelProps> = {}): LayersPanelProps => ({
      visible: true,
      width: 260,
      isResizing: false,
      resizeHandleRef: { current: null },
      activeEditorId: 'main',
      focusedPageId: 'page-1',
      layerContextLabel: 'Home',
      layerContextTitle: 'Home',
      layerSourceNodes: nodes,
      layerRows: rows,
      layerEffectiveStates: effectiveStates,
      selectedNodeIds: [nodeA.id],
      collapsedLayerIds: [],
      layerDropTarget: null,
      layerRename: null,
      layerRenameInputRef: { current: null },
      layerColorPickerKey: null,
      searchQuery: '',
      isSearchActive: false,
      onStartResize: vi.fn(),
      onResizeDoubleClick: vi.fn(),
      onResizeKeyDown: vi.fn(),
      onHoverHint: vi.fn(),
      onSelectLayer: vi.fn(),
      onOpenContextMenu: vi.fn(),
      onStartDrag: vi.fn(),
      onDragOver: vi.fn(),
      onDrop: vi.fn(),
      onDragEnd: vi.fn(),
      onDragLeave: vi.fn(),
      onToggleCollapsed: vi.fn(),
      onUpdateRenameDraft: vi.fn(),
      onFinishRename: vi.fn(),
      onToggleColorPicker: vi.fn(),
      onToggleLayerProperty: vi.fn(),
      ...overrides,
    });

    const getTreeItems = (props: LayersPanelProps) =>
      collectVNodes(LayersPanel(props), (el) => el.props?.role === 'treeitem');

    // Default state: drag-reorder enabled with active drag/drop handlers
    const defaultItems = getTreeItems(makePanelProps());
    expect(defaultItems).toHaveLength(2);
    for (const item of defaultItems) {
      expect(item.props?.draggable).toBe(true);
      expect(typeof item.props?.onDragStart).toBe('function');
      expect(typeof item.props?.onDrop).toBe('function');
    }

    // Active search: drag disabled and onDragStart/onDrop omitted
    const searchItems = getTreeItems(makePanelProps({ searchQuery: 'Hero', isSearchActive: true }));
    expect(searchItems).toHaveLength(2);
    for (const item of searchItems) {
      expect(item.props?.draggable).toBe(false);
      expect(item.props?.onDragStart).toBeUndefined();
      expect(item.props?.onDrop).toBeUndefined();
    }

    // Active rename: drag disabled specifically for the layer being renamed, while sibling remains draggable
    const renameItems = getTreeItems(
      makePanelProps({
        isSearchActive: false,
        layerRename: {
          anchorId: nodeA.id,
          nodeIds: [nodeA.id],
          value: 'Hero Card Renamed',
          batch: false,
          editorId: 'main',
          existingNames: [nodeA.name],
        },
      }),
    );
    expect(renameItems).toHaveLength(2);
    const rowA = renameItems.find((item) => typeof item.props?.title === 'string' && item.props.title.includes(nodeA.id));
    const rowB = renameItems.find((item) => typeof item.props?.title === 'string' && item.props.title.includes(nodeB.id));
    expect(rowA?.props?.draggable).toBe(false);
    expect(rowB?.props?.draggable).toBe(true);
  });

  it('P1-4: performs O(N) layer root reduction, subtree expansion, and search filtering accurately on 600 layers', () => {
    const nodes: DesignNode[] = [];
    for (let g = 0; g < 60; g += 1) {
      const groupId = `grp-${g}`;
      nodes.push(makeGroupNode(groupId, `Section ${g}`));
      for (let c = 0; c < 9; c += 1) {
        const child: DesignNode = {
          ...createRectNode(c),
          id: `node-${g}-${c}`,
          name: g === 42 && c === 7 ? 'Target Needle Card' : `Card ${g}-${c}`,
          htmlId: g === 42 && c === 7 ? 'needle-anchor' : undefined,
          parentId: groupId,
        };
        nodes.push(child);
      }
    }
    expect(nodes.length).toBe(600);

    const selectedRoots = getSelectedLayerRootIds(nodes, ['grp-10', 'node-10-2', 'node-10-5', 'node-20-1']);
    expect(selectedRoots).toEqual(['grp-10', 'node-20-1']);

    const expanded = expandSelectedLayerIds(nodes, ['grp-10', 'node-20-1']);
    expect(expanded.length).toBe(11);
    expect(expanded[0]).toBe('grp-10');
    expect(expanded[expanded.length - 1]).toBe('node-20-1');

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    expect([...getLayerAncestorIdsFromMap(nodeById, 'node-42-7')]).toEqual([...getLayerAncestorIds(nodes, 'node-42-7')]);

    const filtered = filterLayerPanelRows(nodes, ['grp-42'], 'needle-anchor');
    expect(filtered.isFiltering).toBe(true);
    expect(filtered.matchCount).toBe(1);
    expect(filtered.rows.map((r) => r.node.id)).toEqual(['grp-42', 'node-42-7']);
  });

  it('P1-5a: sanitizes dynamic image URLs and CSS transforms consistently', () => {
    expect(sanitizeImageUrl('https://cdn.example.com/photo.webp')).toBe('https://cdn.example.com/photo.webp');
    expect(sanitizeImageUrl('/assets/banner.png')).toBe('/assets/banner.png');
    expect(sanitizeImageUrl('./thumb.jpg')).toBe('./thumb.jpg');
    expect(sanitizeImageUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');

    expect(sanitizeImageUrl('//evil.example/tracker.png')).toBeNull();
    expect(sanitizeImageUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeImageUrl('mailto:test@example.com')).toBeNull();
    expect(sanitizeImageUrl('#section')).toBeNull();
    expect(sanitizeImageUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(sanitizeImageUrl('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj48L3N2Zz4=')).toBeNull();

    expect(sanitizeCssTransformValue('translateX(12px) scale(1.05) rotate(15deg)')).toBe('translateX(12px) scale(1.05) rotate(15deg)');
    expect(sanitizeCssTransformValue('url(https://evil.example/x)')).toBe('');
    expect(sanitizeCssTransformValue('expression(alert(1))')).toBe('');
    expect(sanitizeCssTransformValue('rotate(10deg); background: url(x)')).toBe('');
  });

  it('P1-5b: blocks unsafe protocol-relative imageUrl and unsafe transform in prototype runtime, validator, and codegen', () => {
    const project = createInitialProject('Security Hardening');
    const page = project.pages[0];
    const targetNode = page.document.nodes[0];

    const onClick = createLogicNode({
      id: 'ev-click',
      type: 'event.on-click',
      data: { targetNodeId: targetNode.id },
    });
    const setBadImg = createLogicNode({
      id: 'act-bad-img',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: targetNode.id, property: 'image', imageUrl: '//evil.example/pixel.png' },
    });
    const setBadTr = createLogicNode({
      id: 'act-bad-tr',
      type: 'action.set-layer',
      data: { targetMode: 'override', targetNodeId: targetNode.id, property: 'transform', transform: 'url(https://evil.example/a)' },
    });

    const graph = createLogicGraph({
      id: 'graph-sec-1',
      name: 'Security Check Graph',
      scope: 'page',
      targetId: page.id,
      nodes: [onClick, setBadImg, setBadTr],
      connections: [
        createLogicConnection({
          id: 'sec-c1',
          sourceNodeId: onClick.id,
          sourcePortId: 'exec',
          targetNodeId: setBadImg.id,
          targetPortId: 'exec',
        }),
        createLogicConnection({
          id: 'sec-c2',
          sourceNodeId: setBadImg.id,
          sourcePortId: 'next',
          targetNodeId: setBadTr.id,
          targetPortId: 'exec',
        }),
      ],
    });
    project.logicGraphs.push(graph);

    const validation = validateLogicGraphSemantics(graph, project);
    expect(validation.ok).toBe(false);
    expect(validation.errors.some((issue) => issue.nodeId === 'act-bad-img' && issue.code === 'UNSAFE_NAVIGATE_URL')).toBe(true);
    expect(validation.errors.some((issue) => issue.nodeId === 'act-bad-tr' && issue.code === 'UNSAFE_CSS_VALUE')).toBe(true);

    const runtime = createPrototypeRuntime(project);
    const nextState = runtime.dispatchNodeEvent(targetNode.id, 'click');
    expect(nextState.nodeOverrides[targetNode.id]?.imageUrl).toBeUndefined();
    expect(nextState.nodeOverrides[targetNode.id]?.transform).toBeUndefined();
    expect(nextState.warnings.some((warning) => warning.includes('unsafe image URL'))).toBe(true);
    expect(nextState.warnings.some((warning) => warning.includes('unsafe CSS transform'))).toBe(true);

    const previewScript = buildLivePreviewLogicScript(project, page) ?? '';
    expect(previewScript).toContain('isSafeImageUrl');
    expect(previewScript).toContain('sanitizeTransform');
    expect(previewScript).toContain('\\/(?!\\/)');

    const reactFiles = compileReactProjectFiles(project);
    const reactPage = reactFiles.find((file) => file.path.startsWith('src/pages/') && file.path.endsWith('.tsx'))?.content ?? '';
    expect(reactPage).toContain('!imgUrl.startsWith("//")');
  });

  it('P1-5c: validates .flop asset sources to block protocol-relative URLs and scripted SVG data URIs while allowing static SVGs', () => {
    const safeProject = createInitialProject('Safe SVG Asset');
    safeProject.assets = [
      {
        id: 'asset-safe-svg',
        name: 'icon.svg',
        kind: 'image',
        mimeType: 'image/svg+xml',
        source: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        createdAt: '2026-11-24T00:00:00.000Z',
      },
    ];
    expect(validateProject(safeProject).ok).toBe(true);

    const scriptedSvgProject = createInitialProject('Scripted SVG Asset');
    scriptedSvgProject.assets = [
      {
        id: 'asset-evil-svg',
        name: 'evil.svg',
        kind: 'image',
        mimeType: 'image/svg+xml',
        source: `data:image/svg+xml;base64,${btoa('<svg onload="alert(1)"></svg>')}`,
        createdAt: '2026-11-24T00:00:00.000Z',
      },
    ];
    expect(validateProject(scriptedSvgProject).ok).toBe(false);

    const protoRelProject = createInitialProject('Protocol Relative Asset');
    protoRelProject.assets = [
      {
        id: 'asset-proto-rel',
        name: 'remote.png',
        kind: 'image',
        mimeType: 'image/png',
        source: '//evil.example/leak.png',
        createdAt: '2026-11-24T00:00:00.000Z',
      },
    ];
    expect(validateProject(protoRelProject).ok).toBe(false);
  });

  it('P0-3: neutralizes comment breakout and newline injection in React TSX, CSS, Live Preview, and node extensions', () => {
    expect(sanitizeCommentLabel('Home\nimport "evil";\r\n*/ body { color: red; } </style><script>')).not.toMatch(
      /[\r\n\u2028\u2029]|\*\/|<\/style|<\/script/i,
    );

    const project = createInitialProject('Comment Injection Audit');
    const page = project.pages[0];
    page.name = 'Home\nconsole.log("pwn"); // */ body { display: none; } /* </style>';
    page.route = '/home';

    const now = '2026-11-25T00:00:00.000Z';
    const master: ComponentDefinition = {
      id: 'comp-inject',
      name: 'Card */ body { background: red; } /*',
      createdAt: now,
      updatedAt: now,
      document: {
        id: 'doc-comp-inject',
        name: 'Card',
        width: 200,
        height: 100,
        background: '#ffffff',
        nodes: [createRectNode(0)],
      },
    };
    project.components.push(master);

    const reactFiles = compileReactProjectFiles(project);
    const pageTsx = reactFiles.find((f) => f.path.startsWith('src/pages/') && f.path.endsWith('.tsx'))?.content ?? '';
    const firstTsxLine = pageTsx.split('\n')[0] ?? '';
    expect(firstTsxLine.startsWith('// Mapped by FOLIO')).toBe(true);
    expect(pageTsx).not.toContain('\nconsole.log("pwn")');

    const compCss = reactFiles.find((f) => f.path.startsWith('src/components/') && f.path.endsWith('.css'))?.content ?? '';
    expect(compCss).not.toMatch(/\*\/\s*body\s*\{/);

    const compiledPage = compilePageHtmlCss(project, page);
    expect(compiledPage.pageCssContent).not.toMatch(/\*\/\s*body\s*\{/);

    const liveHtml = buildLivePreviewHtml(project, { pageId: page.id });
    const styleBlockMatch = liveHtml.match(/<style>([\s\S]*?)<\/style>/i);
    expect(styleBlockMatch).not.toBeNull();
    const styleBlock = styleBlockMatch?.[1] ?? '';
    expect(styleBlock).not.toMatch(/\*\/\s*body\s*\{/);
    expect(styleBlock).toContain('.folio-page-home');

    const extModule = createNodeExtensionModule(
      {
        ...createRectNode(1),
        id: 'node-1"] { color: red; } [x="',
        name: 'Hero */ body { display: none; } /*',
      },
      page.id,
      [],
    );
    expect(extModule.content).not.toMatch(/\*\/\s*body\s*\{/);
    expect(extModule.content).toContain('[data-folio-id="node-1\\"] { color: red; } [x=\\""]');

    const badRouteProject = createInitialProject('Newline Route');
    badRouteProject.pages[0].route = '/home\nimport "evil";';
    expect(validateProject(badRouteProject).ok).toBe(false);
  });

  it('P0-4: blocks .flop asset MIME spoofing, entity/SMIL SVG payloads, out-of-range entity crashes, and unsanitized hydration', async () => {
    const htmlSpoofProject = createInitialProject('HTML MIME Spoof');
    htmlSpoofProject.assets = [
      {
        id: 'asset-html-spoof',
        name: 'payload.html',
        kind: 'file',
        mimeType: 'text/html',
        source: `data:application/octet-stream;base64,${btoa('<script>alert(1)</script>')}`,
        createdAt: '2026-11-25T00:00:00.000Z',
      },
    ];
    expect(validateProject(htmlSpoofProject).ok).toBe(false);

    const svgSpoofProject = createInitialProject('SVG MIME Spoof');
    svgSpoofProject.assets = [
      {
        id: 'asset-svg-spoof',
        name: 'spoof.svg',
        kind: 'image',
        mimeType: 'image/svg+xml',
        source: `data:application/octet-stream;base64,${btoa('<svg onload="alert(1)"></svg>')}`,
        createdAt: '2026-11-25T00:00:00.000Z',
      },
    ];
    expect(validateProject(svgSpoofProject).ok).toBe(false);

    const entitySvgProject = createInitialProject('Entity Encoded SVG');
    entitySvgProject.assets = [
      {
        id: 'asset-entity-svg',
        name: 'entity.svg',
        kind: 'image',
        mimeType: 'image/svg+xml',
        source: `data:image/svg+xml;base64,${btoa('<svg><a href="&#106;avascript:alert(1)"><rect width="10" height="10"/></a></svg>')}`,
        createdAt: '2026-11-25T00:00:00.000Z',
      },
    ];
    expect(validateProject(entitySvgProject).ok).toBe(false);

    const smilSvgProject = createInitialProject('SMIL SVG');
    smilSvgProject.assets = [
      {
        id: 'asset-smil-svg',
        name: 'smil.svg',
        kind: 'image',
        mimeType: 'image/svg+xml',
        source: `data:image/svg+xml;base64,${btoa('<svg><a><set attributeName="href" to="javascript:alert(1)"/></a></svg>')}`,
        createdAt: '2026-11-25T00:00:00.000Z',
      },
    ];
    expect(validateProject(smilSvgProject).ok).toBe(false);

    // Out-of-range numeric entities must never throw RangeError in sanitizeSvgMarkup
    expect(() =>
      sanitizeSvgMarkup('<svg onload="alert(1)"><text>&#x110000;&#999999999;</text><rect width="10" height="10"/></svg>'),
    ).not.toThrow();
    const cleanedOutOfRange = sanitizeSvgMarkup(
      '<svg onload="alert(1)"><a href="&#106;avascript:alert(1)"><text>&#x110000;</text></a></svg>',
    );
    expect(cleanedOutOfRange).not.toMatch(/onload|javascript:/i);

    // Hydration must skip active HTML blobs and sanitize SVG payloads before caching
    clearAssetMemoryCache();
    const hydrateProject = createInitialProject('Hydration Defense');
    hydrateProject.assets = [
      {
        id: 'asset-hydrate-html',
        name: 'bad.html',
        kind: 'file',
        mimeType: 'text/html',
        sha256: 'hash-bad-html-0001',
        source: `data:application/octet-stream;base64,${btoa('<script>alert(1)</script>')}`,
        createdAt: '2026-11-25T00:00:00.000Z',
      },
      {
        id: 'asset-hydrate-svg',
        name: 'dirty.svg',
        kind: 'image',
        mimeType: 'image/svg+xml',
        sha256: 'hash-dirty-svg-0002',
        source: `data:image/svg+xml;base64,${btoa('<svg onload="alert(1)"><script>alert(2)</script><rect width="20" height="20"/></svg>')}`,
        createdAt: '2026-11-25T00:00:00.000Z',
      },
    ];
    await hydrateProjectAssetsToStore(hydrateProject);

    expect(await getAssetBytesByHash('hash-bad-html-0001')).toBeNull();
    const cachedSvg = await getAssetBytesByHash('hash-dirty-svg-0002');
    expect(cachedSvg).not.toBeNull();
    const cachedSvgText = new TextDecoder().decode(cachedSvg!.bytes);
    expect(cachedSvgText).toContain('<rect');
    expect(cachedSvgText).not.toMatch(/<script|onload/i);
  });
});
