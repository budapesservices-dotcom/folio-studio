import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type {
  AnimationClip,
  AnimationStateMachine,
  ComponentDefinition,
  ComponentInstanceNode,
  FolioProject,
  RigDefinition,
} from '../src/core/document/types';
import { buildComponentDefinitionFromNodes } from '../src/core/document/components';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset';
import { buildLivePreviewStateMachineScript, compilePageStateMachinesPayload } from '../src/engines/animation/stateMachineCodegen';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { DEFAULT_CHARACTER_PHYSICS_CONFIG } from '../src/engines/physics';
import { isAnimationStateMachine } from '../src/core/document/validation/stateMachine';
import { createPreviewDomHarness, createReactTsxHarness } from './helpers/parityRuntimeHarness';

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

type ComponentConstraintKind = 'aim' | 'follow' | 'ik';

function createReactComponentConstraintFixture(kind: ComponentConstraintKind): {
  readonly project: FolioProject;
  readonly pageId: string;
} {
  const base = createInitialProject('React Component Constraint Runtime');
  const page = base.pages[0];
  const body = {
    ...createRectNode(0),
    id: 'constraint-body',
    name: 'Constraint Body',
    x: 0,
    y: 30,
    width: 60,
    height: 24,
  };
  const tip = {
    ...createRectNode(1),
    id: 'constraint-tip',
    name: 'Constraint Tip',
    x: 60,
    y: 44,
    width: 40,
    height: 12,
  };
  const rig: RigDefinition = {
    id: 'constraint-component-rig',
    name: 'Constraint Component Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 20, y: 50 },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
      },
      {
        id: 'tip',
        name: 'Tip',
        parentBoneId: 'root',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
      },
    ],
    bindings: [
      {
        id: 'constraint-body-binding',
        kind: 'rigid',
        boneId: 'root',
        targetNodeId: body.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: body.width,
        bindHeight: body.height,
      },
      {
        id: 'constraint-tip-binding',
        kind: 'rigid',
        boneId: 'tip',
        targetNodeId: tip.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: tip.width,
        bindHeight: tip.height,
      },
    ],
  };
  const targetX = kind === 'aim' ? 100 : 80;
  const targetY = kind === 'aim' ? 50 : 100;
  const constraintName = kind.toUpperCase() + ' Constraint';
  const machine: AnimationStateMachine = {
    id: 'component-constraint-machine',
    name: 'Component ' + kind.toUpperCase(),
    schemaVersion: 1,
    pageId: 'component-master',
    enabled: true,
    defaultStateId: 'rest',
    exitBehavior: 'hold-last-pose',
    parameters: [
      { id: 'target-x', name: 'Target X', type: 'number', defaultValue: targetX },
      { id: 'target-y', name: 'Target Y', type: 'number', defaultValue: targetY },
    ],
    states: [{ id: 'rest', name: 'Rest', clipId: null, playbackMode: 'hold', speed: 1 }],
    transitions: [],
    ...(kind === 'aim'
      ? {
          aimConstraints: [{
            id: 'component-aim-constraint',
            name: constraintName,
            rigId: rig.id,
            boneId: 'root',
            targetXParameterId: 'target-x',
            targetYParameterId: 'target-y',
            enabled: true,
            weight: 1,
          }],
        }
      : kind === 'follow'
        ? {
            followConstraints: [{
              id: 'component-follow-constraint',
              name: constraintName,
              rigId: rig.id,
              boneId: 'tip',
              targetXParameterId: 'target-x',
              targetYParameterId: 'target-y',
              enabled: true,
              maxIterations: 32,
              tolerancePx: 0.1,
              damping: 1,
              weight: 1,
            }],
          }
        : {
            ikConstraints: [{
              id: 'component-ik-constraint',
              name: constraintName,
              rigId: rig.id,
              endEffectorBoneId: 'tip',
              targetXParameterId: 'target-x',
              targetYParameterId: 'target-y',
              enabled: true,
              chainLength: 2,
              maxIterations: 32,
              tolerancePx: 0.1,
              damping: 1,
              weight: 1,
            }],
          }),
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const component: ComponentDefinition = {
    id: 'constraint-component',
    name: 'Constraint Component',
    scope: 'global',
    document: {
      ...page.document,
      id: 'constraint-component-document',
      name: 'Constraint Component',
      width: 120,
      height: 100,
      nodes: [body, tip],
      rigs: [rig],
    },
    animations: [],
    stateMachines: [machine],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const makeInstance = (id: string, name: string, x: number): ComponentInstanceNode => ({
    ...createRectNode(2),
    id,
    name,
    type: 'component-instance',
    componentId: component.id,
    overrides: {},
    x,
    y: 120,
    width: 120,
    height: 100,
  });
  const first = makeInstance('constraint-instance-a', 'Constraint Instance A', 100);
  const second = makeInstance('constraint-instance-b', 'Constraint Instance B', 440);
  const pageWithInstances = {
    ...page,
    document: { ...page.document, nodes: [first, second] },
  };
  const project: FolioProject = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithInstances : candidate),
    components: [component],
    stateMachines: [],
  };
  return { project, pageId: page.id };
}




