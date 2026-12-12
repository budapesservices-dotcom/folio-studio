import { describe, expect, it } from 'vitest';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
} from '../src/core/document/types';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { validateProject } from '../src/core/document/validation';
import { cleanupStateMachinesForClips } from '../src/core/document/stateMachineModel';
import { removeParameterFromMachine } from '../src/app/workspace/stateMachineEditorModel';
import { createStateMachineRuntimeState } from '../src/engines/animation/stateMachine';
import { evaluateStateMachineOnDocument } from '../src/engines/animation/stateMachineEvaluator';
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

    expect(validateProject({
      ...fixture.project,
      animations: [fixture.slow],
    }).ok).toBe(false);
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
