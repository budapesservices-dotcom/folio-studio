import type { DocumentAddress, DocumentOwnerRef } from '../core/document/ast';
import type { ComponentDefinition, FolioDocument, FolioProject, FolioPage } from '../core/document/types';
import {
  ANIMATION_CANVAS_TOOL_IDS,
  DESIGN_CANVAS_TOOL_IDS,
  isCanvasToolId,
  type CanvasToolId,
  type WorkspaceToolMode,
} from '../core/tools/operationContract';

/** Collision-safe identity for one document inside one project. */
export type DocumentAddressKey = string;

export interface PreferredToolByMode {
  readonly design: CanvasToolId;
  readonly animation: CanvasToolId;
}

export interface EditorCapabilities {
  readonly canEditVectorAndDrawingTools: true;
  readonly canEditRigAndAnimation: boolean;
  readonly canEditPageRouteAndSeo: boolean;
  readonly canEditPageSettings: boolean;
  readonly canEditComponentVariants: boolean;
  readonly canEditComponentSlots: boolean;
  readonly canEditComponentContract: boolean;
  readonly canEditComponentArtboard: boolean;
  readonly canEditResponsiveBreakpoints: boolean;
  readonly supportedTools: ReadonlySet<CanvasToolId>;
}

/** Initial preferences are independent from the effective tool for any document. */
export const DEFAULT_PREFERRED_TOOL_BY_MODE: PreferredToolByMode = Object.freeze({
  design: 'select',
  animation: 'bone-select',
});

function isNonEmptyId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isDocumentAddress(value: unknown): value is DocumentAddress {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<DocumentAddress>;
  const owner = candidate.owner as Partial<DocumentOwnerRef> | undefined;
  return isNonEmptyId(candidate.projectId)
    && isNonEmptyId(candidate.documentId)
    && !!owner
    && (owner.kind === 'page' || owner.kind === 'component')
    && isNonEmptyId(owner.id);
}

/**
 * Serialize the complete address as a JSON tuple. Unlike delimiter-joined IDs,
 * JSON tuple encoding cannot confuse separators embedded in user/project IDs.
 */
export function serializeDocumentAddress(address: DocumentAddress): DocumentAddressKey {
  if (!isDocumentAddress(address)) {
    throw new TypeError('A document address requires non-empty project, owner and document IDs.');
  }

  return JSON.stringify([
    address.projectId,
    address.owner.kind,
    address.owner.id,
    address.documentId,
  ]);
}

export function areDocumentAddressesEqual(
  left: DocumentAddress | null | undefined,
  right: DocumentAddress | null | undefined,
): boolean {
  if (!left || !right || !isDocumentAddress(left) || !isDocumentAddress(right)) return false;
  return left.projectId === right.projectId
    && left.owner.kind === right.owner.kind
    && left.owner.id === right.owner.id
    && left.documentId === right.documentId;
}

function createAddress(
  projectId: string,
  owner: DocumentOwnerRef,
  document: FolioDocument,
): DocumentAddress | null {
  if (!isNonEmptyId(projectId) || !isNonEmptyId(owner.id) || !isNonEmptyId(document.id)) {
    return null;
  }
  return Object.freeze({
    projectId,
    owner: Object.freeze({ kind: owner.kind, id: owner.id }),
    documentId: document.id,
  });
}

/** Build an address for an explicitly named Page; never falls back to activePageId. */
export function createPageDocumentAddress(
  project: FolioProject,
  pageId: string,
): DocumentAddress | null {
  if (!isNonEmptyId(project.metadata?.id) || !isNonEmptyId(pageId)) return null;
  const page: FolioPage | undefined = project.pages.find((candidate) => candidate.id === pageId);
  return page ? createAddress(project.metadata.id, { kind: 'page', id: page.id }, page.document) : null;
}

/** Build an address for an explicitly named Component Master. */
export function createComponentDocumentAddress(
  project: FolioProject,
  componentId: string,
): DocumentAddress | null {
  if (!isNonEmptyId(project.metadata?.id) || !isNonEmptyId(componentId)) return null;
  const component: ComponentDefinition | undefined = project.components.find(
    (candidate) => candidate.id === componentId,
  );
  return component
    ? createAddress(project.metadata.id, { kind: 'component', id: component.id }, component.document)
    : null;
}

/**
 * Resolve only the exact project/owner/document tuple. Invalid or stale addresses
 * return null; this function intentionally never falls back to the active Page.
 */
export function resolveDocumentByAddress(
  project: FolioProject,
  address: DocumentAddress,
): FolioDocument | null {
  if (!isDocumentAddress(address) || address.projectId !== project.metadata.id) return null;

  if (address.owner.kind === 'page') {
    const page = project.pages.find((candidate) => candidate.id === address.owner.id);
    return page?.document.id === address.documentId ? page.document : null;
  }

  const component = project.components.find((candidate) => candidate.id === address.owner.id);
  return component?.document.id === address.documentId ? component.document : null;
}

function createSupportedTools(mode: WorkspaceToolMode): ReadonlySet<CanvasToolId> {
  if (mode === 'design') return new Set(DESIGN_CANVAS_TOOL_IDS);

  // Animation mode retains Canvas navigation while exposing only rig-authoring tools.
  return new Set<CanvasToolId>([
    ...ANIMATION_CANVAS_TOOL_IDS,
    'hand',
    'scrubby-zoom',
  ]);
}

/** Resolve document-level capabilities without changing the canonical Project AST. */
export function resolveEditorCapabilities(
  address: DocumentAddress,
  mode: WorkspaceToolMode = 'design',
): EditorCapabilities {
  if (!isDocumentAddress(address)) {
    throw new TypeError('Cannot resolve editor capabilities for an invalid document address.');
  }

  const isPage = address.owner.kind === 'page';
  return Object.freeze({
    canEditVectorAndDrawingTools: true,
    // Both Page and Component documents own native rigs and animation resources.
    canEditRigAndAnimation: true,
    canEditPageRouteAndSeo: isPage,
    canEditPageSettings: isPage,
    canEditComponentVariants: !isPage,
    canEditComponentSlots: !isPage,
    canEditComponentContract: !isPage,
    canEditComponentArtboard: !isPage,
    // Responsive layout is document-level, not permanently Page-only.
    canEditResponsiveBreakpoints: true,
    supportedTools: createSupportedTools(mode),
  });
}

/**
 * Return the usable tool for this mode/context without mutating the user's
 * preferred tool. A later document with broader capabilities restores it.
 */
export function resolveEffectiveTool(
  preferredToolByMode: PreferredToolByMode,
  mode: WorkspaceToolMode,
  capabilities: EditorCapabilities,
): CanvasToolId {
  const supported = capabilities.supportedTools;
  const preferred = preferredToolByMode[mode];
  if (isCanvasToolId(preferred) && supported.has(preferred)) return preferred;

  const fallbacks: readonly CanvasToolId[] = mode === 'animation'
    ? ['bone-select', 'hand', 'select', 'scrubby-zoom']
    : ['select', 'hand', 'bone-select', 'scrubby-zoom'];

  for (const candidate of fallbacks) {
    if (supported.has(candidate)) return candidate;
  }

  const firstSupported = supported.values().next().value as CanvasToolId | undefined;
  if (firstSupported) return firstSupported;

  throw new RangeError('Editor capabilities must expose at least one supported Canvas tool.');
}
