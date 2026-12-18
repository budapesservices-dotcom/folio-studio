import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';
import type { AnimationClip, RigBone, RigDefinition } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { createPrototypeRuntime } from '../src/engines/prototype';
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


function makeBone(
  id: string,
  name: string,
  parentBoneId: string | null,
  joint: RigBone['joint']['type'],
  x: number,
  y: number,
): RigBone {
  return {
    id,
    name,
    parentBoneId,
    restPose: { x, y, rotationDeg: 0, length: 36 },
    joint: { type: joint },
    capabilities: {},
  };
}

function makeCharacterRig(): RigDefinition {
  return {
    id: 'rig-hero',
    name: 'Hero Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 240, y: 260 },
    bones: [
      makeBone('root', 'Root', null, 'fixed', 0, 0),
      makeBone('head', 'Head', 'root', 'hinge', 0, -60),
      makeBone('eye-left', 'Left Eye', 'head', 'hinge', -9, -8),
      makeBone('eye-right', 'Right Eye', 'head', 'hinge', 9, -8),
    ],
    bindings: [],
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

  it('builds Head and Eye Aim constraints from one uniquely inferred rig and validates the native preset', () => {
    const base = createInitialProject('Character Aim Binding');
    const page = base.pages[0];
    const rig = makeCharacterRig();
    const pageWithRig = {
      ...page,
      document: { ...page.document, rigs: [rig] },
    };
    const project = {
      ...base,
      pages: base.pages.map((entry) => entry.id === page.id ? pageWithRig : entry),
    };

    const bundle = createCharacterControllerPresetBundle(project, pageWithRig);
    expect(bundle.aimBindingReport.status).toBe('bound');
    expect(bundle.aimBindingReport.rigId).toBe(rig.id);
    expect(bundle.aimBindingReport.bindings.map((entry) => entry.role)).toEqual([
      'head', 'leftEye', 'rightEye',
    ]);
    expect(bundle.stateMachine.aimConstraints).toHaveLength(3);
    expect(bundle.stateMachine.parameters.map((parameter) => parameter.name)).toContain('aimTargetX');
    expect(bundle.stateMachine.parameters.map((parameter) => parameter.name)).toContain('aimTargetY');

    const testProject = {
      ...project,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    };
    expect(validateProject(testProject).ok).toBe(true);

    const runtime = createPrototypeRuntime(testProject, { pageId: page.id });
    runtime.mount();
    const moved = runtime.dispatchGlobalEvent('pointer-move', {
      localCenteredX: 0.25,
      localCenteredY: -0.5,
      pageX: 321.5,
      pageY: 222.25,
      pageTargetAvailable: true,
    });
    const commandFor = (name: string) => {
      const id = bundle.stateMachine.parameters.find((parameter) => parameter.name === name)?.id;
      return moved.stateMachineCommands?.filter((command) => command.parameterId === id).at(-1)?.value;
    };
    expect(commandFor('lookX')).toBe(0.25);
    expect(commandFor('lookY')).toBe(-0.5);
    expect(commandFor('aimTargetX')).toBe(321.5);
    expect(commandFor('aimTargetY')).toBe(222.25);
  });

  it('does not overwrite the last valid aim target when page coordinates are unavailable', () => {
    const base = createInitialProject('Character Aim Coordinate Guard');
    const page = base.pages[0];
    const pageWithRig = {
      ...page,
      document: { ...page.document, rigs: [makeCharacterRig()] },
    };
    const project = {
      ...base,
      pages: base.pages.map((entry) => entry.id === page.id ? pageWithRig : entry),
    };
    const bundle = createCharacterControllerPresetBundle(project, pageWithRig);
    const runtime = createPrototypeRuntime({
      ...project,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    }, { pageId: page.id });
    runtime.mount();
    const moved = runtime.dispatchGlobalEvent('pointer-move', {
      pageX: 999,
      pageY: 888,
      pageTargetAvailable: false,
    });
    const aimParameterIds = new Set(
      bundle.stateMachine.parameters
        .filter((parameter) => parameter.name === 'aimTargetX' || parameter.name === 'aimTargetY')
        .map((parameter) => parameter.id),
    );
    expect(moved.stateMachineCommands?.some((command) => aimParameterIds.has(command.parameterId ?? ''))).toBe(false);
  });

  it('does not guess which rig should receive Aim when equally compatible rigs exist', () => {
    const base = createInitialProject('Ambiguous Character Rigs');
    const page = base.pages[0];
    const firstRig = makeCharacterRig();
    const secondRig = { ...makeCharacterRig(), id: 'rig-side-character', name: 'Second Rig' };
    const pageWithRigs = {
      ...page,
      document: { ...page.document, rigs: [firstRig, secondRig] },
    };
    const bundle = createCharacterControllerPresetBundle({
      ...base,
      pages: base.pages.map((entry) => entry.id === page.id ? pageWithRigs : entry),
    }, pageWithRigs);

    expect(bundle.aimBindingReport.status).toBe('ambiguous-rig');
    expect(bundle.aimBindingReport.ambiguousRigIds).toEqual(['rig-hero', 'rig-side-character']);
    expect(bundle.stateMachine.aimConstraints).toBeUndefined();
    expect(bundle.stateMachine.parameters.some((parameter) => parameter.name === 'aimTargetX')).toBe(false);
  });

});
