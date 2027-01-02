import type {
  AnimationClip,
  AnimationStateMachine,
  AssetReference,
  CodeModuleRecord,
  ComponentDefinition,
  ComponentScope,
  ComponentSlotDefinition,
  ComponentVariantAxis,
  CustomEasingPreset,
  DesignNode,
  DesignTokenCollection,
  DocumentHeightMode,
  FolioApplication,
  FolioDocument,
  FolioPage,
  FolioProject,
  LogicGraph,
  NodeTokenBindings,
  RigDefinition,
  PrototypeScopeKind,
  PrototypeScopeMutation,
  PrototypeScopeAST,
} from '../core/document/types';
import type { DocumentAddress } from '../core/document/ast';
import { createPageDocumentAddress, resolveDocumentByAddress } from './unifiedEditingContext';
import { getPageApplicationId, getProjectApplications } from '../core/document/applications';
import { pruneLogicGraphsForDeletedComponent } from '../engines/prototype/validator';
import { getActiveDocument } from '../core/document/project';
import { canReparentPrototypeState, getPrototypeStateSubtreeIds, normalizePrototypeScopeV1ToV2 } from '../core/document/prototypeScopeTree';
import { areDocumentsStructurallyEqual } from '../core/document/equality';
import { classifyNodeChange } from '../core/document/nodeChanges';
import {
  detachComponentInstanceWithAnimations,
  pruneComponentContractForDocument,
  pruneComponentInstanceContractsInDocument,
  replaceComponentInstancesInDocument,
} from '../core/document/components';
import { moveLayer, moveLayers, removeLayersAndPromoteChildren, groupLayers, ungroupLayers, createClippingMask, removeClippingMask, collapseLegacyCanvasInstances, type LayerDropPosition } from '../core/document/layers';
import {
  cleanupDeletedNodeReferences,
  cleanupDocumentDanglingRigBindings,
  cleanupPrototypeScopeNodeReferences,
} from '../core/document/nodeReferenceCleanup';
import {
  cleanupBoneTracksForDeletedRig,
  cleanupBoneTracksForDocumentRigs,
  cleanupBoneTracksForUpdatedRig,
} from '../core/document/boneAnimationModel';
import {
  cleanupStateMachinesForClips,
  cleanupStateMachinesForRigReferences,
  normalizeStateMachinesForComponentMaster,
  stabilizeStateMachineTimestamps,
  unbindDeletedClipFromStateMachines,
} from '../core/document/stateMachineModel';
import {
  applyProjectDelta,
  computeProjectDelta,
  DEFAULT_DELTA_HISTORY_LIMIT,
  isProjectDeltaEmpty,
  mergeCoalescedProjectDelta,
  type ProjectDelta,
} from '../engines/history/deltaHistory';

export const EDITOR_HISTORY_LIMIT = DEFAULT_DELTA_HISTORY_LIMIT;

export interface EditorState {
  project: FolioProject;
  past: ProjectDelta[];
  future: ProjectDelta[];
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  historyGroup: string | null;
}

export type EditorAction =
  | { type: 'select-node'; nodeId: string | null }
  | { type: 'select-nodes'; nodeIds: string[] }
  | { type: 'add-node'; node: DesignNode; targetAddress?: DocumentAddress }
  | { type: 'add-nodes'; nodes: DesignNode[]; targetAddress?: DocumentAddress }
  | { type: 'replace-node'; node: DesignNode; coalesceKey?: string; targetAddress?: DocumentAddress }
  | { type: 'set-nodes-properties'; nodeIds: string[]; properties: Partial<Pick<DesignNode, 'visible' | 'locked' | 'layerColor' | 'overlay'>>; targetAddress?: DocumentAddress }
  | { type: 'rename-nodes'; updates: Array<{ nodeId: string; name: string }>; targetAddress?: DocumentAddress }
  | { type: 'replace-node-with-nodes'; nodeId: string; nodes: DesignNode[]; targetAddress?: DocumentAddress }
  | { type: 'replace-nodes'; removeIds: string[]; insertNodes: DesignNode[]; selectIds?: string[]; coalesceKey?: string; targetAddress?: DocumentAddress }
  | { type: 'edit-node'; node: DesignNode; coalesceKey: string; targetAddress?: DocumentAddress }
  | { type: 'commit-edit' }
  | { type: 'delete-nodes'; nodeIds: string[]; targetAddress?: DocumentAddress }
  | { type: 'set-nodes-canvas-state'; nodeIds: string[]; onCanvas: boolean; targetAddress?: DocumentAddress }
  | { type: 'transform-nodes'; nodes: DesignNode[]; coalesceKey?: string; targetAddress?: DocumentAddress }
  | { type: 'delete-node'; nodeId: string; targetAddress?: DocumentAddress }
  | { type: 'move-layer'; nodeId: string; targetId: string; position: LayerDropPosition; targetAddress?: DocumentAddress }
  | { type: 'move-layers'; nodeIds: string[]; targetId: string; position: LayerDropPosition; targetAddress?: DocumentAddress }
  | { type: 'group-layers'; nodeIds: string[]; targetAddress?: DocumentAddress }
  | { type: 'ungroup-layers'; nodeIds: string[]; targetAddress?: DocumentAddress }
  | { type: 'mask-layer'; nodeId: string; targetAddress?: DocumentAddress }
  | { type: 'unmask-layer'; nodeId: string; targetAddress?: DocumentAddress }
  | { type: 'rename-project'; name: string }
  | { type: 'add-page'; page: FolioPage }
  | { type: 'set-active-page'; pageId: string }
  | { type: 'create-app'; application: FolioApplication; homePage: FolioPage }
  | { type: 'set-active-app'; applicationId: string }
  | { type: 'rename-app'; applicationId: string; name: string }
  | { type: 'set-document-background'; background: string; targetAddress?: DocumentAddress }
  | { type: 'set-document-size'; width: number; height: number; heightMode?: DocumentHeightMode; minHeight?: number; coalesceKey?: string; targetAddress?: DocumentAddress }
  | { type: 'add-component'; component: ComponentDefinition }
  | { type: 'sync-component-document'; componentId: string; expectedMasterDocument: FolioDocument; expectedUpdatedAt: string; document: FolioDocument; animations?: AnimationClip[]; stateMachines?: AnimationStateMachine[]; updatedAt: string }
  | { type: 'rename-component'; componentId: string; expectedMasterDocument: FolioDocument; expectedUpdatedAt: string; name: string }
  | { type: 'delete-component'; componentId: string; expectedMasterDocument: FolioDocument; expectedUpdatedAt: string }
  | { type: 'update-component-contract'; componentId: string; expectedMasterDocument: FolioDocument; expectedUpdatedAt: string; variants?: ComponentVariantAxis[]; slots?: ComponentSlotDefinition[]; nodeLogicEnabled?: boolean }
  | { type: 'set-component-scope'; componentId: string; scope: ComponentScope; applicationId?: string }
  | { type: 'update-design-tokens'; designTokens: DesignTokenCollection; unbindTokenIds?: string[] }
  | { type: 'update-code-modules'; codeModules: CodeModuleRecord[]; coalesceKey?: string }
  | { type: 'create-logic-graph'; graph: LogicGraph }
  | { type: 'update-logic-graph'; graph: LogicGraph }
  | { type: 'delete-logic-graph'; graphId: string }
  | { type: 'create-animation-clip'; clip: AnimationClip }
  | { type: 'update-animation-clip'; clip: AnimationClip; coalesceKey?: string }
  | { type: 'delete-animation-clip'; clipId: string }
  | { type: 'update-custom-easings'; customEasings: CustomEasingPreset[] }
  | { type: 'create-state-machine'; stateMachine: AnimationStateMachine }
  | { type: 'update-state-machine'; stateMachine: AnimationStateMachine; coalesceKey?: string }
  | { type: 'delete-state-machine'; stateMachineId: string }
  | { type: 'create-rig'; address: DocumentAddress; rig: RigDefinition }
  | { type: 'update-rig'; address: DocumentAddress; rig: RigDefinition; coalesceKey?: string }
  | { type: 'delete-rig'; address: DocumentAddress; rigId: string }
  | { type: 'upsert-asset'; asset: AssetReference }
  | { type: 'update-prototype-scope'; scopeId: string; scopeKind: PrototypeScopeKind; ownerId: string; mutation: PrototypeScopeMutation }
  | { type: 'replace-project'; project: FolioProject }
  | { type: 'undo' }
  | { type: 'redo' };

const DOCUMENT_MUTATION_ACTION_TYPES: ReadonlySet<EditorAction['type']> = new Set([
  'add-node',
  'add-nodes',
  'replace-node',
  'set-nodes-properties',
  'rename-nodes',
  'replace-node-with-nodes',
  'replace-nodes',
  'edit-node',
  'delete-nodes',
  'set-nodes-canvas-state',
  'transform-nodes',
  'delete-node',
  'move-layer',
  'move-layers',
  'group-layers',
  'ungroup-layers',
  'mask-layer',
  'unmask-layer',
  'set-document-background',
  'set-document-size',
]);

export function createEditorState(project: FolioProject): EditorState {
  return { project: normalizeProjectLayerDocuments(project), past: [], future: [], selectedNodeId: null, selectedNodeIds: [], historyGroup: null };
}

function pushDeltaToPast(
  state: EditorState,
  nextProject: FolioProject,
  coalesceKey: string | null = null,
): ProjectDelta[] {
  if (coalesceKey && state.historyGroup === coalesceKey && state.past.length > 0) {
    const previousDelta = state.past[state.past.length - 1];
    const mergedDelta = mergeCoalescedProjectDelta(previousDelta, state.project, nextProject, { coalesceKey });
    if (isProjectDeltaEmpty(mergedDelta)) {
      return state.past.slice(0, -1);
    }
    return [...state.past.slice(0, -1), mergedDelta];
  }
  const delta = computeProjectDelta(state.project, nextProject, { coalesceKey });
  if (isProjectDeltaEmpty(delta)) return state.past;
  return [...state.past, delta].slice(-EDITOR_HISTORY_LIMIT);
}

