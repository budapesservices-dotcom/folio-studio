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

  it('builds one 2D locomotion Blend Space from a complete, unambiguous directional clip set', () => {
    const base = createInitialProject('Character Locomotion Blend Space');
    const page = base.pages[0];
    const locomotionClips = [
      makeClip('idle-left', 'Idle Left', page.id),
      makeClip('idle-right', 'Idle Right', page.id),
      makeClip('walk-left', 'Walk Left', page.id),
      makeClip('walk-right', 'Walk Right', page.id),
      makeClip('run-left', 'Run Left', page.id),
      makeClip('run-right', 'Run Right', page.id),
    ];
    const bundle = createCharacterControllerPresetBundle({
      ...base,
      animations: locomotionClips,
    }, page);
    const locomotion = bundle.stateMachine.states.find((state) => state.name === 'Locomotion · 2D Blend');

    expect(bundle.stateMachine.states.map((state) => state.name)).toEqual([
      'Locomotion · 2D Blend',
      'Jump',
      'Attack',
    ]);
    expect(locomotion?.clipId).toBeNull();
    expect(locomotion?.blend2D?.parameterXId).toBe(
      bundle.stateMachine.parameters.find((parameter) => parameter.name === 'moveSpeed')?.id,
    );
    expect(locomotion?.blend2D?.parameterYId).toBe(
      bundle.stateMachine.parameters.find((parameter) => parameter.name === 'facing')?.id,
    );
    expect(locomotion?.blend2D?.entries.map((entry) => ({
      clipId: entry.clipId,
      x: entry.x,
      y: entry.y,
    }))).toEqual([
      { clipId: 'idle-left', x: 0, y: -1 },
      { clipId: 'idle-right', x: 0, y: 1 },
      { clipId: 'walk-left', x: 1, y: -1 },
      { clipId: 'walk-right', x: 1, y: 1 },
      { clipId: 'run-left', x: 2, y: -1 },
      { clipId: 'run-right', x: 2, y: 1 },
    ]);
    expect(bundle.clipBindingReport.bindings.filter((binding) => binding.stateName.startsWith('Locomotion · ')))
      .toHaveLength(6);
    expect(bundle.stateMachine.defaultStateId).toBe(locomotion?.id);
    expect(validateProject({
      ...base,
      animations: locomotionClips,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    }).ok).toBe(true);
  });

  it('adds Fall/Land/Dash/Crouch/Hurt/Die only when matching page clips exist', () => {
    const base = createInitialProject('Extended Character Actions');
    const page = base.pages[0];
    const actions = [
      makeClip('fall', 'Fall', page.id),
      makeClip('land', 'Landing', page.id),
      makeClip('dash', 'Dash', page.id),
      makeClip('crouch', 'Crouching', page.id),
      makeClip('hurt', 'Hurt', page.id),
      makeClip('die', 'Death', page.id),
    ];
    const bundle = createCharacterControllerPresetBundle({
      ...base,
      animations: actions,
    }, page);
    const names = bundle.stateMachine.states.map((state) => state.name);

    expect(names).toEqual(expect.arrayContaining(['Fall', 'Land', 'Dash', 'Crouch', 'Hurt', 'Die']));
    expect(bundle.stateMachine.transitions.some((item) => item.toStateId === bundle.stateMachine.states.find((state) => state.name === 'Die')?.id)).toBe(true);
    expect(bundle.graph.nodes.some((node) => node.type === 'event.on-key-press' && node.data.keyCombo === 'e')).toBe(true);
    expect(bundle.graph.nodes.some((node) => node.type === 'event.on-key-press' && node.data.keyCombo === 'c')).toBe(true);
    expect(validateProject({
      ...base,
      animations: actions,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    }).ok).toBe(true);
  });

  it('does not add optional action states when their clips are absent', () => {
    const base = createInitialProject('Base Character Actions');
    const page = base.pages[0];
    const bundle = createCharacterControllerPresetBundle(base, page);
    expect(bundle.stateMachine.states.map((state) => state.name)).toEqual([
      'Idle Left', 'Idle Right', 'Walk Left', 'Walk Right', 'Run Left', 'Run Right', 'Jump', 'Attack',
    ]);
  });

  it('updates the locomotion blend axes for direction, running, and key release', () => {
    const base = createInitialProject('Character Controller Blend Input');
    const page = base.pages[0];
    const project = {
      ...base,
      animations: [
        makeClip('idle-left', 'Idle Left', page.id),
        makeClip('idle-right', 'Idle Right', page.id),
        makeClip('walk-left', 'Walk Left', page.id),
        makeClip('walk-right', 'Walk Right', page.id),
        makeClip('run-left', 'Run Left', page.id),
        makeClip('run-right', 'Run Right', page.id),
      ],
    };
    const bundle = createCharacterControllerPresetBundle(project, page);
    expect(bundle.stateMachine.states.find((state) => state.name === 'Locomotion · 2D Blend')?.blend2D?.entries)
      .toHaveLength(6);
    const runtime = createPrototypeRuntime({
      ...project,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    }, { pageId: page.id });
    runtime.mount();
    const parameter = (name: string) => bundle.stateMachine.parameters.find((item) => item.name === name)!;
    const lastCommand = (name: string) => {
      const id = parameter(name).id;
      return runtime.getSnapshot().stateMachineCommands
        ?.filter((command) => command.parameterId === id)
        .at(-1)?.value;
    };

    runtime.dispatchNodeEvent('', 'key-down', { key: 'a' });
    expect(lastCommand('facing')).toBe(-1);
    expect(lastCommand('moveSpeed')).toBe(1);

    runtime.dispatchNodeEvent('', 'key-down', { key: 'shift' });
    expect(lastCommand('isRunning')).toBe(true);
    expect(lastCommand('moveSpeed')).toBe(2);

    runtime.dispatchNodeEvent('', 'key-up', { key: 'shift' });
    expect(lastCommand('isRunning')).toBe(false);
    expect(lastCommand('moveSpeed')).toBe(1);

    runtime.dispatchNodeEvent('', 'key-up', { key: 'a' });
    expect(lastCommand('moveSpeed')).toBe(0);
  });

  it('routes optional character actions and held crouch input into the state machine', () => {
    const base = createInitialProject('Character Optional Action Input');
    const page = base.pages[0];
    const actions = [
      makeClip('fall', 'Fall', page.id),
      makeClip('land', 'Landing', page.id),
      makeClip('dash', 'Dash', page.id),
      makeClip('crouch', 'Crouching', page.id),
      makeClip('hurt', 'Hurt', page.id),
      makeClip('die', 'Death', page.id),
    ];
    const bundle = createCharacterControllerPresetBundle({ ...base, animations: actions }, page);
    const runtime = createPrototypeRuntime({
      ...base,
      animations: actions,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    }, { pageId: page.id });
    runtime.mount();

    const parameter = (name: string) => bundle.stateMachine.parameters.find((item) => item.name === name)!;
    const latestCommand = (name: string) => runtime.getSnapshot().stateMachineCommands
      ?.filter((item) => item.parameterId === parameter(name).id)
      .at(-1);

    runtime.dispatchNodeEvent('', 'key-down', { key: 'c' });
    expect(latestCommand('isCrouching')?.value).toBe(true);
    runtime.dispatchNodeEvent('', 'key-up', { key: 'c' });
    expect(latestCommand('isCrouching')?.value).toBe(false);

    runtime.dispatchNodeEvent('', 'key-down', { key: 'e' });
    expect(latestCommand('dash')?.action).toBe('fire-trigger');
    runtime.dispatchNodeEvent('', 'key-down', { key: 'h' });
    expect(latestCommand('hurt')?.action).toBe('fire-trigger');
    runtime.dispatchNodeEvent('', 'key-down', { key: 'x' });
    expect(latestCommand('die')?.action).toBe('fire-trigger');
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

  it('layers low-weight Spine and Neck response under stronger Head and Eye tracking', () => {
    const base = createInitialProject('Layered Character Aim');
    const page = base.pages[0];
    const layeredRig: RigDefinition = {
      id: 'rig-layered-hero',
      name: 'Layered Hero',
      schemaVersion: 1,
      rootBoneId: 'root',
      rootAnchor: { x: 240, y: 260 },
      bones: [
        makeBone('root', 'Root', null, 'fixed', 0, 0),
        makeBone('spine', 'Spine', 'root', 'hinge', 0, -42),
        makeBone('neck', 'Neck', 'spine', 'hinge', 0, -38),
        makeBone('head', 'Head', 'neck', 'hinge', 0, -22),
        makeBone('eye-left', 'Left Eye', 'head', 'hinge', -9, -8),
        makeBone('eye-right', 'Right Eye', 'head', 'hinge', 9, -8),
      ],
      bindings: [],
    };
    const pageWithRig = {
      ...page,
      document: { ...page.document, rigs: [layeredRig] },
    };
    const project = {
      ...base,
      pages: base.pages.map((entry) => entry.id === page.id ? pageWithRig : entry),
    };

    const bundle = createCharacterControllerPresetBundle(project, pageWithRig);
    expect(bundle.aimBindingReport.status).toBe('bound');
    expect(bundle.aimBindingReport.bindings.map(({ role, weight }) => ({ role, weight }))).toEqual([
      { role: 'spine', weight: 0.08 },
      { role: 'neck', weight: 0.18 },
      { role: 'head', weight: 0.35 },
      { role: 'leftEye', weight: 0.9 },
      { role: 'rightEye', weight: 0.9 },
    ]);
    expect(bundle.stateMachine.aimConstraints?.map((constraint) => constraint.name)).toEqual([
      'Character Spine Aim',
      'Character Neck Aim',
      'Character Head Aim',
      'Character Left Eye Aim',
      'Character Right Eye Aim',
    ]);
    expect(validateProject({
      ...project,
      logicGraphs: [bundle.graph],
      stateMachines: [bundle.stateMachine],
    }).ok).toBe(true);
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
