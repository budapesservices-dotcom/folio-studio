import { describe, expect, it, vi } from 'vitest';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { DocumentAddress } from '../src/core/document/ast';
import type { ComponentDefinition, FolioDocument } from '../src/core/document/types';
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
