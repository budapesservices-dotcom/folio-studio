import type { DocumentAddress, DocumentOwnerRef, NativeNodeRef } from '../core/document/ast';
import type { AnchorRef, ComponentDefinition, DesignNode, FolioDocument, FolioProject, FolioPage } from '../core/document/types';
import type { CanvasViewState } from './workspace/canvasViewState';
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

/** A single location in the ephemeral nested document-navigation stack. */
export interface EditingContextFrame {
  readonly address: DocumentAddress;
  /** Component Instance in the parent document that opened this frame. */
  readonly via?: NativeNodeRef;
  /** Parent-document selection to restore when this frame is popped. */
  readonly returnSelection: readonly string[];
}

export type EditingContextStackResolutionReason =
  | 'unchanged'
  | 'via'
  | 'return-selection'
  | 'fallback-page'
  | 'no-valid-page'
  | 'root';

export interface EditingContextStackResolution {
  readonly stack: readonly EditingContextFrame[];
  readonly activeAddress: DocumentAddress | null;
  /** null means the active frame remains valid and existing memory should be used. */
  readonly selectionToRestore: readonly string[] | null;
  readonly reason: EditingContextStackResolutionReason;
}

export interface ActiveAnchorSelection {
  readonly nodeId: string;
  readonly pointIndex: number;
  readonly contourId?: string;
  readonly pointId?: string;
}

/** Runtime-only state for one addressed document. Never serialize this into .flop. */
export interface DocumentWorkspaceMemory {
  readonly address: DocumentAddress;
  readonly camera: CanvasViewState | null;
  readonly selectedNodeIds: readonly string[];
  readonly selectedAnchors: readonly AnchorRef[];
  readonly activeAnchor: ActiveAnchorSelection | null;
  readonly collapsedLayerIds: readonly string[];
}

/** Per-document memories plus workspace-global tool preferences. */
export interface WorkspaceUiMemoryState {
  readonly documents: Readonly<Record<DocumentAddressKey, DocumentWorkspaceMemory>>;
  readonly preferredToolByMode: PreferredToolByMode;
}

export const DEFAULT_PREFERRED_TOOL_BY_MODE: PreferredToolByMode = Object.freeze({
  design: 'select',
  animation: 'bone-select',
});

