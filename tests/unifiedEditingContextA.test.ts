import { describe, expect, it } from 'vitest';
import type { DocumentAddress } from '../src/core/document/ast';
import { createInitialProject } from '../src/core/document/factory';
import type { ComponentDefinition } from '../src/core/document/types';
import type { CanvasToolId } from '../src/core/tools/operationContract';
import {
  DEFAULT_PREFERRED_TOOL_BY_MODE,
  areDocumentAddressesEqual,
  createComponentDocumentAddress,
  createPageDocumentAddress,
  resolveDocumentByAddress,
  resolveEditorCapabilities,
  resolveEffectiveTool,
  serializeDocumentAddress,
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
