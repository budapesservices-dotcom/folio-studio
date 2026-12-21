import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { validateProject } from '../src/core/document/validation';
import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  type AnimationClip,
  type ComponentDefinition,
} from '../src/core/document/types';
import {
  addParameterToMachine,
  addStateToMachine,
  addTransitionToMachine,
  computeStateGraphLayout,
  createDefaultStateMachineForScope,
  getAllowedOperatorsForParameter,
  removeParameterFromMachine,
  removeStateFromMachine,
  removeTransitionFromMachine,
  resolveStateMachineEditorClip,
  updateMachineMeta,
  updateParameterInMachine,
  updateStateInMachine,
  updateTransitionInMachine,
} from '../src/app/workspace/stateMachineEditorModel';
import {
  createComponentCanvasSyncAction,
  createComponentCanvasSyncSession,
} from '../src/app/componentCanvasSync';

function makeStarterProjectWithClips() {
  const project = createInitialProject('SM Editor Test');
  const page = project.pages[0];
  const now = new Date().toISOString();
  const clips: AnimationClip[] = [
    {
      id: 'clip-idle',
      name: 'Idle Clip',
      pageId: page.id,
      durationMs: 1000,
      loop: true,
      autoplay: false,
      tracks: [],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'clip-run',
      name: 'Run Clip',
      pageId: page.id,
      durationMs: 600,
      loop: true,
      autoplay: false,
      tracks: [],
      createdAt: now,
      updatedAt: now,
    },
  ];
  return {
    project: {
      ...project,
      animations: clips,
    },
    page,
    clips,
  };
}

