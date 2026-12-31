import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates, type EffectiveLayerState } from '../src/core/document/layers';
import { getActiveDocument } from '../src/core/document/project';
import type { DesignNode, FrameNode, RectNode } from '../src/core/document/types';
import {
  buildNudgeCoalesceKey,
  createNudgeCoalescer,
  isNodeEffectivelyLocked,
  selectTool,
  type NudgeCoalesceBatch,
} from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolKeyInput, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function makeContext(
  canvasNodes: DesignNode[],
  selectedNodeIds: string[],
  layerStates?: ReadonlyMap<string, EffectiveLayerState>,
): CanvasToolContext {
  const project = createInitialProject();
  const selectedSet = new Set(selectedNodeIds);
  const selectedNodes = canvasNodes.filter((n) => selectedSet.has(n.id));
  const otherNodes = canvasNodes.filter((n) => !selectedSet.has(n.id));
  const nodeById = new Map(canvasNodes.map((n) => [n.id, n]));
  const first = selectedNodes[0];
  return {
    document: getActiveDocument(project),
    canvasNodes,
    selectableNodes: canvasNodes,
    selectedNodeIds,
    selectedNodes,
    otherNodes,
    selectionBounds: first ? { x: first.x, y: first.y, width: first.width, height: first.height } : null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1440,
    session: null,
    staticNodeById: nodeById,
    layerStates,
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

describe('P0.5 Effective Locked & Nudge Coalescing', () => {
  it('(a) detects child with locked: false under locked ancestor as effectively locked and blocks nudge & resize', () => {
    const lockedParent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'locked-parent',
      x: 0,
      y: 0,
      width: 300,
      height: 300,
      locked: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'unlocked-child',
      parentId: lockedParent.id,
      x: 20,
      y: 20,
      width: 100,
      height: 80,
      locked: false,
    };
    const nodes: DesignNode[] = [lockedParent, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    expect(isNodeEffectivelyLocked(child, nodeById)).toBe(true);

    // Arrow nudge must not commit any movement
    const ctx = makeContext(nodes, [child.id]);
    const nudgeRes = selectTool.onKeyDown?.(makeKeyEvent('ArrowRight'), ctx);
    expect(nudgeRes?.commitNodes).toBeUndefined();

    // Resize handle pointer down must not start a resize session
    const resizeDown = selectTool.onPointerDown?.(
      makePointerEvent({ x: 120, y: 100 }, { resizeHandle: 'se' }),
      ctx,
    );
    expect(resizeDown?.session).toBeUndefined();
  });

  it('(b) respects layerStates lock on node or ancestor', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'state-parent',
      x: 0,
      y: 0,
      width: 300,
      height: 300,
      locked: false,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'state-child',
      parentId: parent.id,
      x: 40,
      y: 40,
      width: 80,
      height: 60,
      locked: false,
    };
    const nodes: DesignNode[] = [parent, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Simulate layerStates marking parent as locked even if node.locked is false
    const layerStates = new Map<string, EffectiveLayerState>(getEffectiveLayerStates(nodes));
    layerStates.set(parent.id, { visible: true, locked: true });

    expect(isNodeEffectivelyLocked(child, nodeById, layerStates)).toBe(true);

    const ctx = makeContext(nodes, [child.id], layerStates);
    const nudgeRes = selectTool.onKeyDown?.(makeKeyEvent('ArrowDown', { shiftKey: true }), ctx);
    expect(nudgeRes?.commitNodes).toBeUndefined();
  });

  it('(c) coalesces rapid arrow nudges within window into one history batch with exact accumulated delta', () => {
    const commits: NudgeCoalesceBatch[] = [];
    const coalescer = createNudgeCoalescer({
      windowMs: 300,
      onCommit: (batch) => commits.push(batch),
    });

    const node: RectNode = {
      ...createRectNode(),
      id: 'nudge-target',
      x: 100,
      y: 100,
      width: 80,
      height: 80,
    };

    const key = buildNudgeCoalesceKey([node.id], 'ArrowRight', false);
    coalescer.push({ key, dx: 1, dy: 0, nodes: [{ ...node, x: 101 }], timestamp: 1000 });
    coalescer.push({ key, dx: 1, dy: 0, nodes: [{ ...node, x: 102 }], timestamp: 1050 });
    coalescer.push({ key, dx: 1, dy: 0, nodes: [{ ...node, x: 103 }], timestamp: 1120 });

    // Still coalescing inside window — no history commits emitted yet
    expect(commits).toHaveLength(0);
    expect(coalescer.hasPending()).toBe(true);

    coalescer.flush();
    expect(commits).toHaveLength(1);
    expect(commits[0].count).toBe(3);
    expect(commits[0].dx).toBe(3);
    expect(commits[0].dy).toBe(0);
    expect(commits[0].committedNodes[0].x).toBe(103);
  });

  it('(d) splits history batches on direction change, Shift modifier change, or explicit flush', () => {
    const commits: NudgeCoalesceBatch[] = [];
    const coalescer = createNudgeCoalescer({
      windowMs: 300,
      onCommit: (batch) => commits.push(batch),
    });

    const node: RectNode = {
      ...createRectNode(),
      id: 'nudge-split',
      x: 100,
      y: 100,
      width: 80,
      height: 80,
    };

    const rightKey = buildNudgeCoalesceKey([node.id], 'ArrowRight', false);
    const rightShiftKey = buildNudgeCoalesceKey([node.id], 'ArrowRight', true);
    const downKey = buildNudgeCoalesceKey([node.id], 'ArrowDown', false);

    coalescer.push({ key: rightKey, dx: 1, dy: 0, nodes: [{ ...node, x: 101 }], timestamp: 1000 });
    // Modifier changes (Shift pressed) -> flushes first batch
    coalescer.push({ key: rightShiftKey, dx: 10, dy: 0, nodes: [{ ...node, x: 111 }], timestamp: 1050 });
    expect(commits).toHaveLength(1);
    expect(commits[0].dx).toBe(1);

    // Direction changes (ArrowDown) -> flushes second batch
    coalescer.push({ key: downKey, dx: 0, dy: 1, nodes: [{ ...node, x: 111, y: 101 }], timestamp: 1100 });
    expect(commits).toHaveLength(2);
    expect(commits[1].dx).toBe(10);

    // Explicit flush -> commits third batch
    coalescer.flush();
    expect(commits).toHaveLength(3);
    expect(commits[2].dy).toBe(1);
    expect(commits[2].committedNodes[0]).toMatchObject({ x: 111, y: 101 });
  });

  it('(e) nudges unlocked node normally with exact 1px and 10px (Shift) deltas', () => {
    const node: RectNode = {
      ...createRectNode(),
      id: 'unlocked-node',
      x: 50,
      y: 60,
      width: 100,
      height: 80,
      locked: false,
    };
    const nodes: DesignNode[] = [node];
    const ctx = makeContext(nodes, [node.id]);

    const res1 = selectTool.onKeyDown?.(makeKeyEvent('ArrowRight'), ctx);
    expect(res1?.commitNodes).toHaveLength(1);
    expect(res1?.commitNodes?.[0]).toMatchObject({ id: node.id, x: 51, y: 60 });

    const res10 = selectTool.onKeyDown?.(makeKeyEvent('ArrowDown', { shiftKey: true }), ctx);
    expect(res10?.commitNodes).toHaveLength(1);
    expect(res10?.commitNodes?.[0]).toMatchObject({ id: node.id, x: 50, y: 70 });
  });
});
