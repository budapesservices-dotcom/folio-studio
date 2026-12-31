import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import { getActiveDocument } from '../src/core/document/project';
import type { DesignNode, FrameNode, RectNode } from '../src/core/document/types';
import { extractToolOperationsFromTransition } from '../src/core/tools/operationContract';
import { evaluateToolOperationBatch } from '../src/engines/canvas/geometryEngine';
import {
  buildNudgeCoalesceKey,
  createNudgeCoalescer,
  selectTool,
} from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolKeyInput, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function makeContext(
  canvasNodes: DesignNode[],
  selectedNodeIds: string[],
  session: CanvasToolContext['session'] = null,
): CanvasToolContext {
  const project = createInitialProject();
  const doc = { ...getActiveDocument(project), nodes: canvasNodes };
  const selectedSet = new Set(selectedNodeIds);
  const selectedNodes = canvasNodes.filter((n) => selectedSet.has(n.id));
  const otherNodes = canvasNodes.filter((n) => !selectedSet.has(n.id));
  const nodeById = new Map(canvasNodes.map((n) => [n.id, n]));
  const first = selectedNodes[0];
  return {
    document: doc,
    canvasNodes,
    selectableNodes: canvasNodes,
    selectedNodeIds,
    selectedNodes,
    otherNodes,
    selectionBounds: first ? { x: first.x, y: first.y, width: first.width, height: first.height } : null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1440,
    session,
    staticNodeById: nodeById,
    layerStates: getEffectiveLayerStates(canvasNodes),
    designTokens: project.designTokens,
  };
}

