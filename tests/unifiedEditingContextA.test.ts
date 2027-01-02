import { describe, expect, it } from 'vitest';
import type { DocumentAddress } from '../src/core/document/ast';
import type { DesignNode, FolioDocument } from '../src/core/document/types';
import { createInitialProject } from '../src/core/document/factory';
import type { ComponentDefinition } from '../src/core/document/types';
import type { CanvasToolId } from '../src/core/tools/operationContract';
import {
  DEFAULT_PREFERRED_TOOL_BY_MODE,
  EMPTY_WORKSPACE_UI_MEMORY_STATE,
  areDocumentAddressesEqual,
  createComponentDocumentAddress,
  createPageDocumentAddress,
  createRootContextFrame,
  getDocumentWorkspaceMemory,
  isValidNavigationVia,
  popContextFrame,
  pruneStaleDocumentMemory,
  pushContextFrame,
  reconcileContextStack,
  resolveActiveDocumentSelection,
  resolveDocumentByAddress,
  resolveEditorCapabilities,
  resolveEffectiveTool,
  serializeDocumentAddress,
  setDocumentWorkspaceMemory,
} from '../src/app/unifiedEditingContext';

function addComponent(
  project: ReturnType<typeof createInitialProject>,
  options: { id?: string; documentId?: string } = {},
): ComponentDefinition {
  const pageDocument = project.pages[0].document;
  const component: ComponentDefinition = {
    id: options.id ?? 'component-card',
    name: 'Card',
    document: {
      ...pageDocument,
      id: options.documentId ?? 'component-document-card',
      name: 'Card Master',
      nodes: [...pageDocument.nodes],
    },
    createdAt: '2027-01-02T00:00:00.000Z',
    updatedAt: '2027-01-02T00:00:00.000Z',
  };
  project.components.push(component);
  return component;
}

function appendComponentInstance(
  document: FolioDocument,
  id: string,
  componentId: string,
): DesignNode {
  const node = {
    id,
    name: id,
    type: 'component-instance',
    x: 0,
    y: 0,
    width: 120,
    height: 80,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    componentId,
    overrides: {},
  } as DesignNode;
  document.nodes = [...document.nodes, node];
  return node;
}

function appendRect(document: FolioDocument, id: string): DesignNode {
  const node = {
    id,
    name: id,
    type: 'rect',
    x: 0,
    y: 0,
    width: 20,
    height: 20,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {},
  } as DesignNode;
  document.nodes = [...document.nodes, node];
  return node;
}

function appendPath(document: FolioDocument, id: string): DesignNode {
  const node = {
    id,
    name: id,
    type: 'path',
    x: 0,
    y: 0,
    width: 20,
    height: 20,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [{ id: 'anchor-one', x: 0, y: 0, pointType: 'corner' }],
    closed: false,
    style: {},
  } as DesignNode;
  document.nodes = [...document.nodes, node];
  return node;
}

function address(overrides: Partial<DocumentAddress> = {}): DocumentAddress {
  return {
    projectId: 'project-id',
    owner: { kind: 'page', id: 'page-id' },
    documentId: 'document-id',
    ...overrides,
  };
}

