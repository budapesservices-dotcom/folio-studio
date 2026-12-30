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
  it('creates and edits Modifiers, promotes a replacement Base State, and protects the final state', () => {
    const f = createFixture();
    const create = f.mutate({
      type: 'state.create',
      state: { id: 'menu-expanded', name: 'Expanded', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 20, y: 30 } },
    });
    expect(create.status).toBe('applied');

    expect(f.mutate({ type: 'state.rename', stateId: 'menu-expanded', name: 'Open menu' }).status).toBe('applied');
    expect(f.mutate({ type: 'override.upsert', stateId: 'menu-expanded', nodeId: 'page-menu-layer', properties: { visible: false, text: 'Close' } }).status).toBe('applied');
    expect(f.mutate({ type: 'override.reset', stateId: 'menu-expanded', nodeId: 'page-menu-layer' }).status).toBe('applied');
    expect(f.mutate({
      type: 'graph.position',
      stateId: 'menu-expanded',
      position: { x: 480, y: 180 },
      coalesceKey: 'prototype-graph-position:page:page-main:menu-expanded',
    }).status).toBe('applied');

    let scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.initialStateId).toBe('closed');
    expect(scope.states['menu-expanded'].name).toBe('Open menu');
    expect(scope.states['menu-expanded'].propertyOverrides).toEqual({});
    expect(scope.states['menu-expanded'].graphPosition).toEqual({ x: 480, y: 180 });

    expect(f.mutate({ type: 'state.delete', stateId: 'menu-expanded' }).status).toBe('applied');
    expect(f.mutate({ type: 'state.delete', stateId: 'closed' }).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.states['menu-expanded']).toBeUndefined();
    expect(scope.states.closed).toBeUndefined();
    expect(scope.initialStateId).toBe('open');
    expect(scope.states.open.layer).toBe('base');
    expect(f.mutate({ type: 'state.delete', stateId: 'open' }).status).not.toBe('applied');
  });


  it('upgrades v1 scope on first mutation and keeps Dock hierarchy separate from transitions', () => {
    const f = createFixture();
    expect(f.mutate({ type: 'state.rename', stateId: 'open', name: 'Open renamed' }).status).toBe('applied');
    const scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.schemaVersion).toBe(2);
    expect(scope.states.closed.parentStateId).toBeNull();
    expect(scope.states.open.parentStateId).toBeNull();
    expect(scope.transitions).toEqual({});
  });

  it('reparents without mutating transitions or graph coordinates and rejects cycles', () => {
    const f = createFixture();
    f.mutate({ type: 'state.create', state: { id: 'child', name: 'Child', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], parentStateId: 'open', graphPosition: { x: 480, y: 0 } } });
    f.mutate({ type: 'transition.create', edge: { id: 'edge-child', sourceStateId: 'closed', targetStateId: 'child', trigger: { type: 'click' }, action: { type: 'setState', targetStateId: 'child' }, motion: { easing: 'ease-out', durationMs: 120 } } });
    const before = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(f.mutate({ type: 'state.reparent', stateId: 'open', parentStateId: 'child' }).status).not.toBe('applied');
    expect(f.mutate({ type: 'state.reparent', stateId: 'child', parentStateId: null }).status).toBe('applied');
    const after = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(after.transitions).toEqual(before.transitions);
    expect(after.states.child.graphPosition).toEqual({ x: 480, y: 0 });
    expect(after.states.child.parentStateId).toBeNull();
  });

  it('promotes direct children on state delete and removes complete subtrees only on explicit branch delete', () => {
    const f = createFixture();
    f.mutate({ type: 'state.create', state: { id: 'child', name: 'Child', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], parentStateId: 'open', graphPosition: { x: 480, y: 0 } } });
    f.mutate({ type: 'state.create', state: { id: 'grandchild', name: 'Grandchild', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], parentStateId: 'child', graphPosition: { x: 720, y: 0 } } });
    expect(f.mutate({ type: 'state.delete', stateId: 'child' }).status).toBe('applied');
    let scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.states.grandchild.parentStateId).toBe('open');
    f.mutate({ type: 'state.create', state: { id: 'leaf', name: 'Leaf', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], parentStateId: 'grandchild', graphPosition: { x: 960, y: 0 } } });
    expect(f.mutate({ type: 'state.delete-branch', stateId: 'grandchild' }).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.states.grandchild).toBeUndefined();
    expect(scope.states.leaf).toBeUndefined();
    expect(scope.states.open).toBeDefined();
  });

  it('can replace the Base State and refuses to delete the final remaining state', () => {
    const f = createFixture();
    expect(f.mutate({ type: 'initial.set', stateId: 'open' }).status).toBe('applied');
    let scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.initialStateId).toBe('open');
    expect(scope.states.open.layer).toBe('base');
    expect(scope.states.closed.layer).toBe('modifier');
    expect(f.mutate({ type: 'state.delete', stateId: 'open' }).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.initialStateId).toBe('closed');
    expect(scope.states.closed.layer).toBe('base');
    expect(f.mutate({ type: 'state.delete', stateId: 'closed' }).status).not.toBe('applied');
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


describe('Prototype transition graph and edge-owned Custom Logic', () => {
  it('keeps raw Logic fragments lossless across targeted patches, history and detach', () => {
    const f = createFixture();
    const customLogicPatch = {
      guardNodeIds: ['logic-guard'],
      sideEffectNodeIds: ['logic-effect'],
      preservedRawGraph: true,
      nodes: [
        { id: 'logic-guard', type: 'condition', x: 24, y: 36, data: { expression: 'isOpen', metadata: 'manual' } },
        { id: 'logic-effect', type: 'set-value', x: 220, y: 36, data: { target: 'aria-expanded', value: true } },
      ],
      connections: [
        { id: 'logic-edge-1', sourceNodeId: 'logic-guard', sourcePortId: 'out', targetNodeId: 'logic-effect', targetPortId: 'in' },
      ],
    } as const;

    expect(f.mutate({
      type: 'transition.create',
      edge: {
        id: 'edge-custom',
        sourceStateId: 'closed',
        targetStateId: 'open',
        trigger: { type: 'click' },
        action: { type: 'setState', targetStateId: 'open' },
        motion: { easing: 'ease-out', durationMs: 160 },
      },
    }).status).toBe('applied');

    expect(f.mutate({
      type: 'transition.custom-logic.attach',
      transitionId: 'edge-custom',
      customLogicPatch,
    }).status).toBe('applied');

    const attached = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!.transitions['edge-custom'].customLogicPatch;
    expect(attached).toEqual(customLogicPatch);
    expect(attached?.guardNodeIds).not.toContain('page-menu-layer');

    expect(f.mutate({
      type: 'transition.update',
      transitionId: 'edge-custom',
      patch: { motion: { easing: 'linear', durationMs: 320 } },
    }).status).toBe('applied');
    expect(
      f.store.getSnapshot().editorState.project.pages[0].prototypeScope!.transitions['edge-custom'].customLogicPatch,
    ).toEqual(customLogicPatch);

    const updatedCustomLogic = {
      ...customLogicPatch,
      nodes: customLogicPatch.nodes.map((node) =>
        node.id === 'logic-effect'
          ? { ...node, data: { ...node.data, value: false, untouched: 'raw,preserved' } }
          : node,
      ),
    };
    expect(f.mutate({
      type: 'transition.custom-logic.update',
      transitionId: 'edge-custom',
      customLogicPatch: updatedCustomLogic,
    }).status).toBe('applied');
    expect(
      f.store.getSnapshot().editorState.project.pages[0].prototypeScope!.transitions['edge-custom'].customLogicPatch,
    ).toEqual(updatedCustomLogic);

    expect(executeNativeCommand(f.store, f.projectCommand('history.undo', {}), f.context).status).toBe('applied');
    expect(
      f.store.getSnapshot().editorState.project.pages[0].prototypeScope!.transitions['edge-custom'].customLogicPatch,
    ).toEqual(customLogicPatch);
    expect(executeNativeCommand(f.store, f.projectCommand('history.redo', {}), f.context).status).toBe('applied');
    expect(
      f.store.getSnapshot().editorState.project.pages[0].prototypeScope!.transitions['edge-custom'].customLogicPatch,
    ).toEqual(updatedCustomLogic);

    expect(f.mutate({ type: 'transition.custom-logic.detach', transitionId: 'edge-custom' }).status).toBe('applied');
    expect(f.store.getSnapshot().editorState.project.pages[0].prototypeScope!.transitions['edge-custom'].customLogicPatch).toBeUndefined();
  });

  it('rejects a Custom Logic reference that does not resolve inside its own raw fragment', () => {
    const f = createFixture();
    expect(f.mutate({
      type: 'transition.create',
      edge: {
        id: 'edge-invalid-custom',
        sourceStateId: 'closed',
        targetStateId: 'open',
        trigger: { type: 'click' },
        action: { type: 'setState', targetStateId: 'open' },
        motion: { easing: 'linear', durationMs: 0 },
        customLogicPatch: {
          guardNodeIds: ['not-in-fragment'],
          sideEffectNodeIds: [],
          preservedRawGraph: true,
          nodes: [{ id: 'logic-only-node', type: 'condition', x: 0, y: 0, data: {} }],
          connections: [],
        },
      },
    }).status).toBe('rejected');
  });

  it('requires exactly one Base State while allowing click-trigger targets as Modifiers', () => {
    const f = createFixture();
    expect(f.mutate({
      type: 'state.create',
      state: { id: 'second-base', name: 'Second Base', layer: 'base', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 0, y: 240 } },
    }).status).toBe('no-op');
    expect(f.mutate({
      type: 'state.create',
      state: { id: 'click-modifier', name: 'Click Modifier', layer: 'modifier', propertyOverrides: {}, addedNodeIds: [], graphPosition: { x: 440, y: 0 } },
    }).status).toBe('applied');

    const page = f.store.getSnapshot().editorState.project.pages[0];
    expect(page.prototypeScope?.states['closed'].graphPosition).toEqual({ x: 0, y: 0 });
    expect(page.prototypeScope?.states['click-modifier'].layer).toBe('modifier');
    expect(Object.values(page.prototypeScope?.states ?? {}).filter((state) => state.layer === 'base')).toHaveLength(1);
    expect(Object.keys(page.prototypeScope ?? {})).toEqual([
      'schemaVersion', 'scopeId', 'scopeKind', 'initialStateId', 'states', 'transitions',
    ]);
  });
  it('rejects malformed transition scalar IDs and missing Custom Logic fragments at the command boundary', () => {
    const f = createFixture();
    expect(f.mutate({
      type: 'transition.create',
      edge: {
        id: 'edge-validation',
        sourceStateId: 'closed',
        targetStateId: 'open',
        trigger: { type: 'click' },
        action: { type: 'setState', targetStateId: 'open' },
        motion: { easing: 'linear', durationMs: 120 },
      },
    }).status).toBe('applied');
    const before = f.store.getSnapshot().projectRevision;

    expect(f.mutate({
      type: 'transition.update',
      transitionId: 'edge-validation',
      patch: { sourceStateId: 42 },
    }).status).toBe('rejected');
    expect(f.mutate({
      type: 'transition.custom-logic.attach',
      transitionId: 'edge-validation',
    }).status).toBe('rejected');
    expect(f.mutate({
      type: 'transition.custom-logic.update',
      transitionId: 'edge-validation',
      customLogicPatch: null,
    }).status).toBe('rejected');
    expect(f.mutate({
      type: 'transition.create',
      edge: {
        id: 'edge-invalid-source',
        sourceStateId: 42,
        trigger: { type: 'click' },
        action: { type: 'setState', targetStateId: 'open' },
        motion: { easing: 'linear', durationMs: 120 },
      },
    }).status).toBe('rejected');
    expect(f.store.getSnapshot().projectRevision).toBe(before);
  });

});


