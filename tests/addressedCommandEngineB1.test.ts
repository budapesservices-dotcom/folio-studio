import { describe, expect, it, vi } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { DocumentAddress } from '../src/core/document/ast';
import type {
  AnimationClip,
  AnimationStateMachine,
  ComponentDefinition,
  FolioDocument,
} from '../src/core/document/types';
import type { NativeCommand } from '../src/core/commands/types';
import {
  createComponentDocumentAddress,
  createPageDocumentAddress,
  resolveDocumentByAddress,
} from '../src/app/unifiedEditingContext';
import {
  createEditorState,
  editorReducer,
  updateDocumentByAddress,
} from '../src/app/editorReducer';
import {
  getNativeCommandDefinition,
  type NativeCommandAdapterContext,
} from '../src/app/nativeCommandRegistry';

function createFixture() {
  const project = createInitialProject('Addressed reducer fixture');
  const page = project.pages[0];
  const sharedNode = { ...createRectNode(), id: 'same-node-id', name: 'Page original' };
  page.id = 'page-home';
  page.document = {
    ...page.document,
    id: 'page-document',
    nodes: [sharedNode],
  };

  const component: ComponentDefinition = {
    id: 'component-card',
    name: 'Card',
    document: {
      ...page.document,
      id: 'component-document',
      nodes: [{ ...sharedNode, name: 'Component original' }],
    },
    createdAt: '2027-01-02T00:00:00.000Z',
    updatedAt: '2027-01-02T00:00:00.000Z',
  };
  project.components = [component];
  project.activePageId = page.id;

  const state = createEditorState(project);
  const canonical = state.project;
  const pageAddress = createPageDocumentAddress(canonical, page.id);
  const componentAddress = createComponentDocumentAddress(canonical, component.id);
  if (!pageAddress || !componentAddress) throw new Error('Fixture addresses could not be created.');

  return { state, pageAddress, componentAddress };
}

function getNode(project: ReturnType<typeof createInitialProject>, address: DocumentAddress) {
  const document = resolveDocumentByAddress(project, address);
  return document?.nodes.find((node) => node.id === 'same-node-id') ?? null;
}