export const EMPTY_WORKSPACE_UI_MEMORY_STATE: WorkspaceUiMemoryState = Object.freeze({
  documents: Object.freeze({}),
  preferredToolByMode: DEFAULT_PREFERRED_TOOL_BY_MODE,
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

function isNativeNodeRef(value: unknown): value is NativeNodeRef {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<NativeNodeRef>;
  return isDocumentAddress(candidate.document) && isNonEmptyId(candidate.nodeId);
}

function cloneDocumentAddress(address: DocumentAddress): DocumentAddress {
  if (!isDocumentAddress(address)) {
    throw new TypeError('A document address requires non-empty project, owner and document IDs.');
  }
  return Object.freeze({
    projectId: address.projectId,
    owner: Object.freeze({ kind: address.owner.kind, id: address.owner.id }),
    documentId: address.documentId,
  });
}

function uniqueIds(values: readonly unknown[] | null | undefined): readonly string[] {
  if (!Array.isArray(values)) return Object.freeze([]);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!isNonEmptyId(value) || seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return Object.freeze(result);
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
    ? ['bone-select', 'hand', 'scrubby-zoom']
    : ['select', 'hand', 'scrubby-zoom'];

  for (const candidate of fallbacks) {
    if (supported.has(candidate)) return candidate;
  }

  const firstSupported = supported.values().next().value as CanvasToolId | undefined;
  if (firstSupported) return firstSupported;

  throw new RangeError('Editor capabilities must expose at least one supported Canvas tool.');
}

function createFrame(
  address: DocumentAddress,
  via?: NativeNodeRef,
  returnSelection: readonly string[] = [],
): EditingContextFrame {
  return Object.freeze({
    address: cloneDocumentAddress(address),
    ...(via ? {
      via: Object.freeze({
        document: cloneDocumentAddress(via.document),
        nodeId: via.nodeId,
      }),
    } : {}),
    returnSelection: uniqueIds(returnSelection),
  });
}

/** Create an explicitly addressed root frame. No active-Page fallback is implicit. */
export function createRootContextFrame(
  project: FolioProject,
  address: DocumentAddress,
): EditingContextFrame | null {
  if (!resolveDocumentByAddress(project, address)) return null;
  return createFrame(address);
}

function getExistingNodeIds(document: FolioDocument): Set<string> {
  return new Set(document.nodes.map((node) => node.id));
}

function filterExistingNodeIds(
  document: FolioDocument,
  nodeIds: readonly string[] | null | undefined,
): readonly string[] {
  const existing = getExistingNodeIds(document);
  return Object.freeze(uniqueIds(nodeIds).filter((nodeId) => existing.has(nodeId)));
}

/**
 * Strict three-check validation for the Component Instance that opened a child.
 * The child document itself may have been deleted; the parent instance can still
 * be a valid return location during deterministic recovery.
 */
export function isValidNavigationVia(
  project: FolioProject,
  parent: EditingContextFrame,
  child: EditingContextFrame,
): boolean {
  if (
    !isDocumentAddress(parent?.address)
    || !isDocumentAddress(child?.address)
    || !isNativeNodeRef(child?.via)
    || child.address.projectId !== parent.address.projectId
    || child.address.owner.kind !== 'component'
    || !areDocumentAddressesEqual(child.via.document, parent.address)
  ) {
    return false;
  }

  const parentDocument = resolveDocumentByAddress(project, parent.address);
  if (!parentDocument) return false;
  const viaNode = parentDocument.nodes.find((node) => node.id === child.via!.nodeId);
  return viaNode?.type === 'component-instance'
    && viaNode.componentId === child.address.owner.id;
}

/**
 * Push a nested Component frame only when its exact document exists and the
 * via reference passes all three navigation checks. A rejected push is null.
 */
export function pushContextFrame(
  project: FolioProject,
  stack: readonly EditingContextFrame[],
  childAddress: DocumentAddress,
  via: NativeNodeRef,
  returnSelection: readonly string[] = [],
): readonly EditingContextFrame[] | null {
  if (!Array.isArray(stack) || stack.length === 0 || !isDocumentAddress(childAddress) || !isNativeNodeRef(via)) {
    return null;
  }
  const reconciled = reconcileContextStack(project, stack);
  if (reconciled.reason !== 'unchanged' || reconciled.stack.length !== stack.length) return null;

  const parent = reconciled.stack[reconciled.stack.length - 1];
  const parentDocument = resolveDocumentByAddress(project, parent.address);
  if (!parentDocument) return null;
  const child = createFrame(childAddress, via, filterExistingNodeIds(parentDocument, returnSelection));
  if (!resolveDocumentByAddress(project, child.address) || !isValidNavigationVia(project, parent, child)) {
    return null;
  }
  return Object.freeze([...reconciled.stack, child]);
}

function createStackResolution(
  stack: readonly EditingContextFrame[],
  selectionToRestore: readonly string[] | null,
  reason: EditingContextStackResolutionReason,
): EditingContextStackResolution {
  return Object.freeze({
    stack: Object.freeze([...stack]),
    activeAddress: stack.length > 0 ? stack[stack.length - 1].address : null,
    selectionToRestore: selectionToRestore === null ? null : Object.freeze([...selectionToRestore]),
    reason,
  });
}

function resolveFallbackPageStack(project: FolioProject): EditingContextStackResolution {
  const activePage = project.pages.find((page) => page.id === project.activePageId);
  const candidates = activePage
    ? [activePage, ...project.pages.filter((page) => page.id !== activePage.id)]
    : project.pages;
  for (const page of candidates) {
    const address = createPageDocumentAddress(project, page.id);
    if (!address) continue;
    const root = createRootContextFrame(project, address);
    if (root) return createStackResolution([root], [], 'fallback-page');
  }
  return createStackResolution([], [], 'no-valid-page');
}

/**
 * Reconcile the stack synchronously against the current Project. The first stale
 * link truncates that frame and every descendant before they can be rendered.
 */
export function reconcileContextStack(
  project: FolioProject,
  stack: readonly EditingContextFrame[],
): EditingContextStackResolution {
  if (!Array.isArray(stack) || stack.length === 0) return resolveFallbackPageStack(project);

  const rootAddress = stack[0]?.address;
  const root = isDocumentAddress(rootAddress)
    ? createRootContextFrame(project, rootAddress)
    : null;
  if (!root) return resolveFallbackPageStack(project);

  const validPrefix: EditingContextFrame[] = [root];
  for (let index = 1; index < stack.length; index += 1) {
    const candidate = stack[index];
    const parent = validPrefix[validPrefix.length - 1];
    if (!candidate || !isDocumentAddress(candidate.address)) {
      const parentDocument = resolveDocumentByAddress(project, parent.address);
      return parentDocument
        ? createStackResolution(validPrefix, [], 'return-selection')
        : resolveFallbackPageStack(project);
    }

    const safeVia = isNativeNodeRef(candidate.via) ? candidate.via : undefined;
    const child = createFrame(candidate.address, safeVia, candidate.returnSelection);
    const viaValid = Boolean(safeVia && isValidNavigationVia(project, parent, child));
    const childExists = Boolean(resolveDocumentByAddress(project, child.address));
    if (!viaValid || !childExists) {
      const parentDocument = resolveDocumentByAddress(project, parent.address);
      if (!parentDocument) return resolveFallbackPageStack(project);
      const selection = viaValid
        ? Object.freeze([child.via!.nodeId])
        : filterExistingNodeIds(parentDocument, child.returnSelection);
      return createStackResolution(
        validPrefix,
        selection,
        viaValid ? 'via' : 'return-selection',
      );
    }
    validPrefix.push(child);
  }

  return createStackResolution(validPrefix, null, 'unchanged');
}

/** Pop one valid nested frame; stale ancestors are pruned by reconciliation first. */
export function popContextFrame(
  project: FolioProject,
  stack: readonly EditingContextFrame[],
): EditingContextStackResolution {
  const reconciled = reconcileContextStack(project, stack);
  if (reconciled.reason !== 'unchanged' || reconciled.stack.length <= 1) {
    return reconciled.reason === 'unchanged'
      ? createStackResolution(reconciled.stack, [], 'root')
      : reconciled;
  }

  const child = reconciled.stack[reconciled.stack.length - 1];
  const parent = reconciled.stack[reconciled.stack.length - 2];
  const parentDocument = resolveDocumentByAddress(project, parent.address);
  if (!parentDocument) return resolveFallbackPageStack(project);

  const viaValid = isValidNavigationVia(project, parent, child);
  const selection = viaValid
    ? Object.freeze([child.via!.nodeId])
    : filterExistingNodeIds(parentDocument, child.returnSelection);
  return createStackResolution(
    reconciled.stack.slice(0, -1),
    selection,
    viaValid ? 'via' : 'return-selection',
  );
}

function cloneCanvasViewState(value: CanvasViewState | null | undefined): CanvasViewState | null {
  if (!value || !Number.isFinite(value.zoom) || value.zoom <= 0
    || !Number.isFinite(value.pan?.x) || !Number.isFinite(value.pan?.y)) {
    return null;
  }
  return Object.freeze({
    zoom: value.zoom,
    pan: Object.freeze({ x: value.pan.x, y: value.pan.y }),
  });
}

function cloneAnchorRef(value: AnchorRef): AnchorRef | null {
  if (
    !value
    || !isNonEmptyId(value.nodeId)
    || !isNonEmptyId(value.contourId)
    || !isNonEmptyId(value.pointId)
  ) {
    return null;
  }
  return Object.freeze({
    nodeId: value.nodeId,
    contourId: value.contourId,
    pointId: value.pointId,
  });
}

function cloneActiveAnchor(value: ActiveAnchorSelection | null | undefined): ActiveAnchorSelection | null {
  if (!value || !isNonEmptyId(value.nodeId) || !Number.isInteger(value.pointIndex) || value.pointIndex < 0) {
    return null;
  }
  return Object.freeze({
    nodeId: value.nodeId,
    pointIndex: value.pointIndex,
    ...(isNonEmptyId(value.contourId) ? { contourId: value.contourId } : {}),
    ...(isNonEmptyId(value.pointId) ? { pointId: value.pointId } : {}),
  });
}

function createEmptyDocumentWorkspaceMemory(address: DocumentAddress): DocumentWorkspaceMemory {
  return Object.freeze({
    address: cloneDocumentAddress(address),
    camera: null,
    selectedNodeIds: Object.freeze([]),
    selectedAnchors: Object.freeze([]),
    activeAnchor: null,
    collapsedLayerIds: Object.freeze([]),
  });
}

/** Read memory by the full four-part address; absent entries return an isolated default. */
export function getDocumentWorkspaceMemory(
  memory: WorkspaceUiMemoryState,
  address: DocumentAddress,
): DocumentWorkspaceMemory {
  const key = serializeDocumentAddress(address);
  const stored = memory.documents[key];
  if (!stored || !areDocumentAddressesEqual(stored.address, address)) {
    return createEmptyDocumentWorkspaceMemory(address);
  }
  return stored;
}

/** Update only one addressed document's runtime UI memory; global preferences are preserved. */
export function setDocumentWorkspaceMemory(
  memory: WorkspaceUiMemoryState,
  address: DocumentAddress,
  patch: Partial<Omit<DocumentWorkspaceMemory, 'address'>>,
): WorkspaceUiMemoryState {
  const key = serializeDocumentAddress(address);
  const previous = getDocumentWorkspaceMemory(memory, address);
  const selectedNodeIds = patch.selectedNodeIds === undefined
    ? previous.selectedNodeIds
    : uniqueIds(patch.selectedNodeIds);
  const selectedAnchors = patch.selectedAnchors === undefined
    ? previous.selectedAnchors
    : Object.freeze((Array.isArray(patch.selectedAnchors) ? patch.selectedAnchors : [])
        .map(cloneAnchorRef)
        .filter((item): item is AnchorRef => item !== null));
  const collapsedLayerIds = patch.collapsedLayerIds === undefined
    ? previous.collapsedLayerIds
    : uniqueIds(patch.collapsedLayerIds);
  const next: DocumentWorkspaceMemory = Object.freeze({
    address: cloneDocumentAddress(address),
    camera: patch.camera === undefined ? previous.camera : cloneCanvasViewState(patch.camera),
    selectedNodeIds,
    selectedAnchors,
    activeAnchor: patch.activeAnchor === undefined ? previous.activeAnchor : cloneActiveAnchor(patch.activeAnchor),
    collapsedLayerIds,
  });

  if (areDocumentWorkspaceMemoriesEqual(previous, next)) return memory;
  return Object.freeze({
    ...memory,
    documents: Object.freeze({
      ...memory.documents,
      [key]: next,
    }),
  });
}

function areStringArraysEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function areAnchorArraysEqual(left: readonly AnchorRef[], right: readonly AnchorRef[]): boolean {
  return left.length === right.length && left.every((value, index) =>
    value.nodeId === right[index].nodeId
      && value.contourId === right[index].contourId
      && value.pointId === right[index].pointId);
}

function areActiveAnchorsEqual(
  left: ActiveAnchorSelection | null,
  right: ActiveAnchorSelection | null,
): boolean {
  return left === right || Boolean(
    left && right
      && left.nodeId === right.nodeId
      && left.pointIndex === right.pointIndex
      && left.contourId === right.contourId
      && left.pointId === right.pointId,
  );
}

function areCamerasEqual(
  left: CanvasViewState | null,
  right: CanvasViewState | null,
): boolean {
  return left === right || Boolean(
    left && right
      && left.zoom === right.zoom
      && left.pan.x === right.pan.x
      && left.pan.y === right.pan.y,
  );
}

function areDocumentWorkspaceMemoriesEqual(
  left: DocumentWorkspaceMemory,
  right: DocumentWorkspaceMemory,
): boolean {
  return areDocumentAddressesEqual(left.address, right.address)
    && areCamerasEqual(left.camera, right.camera)
    && areStringArraysEqual(left.selectedNodeIds, right.selectedNodeIds)
    && areAnchorArraysEqual(left.selectedAnchors, right.selectedAnchors)
    && areActiveAnchorsEqual(left.activeAnchor, right.activeAnchor)
    && areStringArraysEqual(left.collapsedLayerIds, right.collapsedLayerIds);
}

/** Selection selector used by Layers/Inspector during the global-selection migration. */
export function resolveActiveDocumentSelection(
  project: FolioProject,
  activeAddress: DocumentAddress,
  memory: WorkspaceUiMemoryState,
): readonly string[] {
  const document = resolveDocumentByAddress(project, activeAddress);
  if (!document) return Object.freeze([]);
  return filterExistingNodeIds(
    document,
    getDocumentWorkspaceMemory(memory, activeAddress).selectedNodeIds,
  );
}

function getPathContourPoints(
  node: Extract<DesignNode, { type: 'path' }>,
  contourId: string,
): readonly { readonly id: string }[] | null {
  if (contourId === 'main') return node.points;
  for (let index = 0; index < (node.subpaths?.length ?? 0); index += 1) {
    const subpath = node.subpaths![index];
    const id = isNonEmptyId(subpath.id) ? subpath.id : 'subpath-' + index;
    if (id === contourId) return subpath.points;
  }
  return null;
}

function anchorExistsInDocument(document: FolioDocument, anchor: AnchorRef): boolean {
  const node = document.nodes.find((candidate) => candidate.id === anchor.nodeId);
  if (!node || node.type !== 'path') return false;
  const points = getPathContourPoints(node, anchor.contourId);
  return Boolean(points?.some((point) => point.id === anchor.pointId));
}

function activeAnchorExistsInDocument(
  document: FolioDocument,
  activeAnchor: ActiveAnchorSelection | null,
): boolean {
  if (!activeAnchor) return false;
  const node = document.nodes.find((candidate) => candidate.id === activeAnchor.nodeId);
  if (!node || node.type !== 'path') return false;
  const points = getPathContourPoints(node, activeAnchor.contourId ?? 'main');
  const point = points?.[activeAnchor.pointIndex];
  return Boolean(point && (!activeAnchor.pointId || point.id === activeAnchor.pointId));
}

/**
 * Remove stale address entries and prune node/anchor/layer references against
 * each document's own AST. Duplicate node IDs in other documents are irrelevant.
 */
export function pruneStaleDocumentMemory(
  project: FolioProject,
  memory: WorkspaceUiMemoryState,
): WorkspaceUiMemoryState {
  const nextDocuments: Record<string, DocumentWorkspaceMemory> = {};
  let changed = false;

  for (const [key, entry] of Object.entries(memory.documents)) {
    if (!entry || !isDocumentAddress(entry.address)) {
      changed = true;
      continue;
    }

    let canonicalKey: string;
    try {
      canonicalKey = serializeDocumentAddress(entry.address);
    } catch {
      changed = true;
      continue;
    }
    if (canonicalKey !== key) {
      changed = true;
      continue;
    }

    const document = resolveDocumentByAddress(project, entry.address);
    if (!document) {
      changed = true;
      continue;
    }

    const selectedNodeIds = filterExistingNodeIds(document, entry.selectedNodeIds);
    const collapsedLayerIds = filterExistingNodeIds(document, entry.collapsedLayerIds);
    const selectedAnchors = Object.freeze(entry.selectedAnchors
      .map(cloneAnchorRef)
      .filter((anchor): anchor is AnchorRef => Boolean(anchor && anchorExistsInDocument(document, anchor))));
    const activeAnchor = activeAnchorExistsInDocument(document, entry.activeAnchor)
      ? cloneActiveAnchor(entry.activeAnchor)
      : null;
    const next: DocumentWorkspaceMemory = Object.freeze({
      address: cloneDocumentAddress(entry.address),
      camera: cloneCanvasViewState(entry.camera),
      selectedNodeIds,
      selectedAnchors,
      activeAnchor,
      collapsedLayerIds,
    });

    if (!areDocumentWorkspaceMemoriesEqual(entry, next)) changed = true;
    nextDocuments[key] = next;
  }

  if (!changed && Object.keys(nextDocuments).length === Object.keys(memory.documents).length) {
    return memory;
  }
  return Object.freeze({
    ...memory,
    documents: Object.freeze(nextDocuments),
  });
}
