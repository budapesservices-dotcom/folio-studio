import { describe, expect, it } from 'vitest';
import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type RigDefinition,
} from '../src/core/document/types';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { createEditorState, editorReducer } from '../src/app/editorReducer';
import { getActivePage } from '../src/core/document/project';
import { validateProject } from '../src/core/document/validation';
import {
  cleanupStateMachinesForClips,
  cleanupStateMachinesForRigReferences,
  recoverLegacyStateMachinesOnRawProject,
  STATE_MACHINE_LIMITS,
} from '../src/core/document/stateMachineModel';
import {
  fitBlendEntriesToNumberParameter,
  removeParameterFromMachine,
  updateParameterInMachine,
} from '../src/app/workspace/stateMachineEditorModel';
import {
  createInitialBlend,
  createInitialBlend2D,
  getNextBlend1DThreshold,
} from '../src/app/workspace/StateMachineBlendInspector';
import {
  createStateMachineRuntimeState,
  stepStateMachine,
} from '../src/engines/animation/stateMachine';
import { evaluateStateMachineOnDocument } from '../src/engines/animation/stateMachineEvaluator';
import { resolveBlend2DWeights } from '../src/engines/animation/blendSpace2D';
import { createRigidBoneBinding } from '../src/engines/rig';
import {
  buildLivePreviewStateMachineScript,
  buildReactStateMachineHookSource,
  compilePageStateMachinesPayload,
} from '../src/engines/animation/stateMachineCodegen';

const NOW = '2026-12-12T00:00:00.000Z';

function createBlendFixture() {
  const base = createInitialProject('Blend State Test');
  const page = getActivePage(base);
  const node = {
    ...createRectNode(0),
    id: 'blend-node',
    name: 'Blend Node',
    x: 100,
    y: 80,
    width: 40,
    height: 30,
  };
  const document = { ...page.document, nodes: [node] };
  const nextPage = { ...page, document };

  const makeClip = (id: string, durationMs: number, start: number, end: number): AnimationClip => ({
    id,
    name: id,
    pageId: page.id,
    durationMs,
    loop: false,
    autoplay: false,
    tracks: [{
      id: `track-${id}`,
      targetNodeId: node.id,
      property: 'x',
      keyframes: [
        { id: `kf-${id}-start`, timeMs: 0, value: start, easing: 'linear' },
        { id: `kf-${id}-end`, timeMs: durationMs, value: end, easing: 'linear' },
      ],
    }],
    createdAt: NOW,
    updatedAt: NOW,
  });

  const slow = makeClip('clip-slow', 1000, 100, 150);
  const fast = makeClip('clip-fast', 2000, 200, 300);
  const machine: AnimationStateMachine = {
    id: 'machine-blend',
    name: 'Locomotion',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: page.id,
    enabled: true,
    defaultStateId: 'state-blend',
    exitBehavior: 'hold-last-pose',
    parameters: [{
      id: 'param-speed',
      name: 'Speed',
      type: 'number',
      defaultValue: 5,
      min: 0,
      max: 10,
    }],
    states: [{
      id: 'state-blend',
      name: 'Blend',
      clipId: null,
      playbackMode: 'once',
      blend1D: {
        parameterId: 'param-speed',
        entries: [
          { id: 'entry-slow', clipId: slow.id, threshold: 0 },
          { id: 'entry-fast', clipId: fast.id, threshold: 10 },
        ],
      },
    }],
    transitions: [],
    createdAt: NOW,
    updatedAt: NOW,
  };

  const project = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? nextPage : candidate),
    animations: [slow, fast],
    stateMachines: [machine],
  };

  return { project, page: nextPage, document, node, slow, fast, machine };
}

