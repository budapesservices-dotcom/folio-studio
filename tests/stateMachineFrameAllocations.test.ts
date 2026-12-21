import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import { createDefaultStateMachineForScope } from '../src/app/workspace/stateMachineEditorModel';
import {
  createStateMachineRuntimeState,
  getPreparedStateMachine,
  stepStateMachine,
} from '../src/engines/animation/stateMachine';
import { resolveBlend2DWeights } from '../src/engines/animation/blendSpace2D';
import type {
  AnimationBlend2D,
  AnimationClip,
  StateMachineParameter,
} from '../src/core/document/types';

const now = '2026-12-21T00:00:00.000Z';

function makeMachine() {
  const project = createInitialProject('State Machine frame allocation test');
  const page = project.pages[0];
  const clips: AnimationClip[] = [{
    id: 'idle-clip',
    name: 'Idle',
    pageId: page.id,
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [],
    createdAt: now,
    updatedAt: now,
  }];
  return { machine: createDefaultStateMachineForScope(page.id, clips, []), clips };
}

describe('State Machine frame allocation reuse', () => {
  it('reuses prepared transition candidate lists and stable parameter/empty-trigger records', () => {
    const { machine, clips } = makeMachine();
    const prepared = getPreparedStateMachine(machine);
    const stateId = prepared.validDefaultStateId;
    expect(stateId).toBeTruthy();
    const candidates = prepared.transitionCandidatesByStateId.get(stateId!);
    expect(candidates).toBeDefined();
    expect(getPreparedStateMachine(machine).transitionCandidatesByStateId.get(stateId!)).toBe(candidates);

    const initial = createStateMachineRuntimeState(machine);
    const first = stepStateMachine(machine, initial, clips, 16);
    const second = stepStateMachine(machine, first.nextState, clips, 16);
    expect(first.nextState.parameters).toBe(initial.parameters);
    expect(second.nextState.parameters).toBe(first.nextState.parameters);
    expect(second.nextState.pendingTriggers).toBe(first.nextState.pendingTriggers);
  });

  it('writes Blend Space weights into caller-owned records without allocating new entries each sample', () => {
    const parameterX: StateMachineParameter = {
      id: 'px',
      name: 'X',
      type: 'number',
      defaultValue: 0,
      min: -1,
      max: 1,
    };
    const parameterY: StateMachineParameter = {
      id: 'py',
      name: 'Y',
      type: 'number',
      defaultValue: 0,
      min: -1,
      max: 1,
    };
    const blend: AnimationBlend2D = {
      parameterXId: 'px',
      parameterYId: 'py',
      entries: [
        { id: 'a', clipId: 'clip-a', x: -1, y: -1 },
        { id: 'b', clipId: 'clip-b', x: 1, y: -1 },
        { id: 'c', clipId: 'clip-c', x: 0, y: 1 },
      ],
    };
    const scratch: Array<{ entry: AnimationBlend2D['entries'][number]; weight: number }> = [];
    const params = { px: 0.25, py: 0.15 };
    const actual = resolveBlend2DWeights(blend, [parameterX, parameterY], params, blend.entries, scratch);
    const expected = resolveBlend2DWeights(blend, [parameterX, parameterY], params);
    expect(actual).toBe(scratch);
    expect(actual).toHaveLength(expected.length);
    for (let i = 0; i < expected.length; i += 1) {
      expect(actual[i].entry.id).toBe(expected[i].entry.id);
      expect(actual[i].weight).toBeCloseTo(expected[i].weight, 12);
    }

    const firstRecord = scratch[0];
    const exact = resolveBlend2DWeights(blend, [parameterX, parameterY], { px: -1, py: -1 }, blend.entries, scratch);
    expect(exact).toBe(scratch);
    expect(exact).toHaveLength(1);
    expect(exact[0].entry.id).toBe('a');
    expect(exact[0]).toBe(firstRecord);
    expect(exact[0].weight).toBe(1);
  });
});
