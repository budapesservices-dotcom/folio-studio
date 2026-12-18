import { describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';
import type { RigBone, RigDefinition } from '../src/core/document/types';
import { BoneInspectorSection, type BoneInspectorSectionProps } from '../src/app/workspace/BoneInspectorSection';

function collectVNodes(node: unknown, out: VNode<Record<string, unknown>>[] = []): VNode<Record<string, unknown>>[] {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const child of node) collectVNodes(child, out);
    return out;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if (typeof vnode.type === 'string' || typeof vnode.type === 'function') out.push(vnode);
  collectVNodes(vnode.props?.children, out);
  return out;
}

function makeRig(): RigDefinition {
  const root: RigBone = {
    id: 'root',
    name: 'Root',
    parentBoneId: null,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 50 },
    joint: { type: 'fixed' },
    capabilities: {},
  };
  const hair: RigBone = {
    id: 'hair',
    name: 'Hair',
    parentBoneId: 'root',
    attachRatio: 1,
    restPose: { x: 0, y: 0, rotationDeg: 0, length: 30 },
    joint: { type: 'hinge', limits: { minRotationDeg: -90, maxRotationDeg: 90 } },
    capabilities: {},
  };
  return {
    id: 'rig',
    name: 'Character',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [root, hair],
    bindings: [],
  };
}

type BoneUpdateCall = Parameters<BoneInspectorSectionProps['onUpdateBone']>;
function makeProps(rig: RigDefinition, updateCalls: BoneUpdateCall[]): BoneInspectorSectionProps {
  const onUpdateBone: BoneInspectorSectionProps['onUpdateBone'] = (patch, description, coalesceKey) => {
    updateCalls.push([patch, description, coalesceKey]);
  };
  return {
    rig,
    bone: rig.bones[1],
    canvasNodes: [],
    selectedNodeIds: [],
    activePose: undefined,
    rigHasLivePose: false,
    onUpdateBone,
    onReparentBone: vi.fn(),
    onUpdateRootAnchor: vi.fn(),
    onUpdateLivePose: vi.fn(),
    onResetBonePose: vi.fn(),
    onResetRigPose: vi.fn(),
    onBindNode: vi.fn(),
    onRebindNode: vi.fn(),
    onUnbindNode: vi.fn(),
  };
}

describe('Bone Inspector — elastic spring controls', () => {
  it('can enable per-bone springs and edits persist sanitized tuning in capability patches', () => {
    const initialRig = makeRig();
    const updateCalls: BoneUpdateCall[] = [];
    const initialTree = BoneInspectorSection(makeProps(initialRig, updateCalls));
    const springToggle = collectVNodes(initialTree).find(
      (vnode) => vnode.props['data-testid'] === 'bone-elastic-spring-toggle',
    );
    expect(springToggle).toBeDefined();
    expect((springToggle!.props.checked)).toBe(false);
    (springToggle!.props.onChange as (event: unknown) => void)({
      currentTarget: { checked: true },
    });

    expect(updateCalls).toHaveLength(1);
    const enablePatch = updateCalls[0][0] as {
      capabilities: RigBone['capabilities'];
    };
    expect(enablePatch.capabilities.elasticSpring).toBe(true);

    const enabledRig: RigDefinition = {
      ...initialRig,
      bones: initialRig.bones.map((bone) => bone.id === 'hair'
        ? { ...bone, capabilities: enablePatch.capabilities }
        : bone),
    };
    const tuningCalls: BoneUpdateCall[] = [];
    const enabledTree = BoneInspectorSection(makeProps(enabledRig, tuningCalls));
    const controls = collectVNodes(enabledTree);
    const stiffnessInput = controls.find((vnode) => vnode.props['ariaLabel'] === 'Spring stiffness');
    expect(stiffnessInput).toBeDefined();
    expect(stiffnessInput!.props.value).toBe(170);
    (stiffnessInput!.props.onValueChange as (value: number | null) => void)(320);

    const tuningPatch = tuningCalls[0][0] as {
      capabilities: RigBone['capabilities'];
    };
    expect(tuningPatch.capabilities.elasticSpring).toBe(true);
    expect(tuningPatch.capabilities.elasticSpringSettings).toEqual({ stiffness: 320 });
  });
});