function withSnapshot(
  state: EditorState,
  nextProject: FolioProject,
  selectedNodeId = state.selectedNodeId,
  selectedNodeIds = state.selectedNodeIds,
): EditorState {
  return {
    project: nextProject,
    past: pushDeltaToPast(state, nextProject, null),
    future: [],
    selectedNodeId,
    selectedNodeIds,
    historyGroup: null,
  };
}

function touch(project: FolioProject): FolioProject {
  return {
    ...project,
    metadata: { ...project.metadata, updatedAt: new Date().toISOString() },
  };
}

function normalizeProjectLayerDocuments(project: FolioProject): FolioProject {
  return {
    ...project,
    pages: project.pages.map((page) => ({
      ...page,
      document: { ...page.document, nodes: collapseLegacyCanvasInstances(page.document.nodes) },
    })),
    components: project.components.map((component) => ({
      ...component,
      document: { ...component.document, nodes: collapseLegacyCanvasInstances(component.document.nodes) },
    })),
  };
}

function removeNodesFromLayers(nodes: DesignNode[], requestedIds: Iterable<string>): DesignNode[] {
  const remaining = removeLayersAndPromoteChildren(nodes, requestedIds);
  const remainingIds = new Set(remaining.map((node) => node.id));
  return remaining.map((node) => {
    if (!node.clipMaskBaseId || remainingIds.has(node.clipMaskBaseId)) return node;
    const { clipMaskBaseId: _clipMaskBaseId, ...unmasked } = node;
    return unmasked as DesignNode;
  });
}

/**
 * Replace exactly one Page or Component document. The address is validated as a
 * complete project/owner/document tuple before the updater is invoked.
 *
 * Returning null rejects stale or foreign addresses (or an updater rejection);
 * returning the input document preserves the original Project reference.
 */
export function updateDocumentByAddress(
  project: FolioProject,
  address: DocumentAddress,
  updater: (document: FolioDocument) => FolioDocument | null,
): FolioProject | null {
  if (
    !address
    || typeof address.projectId !== 'string'
    || address.projectId.trim().length === 0
    || address.projectId !== project.metadata.id
    || typeof address.documentId !== 'string'
    || address.documentId.trim().length === 0
    || !address.owner
    || (address.owner.kind !== 'page' && address.owner.kind !== 'component')
    || typeof address.owner.id !== 'string'
    || address.owner.id.trim().length === 0
    || typeof updater !== 'function'
  ) {
    return null;
  }

  const currentDocument = resolveDocumentByAddress(project, address);
  if (!currentDocument) return null;

  const nextDocument = updater(currentDocument);
  if (!nextDocument || nextDocument.id !== currentDocument.id) return null;
  if (nextDocument === currentDocument) return project;

  if (address.owner.kind === 'page') {
    return {
      ...project,
      pages: project.pages.map((page) => page.id === address.owner.id
        ? { ...page, document: nextDocument }
        : page),
    };
  }

  return {
    ...project,
    components: project.components.map((component) => component.id === address.owner.id
      ? { ...component, document: nextDocument }
      : component),
  };
}

function existingSelectionInDocument(document: FolioDocument, ids: readonly string[]): string[] {
  const available = new Set(document.nodes.map((node) => node.id));
  return [...new Set(ids)].filter((id) => available.has(id));
}

/** Compatibility boundary for legacy Page-only actions. */
function resolveLegacyPageAddress(project: FolioProject): DocumentAddress | null {
  const page = project.pages.find((candidate) => candidate.id === project.activePageId) ?? project.pages[0];
  return page ? createPageDocumentAddress(project, page.id) : null;
}

function touchAddressedProject(project: FolioProject, address: DocumentAddress): FolioProject {
  const nextProject = touch(project);
  if (address.owner.kind !== 'component') return nextProject;

  const updatedAt = nextProject.metadata.updatedAt;
  return {
    ...nextProject,
    components: nextProject.components.map((component) => component.id === address.owner.id
      ? { ...component, updatedAt }
      : component),
  };
}

function commitAddressedDocumentUpdate(
  project: FolioProject,
  address: DocumentAddress,
  document: FolioDocument,
): FolioProject | null {
  const updated = updateDocumentByAddress(project, address, () => document);
  if (!updated || updated === project) return null;
  return touchAddressedProject(updated, address);
}

function cleanupDeletedReferencesForAddress(
  project: FolioProject,
  removedNodeIds: ReadonlySet<string>,
  address: DocumentAddress,
): FolioProject {
  // Cross-studio Logic/Animation/Code references are Page-scoped today.
  // A Component node ID must never be interpreted as a deleted Page node ID.
  return address.owner.kind === 'page'
    ? cleanupDeletedNodeReferences(project, removedNodeIds, address.owner.id).project
    : project;
}

function unbindTokenIdsFromNodes(nodes: DesignNode[], removeSet: ReadonlySet<string>): DesignNode[] {
  if (removeSet.size === 0) return nodes;
  let changed = false;
  const next = nodes.map((node) => {
    if (!node.tokenBindings) return node;
    let nodeChanged = false;
    const cleaned: NodeTokenBindings = {};
    for (const [key, tokenId] of Object.entries(node.tokenBindings) as Array<[keyof NodeTokenBindings, string | undefined]>) {
      if (!tokenId) continue;
      if (removeSet.has(tokenId)) {
        nodeChanged = true;
      } else {
        cleaned[key] = tokenId;
      }
    }
    if (!nodeChanged) return node;
    changed = true;
    const nextNode = { ...node };
    if (Object.keys(cleaned).length > 0) {
      nextNode.tokenBindings = cleaned;
    } else {
      delete nextNode.tokenBindings;
    }
    return nextNode;
  });
  return changed ? next : nodes;
}

function existingSelection(project: FolioProject, ids: string[]): string[] {
  const available = new Set(getActiveDocument(project).nodes.map((node) => node.id));
  return [...new Set(ids)].filter((id) => available.has(id));
}

