import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer } from 'vite';
import { findChromium, launchChromiumSession } from './helpers/chromiumHarness.mjs';

const chromium = findChromium();

async function startServer() {
  const server = await createViteServer({
    configFile: resolve(process.cwd(), 'vite.config.ts'),
    mode: 'test',
    logLevel: 'silent',
    clearScreen: false,
    server: { host: '127.0.0.1', port: 0, strictPort: false, hmr: false, open: false },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') {
    await server.close();
    throw new Error('Failed to bind Frame snapping browser test server');
  }
  const url = `http://127.0.0.1:${address.port}/folio-studio/`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) return { url, close: () => server.close() };
    } catch {
      // Vite server is still starting.
    }
    await delay(50);
  }
  await server.close();
  throw new Error('Frame snapping browser test server did not become ready');
}

describe('Frame Smart Snapping browser drag', () => {
  let server = null;
  let browser = null;

  beforeAll(async () => {
    expect(chromium, 'Chromium binary is required for browser acceptance').toBeTruthy();
    server = await startServer();
    browser = await launchChromiumSession(server.url, {
      chromiumBin: chromium,
      profilePrefix: 'folio-frame-smart-snap-drag-',
      matchUrlPrefix: server.url,
      waitForComplete: true,
      commandTimeoutMs: 30000,
      initialViewport: { width: 1440, height: 900 },
    });
  }, 45000);

  afterAll(async () => {
    await browser?.cleanup();
    await server?.close();
  });

  it('drags a child in a nested rotated/sheared Grid and renders the diagonal fractional snap guide', async () => {
    const result = await browser.evalJs(`
      const [
        factory,
        layers,
        canvasHelpers,
        snappingGeometry,
        selectTools,
        toolTypes,
        overlays,
        preact,
      ] = await Promise.all([
        import('./src/core/document/factory.ts'),
        import('./src/core/document/layers.ts'),
        import('./src/engines/canvas/canvasHelpers.ts'),
        import('./src/engines/canvas/snapping/snappingGeometry.ts'),
        import('./src/engines/canvas/tools/select.ts'),
        import('./src/engines/canvas/tools/types.ts'),
        import('./src/engines/canvas/CanvasOverlays.tsx'),
        import('preact'),
      ]);

      const outer = {
        ...factory.createFrameNode(40, 30, 520, 380),
        id: 'browser-rotated-outer',
        scaleX: 1.6,
        scaleY: 0.8,
      };
      const grid = {
        ...factory.createFrameNode(150, 120, 260, 200),
        id: 'browser-rotated-grid',
        parentId: outer.id,
        rotation: 30,
        layout: {
          mode: 'grid',
          direction: 'row',
          gap: 20,
          columnGap: 20,
          rowGap: 16,
          gridColumns: 2,
          padding: { top: 10, right: 10, bottom: 10, left: 10 },
        },
      };
      const firstColumnWidth = (grid.width - 20 - 20) / 2;
      const fractionalX = grid.x + 10 + firstColumnWidth / 4;
      const moving = {
        ...factory.createRectNode(),
        id: 'browser-rotated-moving',
        parentId: grid.id,
        x: fractionalX + 2,
        y: grid.y + 60,
        width: 30,
        height: 24,
        layoutChild: { position: 'absolute' },
      };
      const nodes = [outer, grid, moving];
      const nodeById = new Map(nodes.map((node) => [node.id, node]));
      const geometry = snappingGeometry.getNodeWorldGeometry(moving, nodeById);
      const pointer = geometry.center;
      const doc = {
        id: 'browser-frame-snap-doc',
        name: 'Browser Frame Snap',
        width: 1200,
        height: 900,
        background: '#fff',
        nodes,
      };
      const layerStates = layers.getEffectiveLayerStates(nodes);
      const spatialIndex = canvasHelpers.buildSpatialIndexForNodes(nodes, nodeById);
      const context = {
        document: doc,
        canvasNodes: nodes,
        selectableNodes: nodes,
        otherNodes: nodes,
        selectedNodeIds: [],
        selectedNodes: [],
        selectionBounds: null,
        zoom: 1,
        pan: { x: 0, y: 0 },
        viewportWidth: 1200,
        effectiveDocWidth: 1200,
        canvasUnitsPerPixel: 1,
        spatialIndex,
        staticNodeById: nodeById,
        layerStates,
        session: null,
        workspace: 'main',
        toolOptions: toolTypes.DEFAULT_CANVAS_TOOL_OPTIONS,
      };
      const makePointer = (point, targetNodeId = null) => ({
        pointerId: 1,
        button: 0,
        point,
        clientX: point.x,
        clientY: point.y,
        viewportAnchor: point,
        targetNodeId,
        resizeHandle: null,
        rotateHandle: false,
        anchorHit: null,
        smartHandleHit: null,
        detail: 1,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
      });

      const down = selectTools.selectTool.onPointerDown(
        makePointer(pointer, moving.id),
        context,
      );
      if (!down.session) throw new Error('Select Tool did not begin a drag session');
      const moved = selectTools.selectTool.onPointerMove(
        makePointer({ x: pointer.x + 0.5, y: pointer.y }),
        { ...context, session: down.session },
      );
      const guide = moved.guides?.find(
        (item) => item.axis === 'diagonal' &&
          item.kind === 'fractional' &&
          item.label?.startsWith('Grid C1 ·'),
      );
      if (!guide) {
        return {
          guideFound: false,
          availableGuides: moved.guides?.map((item) => ({
            axis: item.axis, kind: item.kind, label: item.label,
          })) ?? [],
          dx: moved.session?.previewNodes?.[0]?.x,
          dy: moved.session?.previewNodes?.[0]?.y,
        };
      }

      const overlaySvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      overlaySvg.setAttribute('width', '1200');
      overlaySvg.setAttribute('height', '900');
      document.body.appendChild(overlaySvg);
      const selectedBounds = snappingGeometry.getNodeWorldGeometry(moving, nodeById).worldBounds;
      preact.render(overlays.CanvasInteractiveOverlays({
        docWidth: 1200,
        docHeight: 900,
        invZoom: 1,
        toolId: 'select',
        toolOptions: toolTypes.DEFAULT_CANVAS_TOOL_OPTIONS,
        toolSession: moved.session,
        toolOverlay: null,
        selectedNodes: [moving],
        selectedPathNodes: [],
        selectionBounds: selectedBounds,
        showSelectionBox: false,
        canResize: true,
        showVectorAnchors: false,
        vectorAnchorsInteractive: false,
        activeAnchor: null,
        previewCreateNodes: null,
        isolatedPreviewNodes: null,
        canvasNodes: nodes,
        components: [],
        assets: [],
        maskPrefix: 'browser-frame-snap',
        clipMaskMap: new Map(),
        frameClipMap: new Map(),
        componentById: new Map(),
        assetById: new Map(),
        shapeBuilderHoverArrangement: null,
        shapeBuilderHoveredFace: null,
        altHeld: false,
        shiftHeld: false,
        smartHandleNode: null,
        autoLayoutHandleContainer: null,
        hoveredAutoLayoutHandle: null,
        onHoverAutoLayoutHandle: () => {},
        pivotPoint: null,
        spacingRedlines: null,
        pathSnapWorldPoint: null,
        hoverPoint: null,
        eyedropperLoupe: null,
        guides: moved.guides,
      }), overlaySvg);

      const line = overlaySvg.querySelector('.canvas-guide.is-fractional');
      const marker = overlaySvg.querySelector('.canvas-guide-marker');
      return {
        guideFound: true,
        guideAxis: guide.axis,
        guideLabel: guide.label,
        lineAxis: line?.getAttribute('data-guide-axis'),
        lineX1: Number(line?.getAttribute('x1')),
        lineY1: Number(line?.getAttribute('y1')),
        lineX2: Number(line?.getAttribute('x2')),
        lineY2: Number(line?.getAttribute('y2')),
        markerX: Number(marker?.getAttribute('cx')),
        markerY: Number(marker?.getAttribute('cy')),
      };
    `);

    expect(result.guideFound).toBe(true);
    expect(result.guideAxis).toBe('diagonal');
    expect(result.guideLabel).toMatch(/^Grid C1 · (1\\/4|1\\/3|1\\/2|2\\/3|3\\/4)$/);
    expect(result.lineAxis).toBe('diagonal');
    expect(Number.isFinite(result.lineX1)).toBe(true);
    expect(Number.isFinite(result.lineY1)).toBe(true);
    expect(Number.isFinite(result.lineX2)).toBe(true);
    expect(Number.isFinite(result.lineY2)).toBe(true);
    expect(Math.hypot(result.lineX2 - result.lineX1, result.lineY2 - result.lineY1)).toBeGreaterThan(100);
    expect(Number.isFinite(result.markerX)).toBe(true);
    expect(Number.isFinite(result.markerY)).toBe(true);
  }, 30000);
});
