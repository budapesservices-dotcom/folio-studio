import { describe, expect, it } from 'vitest';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { createDocumentAstView } from '../src/core/document/ast';
import { createEmptyDocument, createInitialProject } from '../src/core/document/factory';
import { getActiveDocument } from '../src/core/document/project';
import { parseProjectJsonSafe, serializeProjectToFlopJson } from '../src/core/persistence/projectFile';
import type { DesignNode, FolioProject, FrameNode, RectNode, TextNode } from '../src/core/document/types';
import { freezeImmutableGraph, validateProject, validateProjectIncremental } from '../src/core/document/validation';
import { createPolygonPathPoints } from '../src/core/document/vector';
import { computeAutoLayoutNodes } from '../src/engines/layout/autoLayout';
import {
  findVisualStyleOnlyChangedIndices,
  isVisualStyleOnlyNodeChange,
  nodeHasStyleDefs,
} from '../src/engines/canvas/sceneDiff';
import {
  applyProjectDelta,
  computeProjectDelta,
  mergeCoalescedProjectDelta,
} from '../src/engines/history/deltaHistory';

function buildMultiLayerProject(layerCount: number): { project: FolioProject; targetId: string } {
  const project = createInitialProject(`Perf Regression ${layerCount}`);
  const nodes: DesignNode[] = [];

  for (let i = 0; i < layerCount - 1; i += 1) {
    if (i % 10 === 0) {
      const frame: FrameNode = {
        id: `frame-${i}`,
        type: 'frame',
        name: `Frame ${i}`,
        x: (i % 10) * 160,
        y: Math.floor(i / 10) * 120,
        width: 140,
        height: 100,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        clipContent: true,
        style: { fill: '#1e293b', stroke: '#334155', strokeWidth: 1, radius: 8 },
      };
      nodes.push(frame);
    } else if (i % 5 === 0) {
      const text: TextNode = {
        id: `text-${i}`,
        type: 'text',
        name: `Label ${i}`,
        x: (i % 10) * 160 + 8,
        y: Math.floor(i / 10) * 120 + 8,
        width: 120,
        height: 24,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        text: `Item ${i}`,
        style: {
          fill: '#e2e8f0',
          fontSize: 14,
          fontFamily: 'Inter, system-ui, sans-serif',
          fontWeight: 600,
          letterSpacing: 0,
          lineHeight: 1.4,
        },
      };
      nodes.push(text);
    } else {
      const rect: RectNode = {
        id: `rect-${i}`,
        type: 'rect',
        name: `Card ${i}`,
        x: (i % 10) * 160,
        y: Math.floor(i / 10) * 120,
        width: 120,
        height: 80,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        style: { fill: '#334155', stroke: '#475569', strokeWidth: 1, radius: 6 },
      };
      nodes.push(rect);
    }
  }

  const targetId = 'target-color-rect';
  const target: RectNode = {
    id: targetId,
    type: 'rect',
    name: 'Target Rect',
    x: 240,
    y: 180,
    width: 180,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#3b82f6',
      fills: [{ id: 'fill-base', type: 'solid', color: '#3b82f6', opacity: 1, visible: true }],
      stroke: '#1d4ed8',
      strokeWidth: 2,
      radius: 12,
    },
  };
  nodes.push(target);

  const page = project.pages[0];
  page.document = {
    ...page.document,
    nodes,
  };

  return { project, targetId };
}

