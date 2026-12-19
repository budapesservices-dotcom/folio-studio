import { describe, expect, it } from 'vitest';
import type {
  AnimationClip,
  AnimationStateMachine,
  RigDefinition,
} from '../src/core/document/types';
import {
  createStateMachineRuntimeState,
  sampleCharacterRootMotionDelta,
  type StateMachineRuntimeState,
} from '../src/engines/animation';

const NOW = '2026-12-01T00:00:00.000Z';

function makeRig(rotationDeg = 0): RigDefinition {
  return {
    id: 'rig-main',
    name: 'Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 0, y: 0, rotationDeg },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 100 },
      joint: { type: 'free' },
      capabilities: {},
    }],
    bindings: [],
  };
}

function makeClip(
  id: string,
  endX: number,
  endY = 0,
  durationMs = 1000,
): AnimationClip {
  return {
    id,
    name: id,
    pageId: 'page-1',
    durationMs,
    loop: true,
    autoplay: false,
    tracks: [],
    boneTracks: [{
      id: `track-${id}`,
      rigId: 'rig-main',
      boneId: 'root',
      keyframes: [
        { id: `start-${id}`, timeMs: 0, pose: { translateX: 0, translateY: 0 }, easing: 'linear' },
        { id: `end-${id}`, timeMs: durationMs, pose: { translateX: endX, translateY: endY }, easing: 'linear' },
      ],
    }],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeMachine(
  states: AnimationStateMachine['states'],
  parameters: AnimationStateMachine['parameters'] = [],
): AnimationStateMachine {
  return {
    id: 'machine',
    name: 'Machine',
    schemaVersion: 1,
    pageId: 'page-1',
    enabled: true,
    defaultStateId: states[0]?.id ?? 'idle',
    parameters,
    states,
    transitions: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeState(
  id: string,
  clipId: string | null,
  overrides: Partial<AnimationStateMachine['states'][number]> = {},
): AnimationStateMachine['states'][number] {
  return {
    id,
    name: id,
    clipId,
    speed: 1,
    playbackMode: 'loop',
    ...overrides,
  };
}

describe('Character root motion sampling', () => {
  it('samples displacement from a single clip and rotates it by the rig root anchor', () => {
    const rig = makeRig(90);
    const clip = makeClip('walk', 100);
    const machine = makeMachine([makeState('walk', clip.id)]);
    const runtime = createStateMachineRuntimeState(machine);
    const result = sampleCharacterRootMotionDelta(rig, [clip], machine, runtime, 100);

    expect(result.x).toBeCloseTo(0, 6);
    expect(result.y).toBeCloseTo(10, 6);
  });

  it('blends root displacement across a 1D Blend State', () => {
    const rig = makeRig();
    const slow = makeClip('slow', 100);
    const fast = makeClip('fast', 200);
    const machine = makeMachine(
      [makeState('blend', null, {
        blend1D: {
          parameterId: 'speed',
          entries: [
            { id: 'slow-entry', clipId: slow.id, threshold: 0 },
            { id: 'fast-entry', clipId: fast.id, threshold: 1 },
          ],
        },
      })],
      [{ id: 'speed', name: 'Speed', type: 'number', defaultValue: 0.5, min: 0, max: 1 }],
    );
    const runtime = {
      ...createStateMachineRuntimeState(machine),
      parameters: { speed: 0.5 },
    };
    const result = sampleCharacterRootMotionDelta(rig, [slow, fast], machine, runtime, 100);

    expect(result.x).toBeCloseTo(15, 6);
  });

  it('blends displacement across a 2D Blend Space', () => {
    const rig = makeRig();
    const horizontal = makeClip('horizontal', 100);
    const vertical = makeClip('vertical', 200);
    const diagonal = makeClip('diagonal', 300);
    const machine = makeMachine(
      [makeState('blend2d', null, {
        blend2D: {
          parameterXId: 'x',
          parameterYId: 'y',
          entries: [
            { id: 'h', clipId: horizontal.id, x: 0, y: 0 },
            { id: 'v', clipId: vertical.id, x: 1, y: 0 },
            { id: 'd', clipId: diagonal.id, x: 0, y: 1 },
          ],
        },
      })],
      [
        { id: 'x', name: 'X', type: 'number', defaultValue: 0.5, min: 0, max: 1 },
        { id: 'y', name: 'Y', type: 'number', defaultValue: 0.5, min: 0, max: 1 },
      ],
    );
    const runtime = {
      ...createStateMachineRuntimeState(machine),
      parameters: { x: 0.5, y: 0.5 },
    };
    const result = sampleCharacterRootMotionDelta(rig, [horizontal, vertical, diagonal], machine, runtime, 100);

    expect(result.x).toBeGreaterThan(10);
    expect(result.x).toBeLessThan(30);
  });

  it('samples cross-fade progress across source and destination root tracks', () => {
    const rig = makeRig();
    const source = makeClip('source', 100);
    const destination = makeClip('destination', 200);
    const machine = makeMachine([
      makeState('source-state', source.id),
      makeState('destination-state', destination.id),
    ]);
    const base = createStateMachineRuntimeState(machine);
    const runtime: StateMachineRuntimeState = {
      ...base,
      activeStateId: 'source-state',
      activeStateTimeMs: 0,
      activeTransition: {
        transitionId: 'transition',
        fromStateId: 'source-state',
        fromClipId: source.id,
        fromStateTimeMs: 0,
        fromStateLoop: true,
        toStateId: 'destination-state',
        toClipId: destination.id,
        toStateTimeMs: 0,
        toStateLoop: true,
        elapsedMs: 50,
        durationMs: 100,
        easing: 'linear',
        interruptionPolicy: 'none',
        alpha: 0.5,
      },
    };
    const result = sampleCharacterRootMotionDelta(rig, [source, destination], machine, runtime, 10);

    expect(result.x).toBeCloseTo(1.5, 6);
  });

  it('preserves displacement across a looping clip wrap instead of reversing at the boundary', () => {
    const rig = makeRig();
    const clip = makeClip('loop', 100);
    const machine = makeMachine([makeState('loop', clip.id)]);
    const base = createStateMachineRuntimeState(machine);
    const runtime = { ...base, activeStateTimeMs: 950 };
    const result = sampleCharacterRootMotionDelta(rig, [clip], machine, runtime, 100);

    expect(result.x).toBeCloseTo(10, 6);
  });

  it('does not return motion for exited or zero-delta ticks', () => {
    const rig = makeRig();
    const clip = makeClip('idle', 100);
    const machine = makeMachine([makeState('idle', clip.id)]);
    const base = createStateMachineRuntimeState(machine);

    expect(sampleCharacterRootMotionDelta(rig, [clip], machine, { ...base, exited: true }, 100)).toEqual({ x: 0, y: 0 });
    expect(sampleCharacterRootMotionDelta(rig, [clip], machine, base, 0)).toEqual({ x: 0, y: 0 });
  });
});
