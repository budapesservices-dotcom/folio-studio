import { describe, expect, it, vi } from 'vitest';
import type { RigDefinition } from '../src/core/document/types';
import { StateMachineFacialPreviewControls } from '../src/app/workspace/StateMachineFacialPreviewControls';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
}

function collectVNodes(node: unknown, output: VNodeLike[] = []): VNodeLike[] {
  if (!node || typeof node !== 'object') return output;
  if (Array.isArray(node)) {
    for (const child of node) collectVNodes(child, output);
    return output;
  }
  const vnode = node as VNodeLike;
  output.push(vnode);
  if (vnode.props && 'children' in vnode.props) collectVNodes(vnode.props.children, output);
  return output;
}

function makeRig(id: string, name: string): RigDefinition {
  return {
    id,
    name,
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
      joint: { type: 'fixed' },
      capabilities: {},
    }],
    bindings: [],
  };
}

describe('State Machine Facial Live Preview Controls', () => {
  it('renders per-rig expression, viseme and continuous facial channel controls', () => {
    const rig = makeRig('face-rig', 'Hero Face');
    const tree = StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: {},
      isLivePlaying: false,
      onChange: vi.fn(),
    });
    const nodes = collectVNodes(tree);
    const panel = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-preview-controls');
    const expression = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-expression-face-rig');
    const viseme = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-viseme-face-rig');
    const jaw = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-channel-jawOpen-face-rig');
    const blink = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-channel-blinkLeft-face-rig');

    expect(panel).toBeDefined();
    expect(expression?.props?.value).toBe('neutral');
    expect(viseme?.props?.value).toBe('silence');
    expect(jaw?.props?.min).toBe(0);
    expect(jaw?.props?.max).toBe(1);
    expect(blink?.props?.['aria-label']).toBe('Left Blink Hero Face');
  });

  it('replaces the selected expression while preserving visemes and manual channels', () => {
    const onChange = vi.fn();
    const rig = makeRig('face-rig', 'Hero Face');
    const current = { visemes: { AA: 1 }, channels: { jawOpen: 0.4, blinkLeft: 0.2 } };
    const tree = StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: { [rig.id]: current },
      isLivePlaying: true,
      onChange,
    });
    const expression = collectVNodes(tree).find(
      (node) => node.props?.['data-testid'] === 'sm-facial-expression-face-rig',
    );
    const handler = expression?.props?.onChange as (event: unknown) => void;
    handler({ currentTarget: { value: 'happy' } });

    expect(onChange).toHaveBeenCalledWith(rig.id, { ...current, expressions: { happy: 1 } });
  });

  it('writes finite clamped channel values without replacing other facial inputs', () => {
    const onChange = vi.fn();
    const rig = makeRig('face-rig', 'Hero Face');
    const current = { expressions: { surprised: 1 }, channels: { jawOpen: 0.3 } };
    const tree = StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: { [rig.id]: current },
      isLivePlaying: true,
      onChange,
    });
    const smile = collectVNodes(tree).find(
      (node) => node.props?.['data-testid'] === 'sm-facial-channel-smile-face-rig',
    );
    const handler = smile?.props?.onInput as (event: unknown) => void;
    handler({ currentTarget: { value: '3' } });

    expect(onChange).toHaveBeenCalledWith(rig.id, {
      ...current,
      channels: { jawOpen: 0.3, smile: 1 },
    });
  });

  it('exposes and clamps manual eyebrow channels independently', () => {
    const onChange = vi.fn();
    const rig = makeRig('face-rig', 'Hero Face');
    const nodes = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: {},
      isLivePlaying: false,
      onChange,
    }));
    const browRaise = nodes.find(
      (node) => node.props?.['data-testid'] === 'sm-facial-channel-browRaise-face-rig',
    );
    const browFurrow = nodes.find(
      (node) => node.props?.['data-testid'] === 'sm-facial-channel-browFurrow-face-rig',
    );

    expect(browRaise?.props?.min).toBe(-1);
    expect(browRaise?.props?.max).toBe(1);
    expect(browFurrow?.props?.min).toBe(0);
    expect(browFurrow?.props?.max).toBe(1);

    const raiseInput = browRaise?.props?.onInput as (event: unknown) => void;
    raiseInput({ currentTarget: { value: '-3' } });
    expect(onChange).toHaveBeenLastCalledWith(rig.id, { channels: { browRaise: -1 } });

    const furrowInput = browFurrow?.props?.onInput as (event: unknown) => void;
    furrowInput({ currentTarget: { value: '3' } });
    expect(onChange).toHaveBeenLastCalledWith(rig.id, { channels: { browFurrow: 1 } });
  });

  it('clears per-rig facial preview inputs without affecting another rig', () => {
    const onChange = vi.fn();
    const rig = makeRig('face-rig', 'Hero Face');
    const reset = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: { [rig.id]: { expressions: { angry: 1 } }, other: { expressions: { happy: 1 } } },
      isLivePlaying: false,
      onChange,
    })).find((node) => node.props?.['data-testid'] === 'sm-facial-reset-face-rig');
    const click = reset?.props?.onClick as () => void;
    click();

    expect(onChange).toHaveBeenCalledWith(rig.id, {});
  });

  it('renders and invokes the per-rig facial keyframe recording action', () => {
    const onRecordKeyframes = vi.fn(() => true);
    const rig = makeRig('face-rig', 'Hero Face');
    const tree = StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: { [rig.id]: { expressions: { happy: 1 } } },
      isLivePlaying: true,
      canRecordKeyframes: true,
      onRecordKeyframes,
      onChange: vi.fn(),
    });
    const record = collectVNodes(tree).find(
      (node) => node.props?.['data-testid'] === 'sm-facial-record-face-rig',
    );
    expect(record?.props?.disabled).toBe(false);
    const click = record?.props?.onClick as () => boolean;
    expect(click()).toBe(true);
    expect(onRecordKeyframes).toHaveBeenCalledWith(rig.id);
  });

  it('shows a useful empty state when the project has no rig', () => {
    const nodes = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [],
      inputsByRigId: {},
      isLivePlaying: false,
      onChange: vi.fn(),
    }));
    expect(nodes.some((node) => node.props?.['data-testid'] === 'sm-facial-preview-controls')).toBe(true);
    expect(nodes.some((node) => node.props?.children === 'Add a Bone Rig to preview facial controls.')).toBe(true);
  });
});
