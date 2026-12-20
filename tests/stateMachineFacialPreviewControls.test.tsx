import { describe, expect, it, vi } from 'vitest';
import type { AnimationClip, RigDefinition } from '../src/core/document/types';
import { PhonemeTimelineLane, StateMachineFacialPreviewControls } from '../src/app/workspace/StateMachineFacialPreviewControls';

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
  if (typeof vnode.type === 'function') {
    const renderComponent = vnode.type as (props: Record<string, unknown>) => unknown;
    collectVNodes(renderComponent(vnode.props ?? {}), output);
    return output;
  }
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
    const happy = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-expression-happy-face-rig');
    const sad = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-expression-sad-face-rig');
    const viseme = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-viseme-face-rig');
    const jaw = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-channel-jawOpen-face-rig');
    const blink = nodes.find((node) => node.props?.['data-testid'] === 'sm-facial-channel-blinkLeft-face-rig');

    expect(panel).toBeDefined();
    expect(happy?.props?.value).toBe(0);
    expect(happy?.props?.min).toBe(0);
    expect(happy?.props?.max).toBe(1);
    expect(sad?.props?.value).toBe(0);
    expect(viseme?.props?.value).toBe('silence');
    expect(jaw?.props?.min).toBe(0);
    expect(jaw?.props?.max).toBe(1);
    expect(blink?.props?.['aria-label']).toBe('Left Blink Hero Face');
  });

  it('updates one expression weight while preserving other expressions and facial inputs', () => {
    const onChange = vi.fn();
    const rig = makeRig('face-rig', 'Hero Face');
    const current = {
      expressions: { angry: 0.25, sad: 0.2 },
      visemes: { AA: 1 },
      channels: { jawOpen: 0.4, blinkLeft: 0.2 },
    };
    const tree = StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: { [rig.id]: current },
      isLivePlaying: true,
      onChange,
    });
    const happy = collectVNodes(tree).find(
      (node) => node.props?.['data-testid'] === 'sm-facial-expression-happy-face-rig',
    );
    const handler = happy?.props?.onInput as (event: unknown) => void;
    handler({ currentTarget: { value: '0.75' } });

    expect(onChange).toHaveBeenCalledWith(rig.id, {
      ...current,
      expressions: { angry: 0.25, sad: 0.2, happy: 0.75 },
    });
  });

  it('clamps expression weights and ignores non-finite input', () => {
    const onChange = vi.fn();
    const rig = makeRig('face-rig', 'Hero Face');
    const nodes = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: {},
      isLivePlaying: false,
      onChange,
    }));
    const happy = nodes.find(
      (node) => node.props?.['data-testid'] === 'sm-facial-expression-happy-face-rig',
    );
    const handler = happy?.props?.onInput as (event: unknown) => void;

    handler({ currentTarget: { value: '2.5' } });
    expect(onChange).toHaveBeenLastCalledWith(rig.id, { expressions: { happy: 1 } });

    handler({ currentTarget: { value: '-1' } });
    expect(onChange).toHaveBeenLastCalledWith(rig.id, { expressions: { happy: 0 } });

    const callsBeforeInvalid = onChange.mock.calls.length;
    handler({ currentTarget: { value: 'not-a-number' } });
    expect(onChange).toHaveBeenCalledTimes(callsBeforeInvalid);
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

  it('adds a timed phoneme interval at the active State Machine playhead', () => {
    const onUpdateClip = vi.fn((_clip: AnimationClip, _description: string) => true);
    const rig = makeRig('face-rig', 'Hero Face');
    const clip: AnimationClip = {
      id: 'lip-sync',
      name: 'Lip Sync',
      pageId: 'page-1',
      durationMs: 1000,
      loop: false,
      autoplay: false,
      tracks: [],
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };
    const nodes = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: {},
      isLivePlaying: true,
      activeClip: clip,
      currentTimeMs: 250,
      onUpdateClip,
      onChange: vi.fn(),
    }));
    const add = nodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-add-face-rig');
    const change = add?.props?.onChange as (event: unknown) => void;
    change({ currentTarget: { value: 'AA' } });

    expect(onUpdateClip).toHaveBeenCalledTimes(1);
    const updated = onUpdateClip.mock.calls[0][0];
    expect(updated.facialPhonemeTracks).toHaveLength(1);
    const tracks = updated.facialPhonemeTracks ?? [];
    expect(tracks[0]?.rigId).toBe(rig.id);
    expect(tracks[0]?.tokens[0]).toMatchObject({
      phoneme: 'AA',
      startMs: 250,
      endMs: 390,
    });
  });

  it('updates phoneme token timing and co-articulation through clip commands', () => {
    const onUpdateClip = vi.fn((_clip: AnimationClip, _description: string) => true);
    const rig = makeRig('face-rig', 'Hero Face');
    const clip: AnimationClip = {
      id: 'lip-sync',
      name: 'Lip Sync',
      pageId: 'page-1',
      durationMs: 1000,
      loop: false,
      autoplay: false,
      tracks: [],
      facialPhonemeTracks: [{
        id: 'face-track',
        rigId: rig.id,
        coarticulationMs: 55,
        tokens: [{ id: 'phoneme-aa', phoneme: 'AA', startMs: 100, endMs: 240 }],
      }],
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };
    const nodes = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: {},
      isLivePlaying: false,
      activeClip: clip,
      currentTimeMs: 0,
      onUpdateClip,
      onChange: vi.fn(),
    }));
    const start = nodes.find((node) => node.props?.['aria-label'] === 'Phoneme start phoneme-aa');
    const startChange = start?.props?.onChange as (event: unknown) => void;
    startChange({ currentTarget: { value: '120' } });
    const updated = onUpdateClip.mock.calls[0][0];
    expect(updated.facialPhonemeTracks).toHaveLength(1);
    expect(updated.facialPhonemeTracks?.[0].tokens[0].startMs).toBe(120);

    const coarticulation = nodes.find(
      (node) => node.props?.['data-testid'] === 'sm-phoneme-coarticulation-face-rig',
    );
    const coarticulationInput = coarticulation?.props?.onInput as (event: unknown) => void;
    coarticulationInput({ currentTarget: { value: '90' } });
    expect(onUpdateClip).toHaveBeenLastCalledWith(
      expect.objectContaining({
        facialPhonemeTracks: [expect.objectContaining({ coarticulationMs: 90 })],
      }),
      'Update Hero Face co-articulation window',
    );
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

  it('renders proportional phoneme intervals on separate overlap lanes with a live playhead', () => {
    const rig = makeRig('face-rig', 'Hero Face');
    const clip: AnimationClip = {
      id: 'lip-sync',
      name: 'Lip Sync',
      pageId: 'page-1',
      durationMs: 1000,
      loop: false,
      autoplay: false,
      tracks: [],
      facialPhonemeTracks: [{
        id: 'face-track',
        rigId: rig.id,
        coarticulationMs: 55,
        tokens: [
          { id: 'phoneme-aa', phoneme: 'AA', startMs: 100, endMs: 400 },
          { id: 'phoneme-m', phoneme: 'M', startMs: 300, endMs: 500 },
          { id: 'phoneme-b', phoneme: 'B', startMs: 500, endMs: 700 },
        ],
      }],
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };
    const controls = collectVNodes(StateMachineFacialPreviewControls({
      rigs: [rig],
      inputsByRigId: {},
      isLivePlaying: true,
      activeClip: clip,
      currentTimeMs: 350,
      onUpdateClip: vi.fn(() => true),
      onChange: vi.fn(),
    }));
    expect(controls.some((node) => node.type === PhonemeTimelineLane)).toBe(true);

    const laneNodes = collectVNodes(PhonemeTimelineLane({
      rigId: rig.id,
      rigName: rig.name,
      durationMs: clip.durationMs,
      currentTimeMs: 350,
      tokens: clip.facialPhonemeTracks?.[0]?.tokens ?? [],
    }));
    const lane = laneNodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-lane-face-rig');
    const track = laneNodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-lane-track-face-rig');
    const playhead = laneNodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-lane-playhead-face-rig');
    const aa = laneNodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-lane-token-phoneme-aa');
    const m = laneNodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-lane-token-phoneme-m');
    const b = laneNodes.find((node) => node.props?.['data-testid'] === 'sm-phoneme-lane-token-phoneme-b');

    expect(lane?.props?.['aria-label']).toBe('Phoneme timing overview for Hero Face');
    expect(track?.props?.style).toEqual({ height: '44px' });
    expect(playhead?.props?.style).toEqual({ left: '35%' });
    expect(aa?.props?.style).toEqual({ left: '10%', width: '30%', top: '4px' });
    expect(m?.props?.style).toEqual({ left: '30%', width: '20%', top: '22px' });
    expect(b?.props?.style).toEqual({ left: '50%', width: '20%', top: '4px' });
    expect(playhead?.props?.['data-testid']).toBe('sm-phoneme-lane-playhead-face-rig');
  });

});