describe('Native 1D Blend State', () => {
  it('crossfades an interrupted transition into Exit State in exported runtime', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      exitBehavior: 'hold-last-pose',
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-start', name: 'Start', type: 'boolean', defaultValue: true },
        { id: 'param-exit', name: 'Exit', type: 'boolean', defaultValue: false },
      ],
      states: [
        {
          id: fixture.machine.defaultStateId,
          name: 'Source',
          clipId: fixture.slow.id,
          playbackMode: 'loop',
        },
        {
          id: 'state-destination',
          name: 'Destination',
          clipId: fixture.fast.id,
          playbackMode: 'loop',
        },
      ],
      transitions: [
        {
          id: 'transition-to-destination',
          fromStateId: fixture.machine.defaultStateId,
          toStateId: 'state-destination',
          priority: 10,
          hasExitTime: false,
          durationMs: 1000,
          interruptionPolicy: 'any',
          conditions: [{ id: 'start-condition', parameterId: 'param-start', op: 'isTrue' }],
        },
        {
          id: 'interrupt-to-exit',
          fromStateId: STATE_MACHINE_ANY_STATE_ID,
          toStateId: STATE_MACHINE_EXIT_STATE_ID,
          priority: 20,
          hasExitTime: false,
          durationMs: 600,
          conditions: [{ id: 'exit-condition', parameterId: 'param-exit', op: 'isTrue' }],
        },
      ],
    };
    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: false }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    const project = { ...fixture.project, stateMachines: [machine] };
    const script = buildLivePreviewStateMachineScript(project, fixture.page);
    if (!script) throw new Error('Expected an exported interrupted transition runtime.');
    new Function('window', 'document', script)(mockWindow, mockDocument);
    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      step: (dtMs: number) => boolean;
      getSnapshots: () => Array<{
        exited: boolean;
        transition: null | { toStateId: string; progress: number };
      }>;
    };

    for (let i = 0; i < 3; i += 1) api.step(100);
    const interruptedPose = style.transform;
    expect(api.setParameter(machine.id, 'param-exit', true)).toBe(true);

    let snapshot = api.getSnapshots()[0];
    expect(snapshot?.transition?.toStateId).toBe(STATE_MACHINE_EXIT_STATE_ID);
    expect(snapshot?.transition?.progress).toBe(0);
    expect(snapshot?.exited).toBe(false);

    for (let i = 0; i < 3; i += 1) api.step(100);
    snapshot = api.getSnapshots()[0];
    expect(snapshot?.transition?.progress).toBeCloseTo(0.5, 1);
    // A hold-last-pose Exit crossfade keeps the captured interrupted pose stable.
    expect(style.transform).toBe(interruptedPose);

    for (let i = 0; i < 3; i += 1) api.step(100);
    snapshot = api.getSnapshots()[0];
    expect(snapshot?.exited).toBe(true);
    expect(snapshot?.transition).toBeNull();
    expect(style.transform).toBe(interruptedPose);
  });

  it('keeps the source pose during a hold-last-pose Exit transition in exported runtime', () => {
    const fixture = createBlendFixture();
    const exitTransitionMachine: AnimationStateMachine = {
      ...fixture.machine,
      exitBehavior: 'hold-last-pose',
      states: [{
        id: fixture.machine.defaultStateId,
        name: 'Walk',
        clipId: fixture.slow.id,
        playbackMode: 'loop',
      }],
      transitions: [{
        id: 'exit-transition',
        fromStateId: fixture.machine.defaultStateId,
        toStateId: STATE_MACHINE_EXIT_STATE_ID,
        priority: 0,
        hasExitTime: true,
        exitTimeNormalized: 0.1,
        durationMs: 1000,
        conditions: [],
      }],
    };
    const createRuntime = (machine: AnimationStateMachine, style: Record<string, string>) => {
      const project = { ...fixture.project, stateMachines: [machine] };
      const element = {
        style,
        getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
        querySelector: () => null,
      };
      const mockDocument = {
        documentElement: { style: {}, setAttribute: () => undefined },
        readyState: 'complete',
        querySelector: () => null,
        querySelectorAll: () => [element],
      };
      const mockWindow: Record<string, unknown> = {
        document: mockDocument,
        parent: { postMessage: () => undefined },
        matchMedia: () => ({ matches: false }),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      mockWindow.window = mockWindow;
      const script = buildLivePreviewStateMachineScript(project, fixture.page);
      if (!script) throw new Error('Expected an exported Exit transition runtime.');
      new Function('window', 'document', script)(mockWindow, mockDocument);
      return mockWindow.__FOLIO_SM__ as {
        step: (dtMs: number) => boolean;
        getSnapshots: () => Array<{ transition: null | { toStateId: string; progress: number } }>;
      };
    };

    const exitStyle: Record<string, string> = {};
    const exitApi = createRuntime(exitTransitionMachine, exitStyle);
    const baselineStyle: Record<string, string> = {};
    const baselineApi = createRuntime({ ...exitTransitionMachine, transitions: [] }, baselineStyle);
    for (let i = 0; i < 6; i += 1) {
      exitApi.step(100);
      baselineApi.step(100);
    }
    const transition = exitApi.getSnapshots()[0]?.transition;
    expect(transition?.toStateId).toBe(STATE_MACHINE_EXIT_STATE_ID);
    expect(transition?.progress).toBeCloseTo(0.5, 1);

    // Hold-last-pose must preserve the live source pose during the transition,
    // exactly as if the machine had kept evaluating that source state.
    expect(exitStyle.transform).toBe(baselineStyle.transform);

    for (let i = 0; i < 5; i += 1) {
      exitApi.step(100);
      baselineApi.step(100);
    }
    const exitedSnapshot = exitApi.getSnapshots()[0] as {
      exited?: boolean;
      transition?: null | { toStateId: string; progress: number };
    };
    expect(exitedSnapshot.exited).toBe(true);
    expect(exitedSnapshot.transition).toBeNull();
    // Completing an Exit transition must continue holding the captured source pose.
    expect(exitStyle.transform).toBe(baselineStyle.transform);
  });

  it('validates, recovers, and cleans parameter-driven Animation Layer bindings', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      layer: { weight: 0.8, weightParameterId: 'param-speed' },
    };
    expect(validateProject({ ...fixture.project, stateMachines: [machine] }).ok).toBe(true);

    const missingBinding = {
      ...machine,
      layer: { ...machine.layer!, weightParameterId: 'param-missing' },
    };
    expect(validateProject({ ...fixture.project, stateMachines: [missingBinding] }).ok).toBe(false);

    const triggerBinding = {
      ...machine,
      parameters: [...machine.parameters, { id: 'param-trigger', name: 'Trigger', type: 'trigger' as const }],
      layer: { ...machine.layer!, weightParameterId: 'param-trigger' },
    };
    expect(validateProject({ ...fixture.project, stateMachines: [triggerBinding] }).ok).toBe(false);

    const removed = removeParameterFromMachine(machine, 'param-speed');
    expect(removed.layer?.weightParameterId).toBeUndefined();
    expect(validateProject({ ...fixture.project, stateMachines: [removed] }).ok).toBe(true);

    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [missingBinding],
    }, { now: NOW });
    const recoveredProject = recovered.project as typeof fixture.project;
    expect(recovered.report.recovered).toBe(true);
    expect(recoveredProject.stateMachines[0].layer?.weight).toBe(0.8);
    expect(recoveredProject.stateMachines[0].layer?.weightParameterId).toBeUndefined();
  });

  it('scales native Animation Layer weight from normalized Number and Boolean parameters', () => {
    const fixture = createBlendFixture();
    const numberMachine: AnimationStateMachine = {
      ...fixture.machine,
      layer: { weight: 0.8, weightParameterId: 'param-speed', weightTransitionMs: 0 },
    };
    const numberResult = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      numberMachine,
      createStateMachineRuntimeState(numberMachine),
      0,
      { parameters: { 'param-speed': 5 } },
    );
    expect(numberResult.layers.find((layer) => layer.id === `state-machine:${numberMachine.id}`)?.weight).toBeCloseTo(0.4, 5);

    const booleanMachine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-enabled', name: 'Layer Enabled', type: 'boolean', defaultValue: false },
      ],
      layer: { weight: 0.8, weightParameterId: 'param-enabled', weightTransitionMs: 0 },
    };
    const disabled = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      booleanMachine,
      createStateMachineRuntimeState(booleanMachine),
      0,
    );
    const enabled = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      booleanMachine,
      createStateMachineRuntimeState(booleanMachine),
      0,
      { parameters: { 'param-enabled': true } },
    );
    expect(disabled.layers.find((layer) => layer.id === `state-machine:${booleanMachine.id}`)?.weight).toBe(0);
    expect(enabled.layers.find((layer) => layer.id === `state-machine:${booleanMachine.id}`)?.weight).toBeCloseTo(0.8, 5);
  });

  it('updates exported Live Preview layer influence immediately when its Number parameter changes', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-layer-weight', name: 'Layer Weight', type: 'number', defaultValue: 10, min: 0, max: 10 },
      ],
      layer: { weight: 1, weightParameterId: 'param-layer-weight', weightTransitionMs: 0 },
    };
    const project = { ...fixture.project, stateMachines: [machine] };
    const compiled = compilePageStateMachinesPayload(project, fixture.page);
    expect(compiled[0]?.layer?.weightParameterId).toBe('param-layer-weight');
    expect(buildReactStateMachineHookSource()).toContain('weightParameterId');

    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: false }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    const script = buildLivePreviewStateMachineScript(project, fixture.page);
    if (!script) throw new Error('Expected a parameter-driven Animation Layer runtime.');
    new Function('window', 'document', script)(mockWindow, mockDocument);
    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      step: (dtMs: number) => boolean;
    };

    expect(api.setParameter(machine.id, 'param-layer-weight', 0)).toBe(true);
    api.step(500);
    const zeroWeightPose = style.transform;
    expect(api.setParameter(machine.id, 'param-layer-weight', 5)).toBe(true);
    const halfWeightPose = style.transform;
    expect(api.setParameter(machine.id, 'param-layer-weight', 10)).toBe(true);
    const fullWeightPose = style.transform;

    expect(zeroWeightPose).toBe('');
    expect(halfWeightPose).not.toBe(zeroWeightPose);
    expect(fullWeightPose).not.toBe(halfWeightPose);
    expect(fullWeightPose).not.toBe(zeroWeightPose);
  });

  it('smooths native Animation Layer weights and retargets from the current influence', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      layer: { weight: 0.8, weightParameterId: 'param-speed', weightTransitionMs: 400, weightEasing: 'linear' },
    };
    const initial = createStateMachineRuntimeState(machine);
    expect(initial.layerWeight).toBeCloseTo(0.4, 5);

    const started = stepStateMachine(machine, initial, [fixture.slow, fixture.fast], 0, {
      parameters: { 'param-speed': 10 },
    }).nextState;
    expect(started.layerWeight).toBeCloseTo(0.4, 5);
    expect(started.activeLayerWeightTransition?.toWeight).toBeCloseTo(0.8, 5);

    const halfway = stepStateMachine(machine, started, [fixture.slow, fixture.fast], 200).nextState;
    expect(halfway.layerWeight).toBeCloseTo(0.6, 5);

    const retargeted = stepStateMachine(machine, halfway, [fixture.slow, fixture.fast], 0, {
      parameters: { 'param-speed': 0 },
    }).nextState;
    expect(retargeted.layerWeight).toBeCloseTo(0.6, 5);
    expect(retargeted.activeLayerWeightTransition?.fromWeight).toBeCloseTo(0.6, 5);
    expect(retargeted.activeLayerWeightTransition?.toWeight).toBeCloseTo(0, 5);

    const retargetHalfway = stepStateMachine(machine, retargeted, [fixture.slow, fixture.fast], 200).nextState;
    expect(retargetHalfway.layerWeight).toBeCloseTo(0.3, 5);
    const completed = stepStateMachine(machine, retargetHalfway, [fixture.slow, fixture.fast], 200).nextState;
    expect(completed.layerWeight).toBe(0);
    expect(completed.activeLayerWeightTransition).toBeNull();
  });

  it('smooths exported Live Preview layer weight and preserves continuity when retargeted', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-layer-weight', name: 'Layer Weight', type: 'number', defaultValue: 10, min: 0, max: 10 },
      ],
      layer: {
        weight: 1,
        weightParameterId: 'param-layer-weight',
        weightTransitionMs: 400,
        weightEasing: 'linear',
      },
    };
    const project = { ...fixture.project, stateMachines: [machine] };
    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: false }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    const script = buildLivePreviewStateMachineScript(project, fixture.page);
    if (!script) throw new Error('Expected a smoothed Animation Layer runtime.');
    new Function('window', 'document', script)(mockWindow, mockDocument);
    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      step: (dtMs: number) => boolean;
      getSnapshots: () => Array<{ layerWeight: number; layerWeightTarget: number; layerWeightTransitionProgress: number | null }>;
    };

    api.step(100);
    const fullWeightPose = style.transform;
    expect(api.setParameter(machine.id, 'param-layer-weight', 0)).toBe(true);
    expect(style.transform).toBe(fullWeightPose);
    api.step(100);
    const threeQuarterPose = style.transform;
    expect(api.getSnapshots()[0]?.layerWeight).toBeCloseTo(0.75, 3);
    expect(threeQuarterPose).not.toBe(fullWeightPose);

    api.step(100);
    const halfwayPose = style.transform;
    expect(api.getSnapshots()[0]?.layerWeight).toBeCloseTo(0.5, 3);
    expect(halfwayPose).not.toBe(threeQuarterPose);

    expect(api.setParameter(machine.id, 'param-layer-weight', 10)).toBe(true);
    expect(style.transform).toBe(halfwayPose);
    expect(api.getSnapshots()[0]?.layerWeightTransitionProgress).toBe(0);
    api.step(100);
    expect(api.getSnapshots()[0]?.layerWeight).toBeCloseTo(0.625, 3);
    api.step(100);
    expect(api.getSnapshots()[0]?.layerWeight).toBeCloseTo(0.75, 3);
    api.step(100);
    api.step(100);
    expect(api.getSnapshots()[0]?.layerWeight).toBeCloseTo(1, 3);
    expect(buildReactStateMachineHookSource()).toContain('stepInstanceLayerWeight');
  });

  it('keeps Page Animation Layer masks valid when a rig bone or rig is deleted', () => {
    const fixture = createBlendFixture();
    const childNode = {
      ...createRectNode(1),
      id: 'cleanup-mask-child-node',
      name: 'Cleanup Mask Child',
      x: 200,
      y: 80,
      width: 40,
      height: 30,
    };
    const rig: RigDefinition = {
      id: 'rig-cleanup-mask',
      name: 'Cleanup Mask Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-root',
      rootAnchor: { x: 0, y: 0 },
      bones: [
        {
          id: 'bone-root',
          name: 'Root',
          parentBoneId: null,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'free' },
          capabilities: {},
        },
        {
          id: 'bone-child',
          name: 'Child',
          parentBoneId: 'bone-root',
          attachRatio: 1,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'free' },
          capabilities: {},
        },
      ],
      bindings: [{
        id: 'cleanup-mask-binding',
        kind: 'rigid',
        boneId: 'bone-child',
        targetNodeId: childNode.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
      }],
    };
    const pageWithRig = {
      ...fixture.page,
      document: { ...fixture.document, nodes: [...fixture.document.nodes, childNode], rigs: [rig] },
    };
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      layer: { weight: 0.8, priority: 16, boneMask: { [rig.id]: ['bone-root', 'bone-child'] } },
    };
    const project = {
      ...fixture.project,
      pages: fixture.project.pages.map((page) => page.id === pageWithRig.id ? pageWithRig : page),
      stateMachines: [machine],
    };
    const address = {
      projectId: project.metadata.id,
      owner: { kind: 'page' as const, id: pageWithRig.id },
      documentId: pageWithRig.document.id,
    };

    const afterBoneDelete = editorReducer(createEditorState(project), {
      type: 'update-rig',
      address,
      rig: { ...rig, bones: rig.bones.filter((bone) => bone.id !== 'bone-child'), bindings: [], updatedAt: NOW },
    });
    expect(afterBoneDelete.project.stateMachines?.[0]?.layer?.boneMask).toEqual({
      [rig.id]: ['bone-root'],
    });
    expect(validateProject(afterBoneDelete.project).ok).toBe(true);

    const afterRigDelete = editorReducer(afterBoneDelete, {
      type: 'delete-rig',
      address,
      rigId: rig.id,
    });
    expect(afterRigDelete.project.stateMachines?.[0]?.layer?.boneMask).toEqual({});
    expect(validateProject(afterRigDelete.project).ok).toBe(true);
  });

  it('cleans Bone Mask references after rig/bone edits without unmasking remaining rigs', () => {
    const fixture = createBlendFixture();
    const layerMachine: AnimationStateMachine = {
      ...fixture.machine,
      layer: {
        weight: 0.7,
        priority: 12,
        boneMask: {
          'rig-upper': ['bone-root', 'bone-child'],
          'rig-lower': ['bone-foot'],
        },
      },
    };
    const machines = [layerMachine];
    const rigUpper = {
      id: 'rig-upper',
      bones: [{ id: 'bone-child' }],
    };
    const rigLower = {
      id: 'rig-lower',
      bones: [{ id: 'bone-foot' }],
    };

    const afterBoneDelete = cleanupStateMachinesForRigReferences(
      machines,
      [rigUpper, rigLower],
      NOW,
      fixture.page.id,
    );
    expect(afterBoneDelete?.[0]?.layer?.boneMask).toEqual({
      'rig-upper': ['bone-child'],
      'rig-lower': ['bone-foot'],
    });
    expect(afterBoneDelete?.[0]?.updatedAt).toBe(NOW);

    const afterRigDelete = cleanupStateMachinesForRigReferences(
      afterBoneDelete,
      [rigUpper],
      NOW,
      fixture.page.id,
    );
    expect(afterRigDelete?.[0]?.layer?.boneMask).toEqual({
      'rig-upper': ['bone-child'],
    });

    const afterAllRigDelete = cleanupStateMachinesForRigReferences(
      afterRigDelete,
      [],
      NOW,
      fixture.page.id,
    );
    expect(afterAllRigDelete?.[0]?.layer?.boneMask).toEqual({});
    expect(cleanupStateMachinesForRigReferences(machines, [rigUpper, rigLower], NOW, 'another-page')).toBe(machines);
    expect(cleanupStateMachinesForRigReferences(machines, [
      { id: 'rig-upper', bones: [{ id: 'bone-root' }, { id: 'bone-child' }] },
      rigLower,
    ], NOW, fixture.page.id)).toBe(machines);
  });

  it('validates a numeric blend parameter, unique clips, and ascending thresholds', () => {
    const fixture = createBlendFixture();
    expect(validateProject(fixture.project).ok).toBe(true);

    const wrongParameter = {
      ...fixture.machine,
      parameters: [{ id: 'param-speed', name: 'Speed', type: 'boolean' as const, defaultValue: false }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [wrongParameter] }).ok).toBe(false);

    const duplicateThreshold = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend1D: {
          ...fixture.machine.states[0].blend1D!,
          entries: [
            { id: 'entry-a', clipId: fixture.slow.id, threshold: 5 },
            { id: 'entry-b', clipId: fixture.fast.id, threshold: 5 },
          ],
        },
      }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [duplicateThreshold] }).ok).toBe(false);

    const outOfRangeThreshold = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend1D: {
          ...fixture.machine.states[0].blend1D!,
          entries: [
            { id: 'entry-low', clipId: fixture.slow.id, threshold: 0 },
            { id: 'entry-high', clipId: fixture.fast.id, threshold: 11 },
          ],
        },
      }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [outOfRangeThreshold] }).ok).toBe(false);

    expect(validateProject({
      ...fixture.project,
      animations: [fixture.slow],
    }).ok).toBe(false);
  });

  it('preserves the current clip when converting to Blend and inserts new clips inside the usable range', () => {
    const fixture = createBlendFixture();
    const parameter = fixture.machine.parameters[0];
    if (parameter.type !== 'number') throw new Error('Expected Number parameter.');
    const clips = [
      { id: fixture.slow.id, name: fixture.slow.name, durationMs: fixture.slow.durationMs },
      { id: fixture.fast.id, name: fixture.fast.name, durationMs: fixture.fast.durationMs },
      { id: 'clip-third', name: 'clip-third', durationMs: 1500 },
    ];

    const initial = createInitialBlend(parameter, clips, fixture.fast.id);
    expect(initial.entries.map((entry) => entry.clipId)).toEqual([fixture.fast.id, fixture.slow.id]);
    expect(getNextBlend1DThreshold(parameter, initial.entries)).toBeCloseTo(5, 5);
    expect(getNextBlend1DThreshold(parameter, [
      ...initial.entries,
      { id: 'entry-middle', clipId: 'clip-third', threshold: 5 },
    ])).toBeCloseTo(2.5, 5);
  });

  it('fits existing Blend thresholds when the Number parameter range is narrowed', () => {
    const fixture = createBlendFixture();
    const next = updateParameterInMachine(fixture.machine, 'param-speed', { min: 4, max: 6 });
    expect(next.states[0].blend1D?.entries.map((entry) => entry.threshold)).toEqual([4, 6]);
    expect(validateProject({ ...fixture.project, stateMachines: [next] }).ok).toBe(true);
  });

  it('remaps thresholds when a Blend State switches to a Number parameter with a different range', () => {
    const fixture = createBlendFixture();
    const parameter = {
      id: 'param-weight',
      name: 'Weight',
      type: 'number' as const,
      defaultValue: 30,
      min: 20,
      max: 40,
    };
    const entries = fitBlendEntriesToNumberParameter(
      fixture.machine.states[0].blend1D!.entries,
      parameter,
    );
    expect(entries?.map((entry) => entry.threshold)).toEqual([20, 40]);
    expect(entries?.every((entry, index) =>
      index === 0 || entry.threshold > entries[index - 1].threshold
    )).toBe(true);
  });

  it('recovers valid Blend entries when another entry is malformed', () => {
    const fixture = createBlendFixture();
    const brokenMachine = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend1D: {
          parameterId: 'param-speed',
          entries: [
            { id: 'entry-slow', clipId: fixture.slow.id, threshold: 0 },
            { id: 'entry-missing', clipId: 'missing-clip', threshold: 5 },
            { id: 'entry-fast', clipId: fixture.fast.id, threshold: 10 },
          ],
        },
      }],
    };
    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [brokenMachine],
    }, { now: NOW });
    const recoveredProject = recovered.project as typeof fixture.project;
    const recoveredState = recoveredProject.stateMachines[0].states[0];
    expect(recovered.report.recovered).toBe(true);
    expect(recoveredState.blend1D?.entries.map((entry) => entry.clipId)).toEqual([
      fixture.slow.id,
      fixture.fast.id,
    ]);
  });

  it('falls back to a surviving clip instead of Rest Pose when fewer than two Blend entries survive recovery', () => {
    const fixture = createBlendFixture();
    const brokenMachine = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend1D: {
          parameterId: 'param-speed',
          entries: [
            { id: 'entry-slow', clipId: fixture.slow.id, threshold: 0 },
            { id: 'entry-missing', clipId: 'missing-clip', threshold: 5 },
          ],
        },
      }],
    };
    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [brokenMachine],
    }, { now: NOW });
    const recoveredProject = recovered.project as typeof fixture.project;
    const recoveredState = recoveredProject.stateMachines[0].states[0];
    expect(recoveredState.blend1D).toBeUndefined();
    expect(recoveredState.clipId).toBe(fixture.slow.id);
  });

  it('recovers a single valid clip when the Blend parameter reference is malformed', () => {
    const fixture = createBlendFixture();
    const brokenMachine = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        clipId: null,
        blend1D: {
          parameterId: '',
          entries: [
            { id: 'entry-slow', clipId: fixture.slow.id, threshold: 0 },
          ],
        },
      }],
    };
    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [brokenMachine],
    }, { now: NOW });
    const recoveredProject = recovered.project as typeof fixture.project;
    const recoveredState = recoveredProject.stateMachines[0].states[0];
    expect(recovered.report.recovered).toBe(true);
    expect(recoveredState.blend1D).toBeUndefined();
    expect(recoveredState.clipId).toBe(fixture.slow.id);
  });

  it('keeps Blend state poses and their parameter snapshots when a standalone transition is interrupted', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-go', name: 'Go', type: 'boolean', defaultValue: false },
        { id: 'param-interrupt', name: 'Interrupt', type: 'boolean', defaultValue: false },
      ],
      states: [
        ...fixture.machine.states,
        {
          id: 'state-destination',
          name: 'Destination',
          clipId: fixture.slow.id,
          speed: 1,
          playbackMode: 'once',
        },
        {
          id: 'state-final',
          name: 'Final',
          clipId: fixture.fast.id,
          speed: 1,
          playbackMode: 'once',
        },
      ],
      transitions: [
        {
          id: 'transition-blend-to-destination',
          fromStateId: 'state-blend',
          toStateId: 'state-destination',
          priority: 1,
          hasExitTime: false,
          durationMs: 1000,
          easing: 'linear',
          interruptionPolicy: 'any',
          conditions: [{ id: 'condition-go', parameterId: 'param-go', op: 'isTrue' }],
        },
        {
          id: 'transition-interrupt-to-final',
          fromStateId: STATE_MACHINE_ANY_STATE_ID,
          toStateId: 'state-final',
          priority: 10,
          hasExitTime: false,
          durationMs: 1000,
          easing: 'linear',
          interruptionPolicy: 'none',
          conditions: [{ id: 'condition-interrupt', parameterId: 'param-interrupt', op: 'isTrue' }],
        },
      ],
    };
    const initial = createStateMachineRuntimeState(machine);
    const firstStep = stepStateMachine(machine, initial, [fixture.slow, fixture.fast], 200, {
      parameters: { 'param-go': true },
    });
    expect(firstStep.nextState.activeTransition?.fromStateId).toBe('state-blend');
    const interrupted = stepStateMachine(
      machine,
      firstStep.nextState,
      [fixture.slow, fixture.fast],
      200,
      { parameters: { 'param-speed': 10, 'param-interrupt': true } },
    );
    const descriptor = interrupted.nextState.activeTransition?.fromInterruptedBlend;
    expect(descriptor?.fromStateId).toBe('state-blend');
    expect(descriptor?.fromParameters?.['param-speed']).toBe(5);
    expect(descriptor?.toStateId).toBe('state-destination');
    expect(descriptor?.toParameters?.['param-speed']).toBe(5);
    expect(interrupted.nextState.parameters['param-speed']).toBe(10);

    const evaluated = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      machine,
      interrupted.nextState,
      0,
    );
    // Source Blend at Speed 5 is x=165 at 20% of the shared timeline.
    // Its cross-fade to Destination (x=110) is 20% complete: 165 -> 110 = 154.
    expect(evaluated.poses[fixture.node.id]?.x).toBeCloseTo(154, 5);
  });

  it('blends neighboring clip poses at the Number parameter and synchronizes different clip durations', () => {
    const fixture = createBlendFixture();
    const initial = createStateMachineRuntimeState(fixture.machine);
    const runtime = {
      ...initial,
      activeStateTimeMs: 1000,
      parameters: { 'param-speed': 5 },
    };
    const result = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      fixture.machine,
      runtime,
      0,
    );

    // At 50% of the shared 2000ms state timeline:
    // clip-slow samples at 500ms => 125; clip-fast at 1000ms => 250.
    // The 5 value sits halfway between thresholds 0 and 10 => 187.5.
    expect(result.poses[fixture.node.id]?.x).toBeCloseTo(187.5, 5);
    expect(result.nextState.activeStateId).toBe('state-blend');
  });

  it('compiles all Blend State clips into Live Preview and React runtime payloads', () => {
    const fixture = createBlendFixture();
    const payloads = compilePageStateMachinesPayload(fixture.project, fixture.page);
    expect(payloads).toHaveLength(1);
    expect(payloads[0].states[0].clipId).toBeNull();
    expect(payloads[0].states[0].blend1D?.parameterId).toBe('param-speed');
    expect(payloads[0].states[0].blend1D?.entries).toHaveLength(2);
    expect(Object.keys(payloads[0].clips).sort()).toEqual(['clip-fast', 'clip-slow']);

    const previewScript = buildLivePreviewStateMachineScript(fixture.project, fixture.page);
    const reactHook = buildReactStateMachineHookSource();
    expect(previewScript).toContain('sampleStateVisualPose');
    expect(previewScript).toContain('resolveBlendPair');
    expect(reactHook).toContain('sampleStateVisualPose');
    expect(reactHook).toContain('resolveBlendPair');
  });

  it('runs the exported preview runtime and updates the Blend State when its Number parameter changes', () => {
    const fixture = createBlendFixture();
    const script = buildLivePreviewStateMachineScript(fixture.project, fixture.page);
    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    expect(script).not.toBeNull();
    if (!script) throw new Error('Expected a compiled Blend State runtime script.');
    const runner = new Function('window', 'document', script);
    runner(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
    };
    expect(api.setParameter(fixture.machine.id, 'param-speed', 10)).toBe(true);
    expect(style.transform).toContain('translate(100px, 0px)');
  });

  it('keeps legacy states in Override mode and emits explicit base-relative Additive layers', () => {
    const fixture = createBlendFixture();
    const legacyEvaluation = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      fixture.machine,
      {
        ...createStateMachineRuntimeState(fixture.machine),
        activeStateTimeMs: 1000,
        parameters: { 'param-speed': 5 },
      },
      0,
    );
    expect(legacyEvaluation.layers[0]?.blendMode).toBe('override');
    expect(legacyEvaluation.layers[0]?.coordinateSpace).toBe('absolute');
    expect(legacyEvaluation.layers[0]?.poses[fixture.node.id]?.x).toBeCloseTo(187.5, 5);

    const additiveMachine: AnimationStateMachine = {
      ...fixture.machine,
      states: fixture.machine.states.map((state) => ({ ...state, blendMode: 'additive' })),
    };
    const additiveEvaluation = evaluateStateMachineOnDocument(
      fixture.document,
      [fixture.slow, fixture.fast],
      additiveMachine,
      {
        ...createStateMachineRuntimeState(additiveMachine),
        activeStateTimeMs: 1000,
        parameters: { 'param-speed': 5 },
      },
      0,
    );
    expect(additiveEvaluation.layers[0]?.blendMode).toBe('additive');
    expect(additiveEvaluation.layers[0]?.coordinateSpace).toBe('delta');
    expect(additiveEvaluation.layers[0]?.poses[fixture.node.id]?.x).toBeCloseTo(87.5, 5);
    expect(additiveEvaluation.poses[fixture.node.id]?.x).toBeCloseTo(187.5, 5);
  });

  it('executes Additive State mode in the exported Live Preview runtime over the canonical base rotation', () => {
    const fixture = createBlendFixture();
    const node = { ...fixture.node, rotation: 30 };
    const document = { ...fixture.document, nodes: [node] };
    const page = { ...fixture.page, document };
    const additiveClips: AnimationClip[] = [fixture.slow, fixture.fast].map((clip) => ({
      ...clip,
      tracks: [
        ...clip.tracks,
        {
          id: `${clip.id}-rotation`,
          targetNodeId: node.id,
          property: 'rotation',
          keyframes: [
            { id: `${clip.id}-rotation-0`, timeMs: 0, value: 60, easing: 'linear' },
            { id: `${clip.id}-rotation-end`, timeMs: clip.durationMs, value: 60, easing: 'linear' },
          ],
        },
      ],
    }));
    const additiveMachine: AnimationStateMachine = {
      ...fixture.machine,
      states: fixture.machine.states.map((state) => ({ ...state, blendMode: 'additive' })),
    };
    const project = {
      ...fixture.project,
      pages: fixture.project.pages.map((candidate) => candidate.id === page.id ? page : candidate),
      animations: additiveClips,
      stateMachines: [additiveMachine],
    };
    const payload = compilePageStateMachinesPayload(project, page);
    expect(payload[0]?.states[0]?.blendMode).toBe('additive');

    const script = buildLivePreviewStateMachineScript(project, page);
    expect(script).toContain('convertPoseToAdditiveDelta');
    expect(script).toContain('activeBlendMode');
    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    if (!script) throw new Error('Expected an exported Additive State runtime script.');
    new Function('window', 'document', script)(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      getSnapshots: () => Array<{ activeBlendMode: string }>;
    };
    expect(api.getSnapshots()[0]?.activeBlendMode).toBe('additive');
    expect(style.transform).toContain('rotate(60deg)');
    expect(api.setParameter(additiveMachine.id, 'param-speed', 10)).toBe(true);
    expect(style.transform).toContain('translate(100px, 0px)');
    expect(style.transform).toContain('rotate(60deg)');
  });

  it('recovers an invalid state blend mode to the legacy Override default', () => {
    const fixture = createBlendFixture();
    const invalidMachine = {
      ...fixture.machine,
      states: [{ ...fixture.machine.states[0], blendMode: 'multiply' }],
    };
    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [invalidMachine],
    }, { now: NOW });
    const recoveredMachine = (recovered.project as typeof fixture.project).stateMachines[0];
    expect(recovered.report.recovered).toBe(true);
    expect(recoveredMachine.states[0].blendMode).toBeUndefined();
    expect(validateProject({
      ...(recovered.project as typeof fixture.project),
    }).ok).toBe(true);
  });

  it('completes exported State Machine transitions immediately when reduced motion disables the frame loop', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-go', name: 'Go', type: 'boolean', defaultValue: false },
      ],
      states: [
        ...fixture.machine.states,
        {
          id: 'state-destination',
          name: 'Destination',
          clipId: fixture.slow.id,
          speed: 1,
          playbackMode: 'once',
        },
      ],
      transitions: [{
        id: 'transition-to-destination',
        fromStateId: 'state-blend',
        toStateId: 'state-destination',
        priority: 0,
        hasExitTime: false,
        durationMs: 250,
        easing: 'linear',
        interruptionPolicy: 'none',
        conditions: [{ id: 'condition-go', parameterId: 'param-go', op: 'isTrue' }],
      }],
    };
    const project = { ...fixture.project, stateMachines: [machine] };
    const script = buildLivePreviewStateMachineScript(project, fixture.page);
    const element = {
      style: {} as Record<string, string>,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    expect(script).not.toBeNull();
    if (!script) throw new Error('Expected a compiled State Machine runtime script.');
    new Function('window', 'document', script)(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      getSnapshots: () => Array<{ activeStateName: string; transition: unknown }>;
    };
    expect(api.setParameter(machine.id, 'param-go', true)).toBe(true);
    expect(api.getSnapshots()[0]?.activeStateName).toBe('Destination');
    expect(api.getSnapshots()[0]?.transition).toBeNull();
  });

  it('executes persisted procedural IK in Live Preview and matches the native evaluator pose', () => {
    const fixture = createBlendFixture();
    const rigDraft: RigDefinition = {
      id: 'rig-machine-ik',
      name: 'Machine IK Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-upper',
      rootAnchor: { x: 0, y: 0, pinned: true },
      bones: [
        {
          id: 'bone-upper',
          name: 'Upper',
          parentBoneId: null,
          attachRatio: 1,
          joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
          capabilities: { rigid: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 100, scaleX: 1, scaleY: 1 },
        },
        {
          id: 'bone-lower',
          name: 'Lower',
          parentBoneId: 'bone-upper',
          attachRatio: 1,
          joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
          capabilities: { rigid: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 50, scaleX: 1, scaleY: 1 },
        },
      ],
      bindings: [],
    };
    const rig: RigDefinition = {
      ...rigDraft,
      bindings: [createRigidBoneBinding(rigDraft, 'bone-upper', fixture.node)],
    };
    const document = { ...fixture.document, rigs: [rig] };
    const page = { ...fixture.page, document };
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'ik-target-x', name: 'IK Target X', type: 'number', defaultValue: 100, min: -200, max: 200 },
        { id: 'ik-target-y', name: 'IK Target Y', type: 'number', defaultValue: 100, min: -200, max: 200 },
      ],
      ikConstraints: [{
        id: 'ik-arm',
        name: 'Arm Reach',
        rigId: rig.id,
        endEffectorBoneId: 'bone-lower',
        targetXParameterId: 'ik-target-x',
        targetYParameterId: 'ik-target-y',
        enabled: true,
        chainLength: 2,
        maxIterations: 32,
        tolerancePx: 0.5,
        damping: 0.85,
        weight: 1,
      }],
    };
    const project = {
      ...fixture.project,
      pages: fixture.project.pages.map((candidate) => candidate.id === page.id ? page : candidate),
      stateMachines: [machine],
    };
    const runtime = {
      ...createStateMachineRuntimeState(machine),
      parameters: { 'param-speed': 5, 'ik-target-x': 100, 'ik-target-y': 100 },
    };
    const native = evaluateStateMachineOnDocument(document, fixture.project.animations, machine, runtime, 0);
    const nativeWorldRotation = native.rigs.resultsByRigId[rig.id]?.bonesById['bone-upper']?.worldRotationDeg;
    expect(nativeWorldRotation).toBeDefined();
    expect(Math.abs(nativeWorldRotation ?? 0)).toBeGreaterThan(1);

    const payload = compilePageStateMachinesPayload(project, page);
    expect(payload[0]?.ikConstraints).toHaveLength(1);
    expect(payload[0]?.ikConstraints?.[0]?.rigId).toBe(rig.id);
    const script = buildLivePreviewStateMachineScript(project, page);
    expect(script).toContain('solveMachineIkConstraint');
    expect(buildReactStateMachineHookSource()).toContain('solveMachineIkConstraint');

    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    if (!script) throw new Error('Expected an exported State Machine IK runtime script.');
    new Function('window', 'document', script)(mockWindow, mockDocument);
    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: number) => boolean;
    };
    expect(api.setParameter(machine.id, 'ik-target-x', 100)).toBe(true);
    expect(api.setParameter(machine.id, 'ik-target-y', 100)).toBe(true);
    const exportedRotation = /rotate\(([-\d.]+)deg\)/.exec(style.transform);
    expect(exportedRotation).not.toBeNull();
    if (!exportedRotation || nativeWorldRotation === undefined) {
      throw new Error('Expected a computed, exported IK rotation.');
    }
    expect(Number(exportedRotation[1])).toBeCloseTo(nativeWorldRotation, 1);
  });

  it('removes an IK constraint when either bound Number parameter is deleted', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'ik-target-x', name: 'IK Target X', type: 'number', defaultValue: 10 },
        { id: 'ik-target-y', name: 'IK Target Y', type: 'number', defaultValue: 20 },
      ],
      ikConstraints: [{
        id: 'ik-arm',
        name: 'Arm Reach',
        rigId: 'rig-arm',
        endEffectorBoneId: 'bone-hand',
        targetXParameterId: 'ik-target-x',
        targetYParameterId: 'ik-target-y',
      }],
    };
    expect(removeParameterFromMachine(machine, 'ik-target-x').ikConstraints).toBeUndefined();
  });

  it('downgrades a blend state safely when clip deletion leaves fewer than two entries', () => {
    const fixture = createBlendFixture();
    const next = cleanupStateMachinesForClips(
      [fixture.machine],
      [fixture.fast],
      NOW,
    );
    expect(next?.[0].states[0].blend1D).toBeUndefined();
    expect(next?.[0].states[0].clipId).toBe(fixture.fast.id);
  });

  it('downgrades a Blend State to its first clip when its Number parameter is removed', () => {
    const fixture = createBlendFixture();
    const next = removeParameterFromMachine(fixture.machine, 'param-speed');
    expect(next.states[0].blend1D).toBeUndefined();
    expect(next.states[0].clipId).toBe(fixture.slow.id);
    expect(validateProject({ ...fixture.project, stateMachines: [next] }).ok).toBe(true);
  });
});