describe('unified editing context — Phase A.1', () => {
  it('serializes the complete address as a collision-safe four-part tuple', () => {
    const left = address({
      projectId: 'project\u0000page',
      owner: { kind: 'component', id: 'card' },
      documentId: 'master',
    });
    const right = address({
      projectId: 'project',
      owner: { kind: 'component', id: 'page\u0000card' },
      documentId: 'master',
    });

    expect(serializeDocumentAddress(left)).toBe(
      JSON.stringify(['project\u0000page', 'component', 'card', 'master']),
    );
    expect(serializeDocumentAddress(left)).not.toBe(serializeDocumentAddress(right));
    expect(serializeDocumentAddress(address())).toBe(
      JSON.stringify(['project-id', 'page', 'page-id', 'document-id']),
    );
  });

  it('rejects malformed addresses instead of creating ambiguous keys', () => {
    expect(() => serializeDocumentAddress(address({
      owner: { kind: 'page', id: '   ' },
    }))).toThrow(/non-empty/);
    expect(() => serializeDocumentAddress(address({
      owner: { kind: 'application', id: 'app' } as unknown as DocumentAddress['owner'],
    }))).toThrow(/non-empty/);
  });

  it('compares all four address fields, including owner kind', () => {
    const base = address();
    expect(areDocumentAddressesEqual(base, { ...base })).toBe(true);
    expect(areDocumentAddressesEqual(base, address({ projectId: 'another-project' }))).toBe(false);
    expect(areDocumentAddressesEqual(base, address({ owner: { kind: 'component', id: 'page-id' } }))).toBe(false);
    expect(areDocumentAddressesEqual(base, address({ owner: { kind: 'page', id: 'another-page' } }))).toBe(false);
    expect(areDocumentAddressesEqual(base, address({ documentId: 'another-document' }))).toBe(false);
    expect(areDocumentAddressesEqual(base, null)).toBe(false);
  });

  it('creates and resolves Page and Component addresses without active-Page fallback', () => {
    const project = createInitialProject('Unified Context');
    const page = project.pages[0];
    const component = addComponent(project);

    const pageAddress = createPageDocumentAddress(project, page.id);
    const componentAddress = createComponentDocumentAddress(project, component.id);

    expect(pageAddress).toEqual({
      projectId: project.metadata.id,
      owner: { kind: 'page', id: page.id },
      documentId: page.document.id,
    });
    expect(componentAddress).toEqual({
      projectId: project.metadata.id,
      owner: { kind: 'component', id: component.id },
      documentId: component.document.id,
    });
    expect(resolveDocumentByAddress(project, pageAddress!)).toBe(page.document);
    expect(resolveDocumentByAddress(project, componentAddress!)).toBe(component.document);
    expect(createPageDocumentAddress(project, 'missing-page')).toBeNull();
    expect(createComponentDocumentAddress(project, 'missing-component')).toBeNull();
  });

  it('rejects a stale document ID or an address from another Project', () => {
    const project = createInitialProject('Address Validation');
    const pageAddress = createPageDocumentAddress(project, project.pages[0].id)!;

    expect(resolveDocumentByAddress(project, {
      ...pageAddress,
      documentId: 'stale-document',
    })).toBeNull();
    expect(resolveDocumentByAddress(project, {
      ...pageAddress,
      projectId: 'different-project',
    })).toBeNull();
  });

  it('keeps duplicate document IDs isolated by owner address', () => {
    const project = createInitialProject('Address Isolation');
    const page = project.pages[0];
    const component = addComponent(project, { documentId: page.document.id });

    const pageAddress = createPageDocumentAddress(project, page.id)!;
    const componentAddress = createComponentDocumentAddress(project, component.id)!;

    expect(pageAddress.documentId).toBe(componentAddress.documentId);
    expect(areDocumentAddressesEqual(pageAddress, componentAddress)).toBe(false);
    expect(resolveDocumentByAddress(project, pageAddress)).toBe(page.document);
    expect(resolveDocumentByAddress(project, componentAddress)).toBe(component.document);
    expect(serializeDocumentAddress(pageAddress)).not.toBe(serializeDocumentAddress(componentAddress));
  });

  it('resolves Page and Component capabilities in both editing modes', () => {
    const project = createInitialProject('Capabilities');
    const pageAddress = createPageDocumentAddress(project, project.pages[0].id)!;
    const component = addComponent(project);
    const componentAddress = createComponentDocumentAddress(project, component.id)!;

    const pageDesign = resolveEditorCapabilities(pageAddress, 'design');
    const componentDesign = resolveEditorCapabilities(componentAddress, 'design');
    const pageAnimation = resolveEditorCapabilities(pageAddress, 'animation');
    const componentAnimation = resolveEditorCapabilities(componentAddress, 'animation');

    expect(pageDesign.canEditPageRouteAndSeo).toBe(true);
    expect(pageDesign.canEditPageSettings).toBe(true);
    expect(pageDesign.canEditComponentVariants).toBe(false);
    expect(pageDesign.canEditResponsiveBreakpoints).toBe(true);
    expect(componentDesign.canEditPageRouteAndSeo).toBe(false);
    expect(componentDesign.canEditPageSettings).toBe(false);
    expect(componentDesign.canEditComponentVariants).toBe(true);
    expect(componentDesign.canEditComponentSlots).toBe(true);
    expect(componentDesign.canEditComponentContract).toBe(true);
    expect(componentDesign.canEditComponentArtboard).toBe(true);
    expect(componentDesign.canEditResponsiveBreakpoints).toBe(true);

    expect(pageDesign.supportedTools.has('pen')).toBe(true);
    expect(componentDesign.supportedTools.has('pen')).toBe(true);
    expect(pageDesign.supportedTools.has('bone-select')).toBe(false);
    expect(pageAnimation.canEditRigAndAnimation).toBe(true);
    expect(componentAnimation.canEditRigAndAnimation).toBe(true);
    expect(pageAnimation.supportedTools.has('bone-select')).toBe(true);
    expect(componentAnimation.supportedTools.has('bone-create')).toBe(true);
    expect(componentAnimation.supportedTools.has('pen')).toBe(false);
    expect(componentAnimation.supportedTools.has('hand')).toBe(true);
  });

  it('preserves preferred tools when the current mode must use a fallback', () => {
    const project = createInitialProject('Tool Preference');
    const pageAddress = createPageDocumentAddress(project, project.pages[0].id)!;
    const preferences = Object.freeze({
      design: 'pen',
      animation: 'bone-create',
    }) satisfies Readonly<{ design: CanvasToolId; animation: CanvasToolId }>;

    const designCapabilities = resolveEditorCapabilities(pageAddress, 'design');
    const animationCapabilities = resolveEditorCapabilities(pageAddress, 'animation');
    const restrictedDesignCapabilities = {
      ...designCapabilities,
      supportedTools: new Set<CanvasToolId>(['select', 'hand', 'scrubby-zoom']),
    };

    expect(resolveEffectiveTool(preferences, 'design', designCapabilities)).toBe('pen');
    expect(resolveEffectiveTool(preferences, 'animation', animationCapabilities)).toBe('bone-create');
    expect(resolveEffectiveTool(preferences, 'design', restrictedDesignCapabilities)).toBe('select');
    expect(preferences).toEqual({ design: 'pen', animation: 'bone-create' });
    expect(DEFAULT_PREFERRED_TOOL_BY_MODE).toEqual({
      design: 'select',
      animation: 'bone-select',
    });
  });

  it('uses navigation as a safe fallback when no rig tool is available', () => {
    const project = createInitialProject('Tool Fallback');
    const pageAddress = createPageDocumentAddress(project, project.pages[0].id)!;
    const animationCapabilities = resolveEditorCapabilities(pageAddress, 'animation');
    const restrictedCapabilities = {
      ...animationCapabilities,
      supportedTools: new Set<CanvasToolId>(['hand', 'scrubby-zoom']),
    };

    expect(resolveEffectiveTool({
      design: 'pen',
      animation: 'bone-pose',
    }, 'animation', restrictedCapabilities)).toBe('hand');
    expect(() => resolveEffectiveTool({
      design: 'pen',
      animation: 'bone-pose',
    }, 'animation', {
      ...animationCapabilities,
      supportedTools: new Set<CanvasToolId>(),
    })).toThrow(/at least one/);
  });

  it('does not accept an invalid runtime tool ID as the effective preference', () => {
    const project = createInitialProject('Invalid Preference');
    const pageAddress = createPageDocumentAddress(project, project.pages[0].id)!;

    expect(resolveEffectiveTool({
      design: 'not-a-tool' as CanvasToolId,
      animation: 'bone-create',
    }, 'design', resolveEditorCapabilities(pageAddress, 'design'))).toBe('select');
  });
});

