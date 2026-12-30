import { describe, expect, it } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { FolioProject, PrototypeScopeAST, PrototypeStateDef } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { findOrphanPrototypeOverrideNodeIds, prototypeScopeValidationError } from '../src/core/document/validation/prototype';
import { MAX_AST_DEPTH, isAstDepthWithinLimit } from '../src/core/document/validation/nodesAndDocument';
import { applyPrototypeOverridesToNodes } from '../src/engines/prototype/overrideResolution';
import { serializeProjectToFlopJson, readProjectFile, getUtf8ByteLength } from '../src/core/persistence/projectFile';
import { serializeProjectToFlopZip, parseFlopZipArchive } from '../src/core/persistence/flopArchive';

const timestamp = '2026-12-22T00:00:00.000Z';

function makeState(id: string, overrides: Record<string, Record<string, unknown>> = {}): PrototypeStateDef {
  return {
    id,
    name: id,
    layer: 'base',
    propertyOverrides: overrides,
    addedNodeIds: [],
    graphPosition: { x: 24, y: 32 },
  };
}

function makeFixture(): FolioProject {
  const project = createInitialProject('Prototype scopes');
  const pageNode = { ...createRectNode(), id: 'page-layer' };
  const masterNode = { ...createRectNode(), id: 'master-layer' };
  project.pages = [{
    ...project.pages[0],
    id: 'page-home',
    route: '/',
    document: { ...project.pages[0].document, id: 'page-document', nodes: [pageNode] },
    prototypeScope: {
      schemaVersion: 1,
      scopeId: 'page:page-home',
      scopeKind: 'page',
      initialStateId: 'closed',
      states: { closed: makeState('closed'), open: { ...makeState('open'), layer: 'modifier' } },
      transitions: {},
    },
  }];
  project.activePageId = 'page-home';
  project.components = [
    {
      id: 'component-menu-a',
      name: 'Menu A',
      createdAt: timestamp,
      updatedAt: timestamp,
      document: { ...project.pages[0].document, id: 'component-document-a', name: 'Menu A', nodes: [masterNode] },
      prototypeScope: {
        schemaVersion: 1,
        scopeId: 'component:component-menu-a',
        scopeKind: 'component',
        initialStateId: 'closed',
        states: { closed: makeState('closed', { 'master-layer': { visible: false } }) },
        transitions: {},
      },
    },
    {
      id: 'component-menu-b',
      name: 'Menu B',
      createdAt: timestamp,
      updatedAt: timestamp,
      document: { ...project.pages[0].document, id: 'component-document-b', name: 'Menu B', nodes: [{ ...masterNode, id: 'master-layer-b' }] },
      prototypeScope: {
        schemaVersion: 1,
        scopeId: 'component:component-menu-b',
        scopeKind: 'component',
        initialStateId: 'idle',
        states: { idle: makeState('idle', { 'master-layer-b': { opacity: 0.75 } }) },
        transitions: {},
      },
    },
  ];
  return project;
}

function fileFromText(text: string): File {
  return { name: 'prototype.flop', size: getUtf8ByteLength(text), text: async () => text } as File;
}

