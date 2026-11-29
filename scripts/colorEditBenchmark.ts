import { createDocumentAstView } from '../src/core/document/ast';
import { createComponentInstance } from '../src/core/document/components';
import { createEmptyDocument, createInitialProject } from '../src/core/document/factory';
import {
  buildFrameClipAncestorMap,
  buildLayerClipMaskMap,
  getEffectiveLayerStates,
  getLayerPanelRows,
  getLayerRenderOrder,
} from '../src/core/document/layers';
import { sanitizeProjectNetworkSecrets } from '../src/core/document/networkSecrets';
import { getActiveDocument, getActivePage } from '../src/core/document/project';
import type {
  ComponentDefinition,
  DesignNode,
  EllipseNode,
  FolioDocument,
  FolioProject,
  FrameNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import { requireValidProject, validateProject } from '../src/core/document/validation';
import { createPolygonPathPoints, createStarPathPoints } from '../src/core/document/vector';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
declare const process: {
  memoryUsage(): { heapUsed: number };
  cpuUsage(previousValue?: { user: number; system: number }): { user: number; system: number };
};

import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { computeAutoLayoutNodes } from '../src/engines/layout/autoLayout';
import { buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import { computeTileSignature, computeVisibleTileGrid, packSceneToGpuBatches } from '../src/engines/canvas/gpu/scenePacker';
import { createAnimationClip } from '../src/engines/animation';

const PALETTE = ['#3b82f6', '#6366f1', '#14b8a6', '#f97316', '#ec4899', '#eab308', '#84cc16', '#22c55e'];
const SCRUB_COLORS = Array.from({ length: 40 }, (_, i) => {
  const r = ((i * 37 + 40) % 215 + 20).toString(16).padStart(2, '0');
  const g = ((i * 71 + 80) % 215 + 20).toString(16).padStart(2, '0');
  const b = ((i * 113 + 120) % 215 + 20).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
});

function createMasterComponent(index: number, timestamp: string): ComponentDefinition {
  const id = `prof-comp-${index}`;
  const doc = createEmptyDocument(`Card ${index + 1}`, 220, 110);
  doc.id = `prof-comp-doc-${index}`;
  const bg: RectNode = {
    id: `${id}-bg`,
    type: 'rect',
    name: 'Surface',
    x: 0,
    y: 0,
    width: 220,
    height: 110,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#ffffff', stroke: PALETTE[index % PALETTE.length], strokeWidth: 2, radius: 10 },
  };
  const label: TextNode = {
    id: `${id}-label`,
    type: 'text',
    name: 'Title',
    x: 16,
    y: 16,
    width: 188,
    height: 28,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    text: `Card ${index + 1}`,
    style: {
      fill: '#0f172a',
      fontSize: 15,
      fontWeight: 600,
      fontFamily: 'Inter, system-ui, sans-serif',
      letterSpacing: 0,
      lineHeight: 1.3,
    },
  };
  doc.nodes = [bg, label];
  return { id, name: `Card ${index + 1}`, document: doc, createdAt: timestamp, updatedAt: timestamp };
}

export function buildColorAuditProject(nodeCount: number): FolioProject {
  const timestamp = '2026-01-15T12:00:00.000Z';
  const base = createInitialProject(`Color Audit (${nodeCount} layers)`);
  base.metadata.createdAt = timestamp;
  base.metadata.updatedAt = timestamp;

  const components: ComponentDefinition[] = [];
  for (let c = 0; c < 4; c += 1) {
    components.push(createMasterComponent(c, timestamp));
  }

  const nodes: DesignNode[] = [];
  const columns = 10;
  const frameCount = Math.max(2, Math.min(8, Math.floor(nodeCount / 25)));
  const frameIds: string[] = [];

  for (let f = 0; f < frameCount && nodes.length < nodeCount; f += 1) {
    const id = `frame-${f}`;
    frameIds.push(id);
    const frame: FrameNode = {
      id,
      type: 'frame',
      name: `Section ${f + 1}`,
      x: 40 + (f % 2) * 860,
      y: 40 + Math.floor(f / 2) * 460,
      width: 820,
      height: 420,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      clipContent: f % 2 === 0,
      style: { fill: '#f8fafc', stroke: '#cbd5e1', strokeWidth: 1, radius: 12 },
    };
    nodes.push(frame);
  }

  let idx = 0;
  let lastMaskBaseId: string | undefined;
  while (nodes.length < nodeCount) {
    const col = idx % columns;
    const row = Math.floor(idx / columns);
    const x = 60 + col * 145;
    const y = 60 + row * 95;
    const parentId = frameIds.length > 0 && idx % 3 === 0 ? frameIds[idx % frameIds.length] : undefined;
    const color = PALETTE[idx % PALETTE.length];
    const kind = idx % 6;

    if (kind === 0) {
      const id = `rect-${idx}`;
      const rect: RectNode = {
        id,
        type: 'rect',
        name: `Rect ${idx}`,
        ...(parentId ? { parentId } : {}),
        x,
        y,
        width: 116,
        height: 68,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        style: { fill: color, stroke: '#0f172a', strokeWidth: 1, radius: 8 },
      };
      nodes.push(rect);
      if (idx % 24 === 0) lastMaskBaseId = id;
    } else if (kind === 1) {
      const ellipse: EllipseNode = {
        id: `ellipse-${idx}`,
        type: 'ellipse',
        name: `Circle ${idx}`,
        ...(parentId ? { parentId } : {}),
        ...(lastMaskBaseId && idx % 24 === 1 ? { clipMaskBaseId: lastMaskBaseId } : {}),
        x,
        y,
        width: 64,
        height: 64,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        style: { fill: color, stroke: '#ffffff', strokeWidth: 2 },
      };
      nodes.push(ellipse);
    } else if (kind === 2) {
      const text: TextNode = {
        id: `text-${idx}`,
        type: 'text',
        name: `Label ${idx}`,
        ...(parentId ? { parentId } : {}),
        x,
        y,
        width: 120,
        height: 30,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        text: `Layer ${idx}`,
        style: {
          fill: '#1e293b',
          fontSize: 14,
          fontWeight: 600,
          fontFamily: 'Inter, system-ui, sans-serif',
          letterSpacing: 0,
          lineHeight: 1.3,
        },
      };
      nodes.push(text);
    } else if (kind === 3) {
      const star: PathNode = {
        id: `star-${idx}`,
        type: 'path',
        name: `Star ${idx}`,
        ...(parentId ? { parentId } : {}),
        x,
        y,
        width: 72,
        height: 72,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        closed: true,
        points: createStarPathPoints(72, 72, 5, 0.45),
        style: { fill: color, stroke: '#1e293b', strokeWidth: 1.5 },
      };
      nodes.push(star);
    } else if (kind === 4) {
      const poly: PathNode = {
        id: `poly-${idx}`,
        type: 'path',
        name: `Hex ${idx}`,
        ...(parentId ? { parentId } : {}),
        x,
        y,
        width: 74,
        height: 74,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        closed: true,
        points: createPolygonPathPoints(74, 74, 6),
        style: { fill: color, stroke: '#0f172a', strokeWidth: 1.5 },
      };
      nodes.push(poly);
    } else {
      const master = components[idx % components.length];
      const inst = createComponentInstance(master, x, y);
      nodes.push({
        ...inst,
        id: `inst-${idx}`,
        name: `${master.name} #${idx}`,
        width: 130,
        height: 70,
      });
    }
    idx += 1;
  }

  const activePage = base.pages[0];
  const doc: FolioDocument = {
    ...activePage.document,
    width: 1920,
    height: 1440,
    nodes,
  };
  const clip = createAnimationClip({
    pageId: activePage.id,
    name: 'Hero Motion',
    durationMs: 1200,
    autoplay: false,
    loop: false,
  });

  const project: FolioProject = {
    ...base,
    pages: [{ ...activePage, document: doc }],
    components,
    animations: [clip],
  };

  const validation = validateProject(project);
  if (!validation.ok) {
    throw new Error(`Invalid benchmark project: ${validation.error}`);
  }
  return project;
}

function stats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = samples.reduce((a, b) => a + b, 0);
  return {
    meanMs: Number((sum / Math.max(1, samples.length)).toFixed(3)),
    medianMs: Number((sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(3)),
    p95Ms: Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0).toFixed(3)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(3)),
    totalMs: Number(sum.toFixed(3)),
  };
}