describe('unified editing context — Phase A.2', () => {
  it('supports nested Home / Card / Button navigation and deterministic Back selection', () => {
    const project = createInitialProject('Nested Navigation');
    const home = project.pages[0];
    const card = addComponent(project, { id: 'card', documentId: 'card-document' });
    const button = addComponent(project, { id: 'button', documentId: 'button-document' });
    const homeReturn = appendRect(home.document, 'home-return-node');
    const cardReturn = appendRect(card.document, 'card-return-node');
    const homeInstance = appendComponentInstance(home.document, 'home-card-instance', card.id);
    const cardInstance = appendComponentInstance(card.document, 'card-button-instance', button.id);
    const homeAddress = createPageDocumentAddress(project, home.id)!;
    const cardAddress = createComponentDocumentAddress(project, card.id)!;
    const buttonAddress = createComponentDocumentAddress(project, button.id)!;
    const root = createRootContextFrame(project, homeAddress)!;

    const cardStack = pushContextFrame(
      project,
      [root],
      cardAddress,
      { document: homeAddress, nodeId: homeInstance.id },
      [homeReturn.id],
    );
    expect(cardStack).not.toBeNull();

    const buttonStack = pushContextFrame(
      project,
      cardStack!,
      buttonAddress,
      { document: cardAddress, nodeId: cardInstance.id },
      [cardReturn.id],
    );
    expect(buttonStack).toHaveLength(3);
    expect(buttonStack?.[2].via?.nodeId).toBe(cardInstance.id);

    const backToCard = popContextFrame(project, buttonStack!);
    expect(backToCard.activeAddress).toEqual(cardAddress);
    expect(backToCard.selectionToRestore).toEqual([cardInstance.id]);

    const backToHome = popContextFrame(project, backToCard.stack);
    expect(backToHome.activeAddress).toEqual(homeAddress);
    expect(backToHome.selectionToRestore).toEqual([homeInstance.id]);
  });

  it('enforces all three via checks: parent address, live instance node, and unchanged component ID', () => {
    const project = createInitialProject('Navigation Via Checks');
    const page = project.pages[0];
    const component = addComponent(project, { id: 'card', documentId: 'card-document' });
    const instance = appendComponentInstance(page.document, 'card-instance', component.id);
    const pageAddress = createPageDocumentAddress(project, page.id)!;
    const componentAddress = createComponentDocumentAddress(project, component.id)!;
    const parent = createRootContextFrame(project, pageAddress)!;
    const child = {
      address: componentAddress,
      via: { document: pageAddress, nodeId: instance.id },
      returnSelection: [] as readonly string[],
    };

    expect(isValidNavigationVia(project, parent, child)).toBe(true);
    expect(isValidNavigationVia(project, parent, {
      ...child,
      via: { document: componentAddress, nodeId: instance.id },
    })).toBe(false);
    expect(isValidNavigationVia(project, parent, {
      ...child,
      via: { document: pageAddress, nodeId: 'missing-instance' },
    })).toBe(false);

    (instance as Extract<DesignNode, { type: 'component-instance' }>).componentId = 'different-component';
    expect(isValidNavigationVia(project, parent, child)).toBe(false);
  });

  it('rejects a non-Component-Instance node as a navigation via', () => {
    const project = createInitialProject('Wrong Via Node Type');
    const page = project.pages[0];
    const component = addComponent(project);
    const rect = appendRect(page.document, 'not-an-instance');
    const pageAddress = createPageDocumentAddress(project, page.id)!;
    const componentAddress = createComponentDocumentAddress(project, component.id)!;
    const parent = createRootContextFrame(project, pageAddress)!;

    expect(isValidNavigationVia(project, parent, {
      address: componentAddress,
      via: { document: pageAddress, nodeId: rect.id },
      returnSelection: [],
    })).toBe(false);
  });

  it('restores filtered returnSelection when via becomes stale and prunes the child frame', () => {
    const project = createInitialProject('Stale Via Recovery');
    const page = project.pages[0];
    const component = addComponent(project);
    const returnNode = appendRect(page.document, 'valid-return-selection');
    const instance = appendComponentInstance(page.document, 'stale-instance', component.id);
    const pageAddress = createPageDocumentAddress(project, page.id)!;
    const componentAddress = createComponentDocumentAddress(project, component.id)!;
    const root = createRootContextFrame(project, pageAddress)!;
    const stack = pushContextFrame(
      project,
      [root],
      componentAddress,
      { document: pageAddress, nodeId: instance.id },
      [returnNode.id, 'deleted-selection'],
    )!;

    page.document.nodes = page.document.nodes.filter((node) => node.id !== instance.id);
    const reconciled = reconcileContextStack(project, stack);
    expect(reconciled.stack).toHaveLength(1);
    expect(reconciled.activeAddress).toEqual(pageAddress);
    expect(reconciled.reason).toBe('return-selection');
    expect(reconciled.selectionToRestore).toEqual([returnNode.id]);
  });

  it('cascades back to the nearest valid ancestor when a parent Component is deleted', () => {
    const project = createInitialProject('Deleted Parent Cascade');
    const home = project.pages[0];
    const card = addComponent(project, { id: 'card', documentId: 'card-document' });
    const button = addComponent(project, { id: 'button', documentId: 'button-document' });
    const homeInstance = appendComponentInstance(home.document, 'home-card', card.id);
    const cardInstance = appendComponentInstance(card.document, 'card-button', button.id);
    const homeAddress = createPageDocumentAddress(project, home.id)!;
    const cardAddress = createComponentDocumentAddress(project, card.id)!;
    const buttonAddress = createComponentDocumentAddress(project, button.id)!;
    const root = createRootContextFrame(project, homeAddress)!;
    const cardStack = pushContextFrame(
      project, [root], cardAddress, { document: homeAddress, nodeId: homeInstance.id }, [],
    )!;
    const nestedStack = pushContextFrame(
      project, cardStack, buttonAddress, { document: cardAddress, nodeId: cardInstance.id }, [],
    )!;

    project.components = project.components.filter((item) => item.id !== card.id);
    const reconciled = reconcileContextStack(project, nestedStack);
    expect(reconciled.stack).toHaveLength(1);
    expect(reconciled.activeAddress).toEqual(homeAddress);
    expect(reconciled.selectionToRestore).toEqual([homeInstance.id]);
    expect(reconciled.reason).toBe('via');
  });

  it('uses activePageId then first valid Page only when no stack frame can be resolved', () => {
    const project = createInitialProject('Fallback Page');
    const activePage = project.pages.find((page) => page.id === project.activePageId)!;
    const staleRoot = {
      address: {
        projectId: project.metadata.id,
        owner: { kind: 'page' as const, id: 'deleted-page' },
        documentId: 'deleted-document',
      },
      returnSelection: [],
    };

    const result = reconcileContextStack(project, [staleRoot]);
    expect(result.reason).toBe('fallback-page');
    expect(result.activeAddress).toEqual(createPageDocumentAddress(project, activePage.id));
  });

  it('keeps camera and selection memory isolated for duplicate IDs in Page and Component', () => {
    const project = createInitialProject('Addressed Workspace Memory');
    const page = project.pages[0];
    const component = addComponent(project, { id: 'card', documentId: page.document.id });
    const pageAddress = createPageDocumentAddress(project, page.id)!;
    const componentAddress = createComponentDocumentAddress(project, component.id)!;
    const pageOnlyNodeId = appendRect(page.document, 'page-only-selection').id;
    const componentOnlyNodeId = appendRect(component.document, 'component-only-selection').id;

    let memory = setDocumentWorkspaceMemory(EMPTY_WORKSPACE_UI_MEMORY_STATE, pageAddress, {
      camera: { zoom: 1.5, pan: { x: 10, y: 20 } },
      selectedNodeIds: [pageOnlyNodeId],
    });
    memory = setDocumentWorkspaceMemory(memory, componentAddress, {
      camera: { zoom: 2.25, pan: { x: -30, y: 40 } },
      selectedNodeIds: [componentOnlyNodeId],
    });

    expect(getDocumentWorkspaceMemory(memory, pageAddress).camera).toEqual({
      zoom: 1.5,
      pan: { x: 10, y: 20 },
    });
    expect(getDocumentWorkspaceMemory(memory, componentAddress).camera).toEqual({
      zoom: 2.25,
      pan: { x: -30, y: 40 },
    });
    expect(resolveActiveDocumentSelection(project, pageAddress, memory)).toEqual([pageOnlyNodeId]);
    expect(resolveActiveDocumentSelection(project, componentAddress, memory)).toEqual([componentOnlyNodeId]);
    expect(memory.preferredToolByMode).toBe(DEFAULT_PREFERRED_TOOL_BY_MODE);
  });

  it('prunes stale document entries and selections, anchors, and layers against their owning AST', () => {
    const project = createInitialProject('Workspace Memory Pruning');
    const page = project.pages[0];
    const component = addComponent(project, { id: 'temporary-card', documentId: 'temporary-document' });
    const pageNode = appendRect(page.document, 'persistent-layer');
    appendPath(page.document, 'memory-path');
    const pageAddress = createPageDocumentAddress(project, page.id)!;
    const componentAddress = createComponentDocumentAddress(project, component.id)!;

    let memory = setDocumentWorkspaceMemory(EMPTY_WORKSPACE_UI_MEMORY_STATE, pageAddress, {
      camera: { zoom: 1.2, pan: { x: 3, y: 4 } },
      selectedNodeIds: [pageNode.id, 'removed-node'],
      selectedAnchors: [
        { nodeId: 'memory-path', contourId: 'main', pointId: 'anchor-one' },
        { nodeId: 'memory-path', contourId: 'main', pointId: 'deleted-anchor' },
        { nodeId: 'missing-path', contourId: 'main', pointId: 'anchor-one' },
      ],
      activeAnchor: {
        nodeId: 'memory-path',
        pointIndex: 0,
        contourId: 'main',
        pointId: 'anchor-one',
      },
      collapsedLayerIds: [pageNode.id, 'removed-layer'],
    });
    memory = setDocumentWorkspaceMemory(memory, componentAddress, {
      selectedNodeIds: [component.document.nodes[0].id],
    });

    project.components = project.components.filter((item) => item.id !== component.id);
    const pruned = pruneStaleDocumentMemory(project, memory);
    const pageMemory = getDocumentWorkspaceMemory(pruned, pageAddress);

    expect(Object.keys(pruned.documents)).toEqual([serializeDocumentAddress(pageAddress)]);
    expect(pageMemory.selectedNodeIds).toEqual([pageNode.id]);
    expect(pageMemory.selectedAnchors).toEqual([
      { nodeId: 'memory-path', contourId: 'main', pointId: 'anchor-one' },
    ]);
    expect(pageMemory.activeAnchor).toEqual({
      nodeId: 'memory-path',
      pointIndex: 0,
      contourId: 'main',
      pointId: 'anchor-one',
    });
    expect(pageMemory.collapsedLayerIds).toEqual([pageNode.id]);
    expect(resolveActiveDocumentSelection(project, pageAddress, pruned)).toEqual([pageNode.id]);
  });
});