describe('Prototype Canvas Phase 3 Native Command mutations', () => {
  it('persists active target, optional follower, and mouse tracking through Undo / Redo', () => {
    const f = createFixture();
    const followActiveTarget = {
      indicatorNodeId: 'page-menu-layer',
      fallbackTargetNodeId: 'page-menu-layer',
      motion: { easing: 'ease-out', durationMs: 180 },
    };
    const mouseTracking = {
      coordinateSpace: 'container' as const,
      normalization: 'signed' as const,
      deadzone: 0.04,
      hysteresis: { enter: 0.18, exit: 0.09 },
      idleTimeoutMs: 800,
      idleDecayMs: 320,
      smoothing: 0.22,
    };

    expect(f.mutate({ type: 'state.active-target.set', stateId: 'open', nodeId: 'page-menu-layer' }).status).toBe('applied');
    expect(f.mutate({ type: 'scope.follow-active-target.set', config: followActiveTarget }).status).toBe('applied');
    expect(f.mutate({ type: 'scope.mouse-tracking.set', config: mouseTracking }).status).toBe('applied');

    let scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.states.open.activeTargetNodeId).toBe('page-menu-layer');
    expect(scope.followActiveTarget).toEqual(followActiveTarget);
    expect(scope.mouseTracking).toEqual(mouseTracking);

    expect(executeNativeCommand(f.store, f.projectCommand('history.undo', {}), f.context).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.mouseTracking).toBeUndefined();

    expect(executeNativeCommand(f.store, f.projectCommand('history.undo', {}), f.context).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.followActiveTarget).toBeUndefined();

    expect(executeNativeCommand(f.store, f.projectCommand('history.redo', {}), f.context).status).toBe('applied');
    expect(executeNativeCommand(f.store, f.projectCommand('history.redo', {}), f.context).status).toBe('applied');
    scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.followActiveTarget).toEqual(followActiveTarget);
    expect(scope.mouseTracking).toEqual(mouseTracking);
    expect(scope.states.open.activeTargetNodeId).toBe('page-menu-layer');
  });

  it('supports clearing the follower and active target without creating any wrapper node', () => {
    const f = createFixture();
    f.mutate({ type: 'state.active-target.set', stateId: 'open', nodeId: 'page-menu-layer' });
    f.mutate({
      type: 'scope.follow-active-target.set',
      config: { motion: { easing: 'linear', durationMs: 0 } },
    });
    expect(f.mutate({ type: 'scope.follow-active-target.set', config: null }).status).toBe('applied');
    expect(f.mutate({ type: 'state.active-target.set', stateId: 'open', nodeId: null }).status).toBe('applied');

    const scope = f.store.getSnapshot().editorState.project.pages[0].prototypeScope!;
    expect(scope.followActiveTarget).toBeUndefined();
    expect(scope.states.open.activeTargetNodeId).toBeUndefined();
    expect(f.store.getSnapshot().editorState.project.pages[0].document.nodes).toHaveLength(1);
  });
});