function makeKeyEvent(
  key: string,
  overrides: Partial<CanvasToolKeyInput> = {},
): CanvasToolKeyInput {
  return {
    key,
    code: key,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

function makePointerEvent(
  point: { x: number; y: number },
  overrides: Partial<CanvasToolPointerInput> = {},
): CanvasToolPointerInput {
  return {
    pointerId: 1,
    button: 0,
    point,
    clientX: point.x,
    clientY: point.y,
    viewportAnchor: point,
    targetNodeId: null,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    resizeHandle: null,
    ...overrides,
  };
}

describe('P0.5 Nudge Coalescer -> History/Undo & Locked Descendant Guard', () => {
  it('coalesces rapid production arrow nudges into 1 undo/history transaction with exact final position', () => {
    const baseNode: RectNode = {
      ...createRectNode(),
      id: 'nudge-hist-1',
      x: 100,
      y: 200,
      width: 80,
      height: 60,
    };

    const project = createInitialProject();
    let committedNodes: DesignNode[] = [baseNode];
    let liveNodes: DesignNode[] = [baseNode];
    const historyStack: DesignNode[][] = [];

    const coalescer = createNudgeCoalescer({
      windowMs: 350,
      onCommit: (batch) => {
        const ops = extractToolOperationsFromTransition('select', 'main', {
          commitNodes: [...batch.committedNodes],
        });
        const evaluated = evaluateToolOperationBatch(ops, {
          document: { ...getActiveDocument(project), nodes: committedNodes },
          selectedNodeIds: [baseNode.id],
          effectiveLayerStates: getEffectiveLayerStates(committedNodes),
        });
        expect(evaluated.aborted).toBe(false);
        expect(evaluated.ready.length).toBeGreaterThan(0);
        committedNodes = [...batch.committedNodes];
        historyStack.push([...batch.committedNodes]);
      },
    });

    const pressNudge = (key: string, shiftKey: boolean, timestamp: number) => {
      const ctx = makeContext(liveNodes, [baseNode.id]);
      const transition = selectTool.onKeyDown!(makeKeyEvent(key, { shiftKey }), ctx);
      expect(transition.commitNodes?.length).toBe(1);
      const step = shiftKey ? 10 : 1;
      const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
      const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
      const coalesceKey = buildNudgeCoalesceKey(
        transition.commitNodes!.map((n) => n.id),
        key,
        shiftKey,
      );
      liveNodes = transition.commitNodes!;
      coalescer.push({ key: coalesceKey, dx, dy, nodes: transition.commitNodes!, timestamp });
    };

    // 4 rapid ArrowRight nudges within 350ms window
    pressNudge('ArrowRight', false, 1000);
    pressNudge('ArrowRight', false, 1050);
    pressNudge('ArrowRight', false, 1100);
    pressNudge('ArrowRight', false, 1150);

    expect(historyStack).toHaveLength(0);
    coalescer.flush();

    expect(historyStack).toHaveLength(1);
    expect(historyStack[0][0]).toMatchObject({ id: baseNode.id, x: 104, y: 200 });
  });

  it('splits undo/history groups when direction or Shift modifier changes', () => {
    const baseNode: RectNode = {
      ...createRectNode(),
      id: 'nudge-hist-2',
      x: 50,
      y: 50,
      width: 80,
      height: 60,
    };

    let liveNodes: DesignNode[] = [baseNode];
    const historyStack: Array<{ key: string; x: number; y: number; count: number }> = [];

    const coalescer = createNudgeCoalescer({
      windowMs: 350,
      onCommit: (batch) => {
        const n = batch.committedNodes[0];
        historyStack.push({ key: batch.key, x: n.x, y: n.y, count: batch.count });
      },
    });

    const pressNudge = (key: string, shiftKey: boolean, timestamp: number) => {
      const ctx = makeContext(liveNodes, [baseNode.id]);
      const transition = selectTool.onKeyDown!(makeKeyEvent(key, { shiftKey }), ctx);
      const step = shiftKey ? 10 : 1;
      const dx = key === 'ArrowLeft' ? -step : key === 'ArrowRight' ? step : 0;
      const dy = key === 'ArrowUp' ? -step : key === 'ArrowDown' ? step : 0;
      const coalesceKey = buildNudgeCoalesceKey(
        transition.commitNodes!.map((n) => n.id),
        key,
        shiftKey,
      );
      liveNodes = transition.commitNodes!;
      coalescer.push({ key: coalesceKey, dx, dy, nodes: transition.commitNodes!, timestamp });
    };

    pressNudge('ArrowRight', false, 1000);
    pressNudge('ArrowRight', false, 1040);
    // Switch to Shift+ArrowRight -> flushes first group
    pressNudge('ArrowRight', true, 1080);
    // Switch direction to ArrowDown -> flushes second group
    pressNudge('ArrowDown', false, 1120);
    coalescer.flush();

    expect(historyStack).toHaveLength(3);
    expect(historyStack[0]).toMatchObject({ x: 52, y: 50, count: 2 });
    expect(historyStack[1]).toMatchObject({ x: 62, y: 50, count: 1 });
    expect(historyStack[2]).toMatchObject({ x: 62, y: 51, count: 1 });
  });

  it('keeps locked descendant coordinates and dimensions untouched through parent reflow preview and pointer-up commit', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'reflow-parent',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'start',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const lockedChild: RectNode = {
      ...createRectNode(),
      id: 'locked-child',
      parentId: parent.id,
      x: 15,
      y: 25,
      width: 80,
      height: 50,
      locked: true,
      layoutChild: { widthMode: 'fill', heightMode: 'fixed' },
    };
    const unlockedChild: RectNode = {
      ...createRectNode(),
      id: 'unlocked-child',
      parentId: parent.id,
      x: 95,
      y: 0,
      width: 100,
      height: 50,
      locked: false,
      layoutChild: { widthMode: 'fill', heightMode: 'fixed' },
    };

    const nodes: DesignNode[] = [parent, lockedChild, unlockedChild];
    const startPoint = { x: 300, y: 200 };
    const downCtx = makeContext(nodes, [parent.id], null);
    const downRes = selectTool.onPointerDown!(
      makePointerEvent(startPoint, { resizeHandle: 'e' }),
      downCtx,
    );
    expect(downRes.session).toBeTruthy();

    const moveCtx = makeContext(nodes, [parent.id], downRes.session!);
    const moveRes = selectTool.onPointerMove!(
      makePointerEvent({ x: 420, y: 200 }, { resizeHandle: 'e' }),
      moveCtx,
    );
    const lockedPreview = moveRes.previewNodes?.find((n) => n.id === lockedChild.id);
    if (lockedPreview) {
      expect(lockedPreview).toMatchObject({ x: 15, y: 25, width: 80, height: 50 });
    }

    const upCtx = makeContext(nodes, [parent.id], moveRes.session ?? downRes.session!);
    const upRes = selectTool.onPointerUp!(
      makePointerEvent({ x: 420, y: 200 }, { resizeHandle: 'e' }),
      upCtx,
    );
    const committedLocked = upRes.commitNodes?.find((n) => n.id === lockedChild.id);
    if (committedLocked) {
      expect(committedLocked).toMatchObject({ x: 15, y: 25, width: 80, height: 50 });
    }
    const committedParent = upRes.commitNodes?.find((n) => n.id === parent.id);
    expect(committedParent?.width).toBeCloseTo(420, 1);
  });
});
