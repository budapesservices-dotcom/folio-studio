import { describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';
import type { PathNode, RigDefinition } from '../src/core/document/types';
import { PathSkinWeightsEditor } from '../src/app/workspace/PathSkinWeightsEditor';
import { bindPathPointsToRig } from '../src/engines/rig/pathSkinAuthoring';

vi.mock('preact/hooks', () => ({
  useState: (initial: unknown) => [
    typeof initial === 'function' ? (initial as () => unknown)() : initial,
    vi.fn(),
  ],
  useEffect: vi.fn(),
  useMemo: (factory: () => unknown) => factory(),
}));

function makePath(): PathNode {
  return {
    id: 'path-hero',
    type: 'path',
    name: 'Hero Silhouette',
    x: 0,
    y: 0,
    width: 120,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'anchor-head', x: 60, y: 0, pointType: 'smooth' },
      { id: 'anchor-shoulder', x: 100, y: 32, pointType: 'smooth' },
    ],
    closed: true,
    style: { fill: '#ffffff', stroke: '#111111', strokeWidth: 1 },
  };
}

function makeRig(): RigDefinition {
  return {
    id: 'rig-hero',
    name: 'Hero Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-root',
    rootAnchor: { x: 60, y: 0 },
    bones: [
      {
        id: 'bone-root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
        joint: { type: 'hinge' },
        capabilities: {},
      },
      {
        id: 'bone-arm',
        name: 'Arm',
        parentBoneId: 'bone-root',
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
        joint: { type: 'hinge' },
        capabilities: {},
      },
    ],
    bindings: [],
  };
}

function addInitialBinding(rig: RigDefinition, path: PathNode): RigDefinition {
  const result = bindPathPointsToRig(rig, path, [
    { pointId: 'anchor-head', influences: [{ boneId: 'bone-root', weight: 1 }] },
  ], { bindingId: 'skin-hero', now: '2026-12-15T00:00:00.000Z' });
  if (!result.ok) throw new Error(result.reason ?? 'Failed to create fixture path skin binding.');
  return result.rig;
}

function findByTestId(node: unknown, testId: string): VNode<Record<string, unknown>> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findByTestId(child, testId);
      if (found) return found;
    }
    return null;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if (vnode.props?.['data-testid'] === testId) return vnode;
  return findByTestId(vnode.props?.children, testId);
}

function click(node: unknown, testId: string): void {
  const vnode = findByTestId(node, testId);
  expect(vnode).not.toBeNull();
  const handler = vnode?.props?.onClick;
  expect(typeof handler).toBe('function');
  (handler as () => void)();
}

describe('Path Skin Weights Editor', () => {
  it('binds every PathNode anchor to the currently selected bone with normalized full weight', () => {
    const path = makePath();
    const rig = makeRig();
    const onUpdateWeights = vi.fn();
    const tree = PathSkinWeightsEditor({
      rig,
      pathNodes: [path],
      selectedNodeId: path.id,
      activeBoneId: 'bone-arm',
      onUpdateWeights,
      onUnbindPath: vi.fn(),
    });

    click(tree, 'bone-path-skin-bind-all');

    expect(onUpdateWeights).toHaveBeenCalledTimes(1);
    expect(onUpdateWeights).toHaveBeenCalledWith(path.id, [
      { pointId: 'anchor-head', influences: [{ boneId: 'bone-arm', weight: 1 }] },
      { pointId: 'anchor-shoulder', influences: [{ boneId: 'bone-arm', weight: 1 }] },
    ]);
  });

  it('adds an unused bone influence and divides the anchor weight without changing other points', () => {
    const path = makePath();
    const rig = addInitialBinding(makeRig(), path);
    const onUpdateWeights = vi.fn();
    const tree = PathSkinWeightsEditor({
      rig,
      pathNodes: [path],
      selectedNodeId: path.id,
      activeBoneId: 'bone-arm',
      onUpdateWeights,
      onUnbindPath: vi.fn(),
    });

    click(tree, 'bone-path-skin-add-anchor-head');

    expect(onUpdateWeights).toHaveBeenCalledTimes(1);
    expect(onUpdateWeights).toHaveBeenCalledWith(path.id, [
      {
        pointId: 'anchor-head',
        influences: [
          { boneId: 'bone-root', weight: 0.5 },
          { boneId: 'bone-arm', weight: 0.5 },
        ],
      },
    ]);
  });

  it('routes unbinding through the owning rig callback', () => {
    const path = makePath();
    const rig = addInitialBinding(makeRig(), path);
    const onUnbindPath = vi.fn();
    const tree = PathSkinWeightsEditor({
      rig,
      pathNodes: [path],
      selectedNodeId: path.id,
      activeBoneId: 'bone-root',
      onUpdateWeights: vi.fn(),
      onUnbindPath,
    });

    click(tree, 'bone-path-skin-unbind');
    expect(onUnbindPath).toHaveBeenCalledWith(path.id);
  });
});
