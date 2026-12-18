import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { RigDefinition } from '../src/core/document/types';
import { createCharacterControllerPresetBundle } from '../src/app/workspace/nodeLogic/characterControllerPreset';
import { buildLivePreviewStateMachineScript } from '../src/engines/animation/stateMachineCodegen';
import { buildLivePreviewHtml } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';

function makeSingleRootRig(): RigDefinition {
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
    bindings: [],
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
      rigs: [makeSingleRootRig()],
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

    const html = buildLivePreviewHtml(project, { pageId: page.id });
    expect(html).toContain('data-folio-physics-solid="true"');
    expect(html).toContain('function stepCharacterPhysicsInstances(instances, dtMs)');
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
