import { describe, expect, it } from 'vitest';
import type { AnimationClip, AnimationStateMachine } from '../src/core/document/types';
import { autoBindCharacterClips } from '../src/engines/animation';

function makeClip(id: string, name: string, pageId = 'page-1'): AnimationClip {
  return {
    id,
    name,
    pageId,
    durationMs: 800,
    loop: true,
    autoplay: false,
    tracks: [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  };
}

function makeMachine(names: string[]): AnimationStateMachine {
  const states = names.map((name, index) => ({
    id: `state-${index}`,
    name,
    clipId: null,
  }));
  return {
    id: 'machine-1',
    name: 'Character Controller · 2D',
    schemaVersion: 1,
    pageId: 'page-1',
    enabled: true,
    defaultStateId: states[0].id,
    parameters: [],
    states,
    transitions: [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  };
}

describe('Character clip auto-binding', () => {
  it('matches exact and semantic names while preserving left/right direction', () => {
    const machine = makeMachine(['Idle Left', 'Idle Right', 'Walk Left', 'Walk Right', 'Jump', 'Attack']);
    const result = autoBindCharacterClips(machine, [
      makeClip('idle-l', 'Hero_Idle_L'),
      makeClip('idle-r', 'Idle Right'),
      makeClip('walk-l', 'Walk Left'),
      makeClip('walk-r', 'Hero Walking Right'),
      makeClip('jump', 'Jump'),
      makeClip('attack', 'Attack'),
    ]);

    expect(result.machine.states.map((state) => state.clipId)).toEqual([
      'idle-l', 'idle-r', 'walk-l', 'walk-r', 'jump', 'attack',
    ]);
    expect(result.report.bindings).toHaveLength(6);
    expect(result.report.unboundStateNames).toEqual([]);
  });

  it('does not bind a side-less or ambiguous clip to left/right states', () => {
    const machine = makeMachine(['Idle Left', 'Idle Right']);
    const result = autoBindCharacterClips(machine, [
      makeClip('idle', 'Idle'),
      makeClip('idle-left-a', 'Idle Left'),
      makeClip('idle-left-b', 'Idle_Left'),
    ]);

    expect(result.machine.states.every((state) => state.clipId === null)).toBe(true);
    expect(result.report.ambiguous).toHaveLength(1);
    expect(result.report.ambiguous[0].stateName).toBe('Idle Left');
    expect(result.report.unboundStateNames).toContain('Idle Right');
  });

  it('preserves explicit assignments and blend states and never reuses a clip', () => {
    const machine = {
      ...makeMachine(['Idle Right', 'Walk Right']),
      states: [
        { id: 'idle', name: 'Idle Right', clipId: 'already-used' },
        { id: 'walk', name: 'Walk Right', clipId: null },
      ],
    };
    const result = autoBindCharacterClips(machine, [
      makeClip('already-used', 'Walk Right'),
      makeClip('walk-next', 'Walk Right'),
    ]);

    expect(result.machine.states[0].clipId).toBe('already-used');
    expect(result.machine.states[1].clipId).toBe('walk-next');
    expect(result.report.bindings.map((binding) => binding.clipId)).toEqual(['walk-next']);
  });

  it('recognizes extended character actions without reusing or guessing clips', () => {
    const machine = makeMachine(['Fall', 'Land', 'Dash', 'Crouch', 'Hurt', 'Die']);
    const result = autoBindCharacterClips(machine, [
      makeClip('fall-clip', 'Falling Loop'),
      makeClip('land-clip', 'Landing'),
      makeClip('dash-clip', 'Dash'),
      makeClip('crouch-clip', 'Crouching'),
      makeClip('hurt-clip', 'Damage Reaction'),
      makeClip('die-clip', 'Death'),
    ]);

    expect(result.machine.states.map((state) => state.clipId)).toEqual([
      'fall-clip', 'land-clip', 'dash-clip', 'crouch-clip', 'hurt-clip', 'die-clip',
    ]);
    expect(result.report.ambiguous).toEqual([]);
    expect(result.report.unboundStateNames).toEqual([]);
  });

  it('returns the original machine reference when no safe bindings exist', () => {
    const machine = makeMachine(['Idle Left', 'Idle Right']);
    const result = autoBindCharacterClips(machine, [makeClip('idle', 'Idle')]);

    expect(result.machine).toBe(machine);
  });
});