export function normalizePositiveDimension(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function updateAddressedDocumentRigs(
  project: FolioProject,
  address: DocumentAddress,
  updater: (currentRigs: RigDefinition[]) => RigDefinition[] | null,
): FolioProject | null {
  if (address.owner.kind === 'page') {
    const pageIndex = project.pages.findIndex(
      (page) => page.id === address.owner.id && page.document.id === address.documentId,
    );
    if (pageIndex < 0) return null;
    const targetPage = project.pages[pageIndex];
    const nextRigs = updater(targetPage.document.rigs ?? []);
    if (nextRigs === null) return null;
    const nextDocument: FolioDocument = { ...targetPage.document };
    if (nextRigs.length > 0) {
      nextDocument.rigs = nextRigs;
    } else {
      delete nextDocument.rigs;
    }
    const nextPages = project.pages.map((page, index) =>
      index === pageIndex ? { ...page, document: nextDocument } : page,
    );
    return { ...project, pages: nextPages };
  }

  const componentIndex = project.components.findIndex(
    (component) => component.id === address.owner.id && component.document.id === address.documentId,
  );
  if (componentIndex < 0) return null;
  const targetComponent = project.components[componentIndex];
  const nextRigs = updater(targetComponent.document.rigs ?? []);
  if (nextRigs === null) return null;
  const nextDocument: FolioDocument = { ...targetComponent.document };
  if (nextRigs.length > 0) {
    nextDocument.rigs = nextRigs;
  } else {
    delete nextDocument.rigs;
  }
  const updatedAt = new Date().toISOString();
  const nextComponents = project.components.map((component, index) =>
    index === componentIndex
      ? { ...component, document: nextDocument, updatedAt }
      : component,
  );
  return { ...project, components: nextComponents };
}


function removePrototypeScopeStates(
  scope: PrototypeScopeAST,
  removedStateIds: ReadonlySet<string>,
  removedRootId: string,
): PrototypeScopeAST | null {
  const stateIds = Object.keys(scope.states);
  if (removedStateIds.size === 0 || removedStateIds.size >= stateIds.length ||
      !Object.hasOwn(scope.states, removedRootId) || !removedStateIds.has(removedRootId)) return null;

  const replacementParentId = scope.states[removedRootId].parentStateId ?? null;
  const nextStates: PrototypeScopeAST['states'] = {};
  for (const [stateId, state] of Object.entries(scope.states)) {
    if (removedStateIds.has(stateId)) continue;
    const parentStateId = typeof state.parentStateId === 'string' && removedStateIds.has(state.parentStateId)
      ? replacementParentId
      : state.parentStateId ?? null;
    nextStates[stateId] = parentStateId === state.parentStateId
      ? state
      : { ...state, parentStateId };
  }

  const remainingIds = Object.keys(nextStates).sort((left, right) => left.localeCompare(right));
  const initialStateId = removedStateIds.has(scope.initialStateId)
    ? remainingIds.find((stateId) => nextStates[stateId].parentStateId === null) ?? remainingIds[0]
    : scope.initialStateId;
  if (!initialStateId) return null;

  for (const [stateId, state] of Object.entries(nextStates)) {
    const layer = stateId === initialStateId ? 'base' : 'modifier';
    const parentStateId = stateId === initialStateId ? null : state.parentStateId ?? null;
    if (state.layer !== layer || state.parentStateId !== parentStateId) {
      nextStates[stateId] = { ...state, layer, parentStateId };
    }
  }

  const transitions = Object.fromEntries(Object.entries(scope.transitions).filter(([, edge]) =>
    !removedStateIds.has(edge.sourceStateId) &&
    !(edge.targetStateId && removedStateIds.has(edge.targetStateId)) &&
    !(edge.action.type === 'setState' && removedStateIds.has(edge.action.targetStateId)) &&
    !(edge.action.type === 'toggleState' &&
      (removedStateIds.has(edge.action.stateAId) || removedStateIds.has(edge.action.stateBId))),
  ));
  const animationBindings = Object.fromEntries(
    Object.entries(scope.animationBindings ?? {}).filter(([, binding]) =>
      !binding.stateId || !removedStateIds.has(binding.stateId),
    ),
  );
  const activeTargetBindings = (scope.activeTargetBindings ?? [])
    .filter((binding) => !removedStateIds.has(binding.targetStateId));
  let parentInheritance = scope.parentInheritance;
  if (parentInheritance?.stateMap) {
    // Parent keys belong to the owning scope and may coincidentally share an
    // ID with a removed child state; only local child IDs are removed here.
    const stateMap = Object.fromEntries(Object.entries(parentInheritance.stateMap)
      .filter(([, childStateId]) => !removedStateIds.has(childStateId)));
    parentInheritance = { ...parentInheritance, stateMap };
  }

  const next: PrototypeScopeAST = {
    ...scope,
    schemaVersion: 2,
    states: nextStates,
    transitions,
    initialStateId,
    animationBindings,
    ...(parentInheritance ? { parentInheritance } : {}),
  };
  if (activeTargetBindings.length > 0) next.activeTargetBindings = activeTargetBindings;
  else delete next.activeTargetBindings;
  return next;
}

function applyPrototypeScopeMutation(
  current: PrototypeScopeAST | undefined,
  scopeId: string,
  scopeKind: PrototypeScopeKind,
  mutation: PrototypeScopeMutation,
): PrototypeScopeAST | null {
  if (!current) {
    if (mutation.type !== 'state.create' || mutation.state.layer !== 'base' ||
        (mutation.state.parentStateId !== undefined && mutation.state.parentStateId !== null)) return null;
    const initialState = { ...mutation.state, parentStateId: null };
    return { schemaVersion: 2, scopeId, scopeKind, initialStateId: initialState.id,
      states: { [initialState.id]: initialState }, transitions: {} };
  }
  if (current.scopeId !== scopeId || current.scopeKind !== scopeKind) return null;
  current = normalizePrototypeScopeV1ToV2(current);

  if (mutation.type === 'state.reparent') {
    if (!canReparentPrototypeState(current, mutation.stateId, mutation.parentStateId)) return null;
    const state = current.states[mutation.stateId];
    if ((state.parentStateId ?? null) === mutation.parentStateId) return current;
    return {
      ...current,
      states: {
        ...current.states,
        [mutation.stateId]: { ...state, parentStateId: mutation.parentStateId },
      },
    };
  }
  if (mutation.type === 'state.delete-branch') {
    const subtreeIds = getPrototypeStateSubtreeIds(current, mutation.stateId);
    return removePrototypeScopeStates(current, new Set(subtreeIds), mutation.stateId);
  }
  if (mutation.type === 'scope.follow-active-target.set') {
    const next = { ...current };
    if (mutation.config) next.followActiveTarget = mutation.config;
    else delete next.followActiveTarget;
    return next;
  }
  if (mutation.type === 'scope.active-target-bindings.set') {
    if (mutation.bindings && mutation.bindings.some((binding) => !current.states[binding.targetStateId])) return null;
    const next = { ...current };
    if (mutation.bindings && mutation.bindings.length > 0) next.activeTargetBindings = mutation.bindings;
    else delete next.activeTargetBindings;
    return next;
  }
  if (mutation.type === 'scope.mouse-tracking.set') {
    const next = { ...current };
    if (mutation.config) next.mouseTracking = mutation.config;
    else delete next.mouseTracking;
    return next;
  }
  if (mutation.type === 'scope.parent-inheritance.set') {
    if (mutation.config && Object.values(mutation.config.stateMap ?? {}).some((stateId) => !current.states[stateId])) return null;
    const next = { ...current };
    if (mutation.config) next.parentInheritance = mutation.config;
    else delete next.parentInheritance;
    return next;
  }
  if (mutation.type === 'scope.animation-binding.upsert') {
    if (mutation.binding.stateId && !current.states[mutation.binding.stateId]) return null;
    return {
      ...current,
      animationBindings: { ...(current.animationBindings ?? {}), [mutation.binding.id]: mutation.binding },
    };
  }
  if (mutation.type === 'scope.animation-binding.delete') {
    if (!current.animationBindings?.[mutation.bindingId]) return current;
    const animationBindings = { ...current.animationBindings };
    delete animationBindings[mutation.bindingId];
    return { ...current, animationBindings };
  }
  if (mutation.type === 'state.create') {
    const parentStateId = mutation.state.parentStateId ?? null;
    if (current.states[mutation.state.id] || Object.keys(current.states).length >= 128 ||
        mutation.state.layer === 'base' ||
        (parentStateId !== null && !Object.hasOwn(current.states, parentStateId))) return null;
    return {
      ...current,
      states: {
        ...current.states,
        [mutation.state.id]: { ...mutation.state, parentStateId },
      },
    };
  }

  if (mutation.type === 'transition.create') {
    const edge = mutation.edge;
    if (current.transitions[edge.id] || !current.states[edge.sourceStateId] ||
        (edge.targetStateId !== undefined && !current.states[edge.targetStateId])) return null;
    return { ...current, transitions: { ...current.transitions, [edge.id]: edge } };
  }

  if ('transitionId' in mutation) {
    const id = mutation.transitionId;
    const edge = current.transitions[id];
    if (!edge) return null;
    const transitions = { ...current.transitions };
    switch (mutation.type) {
      case 'transition.update': {
        const patch = mutation.patch;
        if ((patch.sourceStateId && !current.states[patch.sourceStateId]) ||
            (patch.targetStateId && !current.states[patch.targetStateId])) return null;
        transitions[id] = { ...edge, ...patch, customLogicPatch: edge.customLogicPatch };
        break;
      }
      case 'transition.delete':
        delete transitions[id];
        break;
      case 'transition.custom-logic.attach':
      case 'transition.custom-logic.update':
        if (Boolean(edge.customLogicPatch) === (mutation.type === 'transition.custom-logic.attach')) return null;
        transitions[id] = { ...edge, customLogicPatch: mutation.customLogicPatch };
        break;
      case 'transition.custom-logic.detach': {
        if (!edge.customLogicPatch) return null;
        const { customLogicPatch: _fragment, ...withoutFragment } = edge;
        transitions[id] = withoutFragment;
        break;
      }
    }
    return { ...current, transitions };
  }

  const existing = current.states[mutation.stateId];
  if (!existing) return null;
  switch (mutation.type) {
    case 'state.rename':
      return { ...current, states: { ...current.states, [mutation.stateId]: { ...existing, name: mutation.name } } };
    case 'state.active-target.set': {
      const states = { ...current.states };
      if (mutation.nodeId === null) {
        const { activeTargetNodeId: _activeTargetNodeId, ...withoutTarget } = existing;
        states[mutation.stateId] = withoutTarget;
      } else {
        states[mutation.stateId] = { ...existing, activeTargetNodeId: mutation.nodeId };
      }
      return { ...current, states };
    }
    case 'state.delete':
      return removePrototypeScopeStates(current, new Set([mutation.stateId]), mutation.stateId);
    case 'initial.set': {
      if (current.initialStateId === mutation.stateId) return current;
      const oldInitial = current.states[current.initialStateId];
      const states = { ...current.states };
      if (oldInitial) states[oldInitial.id] = { ...oldInitial, layer: 'modifier' };
      states[mutation.stateId] = { ...existing, layer: 'base', parentStateId: null };
      return { ...current, initialStateId: mutation.stateId, states };
    }
    case 'override.upsert':
      return { ...current, states: { ...current.states, [mutation.stateId]: { ...existing,
        propertyOverrides: { ...existing.propertyOverrides,
          [mutation.nodeId]: { ...(existing.propertyOverrides[mutation.nodeId] ?? {}), ...mutation.properties } } } } };
    case 'override.reset': {
      if (!Object.hasOwn(existing.propertyOverrides, mutation.nodeId)) return current;
      const propertyOverrides = { ...existing.propertyOverrides };
      delete propertyOverrides[mutation.nodeId];
      return { ...current, states: { ...current.states, [mutation.stateId]: { ...existing, propertyOverrides } } };
    }
    case 'graph.position':
      return { ...current, states: { ...current.states,
        [mutation.stateId]: { ...existing, graphPosition: mutation.position } } };
  }
}

function updatePrototypeScopeOwner(
  project: FolioProject, scopeId: string, scopeKind: PrototypeScopeKind, ownerId: string, mutation: PrototypeScopeMutation,
): FolioProject | null {
  if (scopeId !== `${scopeKind}:${ownerId}`) return null;
  if (scopeKind === 'page') {
    const index = project.pages.findIndex((page) => page.id === ownerId);
    if (index < 0) return null;
    const page = project.pages[index];
    const scope = applyPrototypeScopeMutation(page.prototypeScope, scopeId, scopeKind, mutation);
    if (!scope) return null;
    return { ...project, pages: project.pages.map((item, i) => i === index ? { ...item, prototypeScope: scope } : item) };
  }
  const index = project.components.findIndex((component) => component.id === ownerId);
  if (index < 0) return null;
  const component = project.components[index];
  const scope = applyPrototypeScopeMutation(component.prototypeScope, scopeId, scopeKind, mutation);
  if (!scope) return null;
  return { ...project, components: project.components.map((item, i) =>
    i === index ? { ...item, prototypeScope: scope, updatedAt: new Date().toISOString() } : item) };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  const hasExplicitTargetAddress = Object.prototype.hasOwnProperty.call(action, 'targetAddress');
  const needsDocumentAddress = hasExplicitTargetAddress || DOCUMENT_MUTATION_ACTION_TYPES.has(action.type);
  const targetAddress = hasExplicitTargetAddress
    ? (action as { targetAddress?: DocumentAddress }).targetAddress ?? null
    : needsDocumentAddress
      ? resolveLegacyPageAddress(state.project)
      : null;
  const addressedDocument = targetAddress
    ? resolveDocumentByAddress(state.project, targetAddress)
    : null;

  // Invalid explicit targets are rejected; they never fall back to the active Page.
  // Legacy Page-only mutations resolve once to a concrete Page address at this boundary.
  if (hasExplicitTargetAddress && !addressedDocument) return state;
  const document = addressedDocument ?? getActiveDocument(state.project);

  switch (action.type) {
    case 'select-node': {
      const ids = action.nodeId ? existingSelection(state.project, [action.nodeId]) : [];
      return { ...state, selectedNodeId: ids[0] ?? null, selectedNodeIds: ids };
    }

    case 'select-nodes': {
      const ids = existingSelection(state.project, action.nodeIds);
      const nextSelectedNodeId = ids.length === 1 ? ids[0] : null;
      if (
        nextSelectedNodeId === state.selectedNodeId &&
        ids.length === state.selectedNodeIds.length &&
        ids.every((id, index) => id === state.selectedNodeIds[index])
      ) {
        return state;
      }
      return {
        ...state,
        selectedNodeId: nextSelectedNodeId,
        selectedNodeIds: ids,
      };
    }

    case 'add-node':
      return editorReducer(state, { type: 'add-nodes', nodes: [action.node], ...(action.targetAddress !== undefined ? { targetAddress: action.targetAddress } : {}) });

    case 'add-nodes': {
      if (action.nodes.length === 0) return state;
      const nextDocument = {
        ...document,
        nodes: [...document.nodes, ...action.nodes],
      };
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, nextDocument) : null;
      if (!next) return state;
      const addedIdSet = new Set(action.nodes.map((node) => node.id));
      const rootIds = action.nodes
        .filter((node) => !node.parentId || !addedIdSet.has(node.parentId))
        .map((node) => node.id);
      const ids = existingSelectionInDocument(nextDocument, rootIds.length > 0 ? rootIds : action.nodes.map((node) => node.id));
      return withSnapshot(state, next, ids.length === 1 ? ids[0] : null, ids);
    }

    case 'replace-node-with-nodes': {
      const targetIndex = document.nodes.findIndex((node) => node.id === action.nodeId);
      if (targetIndex === -1) return state;
      const insertedIds = new Set(action.nodes.map((node) => node.id));
      const targetRemoved = !insertedIds.has(action.nodeId);

      let nodes: DesignNode[];
      if (targetRemoved) {
        const cleaned = removeNodesFromLayers(document.nodes, [action.nodeId]);
        const targetParentId = document.nodes[targetIndex].parentId;
        const sanitizedInserted = action.nodes.map((node) => {
          let nextNode = node;
          if (nextNode.parentId === action.nodeId) {
            if (targetParentId) {
              nextNode = { ...nextNode, parentId: targetParentId };
            } else {
              const { parentId: _parentId, ...promoted } = nextNode;
              nextNode = promoted as DesignNode;
            }
          }
          if (nextNode.clipMaskBaseId === action.nodeId) {
            const { clipMaskBaseId: _clipMaskBaseId, ...unmasked } = nextNode;
            nextNode = unmasked as DesignNode;
          }
          return nextNode;
        });
        nodes = [
          ...cleaned.slice(0, targetIndex),
          ...sanitizedInserted,
          ...cleaned.slice(targetIndex),
        ];
      } else {
        nodes = document.nodes.flatMap((node) => (node.id === action.nodeId ? action.nodes : [node]));
      }

      const cleanedDocument = cleanupDocumentDanglingRigBindings({ ...document, nodes }).document;
      if (!targetAddress) return state;
      const updatedProject = updateDocumentByAddress(state.project, targetAddress, () => cleanedDocument);
      if (!updatedProject) return state;
      const cleanedProject = targetRemoved
        ? cleanupDeletedReferencesForAddress(updatedProject, new Set([action.nodeId]), targetAddress)
        : updatedProject;
      const next = touchAddressedProject(cleanedProject, targetAddress);
      const ids = existingSelectionInDocument(cleanedDocument, action.nodes.map((node) => node.id));
      return withSnapshot(state, next, ids.length === 1 ? ids[0] : null, ids);
    }

    case 'replace-nodes': {
      const removeSet = new Set(action.removeIds);
      if (removeSet.size === 0 && action.insertNodes.length === 0) return state;
      let insertIndex = -1;
      document.nodes.forEach((node, idx) => {
        if (removeSet.has(node.id)) insertIndex = idx;
      });
      if (removeSet.size > 0 && insertIndex === -1 && action.insertNodes.length === 0) return state;

      // Remove targeted nodes (preserving children & cleaning broken clip masks for
      // IDs that are not re-inserted), then insert replacement nodes at the exact
      // z-index slot and clean up dangling cross-studio references in ONE atomic undo step.
      const insertIdSet = new Set(action.insertNodes.map((node) => node.id));
      const trulyRemovedIds = new Set([...removeSet].filter((id) => !insertIdSet.has(id)));
      const survivingBeforeSlot: DesignNode[] = [];
      const survivingAfterSlot: DesignNode[] = [];
      const cleaned = removeNodesFromLayers(document.nodes, trulyRemovedIds).filter(
        (node) => !removeSet.has(node.id),
      );
      const originalIndexById = new Map(document.nodes.map((n, idx) => [n.id, idx]));
      for (const node of cleaned) {
        const origIdx = originalIndexById.get(node.id) ?? 0;
        if (insertIndex === -1 || origIdx <= insertIndex) survivingBeforeSlot.push(node);
        else survivingAfterSlot.push(node);
      }
      const nodes = [...survivingBeforeSlot, ...action.insertNodes, ...survivingAfterSlot];
      const finalIds = new Set(nodes.map((node) => node.id));
      const actuallyRemovedIds = new Set(
        document.nodes.filter((node) => !finalIds.has(node.id)).map((node) => node.id),
      );
      const cleanedDocument = cleanupDocumentDanglingRigBindings({ ...document, nodes }).document;
      if (!targetAddress) return state;
      const updatedProject = updateDocumentByAddress(state.project, targetAddress, () => cleanedDocument);
      if (!updatedProject) return state;
      const cleanedProject = actuallyRemovedIds.size > 0
        ? cleanupDeletedReferencesForAddress(updatedProject, actuallyRemovedIds, targetAddress)
        : updatedProject;
      const next = touchAddressedProject(cleanedProject, targetAddress);
      const ids = existingSelectionInDocument(
        cleanedDocument,
        action.selectIds ?? action.insertNodes.map((node) => node.id),
      );
      if (action.coalesceKey) {
        const past = pushDeltaToPast(state, next, action.coalesceKey);
        const nextHistoryGroup =
          past.length > 0 && past[past.length - 1].coalesceKey === action.coalesceKey
            ? action.coalesceKey
            : null;
        return {
          ...state,
          project: next,
          selectedNodeId: ids.length === 1 ? ids[0] : null,
          selectedNodeIds: ids,
          past,
          future: [],
          historyGroup: nextHistoryGroup,
        };
      }
      return withSnapshot(state, next, ids.length === 1 ? ids[0] : null, ids);
    }

    case 'edit-node': {
      const exists = document.nodes.some((node) => node.id === action.node.id);
      if (!exists) return state;
      const nextDocument = {
        ...document,
        nodes: document.nodes.map((node) => (node.id === action.node.id ? action.node : node)),
      };
      const cleanedDocument = cleanupDocumentDanglingRigBindings(nextDocument).document;
      if (!targetAddress) return state;
      const nextProject = commitAddressedDocumentUpdate(state.project, targetAddress, cleanedDocument);
      if (!nextProject) return state;
      const past = pushDeltaToPast(state, nextProject, action.coalesceKey);
      const nextHistoryGroup =
        action.coalesceKey && past.length > 0 && past[past.length - 1].coalesceKey === action.coalesceKey
          ? action.coalesceKey
          : null;
      return {
        ...state,
        project: nextProject,
        past,
        future: [],
        historyGroup: nextHistoryGroup,
      };
    }

    case 'commit-edit':
      return state.historyGroup ? { ...state, historyGroup: null } : state;

    case 'set-nodes-properties': {
      const ids = new Set(action.nodeIds);
      if (ids.size === 0) return state;
      const nodes = document.nodes.map((node) => {
        if (!ids.has(node.id)) return node;
        const next = { ...node, ...action.properties };
        return next.visible === node.visible
          && next.locked === node.locked
          && next.layerColor === node.layerColor
          && next.overlay === node.overlay
          ? node
          : next;
      });
      if (nodes.every((node, index) => node === document.nodes[index])) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'rename-nodes': {
      const updates = new Map(action.updates.map((item) => [item.nodeId, item.name]));
      if (updates.size === 0) return state;
      let changed = false;
      const nodes = document.nodes.map((node) => {
        const name = updates.get(node.id);
        if (name === undefined || name === node.name) return node;
        changed = true;
        return { ...node, name };
      });
      if (!changed) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'replace-node': {
      const existing = document.nodes.find((node) => node.id === action.node.id);
      if (!existing || !classifyNodeChange(existing, action.node).hasAnyChange) return state;
      const nextDocument = {
        ...document,
        nodes: document.nodes.map((node) => (node.id === action.node.id ? action.node : node)),
      };
      const cleanedDocument = cleanupDocumentDanglingRigBindings(nextDocument).document;
      if (!targetAddress) return state;
      const nextProject = commitAddressedDocumentUpdate(state.project, targetAddress, cleanedDocument);
      if (!nextProject) return state;
      if (action.coalesceKey) {
        const nextPast = pushDeltaToPast(state, nextProject, action.coalesceKey);
        return {
          ...state,
          project: nextProject,
          past: nextPast,
          future: [],
          historyGroup:
            nextPast[nextPast.length - 1]?.coalesceKey === action.coalesceKey
              ? action.coalesceKey
              : null,
        };
      }
      return withSnapshot(state, nextProject);
    }

    case 'transform-nodes': {
      const updates = new Map(action.nodes.map((node) => [node.id, node] as const));
      let changed = false;
      const nodes = document.nodes.map((node) => {
        const replacement = updates.get(node.id);
        if (!replacement) return node;
        if (!classifyNodeChange(node, replacement).hasAnyChange) return node;
        changed = true;
        return replacement;
      });
      if (!changed) return state;
      const cleanedDocument = cleanupDocumentDanglingRigBindings({ ...document, nodes }).document;
      if (!targetAddress) return state;
      const nextProject = commitAddressedDocumentUpdate(state.project, targetAddress, cleanedDocument);
      if (!nextProject) return state;
      if (action.coalesceKey) {
        const nextPast = pushDeltaToPast(state, nextProject, action.coalesceKey);
        return {
          ...state,
          project: nextProject,
          past: nextPast,
          future: [],
          historyGroup:
            nextPast[nextPast.length - 1]?.coalesceKey === action.coalesceKey
              ? action.coalesceKey
              : null,
        };
      }
      return withSnapshot(state, nextProject);
    }

    case 'move-layer': {
      const nodes = moveLayer(document.nodes, action.nodeId, action.targetId, action.position);
      if (nodes === document.nodes) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'move-layers': {
      const nodes = moveLayers(document.nodes, action.nodeIds, action.targetId, action.position);
      if (nodes === document.nodes) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'group-layers': {
      const nodes = groupLayers(document.nodes, action.nodeIds);
      if (nodes === document.nodes) return state;
      const group = nodes.find((node) => node.type === 'group' && !document.nodes.some((old) => old.id === node.id));
      if (!targetAddress) return state;
      const next = commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes });
      if (!next) return state;
      const selectedIds = group ? [group.id] : [];
      return withSnapshot(state, next, selectedIds.length === 1 ? selectedIds[0] : null, selectedIds);
    }

    case 'ungroup-layers': {
      const nodes = ungroupLayers(document.nodes, action.nodeIds);
      if (nodes === document.nodes) return state;
      const nextById = new Map(nodes.map((node) => [node.id, node]));
      const removedGroupIds = new Set(
        document.nodes.filter((node) => !nextById.has(node.id)).map((node) => node.id),
      );
      const promotedIds = document.nodes
        .filter((node) => {
          const nextNode = nextById.get(node.id);
          return nextNode && nextNode.parentId !== node.parentId;
        })
        .map((node) => node.id);
      if (!targetAddress) return state;
      const updatedProject = updateDocumentByAddress(state.project, targetAddress, () => ({ ...document, nodes }));
      if (!updatedProject) return state;
      const cleanedProject = removedGroupIds.size > 0
        ? cleanupDeletedReferencesForAddress(updatedProject, removedGroupIds, targetAddress)
        : updatedProject;
      const next = touchAddressedProject(cleanedProject, targetAddress);
      return withSnapshot(state, next, promotedIds.length === 1 ? promotedIds[0] : null, promotedIds);
    }

    case 'mask-layer': {
      const nodes = createClippingMask(document.nodes, action.nodeId);
      if (nodes === document.nodes) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'unmask-layer': {
      const nodes = removeClippingMask(document.nodes, action.nodeId);
      if (nodes === document.nodes) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'set-nodes-canvas-state': {
      const ids = new Set(action.nodeIds);
      if (ids.size === 0) return state;
      let changed = false;
      const nodes = document.nodes.map((node) => {
        if (!ids.has(node.id) || (node.onCanvas !== false) === action.onCanvas) return node;
        changed = true;
        return { ...node, onCanvas: action.onCanvas };
      });
      if (!changed) return state;
      const next = targetAddress ? commitAddressedDocumentUpdate(state.project, targetAddress, { ...document, nodes }) : null;
      return next ? withSnapshot(state, next) : state;
    }

    case 'delete-nodes': {
      const ids = new Set(action.nodeIds);
      const nodes = removeNodesFromLayers(document.nodes, ids);
      if (nodes.length === document.nodes.length) return state;
      const remainingIds = new Set(nodes.map((node) => node.id));
      const actuallyRemovedIds = new Set(
        document.nodes.filter((node) => !remainingIds.has(node.id)).map((node) => node.id),
      );
      if (!targetAddress) return state;
      const updatedProject = updateDocumentByAddress(state.project, targetAddress, () => ({ ...document, nodes }));
      if (!updatedProject) return state;
      const cleanedProject = cleanupDeletedReferencesForAddress(updatedProject, actuallyRemovedIds, targetAddress);
      const next = touchAddressedProject(cleanedProject, targetAddress);
      const selected = state.selectedNodeIds.filter((id) => remainingIds.has(id));
      return withSnapshot(state, next, selected.length === 1 ? selected[0] : null, selected);
    }

    case 'delete-node': {
      const nodes = removeNodesFromLayers(document.nodes, [action.nodeId]);
      if (nodes.length === document.nodes.length) return state;
      const remainingIds = new Set(nodes.map((node) => node.id));
      const actuallyRemovedIds = new Set(
        document.nodes.filter((node) => !remainingIds.has(node.id)).map((node) => node.id),
      );
      if (!targetAddress) return state;
      const updatedProject = updateDocumentByAddress(state.project, targetAddress, () => ({ ...document, nodes }));
      if (!updatedProject) return state;
      const cleanedProject = cleanupDeletedReferencesForAddress(updatedProject, actuallyRemovedIds, targetAddress);
      const next = touchAddressedProject(cleanedProject, targetAddress);
      const selected = state.selectedNodeIds.filter((id) => remainingIds.has(id));
      return withSnapshot(state, next, selected.length === 1 ? selected[0] : null, selected);
    }

    case 'rename-project': {
      const name = action.name.trim() || 'Untitled project';
      if (name === state.project.metadata.name) return state;
      const next = touch({
        ...state.project,
        metadata: { ...state.project.metadata, name },
      });
      return withSnapshot(state, next);
    }

    case 'add-page': {
      if (state.project.pages.some((page) => page.id === action.page.id || page.route === action.page.route)) return state;
      const nextActiveAppId = action.page.applicationId ?? state.project.activeApplicationId;
      const next = touch({
        ...state.project,
        ...(nextActiveAppId !== undefined ? { activeApplicationId: nextActiveAppId } : {}),
        activePageId: action.page.id,
        pages: [...state.project.pages, action.page],
      });
      return withSnapshot(state, next, null, []);
    }

    case 'set-active-page': {
      const targetPage = state.project.pages.find((page) => page.id === action.pageId);
      if (!targetPage) return state;
      const targetAppId = state.project.applications ? getPageApplicationId(state.project, targetPage) : state.project.activeApplicationId;
      if (state.project.activePageId === action.pageId && state.project.activeApplicationId === targetAppId) return state;
      const next = touch({
        ...state.project,
        activePageId: action.pageId,
        ...(targetAppId !== undefined ? { activeApplicationId: targetAppId } : {}),
      });
      return withSnapshot(state, next, null, []);
    }

    case 'create-app': {
      const existingApps = [...getProjectApplications(state.project)];
      if (
        existingApps.some((app) => app.id === action.application.id || app.slug === action.application.slug) ||
        state.project.pages.some((page) => page.id === action.homePage.id || page.route === action.homePage.route)
      ) {
        return state;
      }
      const defaultAppId = existingApps[0].id;
      const normalizedExistingPages = state.project.pages.map((page) =>
        page.applicationId ? page : { ...page, applicationId: defaultAppId },
      );
      const homePage: FolioPage = {
        ...action.homePage,
        applicationId: action.application.id,
      };
      const next = touch({
        ...state.project,
        applications: [...existingApps, action.application],
        activeApplicationId: action.application.id,
        activePageId: homePage.id,
        pages: [...normalizedExistingPages, homePage],
      });
      return withSnapshot(state, next, null, []);
    }

    case 'set-active-app': {
      const apps = getProjectApplications(state.project);
      if (!apps.some((app) => app.id === action.applicationId)) return state;
      const appPages = state.project.pages.filter(
        (page) => getPageApplicationId(state.project, page) === action.applicationId,
      );
      const nextActivePageId = appPages.some((page) => page.id === state.project.activePageId)
        ? state.project.activePageId
        : (appPages[0]?.id ?? state.project.activePageId);
      if (state.project.activeApplicationId === action.applicationId && state.project.activePageId === nextActivePageId) {
        return state;
      }
      const next = touch({
        ...state.project,
        applications: [...apps],
        activeApplicationId: action.applicationId,
        activePageId: nextActivePageId,
      });
      return withSnapshot(state, next, null, []);
    }

    case 'rename-app': {
      const trimmed = action.name.trim();
      if (!trimmed) return state;
      const apps = getProjectApplications(state.project);
      const target = apps.find((app) => app.id === action.applicationId);
      if (!target || target.name === trimmed) return state;
      const nextApps = apps.map((app) => (app.id === action.applicationId ? { ...app, name: trimmed } : app));
      const next = touch({
        ...state.project,
        applications: nextApps,
        activeApplicationId: state.project.activeApplicationId ?? apps[0].id,
      });
      return withSnapshot(state, next);
    }

    case 'set-document-background': {
      if (document.background === action.background || !targetAddress) return state;
      const next = commitAddressedDocumentUpdate(state.project, targetAddress, {
        ...document,
        background: action.background,
      });
      return next ? withSnapshot(state, next) : state;
    }

    case 'set-document-size': {
      const currentDoc = document;
      if (!targetAddress) return state;
      const nextWidth = Math.max(64, Math.min(8192, Math.round(action.width)));
      const nextHeight = Math.max(64, Math.min(8192, Math.round(action.height)));
      if (!Number.isFinite(nextWidth) || !Number.isFinite(nextHeight)) return state;
      const nextHeightMode = action.heightMode !== undefined ? action.heightMode : currentDoc.heightMode;
      const nextMinHeight =
        action.minHeight !== undefined
          ? Math.max(64, Math.min(8192, Math.round(action.minHeight)))
          : currentDoc.minHeight;
      if (nextMinHeight !== undefined && !Number.isFinite(nextMinHeight)) return state;
      if (
        currentDoc.width === nextWidth &&
        currentDoc.height === nextHeight &&
        currentDoc.heightMode === nextHeightMode &&
        currentDoc.minHeight === nextMinHeight
      ) {
        return state;
      }
      const nextDoc: FolioDocument = {
        ...currentDoc,
        width: nextWidth,
        height: nextHeight,
      };
      if (nextHeightMode !== undefined) {
        nextDoc.heightMode = nextHeightMode;
      }
      if (nextMinHeight !== undefined) {
        nextDoc.minHeight = nextMinHeight;
      }
      const next = commitAddressedDocumentUpdate(state.project, targetAddress, nextDoc);
      if (!next) return state;
      if (action.coalesceKey) {
        return {
          ...state,
          project: next,
          past: pushDeltaToPast(state, next, action.coalesceKey),
          future: [],
          historyGroup: action.coalesceKey,
        };
      }
      return withSnapshot(state, next);
    }

    case 'add-component': {
      if (state.project.components.some((component) => component.id === action.component.id)) return state;
      return withSnapshot(state, touch({
        ...state.project,
        components: [...state.project.components, action.component],
      }));
    }

    case 'sync-component-document': {
      const currentComponent = state.project.components.find((component) => component.id === action.componentId);
      if (!currentComponent || currentComponent.document !== action.expectedMasterDocument ||
          currentComponent.updatedAt !== action.expectedUpdatedAt) return state;
      const nextNodeIds = new Set(action.document.nodes.map((node) => node.id));
      const removedMasterNodeIds = new Set<string>();
      for (const prevNode of currentComponent.document.nodes) {
        if (!nextNodeIds.has(prevNode.id)) {
          removedMasterNodeIds.add(prevNode.id);
        }
      }
      const cleanedResult = cleanupDocumentDanglingRigBindings(
        action.document,
        nextNodeIds,
        action.updatedAt,
      );
      let cleanedDocument = cleanedResult.document;
      if (cleanedResult.removedBindingCount > 0 && cleanedDocument.rigs && currentComponent.document.rigs) {
        const prevRigById = new Map(currentComponent.document.rigs.map((rig) => [rig.id, rig]));
        let stabilized = false;
        const stabilizedRigs = cleanedDocument.rigs.map((rig) => {
          if (rig.updatedAt !== action.updatedAt) return rig;
          const prevRig = prevRigById.get(rig.id);
          if (!prevRig) return rig;
          const candidate = { ...rig, updatedAt: prevRig.updatedAt };
          if (JSON.stringify(candidate) === JSON.stringify(prevRig)) {
            stabilized = true;
            return prevRig;
          }
          return rig;
        });
        if (stabilized) {
          cleanedDocument = { ...cleanedDocument, rigs: stabilizedRigs };
        }
      }
      const docsEqual = areDocumentsStructurallyEqual(currentComponent.document, cleanedDocument);
      const baseNextAnimations = action.animations !== undefined
        ? (action.animations.length > 0 ? action.animations : undefined)
        : currentComponent.animations;
      const cleanedBoneAnimations = cleanupBoneTracksForDocumentRigs(
        baseNextAnimations,
        cleanedDocument.rigs,
        { now: action.updatedAt },
      );
      let nextAnimations = cleanedBoneAnimations ?? baseNextAnimations;
      if (cleanedBoneAnimations && currentComponent.animations) {
        const prevClipById = new Map(currentComponent.animations.map((clip) => [clip.id, clip]));
        let stabilizedClips = false;
        const nextStabilized = cleanedBoneAnimations.map((clip) => {
          if (clip.updatedAt !== action.updatedAt) return clip;
          const prevClip = prevClipById.get(clip.id);
          if (!prevClip) return clip;
          const candidate = { ...clip, updatedAt: prevClip.updatedAt };
          if (JSON.stringify(candidate) === JSON.stringify(prevClip)) {
            stabilizedClips = true;
            return prevClip;
          }
          return clip;
        });
        if (stabilizedClips) {
          nextAnimations = nextStabilized;
        }
      }
      const animationsEqual = JSON.stringify(currentComponent.animations ?? []) === JSON.stringify(nextAnimations ?? []);
      const baseNextStateMachines = action.stateMachines !== undefined
        ? (action.stateMachines.length > 0 ? action.stateMachines : undefined)
        : currentComponent.stateMachines;
      const normalizedStateMachines = normalizeStateMachinesForComponentMaster(baseNextStateMachines);
      const cleanedStateMachines = cleanupStateMachinesForClips(
        normalizedStateMachines,
        nextAnimations,
        action.updatedAt,
      );
      const nextStateMachines = stabilizeStateMachineTimestamps(
        cleanedStateMachines,
        currentComponent.stateMachines,
        action.updatedAt,
      );
      const stateMachinesEqual =
        JSON.stringify(currentComponent.stateMachines ?? []) === JSON.stringify(nextStateMachines ?? []);
      if (docsEqual && animationsEqual && stateMachinesEqual) return state;
      const prunedBase = pruneComponentContractForDocument(currentComponent, cleanedDocument);
      const cleanedPrototypeScope = prunedBase.prototypeScope && removedMasterNodeIds.size > 0
        ? cleanupPrototypeScopeNodeReferences(prunedBase.prototypeScope, removedMasterNodeIds)
        : prunedBase.prototypeScope;
      const prunedComponent: ComponentDefinition = {
        ...prunedBase,
        document: cleanedDocument,
        updatedAt: action.updatedAt,
        ...(cleanedPrototypeScope ? { prototypeScope: cleanedPrototypeScope } : {}),
      };
      if (!cleanedPrototypeScope) delete prunedComponent.prototypeScope;
      if (nextAnimations && nextAnimations.length > 0) {
        prunedComponent.animations = nextAnimations;
      } else {
        delete prunedComponent.animations;
      }
      if (nextStateMachines && nextStateMachines.length > 0) {
        prunedComponent.stateMachines = nextStateMachines;
      } else {
        delete prunedComponent.stateMachines;
      }
      const components = state.project.components.map((component) => {
        if (component.id === action.componentId) return prunedComponent;
        const nextDoc = pruneComponentInstanceContractsInDocument(component.document, prunedComponent);
        return nextDoc === component.document ? component : { ...component, document: nextDoc };
      });
      const pages = state.project.pages.map((page) => {
        const document = pruneComponentInstanceContractsInDocument(page.document, prunedComponent);
        return document === page.document ? page : { ...page, document };
      });
      let logicGraphs = state.project.logicGraphs;
      if (removedMasterNodeIds.size > 0 && logicGraphs && logicGraphs.length > 0) {
        let graphsChanged = false;
        const nextGraphs = logicGraphs.map((graph) => {
          if (graph.scope !== 'component' || graph.targetId !== action.componentId) return graph;
          let modified = false;
          const nextNodes = graph.nodes.map((logicNode) => {
            const targetRef = logicNode.data?.targetNodeId;
            if (typeof targetRef === 'string' && targetRef.length > 0 && removedMasterNodeIds.has(targetRef)) {
              modified = true;
              return { ...logicNode, data: { ...logicNode.data, targetNodeId: '' } };
            }
            return logicNode;
          });
          if (!modified) return graph;
          graphsChanged = true;
          return { ...graph, nodes: nextNodes, updatedAt: action.updatedAt };
        });
        if (graphsChanged) logicGraphs = nextGraphs;
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          pages,
          components,
          ...(logicGraphs !== state.project.logicGraphs ? { logicGraphs } : {}),
        }),
      );
    }

    case 'rename-component': {
      const name = action.name.trim();
      const target = state.project.components.find((component) => component.id === action.componentId);
      if (!target || target.document !== action.expectedMasterDocument ||
          target.updatedAt !== action.expectedUpdatedAt || !name || target.name === name) return state;
      const now = new Date().toISOString();
      const components = state.project.components.map((component) =>
        component.id === action.componentId ? { ...component, name, updatedAt: now, document: { ...component.document, name } } : component);
      return withSnapshot(state, touch({ ...state.project, components }));
    }

    case 'delete-component': {
      const target = state.project.components.find((component) => component.id === action.componentId);
      if (!target || target.document !== action.expectedMasterDocument ||
          target.updatedAt !== action.expectedUpdatedAt) return state;
      const removedInstanceIdsByPage = new Map<string, Set<string>>();
      for (const page of state.project.pages) {
        const pageRemovedIds = new Set<string>();
        for (const node of page.document.nodes) {
          if (node.type === 'component-instance' && node.componentId === action.componentId) {
            pageRemovedIds.add(node.id);
          }
        }
        if (pageRemovedIds.size > 0) {
          removedInstanceIdsByPage.set(page.id, pageRemovedIds);
        }
      }
      const removedInstanceIdsByComponent = new Map<string, Set<string>>();
      for (const component of state.project.components) {
        if (component.id === action.componentId) continue;
        const compRemovedIds = new Set<string>();
        for (const node of component.document.nodes) {
          if (node.type === 'component-instance' && node.componentId === action.componentId) {
            compRemovedIds.add(node.id);
          }
        }
        if (compRemovedIds.size > 0) {
          removedInstanceIdsByComponent.set(component.id, compRemovedIds);
        }
      }
      // Detach all page AND nested component instances so deleting a master never leaves broken references,
      // while preserving any embedded component animations onto the detached page layers.
      const unpackedAnimations: AnimationClip[] = [];
      if (target.animations && target.animations.length > 0) {
        for (const page of state.project.pages) {
          for (const node of page.document.nodes) {
            if (node.type === 'component-instance' && node.componentId === action.componentId) {
              const { animations: detachedClips } = detachComponentInstanceWithAnimations(
                node,
                target,
                page.id,
                state.project.designTokens,
              );
              unpackedAnimations.push(...detachedClips);
            }
          }
        }
      }
      const pages = state.project.pages.map((page) => ({
        ...page, document: replaceComponentInstancesInDocument(page.document, target, state.project.designTokens),
      }));
      const components = state.project.components
        .filter((component) => component.id !== action.componentId)
        .map((component) => {
          const nextDoc = replaceComponentInstancesInDocument(component.document, target, state.project.designTokens);
          const removedInstanceIds = removedInstanceIdsByComponent.get(component.id);
          const nextPrototypeScope = removedInstanceIds && component.prototypeScope
            ? cleanupPrototypeScopeNodeReferences(component.prototypeScope, removedInstanceIds)
            : component.prototypeScope;
          if (nextDoc === component.document && nextPrototypeScope === component.prototypeScope) return component;
          const cleanedDoc = nextDoc === component.document
            ? component.document
            : cleanupDocumentDanglingRigBindings(nextDoc).document;
          const updatedComponent: ComponentDefinition = { ...component, document: cleanedDoc };
          if (nextPrototypeScope) updatedComponent.prototypeScope = nextPrototypeScope;
          else delete updatedComponent.prototypeScope;
          return updatedComponent;
        });
      let logicGraphs = pruneLogicGraphsForDeletedComponent(state.project.logicGraphs, action.componentId);
      if (removedInstanceIdsByComponent.size > 0) {
        const now = new Date().toISOString();
        logicGraphs = logicGraphs.map((graph) => {
          if (graph.scope !== 'component' || !graph.targetId) return graph;
          const removedIds = removedInstanceIdsByComponent.get(graph.targetId);
          if (!removedIds) return graph;
          let modified = false;
          const nextNodes = graph.nodes.map((logicNode) => {
            const targetRef = logicNode.data?.targetNodeId;
            if (typeof targetRef === 'string' && targetRef.length > 0 && removedIds.has(targetRef)) {
              modified = true;
              return { ...logicNode, data: { ...logicNode.data, targetNodeId: '' } };
            }
            return logicNode;
          });
          return modified ? { ...graph, nodes: nextNodes, updatedAt: now } : graph;
        });
      }
      let cleanedProject: FolioProject = {
        ...state.project,
        pages,
        components,
        logicGraphs,
        ...(unpackedAnimations.length > 0
          ? { animations: [...(state.project.animations ?? []), ...unpackedAnimations] }
          : {}),
      };
      for (const [pageId, removedIds] of removedInstanceIdsByPage) {
        cleanedProject = cleanupDeletedNodeReferences(cleanedProject, removedIds, pageId).project;
      }
      const next = touch(cleanedProject);
      const selected = existingSelection(next, state.selectedNodeIds);
      return withSnapshot(state, next, selected.length === 1 ? selected[0] : null, selected);
    }

    case 'update-component-contract': {
      const target = state.project.components.find((component) => component.id === action.componentId);
      if (!target || target.document !== action.expectedMasterDocument ||
          target.updatedAt !== action.expectedUpdatedAt) return state;
      const nextVariants = action.variants !== undefined ? action.variants : target.variants;
      const nextSlots = action.slots !== undefined ? action.slots : target.slots;
      const nextNodeLogicEnabled =
        action.nodeLogicEnabled !== undefined ? action.nodeLogicEnabled : Boolean(target.nodeLogicEnabled);
      if (
        JSON.stringify(target.variants ?? []) === JSON.stringify(nextVariants ?? []) &&
        JSON.stringify(target.slots ?? []) === JSON.stringify(nextSlots ?? []) &&
        Boolean(target.nodeLogicEnabled) === nextNodeLogicEnabled
      ) {
        return state;
      }
      const now = new Date().toISOString();
      const updatedComponent: ComponentDefinition = { ...target, updatedAt: now };
      if (nextVariants && nextVariants.length > 0) updatedComponent.variants = nextVariants;
      else delete updatedComponent.variants;
      if (nextSlots && nextSlots.length > 0) updatedComponent.slots = nextSlots;
      else delete updatedComponent.slots;
      if (nextNodeLogicEnabled) updatedComponent.nodeLogicEnabled = true;
      else delete updatedComponent.nodeLogicEnabled;

      const components = state.project.components.map((component) => {
        if (component.id === action.componentId) return updatedComponent;
        const nextDoc = pruneComponentInstanceContractsInDocument(component.document, updatedComponent);
        return nextDoc === component.document ? component : { ...component, document: nextDoc };
      });
      const pages = state.project.pages.map((page) => {
        const document = pruneComponentInstanceContractsInDocument(page.document, updatedComponent);
        return document === page.document ? page : { ...page, document };
      });
      return withSnapshot(state, touch({ ...state.project, pages, components }));
    }

    case 'set-component-scope': {
      const target = state.project.components.find((component) => component.id === action.componentId);
      if (!target) return state;
      const nextScope = action.scope;
      const apps = getProjectApplications(state.project);
      const nextAppId = nextScope === 'local'
        ? (action.applicationId && apps.some((app) => app.id === action.applicationId) ? action.applicationId : apps[0].id)
        : undefined;
      if ((target.scope ?? 'global') === nextScope && target.applicationId === nextAppId) {
        return state;
      }
      const now = new Date().toISOString();
      const updatedComponent: ComponentDefinition = {
        ...target,
        scope: nextScope,
        updatedAt: now,
      };
      if (nextScope === 'local' && nextAppId) {
        updatedComponent.applicationId = nextAppId;
      } else {
        delete updatedComponent.applicationId;
      }
      const components = state.project.components.map((component) =>
        component.id === action.componentId ? updatedComponent : component,
      );
      const shouldEnsureApps = nextScope === 'local' && !state.project.applications;
      return withSnapshot(
        state,
        touch({
          ...state.project,
          ...(shouldEnsureApps ? { applications: [...apps], activeApplicationId: apps[0].id } : {}),
          components,
        }),
      );
    }

    case 'update-design-tokens': {
      const nextTokenIds = new Set(action.designTokens.tokens.map((token) => token.id));
      const removeSet = new Set(action.unbindTokenIds ?? []);
      for (const prevToken of state.project.designTokens?.tokens ?? []) {
        if (!nextTokenIds.has(prevToken.id)) {
          removeSet.add(prevToken.id);
        }
      }
      const tokensChanged = JSON.stringify(state.project.designTokens ?? null) !== JSON.stringify(action.designTokens);
      const pages = removeSet.size === 0
        ? state.project.pages
        : state.project.pages.map((page) => {
            const nodes = unbindTokenIdsFromNodes(page.document.nodes, removeSet);
            return nodes === page.document.nodes ? page : { ...page, document: { ...page.document, nodes } };
          });
      const components = removeSet.size === 0
        ? state.project.components
        : state.project.components.map((component) => {
            const nodes = unbindTokenIdsFromNodes(component.document.nodes, removeSet);
            return nodes === component.document.nodes ? component : { ...component, document: { ...component.document, nodes } };
          });
      const bindingsChanged = pages !== state.project.pages || components !== state.project.components;
      if (!tokensChanged && !bindingsChanged) return state;
      return withSnapshot(
        state,
        touch({
          ...state.project,
          pages,
          components,
          designTokens: action.designTokens,
        }),
      );
    }

    case 'update-code-modules': {
      const currentModules = state.project.codeModules ?? [];
      if (JSON.stringify(currentModules) === JSON.stringify(action.codeModules)) {
        return state;
      }
      const nextProject: FolioProject = { ...state.project };
      if (action.codeModules.length > 0) {
        nextProject.codeModules = action.codeModules;
      } else {
        delete nextProject.codeModules;
      }
      const touched = touch(nextProject);
      if (action.coalesceKey) {
        const past = pushDeltaToPast(state, touched, action.coalesceKey);
        const nextHistoryGroup =
          past.length > 0 && past[past.length - 1].coalesceKey === action.coalesceKey
            ? action.coalesceKey
            : null;
        return {
          ...state,
          project: touched,
          past,
          future: [],
          historyGroup: nextHistoryGroup,
        };
      }
      return withSnapshot(state, touched);
    }

    case 'update-prototype-scope': {
      const next = updatePrototypeScopeOwner(state.project, action.scopeId, action.scopeKind, action.ownerId, action.mutation);
      if (!next || next === state.project) return state;
      const touched = touch(next);
      const coalesceKey = action.mutation.type === 'graph.position' ? action.mutation.coalesceKey : undefined;
      if (coalesceKey) return { ...state, project: touched, past: pushDeltaToPast(state, touched, coalesceKey), future: [], historyGroup: coalesceKey };
      return withSnapshot(state, touched);
    }

    case 'create-logic-graph': {
      if (state.project.logicGraphs.some((graph) => graph.id === action.graph.id)) {
        return state;
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          logicGraphs: [...state.project.logicGraphs, action.graph],
        }),
      );
    }

    case 'update-logic-graph': {
      const existing = state.project.logicGraphs.find((graph) => graph.id === action.graph.id);
      if (!existing) return state;
      if (JSON.stringify(existing) === JSON.stringify(action.graph)) {
        return state;
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          logicGraphs: state.project.logicGraphs.map((graph) =>
            graph.id === action.graph.id ? action.graph : graph,
          ),
        }),
      );
    }

    case 'delete-logic-graph': {
      if (!state.project.logicGraphs.some((graph) => graph.id === action.graphId)) {
        return state;
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          logicGraphs: state.project.logicGraphs.filter((graph) => graph.id !== action.graphId),
        }),
      );
    }

    case 'create-animation-clip': {
      const currentClips = state.project.animations ?? [];
      if (currentClips.some((clip) => clip.id === action.clip.id)) {
        return state;
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          animations: [...currentClips, action.clip],
        }),
      );
    }

    case 'update-animation-clip': {
      const currentClips = state.project.animations ?? [];
      const existing = currentClips.find((clip) => clip.id === action.clip.id);
      if (!existing) return state;
      if (JSON.stringify(existing) === JSON.stringify(action.clip)) {
        return state;
      }
      const touched = touch({
        ...state.project,
        animations: currentClips.map((clip) => (clip.id === action.clip.id ? action.clip : clip)),
      });
      if (action.coalesceKey) {
        const past = pushDeltaToPast(state, touched, action.coalesceKey);
        const nextHistoryGroup =
          past.length > 0 && past[past.length - 1].coalesceKey === action.coalesceKey
            ? action.coalesceKey
            : null;
        return {
          ...state,
          project: touched,
          past,
          future: [],
          historyGroup: nextHistoryGroup,
        };
      }
      return withSnapshot(state, touched);
    }

    case 'delete-animation-clip': {
      const currentClips = state.project.animations ?? [];
      if (!currentClips.some((clip) => clip.id === action.clipId)) {
        return state;
      }
      const remaining = currentClips.filter((clip) => clip.id !== action.clipId);
      const nextProject: FolioProject = { ...state.project };
      if (remaining.length > 0) {
        nextProject.animations = remaining;
      } else {
        delete nextProject.animations;
      }
      if (state.project.stateMachines && state.project.stateMachines.length > 0) {
        const now = new Date().toISOString();
        const unboundMachines = unbindDeletedClipFromStateMachines(
          state.project.stateMachines,
          action.clipId,
          now,
        );
        if (unboundMachines && unboundMachines !== state.project.stateMachines) {
          nextProject.stateMachines = unboundMachines;
        }
      }
      return withSnapshot(state, touch(nextProject));
    }

    case 'update-custom-easings': {
      const currentEasings = state.project.customEasings ?? [];
      if (JSON.stringify(currentEasings) === JSON.stringify(action.customEasings)) {
        return state;
      }
      const nextProject: FolioProject = { ...state.project };
      if (action.customEasings.length > 0) {
        nextProject.customEasings = action.customEasings;
      } else {
        delete nextProject.customEasings;
      }
      return withSnapshot(state, touch(nextProject));
    }

    case 'create-state-machine': {
      const currentMachines = state.project.stateMachines ?? [];
      if (currentMachines.some((machine) => machine.id === action.stateMachine.id)) {
        return state;
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          stateMachines: [...currentMachines, action.stateMachine],
        }),
      );
    }

    case 'update-state-machine': {
      const currentMachines = state.project.stateMachines ?? [];
      const existing = currentMachines.find((machine) => machine.id === action.stateMachine.id);
      if (!existing) return state;
      if (JSON.stringify(existing) === JSON.stringify(action.stateMachine)) {
        return state;
      }
      const touched = touch({
        ...state.project,
        stateMachines: currentMachines.map((machine) =>
          machine.id === action.stateMachine.id ? action.stateMachine : machine,
        ),
      });
      if (action.coalesceKey) {
        const past = pushDeltaToPast(state, touched, action.coalesceKey);
        const nextHistoryGroup =
          past.length > 0 && past[past.length - 1].coalesceKey === action.coalesceKey
            ? action.coalesceKey
            : null;
        return {
          ...state,
          project: touched,
          past,
          future: [],
          historyGroup: nextHistoryGroup,
        };
      }
      return withSnapshot(state, touched);
    }

    case 'delete-state-machine': {
      const currentMachines = state.project.stateMachines ?? [];
      if (!currentMachines.some((machine) => machine.id === action.stateMachineId)) {
        return state;
      }
      const remaining = currentMachines.filter((machine) => machine.id !== action.stateMachineId);
      const nextProject: FolioProject = { ...state.project };
      if (remaining.length > 0) {
        nextProject.stateMachines = remaining;
      } else {
        delete nextProject.stateMachines;
      }
      return withSnapshot(state, touch(nextProject));
    }

    case 'create-rig': {
      const nextProject = updateAddressedDocumentRigs(state.project, action.address, (currentRigs) => {
        if (currentRigs.some((rig) => rig.id === action.rig.id)) return null;
        return [...currentRigs, action.rig];
      });
      if (!nextProject) return state;
      return withSnapshot(state, touch(nextProject));
    }

    case 'update-rig': {
      let nextProject = updateAddressedDocumentRigs(state.project, action.address, (currentRigs) => {
        const existing = currentRigs.find((rig) => rig.id === action.rig.id);
        if (!existing) return null;
        if (JSON.stringify(existing) === JSON.stringify(action.rig)) return null;
        return currentRigs.map((rig) => (rig.id === action.rig.id ? action.rig : rig));
      });
      if (!nextProject) return state;
      if (action.address.owner.kind === 'page') {
        const cleanedAnimations = cleanupBoneTracksForUpdatedRig(nextProject.animations, action.rig, {
          pageId: action.address.owner.id,
        });
        if (cleanedAnimations) {
          nextProject = { ...nextProject, animations: cleanedAnimations };
        }
        const cleanedStateMachines = cleanupStateMachinesForRigReferences(
          nextProject.stateMachines,
          nextProject.pages.find((page) => page.id === action.address.owner.id)?.document.rigs,
          action.rig.updatedAt ?? new Date().toISOString(),
          action.address.owner.id,
        );
        if (cleanedStateMachines) {
          nextProject = { ...nextProject, stateMachines: cleanedStateMachines };
        }
      } else if (action.address.owner.kind === 'component') {
        const targetComp = nextProject.components.find((c) => c.id === action.address.owner.id);
        const cleanedAnimations = cleanupBoneTracksForUpdatedRig(targetComp?.animations, action.rig);
        const cleanedStateMachines = cleanupStateMachinesForRigReferences(
          targetComp?.stateMachines,
          targetComp?.document.rigs,
          action.rig.updatedAt ?? new Date().toISOString(),
        );
        if ((targetComp && cleanedAnimations) || (targetComp && cleanedStateMachines)) {
          nextProject = {
            ...nextProject,
            components: nextProject.components.map((c) => c.id === targetComp.id
              ? {
                  ...c,
                  ...(cleanedAnimations ? { animations: cleanedAnimations } : {}),
                  ...(cleanedStateMachines ? { stateMachines: cleanedStateMachines } : {}),
                }
              : c),
          };
        }
      }
      const touched = touch(nextProject);
      if (action.coalesceKey) {
        const past = pushDeltaToPast(state, touched, action.coalesceKey);
        const nextHistoryGroup =
          past.length > 0 && past[past.length - 1].coalesceKey === action.coalesceKey
            ? action.coalesceKey
            : null;
        return {
          ...state,
          project: touched,
          past,
          future: [],
          historyGroup: nextHistoryGroup,
        };
      }
      return withSnapshot(state, touched);
    }

    case 'delete-rig': {
      let nextProject = updateAddressedDocumentRigs(state.project, action.address, (currentRigs) => {
        if (!currentRigs.some((rig) => rig.id === action.rigId)) return null;
        return currentRigs.filter((rig) => rig.id !== action.rigId);
      });
      if (!nextProject) return state;
      if (action.address.owner.kind === 'page') {
        const cleanedAnimations = cleanupBoneTracksForDeletedRig(nextProject.animations, action.rigId, {
          pageId: action.address.owner.id,
        });
        if (cleanedAnimations) {
          nextProject = { ...nextProject, animations: cleanedAnimations };
        }
        const cleanedStateMachines = cleanupStateMachinesForRigReferences(
          nextProject.stateMachines,
          nextProject.pages.find((page) => page.id === action.address.owner.id)?.document.rigs,
          new Date().toISOString(),
          action.address.owner.id,
        );
        if (cleanedStateMachines) {
          nextProject = { ...nextProject, stateMachines: cleanedStateMachines };
        }
      } else if (action.address.owner.kind === 'component') {
        const targetComp = nextProject.components.find((c) => c.id === action.address.owner.id);
        const cleanedAnimations = cleanupBoneTracksForDeletedRig(targetComp?.animations, action.rigId);
        const cleanedStateMachines = cleanupStateMachinesForRigReferences(
          targetComp?.stateMachines,
          targetComp?.document.rigs,
          new Date().toISOString(),
        );
        if ((targetComp && cleanedAnimations) || (targetComp && cleanedStateMachines)) {
          nextProject = {
            ...nextProject,
            components: nextProject.components.map((c) => c.id === targetComp.id
              ? {
                  ...c,
                  ...(cleanedAnimations ? { animations: cleanedAnimations } : {}),
                  ...(cleanedStateMachines ? { stateMachines: cleanedStateMachines } : {}),
                }
              : c),
          };
        }
      }
      return withSnapshot(state, touch(nextProject));
    }

    case 'upsert-asset': {
      const existingIndex = state.project.assets.findIndex(
        (item) => item.id === action.asset.id || (action.asset.sha256 && item.sha256 === action.asset.sha256),
      );
      if (existingIndex >= 0) {
        const current = state.project.assets[existingIndex];
        if (JSON.stringify(current) === JSON.stringify(action.asset)) {
          return state;
        }
        const nextAssets = state.project.assets.map((item, idx) => (idx === existingIndex ? action.asset : item));
        return withSnapshot(state, touch({ ...state.project, assets: nextAssets }));
      }
      return withSnapshot(
        state,
        touch({
          ...state.project,
          assets: [...state.project.assets, action.asset],
        }),
      );
    }

    case 'replace-project':
      return createEditorState(action.project);

    case 'undo': {
      if (state.past.length === 0) return state;
      const lastDelta = state.past[state.past.length - 1];
      const previous = applyProjectDelta(state.project, lastDelta, 'backward');
      const selected = existingSelection(previous, state.selectedNodeIds);
      return {
        project: touch(previous),
        past: state.past.slice(0, -1),
        future: [lastDelta, ...state.future].slice(0, EDITOR_HISTORY_LIMIT),
        selectedNodeId: selected.length === 1 ? selected[0] : null,
        selectedNodeIds: selected,
        historyGroup: null,
      };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      const nextDelta = state.future[0];
      const next = applyProjectDelta(state.project, nextDelta, 'forward');
      const selected = existingSelection(next, state.selectedNodeIds);
      return {
        project: touch(next),
        past: [...state.past, nextDelta].slice(-EDITOR_HISTORY_LIMIT),
        future: state.future.slice(1),
        selectedNodeId: selected.length === 1 ? selected[0] : null,
        selectedNodeIds: selected,
        historyGroup: null,
      };
    }

    default:
      return state;
  }
}