export interface ColorAuditScaleResult {
  layerCount: number;
  scrubTicks: number;
  editNodeCommand: ReturnType<typeof stats>;
  commitEditMs: number;
  undoMs: number;
  redoMs: number;
  canvasScenePipeline: ReturnType<typeof stats>;
  layersPanelDerivation: ReturnType<typeof stats>;
  gpuPackAndTileSig: ReturnType<typeof stats>;
  autosaveValidateMs: number;
  astViewBuildMs: number;
  cpuTotalMs: number;
  heapDeltaKb: number;
}

export function runColorAuditForScale(layerCount: number, scrubTicks = 40): ColorAuditScaleResult {
  const project = buildColorAuditProject(layerCount);
  const store = createCanonicalEditorStore(createEditorState(project));
  const client = createMainCanvasCommandClient(store);
  const activePage = getActivePage(store.getSnapshot().editorState.project);
  const targetNode = activePage.document.nodes.find((n): n is RectNode => n.type === 'rect')!;
  client.selectNodes([targetNode.id], 'Select target for color audit');

  // Warmup 3 ticks + commit + undo
  for (let w = 0; w < 3; w += 1) {
    const cur = getActiveDocument(store.getSnapshot().editorState.project).nodes.find((n) => n.id === targetNode.id) as RectNode;
    client.editNode(
      {
        ...cur,
        style: {
          ...cur.style,
          fill: SCRUB_COLORS[w],
          fills: [{ id: 'fill-base', type: 'solid', color: SCRUB_COLORS[w], opacity: 1, visible: true }],
        },
      },
      `inspector:${targetNode.id}`,
      'Edit layer properties',
    );
  }
  client.commitEdit();
  client.undo();

  const memBefore = process.memoryUsage().heapUsed;
  const cpuBefore = process.cpuUsage();

  const editSamples: number[] = [];
  const canvasSamples: number[] = [];
  const layersSamples: number[] = [];
  const gpuSamples: number[] = [];
  const gpuScratch = new Float32Array(Math.max(256, layerCount) * 16);

  // Simulate 40 rapid coalesced color picker input events (exact InspectorAppearanceSection payload)
  for (let t = 0; t < scrubTicks; t += 1) {
    const nextColor = SCRUB_COLORS[t % SCRUB_COLORS.length];
    const snapBefore = store.getSnapshot();
    const curDoc = getActiveDocument(snapBefore.editorState.project);
    const cur = curDoc.nodes.find((n) => n.id === targetNode.id) as RectNode;
    const nextNode: RectNode = {
      ...cur,
      style: {
        ...cur.style,
        fill: nextColor,
        fills: [{ id: 'fill-base', type: 'solid', color: nextColor, opacity: 1, visible: true }],
      },
    };

    const t0 = performance.now();
    const res = client.editNode(nextNode, `inspector:${targetNode.id}`, 'Edit layer properties');
    const t1 = performance.now();
    if (res.status !== 'applied') {
      throw new Error(`editNode failed at tick ${t}: ${res.code} ${res.message}`);
    }
    editSamples.push(t1 - t0);

    const updatedProject = store.getSnapshot().editorState.project;
    const updatedDoc = getActiveDocument(updatedProject);

    // Measure Canvas derived pipeline (exact work currently in Canvas.tsx lines 517-566)
    const c0 = performance.now();
    const layoutNodes = computeAutoLayoutNodes(updatedDoc.nodes, {
      breakpoint: 'desktop',
      tokens: updatedProject.designTokens,
      canvasWidth: updatedDoc.width,
    });
    const staticCanvasNodes = layoutNodes.filter((n) => n.onCanvas !== false);
    const byId = new Map(staticCanvasNodes.map((n) => [n.id, n]));
    const layerStates = getEffectiveLayerStates(staticCanvasNodes);
    const clipMaskMap = buildLayerClipMaskMap(staticCanvasNodes, byId);
    const frameClipMap = buildFrameClipAncestorMap(staticCanvasNodes, byId);
    const renderNodes = getLayerRenderOrder(staticCanvasNodes).filter((node) => {
      if (node.type === 'group' || !layerStates.get(node.id)?.visible) return false;
      const maskIds = clipMaskMap.get(node.id) ?? [];
      return maskIds.every((baseId) => layerStates.get(baseId)?.visible);
    });
    buildSpatialIndexForNodes(renderNodes);
    const c1 = performance.now();
    canvasSamples.push(c1 - c0);

    // Measure LayersPanel derivation (exact work currently in useLayerPanelController.ts lines 92-104)
    const l0 = performance.now();
    getLayerPanelRows(updatedDoc.nodes, []);
    getEffectiveLayerStates(updatedDoc.nodes);
    const l1 = performance.now();
    layersSamples.push(l1 - l0);

    // Measure GPU scene packer + tile signature (active at >= 250 nodes)
    const g0 = performance.now();
    const vp = { x: 0, y: 0, width: updatedDoc.width, height: updatedDoc.height };
    const packed = packSceneToGpuBatches(renderNodes, {
      viewportRect: vp,
      clipMaskMap,
      frameClipMap,
      scratchBuffer: gpuScratch,
    });
    const tiles = computeVisibleTileGrid(vp, updatedDoc.width, updatedDoc.height, 512);
    if (tiles.length > 0 && packed.richNodes.length > 0) {
      for (const tile of tiles) {
        computeTileSignature(packed.richNodes, tile, 1);
      }
    }
    const g1 = performance.now();
    gpuSamples.push(g1 - g0);
  }

  const commit0 = performance.now();
  client.commitEdit();
  const commitEditMs = Number((performance.now() - commit0).toFixed(3));

  const latestProject = store.getSnapshot().editorState.project;
  const as0 = performance.now();
  requireValidProject(sanitizeProjectNetworkSecrets(latestProject));
  const autosaveValidateMs = Number((performance.now() - as0).toFixed(3));

  const ast0 = performance.now();
  const latestPage = getActivePage(latestProject);
  createDocumentAstView(latestPage.document, {
    projectId: latestProject.metadata.id,
    owner: { kind: 'page', id: latestPage.id },
    documentId: latestPage.document.id,
  });
  const astViewBuildMs = Number((performance.now() - ast0).toFixed(3));

  const undo0 = performance.now();
  const undoRes = client.undo();
  const undoMs = Number((performance.now() - undo0).toFixed(3));
  if (undoRes.status !== 'applied') throw new Error(`Undo failed: ${undoRes.code}`);

  const redo0 = performance.now();
  const redoRes = client.redo();
  const redoMs = Number((performance.now() - redo0).toFixed(3));
  if (redoRes.status !== 'applied') throw new Error(`Redo failed: ${redoRes.code}`);

  const cpuDiff = process.cpuUsage(cpuBefore);
  const memAfter = process.memoryUsage().heapUsed;

  return {
    layerCount,
    scrubTicks,
    editNodeCommand: stats(editSamples),
    commitEditMs,
    undoMs,
    redoMs,
    canvasScenePipeline: stats(canvasSamples),
    layersPanelDerivation: stats(layersSamples),
    gpuPackAndTileSig: stats(gpuSamples),
    autosaveValidateMs,
    astViewBuildMs,
    cpuTotalMs: Number(((cpuDiff.user + cpuDiff.system) / 1000).toFixed(2)),
    heapDeltaKb: Number(((memAfter - memBefore) / 1024).toFixed(1)),
  };
}
