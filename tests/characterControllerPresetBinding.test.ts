import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import type { AnimationClip } from '../src/core/document/types';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset';

function makeClip(id: string, name: string, pageId: string): AnimationClip {
  return {
    id,
    name,
    pageId,
    durationMs: 600,
    loop: true,
    autoplay: false,
    tracks: [],
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
  };
}

describe('Character Controller preset clip integration', () => {
  it('automatically binds matching clips already owned by the active page', () => {
    const base = createInitialProject('Character Clip Binding');
    const page = base.pages[0];
    const project = {
      ...base,
      animations: [
        makeClip('clip-idle-right', 'Idle Right', page.id),
        makeClip('clip-attack', 'Hero Attack', page.id),
        makeClip('clip-other-page', 'Jump', 'another-page'),
      ],
    };

    const bundle = createCharacterControllerPresetBundle(project, page);
    const stateClip = (name: string) => bundle.stateMachine.states.find((state) => state.name === name)?.clipId;

    expect(stateClip('Idle Right')).toBe('clip-idle-right');
    expect(stateClip('Attack')).toBe('clip-attack');
    expect(stateClip('Jump')).toBeNull();
    expect(bundle.clipBindingReport.bindings).toHaveLength(2);
    expect(bundle.clipBindingReport.unboundStateNames).toContain('Jump');
  });
});