describe('PrototypeScopeAST Phase 1 document contract', () => {
  it('keeps page and component scopes isolated and stores only stable-ID deltas', () => {
    const project = makeFixture();
    expect(validateProject(project).ok).toBe(true);
    expect(project.pages[0].prototypeScope?.scopeId).toBe('page:page-home');
    expect(project.components[0].prototypeScope?.scopeId).toBe('component:component-menu-a');
    expect(project.components[1].prototypeScope?.scopeId).toBe('component:component-menu-b');
    expect(project.components[0].prototypeScope?.states.closed.propertyOverrides).toEqual({
      'master-layer': { visible: false },
    });
    expect(project.components[0].prototypeScope?.states.closed).not.toHaveProperty('document');
    expect(project.components[0].document.nodes.map((node) => node.id)).toEqual(['master-layer']);
  });

  it('rejects a missing or unknown initialStateId', () => {
    const project = makeFixture();
    project.pages[0].prototypeScope = {
      ...project.pages[0].prototypeScope!,
      initialStateId: 'missing',
    };
    expect(validateProject(project)).toMatchObject({ ok: false });
    expect(prototypeScopeValidationError(
      project.pages[0].prototypeScope,
      'page:page-home',
      'page',
      project.pages[0].document.nodes,
    )).not.toBeNull();
  });

  it('rejects dangling added-node and transition node references', () => {
    const project = makeFixture();
    const scope = project.pages[0].prototypeScope!;
    const state = scope.states.closed;
    const danglingAdded: PrototypeScopeAST = {
      ...scope,
      states: { ...scope.states, closed: { ...state, addedNodeIds: ['missing-node'] } },
    };
    expect(validateProject({ ...project, pages: [{ ...project.pages[0], prototypeScope: danglingAdded }] }).ok).toBe(false);

    const danglingTransition: PrototypeScopeAST = {
      ...scope,
      transitions: {
        bad: {
          id: 'bad',
          sourceStateId: 'closed',
          sourceNodeId: 'missing-node',
          targetStateId: 'open',
          trigger: { type: 'click' },
          action: { type: 'setState', targetStateId: 'open' },
          motion: { easing: 'linear', durationMs: 100 },
        },
      },
    };
    expect(validateProject({ ...project, pages: [{ ...project.pages[0], prototypeScope: danglingTransition }] }).ok).toBe(false);
  });

  it('rejects dangling page, instance, and section references in prototype transitions', () => {
    const project = makeFixture();
    const scope = project.pages[0].prototypeScope!;
    const navigationScope: PrototypeScopeAST = {
      ...scope,
      transitions: {
        navigate: {
          id: 'navigate',
          sourceStateId: 'closed',
          targetStateId: 'open',
          trigger: { type: 'click' },
          action: { type: 'navigatePage', targetPageId: 'page-home' },
          motion: { easing: 'linear', durationMs: 100 },
        },
      },
    };
    expect(validateProject({
      ...project,
      pages: [{ ...project.pages[0], prototypeScope: navigationScope }],
    }).ok).toBe(true);

    const danglingPageScope: PrototypeScopeAST = {
      ...navigationScope,
      transitions: {
        navigate: {
          ...navigationScope.transitions.navigate,
          action: { type: 'navigatePage', targetPageId: 'missing-page' },
        },
      },
    };
    expect(validateProject({
      ...project,
      pages: [{ ...project.pages[0], prototypeScope: danglingPageScope }],
    }).ok).toBe(false);

    const danglingInstanceScope: PrototypeScopeAST = {
      ...scope,
      transitions: {
        instance: {
          id: 'instance',
          sourceStateId: 'closed',
          trigger: { type: 'click' },
          action: { type: 'setState', targetStateId: 'open', targetInstanceId: 'missing-instance' },
          motion: { easing: 'linear', durationMs: 100 },
        },
      },
    };
    expect(validateProject({
      ...project,
      pages: [{ ...project.pages[0], prototypeScope: danglingInstanceScope }],
    }).ok).toBe(false);

    const danglingSectionScope: PrototypeScopeAST = {
      ...scope,
      transitions: {
        scroll: {
          id: 'scroll',
          sourceStateId: 'closed',
          trigger: { type: 'click' },
          action: { type: 'scrollToSection', sectionId: 'missing-section', behavior: 'smooth' },
          motion: { easing: 'linear', durationMs: 100 },
        },
      },
    };
    expect(validateProject({
      ...project,
      pages: [{ ...project.pages[0], prototypeScope: danglingSectionScope }],
    }).ok).toBe(false);
  });

  it('detects orphan overrides while keeping removed master layers safe to reopen', () => {
    const project = makeFixture();
    const scope = project.components[0].prototypeScope!;
    const withOrphan = {
      ...scope,
      states: {
        ...scope.states,
        closed: {
          ...scope.states.closed,
          propertyOverrides: { ...scope.states.closed.propertyOverrides, 'deleted-master-layer': { fill: '#ff0000' } },
        },
      },
    };
    expect(validateProject({ ...project, components: [{ ...project.components[0], prototypeScope: withOrphan }, project.components[1]] }).ok).toBe(true);
    expect(findOrphanPrototypeOverrideNodeIds(withOrphan, new Set(['master-layer']))).toEqual(['deleted-master-layer']);
  });

  it('rejects deeply nested imported project data beyond MAX_AST_DEPTH without recursive traversal', () => {
    let nested: Record<string, unknown> = {};
    const root = nested;
    for (let index = 0; index <= MAX_AST_DEPTH + 2; index += 1) {
      const next: Record<string, unknown> = {};
      nested.child = next;
      nested = next;
    }
    expect(isAstDepthWithinLimit(root)).toBe(false);
    const project = makeFixture() as FolioProject & Record<string, unknown>;
    project.futureData = root;
    expect(validateProject(project).ok).toBe(false);
  });

  it('inherits current Master changes unless the selected state contains a property delta', () => {
    const project = makeFixture();
    const master = project.components[0].document.nodes[0];
    const changedMaster = { ...master, name: 'Updated Master', opacity: 0.8 };
    const inherited = applyPrototypeOverridesToNodes([changedMaster], {});
    expect(inherited[0].name).toBe('Updated Master');
    expect(inherited[0].opacity).toBe(0.8);

    const overridden = applyPrototypeOverridesToNodes([changedMaster], {
      [master.id]: { visible: false, opacity: 0.25 },
    });
    expect(overridden[0].visible).toBe(false);
    expect(overridden[0].opacity).toBe(0.25);
    expect(overridden[0].name).toBe('Updated Master');
  });

  it('ignores an orphan override safely after its Master layer is deleted', () => {
    const project = makeFixture();
    const master = { ...project.components[0].document.nodes[0], opacity: 0.9 };
    expect(() => applyPrototypeOverridesToNodes([master], {
      'deleted-master-layer': { visible: false, opacity: 0.1 },
    })).not.toThrow();
    const resolved = applyPrototypeOverridesToNodes([master], {
      'deleted-master-layer': { visible: false, opacity: 0.1 },
    });
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toBe(master);
    expect(resolved[0].opacity).toBe(0.9);
  });

  it('round-trips the full PrototypeScopeAST through JSON .flop and ZIP archive project.json', async () => {
    const project = makeFixture();
    const expectedPageScope = project.pages[0].prototypeScope;
    const expectedComponentScope = project.components[0].prototypeScope;

    const json = serializeProjectToFlopJson(project);
    expect(JSON.parse(json).pages[0].prototypeScope).toEqual(expectedPageScope);
    const importedJson = await readProjectFile(fileFromText(json));
    expect(importedJson.pages[0].prototypeScope).toEqual(expectedPageScope);
    expect(importedJson.components[0].prototypeScope).toEqual(expectedComponentScope);

    const archive = await serializeProjectToFlopZip(project);
    const importedArchive = await parseFlopZipArchive(archive);
    expect(importedArchive.pages[0].prototypeScope).toEqual(expectedPageScope);
    expect(importedArchive.components[0].prototypeScope).toEqual(expectedComponentScope);
  });
});