describe('addressed document mutations — Phase B1.1', () => {
  it('updates only the addressed Page or Component when node IDs are identical', () => {
    const { state, pageAddress, componentAddress } = createFixture();
    const pageNode = getNode(state.project, pageAddress);
    const componentNode = getNode(state.project, componentAddress);
    if (!pageNode || !componentNode) throw new Error('Fixture node is missing.');

    const pageResult = editorReducer(state, {
      type: 'replace-node',
      node: { ...pageNode, name: 'Page changed' },
      targetAddress: pageAddress,
    });
    expect(getNode(pageResult.project, pageAddress)?.name).toBe('Page changed');
    expect(getNode(pageResult.project, componentAddress)?.name).toBe('Component original');

    const componentResult = editorReducer(state, {
      type: 'replace-node',
      node: { ...componentNode, name: 'Component changed' },
      targetAddress: componentAddress,
    });
    expect(getNode(componentResult.project, componentAddress)?.name).toBe('Component changed');
    expect(getNode(componentResult.project, pageAddress)?.name).toBe('Page original');
  });

  it('adapts a legacy Page-only mutation to the active Page address', () => {
    const { state, pageAddress, componentAddress } = createFixture();
    const pageNode = getNode(state.project, pageAddress);
    if (!pageNode) throw new Error('Page fixture node is missing.');

    const next = editorReducer(state, {
      type: 'replace-node',
      node: { ...pageNode, name: 'Legacy Page update' },
    });

    expect(getNode(next.project, pageAddress)?.name).toBe('Legacy Page update');
    expect(getNode(next.project, componentAddress)?.name).toBe('Component original');
  });

  it('rejects cross-project and stale explicit addresses without falling back to the active Page', () => {
    const { state, pageAddress, componentAddress } = createFixture();
    const pageNode = getNode(state.project, pageAddress);
    if (!pageNode) throw new Error('Page fixture node is missing.');

    const foreignAddress = { ...componentAddress, projectId: 'another-project' };
    const staleAddress = { ...componentAddress, documentId: 'deleted-document' };

    const foreignResult = editorReducer(state, {
      type: 'replace-node',
      node: { ...pageNode, name: 'Must not be written' },
      targetAddress: foreignAddress,
    });
    const staleResult = editorReducer(state, {
      type: 'replace-node',
      node: { ...pageNode, name: 'Must not be written' },
      targetAddress: staleAddress,
    });

    expect(foreignResult).toBe(state);
    expect(staleResult).toBe(state);
    expect(getNode(state.project, pageAddress)?.name).toBe('Page original');
    expect(getNode(state.project, componentAddress)?.name).toBe('Component original');
  });

  it('rejects deleted owners and invokes no updater for an unresolvable address', () => {
    const { state, componentAddress } = createFixture();
    const projectWithoutComponent = { ...state.project, components: [] };
    const updater = vi.fn((document: FolioDocument) => ({ ...document, name: 'Should not run' }));

    expect(updateDocumentByAddress(projectWithoutComponent, componentAddress, updater)).toBeNull();
    expect(updater).not.toHaveBeenCalled();
  });

  it('updates a Component document immutably while preserving the Page document', () => {
    const { state, pageAddress, componentAddress } = createFixture();
    const pageBefore = resolveDocumentByAddress(state.project, pageAddress);
    const componentBefore = resolveDocumentByAddress(state.project, componentAddress);
    if (!pageBefore || !componentBefore) throw new Error('Fixture document is missing.');

    const next = updateDocumentByAddress(state.project, componentAddress, (document) => ({
      ...document,
      background: '#abcdef',
    }));

    expect(next).not.toBeNull();
    expect(resolveDocumentByAddress(next!, pageAddress)).toBe(pageBefore);
    expect(resolveDocumentByAddress(next!, componentAddress)?.background).toBe('#abcdef');
    expect(componentBefore.background).not.toBe('#abcdef');
  });

  it('rejects an updater that changes the document ID', () => {
    const { state, componentAddress } = createFixture();

    expect(updateDocumentByAddress(state.project, componentAddress, (document) => ({
      ...document,
      id: 'different-document',
    }))).toBeNull();
  });

  it('routes document-level background updates to the addressed Component', () => {
    const { state, pageAddress, componentAddress } = createFixture();

    const next = editorReducer(state, {
      type: 'set-document-background',
      background: '#123456',
      targetAddress: componentAddress,
    });

    expect(resolveDocumentByAddress(next.project, componentAddress)?.background).toBe('#123456');
    expect(resolveDocumentByAddress(next.project, pageAddress)?.background)
      .toBe(resolveDocumentByAddress(state.project, pageAddress)?.background);
  });
});


const B1_2_TIMESTAMP = '2027-01-02T12:00:00.000Z';

function createNativeCommand(
  type: NativeCommand['type'],
  target: NativeCommand['target'],
  payload: unknown,
  workspace: 'main' | 'component',
): NativeCommand {
  return {
    protocol: 'folio.native-command',
    protocolVersion: 1,
    commandId: `b1-2-${type}`,
    type,
    commandVersion: 1,
    issuedAt: B1_2_TIMESTAMP,
    source: { workspace, actor: { kind: 'user', actorId: 'b1-2-test' } },
    target,
    payload,
  } as NativeCommand;
}

function getComponentResourceContext(
  state: ReturnType<typeof createEditorState>,
  componentAddress: DocumentAddress,
): NativeCommandAdapterContext {
  const component = state.project.components.find((item) => item.id === componentAddress.owner.id);
  if (!component || component.document.id !== componentAddress.documentId) {
    throw new Error('Component resource fixture is missing.');
  }
  return {
    document: component.document,
    resolvedNodes: [],
    liveComponentMasterDocument: component.document,
    componentResourceSnapshot: {
      componentId: component.id,
      updatedAt: component.updatedAt,
      animations: component.animations ?? [],
      stateMachines: component.stateMachines ?? [],
    },
  };
}

