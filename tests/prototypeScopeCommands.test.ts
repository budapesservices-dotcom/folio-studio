import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActiveDocument } from '../src/core/document/project';
import type { NativeCommandContext } from '../src/core/commands/types';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { executeNativeCommand } from '../src/app/nativeCommandExecutor';
import { createEditorState } from '../src/app/editorReducer';

let sequence = 1;
function id(): string {
  return `00000000-0000-4000-8000-${(sequence++).toString(16).padStart(12, '0')}`;
}

function createFixture() {
  const project = createInitialProject('Prototype command project');
  const page = project.pages[0];
  const pageNode = { ...createRectNode(), id: 'page-menu-layer' };
  project.pages = [{
    ...page,
    id: 'page-main',
    route: '/',
    document: { ...page.document, id: 'page-document', nodes: [pageNode] },
    prototypeScope: {
      schemaVersion: 1,
      scopeId: 'page:page-main',
      scopeKind: 'page',
      initialStateId: 'closed',
      states: {
        closed: { id: 'closed', name: 'Closed', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 0 } },
        open: { id: 'open', name: 'Open', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 240, y: 0 } },
      },
      transitions: {},
    },
  }];
  project.activePageId = 'page-main';
  const store = createCanonicalEditorStore(createEditorState(project));
  const canonical = store.getSnapshot().editorState.project;
  const canonicalPage = canonical.pages[0];
  const address = {
    projectId: canonical.metadata.id,
    owner: { kind: 'page' as const, id: canonicalPage.id },
    documentId: canonicalPage.document.id,
  };
  const context: NativeCommandContext = {
    projectId: canonical.metadata.id,
    principal: { kind: 'user', id: 'prototype-test' },
    capabilities: ['prototype.update', 'node.update', 'history.execute'],
    workspace: 'main',
  };
  const projectCommand = (type: 'prototype.scope.update' | 'history.undo' | 'history.redo', payload: unknown) => ({
    protocol: 'folio.native-command',
    protocolVersion: 1,
    commandId: id(),
    type,
    commandVersion: 1,
    issuedAt: '2026-12-22T00:00:00.000Z',
    source: { workspace: 'main', actor: { kind: 'user', actorId: 'prototype-test' } },
    target: { kind: 'project', projectId: canonical.metadata.id },
    payload,
  });
  const mutate = (mutation: unknown) => executeNativeCommand(store, projectCommand('prototype.scope.update', {
    scopeId: 'page:page-main',
    scopeKind: 'page',
    ownerId: 'page-main',
    mutation,
  }), context);
  return { store, context, address, mutate, projectCommand };
}