describe('Prototype Scope v2 hierarchy validation', () => {
  it('accepts a valid single-parent tree without changing the transition graph contract', () => {
    const project = makeFixture();
    const page = project.pages[0];
    const scope = page.prototypeScope!;
    const nextScope: PrototypeScopeAST = {
      ...scope,
      schemaVersion: 2,
      states: {
        ...scope.states,
        closed: { ...scope.states.closed, parentStateId: null },
        open: { ...scope.states.open, parentStateId: 'closed' },
      },
    };
    expect(validateProject({ ...project, pages: [{ ...page, prototypeScope: nextScope }] }).ok).toBe(true);
  });

  it('rejects self-parent, dangling parent and cyclic hierarchy links', () => {
    const project = makeFixture();
    const page = project.pages[0];
    const scope = page.prototypeScope!;
    const base = { ...scope, schemaVersion: 2 as const };
    const missing = {
      ...base,
      states: {
        ...scope.states,
        closed: { ...scope.states.closed, parentStateId: null },
        open: { ...scope.states.open, parentStateId: 'missing' },
      },
    };
    const self = {
      ...base,
      states: {
        ...scope.states,
        closed: { ...scope.states.closed, parentStateId: null },
        open: { ...scope.states.open, parentStateId: 'open' },
      },
    };
    const cycle = {
      ...base,
      states: {
        ...scope.states,
        closed: { ...scope.states.closed, parentStateId: 'open' },
        open: { ...scope.states.open, parentStateId: 'closed' },
      },
    };
    expect(validateProject({ ...project, pages: [{ ...page, prototypeScope: missing }] }).ok).toBe(false);
    expect(validateProject({ ...project, pages: [{ ...page, prototypeScope: self }] }).ok).toBe(false);
    expect(validateProject({ ...project, pages: [{ ...page, prototypeScope: cycle }] }).ok).toBe(false);
  });

  it('requires explicit parentStateId fields once a scope has schemaVersion 2', () => {
    const project = makeFixture();
    const page = project.pages[0];
    const scope = page.prototypeScope!;
    const malformed = { ...scope, schemaVersion: 2 as const };
    expect(validateProject({ ...project, pages: [{ ...page, prototypeScope: malformed }] }).ok).toBe(false);
  });
});