describe('Color edit performance & regression invariants', () => {
  it('coalesces 40 rapid color edits into a single undo/redo step with exact original & final colors', () => {
    const { project, targetId } = buildMultiLayerProject(120);
    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const palette = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#8b5cf6', '#ec4899', '#14b8a6'];

    for (let i = 0; i < 40; i += 1) {
      const nextColor = palette[i % palette.length];
      const curDoc = getActiveDocument(store.getSnapshot().editorState.project);
      const curNode = curDoc.nodes.find((n) => n.id === targetId) as RectNode;
      const result = client.editNode(
        {
          ...curNode,
          style: {
            ...curNode.style,
            fill: nextColor,
            fills: [{ id: 'fill-base', type: 'solid', color: nextColor, opacity: 1, visible: true }],
          },
        },
        `inspector:${targetId}`,
        'Edit layer properties',
      );
      expect(result.status).toBe('applied');
    }

    client.commitEdit();

    const afterCommit = store.getSnapshot().editorState;
    expect(afterCommit.past.length).toBe(1);
    const finalNode = getActiveDocument(afterCommit.project).nodes.find((n) => n.id === targetId) as RectNode;
    const expectedFinalColor = palette[39 % palette.length];
    expect(finalNode.style.fill).toBe(expectedFinalColor);

    // 1 Undo restores original #3b82f6
    const undoRes = client.undo();
    expect(undoRes.status).toBe('applied');
    const undoneNode = getActiveDocument(store.getSnapshot().editorState.project).nodes.find(
      (n) => n.id === targetId,
    ) as RectNode;
    expect(undoneNode.style.fill).toBe('#3b82f6');
    expect(undoneNode.style.fills?.[0]?.type === 'solid' && undoneNode.style.fills[0].color).toBe('#3b82f6');

    // 1 Redo restores final color
    const redoRes = client.redo();
    expect(redoRes.status).toBe('applied');
    const redoneNode = getActiveDocument(store.getSnapshot().editorState.project).nodes.find(
      (n) => n.id === targetId,
    ) as RectNode;
    expect(redoneNode.style.fill).toBe(expectedFinalColor);

    // .flop serialization & parse round-trip preserves everything cleanly
    const serialized = serializeProjectToFlopJson(store.getSnapshot().editorState.project);
    const parsedRaw = parseProjectJsonSafe(serialized);
    const validated = validateProject(parsedRaw);
    expect(validated.ok).toBe(true);
    if (validated.ok && validated.project) {
      const parsedNode = getActiveDocument(validated.project).nodes.find((n) => n.id === targetId) as RectNode;
      expect(parsedNode.style.fill).toBe(expectedFinalColor);
      expect(getActiveDocument(validated.project).nodes.length).toBe(120);
    }
  });

  it('merges coalesced project deltas accurately across rapid style updates', () => {
    const { project, targetId } = buildMultiLayerProject(60);
    const page = project.pages[0];
    const baseNodes = page.document.nodes;
    const targetIdx = baseNodes.findIndex((n) => n.id === targetId);
    const original = baseNodes[targetIdx] as RectNode;

    const midNode: RectNode = { ...original, style: { ...original.style, fill: '#111111' } };
    const endNode: RectNode = { ...original, style: { ...original.style, fill: '#222222' } };

    const midNodes = baseNodes.slice();
    midNodes[targetIdx] = midNode;
    const endNodes = baseNodes.slice();
    endNodes[targetIdx] = endNode;

    const midProject: FolioProject = {
      ...project,
      pages: [{ ...page, document: { ...page.document, nodes: midNodes } }, ...project.pages.slice(1)],
    };
    const endProject: FolioProject = {
      ...project,
      pages: [{ ...page, document: { ...page.document, nodes: endNodes } }, ...project.pages.slice(1)],
    };

    const delta1 = computeProjectDelta(project, midProject, { label: 'Edit color', coalesceKey: `inspector:${targetId}` });
    const merged = mergeCoalescedProjectDelta(delta1, midProject, endProject, {
      label: 'Edit color',
      coalesceKey: `inspector:${targetId}`,
    });

    const appliedForward = applyProjectDelta(project, merged, 'forward');
    expect((getActiveDocument(appliedForward).nodes[targetIdx] as RectNode).style.fill).toBe('#222222');

    const appliedBackward = applyProjectDelta(endProject, merged, 'backward');
    expect((getActiveDocument(appliedBackward).nodes[targetIdx] as RectNode).style.fill).toBe('#3b82f6');
  });

  it('detects visual-style-only changes accurately and rejects geometric/structural/clipping changes', () => {
    const { project, targetId } = buildMultiLayerProject(50);
    const baseNodes = project.pages[0].document.nodes;
    const idx = baseNodes.findIndex((n) => n.id === targetId);
    const target = baseNodes[idx] as RectNode;

    // 1. Fill change => visual-style-only
    const fillNodes = baseNodes.slice();
    fillNodes[idx] = { ...target, style: { ...target.style, fill: '#ff00ff' } };
    expect(findVisualStyleOnlyChangedIndices(baseNodes, fillNodes)).toEqual([idx]);

    // 2. Geometry change (x) => NOT visual-style-only
    const movedNodes = baseNodes.slice();
    movedNodes[idx] = { ...target, x: target.x + 10 };
    expect(findVisualStyleOnlyChangedIndices(baseNodes, movedNodes)).toBeNull();

    // 3. Visibility change => NOT visual-style-only
    const hiddenNodes = baseNodes.slice();
    hiddenNodes[idx] = { ...target, visible: false };
    expect(findVisualStyleOnlyChangedIndices(baseNodes, hiddenNodes)).toBeNull();

    // 4. Mask base change => NOT visual-style-only
    const maskedNodes = baseNodes.slice();
    maskedNodes[idx] = { ...target, clipMaskBaseId: 'frame-0' };
    expect(findVisualStyleOnlyChangedIndices(baseNodes, maskedNodes)).toBeNull();

    // 5. Text fontSize change => NOT visual-style-only, text fill change => visual-style-only
    const textIdx = baseNodes.findIndex((n) => n.type === 'text');
    const textNode = baseNodes[textIdx] as TextNode;
    expect(
      isVisualStyleOnlyNodeChange(textNode, { ...textNode, style: { ...textNode.style, fill: '#ffffff' } }),
    ).toBe(true);
    expect(
      isVisualStyleOnlyNodeChange(textNode, { ...textNode, style: { ...textNode.style, fontSize: 28 } }),
    ).toBe(false);

    // 6. nodeHasStyleDefs correctly distinguishes solid fill vs gradient vs SVG filter vs inside-stroke path
    expect(nodeHasStyleDefs(target)).toBe(false);
    expect(
      nodeHasStyleDefs({
        ...target,
        style: {
          ...target.style,
          fills: [
            {
              id: 'g1',
              type: 'linear-gradient',
              angle: 90,
              stops: [
                { offset: 0, color: '#000000' },
                { offset: 1, color: '#ffffff' },
              ],
            },
          ],
        },
      }),
    ).toBe(true);
    expect(
      nodeHasStyleDefs({
        ...target,
        effects: [{ id: 'fx-1', type: 'drop-shadow', visible: true, x: 0, y: 4, blur: 12, color: 'rgba(0,0,0,0.25)' }],
      }),
    ).toBe(true);
    expect(
      nodeHasStyleDefs({
        id: 'p1',
        type: 'path',
        name: 'Star',
        x: 0,
        y: 0,
        width: 80,
        height: 80,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
        points: createPolygonPathPoints(80, 80, 5),
        closed: true,
        style: { fill: '#f59e0b', stroke: '#000000', strokeWidth: 4, strokeAlign: 'inside' },
      }),
    ).toBe(true);
  });

  it('keeps validateProjectIncremental equivalent to validateProject for valid and invalid edits', () => {
    const { project, targetId } = buildMultiLayerProject(100);
    const page = project.pages[0];
    const idx = page.document.nodes.findIndex((n) => n.id === targetId);
    const target = page.document.nodes[idx] as RectNode;

    // Valid single-node color mutation
    const nextNodesValid = page.document.nodes.slice();
    nextNodesValid[idx] = { ...target, style: { ...target.style, fill: '#10b981' } };
    const nextProjectValid: FolioProject = {
      ...project,
      pages: [{ ...page, document: { ...page.document, nodes: nextNodesValid } }, ...project.pages.slice(1)],
    };
    expect(validateProjectIncremental(project, nextProjectValid).ok).toBe(true);
    expect(validateProject(nextProjectValid).ok).toBe(true);

    // Invalid mutation (NaN opacity) must be rejected by BOTH incremental and full validators
    const nextNodesInvalid = page.document.nodes.slice();
    nextNodesInvalid[idx] = { ...target, opacity: Number.NaN };
    const nextProjectInvalid: FolioProject = {
      ...project,
      pages: [{ ...page, document: { ...page.document, nodes: nextNodesInvalid } }, ...project.pages.slice(1)],
    };
    expect(validateProjectIncremental(project, nextProjectInvalid).ok).toBe(false);
    expect(validateProject(nextProjectInvalid).ok).toBe(false);
  });

  it('caches frozen AST views by document reference and preserves exact auto-layout fast path', () => {
    const doc = freezeImmutableGraph(createEmptyDocument('Frozen AST Doc', 1200, 800));
    const viewA = createDocumentAstView(doc, {
      projectId: 'proj-1',
      owner: { kind: 'page', id: 'page-1' },
      documentId: doc.id,
    });
    const viewB = createDocumentAstView(doc, {
      projectId: 'proj-1',
      owner: { kind: 'page', id: 'page-1' },
      documentId: doc.id,
    });
    expect(viewA).toBe(viewB);

    const { project } = buildMultiLayerProject(50);
    const nodes = project.pages[0].document.nodes;
    const layoutNodes = computeAutoLayoutNodes(nodes, { breakpoint: 'desktop' });
    expect(layoutNodes).toBe(nodes);
  });
});
