import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { RigDefinition } from '../src/core/document/types';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset';
import { buildLivePreviewStateMachineScript, compilePageStateMachinesPayload } from '../src/engines/animation/stateMachineCodegen';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { DEFAULT_CHARACTER_PHYSICS_CONFIG } from '../src/engines/physics';
import { isAnimationStateMachine } from '../src/core/document/validation/stateMachine';

function makeSingleRootRig(targetNodeId: string): RigDefinition {
  return {
    id: 'physics-character-rig',
    name: 'Physics Character',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 240, y: 220 },
    bones: [{
      id: 'root',
      name: 'Root',
      parentBoneId: null,
      restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
      joint: { type: 'fixed' },
      capabilities: {},
    }],
    bindings: [{
      id: `${targetNodeId}-binding`,
      kind: 'rigid',
      boneId: 'root',
      targetNodeId,
      offsetX: 0,
      offsetY: 0,
      rotationOffsetDeg: 0,
      inheritScale: true,
      bindWidth: 40,
      bindHeight: 64,
    }],
  };
}

function createPhysicsProject() {
  const base = createInitialProject('Character Physics Runtime Export');
  const page = base.pages[0];
  const hero = {
    ...createRectNode(0),
    id: 'physics-hero',
    name: 'Hero Body',
    x: 220,
    y: 180,
    width: 40,
    height: 64,
  };
  const platform = {
    ...createRectNode(1),
    id: 'physics-platform',
    name: 'Ground Platform',
    x: 0,
    y: 860,
    width: page.document.width,
    height: 80,
    physicsCollider: true,
  };
  const pageWithPhysics = {
    ...page,
    document: {
      ...page.document,
      nodes: [hero, platform],
      rigs: [makeSingleRootRig(hero.id)],
    },
  };
  const projectWithoutController = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithPhysics : candidate),
  };
  const controller = createCharacterControllerPresetBundle(projectWithoutController, pageWithPhysics);
  const project = {
    ...projectWithoutController,
    stateMachines: [controller.stateMachine],
  };
  return { project, page: pageWithPhysics };
}

describe('Character Physics runtime code generation', () => {
  it('embeds the shared fixed-step physics driver into Live Preview and standalone HTML export', () => {
    const { project, page } = createPhysicsProject();
    const script = buildLivePreviewStateMachineScript(project, page);

    expect(script).not.toBeNull();
    expect(script).toContain('function createCharacterPhysicsKernel()');
    expect(script).toContain('function collectCharacterPhysicsWorld(runtime)');
    expect(script).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
    expect(script).toContain('document.addEventListener("keydown", onKeyDown, true)');
    expect(script).toContain('runtime.rig.rootAnchorY = runtime.baseRootAnchorY + offset.y');
    expect(script).toContain('runtime.config.keyBindings');
    expect(script).toContain('runtime.input.held[action] = isDown');
    expect(script).not.toContain('characterPhysicsInput.held');

    const html = buildLivePreviewHtml(project, { pageId: page.id });
    expect(html).toContain('data-folio-physics-solid="true"');
    expect(html).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
  });

  it('persists validated per-character physics tuning into the shared page runtime payload', () => {
    const { project, page } = createPhysicsProject();
    const originalMachine = project.stateMachines?.[0];
    expect(originalMachine).toBeDefined();
    if (!originalMachine) return;

    const characterPhysics = {
      enabled: true,
      rigId: 'physics-character-rig',
      keyBindings: {
        left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c',
        attack: 'f', dash: 'e', hurt: 'h', die: 'x',
      },
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
      body: { width: 44, height: 72 },
      gravity: 2400,
      jumpSpeed: 710,
    };
    const machine = { ...originalMachine, characterPhysics };
    expect(isAnimationStateMachine(machine)).toBe(true);
    expect(isAnimationStateMachine({
      ...machine,
      characterPhysics: { ...characterPhysics, gravity: -1 },
    })).toBe(false);

    const configuredProject = { ...project, stateMachines: [machine] };
    const script = buildLivePreviewStateMachineScript(configuredProject, page);
    expect(script).toContain('"gravity":2400');
    expect(script).toContain('"width":44');
    expect(script).toContain('runtime.config, dtMs');
    expect(script).toContain('physicsSettings.enabled === false');
    expect(script).toContain('selectedRigId ? machine.rigs.find');
    expect(script).toContain('"rigId":"physics-character-rig"');
    expect(isAnimationStateMachine({
      ...machine,
      characterPhysics: { ...characterPhysics, keyBindings: { ...characterPhysics.keyBindings, right: '' } },
    })).toBe(true);
  });

  it('compiles two independent character controllers with disjoint rig and keyboard ownership', () => {
    const { project, page } = createPhysicsProject();
    const original = project.stateMachines?.[0];
    expect(original).toBeDefined();
    if (!original) return;
    const firstRig = page.document.rigs?.[0];
    expect(firstRig).toBeDefined();
    if (!firstRig) return;
    const secondHero = {
      ...createRectNode(2),
      id: 'physics-hero-two',
      name: 'Hero Body Two',
      x: 500,
      y: 180,
      width: 40,
      height: 64,
    };
    const secondRig = {
      ...makeSingleRootRig(secondHero.id),
      id: 'physics-character-rig-two',
      name: 'Physics Character Two',
      rootAnchor: { x: 520, y: 220 },
    };
    const multiPage = {
      ...page,
      document: {
        ...page.document,
        nodes: [...page.document.nodes, secondHero],
        rigs: [firstRig, secondRig],
      },
    };
    const firstMachine = {
      ...original,
      layer: { weight: 1, priority: 0 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        rigId: firstRig.id,
        keyBindings: { left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c', attack: 'f', dash: 'e', hurt: 'h', die: 'x' },
      },
    };
    const secondMachine = {
      ...original,
      id: 'character-controller-two',
      name: 'Character Controller Two',
      layer: { weight: 1, priority: 1 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        rigId: secondRig.id,
        keyBindings: { left: 'j', right: 'l', run: 'shift', jump: 'i', crouch: 'k', attack: 'o', dash: 'p', hurt: 'u', die: 'y' },
      },
    };
    const multiProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? multiPage : candidate),
      stateMachines: [firstMachine, secondMachine],
    };
    const payload = compilePageStateMachinesPayload(multiProject, multiPage);
    expect(payload).toHaveLength(2);
    expect(payload[0].rigs?.map((rig) => rig.id)).toEqual([firstRig.id]);
    expect(payload[1].rigs?.map((rig) => rig.id)).toEqual([secondRig.id]);
    expect(payload[0].characterPhysics?.keyBindings?.right).toBe('d');
    expect(payload[1].characterPhysics?.keyBindings?.right).toBe('l');
    const script = buildLivePreviewStateMachineScript(multiProject, multiPage);
    expect(script).toContain('"rigId":"physics-character-rig-two"');
    expect(script).toContain('"right":"l"');
  });

  it('emits the same character physics driver and solid collider marker in React TSX export', () => {
    const { project, page } = createPhysicsProject();
    const files = compileReactProjectFiles(project, page.id);
    const hook = files.find((file) => file.path.endsWith('useFolioStateMachine.ts'));

    expect(hook).toBeDefined();
    expect(hook?.content).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
    expect(files.some((file) => file.content.includes('data-folio-physics-solid="true"'))).toBe(true);
  });
});