function buildRegisteredActions(
  command: NativeCommand,
  context: NativeCommandAdapterContext,
) {
  const definition = getNativeCommandDefinition(command.type);
  if (!definition) throw new Error(`Missing native command definition: ${command.type}`);
  return definition.toEditorActions(command, context);
}

describe('addressed command registry — Phase B1.2', () => {
  it('forwards the exact DocumentAddress for node, layer, and vector-style mutations', () => {
    const { state, componentAddress } = createFixture();
    const componentDocument = resolveDocumentByAddress(state.project, componentAddress);
    const componentNode = getNode(state.project, componentAddress);
    if (!componentDocument || !componentNode) throw new Error('Component fixture document is missing.');

    const nodeRef = { document: componentAddress, nodeId: componentNode.id };
    const context: NativeCommandAdapterContext = {
      document: componentDocument,
      resolvedNodes: [componentNode],
      selectedNodeIds: [componentNode.id],
    };
    const commands: NativeCommand[] = [
      createNativeCommand('node.create', { kind: 'document', address: componentAddress }, {
        nodes: [{ ...createRectNode(), id: 'component-created' }],
      }, 'component'),
      createNativeCommand('node.replace', { kind: 'node', ref: nodeRef }, {
        node: { ...componentNode, name: 'replaced' },
      }, 'component'),
      createNativeCommand('node.transform', { kind: 'document', address: componentAddress }, {
        nodes: [{ ref: nodeRef, transform: { x: 25 } }],
      }, 'component'),
      createNativeCommand('node.delete', { kind: 'document', address: componentAddress }, {
        nodes: [nodeRef],
      }, 'component'),
      createNativeCommand('node.update-many', { kind: 'document', address: componentAddress }, {
        nodes: [{ ...componentNode, x: componentNode.x + 10 }],
      }, 'component'),
      createNativeCommand('node.edit', { kind: 'document', address: componentAddress }, {
        node: { ...componentNode, x: componentNode.x + 20 },
        coalesceKey: 'component-edit',
      }, 'component'),
      createNativeCommand('layer.move', { kind: 'document', address: componentAddress }, {
        node: nodeRef,
        target: { document: componentAddress, nodeId: 'another-target' },
        position: 'inside',
      }, 'component'),
    ];

    for (const command of commands) {
      const actions = buildRegisteredActions(command, context);
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({ targetAddress: componentAddress });
    }
  });

  it('keeps Page document commands addressed to the Page, not a same-ID Component', () => {
    const { state, pageAddress, componentAddress } = createFixture();
    const pageDocument = resolveDocumentByAddress(state.project, pageAddress);
    if (!pageDocument) throw new Error('Page fixture document is missing.');

    const command = createNativeCommand(
      'document.set-background',
      { kind: 'document', address: pageAddress },
      { background: '#abcdef' },
      'main',
    );
    const actions = buildRegisteredActions(command, {
      document: pageDocument,
      resolvedNodes: [],
    });
    const next = actions.reduce(editorReducer, state);

    expect(resolveDocumentByAddress(next.project, pageAddress)?.background).toBe('#abcdef');
    expect(resolveDocumentByAddress(next.project, componentAddress)?.background)
      .toBe(resolveDocumentByAddress(state.project, componentAddress)?.background);
  });

  it('routes Component animation create/update/delete into the addressed Component resource slot', () => {
    const { state, pageAddress, componentAddress } = createFixture();
    const timestamp = '2027-01-02T00:00:00.000Z';
    const clip: AnimationClip = {
      id: 'component-clip',
      name: 'Card Motion',
      pageId: 'component-master',
      durationMs: 1200,
      loop: false,
      autoplay: false,
      tracks: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const create = createNativeCommand(
      'animation.create-clip',
      { kind: 'document', address: componentAddress },
      { clip },
      'component',
    );
    const createActions = buildRegisteredActions(create, getComponentResourceContext(state, componentAddress));
    expect(createActions[0]).toMatchObject({
      type: 'sync-component-document',
      componentId: componentAddress.owner.id,
      targetAddress: componentAddress,
      animations: [clip],
    });
    const afterCreate = createActions.reduce(editorReducer, state);
    expect(afterCreate.project.components[0].animations).toEqual([clip]);
    expect(afterCreate.project.animations ?? []).toEqual([]);

    const updatedClip = { ...clip, name: 'Card Motion Updated', updatedAt: B1_2_TIMESTAMP };
    const update = createNativeCommand(
      'animation.update-clip',
      { kind: 'document', address: componentAddress },
      { clip: updatedClip },
      'component',
    );
    const updateActions = buildRegisteredActions(
      update,
      getComponentResourceContext(afterCreate, componentAddress),
    );
    const afterUpdate = updateActions.reduce(editorReducer, afterCreate);
    expect(afterUpdate.project.components[0].animations?.[0].name).toBe('Card Motion Updated');

    const remove = createNativeCommand(
      'animation.delete-clip',
      { kind: 'document', address: componentAddress },
      { clipId: clip.id },
      'component',
    );
    const removeActions = buildRegisteredActions(
      remove,
      getComponentResourceContext(afterUpdate, componentAddress),
    );
    const afterDelete = removeActions.reduce(editorReducer, afterUpdate);
    expect(afterDelete.project.components[0].animations).toBeUndefined();
    expect(afterDelete.project.pages.find((page) => page.id === pageAddress.owner.id)?.document)
      .toBe(state.project.pages.find((page) => page.id === pageAddress.owner.id)?.document);
  });

  it('routes Component State Machine create/update/delete into the addressed Component resource slot', () => {
    const { state, componentAddress } = createFixture();
    const timestamp = '2027-01-02T00:00:00.000Z';
    const machine: AnimationStateMachine = {
      id: 'component-state-machine',
      name: 'Card States',
      schemaVersion: 1,
      pageId: 'component-master',
      enabled: true,
      defaultStateId: 'idle',
      parameters: [],
      states: [{ id: 'idle', name: 'Idle', clipId: null }],
      transitions: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    const create = createNativeCommand(
      'state-machine.create',
      { kind: 'document', address: componentAddress },
      { stateMachine: machine },
      'component',
    );
    const createActions = buildRegisteredActions(create, getComponentResourceContext(state, componentAddress));
    expect(createActions[0]).toMatchObject({
      type: 'sync-component-document',
      componentId: componentAddress.owner.id,
      targetAddress: componentAddress,
      stateMachines: [machine],
    });
    const afterCreate = createActions.reduce(editorReducer, state);
    expect(afterCreate.project.components[0].stateMachines?.[0].id).toBe(machine.id);
    expect(afterCreate.project.stateMachines ?? []).toEqual([]);

    const updatedMachine = { ...machine, name: 'Card States Updated', updatedAt: B1_2_TIMESTAMP };
    const update = createNativeCommand(
      'state-machine.update',
      { kind: 'document', address: componentAddress },
      { stateMachine: updatedMachine },
      'component',
    );
    const updateActions = buildRegisteredActions(
      update,
      getComponentResourceContext(afterCreate, componentAddress),
    );
    const afterUpdate = updateActions.reduce(editorReducer, afterCreate);
    expect(afterUpdate.project.components[0].stateMachines?.[0].name).toBe('Card States Updated');

    const remove = createNativeCommand(
      'state-machine.delete',
      { kind: 'document', address: componentAddress },
      { stateMachineId: machine.id },
      'component',
    );
    const removeActions = buildRegisteredActions(
      remove,
      getComponentResourceContext(afterUpdate, componentAddress),
    );
    const afterDelete = removeActions.reduce(editorReducer, afterUpdate);
    expect(afterDelete.project.components[0].stateMachines).toBeUndefined();
  });

  it('fails closed when Component resource context does not match the target owner', () => {
    const { state, componentAddress } = createFixture();
    const command = createNativeCommand(
      'animation.create-clip',
      { kind: 'document', address: componentAddress },
      { clip: { id: 'should-not-route' } },
      'component',
    );
    const context = getComponentResourceContext(state, componentAddress);
    const actions = buildRegisteredActions(command, {
      ...context,
      componentResourceSnapshot: {
        ...context.componentResourceSnapshot!,
        componentId: 'different-component',
      },
    });
    expect(actions).toEqual([]);
  });
});