describe('Native 2D Blend Space', () => {
  function createBlend2DFixture() {
    const fixture = createBlendFixture();
    const up: AnimationClip = {
      ...fixture.slow,
      id: 'clip-up',
      name: 'Up',
      tracks: [{
        id: 'track-clip-up',
        targetNodeId: fixture.node.id,
        property: 'x',
        keyframes: [
          { id: 'kf-up-start', timeMs: 0, value: 300, easing: 'linear' },
          { id: 'kf-up-end', timeMs: 1000, value: 400, easing: 'linear' },
        ],
      }],
    };
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'param-depth', name: 'Depth', type: 'number', defaultValue: 0, min: 0, max: 10 },
      ],
      states: [{
        ...fixture.machine.states[0],
        clipId: null,
        blend1D: undefined,
        blend2D: {
          parameterXId: 'param-speed',
          parameterYId: 'param-depth',
          entries: [
            { id: 'point-origin', clipId: fixture.slow.id, x: 0, y: 0 },
            { id: 'point-right', clipId: fixture.fast.id, x: 10, y: 0 },
            { id: 'point-up', clipId: up.id, x: 0, y: 10 },
          ],
        },
      }],
    };
    const clips = [fixture.slow, fixture.fast, up];
    const project = {
      ...fixture.project,
      animations: clips,
      stateMachines: [machine],
    };
    return { ...fixture, up, clips, machine, project };
  }

  it('persists recovered Blend 2D point clamps even when no points are removed', () => {
    const fixture = createBlend2DFixture();
    const brokenMachine: AnimationStateMachine = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend2D: {
          ...fixture.machine.states[0].blend2D!,
          entries: fixture.machine.states[0].blend2D!.entries.map((entry, index) =>
            index === 0 ? { ...entry, x: -5, y: 5 } : entry,
          ),
        },
      }],
    };
    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [brokenMachine],
    }, { now: NOW });
    const recoveredProject = recovered.project as typeof fixture.project;
    const recoveredBlend = recoveredProject.stateMachines[0].states[0].blend2D;
    expect(recovered.report.recovered).toBe(true);
    expect(recoveredBlend?.entries).toHaveLength(3);
    expect(recoveredBlend?.entries[0]).toMatchObject({ x: 0, y: 5 });
    expect(validateProject(recoveredProject).ok).toBe(true);
  });

  it('validates two distinct Number axes and at least three unique 2D clip points', () => {
    const fixture = createBlend2DFixture();
    expect(validateProject(fixture.project).ok).toBe(true);

    const duplicatePointMachine: AnimationStateMachine = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend2D: {
          ...fixture.machine.states[0].blend2D!,
          entries: [
            ...fixture.machine.states[0].blend2D!.entries,
            { id: 'point-duplicate', clipId: 'clip-extra', x: 10, y: 0 },
          ],
        },
      }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [duplicatePointMachine] }).ok).toBe(false);

    const sameAxisMachine: AnimationStateMachine = {
      ...fixture.machine,
      states: [{
        ...fixture.machine.states[0],
        blend2D: {
          ...fixture.machine.states[0].blend2D!,
          parameterYId: 'param-speed',
        },
      }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [sameAxisMachine] }).ok).toBe(false);
  });

  it('creates a valid 2D Blend Space from two Number axes and three clips', () => {
    const fixture = createBlend2DFixture();
    const parameterX = fixture.machine.parameters.find((parameter) => parameter.id === 'param-speed');
    const parameterY = fixture.machine.parameters.find((parameter) => parameter.id === 'param-depth');
    if (parameterX?.type !== 'number' || parameterY?.type !== 'number') {
      throw new Error('Expected two numeric parameters in the Blend 2D fixture.');
    }
    const blend = createInitialBlend2D(parameterX, parameterY, [
      fixture.slow,
      fixture.fast,
      fixture.up,
    ], fixture.fast.id);
    expect(blend.parameterXId).toBe(parameterX.id);
    expect(blend.parameterYId).toBe(parameterY.id);
    expect(blend.entries).toHaveLength(3);
    expect(blend.entries.map((entry) => entry.clipId)).toContain(fixture.fast.id);
    expect(new Set(blend.entries.map((entry) => `${entry.x}|${entry.y}`)).size).toBe(3);
  });

  it('resolves exact-point selection and deterministic normalized inverse-distance weights', () => {
    const fixture = createBlend2DFixture();
    const blend = fixture.machine.states[0].blend2D!;
    const exact = resolveBlend2DWeights(
      blend,
      fixture.machine.parameters,
      { 'param-speed': 10, 'param-depth': 0 },
    );
    expect(exact).toHaveLength(1);
    expect(exact[0].entry.clipId).toBe(fixture.fast.id);
    expect(exact[0].weight).toBe(1);

    const between = resolveBlend2DWeights(
      blend,
      fixture.machine.parameters,
      { 'param-speed': 5, 'param-depth': 0 },
    );
    expect(between).toHaveLength(3);
    expect(between[0].weight).toBeCloseTo(between[1].weight, 6);
    expect(between.reduce((sum, item) => sum + item.weight, 0)).toBeCloseTo(1, 8);
    expect(between.every((item) => Number.isFinite(item.weight) && item.weight >= 0)).toBe(true);
  });

  it('evaluates exact points on the shared max-clip normalized timeline', () => {
    const fixture = createBlend2DFixture();
    const fastPoint = evaluateStateMachineOnDocument(
      fixture.document,
      fixture.clips,
      fixture.machine,
      {
        ...createStateMachineRuntimeState(fixture.machine),
        activeStateTimeMs: 2000,
        parameters: { 'param-speed': 10, 'param-depth': 0 },
      },
      0,
    );
    expect(fastPoint.poses[fixture.node.id]?.x).toBeCloseTo(300, 5);

    // At the slow point, t=1000ms is 50% of the 2000ms shared space duration,
    // even though the selected slow clip itself is only 1000ms long.
    const slowPointHalfway = evaluateStateMachineOnDocument(
      fixture.document,
      fixture.clips,
      fixture.machine,
      {
        ...createStateMachineRuntimeState(fixture.machine),
        activeStateTimeMs: 1000,
        parameters: { 'param-speed': 0, 'param-depth': 0 },
      },
      0,
    );
    expect(slowPointHalfway.poses[fixture.node.id]?.x).toBeCloseTo(125, 5);
  });

  it('keeps non-exact 2D weights and shared timeline aligned between native evaluator and Live Preview', () => {
    const fixture = createBlend2DFixture();
    const runtimeState = {
      ...createStateMachineRuntimeState(fixture.machine),
      activeStateTimeMs: 1000,
      parameters: { 'param-speed': 5, 'param-depth': 5 },
    };
    const native = evaluateStateMachineOnDocument(
      fixture.document,
      fixture.clips,
      fixture.machine,
      runtimeState,
      0,
    );
    const expectedX = native.poses[fixture.node.id]?.x;
    expect(expectedX).toBeCloseTo(241.667, 3);

    const script = buildLivePreviewStateMachineScript(fixture.project, fixture.page);
    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    if (!script) throw new Error('Expected an exported Blend 2D runtime script.');
    new Function('window', 'document', script)(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      step: (dtMs: number) => boolean;
      getSnapshots: () => Array<{ activeStateTimeMs: number }>;
    };
    expect(api.setParameter(fixture.machine.id, 'param-speed', 5)).toBe(true);
    expect(api.setParameter(fixture.machine.id, 'param-depth', 5)).toBe(true);
    for (let tick = 0; tick < 10; tick += 1) api.step(100);
    expect(api.getSnapshots()[0]?.activeStateTimeMs).toBe(1000);

    const translate = /translate\(([-\d.]+)px/.exec(style.transform);
    expect(translate).not.toBeNull();
    if (!translate || expectedX === undefined) throw new Error('Expected a finite in-between 2D pose.');
    const exportedX = fixture.node.x + Number(translate[1]);
    expect(exportedX).toBeCloseTo(expectedX, 2);
  });
  it('blends 2D bone tracks in pre-FK joint space before evaluating the rig once', () => {
    const fixture = createBlend2DFixture();
    const rigDraft: RigDefinition = {
      id: 'rig-blend-2d',
      name: '2D Blend Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-root',
      rootAnchor: { x: 0, y: 0, pinned: true },
      bones: [{
        id: 'bone-root',
        name: 'Root',
        parentBoneId: null,
        attachRatio: 1,
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60, scaleX: 1, scaleY: 1 },
      }],
      bindings: [],
    };
    const rig: RigDefinition = {
      ...rigDraft,
      bindings: [createRigidBoneBinding(rigDraft, 'bone-root', fixture.node)],
    };
    const document = { ...fixture.document, rigs: [rig] };
    const withBoneRotation = (clip: AnimationClip, rotationDeg: number): AnimationClip => ({
      ...clip,
      boneTracks: [{
        id: `bone-track-${clip.id}`,
        rigId: rig.id,
        boneId: 'bone-root',
        keyframes: [
          { id: `bone-kf-start-${clip.id}`, timeMs: 0, pose: { rotationDeg }, easing: 'linear' },
          { id: `bone-kf-end-${clip.id}`, timeMs: clip.durationMs, pose: { rotationDeg }, easing: 'linear' },
        ],
      }],
    });
    const clips = [
      withBoneRotation(fixture.slow, 0),
      withBoneRotation(fixture.fast, 90),
      withBoneRotation(fixture.up, 180),
    ];
    const result = evaluateStateMachineOnDocument(
      document,
      clips,
      fixture.machine,
      {
        ...createStateMachineRuntimeState(fixture.machine),
        activeStateTimeMs: 2000,
        parameters: { 'param-speed': 5, 'param-depth': 0 },
      },
      0,
    );
    const blendedRootPose = result.blendedBonePoses[rig.id]?.['bone-root'];
    expect(blendedRootPose?.rotationDeg).toBeCloseTo(57.273, 3);
    expect(result.rigs.resultsByRigId[rig.id]?.bonesById['bone-root']?.worldRotationDeg)
      .toBeCloseTo(57.273, 3);
  });

  it('compiles and executes Blend 2D in the exported Live Preview runtime', () => {
    const fixture = createBlend2DFixture();
    const payload = compilePageStateMachinesPayload(fixture.project, fixture.page);
    expect(payload).toHaveLength(1);
    expect(payload[0].states[0].blend2D?.entries).toHaveLength(3);
    expect(Object.keys(payload[0].clips).sort()).toEqual(['clip-fast', 'clip-slow', 'clip-up']);

    const script = buildLivePreviewStateMachineScript(fixture.project, fixture.page);
    expect(script).toContain('resolveBlend2DWeights');
    expect(buildReactStateMachineHookSource()).toContain('resolveBlend2DWeights');
    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    if (!script) throw new Error('Expected an exported Blend 2D runtime script.');
    new Function('window', 'document', script)(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: boolean | number) => boolean;
      reset: (machineId: string) => boolean;
      step: (dtMs: number) => boolean;
      getSnapshots: () => Array<{
        activeStateTimeMs: number;
        parameters: Array<{ id: string; value: number | boolean | null }>;
      }>;
    };
    expect(api.setParameter(fixture.machine.id, 'param-speed', 10)).toBe(true);
    // The initial render samples t=0; advance the bounded runtime clock to the end.
    for (let tick = 0; tick < 20; tick += 1) api.step(100);
    const snapshot = api.getSnapshots()[0];
    expect(snapshot?.activeStateTimeMs).toBe(2000);
    expect(snapshot?.parameters.find((parameter) => parameter.id === 'param-speed')?.value).toBe(10);
    expect(style.transform).toContain('translate(200px, 0px)');

    // Selecting a 1000ms clip at its exact point must retain the 2000ms shared space clock.
    expect(api.reset(fixture.machine.id)).toBe(true);
    expect(api.setParameter(fixture.machine.id, 'param-speed', 0)).toBe(true);
    for (let tick = 0; tick < 10; tick += 1) api.step(100);
    const slowSnapshot = api.getSnapshots()[0];
    expect(slowSnapshot?.activeStateTimeMs).toBe(1000);
    expect(slowSnapshot?.parameters.find((parameter) => parameter.id === 'param-speed')?.value).toBe(0);
    expect(style.transform).toContain('translate(25px, 0px)');
  });

  it('exports Aim and Follow constraints with the same bone rotation as the native evaluator', () => {
    const fixture = createBlendFixture();
    for (const scenario of [
      { kind: 'aim' as const, id: 'aim-root', name: 'Root Aim', targetX: 0, targetY: 80 },
      { kind: 'follow' as const, id: 'follow-root', name: 'Root Follow', targetX: 0, targetY: 60 },
    ]) {
      const rigDraft: RigDefinition = {
        id: `rig-${scenario.kind}-export`,
        name: `${scenario.kind} export rig`,
        schemaVersion: 1,
        rootBoneId: 'bone-root',
        rootAnchor: { x: 0, y: 0, pinned: true },
        bones: [{
          id: 'bone-root',
          name: 'Root',
          parentBoneId: null,
          attachRatio: 1,
          joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
          capabilities: { rigid: true },
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 60, scaleX: 1, scaleY: 1 },
        }],
        bindings: [],
      };
      const rig: RigDefinition = {
        ...rigDraft,
        bindings: [createRigidBoneBinding(rigDraft, 'bone-root', fixture.node)],
      };
      const document = { ...fixture.document, rigs: [rig] };
      const page = { ...fixture.page, document };
      const common = {
        id: scenario.id,
        name: scenario.name,
        rigId: rig.id,
        boneId: 'bone-root',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        weight: 1,
      };
      const machine: AnimationStateMachine = {
        ...fixture.machine,
        parameters: [
          ...fixture.machine.parameters,
          { id: 'point-target-x', name: 'Point Target X', type: 'number', defaultValue: scenario.targetX },
          { id: 'point-target-y', name: 'Point Target Y', type: 'number', defaultValue: scenario.targetY },
        ],
        ...(scenario.kind === 'aim'
          ? { aimConstraints: [{ ...common, offsetDeg: 0 }] }
          : { followConstraints: [{ ...common, maxIterations: 64, tolerancePx: 0.1, damping: 1 }] }),
      };
      const project = {
        ...fixture.project,
        pages: fixture.project.pages.map((candidate) => candidate.id === page.id ? page : candidate),
        stateMachines: [machine],
      };
      const runtime = {
        ...createStateMachineRuntimeState(machine),
        parameters: {
          'param-speed': 5,
          'point-target-x': scenario.targetX,
          'point-target-y': scenario.targetY,
        },
      };
      const native = evaluateStateMachineOnDocument(document, fixture.project.animations, machine, runtime, 0);
      const nativeWorldRotation = native.rigs.resultsByRigId[rig.id]?.bonesById['bone-root']?.worldRotationDeg;
      expect(nativeWorldRotation).toBeDefined();
      expect(nativeWorldRotation).toBeCloseTo(90, 1);

      const payload = compilePageStateMachinesPayload(project, page);
      expect(scenario.kind === 'aim' ? payload[0]?.aimConstraints : payload[0]?.followConstraints).toHaveLength(1);
      const script = buildLivePreviewStateMachineScript(project, page);
      expect(script).toContain('applyMachineRigConstraints');
      expect(buildReactStateMachineHookSource()).toContain('applyMachineRigConstraints');

      const style: Record<string, string> = {};
      const element = {
        style,
        getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
        querySelector: () => null,
      };
      const mockDocument = {
        documentElement: { style: {}, setAttribute: () => undefined },
        readyState: 'complete',
        querySelector: () => null,
        querySelectorAll: () => [element],
      };
      const mockWindow: Record<string, unknown> = {
        document: mockDocument,
        parent: { postMessage: () => undefined },
        matchMedia: () => ({ matches: true }),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      };
      mockWindow.window = mockWindow;
      if (!script) throw new Error('Expected an exported Aim/Follow State Machine runtime.');
      new Function('window', 'document', script)(mockWindow, mockDocument);
      const api = mockWindow.__FOLIO_SM__ as {
        setParameter: (machineId: string, parameterId: string, value: number) => boolean;
      };
      expect(api.setParameter(machine.id, 'point-target-x', scenario.targetX)).toBe(true);
      expect(api.setParameter(machine.id, 'point-target-y', scenario.targetY)).toBe(true);
      const exportedRotation = /rotate\(([-\d.]+)deg\)/.exec(style.transform);
      expect(exportedRotation).not.toBeNull();
      if (!exportedRotation || nativeWorldRotation === undefined) {
        throw new Error(`Expected an exported ${scenario.kind} rotation.`);
      }
      expect(Number(exportedRotation[1])).toBeCloseTo(nativeWorldRotation, 1);
    }
  });

  it('validates Aim and Follow constraint references and cleans them up when target parameters are removed', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'point-target-x', name: 'Point Target X', type: 'number', defaultValue: 40 },
        { id: 'point-target-y', name: 'Point Target Y', type: 'number', defaultValue: 80 },
      ],
      aimConstraints: [{
        id: 'aim-cleanup',
        name: 'Aim Cleanup',
        rigId: 'rig-cleanup',
        boneId: 'bone-aimer',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        offsetDeg: 10,
        weight: 0.75,
      }],
      followConstraints: [{
        id: 'follow-cleanup',
        name: 'Follow Cleanup',
        rigId: 'rig-cleanup',
        boneId: 'bone-follower',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        maxIterations: 32,
        tolerancePx: 0.25,
        damping: 0.8,
        weight: 1,
      }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [machine] }).ok).toBe(true);
    const invalidAim = {
      ...machine,
      aimConstraints: [{
        ...machine.aimConstraints![0],
        targetXParameterId: 'param-speed',
        targetYParameterId: 'param-speed',
      }],
    };
    expect(validateProject({ ...fixture.project, stateMachines: [invalidAim] }).ok).toBe(false);

    const removed = removeParameterFromMachine(machine, 'point-target-x');
    expect(removed.aimConstraints).toBeUndefined();
    expect(removed.followConstraints).toBeUndefined();
    expect(validateProject({ ...fixture.project, stateMachines: [removed] }).ok).toBe(true);
  });

  it('bounds recovery work for oversized state machine collections', () => {
    const fixture = createBlendFixture();
    const states = Array.from({ length: STATE_MACHINE_LIMITS.MAX_STATES_PER_MACHINE + 1 }, (_, index) => ({
      id: `oversized-state-${index}`,
      name: `State ${index}`,
      clipId: null,
    }));
    const parameters = Array.from({ length: STATE_MACHINE_LIMITS.MAX_PARAMETERS_PER_MACHINE + 1 }, (_, index) => ({
      id: `oversized-param-${index}`,
      name: `Parameter ${index}`,
      type: 'boolean' as const,
      defaultValue: false,
    }));
    const transitions = Array.from({ length: STATE_MACHINE_LIMITS.MAX_TRANSITIONS_PER_MACHINE + 1 }, (_, index) => ({
      id: `oversized-transition-${index}`,
      fromStateId: 'oversized-state-0',
      toStateId: 'oversized-state-0',
      priority: 0,
      hasExitTime: true,
      durationMs: 0,
      conditions: index === 0
        ? Array.from({ length: STATE_MACHINE_LIMITS.MAX_CONDITIONS_PER_TRANSITION + 1 }, (_, conditionIndex) => ({
            id: `oversized-condition-${conditionIndex}`,
            parameterId: `oversized-param-${conditionIndex}`,
            op: 'isTrue' as const,
          }))
        : [],
    }));
    const machine = {
      ...fixture.machine,
      defaultStateId: 'oversized-state-0',
      states,
      parameters,
      transitions,
    };
    const rawProject = { ...fixture.project, stateMachines: [machine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });
    const restored = (recovered.project as typeof rawProject).stateMachines?.[0];

    expect(recovered.report.recovered).toBe(true);
    expect(restored?.states).toHaveLength(STATE_MACHINE_LIMITS.MAX_STATES_PER_MACHINE);
    expect(restored?.parameters).toHaveLength(STATE_MACHINE_LIMITS.MAX_PARAMETERS_PER_MACHINE);
    expect(restored?.transitions).toHaveLength(STATE_MACHINE_LIMITS.MAX_TRANSITIONS_PER_MACHINE - 1);
    expect(restored?.transitions.some((transition) => transition.id === 'oversized-transition-0')).toBe(false);
    expect(recovered.report.droppedTransitionCount).toBe(2);
  });

  it('clamps transition timing, drops invalid optional values, and preserves custom easing curves', () => {
    const fixture = createBlendFixture();
    const customEasing = {
      type: 'cubic-bezier' as const,
      p1: [0.2, 0.1] as [number, number],
      p2: [0.4, 1] as [number, number],
    };
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      transitions: [{
        id: 'transition-recovery',
        fromStateId: 'state-blend',
        toStateId: 'state-blend',
        priority: 9000,
        hasExitTime: true,
        durationMs: 20000,
        exitTimeNormalized: 2,
        easing: customEasing,
        interruptionPolicy: 'interrupt-all' as never,
        conditions: undefined as never,
      }],
    };
    const rawProject = { ...fixture.project, stateMachines: [machine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });
    const transition = (recovered.project as typeof rawProject).stateMachines?.[0]?.transitions[0];

    expect(recovered.report.recovered).toBe(true);
    expect(transition?.priority).toBe(1000);
    expect(transition?.durationMs).toBe(10000);
    expect(transition?.exitTimeNormalized).toBeUndefined();
    expect(transition?.easing).toEqual(customEasing);
    expect(transition?.interruptionPolicy).toBeUndefined();
  });

  it('repairs malformed state machine metadata, arrays, and optional state/transition fields', () => {
    const fixture = createBlendFixture();
    const brokenMachine = {
      ...fixture.machine,
      name: '',
      schemaVersion: 99,
      enabled: 'yes',
      createdAt: null,
      updatedAt: 42,
      parameters: {},
      transitions: {},
      exitBehavior: 'teleport',
      states: [{
        ...fixture.machine.states[0],
        speed: 'fast',
        editorPosition: { x: 10, y: 'invalid' },
      }],
    };
    const rawProject = { ...fixture.project, stateMachines: [brokenMachine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });
    const restored = (recovered.project as typeof rawProject).stateMachines?.[0];

    expect(recovered.report.recovered).toBe(true);
    expect(restored?.name).toBe(fixture.machine.id);
    expect(restored?.schemaVersion).toBe(STATE_MACHINE_SCHEMA_VERSION);
    expect(restored?.enabled).toBe(false);
    expect(restored?.parameters).toEqual([]);
    expect(restored?.transitions).toEqual([]);
    expect(restored?.exitBehavior).toBeUndefined();
    expect(restored?.states[0]?.speed).toBeUndefined();
    expect(restored?.states[0]?.editorPosition).toBeUndefined();
  });

  it('validates concurrent enabled State Machines only when each declares an Animation Layer', () => {
    const fixture = createBlendFixture();
    const secondMachine: AnimationStateMachine = {
      ...fixture.machine,
      id: 'machine-upper-body',
      name: 'Upper Body',
    };
    expect(validateProject({
      ...fixture.project,
      stateMachines: [fixture.machine, secondMachine],
    }).ok).toBe(false);

    const layeredMachines = [
      { ...fixture.machine, layer: { weight: 1, priority: 0 } },
      { ...secondMachine, layer: { weight: 0.65, priority: 20, blendMode: 'additive' as const } },
    ];
    expect(validateProject({
      ...fixture.project,
      stateMachines: layeredMachines,
    }).ok).toBe(true);
    expect(validateProject({
      ...fixture.project,
      stateMachines: [layeredMachines[0], secondMachine],
    }).ok).toBe(false);
  });

  it('compiles concurrent Animation Layers into one owner group for Live Preview and React export', () => {
    const fixture = createBlendFixture();
    const upperBody: AnimationStateMachine = {
      ...fixture.machine,
      id: 'machine-upper-body',
      name: 'Upper Body',
      layer: {
        weight: 0.45,
        priority: 30,
        blendMode: 'additive',
        boneMask: { 'rig-character': ['bone-spine', 'bone-arm'] },
      },
    };
    const lowerBody: AnimationStateMachine = {
      ...fixture.machine,
      layer: { weight: 1, priority: 0 },
    };
    const project = {
      ...fixture.project,
      stateMachines: [lowerBody, upperBody],
    };
    const payloads = compilePageStateMachinesPayload(project, fixture.page);

    expect(payloads).toHaveLength(2);
    expect(payloads[0].layerGroupKey).toBe(`page:${fixture.page.id}`);
    expect(payloads[1].layerGroupKey).toBe(payloads[0].layerGroupKey);
    expect(payloads[0].layer).toEqual({
      weight: 1,
      priority: 0,
      weightTransitionMs: 180,
      weightEasingBezier: [0.42, 0, 0.58, 1],
    });
    expect(payloads[1].layer).toEqual({
      weight: 0.45,
      priority: 30,
      blendMode: 'additive',
      boneMask: { 'rig-character': ['bone-spine', 'bone-arm'] },
    });

    const previewScript = buildLivePreviewStateMachineScript(project, fixture.page);
    const reactHook = buildReactStateMachineHookSource();
    expect(previewScript).toContain('function composeMachineLayerPoses');
    expect(previewScript).toContain('function stepAndApplyMachineLayers');
    expect(previewScript).toContain('function filterMachineRigBonePoses');
    expect(previewScript).toContain('allowedChainLength');
    expect(previewScript).toContain('layerAppliedNodeIds: Object.create(null)');
    expect(previewScript).toContain('layerGroupKey');
    expect(reactHook).toContain('stepAndApplyMachineLayers');
    expect(reactHook).toContain('function filterMachineRigBonePoses');
    expect(reactHook).toContain('allowedChainLength');
  });

  it('executes two same-owner Animation Layers as one weighted additive composition in Live Preview', () => {
    const fixture = createBlendFixture();
    const lowerBody: AnimationStateMachine = {
      ...fixture.machine,
      id: 'machine-lower-body',
      name: 'Lower Body',
      layer: { weight: 1, priority: 0 },
    };
    const upperBody: AnimationStateMachine = {
      ...fixture.machine,
      id: 'machine-upper-body',
      name: 'Upper Body',
      layer: { weight: 0.5, priority: 20, blendMode: 'additive' },
    };
    const project = {
      ...fixture.project,
      stateMachines: [lowerBody, upperBody],
    };
    const payloads = compilePageStateMachinesPayload(project, fixture.page);
    expect(payloads).toHaveLength(2);
    expect(payloads.every((payload) => payload.layerGroupKey === `page:${fixture.page.id}`)).toBe(true);

    const style: Record<string, string> = {};
    const element = {
      style,
      getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null,
      querySelector: () => null,
    };
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => [element],
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    const script = buildLivePreviewStateMachineScript(project, fixture.page);
    if (!script) throw new Error('Expected a generated Animation Layer runtime.');
    new Function('window', 'document', script)(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: number) => boolean;
      step: (dtMs: number) => boolean;
    };
    expect(api.setParameter(lowerBody.id, 'param-speed', 0)).toBe(true);
    expect(api.setParameter(upperBody.id, 'param-speed', 10)).toBe(true);
    api.step(0);

    // Lower layer holds x=100; upper additive layer contributes half of its +100 delta.
    expect(style.transform).toContain('translate(50px, 0px)');
  });

  it('applies Bone Mask before FK in the exported Live Preview runtime', () => {
    const fixture = createBlendFixture();
    const childNode = {
      ...createRectNode(1),
      id: 'live-mask-child-node',
      name: 'Live Mask Child',
      x: 180,
      y: 80,
      width: 40,
      height: 30,
    };
    const rig: RigDefinition = {
      id: 'rig-live-layer-mask',
      name: 'Live Layer Mask Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-root',
      rootAnchor: { x: 0, y: 0 },
      bones: [
        {
          id: 'bone-root',
          name: 'Root',
          parentBoneId: null,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'free' },
          capabilities: {},
        },
        {
          id: 'bone-child',
          name: 'Child',
          parentBoneId: 'bone-root',
          attachRatio: 1,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'free' },
          capabilities: {},
        },
      ],
      bindings: [
        {
          id: 'binding-live-root',
          kind: 'rigid',
          boneId: 'bone-root',
          targetNodeId: fixture.node.id,
          offsetX: 0,
          offsetY: 0,
          rotationOffsetDeg: 0,
        },
        {
          id: 'binding-live-child',
          kind: 'rigid',
          boneId: 'bone-child',
          targetNodeId: childNode.id,
          offsetX: 0,
          offsetY: 0,
          rotationOffsetDeg: 0,
        },
      ],
    };
    const makeRigClip = (clip: AnimationClip): AnimationClip => ({
      ...clip,
      tracks: [],
      boneTracks: [
        ...(['bone-root', 'bone-child'] as const).map((boneId) => {
          const rotationDeg = boneId === 'bone-root' ? 18 : 42;
          return {
            id: `track-${clip.id}-${boneId}`,
            rigId: rig.id,
            boneId,
            keyframes: [
              { id: `start-${clip.id}-${boneId}`, timeMs: 0, pose: { rotationDeg }, easing: 'linear' as const },
              { id: `end-${clip.id}-${boneId}`, timeMs: clip.durationMs, pose: { rotationDeg }, easing: 'linear' as const },
            ],
          };
        }),
      ],
    });
    const clips = [makeRigClip(fixture.slow), makeRigClip(fixture.fast)];
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      layer: { weight: 1, priority: 0, boneMask: { [rig.id]: ['bone-child'] } },
    };
    const page = {
      ...fixture.page,
      document: { ...fixture.document, nodes: [...fixture.document.nodes, childNode], rigs: [rig] },
    };
    const project = {
      ...fixture.project,
      pages: fixture.project.pages.map((candidate) => candidate.id === page.id ? page : candidate),
      animations: clips,
      stateMachines: [machine],
    };
    const rootStyle: Record<string, string> = {};
    const childStyle: Record<string, string> = {};
    const elements = [
      { style: rootStyle, getAttribute: (name: string) => name === 'data-folio-id' ? fixture.node.id : null, querySelector: () => null },
      { style: childStyle, getAttribute: (name: string) => name === 'data-folio-id' ? childNode.id : null, querySelector: () => null },
    ];
    const mockDocument = {
      documentElement: { style: {}, setAttribute: () => undefined },
      readyState: 'complete',
      querySelector: () => null,
      querySelectorAll: () => elements,
    };
    const mockWindow: Record<string, unknown> = {
      document: mockDocument,
      parent: { postMessage: () => undefined },
      matchMedia: () => ({ matches: true }),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    mockWindow.window = mockWindow;
    const script = buildLivePreviewStateMachineScript(project, page);
    if (!script) throw new Error('Expected a generated Live Preview Bone Mask runtime.');
    new Function('window', 'document', script)(mockWindow, mockDocument);

    const api = mockWindow.__FOLIO_SM__ as {
      setParameter: (machineId: string, parameterId: string, value: number) => boolean;
      step: (dtMs: number) => boolean;
    };
    expect(api.setParameter(machine.id, 'param-speed', 5)).toBe(true);
    api.step(0);

    // The root track is excluded before FK, while the selected child still gets a pose.
    expect(rootStyle.transform ?? '').toBe('');
    expect(childStyle.transform ?? '').not.toBe('');
  });

  it('applies native Animation Layer weight and Bone Mask to Page rig pose outputs', () => {
    const fixture = createBlendFixture();
    const childNode = {
      ...createRectNode(1),
      id: 'mask-child-node',
      name: 'Masked Child',
      x: 200,
      y: 80,
      width: 40,
      height: 30,
    };
    const rig: RigDefinition = {
      id: 'rig-layer-mask',
      name: 'Layer Mask Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-root',
      rootAnchor: { x: 0, y: 0 },
      bones: [
        {
          id: 'bone-root',
          name: 'Root',
          parentBoneId: null,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'free' },
          capabilities: {},
        },
        {
          id: 'bone-child',
          name: 'Child',
          parentBoneId: 'bone-root',
          attachRatio: 1,
          restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
          joint: { type: 'free' },
          capabilities: {},
        },
      ],
      bindings: [
        {
          id: 'binding-root',
          kind: 'rigid',
          boneId: 'bone-root',
          targetNodeId: fixture.node.id,
          offsetX: 0,
          offsetY: 0,
          rotationOffsetDeg: 0,
        },
        {
          id: 'binding-child',
          kind: 'rigid',
          boneId: 'bone-child',
          targetNodeId: childNode.id,
          offsetX: 0,
          offsetY: 0,
          rotationOffsetDeg: 0,
        },
      ],
    };
    const document = {
      ...fixture.document,
      nodes: [...fixture.document.nodes, childNode],
      rigs: [rig],
    };
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      layer: {
        weight: 0.35,
        priority: 24,
        boneMask: { [rig.id]: ['bone-child'] },
      },
    };
    const result = evaluateStateMachineOnDocument(
      document,
      [fixture.slow, fixture.fast],
      machine,
      createStateMachineRuntimeState(machine),
      0,
      undefined,
      {
        interactiveRigPoses: {
          [rig.id]: {
            'bone-root': { rotationDeg: 18 },
            'bone-child': { rotationDeg: 42 },
          },
        },
      },
    );

    const stateLayer = result.layers.find((layer) => layer.id === `state-machine:${machine.id}`);
    const rigLayers = result.layers.filter((layer) => layer.source === 'rig-fk');
    expect(stateLayer?.weight).toBe(0.35);
    expect(stateLayer?.priority).toBe(24);
    expect(rigLayers.length).toBeGreaterThan(0);
    expect(rigLayers.every((layer) => layer.weight === 0.35 && layer.priority === 24)).toBe(true);
    // Bone Mask is applied before FK: the unselected root remains at rest,
    // so the selected child resolves from its own 42° local pose rather than inheriting 18°.
    expect(result.blendedBonePoses[rig.id]?.['bone-root']).toBeUndefined();
    expect(result.blendedBonePoses[rig.id]?.['bone-child']).toBeDefined();
    expect(result.rigs.resultsByRigId[rig.id]?.bonesById['bone-child']?.worldRotationDeg).toBeCloseTo(42, 1);
    // The parent node also has an independent keyframe X track, so only the
    // rig-FK layer (not the composed whole-node pose) is restricted by Bone Mask.
    expect(rigLayers.some((layer) => layer.poses[fixture.node.id] !== undefined)).toBe(false);
    expect(rigLayers.some((layer) => layer.poses[childNode.id] !== undefined)).toBe(true);
    expect(result.poses[fixture.node.id]).toBeDefined();

    const pageWithRig = {
      ...fixture.page,
      document: { ...document, rigs: [rig] },
    };
    const validMaskedMachine = {
      ...fixture.machine,
      layer: { weight: 0.35, priority: 24, boneMask: { [rig.id]: ['bone-child'] } },
    };
    const projectWithRig = {
      ...fixture.project,
      pages: fixture.project.pages.map((page) => page.id === pageWithRig.id ? pageWithRig : page),
      stateMachines: [validMaskedMachine],
    };
    expect(validateProject(projectWithRig).ok).toBe(true);

    const missingRigResult = validateProject({
      ...projectWithRig,
      stateMachines: [{
        ...validMaskedMachine,
        layer: { ...validMaskedMachine.layer, boneMask: { 'missing-rig': ['bone-child'] } },
      }],
    });
    expect(missingRigResult.ok).toBe(false);
    expect(missingRigResult.ok ? '' : missingRigResult.error).toContain('missing or out-of-scope rig');

    const missingBoneResult = validateProject({
      ...projectWithRig,
      stateMachines: [{
        ...validMaskedMachine,
        layer: { ...validMaskedMachine.layer, boneMask: { [rig.id]: ['missing-bone'] } },
      }],
    });
    expect(missingBoneResult.ok).toBe(false);
    expect(missingBoneResult.ok ? '' : missingBoneResult.error).toContain('references missing bone');
  });

  it('recovers malformed Animation Layer settings without dropping the State Machine', () => {
    const fixture = createBlendFixture();
    const machine = {
      ...fixture.machine,
      layer: {
        weight: 4,
        priority: 9000,
        blendMode: 'unsupported',
        boneMask: {
          'rig-upper': Array.from({ length: 1030 }, (_, i) => `bone-${i}`),
          invalid: 'not-a-list',
        },
      },
    };
    const recovered = recoverLegacyStateMachinesOnRawProject({
      ...fixture.project,
      stateMachines: [machine],
    }, { now: NOW });
    const restored = (recovered.project as typeof fixture.project).stateMachines?.[0];
    expect(recovered.report.recovered).toBe(true);
    expect(restored?.layer?.weight).toBe(1);
    expect(restored?.layer?.priority).toBe(1000);
    expect(restored?.layer?.blendMode).toBeUndefined();
    expect(restored?.layer?.boneMask?.['rig-upper']).toHaveLength(STATE_MACHINE_LIMITS.MAX_LAYER_MASK_BONES_PER_RIG);
    expect(restored?.layer?.boneMask?.invalid).toBeUndefined();
  });

  it('reports recovery when malformed State Machine records are discarded', () => {
    const fixture = createBlendFixture();
    const brokenMachine = {
      ...fixture.machine,
      states: [...fixture.machine.states, null],
      parameters: [...fixture.machine.parameters, null],
    };
    const rawProject = { ...fixture.project, stateMachines: [brokenMachine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });
    const restored = (recovered.project as typeof rawProject).stateMachines?.[0];

    expect(recovered.report.recovered).toBe(true);
    expect(restored?.states).toHaveLength(1);
    expect(restored?.parameters).toHaveLength(1);
  });

  it('does not report recovery when IK, Aim, and Follow constraints are already valid', () => {
    const fixture = createBlendFixture();
    const machine: AnimationStateMachine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'point-target-x', name: 'Point Target X', type: 'number', defaultValue: 40 },
        { id: 'point-target-y', name: 'Point Target Y', type: 'number', defaultValue: 80 },
      ],
      ikConstraints: [{
        id: 'ik-clean',
        name: 'IK Clean',
        rigId: 'rig-clean',
        endEffectorBoneId: 'bone-end-effector',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        chainLength: 1,
        maxIterations: 32,
        tolerancePx: 0.25,
        damping: 0.8,
        weight: 0.75,
      }],
      aimConstraints: [{
        id: 'aim-clean',
        name: 'Aim Clean',
        rigId: 'rig-clean',
        boneId: 'bone-aimer',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        offsetDeg: 10,
        weight: 0.75,
      }],
      followConstraints: [{
        id: 'follow-clean',
        name: 'Follow Clean',
        rigId: 'rig-clean',
        boneId: 'bone-follower',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        maxIterations: 32,
        tolerancePx: 0.25,
        damping: 0.8,
        weight: 1,
      }],
    };
    const rawProject = { ...fixture.project, stateMachines: [machine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });

    expect(recovered.report.recovered).toBe(false);
    expect((recovered.project as typeof rawProject).stateMachines?.[0]).toEqual(machine);
  });

  it('reports recovery when procedural IK numeric fields are clamped', () => {
    const fixture = createBlendFixture();
    const machine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'ik-target-x', name: 'IK Target X', type: 'number' as const, defaultValue: 40 },
        { id: 'ik-target-y', name: 'IK Target Y', type: 'number' as const, defaultValue: 80 },
      ],
      ikConstraints: [{
        id: 'ik-clamp',
        name: 'IK Clamp',
        rigId: 'rig-clamp',
        endEffectorBoneId: 'bone-end-effector',
        targetXParameterId: 'ik-target-x',
        targetYParameterId: 'ik-target-y',
        enabled: true,
        chainLength: 999,
        maxIterations: 999,
        tolerancePx: 0.00000001,
        damping: 5,
        weight: -1,
      }],
    };
    const rawProject = { ...fixture.project, stateMachines: [machine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });
    const restored = (recovered.project as typeof rawProject).stateMachines?.[0];

    expect(recovered.report.recovered).toBe(true);
    expect(restored?.ikConstraints?.[0]?.maxIterations).toBe(128);
    expect(restored?.ikConstraints?.[0]?.tolerancePx).toBe(0.0001);
    expect(restored?.ikConstraints?.[0]?.damping).toBe(1);
    expect(restored?.ikConstraints?.[0]?.weight).toBe(0);
  });

  it('recovers malformed IK, Aim, and Follow constraint values without discarding the State Machine', () => {
    const fixture = createBlendFixture();
    const machine = {
      ...fixture.machine,
      parameters: [
        ...fixture.machine.parameters,
        { id: 'point-target-x', name: 'Point Target X', type: 'number', defaultValue: 40 },
        { id: 'point-target-y', name: 'Point Target Y', type: 'number', defaultValue: 80 },
      ],
      ikConstraints: [{
        id: 'ik-recover',
        name: 'IK Recover',
        rigId: 'rig-recover',
        endEffectorBoneId: 'bone-end-effector',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        chainLength: 999,
        maxIterations: 999,
        tolerancePx: 0.00000001,
        damping: 5,
        weight: -1,
      }],
      aimConstraints: [{
        id: 'aim-recover',
        name: 'Aim Recover',
        rigId: 'rig-recover',
        boneId: 'bone-aimer',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        offsetDeg: 9000,
        weight: 3,
      }],
      followConstraints: [{
        id: 'follow-recover',
        name: 'Follow Recover',
        rigId: 'rig-recover',
        boneId: 'bone-follower',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        maxIterations: 999,
        tolerancePx: 0.00000001,
        damping: 5,
        weight: -1,
      }],
    };
    const rawProject = { ...fixture.project, stateMachines: [machine] };
    const recovered = recoverLegacyStateMachinesOnRawProject(rawProject, { now: NOW });
    const recoveredProject = recovered.project as typeof rawProject;
    const restored = recoveredProject.stateMachines?.[0];
    expect(recovered.report.recovered).toBe(true);
    expect(restored?.states).toHaveLength(machine.states.length);
    expect(restored?.ikConstraints?.[0]?.maxIterations).toBe(128);
    expect(restored?.ikConstraints?.[0]?.tolerancePx).toBe(0.0001);
    expect(restored?.ikConstraints?.[0]?.damping).toBe(1);
    expect(restored?.ikConstraints?.[0]?.weight).toBe(0);
    expect(restored?.aimConstraints?.[0]?.offsetDeg).toBe(3600);
    expect(restored?.aimConstraints?.[0]?.weight).toBe(1);
    expect(restored?.followConstraints?.[0]?.maxIterations).toBe(128);
    expect(restored?.followConstraints?.[0]?.tolerancePx).toBe(0.0001);
    expect(restored?.followConstraints?.[0]?.damping).toBe(1);
    expect(restored?.followConstraints?.[0]?.weight).toBe(0);
    expect(validateProject(recoveredProject).ok).toBe(true);
  });

  it('fits 2D point coordinates when parameter ranges change and downgrades safely when an axis is removed', () => {
    const fixture = createBlend2DFixture();
    const resized = updateParameterInMachine(fixture.machine, 'param-speed', { min: 2, max: 8 });
    const resizedBlend = resized.states[0].blend2D!;
    expect(resizedBlend.entries[0].x).toBe(2);
    expect(resizedBlend.entries[1].x).toBe(8);

    const withoutAxis = removeParameterFromMachine(fixture.machine, 'param-depth');
    expect(withoutAxis.states[0].blend2D).toBeUndefined();
    expect(withoutAxis.states[0].clipId).toBe(fixture.slow.id);
  });

  it('downgrades safely when deleting a clip leaves fewer than three 2D points', () => {
    const fixture = createBlend2DFixture();
    const next = cleanupStateMachinesForClips(
      [fixture.machine],
      [fixture.fast, fixture.up],
      NOW,
    );
    expect(next?.[0].states[0].blend2D).toBeUndefined();
    expect(next?.[0].states[0].clipId).toBe(fixture.fast.id);
  });
});