describe('Phase 2E.2: State Machine Editor Model & Schema Invariants', () => {
  it('creates a valid starter state machine bound to existing page clips', () => {
    const { project, page, clips } = makeStarterProjectWithClips();
    const sm = createDefaultStateMachineForScope(page.id, clips, []);

    expect(sm.pageId).toBe(page.id);
    expect(sm.enabled).toBe(true);
    expect(sm.states).toHaveLength(2);
    expect(sm.states[0].clipId).toBe('clip-idle');
    expect(sm.states[1].clipId).toBe('clip-run');
    expect(sm.parameters).toHaveLength(1);
    expect(sm.transitions).toHaveLength(2);

    const validation = validateProject({ ...project, stateMachines: [sm] });
    expect(validation.ok).toBe(true);
  });

  it('resolves the default-state clip when runtime state is not hydrated', () => {
    const { page, clips } = makeStarterProjectWithClips();
    const machine = createDefaultStateMachineForScope(page.id, clips, []);

    expect(resolveStateMachineEditorClip(machine, null, clips)).toBe(clips[0]);
    expect(resolveStateMachineEditorClip(machine, 'st-active', clips)).toBe(clips[1]);
    expect(resolveStateMachineEditorClip(machine, 'missing-state', clips)).toBe(clips[0]);
    expect(resolveStateMachineEditorClip(null, 'st-idle', clips)).toBeNull();
  });

  it('persists optional input mappings through the State Machine editor model and clears them safely', () => {
    const { project, page, clips } = makeStarterProjectWithClips();
    const machine = createDefaultStateMachineForScope(page.id, clips, []);
    const machineWithNumberParameter = {
      ...machine,
      parameters: [
        ...machine.parameters,
        { id: 'param-speed', name: 'speed', type: 'number' as const, defaultValue: 0 },
      ],
    };
    const input = {
      enabled: true,
      bindings: {
        moveX: [{ device: 'keyboard' as const, code: 'KeyD', value: 1 as const }],
      },
      parameterMap: { moveX: 'param-speed' },
    };
    const updated = updateMachineMeta(machineWithNumberParameter, { input });
    expect(updated.input).toEqual(input);
    expect(validateProject({ ...project, stateMachines: [updated] }).ok).toBe(true);

    const cleared = updateMachineMeta(updated, { input: undefined });
    expect(cleared.input).toBeUndefined();
    expect(validateProject({ ...project, stateMachines: [cleared] }).ok).toBe(true);
  });

  it('clears input parameter routing when a mapped State Machine parameter is deleted', () => {
    const { project, page, clips } = makeStarterProjectWithClips();
    const machine = createDefaultStateMachineForScope(page.id, clips, []);
    const machineWithSpeedParameter = {
      ...machine,
      parameters: [
        ...machine.parameters,
        { id: 'param-speed', name: 'speed', type: 'number' as const, defaultValue: 0, min: -1, max: 1 },
      ],
    };
    const withInput = updateMachineMeta(machineWithSpeedParameter, {
      input: {
        enabled: true,
        bindings: {
          moveX: [{ device: 'keyboard', code: 'KeyD', value: 1 }],
          jump: [{ device: 'keyboard', code: 'Space' }],
        },
        parameterMap: {
          moveX: 'param-speed',
          jump: 'param-active',
        },
      },
    });
    expect(validateProject({ ...project, stateMachines: [withInput] }).ok).toBe(true);

    const withoutSpeed = removeParameterFromMachine(withInput, 'param-speed');
    expect(withoutSpeed.input?.parameterMap).toEqual({ jump: 'param-active' });
    expect(validateProject({ ...project, stateMachines: [withoutSpeed] }).ok).toBe(true);

    const withoutBoolean = removeParameterFromMachine(withoutSpeed, 'param-active');
    expect(withoutBoolean.input?.parameterMap).toEqual({});
    expect(validateProject({ ...project, stateMachines: [withoutBoolean] }).ok).toBe(true);
  });

  it('maintains project schema validity across add/update/remove state, parameter, and transition edits', () => {
    const { project, page, clips } = makeStarterProjectWithClips();
    let sm = createDefaultStateMachineForScope(page.id, clips, []);

    // Add a 3rd state
    const addedState = addStateToMachine(sm, 'clip-run', 'Jump');
    expect(addedState).not.toBeNull();
    sm = addedState!.machine;
    expect(sm.states).toHaveLength(3);

    // Add number & trigger parameters
    const addedNum = addParameterToMachine(sm, 'number');
    expect(addedNum).not.toBeNull();
    sm = addedNum!.machine;
    const addedTrig = addParameterToMachine(sm, 'trigger');
    expect(addedTrig).not.toBeNull();
    sm = addedTrig!.machine;

    expect(getAllowedOperatorsForParameter(addedNum!.createdParameter)).toEqual([
      'eq',
      'neq',
      'gt',
      'gte',
      'lt',
      'lte',
    ]);
    expect(getAllowedOperatorsForParameter(addedTrig!.createdParameter)).toEqual(['fired']);

    // Update parameter clamping min/max
    sm = updateParameterInMachine(sm, addedNum!.createdParameter.id, {
      name: 'velocity',
      min: 0,
      max: 10,
      defaultValue: 25,
    });
    const updatedNum = sm.parameters.find((p) => p.id === addedNum!.createdParameter.id);
    expect(updatedNum?.type === 'number' ? updatedNum.defaultValue : null).toBe(10);

    // Add an Any State -> Jump transition and a Jump -> Exit transition
    const anyTr = addTransitionToMachine(sm, STATE_MACHINE_ANY_STATE_ID, addedState!.createdState.id);
    expect(anyTr).not.toBeNull();
    sm = anyTr!.machine;
    const exitTr = addTransitionToMachine(sm, addedState!.createdState.id, STATE_MACHINE_EXIT_STATE_ID);
    expect(exitTr).not.toBeNull();
    sm = exitTr!.machine;

    // Update state speed & position
    sm = updateStateInMachine(sm, addedState!.createdState.id, {
      speed: 1.5,
      playbackMode: 'once',
      editorPosition: { x: 520, y: 240 },
    });

    // Update transition: removing all conditions on regular transition auto-enforces hasExitTime
    sm = updateTransitionInMachine(sm, exitTr!.createdTransition.id, {
      conditions: [],
      hasExitTime: false,
      durationMs: 180,
      priority: 5,
    });
    const updatedExitTr = sm.transitions.find((t) => t.id === exitTr!.createdTransition.id);
    expect(updatedExitTr?.hasExitTime).toBe(true);
    expect(updatedExitTr?.exitTimeNormalized).toBe(1);

    // Validate full project
    expect(validateProject({ ...project, stateMachines: [sm] }).ok).toBe(true);

    // Removing the default parameter strips it from transitions and drops now-unconditional __any__ transitions cleanly
    sm = removeParameterFromMachine(sm, 'param-active');
    expect(sm.transitions.some((t) => t.id === anyTr!.createdTransition.id)).toBe(false);
    expect(validateProject({ ...project, stateMachines: [sm] }).ok).toBe(true);

    // Removing a state strips incident transitions and preserves defaultStateId validity
    const removedStateMachine = removeStateFromMachine(sm, sm.defaultStateId);
    expect(removedStateMachine).not.toBeNull();
    sm = removedStateMachine!;
    expect(sm.states.some((s) => s.id === sm.defaultStateId)).toBe(true);
    expect(validateProject({ ...project, stateMachines: [sm] }).ok).toBe(true);

    // Removing last remaining transitions and updating meta stays valid
    for (const tr of [...sm.transitions]) {
      sm = removeTransitionFromMachine(sm, tr.id);
    }
    sm = updateMachineMeta(sm, { name: 'Hero Controller', exitBehavior: 'restart-entry' });
    expect(validateProject({ ...project, stateMachines: [sm] }).ok).toBe(true);

    // Cannot delete the final state (returns null)
    while (sm.states.length > 1) {
      sm = removeStateFromMachine(sm, sm.states[sm.states.length - 1].id)!;
    }
    expect(removeStateFromMachine(sm, sm.states[0].id)).toBeNull();
  });

  it('computes distinct non-overlapping Bezier curves for bidirectional transitions', () => {
    const { page, clips } = makeStarterProjectWithClips();
    const sm = createDefaultStateMachineForScope(page.id, clips, []);

    const layout = computeStateGraphLayout(sm);
    // Entry, Any, 2 States, Exit = 5 nodes
    expect(layout.nodes).toHaveLength(5);
    // 1 entry edge + 2 bidirectional transitions = 3 edges
    expect(layout.edges).toHaveLength(3);

    const forward = layout.edges.find((e) => e.id === 'tr-idle-active');
    const reverse = layout.edges.find((e) => e.id === 'tr-active-idle');
    expect(forward).toBeDefined();
    expect(reverse).toBeDefined();
    // Bidirectional edge labels must be separated vertically so click targets never stack on top of each other
    expect(Math.abs(forward!.labelY - reverse!.labelY)).toBeGreaterThan(15);
  });

  it('round-trips Component Master stateMachines cleanly through componentCanvasSync', () => {
    const now = new Date().toISOString();
    const rect = createRectNode(0);
    const compClip: AnimationClip = {
      id: 'comp-clip-1',
      name: 'Hover',
      pageId: 'component-master',
      durationMs: 400,
      loop: false,
      autoplay: false,
      tracks: [],
      createdAt: now,
      updatedAt: now,
    };
    const compDef: ComponentDefinition = {
      id: 'comp-1',
      name: 'Interactive Card',
      document: {
        id: 'comp-doc-1',
        name: 'Interactive Card',
        width: 240,
        height: 160,
        background: '#111827',
        nodes: [rect],
      },
      animations: [compClip],
      stateMachines: [],
      createdAt: now,
      updatedAt: now,
    };

    const session = createComponentCanvasSyncSession(compDef);
    const sm = createDefaultStateMachineForScope('buffer-page-1', compDef.animations ?? [], []);

    const syncAction = createComponentCanvasSyncAction(
      compDef,
      compDef.document,
      session,
      compDef.animations,
      [sm],
    );

    expect(syncAction).not.toBeNull();
    expect(syncAction?.stateMachines).toHaveLength(1);
    expect(syncAction?.stateMachines?.[0].id).toBe(sm.id);
    // Component sync normalizes pageId to 'component-master'
    expect(syncAction?.stateMachines?.[0].pageId).toBe('component-master');
  });
});