describe('Prototype scope Native Command Engine', () => {
  it('creates, renames, selects initial, upserts/resets overrides, moves and deletes states', () => {
    const f = createFixture();
    const create = f.mutate({
      type: 'state.create',
      state: { id: 'menu-expanded', name: 'Expanded', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 20, y: 30 } },
    });
    expect(create.status).toBe('applied');

    expect(f.mutate({ type: 'state.rename', stateId: 'menu-expanded', name: 'Open menu' }).status).toBe('applied');
    expect(f.mutate({ type: 'initial.set', stateId: 'open' }).status).toBe('applied');
    expect(f.mutate({ type: 'override.upsert', stateId: 'menu-expanded', nodeId: 'page-menu-layer', properties: { visible: false, text: 'Close' } }).status).toBe('applied');
    expect(f.mutate({ type: 'override.reset', stateId: 'menu-expanded', nodeId: 'page-menu-layer' }).status).toBe('applied');
    expect(f.mutate({
      type: 'graph.position',
      stateId: 'menu-expanded',
      position: { x: 480, y: 180 },
      coalesceKey: 'prototype-graph-position:page:page-main:menu-expanded',
    }).status).toBe('applied');

    let scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.initialStateId).toBe('open');
    expect(scope.states['menu-expanded'].name).toBe('Open menu');
    expect(scope.states['menu-expanded'].propertyOverrides).toEqual({});
    expect(scope.states['menu-expanded'].graphPosition).toEqual({ x: 480, y: 180 });

    expect(f.mutate({ type: 'state.delete', stateId: 'menu-expanded' }).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.states['menu-expanded']).toBeUndefined();
    expect(scope.initialStateId).toBe('open');
  });

  it('coalesces repeated card drag updates into a single history entry', () => {
    const f = createFixture();
    const initialPast = f.store.getSnapshot().editorState.past.length;
    const coalesceKey = 'prototype-graph-position:page:page-main:open';
    f.mutate({ type: 'graph.position', stateId: 'open', position: { x: 250, y: 20 }, coalesceKey });
    f.mutate({ type: 'graph.position', stateId: 'open', position: { x: 260, y: 30 }, coalesceKey });
    f.mutate({ type: 'graph.position', stateId: 'open', position: { x: 270, y: 40 }, coalesceKey });
    const editor = f.store.getSnapshot().editorState;
    expect(editor.past.length).toBe(initialPast + 1);
    expect(editor.project.pages[0].prototypeScope?.states.open.graphPosition).toEqual({ x: 270, y: 40 });
  });

  it('undoes and redoes scope mutations through history Native Commands', () => {
    const f = createFixture();
    expect(f.mutate({ type: 'state.rename', stateId: 'open', name: 'Opened' }).status).toBe('applied');
    expect(f.store.getSnapshot().editorState.project.pages[0].prototypeScope?.states.open.name).toBe('Opened');
    expect(executeNativeCommand(f.store, f.projectCommand('history.undo', {}), f.context).status).toBe('applied');
    expect(f.store.getSnapshot().editorState.project.pages[0].prototypeScope?.states.open.name).toBe('Open');
    expect(executeNativeCommand(f.store, f.projectCommand('history.redo', {}), f.context).status).toBe('applied');
    expect(f.store.getSnapshot().editorState.project.pages[0].prototypeScope?.states.open.name).toBe('Opened');
  });

  it('routes Overlay / Floating layer toggles through the typed node property command and undo/redo', () => {
    const f = createFixture();
    const command = {
      protocol: 'folio.native-command',
      protocolVersion: 1,
      commandId: id(),
      type: 'node.set-properties',
      commandVersion: 1,
      issuedAt: '2026-12-22T00:00:00.000Z',
      source: { workspace: 'main', actor: { kind: 'user', actorId: 'prototype-test' } },
      target: { kind: 'document', address: f.address },
      payload: { nodes: [{ document: f.address, nodeId: 'page-menu-layer' }], properties: { overlay: true } },
    };
    expect(executeNativeCommand(f.store, command, f.context).status).toBe('applied');
    expect(getActiveDocument(f.store.getSnapshot().editorState.project).nodes[0].overlay).toBe(true);
    expect(executeNativeCommand(f.store, f.projectCommand('history.undo', {}), f.context).status).toBe('applied');
    expect(getActiveDocument(f.store.getSnapshot().editorState.project).nodes[0].overlay).toBeUndefined();
    expect(executeNativeCommand(f.store, f.projectCommand('history.redo', {}), f.context).status).toBe('applied');
    expect(getActiveDocument(f.store.getSnapshot().editorState.project).nodes[0].overlay).toBe(true);
  });

  it('rejects an overlay property command with an invalid non-boolean value', () => {
    const f = createFixture();
    const command = {
      protocol: 'folio.native-command',
      protocolVersion: 1,
      commandId: id(),
      type: 'node.set-properties',
      commandVersion: 1,
      issuedAt: '2026-12-22T00:00:00.000Z',
      source: { workspace: 'main', actor: { kind: 'user', actorId: 'prototype-test' } },
      target: { kind: 'document', address: f.address },
      payload: { nodes: [{ document: f.address, nodeId: 'page-menu-layer' }], properties: { overlay: 'yes' } },
    };
    expect(executeNativeCommand(f.store, command, f.context)).toMatchObject({ status: 'rejected' });
    expect(getActiveDocument(f.store.getSnapshot().editorState.project).nodes[0].overlay).toBeUndefined();
  });
});