function createReactComponentSecondaryMotionFixture(enableSpring: boolean): {
  readonly project: FolioProject;
  readonly pageId: string;
} {
  const base = createInitialProject('React Component Secondary Motion Runtime');
  const page = base.pages[0];
  const body = {
    ...createRectNode(0),
    id: 'secondary-body',
    name: 'Secondary Motion Body',
    x: 0,
    y: 30,
    width: 60,
    height: 24,
  };
  const hair = {
    ...createRectNode(1),
    id: 'secondary-hair',
    name: 'Secondary Motion Hair',
    x: 60,
    y: 44,
    width: 40,
    height: 12,
  };
  const rig: RigDefinition = {
    id: 'secondary-component-rig',
    name: 'Secondary Component Rig',
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: 20, y: 50 },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 60 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
      },
      {
        id: 'hair',
        name: 'Hair',
        parentBoneId: 'root',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 40 },
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true, elasticSpring: enableSpring },
        ...(enableSpring
          ? { secondaryMotion: { stiffness: 180, damping: 12, inertiaSeconds: 0.4, linearInertiaSeconds: 0.06, maxAngleDeg: 45 } }
          : {}),
      },
    ],
    bindings: [
      {
        id: 'secondary-body-binding',
        kind: 'rigid',
        boneId: 'root',
        targetNodeId: body.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: body.width,
        bindHeight: body.height,
      },
      {
        id: 'secondary-hair-binding',
        kind: 'rigid',
        boneId: 'hair',
        targetNodeId: hair.id,
        offsetX: 0,
        offsetY: 0,
        rotationOffsetDeg: 0,
        inheritScale: true,
        bindWidth: hair.width,
        bindHeight: hair.height,
      },
    ],
  };
  const clip: AnimationClip = {
    id: 'component-secondary-motion-clip',
    name: 'Component Secondary Motion Turn',
    pageId: 'secondary-motion-component',
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [],
    boneTracks: [{
      id: 'secondary-root-track',
      rigId: rig.id,
      boneId: 'root',
      keyframes: [
        { id: 'secondary-root-start', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
        { id: 'secondary-root-end', timeMs: 1000, pose: { rotationDeg: 90 }, easing: 'linear' },
      ],
    }],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const machine: AnimationStateMachine = {
    id: 'component-secondary-motion-machine',
    name: 'Component Secondary Motion',
    schemaVersion: 1,
    pageId: 'secondary-motion-component',
    enabled: true,
    defaultStateId: 'rest',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'turn', name: 'Turn', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'rest', name: 'Rest', clipId: null, playbackMode: 'hold', speed: 1 },
      { id: 'turn', name: 'Turn', clipId: clip.id, playbackMode: 'loop', speed: 1 },
    ],
    transitions: [{
      id: 'start-turn',
      fromStateId: 'rest',
      toStateId: 'turn',
      priority: 0,
      hasExitTime: false,
      durationMs: 0,
      conditions: [{ id: 'turn-enabled', parameterId: 'turn', op: 'isTrue' }],
    }],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const component: ComponentDefinition = {
    id: 'secondary-motion-component',
    name: 'Secondary Motion Component',
    scope: 'global',
    document: {
      ...page.document,
      id: 'secondary-motion-component-document',
      name: 'Secondary Motion Component',
      width: 120,
      height: 100,
      nodes: [body, hair],
      rigs: [rig],
    },
    animations: [clip],
    stateMachines: [machine],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
  const makeInstance = (id: string, x: number): ComponentInstanceNode => ({
    ...createRectNode(2),
    id,
    name: id,
    type: 'component-instance',
    componentId: component.id,
    overrides: {},
    x,
    y: 120,
    width: 120,
    height: 100,
  });
  const first = makeInstance('secondary-instance-a', 100);
  const second = makeInstance('secondary-instance-b', 440);
  const pageWithInstances = {
    ...page,
    document: { ...page.document, nodes: [first, second] },
  };
  const project: FolioProject = {
    ...base,
    pages: base.pages.map((candidate) => candidate.id === page.id ? pageWithInstances : candidate),
    components: [component],
    stateMachines: [],
  };
  return { project, pageId: page.id };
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
    expect(script).toContain('sensorEvents: {');
    expect(script).toContain('enteredSensorIds');
    expect(script).toContain('exitedSensorIds');
    expect(script).toContain('overlappingSensorIds');
    expect(script).toContain('rootMotionDelta');
    expect(script).toContain('supportAdjustment');
    expect(script).toContain('crouchHeight');
    expect(script).toContain('crouching');
    expect(script).toContain('function createRigSecondaryMotionKernel()');
    expect(script).toContain('hasSecondaryMotion: hasSecondaryMotion');
    expect(script).toContain('secondaryMotionState: hasSecondaryMotion ? rigSecondaryMotionKernel.createState() : null');
    expect(script).toContain('if (inst.hasSecondaryMotion)');
    expect(script).toContain('rigSecondaryMotionKernel.step(inst.secondaryMotionState, m.rigs, bonePoses, deltaMs)');
    const generatedScript = script ?? '';
    const posePipelineStart = generatedScript.indexOf('function evaluateInstancePose(inst');
    const posePipelineEnd = generatedScript.indexOf('function pickMatchingTransition(inst', posePipelineStart);
    const posePipeline = generatedScript.slice(posePipelineStart, posePipelineEnd);
    const springStepIndex = posePipeline.indexOf('rigSecondaryMotionKernel.step(inst.secondaryMotionState, m.rigs, bonePoses, deltaMs)');
    const constraintsIndex = posePipeline.indexOf('applyMachineRigConstraints(inst, bonePoses)');
    expect(springStepIndex).toBeGreaterThanOrEqual(0);
    expect(constraintsIndex).toBeGreaterThan(springStepIndex);
    // Constraint-only rest states must still enter the rig pipeline in generated runtimes.
    expect(posePipeline).toContain('(m.followConstraints && m.followConstraints.length)');
    expect(posePipeline).toContain('(m.aimConstraints && m.aimConstraints.length)');

    const reactFiles = compileReactProjectFiles(project, page.id);
    const reactRuntime = reactFiles.map((file) => file.content).join('\n');
    expect(reactRuntime).toContain('(m.followConstraints && m.followConstraints.length)');
    expect(reactRuntime).toContain('(m.aimConstraints && m.aimConstraints.length)');
    expect(script).toContain('function collectCharacterPhysicsWorld(runtime)');
    expect(script).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
    expect(script).toContain('document.addEventListener("keydown", onKeyDown, true)');
    expect(script).toContain('document.addEventListener("visibilitychange", onVisibilityChange)');
    expect(script).toContain('window.addEventListener("blur", onWindowBlur)');
    expect(script).toContain('window.addEventListener("pagehide", onWindowBlur)');
    expect(script).toContain('window.removeEventListener("pagehide", onWindowBlur)');
    expect(script).toContain('releaseCharacterPhysicsInputs(instances)');
    expect(script).toContain('function resetAnimationClock() { lastTs = null; }');
    expect(script).toContain('function pauseAnimationLoop()');
    expect(script).toContain('function resumeAnimationLoop()');
    expect(script).toContain('pause: function () { return pauseAnimationLoop(); }');
    expect(script).toContain('resume: function () { return resumeAnimationLoop(); }');
    expect(script).toContain('document.addEventListener("visibilitychange", resetAnimationClock)');
    expect(script).toContain('window.addEventListener("blur", resetAnimationClock)');
    expect(script).toContain('window.addEventListener("pagehide", resetAnimationClock)');
    expect(script).toContain('window.addEventListener("pageshow", resetAnimationClock)');
    expect(script).toContain('runtime.rig.rootAnchorY = runtime.baseRootAnchorY + offset.y');
    expect(script).toContain('writeCharacterPhysicsParameter(instance, "isDashing", result.animation.isDashing)');
    expect(script).toContain('writeCharacterPhysicsParameter(instance, "isWallSliding", result.animation.isWallSliding)');
    expect(script).toContain('writeCharacterPhysicsParameter(instance, "velocityX", result.animation.velocityX)');
    expect(script).toContain('writeCharacterPhysicsParameter(instance, "velocityY", result.animation.velocityY)');
    expect(script).toContain('writeCharacterPhysicsParameter(instance, "isJumping", result.animation.isJumping)');
    expect(script).toContain('writeCharacterPhysicsParameter(instance, "isFalling", result.animation.isFalling)');
    expect(script).toContain('runtime.config.keyBindings');
    expect(script).toContain('runtime.input.held[action] = isDown');
    expect(script).not.toContain('characterPhysicsInput.held');

    const html = buildLivePreviewHtml(project, { pageId: page.id });
    expect(html).toContain('data-folio-physics-solid="true"');
    expect(html).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
  });

  it('compiles elasticSpring capabilities and includes the secondary-motion runtime bridge', () => {
    const { project, page } = createPhysicsProject();
    const machine = project.stateMachines?.[0];
    const sourceRig = page.document.rigs?.[0];
    expect(machine).toBeDefined();
    expect(sourceRig).toBeDefined();
    if (!machine || !sourceRig) return;

    const hair = {
      ...createRectNode(2),
      id: 'physics-hair',
      name: 'Physics Hair',
      x: 250,
      y: 130,
      width: 12,
      height: 48,
    };
    const springRig: RigDefinition = {
      ...sourceRig,
      bones: [
        { ...sourceRig.bones[0], joint: { type: 'hinge' }, capabilities: {} },
        {
          id: 'hair',
          name: 'Hair',
          parentBoneId: 'root',
          restPose: { x: 0, y: -12, rotationDeg: 0, length: 24 },
          joint: { type: 'hinge' },
          capabilities: { elasticSpring: true },
          secondaryMotion: { stiffness: 180, damping: 12, inertiaSeconds: 0.2, linearInertiaSeconds: 0.08, maxAngleDeg: 25 },
        },
      ],
      bindings: [
        ...sourceRig.bindings,
        {
          id: 'physics-hair-binding',
          kind: 'rigid',
          boneId: 'hair',
          targetNodeId: hair.id,
          offsetX: 0,
          offsetY: 0,
          rotationOffsetDeg: 0,
          inheritScale: true,
          bindWidth: hair.width,
          bindHeight: hair.height,
        },
      ],
    };
    const springPage = {
      ...page,
      document: {
        ...page.document,
        nodes: [...page.document.nodes, hair],
        rigs: [springRig],
      },
    };
    const springMachine = {
      ...machine,
      characterPhysics: {
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        ...(machine.characterPhysics ?? {}),
        enabled: true,
        rigId: springRig.id,
        body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
      },
    };
    const springProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? springPage : candidate),
      stateMachines: [springMachine],
    };
    const payload = compilePageStateMachinesPayload(springProject, springPage);
    const compiledSpringRig = payload[0]?.rigs?.[0];
    expect(compiledSpringRig).toBeDefined();
    const compiledSpringBone = compiledSpringRig?.bones[1];
    expect((compiledSpringBone?.capabilityFlags ?? 0) & (1 << 4)).toBe(1 << 4);
    expect(compiledSpringBone?.secondaryMotion).toEqual({ stiffness: 180, damping: 12, inertiaSeconds: 0.2, linearInertiaSeconds: 0.08, maxAngleDeg: 25 });
    const script = buildLivePreviewStateMachineScript(springProject, springPage);
    expect(script).toContain('rigSecondaryMotionKernel.step(inst.secondaryMotionState, m.rigs, bonePoses, deltaMs)');
    expect(script).toContain('inst.secondaryMotionState = inst.hasSecondaryMotion ? rigSecondaryMotionKernel.createState() : null');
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

  it('compiles two Component Instances with separate physics keyboard maps and local scope dimensions', () => {
    const { project, page } = createPhysicsProject();
    const componentHero = {
      ...createRectNode(0),
      id: 'component-physics-hero',
      name: 'Component Physics Hero',
      x: 0,
      y: 0,
      width: 40,
      height: 64,
    };
    const baseComponent = buildComponentDefinitionFromNodes(
      [componentHero],
      [componentHero.id],
      'Physics Player',
      { id: 'component-physics-player' },
    );
    expect(baseComponent).toBeDefined();
    if (!baseComponent) return;

    const rig = {
      ...makeSingleRootRig(componentHero.id),
      id: 'component-physics-rig',
      rootAnchor: { x: 20, y: 32 },
    };
    const masterMachine = {
      ...project.stateMachines![0],
      id: 'component-physics-controller',
      name: 'Character Controller · Component',
      pageId: 'component-master',
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        rigId: rig.id,
        keyBindings: {
          left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c',
          attack: 'f', dash: 'e', hurt: 'h', die: 'x',
        },
      },
      parameters: [
        ...project.stateMachines![0].parameters,
        { id: 'instance-constraint-x', name: 'Instance Constraint X', type: 'number' as const, defaultValue: 80 },
        { id: 'instance-constraint-y', name: 'Instance Constraint Y', type: 'number' as const, defaultValue: 120 },
      ],
      ikConstraints: [{
        id: 'instance-ik',
        name: 'Instance IK',
        rigId: rig.id,
        endEffectorBoneId: 'root',
        targetXParameterId: 'instance-constraint-x',
        targetYParameterId: 'instance-constraint-y',
        enabled: true,
        chainLength: 1,
        maxIterations: 24,
        tolerancePx: 0.5,
        damping: 0.85,
        weight: 1,
      }],
      aimConstraints: [{
        id: 'instance-aim',
        name: 'Instance Aim',
        rigId: rig.id,
        boneId: 'root',
        targetXParameterId: 'instance-constraint-x',
        targetYParameterId: 'instance-constraint-y',
        enabled: true,
        offsetDeg: 0,
        weight: 1,
      }],
      followConstraints: [{
        id: 'instance-follow',
        name: 'Instance Follow',
        rigId: rig.id,
        boneId: 'root',
        targetXParameterId: 'instance-constraint-x',
        targetYParameterId: 'instance-constraint-y',
        enabled: true,
        maxIterations: 24,
        tolerancePx: 0.5,
        damping: 0.85,
        weight: 1,
      }],
    };
    const component = {
      ...baseComponent,
      document: { ...baseComponent.document, rigs: [rig] },
      stateMachines: [masterMachine],
    };
    const firstInstance = {
      ...createRectNode(0),
      id: 'component-player-one',
      name: 'Player One',
      type: 'component-instance' as const,
      componentId: component.id,
      overrides: {},
      x: 120, y: 100, width: 80, height: 128,
      characterPhysicsKeyBindings: { left: 'a', right: 'd', jump: 'space' },
    };
    const secondInstance = {
      ...firstInstance,
      id: 'component-player-two',
      name: 'Player Two',
      x: 520,
      characterPhysicsKeyBindings: { left: 'j', right: 'l', jump: 'i' },
    };
    const pageWithInstances = {
      ...page,
      document: { ...page.document, nodes: [firstInstance, secondInstance] },
    };
    const instanceProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? pageWithInstances : candidate),
      components: [component],
      stateMachines: [],
    };

    const payload = compilePageStateMachinesPayload(instanceProject, pageWithInstances);
    expect(payload).toHaveLength(2);
    expect(payload.map((machine) => machine.scopeKind)).toEqual(['component-instance', 'component-instance']);
    expect(payload[0].instanceId).toBe(firstInstance.id);
    expect(payload[1].instanceId).toBe(secondInstance.id);
    expect(payload[0].instanceDocumentSize).toEqual({ width: 40, height: 64 });
    expect(payload[0].characterPhysics?.keyBindings?.right).toBe('d');
    expect(payload[1].characterPhysics?.keyBindings?.right).toBe('l');
    expect(payload[0].rigs?.[0].bindings[0].targetNodeId).toBe('component-player-one__component-physics-hero');
    expect(payload[1].rigs?.[0].bindings[0].targetNodeId).toBe('component-player-two__component-physics-hero');
    for (const entry of payload) {
      expect(entry.ikConstraints).toEqual([
        expect.objectContaining({ id: 'instance-ik', rigId: rig.id, endEffectorBoneId: 'root' }),
      ]);
      expect(entry.aimConstraints).toEqual([
        expect.objectContaining({ id: 'instance-aim', rigId: rig.id, boneId: 'root' }),
      ]);
      expect(entry.followConstraints).toEqual([
        expect.objectContaining({ id: 'instance-follow', rigId: rig.id, boneId: 'root' }),
      ]);
    }

    const script = buildLivePreviewStateMachineScript(instanceProject, pageWithInstances);
    expect(script).toContain('findCharacterPhysicsComponentElement(machine.instanceId)');
    expect(script).toContain('coordinateScaleX');
    expect(script).toContain('"instanceDocumentSize":');
    expect(script).toContain('"right":"l"');
    expect(script).toContain('"ikConstraints":');
    expect(script).toContain('"aimConstraints":');
    expect(script).toContain('"followConstraints":');
    const reactFiles = compileReactProjectFiles(instanceProject, page.id);
    const reactHook = reactFiles.find((file) => file.path.endsWith('useFolioStateMachine.ts'));
    expect(reactHook).toBeDefined();
    // The hook owns shared runtime behavior; page files own their serialized machine payload.
    expect(reactHook?.content).toContain('(m.ikConstraints && m.ikConstraints.length)');
    expect(reactHook?.content).toContain('(m.aimConstraints && m.aimConstraints.length)');
    expect(reactHook?.content).toContain('(m.followConstraints && m.followConstraints.length)');
    expect(reactHook?.content).toContain('applyMachineRigConstraints(inst, bonePoses)');
    const reactPage = reactFiles.find((file) => file.content.includes('const FOLIO_STATE_MACHINES'));
    expect(reactPage).toBeDefined();
    expect(reactPage?.content).toContain('"ikConstraints":');
    expect(reactPage?.content).toContain('"aimConstraints":');
    expect(reactPage?.content).toContain('"followConstraints":');
    expect(reactPage?.content).toContain('component-player-one__component-physics-hero');
    expect(reactPage?.content).toContain('component-player-two__component-physics-hero');
    const html = buildLivePreviewHtml(instanceProject, { pageId: page.id });
    expect(html).toContain('data-folio-component-instance-id="component-player-one"');
    expect(html).toContain('data-folio-component-instance-id="component-player-two"');
  });

  it('exports sensor volumes without solid collision and dispatches scoped overlap events', () => {
    const { project, page } = createPhysicsProject();
    const sensorPage = {
      ...page,
      document: {
        ...page.document,
        nodes: page.document.nodes.map((node) =>
          node.id === 'physics-platform'
            ? { ...node, physicsColliderSensor: true }
            : node,
        ),
      },
    };
    const sensorProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? sensorPage : candidate),
    };

    const html = buildLivePreviewHtml(sensorProject, { pageId: page.id });
    const script = buildLivePreviewStateMachineScript(sensorProject, sensorPage);
    const reactFiles = compileReactProjectFiles(sensorProject, page.id);

    expect(html).toContain('data-folio-physics-sensor="true"');
    expect(html).not.toContain('data-folio-physics-solid="true"');
    expect(script).toContain('pageRoot.querySelectorAll("[data-folio-physics-solid], [data-folio-physics-sensor]")');
    expect(script).toContain('if (isSensor) collider.sensor = true;');
    expect(script).toContain('new CustomEvent("folio:physics-sensor-enter"');
    expect(script).toContain('new CustomEvent("folio:physics-sensor-exit"');
    expect(script).toContain('machineId: runtime.machineId, instanceId: runtime.instanceId, scopeKey: runtime.scopeKey');
    expect(script).toContain('var sensorEventTarget = runtime.scopeElement;');
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-sensor="true"'))).toBe(true);
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-solid="true"'))).toBe(false);
  });

  it('emits one-way collider metadata for Live Preview, HTML5, and React exports', () => {
    const { project, page } = createPhysicsProject();
    const oneWayPage = {
      ...page,
      document: {
        ...page.document,
        nodes: page.document.nodes.map((node) =>
          node.id === 'physics-platform' ? { ...node, physicsColliderOneWay: true } : node,
        ),
      },
    };
    const oneWayProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? oneWayPage : candidate),
    };

    const html = buildLivePreviewHtml(oneWayProject, { pageId: page.id });
    const script = buildLivePreviewStateMachineScript(oneWayProject, oneWayPage);
    const reactFiles = compileReactProjectFiles(oneWayProject, page.id);

    expect(html).toContain('data-folio-physics-solid="true"');
    expect(html).toContain('data-folio-physics-one-way="true"');
    expect(script).toContain('data-folio-physics-one-way');
    expect(script).toContain('collider.oneWay = true');
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-one-way="true"'))).toBe(true);
  });

  it('emits directional ramp collider metadata through Live Preview, HTML5, runtime, and React exports', () => {
    const { project, page } = createPhysicsProject();
    const rampPage = {
      ...page,
      document: {
        ...page.document,
        nodes: page.document.nodes.map((node) =>
          node.id === 'physics-platform'
            ? { ...node, physicsColliderSlope: 'rising-right' as const }
            : node,
        ),
      },
    };
    const rampProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? rampPage : candidate),
    };

    const html = buildLivePreviewHtml(rampProject, { pageId: page.id });
    const script = buildLivePreviewStateMachineScript(rampProject, rampPage);
    const reactFiles = compileReactProjectFiles(rampProject, page.id);

    expect(html).toContain('data-folio-physics-slope="rising-right"');
    expect(html).toContain('clip-path: polygon(0 100%, 100% 0, 100% 100%)');
    expect(script).toContain('data-folio-physics-slope');
    expect(script).toContain('collider.slopeDirection = slopeDirection');
    expect(script).toContain('function getTerrainSurfaceY(collider, centerX)');
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-slope="rising-right"'))).toBe(true);
    expect(reactFiles.some((file) => file.content.includes('clipPath: "polygon(0 100%, 100% 0, 100% 100%)"'))).toBe(true);
  });

  it('emits custom polyline terrain metadata and identical polygon geometry across exports', () => {
    const { project, page } = createPhysicsProject();
    const terrainPage = {
      ...page,
      document: {
        ...page.document,
        nodes: page.document.nodes.map((node) =>
          node.id === 'physics-platform'
            ? {
                ...node,
                physicsColliderMaterial: 'ice' as const,
                physicsColliderTerrain: [
                  { x: 0, y: 1 },
                  { x: 0.35, y: 0.6 },
                  { x: 0.7, y: 0.72 },
                  { x: 1, y: 1 },
                ],
              }
            : node,
        ),
      },
    };
    const terrainProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? terrainPage : candidate),
    };

    const html = buildLivePreviewHtml(terrainProject, { pageId: page.id });
    const script = buildLivePreviewStateMachineScript(terrainProject, terrainPage);
    const reactFiles = compileReactProjectFiles(terrainProject, page.id);

    expect(html).toContain('data-folio-physics-material="ice"');
    expect(html).toContain('data-folio-physics-terrain="0,100;35,60;70,72;100,100"');
    expect(html).toContain('clip-path: polygon(0% 100%, 35% 60%, 70% 72%, 100% 100%, 100% 100%, 0% 100%)');
    expect(script).toContain('data-folio-physics-terrain');
    expect(script).toContain('collider.terrainPoints = terrainPoints');
    expect(script).toContain('collider.surfaceMaterial = surfaceMaterial');
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-material="ice"'))).toBe(true);
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-terrain="0,100;35,60;70,72;100,100"'))).toBe(true);
    expect(reactFiles.some((file) => file.content.includes('clipPath: "polygon(0% 100%, 35% 60%, 70% 72%, 100% 100%, 100% 100%, 0% 100%)"'))).toBe(true);
  });

  it('exports smooth terrain mode and a sampled spline polygon to HTML and React', () => {
    const { project, page } = createPhysicsProject();
    const smoothPage = {
      ...page,
      document: {
        ...page.document,
        nodes: page.document.nodes.map((node) =>
          node.id === 'physics-platform'
            ? {
                ...node,
                physicsColliderTerrain: [{ x: 0, y: 1 }, { x: 0.5, y: 0.2 }, { x: 1, y: 1 }],
                physicsColliderTerrainMode: 'smooth' as const,
              }
            : node,
        ),
      },
    };
    const smoothProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? smoothPage : candidate),
    };
    const html = buildLivePreviewHtml(smoothProject, { pageId: page.id });
    const script = buildLivePreviewStateMachineScript(smoothProject, smoothPage);
    const reactFiles = compileReactProjectFiles(smoothProject, page.id);
    const polygon = html.match(/clip-path: polygon\(([^)]+)\)/);

    expect(html).toContain('data-folio-physics-terrain-mode="smooth"');
    expect(polygon?.[1].split(',').length).toBeGreaterThan(12);
    expect(script).toContain('data-folio-physics-terrain-mode');
    expect(script).toContain('collider.terrainMode = terrainMode');
    expect(reactFiles.some((file) => file.content.includes('data-folio-physics-terrain-mode="smooth"'))).toBe(true);
    expect(reactFiles.some((file) => file.content.includes('clipPath: "polygon('))).toBe(true);
  });

  it('emits the same character physics driver and solid collider marker in React TSX export', () => {
    const { project, page } = createPhysicsProject();
    const files = compileReactProjectFiles(project, page.id);
    const hook = files.find((file) => file.path.endsWith('useFolioStateMachine.ts'));

    expect(hook).toBeDefined();
    expect(hook?.content).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
    expect(hook?.content).toContain('const resetAnimationClock = (): void => { lastTs = null; };');
    expect(hook?.content).toContain("document.addEventListener('visibilitychange', resetAnimationClock)");
    expect(hook?.content).toContain("document.removeEventListener('visibilitychange', resetAnimationClock)");
    expect(hook?.content).toContain("window.addEventListener('blur', resetAnimationClock)");
    expect(hook?.content).toContain("window.removeEventListener('blur', resetAnimationClock)");
    expect(hook?.content).toContain("window.addEventListener('pagehide', resetAnimationClock)");
    expect(hook?.content).toContain("window.removeEventListener('pagehide', resetAnimationClock)");
    expect(hook?.content).toContain("window.addEventListener('pageshow', resetAnimationClock)");
    expect(hook?.content).toContain("window.removeEventListener('pageshow', resetAnimationClock)");
    expect(hook?.content).toContain('pause: (): boolean => {');
    expect(hook?.content).toContain('resume: (): boolean => {');
    expect(hook?.content).toContain('frameCallback = frame;');
    expect(files.some((file) => file.content.includes('data-folio-physics-solid="true"'))).toBe(true);
  });

  it.each(['aim', 'follow', 'ik'] as const)(
    'executes the generated React %s runtime and isolates two Component Instance poses',
    (kind) => {
      const { project, pageId } = createReactComponentConstraintFixture(kind);
      const harness = createReactTsxHarness(project, pageId);
      try {
        type RuntimeApi = {
          pause: () => boolean;
          setParameter: (
            scopeOrMachineId: string,
            parameterId: string,
            value: boolean | number | string,
            instanceId?: string,
          ) => boolean;
          step: (dtMs: number) => boolean;
          getSnapshots: () => Array<{
            readonly instanceId: string | null;
            readonly parameters: Array<{ readonly id: string; readonly value: boolean | number | null }>;
          }>;
        };
        const runtimeWindow = harness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi };
        const api = runtimeWindow.__FOLIO_SM__;
        expect(api).toBeDefined();
        if (!api) return;

        expect(harness.getByFolioId('constraint-instance-a__constraint-body')).not.toBeNull();
        expect(harness.getByFolioId('constraint-instance-b__constraint-body')).not.toBeNull();
        expect(api.getSnapshots().map((snapshot) => snapshot.instanceId).sort()).toEqual([
          'constraint-instance-a',
          'constraint-instance-b',
        ]);
        api.pause();

        const focusNodeId = kind === 'aim' ? 'constraint-body' : 'constraint-tip';
        const firstNodeId = 'constraint-instance-a__' + focusNodeId;
        const secondNodeId = 'constraint-instance-b__' + focusNodeId;
        const beforeFirst = harness.getDomStyle(firstNodeId).transform;
        const beforeSecond = harness.getDomStyle(secondNodeId).transform;
        expect(beforeFirst).toBeTruthy();
        expect(beforeSecond).toBeTruthy();

        const nextTarget = kind === 'aim' ? { x: 20, y: 150 } : { x: 80, y: 0 };
        expect(api.setParameter('component-constraint-machine', 'target-x', nextTarget.x, 'constraint-instance-a')).toBe(true);
        expect(api.setParameter('component-constraint-machine', 'target-y', nextTarget.y, 'constraint-instance-a')).toBe(true);
        api.step(0);

        const afterFirst = harness.getDomStyle(firstNodeId).transform;
        const afterSecond = harness.getDomStyle(secondNodeId).transform;
        expect(afterFirst).not.toBe(beforeFirst);
        expect(afterSecond).toBe(beforeSecond);

        const snapshots = api.getSnapshots();
        const firstSnapshot = snapshots.find((snapshot) => snapshot.instanceId === 'constraint-instance-a');
        const secondSnapshot = snapshots.find((snapshot) => snapshot.instanceId === 'constraint-instance-b');
        expect(firstSnapshot?.parameters.find((parameter) => parameter.id === 'target-y')?.value).toBe(nextTarget.y);
        expect(secondSnapshot?.parameters.find((parameter) => parameter.id === 'target-y')?.value).toBe(kind === 'aim' ? 50 : 100);
      } finally {
        harness.unmount();
      }
    },
  );


  it('keeps HTML5 and React Character Physics state, input, and rig transforms in parity', () => {
    const { project, page } = createPhysicsProject();
    const script = buildLivePreviewStateMachineScript(project, page);
    expect(script).not.toBeNull();
    if (!script) return;

    const htmlHarness = createPreviewDomHarness(script, ['physics-hero', 'physics-platform'], {
      pageWidth: page.document.width,
      pageHeight: page.document.height,
      initialAttrsById: {
        'physics-platform': { 'data-folio-physics-solid': 'true' },
      },
      initialRectById: {
        'physics-platform': {
          left: 0,
          top: 860,
          width: page.document.width,
          height: 80,
        },
      },
    });
    const reactHarness = createReactTsxHarness(project, page.id);

    try {
      type PhysicsSnapshot = {
        readonly active: boolean;
        readonly state: {
          readonly position: { readonly x: number; readonly y: number };
          readonly velocity: { readonly x: number; readonly y: number };
          readonly grounded: boolean;
          readonly groundedColliderId: string | null;
          readonly tick: number;
          readonly jumpBufferRemainingMs: number;
          readonly coyoteTimeRemainingMs: number;
        };
        readonly input: {
          readonly held: Record<string, boolean>;
          readonly pressed: Record<string, boolean>;
          readonly released: Record<string, boolean>;
        };
        readonly sampling: {
          readonly colliders: readonly { readonly id: string; readonly x: number; readonly y: number; readonly width: number; readonly height: number }[];
        };
      };
      type RuntimeApi = {
        pause: () => boolean;
        step: (dtMs: number) => boolean;
        getCharacterPhysicsSnapshots: () => PhysicsSnapshot[];
      };
      const htmlApi = (htmlHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const reactApi = (reactHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(htmlApi).toBeDefined();
      expect(reactApi).toBeDefined();
      if (!htmlApi || !reactApi) return;

      expect(htmlApi.pause()).toBe(true);
      expect(reactApi.pause()).toBe(true);

      const readPhysics = (api: RuntimeApi) => {
        const snapshot = api.getCharacterPhysicsSnapshots()[0];
        expect(snapshot?.active).toBe(true);
        if (!snapshot) return null;
        return {
          state: snapshot.state,
          input: snapshot.input,
          colliders: snapshot.sampling.colliders.map((collider) => ({
            id: collider.id,
            x: collider.x,
            y: collider.y,
            width: collider.width,
            height: collider.height,
          })),
        };
      };
      const assertParity = () => {
        expect(readPhysics(htmlApi)).toEqual(readPhysics(reactApi));
        expect(htmlHarness.elements.get('physics-hero')?.style.transform ?? '').toBe(
          reactHarness.getDomStyle('physics-hero').transform ?? '',
        );
      };

      assertParity();
      for (let frame = 0; frame < 100; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(readPhysics(htmlApi)?.state.grounded).toBe(true);

      htmlHarness.keydown('d');
      reactHarness.keydown('d');
      expect(readPhysics(htmlApi)?.input.held.right).toBe(true);
      expect(readPhysics(reactApi)?.input.held.right).toBe(true);
      for (let frame = 0; frame < 24; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(readPhysics(htmlApi)?.state.velocity.x).toBeGreaterThan(0);

      htmlHarness.keyup('d');
      reactHarness.keyup('d');
      for (let frame = 0; frame < 36; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(readPhysics(htmlApi)?.input.held.right).toBe(false);
      expect(readPhysics(reactApi)?.input.held.right).toBe(false);
      expect(reactHarness.getDomStyle('physics-hero').transform).toBe(
        htmlHarness.elements.get('physics-hero')?.style.transform,
      );
    } finally {
      reactHarness.unmount();
    }
  });


  it('keeps multiple HTML5 and React Character Physics controllers isolated at runtime', () => {
    const { project, page } = createPhysicsProject();
    const originalMachine = project.stateMachines?.[0];
    const firstRig = page.document.rigs?.[0];
    expect(originalMachine).toBeDefined();
    expect(firstRig).toBeDefined();
    if (!originalMachine || !firstRig) return;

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
      ...originalMachine,
      layer: { weight: 1, priority: 0 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        characterCollisionEnabled: true,
        rigId: firstRig.id,
        keyBindings: {
          left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c',
          attack: 'f', dash: 'e', hurt: 'h', die: 'x',
        },
      },
    };
    const secondMachine = {
      ...originalMachine,
      id: 'character-controller-two',
      name: 'Character Controller Two',
      layer: { weight: 1, priority: 1 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        characterCollisionEnabled: true,
        rigId: secondRig.id,
        keyBindings: {
          left: 'j', right: 'l', run: 'shift', jump: 'i', crouch: 'k',
          attack: 'o', dash: 'p', hurt: 'u', die: 'y',
        },
      },
    };
    const multiProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? multiPage : candidate),
      stateMachines: [secondMachine, firstMachine],
    };
    const script = buildLivePreviewStateMachineScript(multiProject, multiPage);
    expect(script).not.toBeNull();
    if (!script) return;

    const htmlHarness = createPreviewDomHarness(
      script,
      ['physics-hero', 'physics-hero-two', 'physics-platform'],
      {
        pageWidth: multiPage.document.width,
        pageHeight: multiPage.document.height,
        initialAttrsById: {
          'physics-platform': { 'data-folio-physics-solid': 'true' },
        },
        initialRectById: {
          'physics-platform': {
            left: 0,
            top: 860,
            width: multiPage.document.width,
            height: 80,
          },
        },
      },
    );
    const reactHarness = createReactTsxHarness(multiProject, page.id);

    try {
      type PhysicsSnapshot = {
        readonly machineId: string;
        readonly active: boolean;
        readonly state: {
          readonly position: { readonly x: number; readonly y: number };
          readonly velocity: { readonly x: number; readonly y: number };
          readonly grounded: boolean;
          readonly groundedColliderId: string | null;
          readonly tick: number;
        };
        readonly input: {
          readonly held: Record<string, boolean>;
          readonly pressed: Record<string, boolean>;
          readonly released: Record<string, boolean>;
        };
        readonly sampling: {
          readonly colliders: readonly {
            readonly id: string;
            readonly x: number;
            readonly y: number;
            readonly width: number;
            readonly height: number;
          }[];
        };
      };
      type RuntimeApi = {
        pause: () => boolean;
        step: (dtMs: number) => boolean;
        getCharacterPhysicsSnapshots: () => PhysicsSnapshot[];
      };
      const htmlApi = (htmlHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const reactApi = (reactHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(htmlApi).toBeDefined();
      expect(reactApi).toBeDefined();
      if (!htmlApi || !reactApi) return;

      expect(htmlApi.pause()).toBe(true);
      expect(reactApi.pause()).toBe(true);

      const readActive = (api: RuntimeApi) => api.getCharacterPhysicsSnapshots()
        .filter((snapshot) => snapshot.active)
        .sort((a, b) => a.machineId.localeCompare(b.machineId))
        .map((snapshot) => ({
          machineId: snapshot.machineId,
          state: snapshot.state,
          input: snapshot.input,
          colliders: snapshot.sampling.colliders.map((collider) => ({
            id: collider.id,
            x: collider.x,
            y: collider.y,
            width: collider.width,
            height: collider.height,
          })),
        }));
      const getCharacter = (api: RuntimeApi, machineId: string) => {
        const snapshot = api.getCharacterPhysicsSnapshots().find((entry) => entry.machineId === machineId);
        expect(snapshot?.active).toBe(true);
        if (!snapshot) throw new Error('Missing Character Physics runtime: ' + machineId);
        return snapshot;
      };
      const assertParity = () => {
        expect(readActive(htmlApi)).toEqual(readActive(reactApi));
        for (const id of ['physics-hero', 'physics-hero-two']) {
          expect(htmlHarness.elements.get(id)?.style.transform ?? '').toBe(
            reactHarness.getDomStyle(id).transform ?? '',
          );
        }
      };

      expect(readActive(htmlApi)).toHaveLength(2);
      expect(readActive(reactApi)).toHaveLength(2);
      assertParity();

      for (let frame = 0; frame < 110; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, firstMachine.id).state.grounded).toBe(true);
      expect(getCharacter(htmlApi, secondMachine.id).state.grounded).toBe(true);

      const secondXBeforeFirstInput = getCharacter(htmlApi, secondMachine.id).state.position.x;
      htmlHarness.keydown('d');
      reactHarness.keydown('d');
      expect(getCharacter(htmlApi, firstMachine.id).input.held.right).toBe(true);
      expect(Boolean(getCharacter(htmlApi, secondMachine.id).input.held.right)).toBe(false);
      expect(getCharacter(reactApi, firstMachine.id).input.held.right).toBe(true);
      expect(Boolean(getCharacter(reactApi, secondMachine.id).input.held.right)).toBe(false);
      for (let frame = 0; frame < 24; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, firstMachine.id).state.velocity.x).toBeGreaterThan(0);
      expect(getCharacter(htmlApi, secondMachine.id).state.velocity.x).toBeCloseTo(0, 5);
      expect(getCharacter(htmlApi, secondMachine.id).state.position.x).toBeCloseTo(secondXBeforeFirstInput, 5);

      htmlHarness.keyup('d');
      reactHarness.keyup('d');
      expect(Boolean(getCharacter(htmlApi, firstMachine.id).input.held.right)).toBe(false);
      expect(Boolean(getCharacter(htmlApi, secondMachine.id).input.held.right)).toBe(false);

      htmlHarness.keydown('l');
      reactHarness.keydown('l');
      expect(Boolean(getCharacter(htmlApi, firstMachine.id).input.held.right)).toBe(false);
      expect(getCharacter(htmlApi, secondMachine.id).input.held.right).toBe(true);
      expect(getCharacter(reactApi, firstMachine.id).input.held.right).toBe(false);
      expect(getCharacter(reactApi, secondMachine.id).input.held.right).toBe(true);
      for (let frame = 0; frame < 24; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, secondMachine.id).state.velocity.x).toBeGreaterThan(0);
      expect(Boolean(getCharacter(htmlApi, firstMachine.id).input.held.right)).toBe(false);

      htmlHarness.keyup('l');
      reactHarness.keyup('l');
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();
      expect(Boolean(getCharacter(htmlApi, firstMachine.id).input.held.right)).toBe(false);
      expect(Boolean(getCharacter(htmlApi, secondMachine.id).input.held.right)).toBe(false);

      // Simultaneous head-on movement must not tunnel through either character.
      htmlHarness.keydown('d');
      htmlHarness.keydown('j');
      reactHarness.keydown('d');
      reactHarness.keydown('j');
      for (let frame = 0; frame < 90; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, firstMachine.id).input.held.right).toBe(true);
      expect(getCharacter(htmlApi, secondMachine.id).input.held.left).toBe(true);
      expect(getCharacter(reactApi, firstMachine.id).input.held.right).toBe(true);
      expect(getCharacter(reactApi, secondMachine.id).input.held.left).toBe(true);
      const resistedFirstStartX = getCharacter(htmlApi, firstMachine.id).state.position.x;
      const resistedSecondStartX = getCharacter(htmlApi, secondMachine.id).state.position.x;
      for (let frame = 0; frame < 30; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      const resistedFirstState = getCharacter(htmlApi, firstMachine.id).state;
      const resistedSecondState = getCharacter(htmlApi, secondMachine.id).state;
      expect(resistedFirstState.position.x).toBeCloseTo(resistedFirstStartX, 1);
      expect(resistedSecondState.position.x).toBeCloseTo(resistedSecondStartX, 1);
      expect(resistedSecondState.position.x - resistedFirstState.position.x)
        .toBeGreaterThanOrEqual(DEFAULT_CHARACTER_PHYSICS_CONFIG.body.width - 0.5);
      expect(resistedFirstState.velocity.x).toBeCloseTo(0, 5);
      expect(resistedSecondState.velocity.x).toBeCloseTo(0, 5);

      htmlHarness.keyup('d');
      htmlHarness.keyup('j');
      reactHarness.keyup('d');
      reactHarness.keyup('j');
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();
      const firstCollisionState = getCharacter(htmlApi, firstMachine.id).state;
      const secondCollisionState = getCharacter(htmlApi, secondMachine.id).state;
      expect(firstCollisionState.position.x).toBeLessThan(secondCollisionState.position.x);
      expect(secondCollisionState.position.x - firstCollisionState.position.x)
        .toBeGreaterThanOrEqual(DEFAULT_CHARACTER_PHYSICS_CONFIG.body.width - 0.5);
      expect(firstCollisionState.velocity.x).toBeCloseTo(0, 5);
      expect(secondCollisionState.velocity.x).toBeCloseTo(0, 5);
      expect(getCharacter(reactApi, firstMachine.id).state.position.x).toBeCloseTo(firstCollisionState.position.x, 5);
      expect(getCharacter(reactApi, secondMachine.id).state.position.x).toBeCloseTo(secondCollisionState.position.x, 5);

      // A single moving character can push a passive character while preserving contact.
      const pusherXBefore = firstCollisionState.position.x;
      const pushedXBefore = secondCollisionState.position.x;
      htmlHarness.keydown('d');
      reactHarness.keydown('d');
      for (let frame = 0; frame < 45; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      const pusherWhilePushing = getCharacter(htmlApi, firstMachine.id).state;
      const pushedWhilePushing = getCharacter(htmlApi, secondMachine.id).state;
      expect(pusherWhilePushing.position.x).toBeGreaterThan(pusherXBefore + 20);
      expect(pushedWhilePushing.position.x).toBeGreaterThan(pushedXBefore + 20);
      expect(pushedWhilePushing.position.x - pusherWhilePushing.position.x)
        .toBeGreaterThanOrEqual(DEFAULT_CHARACTER_PHYSICS_CONFIG.body.width - 0.5);
      expect(pushedWhilePushing.position.x - pusherWhilePushing.position.x)
        .toBeLessThanOrEqual(DEFAULT_CHARACTER_PHYSICS_CONFIG.body.width + 1);
      expect(getCharacter(reactApi, firstMachine.id).state.position.x).toBeCloseTo(pusherWhilePushing.position.x, 5);
      expect(getCharacter(reactApi, secondMachine.id).state.position.x).toBeCloseTo(pushedWhilePushing.position.x, 5);

      // After input release the pushed body may continue on its inherited momentum.
      htmlHarness.keyup('d');
      reactHarness.keyup('d');
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();
    } finally {
      reactHarness.unmount();
    }
  });




  it('stops a pushed Character Physics body against an environmental wall in HTML5 and React', () => {
    const { project, page } = createPhysicsProject();
    const originalMachine = project.stateMachines?.[0];
    const firstRig = page.document.rigs?.[0];
    expect(originalMachine).toBeDefined();
    expect(firstRig).toBeDefined();
    if (!originalMachine || !firstRig) return;

    const secondHero = {
      ...createRectNode(2),
      id: 'physics-wall-target',
      name: 'Wall Push Target',
      x: 260,
      y: 796,
      width: 40,
      height: 64,
    };
    const wall = {
      ...createRectNode(3),
      id: 'physics-push-wall',
      name: 'Push Wall',
      x: 350,
      y: 796,
      width: 40,
      height: 64,
      physicsCollider: true,
    };
    const secondRig = {
      ...makeSingleRootRig(secondHero.id),
      id: 'physics-wall-target-rig',
      name: 'Wall Push Target Rig',
      rootAnchor: { x: 280, y: 828 },
    };
    const wallPage = {
      ...page,
      document: {
        ...page.document,
        nodes: [...page.document.nodes, secondHero, wall],
        rigs: [firstRig, secondRig],
      },
    };
    const firstMachine = {
      ...originalMachine,
      layer: { weight: 1, priority: 0 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        characterCollisionEnabled: true,
        rigId: firstRig.id,
        keyBindings: {
          left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c',
          attack: 'f', dash: 'e', hurt: 'h', die: 'x',
        },
      },
    };
    const secondMachine = {
      ...originalMachine,
      id: 'character-controller-wall-target',
      name: 'Wall Target Controller',
      layer: { weight: 1, priority: 1 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        characterCollisionEnabled: true,
        rigId: secondRig.id,
        keyBindings: {
          left: 'j', right: 'l', run: 'shift', jump: 'i', crouch: 'k',
          attack: 'o', dash: 'p', hurt: 'u', die: 'y',
        },
      },
    };
    const wallProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? wallPage : candidate),
      stateMachines: [secondMachine, firstMachine],
    };
    const script = buildLivePreviewStateMachineScript(wallProject, wallPage);
    expect(script).not.toBeNull();
    if (!script) return;

    const characterIds = ['physics-hero', secondHero.id];
    const htmlHarness = createPreviewDomHarness(
      script,
      [...characterIds, 'physics-platform', wall.id],
      {
        pageWidth: wallPage.document.width,
        pageHeight: wallPage.document.height,
        initialAttrsById: {
          'physics-platform': { 'data-folio-physics-solid': 'true' },
          [wall.id]: { 'data-folio-physics-solid': 'true' },
        },
        initialRectById: {
          'physics-platform': {
            left: 0,
            top: 860,
            width: wallPage.document.width,
            height: 80,
          },
          [wall.id]: {
            left: 350,
            top: 796,
            width: 40,
            height: 64,
          },
        },
      },
    );
    const reactHarness = createReactTsxHarness(wallProject, page.id);

    try {
      type PhysicsSnapshot = {
        readonly machineId: string;
        readonly active: boolean;
        readonly state: {
          readonly position: { readonly x: number; readonly y: number };
          readonly velocity: { readonly x: number; readonly y: number };
          readonly grounded: boolean;
        };
        readonly input: {
          readonly held: Record<string, boolean>;
          readonly pressed: Record<string, boolean>;
          readonly released: Record<string, boolean>;
        };
        readonly sampling: {
          readonly colliders: readonly {
            readonly id: string;
            readonly x: number;
            readonly y: number;
            readonly width: number;
            readonly height: number;
          }[];
        };
      };
      type RuntimeApi = {
        pause: () => boolean;
        step: (dtMs: number) => boolean;
        getCharacterPhysicsSnapshots: () => PhysicsSnapshot[];
      };
      const htmlApi = (htmlHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const reactApi = (reactHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(htmlApi).toBeDefined();
      expect(reactApi).toBeDefined();
      if (!htmlApi || !reactApi) return;

      expect(htmlApi.pause()).toBe(true);
      expect(reactApi.pause()).toBe(true);
      const readActive = (api: RuntimeApi) => api.getCharacterPhysicsSnapshots()
        .filter((snapshot) => snapshot.active)
        .sort((a, b) => a.machineId.localeCompare(b.machineId))
        .map((snapshot) => ({
          machineId: snapshot.machineId,
          state: snapshot.state,
          input: snapshot.input,
          colliders: snapshot.sampling.colliders.map((collider) => ({
            id: collider.id,
            x: collider.x,
            y: collider.y,
            width: collider.width,
            height: collider.height,
          })),
        }));
      const getCharacter = (api: RuntimeApi, machineId: string) => {
        const snapshot = api.getCharacterPhysicsSnapshots().find((entry) => entry.machineId === machineId);
        expect(snapshot?.active).toBe(true);
        if (!snapshot) throw new Error('Missing Character Physics runtime: ' + machineId);
        return snapshot;
      };
      const assertParity = () => {
        expect(readActive(htmlApi)).toEqual(readActive(reactApi));
        for (const id of characterIds) {
          expect(htmlHarness.elements.get(id)?.style.transform ?? '').toBe(
            reactHarness.getDomStyle(id).transform ?? '',
          );
        }
      };

      for (let frame = 0; frame < 110; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, firstMachine.id).state.grounded).toBe(true);
      expect(getCharacter(htmlApi, secondMachine.id).state.grounded).toBe(true);
      const pusherStartX = getCharacter(htmlApi, firstMachine.id).state.position.x;
      const targetStartX = getCharacter(htmlApi, secondMachine.id).state.position.x;
      expect(targetStartX - pusherStartX).toBeCloseTo(40, 1);

      htmlHarness.keydown('d');
      reactHarness.keydown('d');
      for (let frame = 0; frame < 150; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      htmlHarness.keyup('d');
      reactHarness.keyup('d');
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();

      const pusherSnapshot = getCharacter(htmlApi, firstMachine.id);
      const targetSnapshot = getCharacter(htmlApi, secondMachine.id);
      const pusherFinal = pusherSnapshot.state;
      const targetFinal = targetSnapshot.state;
      expect(pusherFinal.position.x).toBeGreaterThan(pusherStartX + 20);
      expect(targetFinal.position.x).toBeGreaterThan(targetStartX + 20);
      expect(targetFinal.position.x - pusherFinal.position.x)
        .toBeCloseTo(DEFAULT_CHARACTER_PHYSICS_CONFIG.body.width, 1);
      expect(targetFinal.position.x + DEFAULT_CHARACTER_PHYSICS_CONFIG.body.width / 2)
        .toBeLessThanOrEqual(350.5);
      expect(pusherFinal.velocity.x).toBeCloseTo(0, 3);
      expect(targetFinal.velocity.x).toBeCloseTo(0, 3);
      expect(targetSnapshot.sampling.colliders.some((collider) => collider.id === 'node:physics-push-wall')).toBe(true);
      expect(getCharacter(reactApi, firstMachine.id).state.position.x).toBeCloseTo(pusherFinal.position.x, 5);
      expect(getCharacter(reactApi, secondMachine.id).state.position.x).toBeCloseTo(targetFinal.position.x, 5);
    } finally {
      reactHarness.unmount();
    }
  });


  it('supports stacked Character Physics actors and carries riders on moving actors in HTML5 and React', () => {
    const { project, page } = createPhysicsProject();
    const sourceMachine = project.stateMachines?.[0];
    const sourceRig = page.document.rigs?.[0];
    expect(sourceMachine).toBeDefined();
    expect(sourceRig).toBeDefined();
    if (!sourceMachine || !sourceRig) return;

    const lowerHero = {
      ...page.document.nodes.find((node) => node.id === 'physics-hero')!,
      y: 796,
    };
    const upperHero = {
      ...createRectNode(2),
      id: 'physics-hero-upper',
      name: 'Upper Character',
      x: 220,
      y: 600,
      width: 40,
      height: 64,
    };
    const lowerRig = {
      ...sourceRig,
      rootAnchor: { x: 240, y: 828 },
    };
    const upperRig = {
      ...makeSingleRootRig(upperHero.id),
      id: 'physics-character-rig-upper',
      name: 'Upper Character Rig',
      rootAnchor: { x: 240, y: 632 },
    };
    const stackPage = {
      ...page,
      document: {
        ...page.document,
        nodes: [lowerHero, upperHero, ...page.document.nodes.filter((node) => node.id !== 'physics-hero')],
        rigs: [lowerRig, upperRig],
      },
    };
    const lowerMachine = {
      ...sourceMachine,
      layer: { weight: 1, priority: 0 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        characterCollisionEnabled: true,
        rigId: lowerRig.id,
        keyBindings: {
          left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c',
          attack: 'f', dash: 'e', hurt: 'h', die: 'x',
        },
      },
    };
    const upperMachine = {
      ...sourceMachine,
      id: 'character-controller-upper',
      name: 'Character Controller Upper',
      layer: { weight: 1, priority: 1 },
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        characterCollisionEnabled: true,
        rigId: upperRig.id,
        keyBindings: {
          left: 'j', right: 'l', run: 'shift', jump: 'i', crouch: 'k',
          attack: 'o', dash: 'p', hurt: 'u', die: 'y',
        },
      },
    };
    const stackProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? stackPage : candidate),
      stateMachines: [upperMachine, lowerMachine],
    };
    const script = buildLivePreviewStateMachineScript(stackProject, stackPage);
    expect(script).not.toBeNull();
    if (!script) return;

    const htmlHarness = createPreviewDomHarness(
      script,
      ['physics-hero', 'physics-hero-upper', 'physics-platform'],
      {
        pageWidth: stackPage.document.width,
        pageHeight: stackPage.document.height,
        initialAttrsById: {
          'physics-platform': { 'data-folio-physics-solid': 'true' },
        },
        initialRectById: {
          'physics-platform': {
            left: 0,
            top: 860,
            width: stackPage.document.width,
            height: 80,
          },
        },
      },
    );
    const reactHarness = createReactTsxHarness(stackProject, page.id);

    try {
      type PhysicsSnapshot = {
        readonly machineId: string;
        readonly scopeKey: string;
        readonly active: boolean;
        readonly state: {
          readonly position: { readonly x: number; readonly y: number };
          readonly velocity: { readonly x: number; readonly y: number };
          readonly grounded: boolean;
          readonly groundedColliderId: string | null;
        };
      };
      type RuntimeApi = {
        pause: () => boolean;
        step: (dtMs: number) => boolean;
        getCharacterPhysicsSnapshots: () => PhysicsSnapshot[];
      };
      const htmlApi = (htmlHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const reactApi = (reactHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(htmlApi).toBeDefined();
      expect(reactApi).toBeDefined();
      if (!htmlApi || !reactApi) return;
      expect(htmlApi.pause()).toBe(true);
      expect(reactApi.pause()).toBe(true);

      const getCharacter = (api: RuntimeApi, machineId: string) => {
        const snapshot = api.getCharacterPhysicsSnapshots().find((entry) => entry.machineId === machineId);
        expect(snapshot?.active).toBe(true);
        if (!snapshot) throw new Error('Missing Character Physics actor: ' + machineId);
        return snapshot;
      };
      const assertParity = () => {
        const html = htmlApi.getCharacterPhysicsSnapshots()
          .filter((snapshot) => snapshot.active)
          .sort((a, b) => a.scopeKey.localeCompare(b.scopeKey))
          .map((snapshot) => ({ scopeKey: snapshot.scopeKey, state: snapshot.state }));
        const react = reactApi.getCharacterPhysicsSnapshots()
          .filter((snapshot) => snapshot.active)
          .sort((a, b) => a.scopeKey.localeCompare(b.scopeKey))
          .map((snapshot) => ({ scopeKey: snapshot.scopeKey, state: snapshot.state }));
        expect(html).toEqual(react);
        for (const id of ['physics-hero', 'physics-hero-upper']) {
          expect(htmlHarness.elements.get(id)?.style.transform ?? '').toBe(
            reactHarness.getDomStyle(id).transform ?? '',
          );
        }
      };

      for (let frame = 0; frame < 150; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }

      const lower = getCharacter(htmlApi, lowerMachine.id);
      const upper = getCharacter(htmlApi, upperMachine.id);
      expect(lower.state.grounded).toBe(true);
      expect(lower.state.position.y).toBeCloseTo(860, 3);
      expect(upper.state.grounded).toBe(true);
      expect(upper.state.groundedColliderId).toBe('__folio-character-physics__:' + lower.scopeKey);
      expect(upper.state.position.y).toBeCloseTo(lower.state.position.y - DEFAULT_CHARACTER_PHYSICS_CONFIG.body.height, 3);

      const lowerXBeforeCarry = lower.state.position.x;
      const upperXBeforeCarry = upper.state.position.x;
      htmlHarness.keydown('d');
      reactHarness.keydown('d');
      for (let frame = 0; frame < 45; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      htmlHarness.keyup('d');
      reactHarness.keyup('d');
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();

      const lowerAfterCarry = getCharacter(htmlApi, lowerMachine.id).state;
      const upperAfterCarry = getCharacter(htmlApi, upperMachine.id).state;
      expect(lowerAfterCarry.position.x).toBeGreaterThan(lowerXBeforeCarry + 30);
      expect(upperAfterCarry.position.x).toBeGreaterThan(upperXBeforeCarry + 25);
      expect(upperAfterCarry.position.x).toBeCloseTo(lowerAfterCarry.position.x, 1);
      expect(upperAfterCarry.position.y).toBeCloseTo(
        lowerAfterCarry.position.y - DEFAULT_CHARACTER_PHYSICS_CONFIG.body.height,
        3,
      );
    } finally {
      reactHarness.unmount();
    }
  });


  it('keeps HTML5 and React Component Character Physics instances isolated at runtime', async () => {
    const { project, page } = createPhysicsProject();
    const sourceMachine = project.stateMachines?.[0];
    expect(sourceMachine).toBeDefined();
    if (!sourceMachine) return;

    const componentHero = {
      ...createRectNode(0),
      id: 'component-physics-hero',
      name: 'Component Physics Hero',
      x: 20,
      y: 20,
      width: 40,
      height: 64,
    };
    const componentFloor = {
      ...createRectNode(1),
      id: 'component-physics-floor',
      name: 'Component Physics Floor',
      x: 0,
      y: 250,
      width: 200,
      height: 20,
      physicsCollider: true,
      physicsColliderMoving: true,
    };
    const componentSensor = {
      ...createRectNode(2),
      id: 'component-physics-sensor',
      name: 'Component Physics Sensor',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      physicsCollider: true,
      physicsColliderSensor: true,
    };
    const baseComponent = buildComponentDefinitionFromNodes(
      [componentHero, componentFloor, componentSensor],
      [componentHero.id, componentFloor.id, componentSensor.id],
      'Physics Player',
      { id: 'component-physics-player-runtime' },
    );
    expect(baseComponent).toBeDefined();
    if (!baseComponent) return;

    const rig = {
      ...makeSingleRootRig(componentHero.id),
      id: 'component-physics-rig-runtime',
      rootAnchor: { x: 20, y: 32 },
    };
    const masterMachine = {
      ...sourceMachine,
      id: 'component-physics-controller-runtime',
      name: 'Character Controller · Component Runtime',
      pageId: 'component-master',
      characterPhysics: {
        enabled: true,
        ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
        rigId: rig.id,
        keyBindings: {
          left: 'a', right: 'd', run: 'shift', jump: 'space', crouch: 'c',
          attack: 'f', dash: 'e', hurt: 'h', die: 'x',
        },
      },
    };
    const component = {
      ...baseComponent,
      document: { ...baseComponent.document, rigs: [rig] },
      stateMachines: [masterMachine],
    };
    const firstInstance: ComponentInstanceNode = {
      ...createRectNode(2),
      id: 'component-player-one-runtime',
      name: 'Player One Runtime',
      type: 'component-instance',
      componentId: component.id,
      overrides: {},
      x: 100,
      y: 100,
      width: 400,
      height: 500,
      characterPhysicsKeyBindings: { left: 'a', right: 'd', jump: 'space' },
    };
    const secondInstance: ComponentInstanceNode = {
      ...firstInstance,
      id: 'component-player-two-runtime',
      name: 'Player Two Runtime',
      x: 800,
      characterPhysicsKeyBindings: { left: 'j', right: 'l', jump: 'i' },
    };
    const pageWithInstances = {
      ...page,
      document: { ...page.document, nodes: [firstInstance, secondInstance] },
    };
    const instanceProject: FolioProject = {
      ...project,
      pages: project.pages.map((candidate) => candidate.id === page.id ? pageWithInstances : candidate),
      components: [component],
      stateMachines: [],
    };
    const htmlScript = buildLivePreviewStateMachineScript(instanceProject, pageWithInstances);
    expect(htmlScript).not.toBeNull();
    if (!htmlScript) return;

    const firstHeroId = firstInstance.id + '__' + componentHero.id;
    const secondHeroId = secondInstance.id + '__' + componentHero.id;
    const firstFloorId = firstInstance.id + '__' + componentFloor.id;
    const secondFloorId = secondInstance.id + '__' + componentFloor.id;
    const firstSensorId = firstInstance.id + '__' + componentSensor.id;
    const secondSensorId = secondInstance.id + '__' + componentSensor.id;
    const firstFloorRect = { left: 100, top: 100 + (250 * 500 / 270), width: 400, height: 20 * 500 / 270 };
    const secondFloorRect = { left: 800, top: 100 + (250 * 500 / 270), width: 400, height: 20 * 500 / 270 };
    const htmlHarness = createPreviewDomHarness(
      htmlScript,
      [
        firstInstance.id,
        secondInstance.id,
        firstHeroId,
        secondHeroId,
        firstFloorId,
        secondFloorId,
        firstSensorId,
        secondSensorId,
      ],
      {
        pageWidth: pageWithInstances.document.width,
        pageHeight: pageWithInstances.document.height,
        initialAttrsById: {
          [firstInstance.id]: { 'data-folio-component-instance-id': firstInstance.id },
          [secondInstance.id]: { 'data-folio-component-instance-id': secondInstance.id },
          [firstFloorId]: { 'data-folio-physics-solid': 'true', 'data-folio-physics-moving': 'true' },
          [secondFloorId]: { 'data-folio-physics-solid': 'true', 'data-folio-physics-moving': 'true' },
          [firstSensorId]: { 'data-folio-physics-sensor': 'true' },
          [secondSensorId]: { 'data-folio-physics-sensor': 'true' },
        },
        initialRectById: {
          [firstInstance.id]: { left: 100, top: 100, width: 400, height: 500 },
          [secondInstance.id]: { left: 800, top: 100, width: 400, height: 500 },
          [firstFloorId]: firstFloorRect,
          [secondFloorId]: secondFloorRect,
          [firstSensorId]: { left: 100, top: 100, width: 200, height: 100 * 500 / 270 },
          [secondSensorId]: { left: 800, top: 100, width: 200, height: 100 * 500 / 270 },
        },
      },
    );
    const reactHarness = createReactTsxHarness(instanceProject, page.id);

    try {
      type PhysicsSnapshot = {
        readonly scopeKey: string;
        readonly active: boolean;
        readonly geometry: {
          readonly coordinateScaleX: number;
          readonly coordinateScaleY: number;
        };
        readonly state: {
          readonly position: { readonly x: number; readonly y: number };
          readonly velocity: { readonly x: number; readonly y: number };
          readonly grounded: boolean;
          readonly groundedColliderId: string | null;
          readonly tick: number;
          readonly overlappingSensorIds: readonly string[];
        };
        readonly input: {
          readonly held: Record<string, boolean>;
          readonly pressed: Record<string, boolean>;
          readonly released: Record<string, boolean>;
        };
        readonly sampling: {
          readonly colliders: readonly {
            readonly id: string;
            readonly x: number;
            readonly y: number;
            readonly width: number;
              readonly height: number;
            readonly sensor?: boolean;
            readonly velocityX?: number;
            readonly motionDeltaX?: number;
          }[];
        };
      };
      type RuntimeApi = {
        pause: () => boolean;
        step: (dtMs: number) => boolean;
        getCharacterPhysicsSnapshots: () => PhysicsSnapshot[];
      };
      const htmlApi = (htmlHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const reactApi = (reactHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(htmlApi).toBeDefined();
      expect(reactApi).toBeDefined();
      if (!htmlApi || !reactApi) return;

      expect(htmlApi.pause()).toBe(true);
      expect(reactApi.pause()).toBe(true);

      const readSensorEvents = (events: readonly { detail?: unknown }[]) => events.flatMap((event) => {
        const detail = event.detail as { sensorIds?: unknown } | undefined;
        return Array.isArray(detail?.sensorIds)
          ? detail.sensorIds.filter((id): id is string => typeof id === 'string')
          : [];
      });
      const htmlFirstSensorEvents = () => readSensorEvents(htmlHarness.getDispatchedEvents(firstInstance.id, 'folio:physics-sensor-enter'));
      const htmlSecondSensorEvents = () => readSensorEvents(htmlHarness.getDispatchedEvents(secondInstance.id, 'folio:physics-sensor-enter'));
      const reactFirstSensorEvents = () => readSensorEvents(reactHarness.getDispatchedEvents(firstInstance.id, 'folio:physics-sensor-enter'));
      const reactSecondSensorEvents = () => readSensorEvents(reactHarness.getDispatchedEvents(secondInstance.id, 'folio:physics-sensor-enter'));
      const htmlFirstSensorExitEvents = () => readSensorEvents(htmlHarness.getDispatchedEvents(firstInstance.id, 'folio:physics-sensor-exit'));
      const htmlSecondSensorExitEvents = () => readSensorEvents(htmlHarness.getDispatchedEvents(secondInstance.id, 'folio:physics-sensor-exit'));
      const reactFirstSensorExitEvents = () => readSensorEvents(reactHarness.getDispatchedEvents(firstInstance.id, 'folio:physics-sensor-exit'));
      const reactSecondSensorExitEvents = () => readSensorEvents(reactHarness.getDispatchedEvents(secondInstance.id, 'folio:physics-sensor-exit'));

      const getCharacter = (api: RuntimeApi, instanceId: string) => {
        const scopeKey = 'instance:' + instanceId + ':' + masterMachine.id;
        const snapshot = api.getCharacterPhysicsSnapshots().find((entry) => entry.scopeKey === scopeKey);
        expect(snapshot?.active).toBe(true);
        if (!snapshot) throw new Error('Missing Component Character Physics runtime: ' + instanceId);
        return snapshot;
      };
      const readActive = (api: RuntimeApi) => api.getCharacterPhysicsSnapshots()
        .filter((snapshot) => snapshot.active)
        .sort((a, b) => a.scopeKey.localeCompare(b.scopeKey))
        .map((snapshot) => ({
          scopeKey: snapshot.scopeKey,
          geometry: snapshot.geometry,
          state: snapshot.state,
          input: snapshot.input,
          colliders: snapshot.sampling.colliders.map((collider) => ({
            id: collider.id,
            x: collider.x,
            y: collider.y,
            width: collider.width,
            height: collider.height,
            sensor: collider.sensor === true,
          })),
        }));
      const assertParity = () => {
        expect(readActive(htmlApi)).toEqual(readActive(reactApi));
        for (const id of [firstHeroId, secondHeroId]) {
          expect(htmlHarness.elements.get(id)?.style.transform ?? '').toBe(
            reactHarness.getDomStyle(id).transform ?? '',
          );
        }
      };

      expect(readActive(htmlApi)).toHaveLength(2);
      expect(readActive(reactApi)).toHaveLength(2);
      expect(getCharacter(htmlApi, firstInstance.id).geometry.coordinateScaleX).toBeCloseTo(2, 5);
      expect(getCharacter(htmlApi, firstInstance.id).geometry.coordinateScaleY).toBeCloseTo(500 / 270, 5);
      expect(getCharacter(htmlApi, secondInstance.id).geometry.coordinateScaleX).toBeCloseTo(2, 5);
      expect(getCharacter(htmlApi, secondInstance.id).geometry.coordinateScaleY).toBeCloseTo(500 / 270, 5);

      const firstColliders = getCharacter(htmlApi, firstInstance.id).sampling.colliders.map((collider) => collider.id);
      const secondColliders = getCharacter(htmlApi, secondInstance.id).sampling.colliders.map((collider) => collider.id);
      expect(firstColliders).toContain('node:' + firstFloorId);
      expect(firstColliders).not.toContain('node:' + secondFloorId);
      expect(secondColliders).toContain('node:' + secondFloorId);
      expect(secondColliders).not.toContain('node:' + firstFloorId);
      expect(reactHarness.getAttr(firstSensorId, 'data-folio-physics-sensor')).toBe('true');
      expect(reactHarness.getAttr(secondSensorId, 'data-folio-physics-sensor')).toBe('true');
      expect(getCharacter(htmlApi, firstInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + firstSensorId)?.sensor).toBe(true);
      expect(getCharacter(reactApi, firstInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + firstSensorId)?.sensor).toBe(true);
      expect(getCharacter(htmlApi, secondInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + secondSensorId)?.sensor).toBe(true);
      expect(getCharacter(reactApi, secondInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + secondSensorId)?.sensor).toBe(true);
      expect(getCharacter(htmlApi, firstInstance.id).state.overlappingSensorIds).toContain('node:' + firstSensorId);
      expect(getCharacter(reactApi, firstInstance.id).state.overlappingSensorIds).toContain('node:' + firstSensorId);
      expect(getCharacter(htmlApi, secondInstance.id).state.overlappingSensorIds).toContain('node:' + secondSensorId);
      expect(getCharacter(reactApi, secondInstance.id).state.overlappingSensorIds).toContain('node:' + secondSensorId);
      assertParity();

      for (let frame = 0; frame < 110; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, firstInstance.id).state.grounded).toBe(true);
      expect(getCharacter(htmlApi, secondInstance.id).state.grounded).toBe(true);
      expect(getCharacter(htmlApi, firstInstance.id).state.groundedColliderId).toBe('node:' + firstFloorId);
      expect(getCharacter(htmlApi, secondInstance.id).state.groundedColliderId).toBe('node:' + secondFloorId);
      // Both characters must leave their own sensor volumes; exit events may not
      // leak across the two independently scoped Component Instance runtimes.
      expect(htmlFirstSensorExitEvents()).toContain(firstSensorId);
      expect(htmlSecondSensorExitEvents()).toContain(secondSensorId);
      expect(reactFirstSensorExitEvents()).toContain(firstSensorId);
      expect(reactSecondSensorExitEvents()).toContain(secondSensorId);
      const reactSensorExitDispatches = reactHarness.getAllDispatchedEvents()
        .filter((event) => event.type === 'folio:physics-sensor-exit');
      expect(reactSensorExitDispatches).toEqual(expect.arrayContaining([
        expect.objectContaining({
          targetId: firstInstance.id,
          detail: expect.objectContaining({ sensorIds: expect.arrayContaining([firstSensorId]) }),
        }),
        expect.objectContaining({
          targetId: secondInstance.id,
          detail: expect.objectContaining({ sensorIds: expect.arrayContaining([secondSensorId]) }),
        }),
      ]));
      expect(htmlFirstSensorExitEvents()).not.toContain(secondSensorId);
      expect(htmlSecondSensorExitEvents()).not.toContain(firstSensorId);
      expect(reactFirstSensorExitEvents()).not.toContain(secondSensorId);
      expect(reactSecondSensorExitEvents()).not.toContain(firstSensorId);
      expect(htmlFirstSensorEvents()).toContain(firstSensorId);
      expect(htmlSecondSensorEvents()).toContain(secondSensorId);
      const reactSensorDispatches = reactHarness.getAllDispatchedEvents()
        .filter((event) => event.type === 'folio:physics-sensor-enter');
      expect(reactSensorDispatches).toEqual(expect.arrayContaining([
        expect.objectContaining({
          targetId: firstInstance.id,
          detail: expect.objectContaining({ sensorIds: expect.arrayContaining([firstSensorId]) }),
        }),
        expect.objectContaining({
          targetId: secondInstance.id,
          detail: expect.objectContaining({ sensorIds: expect.arrayContaining([secondSensorId]) }),
        }),
      ]));
      expect(reactFirstSensorEvents()).toContain(firstSensorId);
      expect(reactSecondSensorEvents()).toContain(secondSensorId);
      expect(htmlFirstSensorEvents()).not.toContain(secondSensorId);
      expect(htmlSecondSensorEvents()).not.toContain(firstSensorId);
      expect(reactFirstSensorEvents()).not.toContain(secondSensorId);
      expect(reactSecondSensorEvents()).not.toContain(firstSensorId);

      const firstPositionBeforeMovingFloor = getCharacter(htmlApi, firstInstance.id).state.position;
      const secondPositionBeforeMovingFloor = getCharacter(htmlApi, secondInstance.id).state.position;
      const reactFirstPositionBeforeMovingFloor = getCharacter(reactApi, firstInstance.id).state.position;
      const reactSecondPositionBeforeMovingFloor = getCharacter(reactApi, secondInstance.id).state.position;
      await new Promise((resolve) => setTimeout(resolve, 40));
      const movedFirstFloorRect = { ...firstFloorRect, left: firstFloorRect.left + 20 };
      htmlHarness.setRect(firstFloorId, movedFirstFloorRect);
      reactHarness.setRect(firstFloorId, movedFirstFloorRect);
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();
      const firstPositionAfterMovingFloor = getCharacter(htmlApi, firstInstance.id).state.position;
      const secondPositionAfterMovingFloor = getCharacter(htmlApi, secondInstance.id).state.position;
      const reactFirstPositionAfterMovingFloor = getCharacter(reactApi, firstInstance.id).state.position;
      const reactSecondPositionAfterMovingFloor = getCharacter(reactApi, secondInstance.id).state.position;
      expect(firstPositionAfterMovingFloor.x).toBeGreaterThan(firstPositionBeforeMovingFloor.x);
      expect(reactFirstPositionAfterMovingFloor.x).toBeGreaterThan(reactFirstPositionBeforeMovingFloor.x);
      expect(firstPositionAfterMovingFloor.y).toBeCloseTo(firstPositionBeforeMovingFloor.y, 5);
      expect(reactFirstPositionAfterMovingFloor.y).toBeCloseTo(reactFirstPositionBeforeMovingFloor.y, 5);
      expect(secondPositionAfterMovingFloor.x).toBeCloseTo(secondPositionBeforeMovingFloor.x, 5);
      expect(reactSecondPositionAfterMovingFloor.x).toBeCloseTo(reactSecondPositionBeforeMovingFloor.x, 5);
      const htmlFirstMovingFloor = getCharacter(htmlApi, firstInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + firstFloorId);
      const htmlSecondMovingFloor = getCharacter(htmlApi, secondInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + secondFloorId);
      const reactFirstMovingFloor = getCharacter(reactApi, firstInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + firstFloorId);
      const reactSecondMovingFloor = getCharacter(reactApi, secondInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + secondFloorId);
      expect(htmlFirstMovingFloor?.motionDeltaX).toBeCloseTo(20, 5);
      expect(reactFirstMovingFloor?.motionDeltaX).toBeCloseTo(20, 5);
      expect(htmlFirstMovingFloor?.velocityX).toBeGreaterThan(0);
      expect(reactFirstMovingFloor?.velocityX).toBeGreaterThan(0);
      expect(htmlSecondMovingFloor?.motionDeltaX ?? 0).toBeCloseTo(0, 5);
      expect(reactSecondMovingFloor?.motionDeltaX ?? 0).toBeCloseTo(0, 5);

      // Let the moving surface finish its sampled velocity before keyboard parity.
      await new Promise((resolve) => setTimeout(resolve, 40));
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();
      const settledHtmlFloor = getCharacter(htmlApi, firstInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + firstFloorId);
      const settledReactFloor = getCharacter(reactApi, firstInstance.id).sampling.colliders.find((collider) => collider.id === 'node:' + firstFloorId);
      expect(settledHtmlFloor?.velocityX ?? 0).toBeCloseTo(0, 5);
      expect(settledReactFloor?.velocityX ?? 0).toBeCloseTo(0, 5);

      const secondXBeforeFirstInput = getCharacter(htmlApi, secondInstance.id).state.position.x;
      htmlHarness.keydown('d');
      reactHarness.keydown('d');
      expect(getCharacter(htmlApi, firstInstance.id).input.held.right).toBe(true);
      expect(Boolean(getCharacter(htmlApi, secondInstance.id).input.held.right)).toBe(false);
      expect(getCharacter(reactApi, firstInstance.id).input.held.right).toBe(true);
      expect(Boolean(getCharacter(reactApi, secondInstance.id).input.held.right)).toBe(false);
      for (let frame = 0; frame < 24; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, firstInstance.id).state.velocity.x).toBeGreaterThan(0);
      expect(getCharacter(htmlApi, secondInstance.id).state.velocity.x).toBeCloseTo(0, 5);
      expect(getCharacter(htmlApi, secondInstance.id).state.position.x).toBeCloseTo(secondXBeforeFirstInput, 5);

      htmlHarness.keyup('d');
      reactHarness.keyup('d');
      htmlHarness.keydown('l');
      reactHarness.keydown('l');
      expect(Boolean(getCharacter(htmlApi, firstInstance.id).input.held.right)).toBe(false);
      expect(getCharacter(htmlApi, secondInstance.id).input.held.right).toBe(true);
      for (let frame = 0; frame < 24; frame += 1) {
        htmlApi.step(16);
        reactApi.step(16);
        assertParity();
      }
      expect(getCharacter(htmlApi, secondInstance.id).state.velocity.x).toBeGreaterThan(0);
      expect(Boolean(getCharacter(htmlApi, firstInstance.id).input.held.right)).toBe(false);

      htmlHarness.keyup('l');
      reactHarness.keyup('l');
      htmlApi.step(16);
      reactApi.step(16);
      assertParity();
      expect(Boolean(getCharacter(htmlApi, firstInstance.id).input.held.right)).toBe(false);
      expect(Boolean(getCharacter(htmlApi, secondInstance.id).input.held.right)).toBe(false);
    } finally {
      reactHarness.unmount();
    }
  });

  it('keeps HTML5 and React Component Secondary Motion poses in runtime parity', () => {
    const { project, pageId } = createReactComponentSecondaryMotionFixture(true);
    const page = project.pages.find((candidate) => candidate.id === pageId);
    expect(page).toBeDefined();
    if (!page) return;

    const htmlScript = buildLivePreviewStateMachineScript(project, page);
    expect(htmlScript).not.toBeNull();
    if (!htmlScript) return;

    const firstBodyId = 'secondary-instance-a__secondary-body';
    const firstHairId = 'secondary-instance-a__secondary-hair';
    const secondBodyId = 'secondary-instance-b__secondary-body';
    const secondHairId = 'secondary-instance-b__secondary-hair';
    const htmlHarness = createPreviewDomHarness(htmlScript, [
      firstBodyId,
      firstHairId,
      secondBodyId,
      secondHairId,
    ]);
    const reactHarness = createReactTsxHarness(project, pageId);

    try {
      type RuntimeApi = {
        pause: () => boolean;
        setParameter: (
          scopeOrMachineId: string,
          parameterId: string,
          value: boolean | number | string,
          instanceId?: string,
        ) => boolean;
        step: (dtMs: number) => boolean;
        getSnapshots: () => Array<{
          readonly instanceId: string | null;
          readonly activeStateId: string;
          readonly parameters: Array<{ readonly id: string; readonly value: boolean | number | null }>;
        }>;
      };
      const htmlApi = (htmlHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const reactApi = (reactHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(htmlApi).toBeDefined();
      expect(reactApi).toBeDefined();
      if (!htmlApi || !reactApi) return;

      expect(htmlApi.pause()).toBe(true);
      expect(reactApi.pause()).toBe(true);

      const readHtmlTransform = (id: string) => htmlHarness.elements.get(id)?.style.transform ?? '';
      const readReactTransform = (id: string) => reactHarness.getDomStyle(id).transform ?? '';
      const htmlInitial = {
        body: readHtmlTransform(firstBodyId),
        hair: readHtmlTransform(firstHairId),
        secondBody: readHtmlTransform(secondBodyId),
        secondHair: readHtmlTransform(secondHairId),
      };
      const reactInitial = {
        body: readReactTransform(firstBodyId),
        hair: readReactTransform(firstHairId),
        secondBody: readReactTransform(secondBodyId),
        secondHair: readReactTransform(secondHairId),
      };
      expect(htmlInitial.body).toBeTruthy();
      expect(htmlInitial.hair).toBeTruthy();
      expect(reactInitial.body).toBeTruthy();
      expect(reactInitial.hair).toBeTruthy();

      for (const api of [htmlApi, reactApi]) {
        expect(api.setParameter(
          'component-secondary-motion-machine',
          'turn',
          true,
          'secondary-instance-a',
        )).toBe(true);
      }

      for (const deltaMs of [8.3333333333, 16.6666666667, 33.3333333333, 100, 0, 12.5]) {
        expect(htmlApi.step(deltaMs)).toBeTypeOf('boolean');
        expect(reactApi.step(deltaMs)).toBeTypeOf('boolean');
      }

      expect(readHtmlTransform(firstBodyId)).toBe(readReactTransform(firstBodyId));
      expect(readHtmlTransform(firstHairId)).toBe(readReactTransform(firstHairId));
      expect(readHtmlTransform(secondBodyId)).toBe(htmlInitial.secondBody);
      expect(readHtmlTransform(secondHairId)).toBe(htmlInitial.secondHair);
      expect(readReactTransform(secondBodyId)).toBe(reactInitial.secondBody);
      expect(readReactTransform(secondHairId)).toBe(reactInitial.secondHair);
      expect(htmlApi.getSnapshots().map((snapshot) => ({
        instanceId: snapshot.instanceId,
        activeStateId: snapshot.activeStateId,
        parameters: snapshot.parameters.map((parameter) => ({ id: parameter.id, value: parameter.value })),
      }))).toEqual(reactApi.getSnapshots().map((snapshot) => ({
        instanceId: snapshot.instanceId,
        activeStateId: snapshot.activeStateId,
        parameters: snapshot.parameters.map((parameter) => ({ id: parameter.id, value: parameter.value })),
      })));
      expect(readHtmlTransform(firstHairId)).not.toBe(htmlInitial.hair);
      expect(readReactTransform(firstHairId)).not.toBe(reactInitial.hair);
    } finally {
      reactHarness.unmount();
    }
  });

  it('executes React secondary motion per Component Instance and changes only the driven spring pose', () => {
    const springFixture = createReactComponentSecondaryMotionFixture(true);
    const plainFixture = createReactComponentSecondaryMotionFixture(false);
    const harness = createReactTsxHarness(springFixture.project, springFixture.pageId);
    const plainHarness = createReactTsxHarness(plainFixture.project, plainFixture.pageId);
    try {
      type RuntimeApi = {
        pause: () => boolean;
        setParameter: (
          scopeOrMachineId: string,
          parameterId: string,
          value: boolean | number | string,
          instanceId?: string,
        ) => boolean;
        step: (dtMs: number) => boolean;
      };
      const api = (harness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      const plainApi = (plainHarness.getWindow() as unknown as { __FOLIO_SM__?: RuntimeApi }).__FOLIO_SM__;
      expect(api).toBeDefined();
      expect(plainApi).toBeDefined();
      if (!api || !plainApi) return;

      api.pause();
      plainApi.pause();
      const firstHairId = 'secondary-instance-a__secondary-hair';
      const secondHairId = 'secondary-instance-b__secondary-hair';
      const beforeFirst = harness.getDomStyle(firstHairId).transform;
      const beforeSecond = harness.getDomStyle(secondHairId).transform;
      expect(beforeFirst).toBeTruthy();
      expect(beforeSecond).toBeTruthy();

      expect(api.setParameter(
        'component-secondary-motion-machine',
        'turn',
        true,
        'secondary-instance-a',
      )).toBe(true);
      expect(plainApi.setParameter(
        'component-secondary-motion-machine',
        'turn',
        true,
        'secondary-instance-a',
      )).toBe(true);
      api.step(100);
      plainApi.step(100);

      const springFirst = harness.getDomStyle(firstHairId).transform;
      const plainFirst = plainHarness.getDomStyle(firstHairId).transform;
      const afterSecond = harness.getDomStyle(secondHairId).transform;
      expect(springFirst).not.toBe(beforeFirst);
      expect(springFirst).not.toBe(plainFirst);
      expect(afterSecond).toBe(beforeSecond);
    } finally {
      harness.unmount();
      plainHarness.unmount();
    }
  });


});
